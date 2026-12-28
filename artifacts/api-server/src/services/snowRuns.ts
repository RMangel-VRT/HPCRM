import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { companies, customers, seasons, snowEvents, snowRunStops, snowStopWork, snowEventLog, snowEventPropertyImpacts,
  snowPeople, snowTeams, snowTeamMembers, subcontractors, type SnowEvent } from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { companyToday } from "../lib/companyDay";
import { lockSnowCompany, SnowError } from "./snowTeams";
import { readSnowPlan } from "./snowPlanRead";
import { SNOW_METHODS } from "../../../../lib/db/src/snowRosterContracts";
import { OUR_CREW_TEAM_ID, additiveMethods, canMoveRunStop, computeSuggestedHours, planRunSheet, runImpactTotals, runStopsComplete,
  type StormTiming, type RunCandidate, type runStopAction, type oneOffStopInput } from "../../../../lib/db/src/snowRunContracts";
import type { z } from "zod/v4";

type Connection = typeof db | AppTransaction;
export const eventScope = (companyId: string, id: string) => and(eq(snowEvents.companyId, companyId), eq(snowEvents.id, id));
const stopScope = (companyId: string, eventId: string) => and(eq(snowRunStops.companyId, companyId), eq(snowRunStops.snowEventId, eventId));
export async function requireStorm(connection: Connection, companyId: string, id: string, write = false) {
  const rows = connection.select().from(snowEvents).where(eventScope(companyId, id));
  const [event] = write ? await rows.for("update") : await rows;
  if (!event) throw new SnowError(404, "Snow event not found");
  if (write && event.status === "locked") throw new SnowError(400, "Cannot modify a locked event");
  return event;
}
export async function stormSeason(connection: Connection, companyId: string, start: Date) {
  const day = companyToday(start);
  const [season] = await connection.select().from(seasons).where(and(eq(seasons.companyId, companyId),
    lte(seasons.startDate, day), gte(seasons.endDate, day))).orderBy(desc(seasons.startDate), seasons.id);
  return season?.id ?? null;
}
export async function appendStormLog(tx: AppTransaction, companyId: string, eventId: string, userId: string, text: string) {
  await tx.insert(snowEventLog).values({ companyId, snowEventId: eventId, userId, text });
}
export async function stormPlan(companyId: string, event: Pick<SnowEvent, "seasonId" | "triggerInches" | "timing">, connection: Connection = db) {
  if (!event.seasonId) return null;
  const plan = await readSnowPlan(companyId, event.seasonId, connection);
  return { ...plan, sheets: plan.teams.map(team => ({ ...team, ...planRunSheet(plan.properties, team.stops, team.id,
    event.triggerInches ?? 0, event.timing as StormTiming) })) };
}
/** The sole automatic mirror writer. Explicit provenance protects hand-added impacts,
 * even if that same customer is later added to a run sheet. Caller holds company/event locks. */
export async function syncImpactsFromRunSheet(tx: AppTransaction, companyId: string, eventId: string) {
  const stops = await tx.select().from(snowRunStops).where(stopScope(companyId, eventId));
  const workRows = stops.length
    ? await tx.select().from(snowStopWork).where(and(eq(snowStopWork.companyId, companyId), inArray(snowStopWork.stopId, stops.map(s => s.id))))
    : [];
  const workByStop = new Map<string, typeof workRows>();
  for (const row of workRows) {
    const list = workByStop.get(row.stopId) ?? [];
    list.push(row);
    workByStop.set(row.stopId, list);
  }
  const impacts = await tx.select().from(snowEventPropertyImpacts).where(and(
    eq(snowEventPropertyImpacts.companyId, companyId), eq(snowEventPropertyImpacts.snowEventId, eventId))).for("update");
  const activeCustomers = new Set(stops.map(s => s.customerId));
  for (const impact of impacts.filter(i => i.runSheetManaged && i.billingStatus === "not_created" && !activeCustomers.has(i.customerId))) {
    await tx.delete(snowEventPropertyImpacts).where(and(
      eq(snowEventPropertyImpacts.companyId, companyId), eq(snowEventPropertyImpacts.id, impact.id),
      eq(snowEventPropertyImpacts.billingStatus, "not_created")));
  }
  for (const customerId of activeCustomers) {
    const existing = impacts.filter(i => i.customerId === customerId);
    const totals = runImpactTotals(stops.filter(s => s.customerId === customerId).map(s => ({
      ...s,
      work: workByStop.get(s.id) ?? [],
    })));
    if (!existing.length) {
      await tx.insert(snowEventPropertyImpacts).values({ companyId, snowEventId: eventId, customerId,
        runSheetManaged: true, billingStatus: "not_created", ...totals });
    } else {
      for (const impact of existing.filter(i => i.runSheetManaged && i.billingStatus === "not_created")) {
        await tx.update(snowEventPropertyImpacts).set({ ...totals, updatedAt: new Date() }).where(and(
          eq(snowEventPropertyImpacts.companyId, companyId), eq(snowEventPropertyImpacts.id, impact.id),
          eq(snowEventPropertyImpacts.billingStatus, "not_created")));
      }
    }
  }
}
/** Called only on creation or a strict depth increase. Existing order and execution
 * snapshots are never rebuilt from the editable plan. */
