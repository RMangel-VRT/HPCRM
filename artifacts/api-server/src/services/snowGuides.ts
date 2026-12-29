/**
 * SG2: storm guide per property. Suggestions and prices are computed on read;
 * only a person's save writes a guide. The guide never changes a bill.
 */
import { and, eq, inArray } from "drizzle-orm";
import { customers, seasons, snowGuides, snowGuideStandards, users } from "@workspace/db";
import { snowHolidayName } from "../../../../lib/db/src/snowBillingPricing";
import {
  SNOWFALL_BANDS, SNOW_SERVICE_LEVELS, analyzeGuideHistory, cellQuantities, changedMeasures, guideCellKey,
  guideValueKey, hasGuide, priceGuide, type SnowGuideBillingBasis, type SnowGuideDetailDto, type SnowGuideListDto,
  type SnowGuidePrice, type SnowGuideSaveInput, type SnowSheetBlock, type SnowGuideStandard, type SnowHistoryRow, type SnowfallBand,
} from "../../../../lib/db/src/snowGuideContracts";
import { db, type AppTransaction } from "../db";
import { companyToday } from "../lib/companyDay";
import { customerContractProjector, findGoverningSnowTerm, loadCustomerContractInputs, type CustomerContractInputs } from "../lib/customerContractSummary";
import { readSnowBillingSettings } from "./snowBilling";
import { loadSnowHistory } from "./snowHistory";
import { lockSnowCompany, requireSnowSeason, SnowError } from "./snowTeams";

type Connection = typeof db | AppTransaction;
type Season = Awaited<ReturnType<typeof requireSnowSeason>>;

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Today, kept inside the season. */
function seasonDay(season: Season, today: string) {
  return today < season.startDate! ? season.startDate! : today > season.endDate! ? season.endDate! : today;
}
/** Guide prices are quoted without the holiday multiplier. */
function nonHoliday(date: string) {
  let day = date;
  while (snowHolidayName(day)) day = addDays(day, 1);
  return day;
}

/**
 * The governing snow term for a property in a season. With a date (SG3 passes the
 * storm's) only that date counts; otherwise today, then any later start in the season.
 */
function termFinder(inputs: CustomerContractInputs, season: Season, date: string | undefined) {
  const dates = date ? [date] : [...new Set([seasonDay(season, companyToday()), season.startDate!,
    ...inputs.terms.map(t => t.startDate).filter(d => d > season.startDate! && d <= season.endDate!).sort()])];
  const projectors = new Map<string, ReturnType<typeof customerContractProjector>>();
  return (customerId: string) => {
    for (const day of dates) {
      let project = projectors.get(day);
      if (!project) projectors.set(day, project = customerContractProjector(inputs, day));
      const term = findGoverningSnowTerm(project(customerId));
      if (term) return term;
    }
    return null;
  };
}
type Term = ReturnType<ReturnType<typeof termFinder>>;
const basisOf = (term: Term): SnowGuideBillingBasis =>
  !term ? "no_contract" : term.snowPricing === "flat_rate" ? "flat_rate" : "time_and_materials";
const ratesOf = (term: Term) => basisOf(term) === "time_and_materials" ? term!.rates : null;

/** The one rule for whether the customer sheet can be made, from the saved guide and current rates. */
function sheetBlockOf(term: Term, guide: SavedGuide | null | undefined, date: string): SnowSheetBlock | null {
  const basis = basisOf(term);
  if (basis !== "time_and_materials") return basis;
  if (!guide?.approvedAt) return "not_approved";
  const rates = ratesOf(term);
  return SNOW_SERVICE_LEVELS.some(level => SNOWFALL_BANDS.some(band =>
    priceGuide(cellQuantities(guide.standards, level, band), rates, date).cents != null)) ? null : "no_price";
}

interface SavedGuide {
  seasonId: string; seasonName: string; seasonStart: string | null; customerId: string;
  lightMaxHandHours: number | null; approvedAt: Date | null; approvedByName: string | null;
  standards: SnowGuideStandard[];
}

