import { and, asc, eq, inArray } from "drizzle-orm";
import {
  customers,
  snowBillingLines,
  snowRunStops,
  snowStopWork,
  snowTeams,
  buildAccumulationCheckLineSpec,
  computeLineAmountCents,
  DEFAULT_ACCUMULATION_CHECK_CENTS,
  formatHundredthsDb,
  parseDecimalToHundredths,
  priceIceMeltLine,
  priceServiceWorkLine,
  snowHolidayName,
  type SnowBillingLine,
  type SnowEvent,
} from "@workspace/db";
import type { z } from "zod/v4";
import type { snowBillingLineCreateInput, snowBillingLinePatchInput } from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { companyToday } from "../lib/companyDay";
import { customerContractProjector, loadCustomerContractInputs } from "../lib/customerContractSummary";
import { appendStormLog, requireStorm } from "./snowRuns";
import { lockSnowCompany, SnowError } from "./snowTeams";

type Connection = typeof db | AppTransaction;

export interface SnowBillingLineDto extends SnowBillingLine {
  amountCents: number | null;
}

export interface SnowBillingCustomerGroup {
  customerId: string;
  customerName: string;
  termId: string | null;
  seasonLabel: string | null;
  termStatus: string | null;
  billingBasis: "time_and_materials" | "flat_rate" | "no_contract";
  serviced: boolean;
  teamSummary: string | null;
  lines: SnowBillingLineDto[];
  subtotalCents: number;
}

export interface SnowBillingReviewPayload {
  eventId: string;
  stormDate: string;
  holiday: { isHoliday: boolean; name: string | null };
  accumulationCheck: {
    enabled: boolean;
    cents: number;
    scope: "unserviced" | "all";
  };
  customers: SnowBillingCustomerGroup[];
  checks: Array<SnowBillingLineDto & { customerName: string }>;
  summary: {
    includedTotalCents: number;
    servicedTotalCents: number;
    checksTotalCents: number;
    includedChecksCount: number;
    totalChecksCount: number;
    invoiceableCustomerCount: number;
    missingRateCount: number;
    unparsedMinimumCount: number;
    holidayApplied: boolean;
  };
}

/** SB3 hook: in SB2 no billing line is linked to a live invoice yet. */
function isLineInvoiced(_line: SnowBillingLine): boolean {
  return false;
}

function toLineDto(line: SnowBillingLine): SnowBillingLineDto {
  return {
    ...line,
    amountCents: computeLineAmountCents(line.quantity, line.rateCents),
  };
}

function findGoverningSnowTerm(summary: ReturnType<ReturnType<typeof customerContractProjector>>) {
  if (!summary) return null;
  return summary.current.find(t => t.line === "snow")
    ?? summary.current.find(t => t.line === "both")
    ?? null;
}

function formatTeamSummary(
  stops: Array<{ id: string; teamId: string | null }>,
  workByStop: Map<string, Array<{ people: number; method: string }>>,
  teamNames: Map<string, string>,
): string | null {
  if (!stops.length) return null;
  const names = [...new Set(stops.map(s => (s.teamId == null ? "Our crew" : (teamNames.get(s.teamId) ?? "Team"))))];
  const peopleCounts = stops.flatMap(s => (workByStop.get(s.id) ?? []).map(w => w.people));
  const maxPeople = peopleCounts.length ? Math.max(...peopleCounts) : null;
  const teamPart = names.join(" / ");
  if (maxPeople == null) return teamPart;
  return `${teamPart}, ${maxPeople} ${maxPeople === 1 ? "person" : "people"}`;
}

