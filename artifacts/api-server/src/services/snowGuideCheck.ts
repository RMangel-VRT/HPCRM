/**
 * SG3: each property's storm bill next to its approved guide. Computed on read
 * from billing lines; nothing here writes a bill, a line, a quantity or a rate.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { snowGuideChecks, snowGuides, snowGuideStandards, snowStormWeather, type SnowBillingLine, type SnowEvent } from "@workspace/db";
import {
  SNOW_SERVICE_LEVELS, analyzeGuideHistory, cellQuantities, hasGuide, priceGuide, snowGuideSentence, snowfallBand,
  type SnowBillingGuideDto, type SnowGuideCheckStatus, type SnowServiceLevel,
} from "../../../../lib/db/src/snowGuideContracts";
import type { PricingTermRate } from "../../../../lib/db/src/snowBillingPricing";
import type { db, AppTransaction } from "../db";
import { loadSnowHistory } from "./snowHistory";

export interface SnowGuideCheckCustomer {
  customerId: string;
  /** Null unless billed by the hour. */
  rates: readonly PricingTermRate[] | null;
  /** Included service, ice melt and added lines; accumulation checks are left out. */
  billCents: number;
  lines: readonly Pick<SnowBillingLine, "kind" | "method" | "quantity" | "rateCents" | "included" | "flags">[];
  hoursMissing: boolean;
  invoiced: boolean;
}

function compare(billCents: number, guideCents: number, lowCents: number, highCents: number) {
  const status: SnowGuideCheckStatus = billCents > highCents ? "above" : billCents < lowCents ? "below" : "in_range";
  return { status, percentDiff: Math.round(((billCents - guideCents) / guideCents) * 100) };
}

/** The saved answer, ignored unless it was given for the direction the bill is in now. */
function answer(row: typeof snowGuideChecks.$inferSelect | undefined, status: SnowGuideCheckStatus) {
  const current = (status === "above" || status === "below") && row?.reasonDirection === status;
  const reason = current && !(status === "above" && row.reason === "less_work") ? row.reason : null;
  const note = current ? row.reasonNote : null;
  const sentence = status === "above" ? snowGuideSentence(reason, note) : null;
  return { reason, note, sentence, printOnInvoice: !!sentence && !!row?.printOnInvoice,
    complete: !!reason && (reason !== "other" || !!note?.trim()) };
}

/** Guides for the customers that have one. Everyone else is left out of the map. */
export async function readStormGuideChecks(
  connection: typeof db | AppTransaction,
  companyId: string,
  event: SnowEvent,
  stormDate: string,
  tolerancePct: number,
  customers: SnowGuideCheckCustomer[],
): Promise<Map<string, SnowBillingGuideDto>> {
  const result = new Map<string, SnowBillingGuideDto>();
  const seasonId = event.seasonId;
  if (!seasonId || !customers.length) return result;
  const checks = new Map((await connection.select().from(snowGuideChecks).where(and(
    eq(snowGuideChecks.companyId, companyId), eq(snowGuideChecks.snowEventId, event.id))))
    .map(row => [row.customerId, row]));

  // Invoiced storms are not checked again: they show what was saved with the invoice.
  for (const customer of customers.filter(c => c.invoiced)) {
    const row = checks.get(customer.customerId);
    if (!row?.frozenBand || !row.frozenLevel || !row.frozenPriceCents || row.frozenLowCents == null || row.frozenHighCents == null) continue;
    const compared = compare(customer.billCents, row.frozenPriceCents, row.frozenLowCents, row.frozenHighCents);
    const { complete: _complete, ...saved } = answer(row, compared.status);
    result.set(customer.customerId, {
      invoiced: true, seasonId, ...compared, ...saved, band: row.frozenBand, level: row.frozenLevel, availableLevels: [],
      inches: null, stormsUsed: null, guideCents: row.frozenPriceCents, lowCents: row.frozenLowCents,
      highCents: row.frozenHighCents, billCents: customer.billCents, reasonNeeded: false,
    });
  }

  const open = customers.filter(c => {
    const billed = c.lines.filter(l => l.included);
    return !c.invoiced && c.rates && !c.hoursMissing
      && c.lines.some(l => l.kind === "service" || l.kind === "ice_melt") && billed.length > 0
      && !billed.some(l => l.rateCents == null || l.flags.includes("no_rate"));
  });
  if (!open.length) return result;
  const guides = await connection.select().from(snowGuides).where(and(
    eq(snowGuides.companyId, companyId), eq(snowGuides.seasonId, seasonId), isNotNull(snowGuides.approvedAt),
    inArray(snowGuides.customerId, open.map(c => c.customerId))));
  if (!guides.length) return result;
  const [standards, weather, history] = await Promise.all([
    connection.select().from(snowGuideStandards).where(and(eq(snowGuideStandards.companyId, companyId),
      inArray(snowGuideStandards.guideId, guides.map(g => g.id)))),
    connection.select({ customerId: snowStormWeather.customerId, inches: snowStormWeather.snowfallIn }).from(snowStormWeather)
      .where(and(eq(snowStormWeather.companyId, companyId), eq(snowStormWeather.snowEventId, event.id))),
    loadSnowHistory(companyId, guides.map(g => g.customerId), connection),
  ]);

  for (const customer of open) {
    const guide = guides.find(g => g.customerId === customer.customerId);
    if (!guide) continue;
    const values = standards.filter(s => s.guideId === guide.id);
    // The guide's own cutoff wins; without one, SG2's default from past storms.
    const cutoff = guide.lightMaxHandHours
      ?? analyzeGuideHistory(history.filter(r => r.customerId === customer.customerId), null).cutoff;
    const handHours = customer.lines.filter(l => l.included && l.kind === "service" && l.method === "hand")
      .reduce((sum, l) => sum + Number(l.quantity), 0);
    const row = checks.get(customer.customerId);
    const level: SnowServiceLevel = row?.level ?? (cutoff != null && handHours < cutoff ? "light" : "full");
    const inches = weather.find(w => w.customerId === customer.customerId)?.inches ?? event.triggerInches ?? null;
    const band = inches == null ? null : snowfallBand(inches);
    const availableLevels = band ? SNOW_SERVICE_LEVELS.filter(l => hasGuide(cellQuantities(values, l, band))) : [];
    const base = {
      invoiced: false, seasonId, band, level, availableLevels, inches, billCents: customer.billCents,
      stormsUsed: null, guideCents: null, lowCents: null, highCents: null, percentDiff: null,
      reason: null, note: null, printOnInvoice: false, reasonNeeded: false, sentence: null,
    };
    if (!band) { result.set(customer.customerId, { ...base, status: "no_snowfall" }); continue; }
    const price = priceGuide(cellQuantities(values, level, band), customer.rates, stormDate);
    // A guide that cannot be priced is a missing rate, never a warning.
    if (price.missingRate) continue;
    if (!price.cents) { result.set(customer.customerId, { ...base, status: "no_guide" }); continue; }
    const tolerance = Math.round((price.cents * tolerancePct) / 100);
    const lowCents = price.cents - tolerance, highCents = price.cents + tolerance;
    const compared = compare(customer.billCents, price.cents, lowCents, highCents);
    const { complete, ...saved } = answer(row, compared.status);
    const used = values.filter(v => v.level === level && v.band === band).map(v => v.stormsUsed ?? 0);
    result.set(customer.customerId, {
      ...base, ...compared, ...saved, stormsUsed: Math.max(0, ...used) || null, guideCents: price.cents, lowCents, highCents,
      reasonNeeded: compared.status !== "in_range" && !complete,
    });
  }
  return result;
}