/** Every season's guides for the company (or one property), in two queries. */
async function loadGuides(connection: Connection, companyId: string, customerId?: string): Promise<SavedGuide[]> {
  const guides = await connection.select({ guide: snowGuides, seasonName: seasons.name, seasonStart: seasons.startDate, approvedByName: users.name })
    .from(snowGuides)
    .innerJoin(seasons, and(eq(seasons.id, snowGuides.seasonId), eq(seasons.companyId, companyId)))
    .leftJoin(users, eq(users.id, snowGuides.approvedById))
    .where(and(eq(snowGuides.companyId, companyId), customerId ? eq(snowGuides.customerId, customerId) : undefined));
  if (!guides.length) return [];
  const rows = await connection.select().from(snowGuideStandards).where(and(eq(snowGuideStandards.companyId, companyId),
    customerId ? inArray(snowGuideStandards.guideId, guides.map(g => g.guide.id)) : undefined));
  const byGuide = new Map<string, SnowGuideStandard[]>();
  for (const { companyId: _company, guideId, ...standard } of rows) {
    const list = byGuide.get(guideId) ?? []; list.push(standard); byGuide.set(guideId, list);
  }
  return guides.map(({ guide, seasonName, seasonStart, approvedByName }) => ({
    seasonId: guide.seasonId, seasonName, seasonStart, customerId: guide.customerId,
    lightMaxHandHours: guide.lightMaxHandHours, approvedAt: guide.approvedAt, approvedByName,
    standards: byGuide.get(guide.id) ?? [],
  }));
}

function previousGuide(guides: SavedGuide[], season: Season) {
  return guides.filter(g => g.approvedAt && g.seasonId !== season.id && g.seasonStart && g.seasonStart < season.startDate!)
    .sort((a, b) => b.seasonStart!.localeCompare(a.seasonStart!))[0] ?? null;
}

/** All covered properties. A fixed number of queries whatever the property count. */
export async function readSnowGuideList(companyId: string, seasonId: string, date?: string): Promise<SnowGuideListDto> {
  const season = await requireSnowSeason(db, companyId, seasonId);
  const [inputs, history, guides, settings] = await Promise.all([
    loadCustomerContractInputs(db, companyId, true),
    loadSnowHistory(companyId),
    loadGuides(db, companyId),
    readSnowBillingSettings(companyId),
  ]);
  const asOf = date ?? nonHoliday(seasonDay(season, companyToday()));
  const termOf = termFinder(inputs, season, date);
  const rowsBy = new Map<string, SnowHistoryRow[]>();
  for (const row of history) { const list = rowsBy.get(row.customerId) ?? []; list.push(row); rowsBy.set(row.customerId, list); }
  const guideBy = new Map(guides.filter(g => g.seasonId === season.id).map(g => [g.customerId, g]));

  const properties = inputs.customers.flatMap(customer => {
    const term = termOf(customer.id);
    if (!term) return [];
    const guide = guideBy.get(customer.id) ?? null;
    const analysis = analyzeGuideHistory(rowsBy.get(customer.id) ?? [], guide?.lightMaxHandHours ?? null);
    const rates = ratesOf(term);
    const fullPrices = Object.fromEntries(SNOWFALL_BANDS.map(band =>
      [band, priceGuide(cellQuantities(guide?.standards ?? [], "full", band), rates, asOf)])) as Record<SnowfallBand, SnowGuidePrice>;
    const changeSuggested = !!guide?.approvedAt && SNOW_SERVICE_LEVELS.some(level => SNOWFALL_BANDS.some(band =>
      changedMeasures(cellQuantities(guide.standards, level, band), analysis.cells[guideCellKey(level, band)].suggestion).length > 0));
    return [{
      customerId: customer.id, name: customer.name, storms: analysis.storms.length, billingBasis: basisOf(term),
      status: !guide ? "not_set" as const : guide.approvedAt ? "approved" as const : "draft" as const,
      enoughHistory: Object.values(analysis.cells).some(c => c.suggestion !== null),
      changeSuggested, fullPrices, sheetBlock: sheetBlockOf(term, guide, asOf),
    }];
  }).sort((a, b) => a.name.localeCompare(b.name) || a.customerId.localeCompare(b.customerId));

  return { season: { id: season.id, name: season.name }, asOf, tolerancePct: settings.guideTolerancePct, properties };
}

async function requireProperty(companyId: string, customerId: string) {
  const [customer] = await db.select({ id: customers.id, name: customers.name }).from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.id, customerId)));
  if (!customer) throw new SnowError(404, "Property not found");
  return customer;
}