/** Build or rebuild computed billing lines under caller-held company + event locks. */
export async function buildStormBillingLines(
  tx: AppTransaction,
  companyId: string,
  event: SnowEvent,
  options: { checksOnly?: boolean } = {},
): Promise<void> {
  const stormDate = companyToday(event.eventStartDateTime);
  const doneStops = await tx.select().from(snowRunStops).where(and(
    eq(snowRunStops.companyId, companyId),
    eq(snowRunStops.snowEventId, event.id),
    eq(snowRunStops.status, "done"),
  )).orderBy(asc(snowRunStops.sortOrder), asc(snowRunStops.id));

  const workRows = doneStops.length
    ? await tx.select().from(snowStopWork).where(and(
      eq(snowStopWork.companyId, companyId),
      inArray(snowStopWork.stopId, doneStops.map(s => s.id)),
    )).orderBy(asc(snowStopWork.method), asc(snowStopWork.id))
    : [];

  const workByStop = new Map<string, typeof workRows>();
  for (const row of workRows) {
    const list = workByStop.get(row.stopId) ?? [];
    list.push(row);
    workByStop.set(row.stopId, list);
  }

  const contractInputs = await loadCustomerContractInputs(tx, companyId, true);
  const project = customerContractProjector(contractInputs, stormDate);

  const existing = await tx.select().from(snowBillingLines).where(and(
    eq(snowBillingLines.companyId, companyId),
    eq(snowBillingLines.snowEventId, event.id),
  )).for("update");

  const now = new Date();
  const servicedCustomerIds = new Set(doneStops.map(s => s.customerId));

  if (!options.checksOnly) {
    type DesiredServiceLine = {
      key: string;
      customerId: string;
      termId: string | null;
      kind: "service" | "ice_melt";
      stopWorkId: string | null;
      stopId: string | null;
      method: "hand" | "snowblower" | "atv" | "plow" | "skid" | "ice_melt" | null;
      rateKey: string;
      description: string;
      detail: string;
      quantity: string;
      unit: string;
      rateCents: number | null;
      flags: string[];
      sortOrder: number;
    };

    const desired: DesiredServiceLine[] = [];
    for (const customerId of servicedCustomerIds) {
      const term = findGoverningSnowTerm(project(customerId));
      if (!term || term.snowPricing === "flat_rate") continue;

      const customerStops = doneStops.filter(s => s.customerId === customerId);
      let sortOrder = 0;
      for (const stop of customerStops) {
        const works = workByStop.get(stop.id) ?? [];
        for (const work of works) {
          const priced = priceServiceWorkLine({
            method: work.method,
            people: work.people,
            hours: work.hours,
            rates: term.rates,
            stormDate,
          });
          desired.push({
            key: `service:${work.id}`,
            customerId,
            termId: term.termId,
            kind: "service",
            stopWorkId: work.id,
            stopId: stop.id,
            method: work.method,
            rateKey: priced.rateKey,
            description: priced.description,
            detail: priced.detail,
            quantity: priced.quantity,
            unit: priced.unit,
            rateCents: priced.rateCents,
            flags: priced.flags,
            sortOrder: sortOrder++,
          });
        }

        if (stop.iceMeltLbs != null && parseDecimalToHundredths(stop.iceMeltLbs) > 0) {
          const priced = priceIceMeltLine({
            pounds: stop.iceMeltLbs,
            rates: term.rates,
          });
          desired.push({
            key: `ice_melt:${stop.id}`,
            customerId,
            termId: term.termId,
            kind: "ice_melt",
            stopWorkId: null,
            stopId: stop.id,
            method: null,
            rateKey: priced.rateKey,
            description: priced.description,
            detail: priced.detail,
            quantity: priced.quantity,
            unit: priced.unit,
            rateCents: priced.rateCents,
            flags: priced.flags,
            sortOrder: sortOrder++,
          });
        }
      }
    }

    const existingComputed = existing.filter(l => l.kind === "service" || l.kind === "ice_melt");
    const matchedIds = new Set<string>();

    for (const item of desired) {
      const match = existingComputed.find(l =>
        item.kind === "service"
          ? l.kind === "service" && l.stopWorkId === item.stopWorkId
          : l.kind === "ice_melt" && l.stopId === item.stopId,
      );
      if (match) {
        matchedIds.add(match.id);
        if (!match.edited && !isLineInvoiced(match)) {
          await tx.update(snowBillingLines).set({
            termId: item.termId,
            method: item.method,
            rateKey: item.rateKey,
            description: item.description,
            detail: item.detail,
            quantity: item.quantity,
            unit: item.unit,
            rateCents: item.rateCents,
            computedQuantity: item.quantity,
            computedRateCents: item.rateCents,
            flags: item.flags,
            sortOrder: item.sortOrder,
            updatedAt: now,
          }).where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.id, match.id)));
        }
      } else {
        await tx.insert(snowBillingLines).values({
          companyId,
          snowEventId: event.id,
          customerId: item.customerId,
          termId: item.termId,
          kind: item.kind,
          stopWorkId: item.stopWorkId,
          stopId: item.stopId,
          method: item.method,
          rateKey: item.rateKey,
          description: item.description,
          detail: item.detail,
          quantity: item.quantity,
          unit: item.unit,
          rateCents: item.rateCents,
          computedQuantity: item.quantity,
          computedRateCents: item.rateCents,
          edited: false,
          included: true,
          flags: item.flags,
          sortOrder: item.sortOrder,
        });
      }
    }

    for (const stale of existingComputed) {
      if (!matchedIds.has(stale.id) && !isLineInvoiced(stale)) {
        await tx.delete(snowBillingLines).where(and(
          eq(snowBillingLines.companyId, companyId),
          eq(snowBillingLines.id, stale.id),
        ));
      }
    }
  }

  // Reconcile accumulation check lines
  const existingChecks = existing.filter(l => l.kind === "check");
  const targetCheckCustomerIds = event.accumulationCheckEnabled
    ? contractInputs.customers
      .filter(c => project(c.id)?.coverage.snow)
      .filter(c => event.accumulationCheckScope === "all" || !servicedCustomerIds.has(c.id))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(c => c.id)
    : [];

  const effectiveCheckCents = event.accumulationCheckCents ?? DEFAULT_ACCUMULATION_CHECK_CENTS;
  const checkSpec = buildAccumulationCheckLineSpec({ stormDate, rateCents: effectiveCheckCents });
  const matchedCheckIds = new Set<string>();

  for (let idx = 0; idx < targetCheckCustomerIds.length; idx++) {
    const customerId = targetCheckCustomerIds[idx];
    const match = existingChecks.find(l => l.customerId === customerId);
    if (match) {
      matchedCheckIds.add(match.id);
      if (!match.edited && !isLineInvoiced(match)) {
        await tx.update(snowBillingLines).set({
          description: checkSpec.description,
          detail: checkSpec.detail,
          quantity: checkSpec.quantity,
          unit: checkSpec.unit,
          rateCents: checkSpec.rateCents,
          computedQuantity: checkSpec.quantity,
          computedRateCents: checkSpec.rateCents,
          sortOrder: idx,
          updatedAt: now,
        }).where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.id, match.id)));
      }
    } else {
      await tx.insert(snowBillingLines).values({
        companyId,
        snowEventId: event.id,
        customerId,
        termId: null,
        kind: "check",
        stopWorkId: null,
        stopId: null,
        method: null,
        rateKey: null,
        description: checkSpec.description,
        detail: checkSpec.detail,
        quantity: checkSpec.quantity,
        unit: checkSpec.unit,
        rateCents: checkSpec.rateCents,
        computedQuantity: checkSpec.quantity,
        computedRateCents: checkSpec.rateCents,
        edited: false,
        included: true,
        flags: [],
        sortOrder: idx,
      });
    }
  }

  for (const stale of existingChecks) {
    if (!matchedCheckIds.has(stale.id) && !isLineInvoiced(stale)) {
      await tx.delete(snowBillingLines).where(and(
        eq(snowBillingLines.companyId, companyId),
        eq(snowBillingLines.id, stale.id),
      ));
    }
  }
}

