import { and, asc, desc, eq, inArray, lt, ne } from "drizzle-orm";
import { companies, equipment, seasons, snowPeople, snowSeasonEquipment, snowTeamEquipment, snowTeamMembers, snowTeams, snowTeamStops, subcontractors } from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { companyToday } from "../lib/companyDay";
import { snowTeamWarnings, validSnowTeamKind, type SnowTeamInput } from "../../../../lib/db/src/snowRosterContracts";

type Connection = typeof db | AppTransaction;
type ProjectedEquipment = {
  id: string; companyId: string; teamId: string; equipmentId: string | null; seasonEquipmentId: string | null;
  name: string; snowRole: string | null; status: string; ownership: string; rentalTo: string | null;
  year?: number | null; make?: string | null; model?: string | null; licensePlate?: string | null;
};
export class SnowError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
/** One gate for roster edits, assignment moves, deletion and seasonal copy.
 * Season is deliberately not duplicated onto assignment owners.
 */
export async function lockSnowCompany(tx: AppTransaction, companyId: string) {
  const [company] = await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for("update");
  if (!company) throw new SnowError(404, "Company not found");
}
export async function requireSnowSeason(connection: Connection, companyId: string, seasonId: string) {
  const [season] = await connection.select().from(seasons).where(and(eq(seasons.id, seasonId), eq(seasons.companyId, companyId)));
  if (!season?.startDate || !season.endDate || season.startDate > season.endDate) throw new SnowError(404, "Dated season not found");
  return season;
}
export async function listSnowTeams(companyId: string, seasonId: string, connection: Connection = db) {
  const season = await requireSnowSeason(connection, companyId, seasonId);
  const teams = await connection.select().from(snowTeams).where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, seasonId)))
    .orderBy(asc(snowTeams.sortOrder), asc(snowTeams.name), asc(snowTeams.id));
  if (!teams.length) return [];
  const teamIds = teams.map(t => t.id);
  const [members, links, people, owned, seasonal, subs, stops] = await Promise.all([
    connection.select().from(snowTeamMembers).where(and(eq(snowTeamMembers.companyId, companyId), inArray(snowTeamMembers.teamId, teamIds))),
    connection.select().from(snowTeamEquipment).where(and(eq(snowTeamEquipment.companyId, companyId), inArray(snowTeamEquipment.teamId, teamIds))),
    connection.select().from(snowPeople).where(eq(snowPeople.companyId, companyId)),
    connection.select({ id: equipment.id, name: equipment.name, snowRole: equipment.snowRole, status: equipment.status,
      year: equipment.year, make: equipment.make, model: equipment.model, licensePlate: equipment.licensePlate }).from(equipment).where(eq(equipment.companyId, companyId)),
    connection.select().from(snowSeasonEquipment).where(and(eq(snowSeasonEquipment.companyId, companyId), eq(snowSeasonEquipment.seasonId, seasonId))),
    connection.select({ id: subcontractors.id, name: subcontractors.name, hasAppLogin: subcontractors.hasAppLogin,
      coiFilePath: subcontractors.coiFilePath, coiExpiresOn: subcontractors.coiExpiresOn }).from(subcontractors).where(eq(subcontractors.companyId, companyId)),
    connection.select({ teamId: snowTeamStops.teamId }).from(snowTeamStops).where(and(eq(snowTeamStops.companyId, companyId), inArray(snowTeamStops.teamId, teamIds))),
  ]);
  const today = companyToday();
  return teams.map(team => {
    const items = links.filter(l => l.teamId === team.id).flatMap<ProjectedEquipment>(link => {
      if (link.equipmentId) {
        const item = owned.find(e => e.id === link.equipmentId);
        return item ? [{ ...link, ...item, id: link.id, ownership: "owned", rentalTo: null }] : [];
      }
      const item = seasonal.find(e => e.id === link.seasonEquipmentId);
      return item ? [{ ...link, name: item.name, snowRole: item.snowRole, status: "active", ownership: item.ownership, rentalTo: item.rentalTo }] : [];
    });
    const sub = subs.find(s => s.id === team.subcontractorId) ?? null;
    return { ...team,
      members: members.filter(m => m.teamId === team.id).flatMap(m => people.filter(p => p.id === m.personId)),
      equipment: items,
      // No raw private path is needed by Snow viewers.
      subcontractor: sub ? { ...sub, coiFilePath: sub.coiFilePath ? "available" : null } : null,
      warnings: snowTeamWarnings(team, items, season.endDate!, sub, today), propertyCount: stops.filter(s => s.teamId === team.id).length };
  });
}
async function validateReferences(tx: AppTransaction, companyId: string, seasonId: string, value: {
  personIds: string[]; equipmentIds: string[]; seasonEquipmentIds: string[]; subcontractorId?: string | null;
}) {
  const persons = value.personIds.length ? await tx.select({ id: snowPeople.id }).from(snowPeople)
    .where(and(eq(snowPeople.companyId, companyId), inArray(snowPeople.id, value.personIds))) : [];
  if (persons.length !== value.personIds.length) throw new SnowError(422, "Snow person not found in this company");
  const assets = value.equipmentIds.length ? await tx.select({ id: equipment.id, snowRole: equipment.snowRole }).from(equipment)
    .where(and(eq(equipment.companyId, companyId), inArray(equipment.id, value.equipmentIds))) : [];
  if (assets.length !== value.equipmentIds.length || assets.some(a => !a.snowRole)) throw new SnowError(422, "Equipment must belong to this company and have a snow role");
  const gear = value.seasonEquipmentIds.length ? await tx.select({ id: snowSeasonEquipment.id }).from(snowSeasonEquipment)
    .where(and(eq(snowSeasonEquipment.companyId, companyId), eq(snowSeasonEquipment.seasonId, seasonId), inArray(snowSeasonEquipment.id, value.seasonEquipmentIds))) : [];
  if (gear.length !== value.seasonEquipmentIds.length) throw new SnowError(422, "Season equipment not found in this company and season");
  if (value.subcontractorId) {
    const [sub] = await tx.select({ id: subcontractors.id }).from(subcontractors)
      .where(and(eq(subcontractors.companyId, companyId), eq(subcontractors.id, value.subcontractorId)));
    if (!sub) throw new SnowError(422, "Subcontractor not found in this company");
  }
}
const dedupe = (ids: string[]) => [...new Set(ids)];
export async function saveSnowTeam(companyId: string, seasonId: string, input: Partial<SnowTeamInput>, id?: string) {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await requireSnowSeason(tx, companyId, seasonId);
    const scope = and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, seasonId), id ? eq(snowTeams.id, id) : undefined);
    const current = id ? (await tx.select().from(snowTeams).where(scope))[0] : undefined;
    if (id && !current) throw new SnowError(404, "Snow team not found");
    const { personIds: sentPeople, equipmentIds: sentAssets, seasonEquipmentIds: sentGear,
      leaderReplacements = [], ...scalar } = input;
    const merged = { ...current, ...scalar };
    if (!merged.name || !merged.kind || !validSnowTeamKind(merged as { kind: string })) throw new SnowError(422, "Crew teams require a leader; subcontractor teams require a subcontractor");
    const oldMembers = current ? await tx.select().from(snowTeamMembers).where(and(eq(snowTeamMembers.companyId, companyId), eq(snowTeamMembers.teamId, current.id))) : [];
    const oldLinks = current ? await tx.select().from(snowTeamEquipment).where(and(eq(snowTeamEquipment.companyId, companyId), eq(snowTeamEquipment.teamId, current.id))) : [];
    const personIds = dedupe([...(sentPeople ?? oldMembers.map(m => m.personId)), ...(merged.leaderPersonId ? [merged.leaderPersonId] : [])]);
    const equipmentIds = dedupe(sentAssets ?? oldLinks.flatMap(l => l.equipmentId ? [l.equipmentId] : []));
    const seasonEquipmentIds = dedupe(sentGear ?? oldLinks.flatMap(l => l.seasonEquipmentId ? [l.seasonEquipmentId] : []));
    const peerTeams = await tx.select().from(snowTeams).where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, seasonId), id ? ne(snowTeams.id, id) : undefined));
    const replacements = new Map(leaderReplacements.map(r => [r.teamId, r.personId]));
    const replacementPeople = leaderReplacements.map(r => r.personId);
    if (replacements.size !== leaderReplacements.length || dedupe(replacementPeople).length !== replacementPeople.length
      || replacementPeople.some(personId => personIds.includes(personId))) {
      throw new SnowError(422, "Each replacement leader must have exactly one team and cannot join the team being saved");
    }
    for (const replacement of leaderReplacements) {
      if (!peerTeams.some(t => t.id === replacement.teamId && t.kind === "crew")) {
        throw new SnowError(422, "Replacement team not found in this company and season");
      }
    }
    await validateReferences(tx, companyId, seasonId, {
      personIds: dedupe([...personIds, ...replacementPeople]), equipmentIds, seasonEquipmentIds,
      subcontractorId: merged.subcontractorId,
    });
    // Replacement leaders are assignments too. Validate the entire final assignment
    // graph before writing, including chained leader transfers submitted by API clients.
    for (const peer of peerTeams) {
      if (!peer.leaderPersonId) continue;
      const replacementDestination = leaderReplacements.find(r => r.personId === peer.leaderPersonId)?.teamId;
      const leaderLeaves = personIds.includes(peer.leaderPersonId)
        || (replacementDestination !== undefined && replacementDestination !== peer.id);
      if (leaderLeaves && !replacements.has(peer.id)) {
        throw new SnowError(409, "Choose a replacement leader for every crew whose leader is moving");
      }
    }
    const [team] = current
      ? await tx.update(snowTeams).set({ ...scalar, updatedAt: new Date() }).where(scope).returning()
      : await tx.insert(snowTeams).values({ ...scalar, name: merged.name, kind: merged.kind, companyId, seasonId }).returning();
    const peers = peerTeams.map(t => t.id);
    const movedPeople = [...personIds, ...replacementPeople];
    if (peers.length && movedPeople.length) await tx.delete(snowTeamMembers).where(and(eq(snowTeamMembers.companyId, companyId),
      inArray(snowTeamMembers.teamId, peers), inArray(snowTeamMembers.personId, movedPeople)));
    for (const replacement of leaderReplacements) {
      await tx.update(snowTeams).set({ leaderPersonId: replacement.personId, updatedAt: new Date() })
        .where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, seasonId), eq(snowTeams.id, replacement.teamId)));
      await tx.insert(snowTeamMembers).values({ companyId, teamId: replacement.teamId, personId: replacement.personId });
    }
    if (peers.length && equipmentIds.length) await tx.delete(snowTeamEquipment).where(and(eq(snowTeamEquipment.companyId, companyId),
      inArray(snowTeamEquipment.teamId, peers), inArray(snowTeamEquipment.equipmentId, equipmentIds)));
    if (peers.length && seasonEquipmentIds.length) await tx.delete(snowTeamEquipment).where(and(eq(snowTeamEquipment.companyId, companyId),
      inArray(snowTeamEquipment.teamId, peers), inArray(snowTeamEquipment.seasonEquipmentId, seasonEquipmentIds)));
    await tx.delete(snowTeamMembers).where(and(eq(snowTeamMembers.companyId, companyId), eq(snowTeamMembers.teamId, team.id)));
    await tx.delete(snowTeamEquipment).where(and(eq(snowTeamEquipment.companyId, companyId), eq(snowTeamEquipment.teamId, team.id)));
    if (personIds.length) await tx.insert(snowTeamMembers).values(personIds.map(personId => ({ companyId, teamId: team.id, personId })));
    const links = [...equipmentIds.map(equipmentId => ({ companyId, teamId: team.id, equipmentId, seasonEquipmentId: null })),
      ...seasonEquipmentIds.map(seasonEquipmentId => ({ companyId, teamId: team.id, equipmentId: null, seasonEquipmentId }))];
    if (links.length) await tx.insert(snowTeamEquipment).values(links);
    return (await listSnowTeams(companyId, seasonId, tx)).find(t => t.id === team.id)!;
  });
}
export async function copySnowTeams(companyId: string, seasonId: string) {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const target = await requireSnowSeason(tx, companyId, seasonId);
    const [existing] = await tx.select({ id: snowTeams.id }).from(snowTeams).where(and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, seasonId)));
    if (existing) throw new SnowError(409, "Copy is only available for a season without teams");
    const sources = await tx.select({ season: seasons }).from(seasons).innerJoin(snowTeams, and(eq(snowTeams.companyId, companyId), eq(snowTeams.seasonId, seasons.id)))
      .where(and(eq(seasons.companyId, companyId), lt(seasons.startDate, target.startDate!))).orderBy(desc(seasons.startDate), asc(seasons.id));
    const source = sources.find(s => s.season.endDate && s.season.startDate && s.season.startDate <= s.season.endDate)?.season;
    if (!source) throw new SnowError(404, "No earlier season has teams to copy");
    const teams = await listSnowTeams(companyId, source.id, tx);
    for (const team of teams) {
      const [copy] = await tx.insert(snowTeams).values({
        companyId, seasonId, name: team.name, kind: team.kind, color: team.color, methods: team.methods,
        leaderPersonId: team.leaderPersonId, subcontractorId: team.subcontractorId, sortOrder: team.sortOrder,
      }).returning();
      if (team.members.length) await tx.insert(snowTeamMembers).values(team.members.map(person => ({ companyId, teamId: copy.id, personId: person.id })));
      const owned = team.equipment.filter(e => e.equipmentId);
      if (owned.length) await tx.insert(snowTeamEquipment).values(owned.map(e => ({ companyId, teamId: copy.id, equipmentId: e.equipmentId })));
    }
    return listSnowTeams(companyId, seasonId, tx);
  });
}