export async function readSnowGuide(companyId: string, seasonId: string, customerId: string, date?: string): Promise<SnowGuideDetailDto> {
  const season = await requireSnowSeason(db, companyId, seasonId);
  const customer = await requireProperty(companyId, customerId);
  const [inputs, storms, guides] = await Promise.all([
    loadCustomerContractInputs(db, companyId, true),
    loadSnowHistory(companyId, [customerId]),
    loadGuides(db, companyId, customerId),
  ]);
  const term = termFinder(inputs, season, date)(customerId);
  const guide = guides.find(g => g.seasonId === season.id);
  const previous = previousGuide(guides, season);
  const asOf = date ?? nonHoliday(seasonDay(season, companyToday()));
  return {
    season: { id: season.id, name: season.name },
    asOf,
    sheetBlock: sheetBlockOf(term, guide, asOf),
    customer,
    billingBasis: basisOf(term),
    contract: term ? { agreementId: term.agreementId, termId: term.termId, label: term.label } : null,
    rates: ratesOf(term),
    storms,
    guide: guide ? {
      lightMaxHandHours: guide.lightMaxHandHours, approvedAt: guide.approvedAt?.toISOString() ?? null,
      approvedByName: guide.approvedAt ? guide.approvedByName : null, standards: guide.standards,
    } : null,
    previous: previous ? {
      season: { id: previous.seasonId, name: previous.seasonName },
      lightMaxHandHours: previous.lightMaxHandHours, standards: previous.standards,
    } : null,
  };
}

/**
 * Saves the standards on screen. Source is decided here, never taken from the client.
 * Any change clears the approval unless this save approves.
 */
export async function saveSnowGuide(companyId: string, actorId: string, seasonId: string, customerId: string,
  input: SnowGuideSaveInput): Promise<SnowGuideDetailDto> {
  await requireSnowSeason(db, companyId, seasonId);
  await requireProperty(companyId, customerId);
  const storms = await loadSnowHistory(companyId, [customerId]);
  await db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const season = await requireSnowSeason(tx, companyId, seasonId);
    const guides = await loadGuides(tx, companyId, customerId);
    const current = guides.find(g => g.seasonId === season.id);
    const cutoff = input.lightMaxHandHours === undefined ? current?.lightMaxHandHours ?? null
      : input.lightMaxHandHours === null ? null : Math.round(input.lightMaxHandHours * 100) / 100;
    const values = input.standards.map(v => ({ ...v, quantity: Math.round(v.quantity * 100) / 100 }));
    if (input.approve && !values.some(v => v.quantity > 0)) {
      throw new SnowError(422, "Enter at least one standard above 0 before approving");
    }

    const analysis = analyzeGuideHistory(storms, cutoff);
    const byKey = (list: SnowGuideStandard[] | undefined) => new Map((list ?? []).map(s => [guideValueKey(s), s]));
    const saved = byKey(current?.standards), before = byKey(previousGuide(guides, season)?.standards);
    const standards: SnowGuideStandard[] = values.map(value => {
      const key = guideValueKey(value);
      const cell = analysis.cells[guideCellKey(value.level, value.band)];
      if (cell.suggestion && (cell.suggestion[value.measure] ?? 0) === value.quantity) {
        return { ...value, source: "history", stormsUsed: cell.storms };
      }
      const kept = [saved.get(key), before.get(key)].find(s => s && s.quantity === value.quantity);
      return { ...value, source: kept?.source ?? "manual", stormsUsed: kept?.stormsUsed ?? null };
    });

    const changed = !current || current.lightMaxHandHours !== cutoff || current.standards.length !== standards.length
      || standards.some(s => saved.get(guideValueKey(s))?.quantity !== s.quantity);
    // Saving an untouched guide leaves it, and its approval, exactly as it was.
    if (!changed && (!input.approve || current?.approvedAt)) return;
    const now = new Date();
    const fields = {
      lightMaxHandHours: cutoff, updatedAt: now,
      approvedAt: input.approve ? now : null, approvedById: input.approve ? actorId : null,
    };
    const [guide] = await tx.insert(snowGuides).values({ companyId, seasonId, customerId, ...fields })
      .onConflictDoUpdate({ target: [snowGuides.companyId, snowGuides.seasonId, snowGuides.customerId], set: fields })
      .returning({ id: snowGuides.id });
    // Approving untouched standards keeps where they came from.
    if (!changed) return;
    await tx.delete(snowGuideStandards).where(and(eq(snowGuideStandards.companyId, companyId), eq(snowGuideStandards.guideId, guide.id)));
    if (standards.length) await tx.insert(snowGuideStandards).values(standards.map(s => ({ companyId, guideId: guide.id, ...s })));
  });
  return readSnowGuide(companyId, seasonId, customerId);
}