export async function readStormBillingReview(
  companyId: string,
  eventId: string,
  connection: Connection = db,
): Promise<SnowBillingReviewPayload> {
  const event = await requireStorm(connection, companyId, eventId, false);
  const stormDate = companyToday(event.eventStartDateTime);
  const holidayName = snowHolidayName(stormDate);

  const [doneStops, lines, teams, contractInputs] = await Promise.all([
    connection.select().from(snowRunStops).where(and(
      eq(snowRunStops.companyId, companyId),
      eq(snowRunStops.snowEventId, event.id),
      eq(snowRunStops.status, "done"),
    )).orderBy(asc(snowRunStops.sortOrder), asc(snowRunStops.id)),
    connection.select().from(snowBillingLines).where(and(
      eq(snowBillingLines.companyId, companyId),
      eq(snowBillingLines.snowEventId, event.id),
    )).orderBy(asc(snowBillingLines.sortOrder), asc(snowBillingLines.id)),
    event.seasonId
      ? connection.select({ id: snowTeams.id, name: snowTeams.name }).from(snowTeams).where(and(
        eq(snowTeams.companyId, companyId),
        eq(snowTeams.seasonId, event.seasonId),
      ))
      : Promise.resolve([]),
    loadCustomerContractInputs(connection, companyId, true),
  ]);

  const workRows = doneStops.length
    ? await connection.select().from(snowStopWork).where(and(
      eq(snowStopWork.companyId, companyId),
      inArray(snowStopWork.stopId, doneStops.map(s => s.id)),
    ))
    : [];

  const workByStop = new Map<string, typeof workRows>();
  for (const row of workRows) {
    const list = workByStop.get(row.stopId) ?? [];
    list.push(row);
    workByStop.set(row.stopId, list);
  }

  const teamNames = new Map(teams.map(t => [t.id, t.name]));
  const customerNames = new Map(contractInputs.customers.map(c => [c.id, c.name]));
  const project = customerContractProjector(contractInputs, stormDate);

  const servicedIds = new Set(doneStops.map(s => s.customerId));
  const nonCheckLines = lines.filter(l => l.kind !== "check").map(toLineDto);
  const checkLines = lines.filter(l => l.kind === "check").map(l => ({
    ...toLineDto(l),
    customerName: customerNames.get(l.customerId) ?? l.customerId,
  })).sort((a, b) => a.customerName.localeCompare(b.customerName) || a.sortOrder - b.sortOrder);

  const groupCustomerIds = new Set<string>([
    ...servicedIds,
    ...nonCheckLines.map(l => l.customerId),
  ]);

  const customerGroups: SnowBillingCustomerGroup[] = [...groupCustomerIds].map(customerId => {
    const term = findGoverningSnowTerm(project(customerId));
    const billingBasis: SnowBillingCustomerGroup["billingBasis"] = !term
      ? "no_contract"
      : term.snowPricing === "flat_rate"
        ? "flat_rate"
        : "time_and_materials";
    const customerLines = nonCheckLines.filter(l => l.customerId === customerId);
    const subtotalCents = customerLines.reduce(
      (sum, l) => sum + (l.included && l.amountCents != null ? l.amountCents : 0),
      0,
    );
    const customerStops = doneStops.filter(s => s.customerId === customerId);
    return {
      customerId,
      customerName: customerNames.get(customerId) ?? customerId,
      termId: term?.termId ?? null,
      seasonLabel: term?.label ?? null,
      termStatus: term?.status ?? null,
      billingBasis,
      serviced: servicedIds.has(customerId),
      teamSummary: formatTeamSummary(customerStops, workByStop, teamNames),
      lines: customerLines,
      subtotalCents,
    };
  }).sort((a, b) => a.customerName.localeCompare(b.customerName));

  const servicedTotalCents = customerGroups.reduce((sum, g) => sum + g.subtotalCents, 0);
  const checksTotalCents = checkLines.reduce(
    (sum, l) => sum + (l.included && l.amountCents != null ? l.amountCents : 0),
    0,
  );
  const includedTotalCents = servicedTotalCents + checksTotalCents;

  const allIncludedLines = [
    ...nonCheckLines.filter(l => l.included),
    ...checkLines.filter(l => l.included),
  ];
  const invoiceableCustomers = new Set(allIncludedLines.map(l => l.customerId));
  const missingRateCount = allIncludedLines.filter(l => l.flags.includes("no_rate")).length;
  const unparsedMinimumCount = allIncludedLines.filter(l => l.flags.includes("minimum_unparsed")).length;
  const holidayApplied = holidayName !== null && nonCheckLines.some(l => l.included && l.kind === "service" && !!l.detail?.includes("Holiday rate"));

  return {
    eventId: event.id,
    stormDate,
    holiday: { isHoliday: holidayName !== null, name: holidayName },
    accumulationCheck: {
      enabled: event.accumulationCheckEnabled,
      cents: event.accumulationCheckCents ?? DEFAULT_ACCUMULATION_CHECK_CENTS,
      scope: event.accumulationCheckScope,
    },
    customers: customerGroups,
    checks: checkLines,
    summary: {
      includedTotalCents,
      servicedTotalCents,
      checksTotalCents,
      includedChecksCount: checkLines.filter(l => l.included).length,
      totalChecksCount: checkLines.length,
      invoiceableCustomerCount: invoiceableCustomers.size,
      missingRateCount,
      unparsedMinimumCount,
      holidayApplied,
    },
  };
}

