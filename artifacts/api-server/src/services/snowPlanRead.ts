import { and, desc, eq, inArray } from "drizzle-orm";
import { customerDocuments, customerMapLayers, snowPlanNeeds, snowSiteSettings, snowTeamStops, snowPeople } from "@workspace/db";
import { db, type AppTransaction } from "../db";
import { companyToday } from "../lib/companyDay";
import { customerContractProjector, loadCustomerContractInputs, snowCoveredCustomerIds, type CustomerContractSummary } from "../lib/customerContractSummary";
import { listSnowTeams, requireSnowSeason, SnowError } from "./snowTeams";
import { documentDto } from "./customerDocuments";
import { contractDepth, coverageMismatches, effectiveTrigger, type SnowPlanProperty, type SnowPlanReadiness } from "../../../../lib/db/src/snowPlanContracts";

type Connection = typeof db | AppTransaction;
/** Own-before-parent selection belongs entirely to customerContractProjector. */
export function governingSnowTerm(summary: CustomerContractSummary | null) {
  const terms = summary?.current.filter(t => t.line === "snow" || t.line === "both") ?? [];
  if (terms.length > 1) throw new SnowError(409, "More than one governing snow contract was found. Contract ownership needs office review before planning.");
  return terms[0] ?? null;
}
export async function snowPlanCoverage(connection: Connection, companyId: string, seasonId: string) {
  const season = await requireSnowSeason(connection, companyId, seasonId);
  const asOf = season.startDate! > companyToday() ? season.startDate! : companyToday();
  const ids = await snowCoveredCustomerIds(connection, companyId, asOf);
  const inputs = await loadCustomerContractInputs(connection, companyId, true);
  const project = customerContractProjector(inputs, asOf);
  return { asOf, properties: inputs.customers.filter(p => ids.has(p.id)).map(property => {
    const term = governingSnowTerm(project(property.id));
    if (!term) throw new SnowError(409, "Contract coverage changed. Reload the snow plan.");
    return { property, term, areas: term.scope.map(s => s.serviceKey).filter(s => ["snow_walks", "snow_drives", "snow_alleys", "ice_melt"].includes(s)) };
  }) };
}
export async function readSnowPlan(companyId: string, seasonId: string, connection: Connection = db) {
  const [coverage, teams, needs, settings, maps, stops, people] = await Promise.all([
    snowPlanCoverage(connection, companyId, seasonId),
    listSnowTeams(companyId, seasonId, connection),
    connection.select().from(snowPlanNeeds).where(and(eq(snowPlanNeeds.companyId, companyId), eq(snowPlanNeeds.seasonId, seasonId))),
    connection.select().from(snowSiteSettings).where(eq(snowSiteSettings.companyId, companyId)),
    connection.select({ customerId: customerMapLayers.customerId }).from(customerMapLayers).where(and(
      eq(customerMapLayers.companyId, companyId), eq(customerMapLayers.category, "snow"), eq(customerMapLayers.isActive, "true"))),
    connection.select().from(snowTeamStops).where(eq(snowTeamStops.companyId, companyId)).orderBy(snowTeamStops.sortOrder, snowTeamStops.customerId),
    connection.select({ id: snowPeople.id, name: snowPeople.name }).from(snowPeople).where(and(eq(snowPeople.companyId, companyId), eq(snowPeople.isActive, true))),
  ]);
  const customerIds = coverage.properties.map(({ property }) => property.id);
  const documents = customerIds.length ? await connection.select().from(customerDocuments).where(and(
    eq(customerDocuments.companyId, companyId), eq(customerDocuments.category, "snow_map"),
    inArray(customerDocuments.customerId, customerIds),
  )).orderBy(desc(customerDocuments.createdAt), customerDocuments.id) : [];
  const properties: SnowPlanProperty[] = coverage.properties.map(({ property, term, areas }) => {
    const mine = needs.filter(n => n.customerId === property.id).map(n => ({ ...n,
      effectiveTrigger: effectiveTrigger(n, term), validTeam: !!n.teamId && teams.some(t => t.id === n.teamId && t.methods.includes(n.method)),
    }));
    const site = settings.find(s => s.customerId === property.id);
    const hasSnowMap = maps.some(m => m.customerId === property.id);
    const snowMapDocuments = documents.filter(d => d.customerId === property.id).map(d => documentDto(d));
    const issues: SnowPlanProperty["issues"] = [];
    if (mine.some(n => !n.validTeam)) issues.push({ code: "missing_team", reason: null });
    if (!term.snowTriggers?.trim()) issues.push({ code: "triggers", reason: "missing_wording" });
    if (mine.some(n => n.method !== "ice_melt" && contractDepth(n.method, term) == null)) issues.push({ code: "triggers", reason: "missing_depth" });
    for (const n of mine) {
      if (n.triggerOverrideInches != null) issues.push({ code: "triggers", reason: n.overrideReason });
      if (/confirm/i.test(n.scopeNote ?? "")) issues.push({ code: "triggers", reason: n.scopeNote });
    }
    if (!hasSnowMap && !snowMapDocuments.length) issues.push({ code: "map", reason: null });
    const mismatch = coverageMismatches(areas, mine.map(n => n.method));
    if (mismatch.uncoveredMethods.length || mismatch.missingAreas.length) issues.push({ code: "coverage", reason: null });
    return { id: property.id, name: property.name, street: property.street, city: property.city,
      contract: { agreementId: term.agreementId, termId: term.termId, label: term.label, snowTriggers: term.snowTriggers,
        snowWalksInches: term.snowWalksInches, snowDrivesInches: term.snowDrivesInches },
      areas, needs: mine, settings: { priorityTag: site?.priorityTag ?? null, mapRequestedOn: site?.mapRequestedOn ?? null, notes: site?.notes ?? null },
      hasSnowMap, snowMapDocuments, issues };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const count = (code: string) => properties.filter(p => p.issues.some(i => i.code === code)).length;
  const readiness: SnowPlanReadiness = {
    assignedNeeds: properties.flatMap(p => p.needs).filter(n => n.validTeam).length,
    totalNeeds: properties.reduce((sum, p) => sum + p.needs.length, 0),
    missingTeam: count("missing_team"), triggers: count("triggers"), map: count("map"),
    equipment: teams.filter(t => t.warnings.length > 0).length,
  };
  return { today: companyToday(), asOf: coverage.asOf, properties, readiness,
    teams: teams.map(t => ({ ...t, stops: stops.filter(s => s.teamId === t.id) })),
    unassignedPeople: people.filter(p => !teams.some(t => t.members.some(m => m.id === p.id))) };
}