export async function buildRunSheets(tx: AppTransaction, companyId: string, event: SnowEvent, userId: string) {
  if (event.triggerInches == null) return;
  const plan = await stormPlan(companyId, event, tx);
  let added = 0;
  const expanded = new Set<string>();
  const existing = await tx.select().from(snowRunStops).where(stopScope(companyId, event.id));
  for (const team of plan?.sheets ?? []) {
    let tail = Math.max(-1, ...existing.filter(s => s.teamId === team.id).map(s => s.sortOrder));
    for (const candidate of team.stops) {
      const row = existing.find(s => s.customerId === candidate.customerId && (s.teamId === team.id || s.movedFromTeamId === team.id));
      if (row) {
        const methods = additiveMethods(row.methods, candidate.methods);
        if (methods.length !== row.methods.length) {
          if (row.teamId !== null) {
            const destination = plan!.teams.find(t => t.id === row.teamId);
            if (!destination || !canMoveRunStop(methods, destination.methods))
              throw new SnowError(409, "A moved stop has newly triggered methods its team cannot run. Review its assignment before raising depth.");
          }
          const changes = { methods, unclearTrigger: row.unclearTrigger || candidate.unclearTrigger,
            scopeNotes: { ...candidate.scopeNotes, ...row.scopeNotes }, updatedAt: new Date() };
          await tx.update(snowRunStops).set(changes).where(and(
            eq(snowRunStops.companyId, companyId), eq(snowRunStops.id, row.id)));
          // A moved row can match both its original and destination plan teams.
          // Later candidates must union against everything accumulated this rebuild.
          Object.assign(row, changes);
          expanded.add(row.id);
        }
      } else {
        const [inserted] = await tx.insert(snowRunStops).values({
          ...candidate, companyId, snowEventId: event.id, teamId: team.id, sortOrder: ++tail }).returning();
        existing.push(inserted);
        added++;
      }
    }
  }
  await appendStormLog(tx, companyId, event.id, userId,
    `Run sheets at ${event.triggerInches}" · ${event.timing} order · ${added} stops added · ${expanded.size} stops gained methods`);
  await syncImpactsFromRunSheet(tx, companyId, event.id);
}
function progress(stops: { status: string }[]) {
  return { total: stops.length, done: stops.filter(s => ["done", "skipped"].includes(s.status)).length,
    onSite: stops.filter(s => s.status === "on_site").length };
}
export async function readRunSheets(companyId: string, event: SnowEvent, preview = false, connection: Connection = db, onlyTeamId?: string) {
  const plan = await stormPlan(companyId, event, connection);
  const saved = preview ? [] : await connection.select().from(snowRunStops).where(stopScope(companyId, event.id))
    .orderBy(snowRunStops.sortOrder, snowRunStops.id);
  const workRows = !preview && saved.length
    ? await connection.select().from(snowStopWork).where(and(eq(snowStopWork.companyId, companyId), inArray(snowStopWork.stopId, saved.map(s => s.id))))
    : [];
  const workByStop = new Map<string, { id: string; method: typeof SNOW_METHODS[number]; people: number; hours: number }[]>();
  for (const row of workRows) {
    const list = workByStop.get(row.stopId) ?? [];
    list.push({ id: row.id, method: row.method, people: row.people, hours: Number(row.hours) });
    workByStop.set(row.stopId, list);
  }
  const properties = await connection.select({ customerId: customers.id, customerName: customers.name, street: customers.street, city: customers.city })
    .from(customers).where(eq(customers.companyId, companyId));
  const label = (stop: { customerId: string }) => properties.find(p => p.customerId === stop.customerId);
  const enrichStop = (s: typeof saved[number]) => {
    const work = workByStop.get(s.id) ?? [];
    return { ...s, ...label(s), work, suggestedHours: computeSuggestedHours(s.arrivedAt, s.leftAt, work.length) };
  };
  const [company] = await connection.select({ phone: companies.phone }).from(companies).where(eq(companies.id, companyId));
  const planTeams = (plan?.sheets ?? []).filter(t => !onlyTeamId || t.id === onlyTeamId).map(team => {
    const candidates = event.triggerInches == null ? [] : team.stops;
    const stops = preview ? candidates.map((s, i) => ({ ...s, ...label(s), id: `preview-${team.id}-${s.customerId}`, teamId: team.id,
      status: "waiting", sortOrder: i, arrivedAt: null, leftAt: null, work: [], suggestedHours: null })) :
      saved.filter(s => s.teamId === team.id).map(enrichStop);
    const belowTrigger = team.belowTrigger.filter(s => !saved.some(row =>
      row.customerId === s.customerId && (row.teamId === team.id || row.movedFromTeamId === team.id))).map(s => ({ ...s, ...label(s) }));
    // Do not return private roster/contact data to future-mobile consumers.
    return { id: team.id, name: team.name, color: team.color, kind: team.kind, methods: [...new Set(stops.flatMap(s => s.methods))],
      availableMethods: team.methods, warnings: team.warnings, subcontractor: team.subcontractor ? { hasAppLogin: team.subcontractor.hasAppLogin } : null,
      hasAppLogin: team.kind === "crew" || !!team.subcontractor?.hasAppLogin, stops, belowTrigger, progress: progress(stops) };
  });
  const ourCrewStops = !preview && !onlyTeamId ? saved.filter(s => s.teamId === null).map(enrichStop) : [];
  const teams = ourCrewStops.length ? [{
    id: OUR_CREW_TEAM_ID, name: "Our crew", color: null, kind: "our_crew",
    methods: [...new Set(ourCrewStops.flatMap(s => s.methods))], availableMethods: [...SNOW_METHODS],
    warnings: [], subcontractor: null, hasAppLogin: false,
    stops: ourCrewStops, belowTrigger: [], progress: progress(ourCrewStops),
  }, ...planTeams] : planTeams;
  const all = teams.flatMap(t => t.stops as { customerId: string; status: string }[]);
  return { event, companyPhone: company?.phone ?? null, teams, propertyCount: new Set(all.map(s => s.customerId)).size, progress: progress(all) };
}
export async function userSnowTeamIds(companyId: string, seasonId: string, userId: string, connection: Connection = db) {
  const [teams, people, members, subs] = await Promise.all([
    connection.select().from(snowTeams).where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, seasonId))),
    connection.select().from(snowPeople).where(and(eq(snowPeople.companyId, companyId), eq(snowPeople.userId, userId), eq(snowPeople.isActive, true))),
    connection.select().from(snowTeamMembers).where(eq(snowTeamMembers.companyId, companyId)),
    connection.select().from(subcontractors).where(and(eq(subcontractors.companyId, companyId), eq(subcontractors.userId, userId),
      eq(subcontractors.hasAppLogin, true), eq(subcontractors.isActive, true))),
  ]);
  return teams.filter(t => people.some(p => p.id === t.leaderPersonId || members.some(m => m.teamId === t.id && m.personId === p.id))
    || subs.some(s => s.id === t.subcontractorId)).map(t => t.id);
}
export async function updateRunStop(companyId: string, userId: string, id: string, action: z.infer<typeof runStopAction>, office: boolean) {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const [stop] = await tx.select().from(snowRunStops).where(and(eq(snowRunStops.companyId, companyId), eq(snowRunStops.id, id)));
    if (!stop) throw new SnowError(404, "Run stop not found");
    const event = await requireStorm(tx, companyId, stop.snowEventId, true);
    if (!office && (!stop.teamId || !event.seasonId || !(await userSnowTeamIds(companyId, event.seasonId, userId, tx)).includes(stop.teamId)))
      throw new SnowError(403, "This stop is not on your team's sheet");
    if (!office && action.action === "times") throw new SnowError(403, "Only the office can enter times");
    if (!office && action.action === "work") throw new SnowError(403, "Only the office can enter work");
    if (!office && (action.action === "services" || action.action === "remove")) throw new SnowError(403, "Only the office can change services");
    const scope = stopScope(companyId, event.id);
    const sheet = await tx.select().from(snowRunStops).where(scope).orderBy(snowRunStops.sortOrder, snowRunStops.id);
    const now = new Date();
    const [property] = await tx.select({ name: customers.name }).from(customers).where(and(
      eq(customers.companyId, companyId), eq(customers.id, stop.customerId)));
    const update = async (stopId: string, changes: Partial<typeof snowRunStops.$inferInsert>) => {
      await tx.update(snowRunStops).set({ ...changes, updatedAt: now }).where(and(scope, eq(snowRunStops.id, stopId)));
    };
    let detail = action.action as string;
    if (action.action === "arrive") {
      if (stop.status !== "waiting") throw new SnowError(400, "Only a waiting stop can be arrived at");
      for (const previous of sheet.filter(s => s.teamId === stop.teamId && s.status === "on_site" && s.id !== id)) {
        await update(previous.id, { status: "done", leftAt: now });
        await appendStormLog(tx, companyId, event.id, userId, `Stop ${previous.customerId} marked done automatically on next arrival`);
      }
      await update(id, { status: "on_site", arrivedAt: now });
    } else if (action.action === "leave") {
      if (stop.status !== "on_site" || !stop.arrivedAt) throw new SnowError(400, "Arrive before marking done");
      await update(id, { status: "done", leftAt: now });
    } else if (action.action === "times") {
      await update(id, { status: "done", arrivedAt: new Date(action.arrivedAt), leftAt: new Date(action.leftAt), enteredByOffice: true, skipReason: null });
      detail += ` ${action.arrivedAt} – ${action.leftAt} · entered by office`;
    } else if (action.action === "skip") {
      if (stop.status === "done") throw new SnowError(400, "Completed stops cannot be skipped");
      await update(id, { status: "skipped", skipReason: action.reason, leftAt: stop.arrivedAt ? now : null });
      detail += ` · ${action.reason}`;
    } else if (action.action === "move") {
      if (action.toTeamId === null) {
        if (!office) throw new SnowError(403, "Only the office can move a stop to Our crew");
        if (stop.teamId === null) throw new SnowError(400, "Choose another team");
        if (sheet.some(s => s.teamId === null && s.customerId === stop.customerId)) throw new SnowError(409, "Property already exists on destination sheet");
        if (stop.status === "on_site") throw new SnowError(400, "Leave the property before moving the stop");
        await update(id, { teamId: null, movedFromTeamId: stop.movedFromTeamId ?? stop.teamId,
          sortOrder: Math.max(-1, ...sheet.filter(s => s.teamId === null).map(s => s.sortOrder)) + 1 });
        detail += ` · ${stop.teamId} → Our crew`;
      } else {
        const [team] = await tx.select().from(snowTeams).where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.id, action.toTeamId),
          event.seasonId ? eq(snowTeams.seasonId, event.seasonId) : undefined));
        if (!event.seasonId || !team || !canMoveRunStop(stop.methods, team.methods)) throw new SnowError(422, "Destination must run all stop methods in the storm season");
        if (team.id === stop.teamId) throw new SnowError(400, "Choose another team");
        if (sheet.some(s => s.teamId === team.id && s.customerId === stop.customerId)) throw new SnowError(409, "Property already exists on destination sheet");
        if (stop.status === "on_site") throw new SnowError(400, "Leave the property before moving the stop");
        await update(id, { teamId: team.id, movedFromTeamId: stop.movedFromTeamId ?? stop.teamId,
          sortOrder: Math.max(-1, ...sheet.filter(s => s.teamId === team.id).map(s => s.sortOrder)) + 1 });
        detail += ` · ${stop.teamId ?? "Our crew"} → ${team.name}`;
      }
    } else if (action.action === "up") {
      const mine = sheet.filter(s => s.teamId === stop.teamId);
      const previous = mine[mine.findIndex(s => s.id === id) - 1];
      if (!previous) throw new SnowError(400, "Already first on sheet");
      await update(id, { sortOrder: previous.sortOrder }); await update(previous.id, { sortOrder: stop.sortOrder });
    } else if (action.action === "ice") {
      if (!office && event.entryMode !== "log" && !stop.methods.includes("ice_melt")) throw new SnowError(422, "Stop has no ice melt service");
      const completes = office && action.lbs > 0 && stop.status === "waiting" && event.entryMode === "log";
      await update(id, { iceMeltLbs: String(action.lbs),
        ...(completes ? { status: "done", enteredByOffice: true, skipReason: null } : {}) });
      detail += ` · ${action.lbs} lbs`;
    } else if (action.action === "services") {
      const workScope = and(eq(snowStopWork.companyId, companyId), eq(snowStopWork.stopId, stop.id));
      const work = await tx.select({ method: snowStopWork.method }).from(snowStopWork).where(workScope);
      const current: typeof SNOW_METHODS[number][] = [...new Set([...stop.methods as typeof SNOW_METHODS[number][],
        ...work.map(w => w.method), ...(Number(stop.iceMeltLbs ?? 0) > 0 ? ["ice_melt" as const] : [])])];
      const added = action.methods.filter(m => !current.includes(m) && m !== "ice_melt");
      if (stop.teamId && added.length) {
        const [team] = await tx.select().from(snowTeams).where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.id, stop.teamId)));
        if (!team || added.some(m => !team.methods.includes(m))) throw new SnowError(422, "Team cannot run this method");
      }
      const removed = current.filter(m => !action.methods.includes(m));
      if (removed.length) await tx.delete(snowStopWork).where(and(workScope, inArray(snowStopWork.method, removed)));
      await update(id, { methods: action.methods, ...(removed.includes("ice_melt") ? { iceMeltLbs: null } : {}) });
      detail += ` · ${action.methods.join(", ")}`;
    } else if (action.action === "remove") {
      if (!stop.oneOff) throw new SnowError(400, "Planned stops are skipped, not removed");
      // Work rows cascade with the stop.
      await tx.delete(snowRunStops).where(and(scope, eq(snowRunStops.id, stop.id)));
    } else if (action.action === "work") {
      const hrs = Math.round(action.hours * 100) / 100;
      if (hrs === 0 && action.people === 1) {
        await tx.delete(snowStopWork).where(and(eq(snowStopWork.companyId, companyId), eq(snowStopWork.stopId, stop.id), eq(snowStopWork.method, action.method)));
        detail += ` · ${action.method} cleared`;
      } else {
        await tx.insert(snowStopWork).values({
          companyId, stopId: stop.id, method: action.method, people: action.people, hours: hrs, createdById: userId,
        }).onConflictDoUpdate({
          target: [snowStopWork.stopId, snowStopWork.method],
          set: { people: action.people, hours: hrs, updatedAt: now },
        });
        const nextMethods = stop.methods.includes(action.method) ? stop.methods : additiveMethods(stop.methods, [action.method]);
        if (stop.status === "waiting" || nextMethods.length !== stop.methods.length) {
          await update(id, {
            ...(stop.status === "waiting" ? { status: "done", enteredByOffice: true, skipReason: null } : {}),
            ...(nextMethods.length !== stop.methods.length ? { methods: nextMethods } : {}),
          });
        }
        detail += ` · ${action.method} ${action.people}\u00d7${hrs} hr`;
      }
    }
    await appendStormLog(tx, companyId, event.id, userId, `${property?.name ?? stop.customerId} · ${detail}`);
    await syncImpactsFromRunSheet(tx, companyId, event.id);
    return { ok: true };
  });
}
export async function addRunStop(companyId: string, eventId: string, userId: string, input: z.infer<typeof oneOffStopInput>) {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const event = await requireStorm(tx, companyId, eventId, true);
    const isLog = event.entryMode === "log";
    const teamId = input.teamId ?? null;
    if (!isLog && !teamId) throw new SnowError(422, "Our crew stops are only allowed in log mode");
    const reason = input.reason?.trim() || (isLog ? "Logged by office" : "");
    if (!reason) throw new SnowError(400, "A reason is required");
    const [customer] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.companyId, companyId), eq(customers.id, input.customerId)));
    if (!customer) throw new SnowError(422, "Property not found in this company");
    const chosen = input.services?.map(s => s.method) ?? (input.method ? [input.method] : []);
    let candidate: RunCandidate;
    let teamName = "Our crew";
    if (teamId) {
      if (!event.seasonId) throw new SnowError(422, "Storm has no dated season");
      const plan = await stormPlan(companyId, event, tx);
      const team = plan?.sheets.find(t => t.id === teamId);
      if (!team) throw new SnowError(422, "Team not found in storm season");
      teamName = team.name;
      if (input.addAnyway) {
        const below = team.belowTrigger.find(s => s.customerId === input.customerId);
        if (!below) throw new SnowError(422, "Property is not below trigger for this team");
        candidate = below;
      } else {
        // Ice melt rides with any team (canMoveRunStop); the legacy single method stays strict.
        const allowed = input.services ? canMoveRunStop(chosen, team.methods) : !!input.method && team.methods.includes(input.method);
        if (!allowed) throw new SnowError(422, "Team cannot run this method");
        candidate = { customerId: customer.id, methods: chosen, unclearTrigger: false, scopeNotes: {}, priorityTag: null, siteNotes: null };
      }
    } else {
      if (input.addAnyway) throw new SnowError(422, "Choose a team to add a below-trigger stop");
      if (!chosen.length) throw new SnowError(400, "A method is required");
      candidate = { customerId: customer.id, methods: chosen, unclearTrigger: false, scopeNotes: {}, priorityTag: null, siteNotes: null };
    }
    const rows = await tx.select().from(snowRunStops).where(stopScope(companyId, eventId));
    if (rows.some(s => s.teamId === teamId && s.customerId === customer.id)) throw new SnowError(409, "Property already exists on sheet");
    const work = (input.services ?? []).map(s => ({ method: s.method, people: s.people ?? 1, hours: Math.round((s.hours ?? 0) * 100) / 100 }))
      .filter(s => s.hours > 0);
    const lbs = input.iceMeltLbs ?? 0;
    const [stop] = await tx.insert(snowRunStops).values({ ...candidate, companyId, snowEventId: eventId, teamId,
      sortOrder: Math.max(-1, ...rows.filter(s => s.teamId === teamId).map(s => s.sortOrder)) + 1,
      oneOff: true, oneOffReason: reason,
      ...(input.iceMeltLbs !== undefined ? { iceMeltLbs: String(input.iceMeltLbs) } : {}),
      ...(work.length || lbs > 0 ? { status: "done" as const, enteredByOffice: true } : {}) }).returning();
    if (work.length) await tx.insert(snowStopWork).values(work.map(w => ({ ...w, companyId, stopId: stop.id, createdById: userId })));
    await appendStormLog(tx, companyId, eventId, userId, `${input.addAnyway ? "Below-trigger addition" : "One-off stop"} · ${customer.id} · ${teamName} · ${candidate.methods.join(", ")} · ${reason}`);
    await syncImpactsFromRunSheet(tx, companyId, eventId);
    return stop;
  });
}
export async function stormHasRecordedWork(tx: AppTransaction, companyId: string, eventId: string) {
  const stops = await tx.select().from(snowRunStops).where(stopScope(companyId, eventId));
  if (!stops.length) return false;
  if (stops.some(s => s.status !== "waiting" || s.arrivedAt != null || s.leftAt != null || s.iceMeltLbs != null)) return true;
  const work = await tx.select({ id: snowStopWork.id }).from(snowStopWork).where(and(
    eq(snowStopWork.companyId, companyId), inArray(snowStopWork.stopId, stops.map(s => s.id)))).limit(1);
  return work.length > 0;
}
export async function impactCompletion(companyId: string, eventId: string, connection: Connection = db) {
  const stops = await connection.select().from(snowRunStops).where(stopScope(companyId, eventId));
  return (impact: { customerId: string; runSheetManaged?: boolean }) =>
    !impact.runSheetManaged || runStopsComplete(stops.filter(s => s.customerId === impact.customerId));
}