export async function runStormBillingBuild(companyId: string, eventId: string, userId: string): Promise<SnowBillingReviewPayload> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const event = await requireStorm(tx, companyId, eventId, false);
    await buildStormBillingLines(tx, companyId, event);
    await appendStormLog(tx, companyId, event.id, userId, "Billing lines built from snow contracts");
    return readStormBillingReview(companyId, event.id, tx);
  });
}

export async function patchStormBillingLine(
  companyId: string,
  eventId: string,
  lineId: string,
  input: z.infer<typeof snowBillingLinePatchInput>,
): Promise<SnowBillingLineDto> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await requireStorm(tx, companyId, eventId, false);
    const scope = and(
      eq(snowBillingLines.companyId, companyId),
      eq(snowBillingLines.snowEventId, eventId),
      eq(snowBillingLines.id, lineId),
    );
    const [existing] = await tx.select().from(snowBillingLines).where(scope).for("update");
    if (!existing) throw new SnowError(404, "Billing line not found");

    const nextQuantity = input.quantity !== undefined
      ? formatHundredthsDb(parseDecimalToHundredths(input.quantity))
      : existing.quantity;
    const nextRateCents = input.rateCents !== undefined ? input.rateCents : existing.rateCents;
    const nextDescription = input.description !== undefined ? input.description : existing.description;
    const nextIncluded = input.included !== undefined ? input.included : existing.included;

    const nextEdited = existing.kind === "added"
      ? false
      : (existing.computedQuantity != null && nextQuantity !== existing.computedQuantity)
        || nextRateCents !== existing.computedRateCents;

    let nextFlags = existing.flags.filter(f => f !== "no_rate");
    if (nextRateCents == null && existing.kind !== "added") {
      nextFlags = [...nextFlags, "no_rate"];
    }

    const [updated] = await tx.update(snowBillingLines).set({
      quantity: nextQuantity,
      rateCents: nextRateCents,
      description: nextDescription,
      included: nextIncluded,
      edited: nextEdited,
      flags: nextFlags,
      updatedAt: new Date(),
    }).where(scope).returning();

    return toLineDto(updated);
  });
}

export async function addStormBillingLine(
  companyId: string,
  eventId: string,
  userId: string,
  input: z.infer<typeof snowBillingLineCreateInput>,
): Promise<SnowBillingLineDto> {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await requireStorm(tx, companyId, eventId, false);
    const [customer] = await tx.select({ id: customers.id, name: customers.name }).from(customers).where(and(
      eq(customers.companyId, companyId),
      eq(customers.id, input.customerId),
    ));
    if (!customer) throw new SnowError(422, "Property not found in this company");

    const existing = await tx.select({ sortOrder: snowBillingLines.sortOrder }).from(snowBillingLines).where(and(
      eq(snowBillingLines.companyId, companyId),
      eq(snowBillingLines.snowEventId, eventId),
      eq(snowBillingLines.customerId, customer.id),
    ));
    const nextSortOrder = Math.max(-1, ...existing.map(l => l.sortOrder)) + 1;
    const qty = formatHundredthsDb(parseDecimalToHundredths(input.quantity));

    const [created] = await tx.insert(snowBillingLines).values({
      companyId,
      snowEventId: eventId,
      customerId: customer.id,
      termId: null,
      kind: "added",
      stopWorkId: null,
      stopId: null,
      method: null,
      rateKey: null,
      description: input.description,
      detail: input.detail ?? null,
      quantity: qty,
      unit: input.unit,
      rateCents: input.rateCents,
      computedQuantity: null,
      computedRateCents: null,
      edited: false,
      included: true,
      flags: [],
      sortOrder: nextSortOrder,
    }).returning();

    await appendStormLog(tx, companyId, eventId, userId, `${customer.name} \u00b7 added billing line "${input.description}"`);
    return toLineDto(created);
  });
}

export async function deleteStormBillingLine(
  companyId: string,
  eventId: string,
  lineId: string,
  userId: string,
): Promise<void> {
  await db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await requireStorm(tx, companyId, eventId, false);
    const scope = and(
      eq(snowBillingLines.companyId, companyId),
      eq(snowBillingLines.snowEventId, eventId),
      eq(snowBillingLines.id, lineId),
    );
    const [existing] = await tx.select().from(snowBillingLines).where(scope).for("update");
    if (!existing) throw new SnowError(404, "Billing line not found");
    if (existing.kind !== "added") {
      throw new SnowError(422, "Only added lines can be removed; exclude or edit computed lines instead");
    }
    await tx.delete(snowBillingLines).where(scope);
    await appendStormLog(tx, companyId, eventId, userId, `Removed added billing line "${existing.description}"`);
  });
}
