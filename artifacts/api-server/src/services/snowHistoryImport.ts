/**
 * SG1: loads past snow invoices from QuickBooks, rebuilds storms from NOAA
 * snowfall and matches the two. QuickBooks is read-only here (GET only), every
 * outside read finishes before the single write transaction, and nothing it
 * writes can be billed.
 */
import { and, eq, inArray, isNotNull, lt, ne, notInArray, sql } from "drizzle-orm";
import {
  customers, invoices, qboConnections, snowHistoryImports, snowHistoryInvoices, snowHistoryLines, snowHistoryStorms,
} from "@workspace/db";
import { currentWinter, defaultWinterRange, SNOW_HISTORY_MIN_WINTER, winterBounds,
  type SnowHistoryImportCounts, type SnowHistoryImportDto, type SnowHistoryLineKind, type SnowWorkMeasure,
} from "../../../../lib/db/src/snowGuideContracts";
import { isCalendarDate } from "../../../../lib/db/src/schema/calendarDate";
import { db, type AppTransaction } from "../db";
import { addCalendarDays, companyToday } from "../lib/companyDay";
import { dailySnowfall, type DailySnowfallStation, type NoaaFetchOptions } from "./noaaWeather";
import { qboRequest } from "./qboClient";
import { logQboDiagnostic, qboNoReplySummary, readQboReply } from "./qboDiagnostics";
import { lockSnowCompany, SnowError } from "./snowTeams";

export interface SnowHistoryDeps {
  request?: typeof qboRequest;
  fetchImpl?: NoaaFetchOptions["fetchImpl"];
  now?: () => Date;
}

/** A running import that stops beating (server restart, crash) is reported as failed. */
export const IMPORT_STALE_MS = 60_000;
const HEARTBEAT_MS = 5_000;
export const SNOWFALL_CHUNK_DAYS = 60;
export const OBSERVER_RADIUS_MI = 25;
/** Invoices dated early October can belong to a late-September storm. */
const LOOKBACK_DAYS = 8;

export type ImportFailedPart = NonNullable<SnowHistoryImportDto["failedPart"]>;
export class SnowHistoryReadError extends Error {
  constructor(public part: ImportFailedPart, public detail: string) { super(`${part}: ${detail}`); }
}

// ── Classification ────────────────────────────────────────────────────

const SNOW_ITEM_PREFIXES = ["snow removal", "snow - ", "ice slicer", "ice melt bucket", "skid loader"];
export const isSnowItemName = (fullName: string) => SNOW_ITEM_PREFIXES.some(p => fullName.toLowerCase().startsWith(p));

const RULES: { words: string[]; kind: SnowHistoryLineKind; measure: SnowWorkMeasure | null }[] = [
  { words: ["check"], kind: "check", measure: null },
  { words: ["slicer", "bucket", "haul"], kind: "other", measure: null },
  { words: ["application"], kind: "work", measure: "ice_melt" },
  { words: ["ice melt"], kind: "work", measure: "ice_melt_lbs" },
  { words: ["shovel"], kind: "work", measure: "hand" },
  { words: ["atv"], kind: "work", measure: "atv" },
  { words: ["skid", "dingo"], kind: "work", measure: "skid" },
  { words: ["blower"], kind: "work", measure: "snowblower" },
  { words: ["plow", "service truck"], kind: "work", measure: "plow" },
];
/** Item name and description together; first matching rule wins. */
export function classifySnowLine(itemName: string, description: string): { kind: SnowHistoryLineKind; measure: SnowWorkMeasure | null } {
  const text = `${itemName} ${description}`.toLowerCase();
  const rule = RULES.find(r => r.words.some(w => text.includes(w)));
  return rule ? { kind: rule.kind, measure: rule.measure } : { kind: "other", measure: null };
}

// ── QuickBooks reads (GET only) ───────────────────────────────────────

type Raw = Record<string, unknown>;
interface QboContext { companyId: string; conn: { realmId: string; environment: string }; request: typeof qboRequest }

async function readQbo(ctx: QboContext, entity: "Item" | "Invoice" | "CreditMemo", where: string, detail: string): Promise<Raw[]> {
  const all: Raw[] = [];
  const context = { companyId: ctx.companyId, operation: "snow_history_read", entity, detail };
  const fail = () => new SnowHistoryReadError("quickbooks", detail);
  for (let start = 1; ; start += 1000) {
    const query = `SELECT * FROM ${entity} WHERE ${where} STARTPOSITION ${start} MAXRESULTS 1000`;
    let response: Response;
    try { response = await ctx.request(ctx.companyId, "GET", `/query?query=${encodeURIComponent(query)}`, undefined, ctx.conn); }
    catch (error) { logQboDiagnostic(context, qboNoReplySummary(error, "snow_history_read")); throw fail(); }
    const reply = await readQboReply(response, "snow_history_read");
    if (reply.diagnostic) logQboDiagnostic(context, reply.diagnostic);
    const body = reply.body as { Fault?: unknown; QueryResponse?: Record<string, unknown> } | undefined;
    if (!response.ok || reply.parseError || !body || body.Fault || !body.QueryResponse) throw fail();
    const rows = body.QueryResponse[entity] ?? [];
    if (!Array.isArray(rows)) throw fail();
    all.push(...rows as Raw[]);
    if (rows.length < 1000) return all;
    if (start > 100_000) throw fail();
  }
}

function toCents(value: unknown, detail: string): number {
  const n = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) throw new SnowHistoryReadError("quickbooks", detail);
  return Math.round(n * 100);
}

export interface HistoryLine {
  qboLineId: string; itemName: string; description: string; kind: SnowHistoryLineKind; measure: SnowWorkMeasure | null;
  quantity: string | null; rateCents: number | null; amountCents: number; sortOrder: number;
}
export interface HistoryInvoice {
  qboInvoiceId: string; docNumber: string; invoiceDate: string; qboCustomerId: string; qboCustomerName: string;
  totalCents: number; lines: HistoryLine[];
}

/** Sales item lines of an invoice or credit memo, including those bundled in a group. */
function itemLines(raw: unknown): Raw[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Raw[]).flatMap(line => line.DetailType === "GroupLineDetail"
    ? itemLines((line.GroupLineDetail as Raw | undefined)?.Line)
    : line.DetailType === "SalesItemLineDetail" ? [line] : []);
}

function snowLines(raw: Raw, items: Map<string, string>, detail: string): HistoryLine[] {
  return itemLines(raw.Line).flatMap((line, index) => {
    const sales = (line.SalesItemLineDetail ?? {}) as { ItemRef?: { value?: string; name?: string }; Qty?: unknown; UnitPrice?: unknown };
    const itemName = items.get(String(sales.ItemRef?.value)) ?? sales.ItemRef?.name ?? "";
    if (!isSnowItemName(itemName)) return [];
    const description = typeof line.Description === "string" ? line.Description : "";
    const quantity = Number(sales.Qty), rate = Number(sales.UnitPrice);
    return [{
      qboLineId: typeof line.Id === "string" && line.Id ? line.Id : `line-${index}`,
      itemName, description, ...classifySnowLine(itemName, description),
      quantity: sales.Qty != null && Number.isFinite(quantity) ? quantity.toFixed(2) : null,
      rateCents: sales.UnitPrice != null && Number.isFinite(rate) ? Math.round(rate * 100) : null,
      amountCents: toCents(line.Amount, detail), sortOrder: index,
    }];
  });
}

export function parseHistoryInvoice(raw: Raw, items: Map<string, string>, detail: string): HistoryInvoice {
  const ref = raw.CustomerRef as { value?: string; name?: string } | undefined;
  if (typeof raw.Id !== "string" || !raw.Id || typeof raw.TxnDate !== "string" || !isCalendarDate(raw.TxnDate) || !ref?.value)
    throw new SnowHistoryReadError("quickbooks", detail);
  return {
    qboInvoiceId: raw.Id, docNumber: typeof raw.DocNumber === "string" ? raw.DocNumber : "", invoiceDate: raw.TxnDate,
    qboCustomerId: ref.value, qboCustomerName: ref.name ?? ref.value,
    totalCents: toCents(raw.TotalAmt, detail), lines: snowLines(raw, items, detail),
  };
}

/** Each winter month from Oct to May, as [start, nextMonthStart), up to today. */
export function winterMonths(fromWinter: number, toWinter: number, today: string) {
  const months: { label: string; start: string; end: string }[] = [];
  for (let winter = fromWinter; winter <= toWinter; winter++) {
    for (let i = 0; i < 8; i++) {
      const month = (9 + i) % 12 + 1, year = i < 3 ? winter : winter + 1;
      const start = `${year}-${String(month).padStart(2, "0")}-01`;
      if (start > today) continue;
      const end = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
      months.push({ label: start.slice(0, 7), start, end });
    }
  }
  return months;
}

async function readQuickBooks(ctx: QboContext, fromWinter: number, toWinter: number, today: string) {
  const items = new Map((await readQbo(ctx, "Item", "Active IN (true, false)", "Item"))
    .map(item => [String(item.Id), String(item.FullyQualifiedName ?? item.Name ?? "")]));
  const found = new Map<string, HistoryInvoice>();
  const memos = new Set<string>();
  for (const month of winterMonths(fromWinter, toWinter, today)) {
    const where = `TxnDate >= '${month.start}' AND TxnDate < '${month.end}'`;
    for (const raw of await readQbo(ctx, "Invoice", where, `Invoice ${month.label}`)) {
      const invoice = parseHistoryInvoice(raw, items, `Invoice ${month.label}`);
      if (invoice.lines.length) found.set(invoice.qboInvoiceId, invoice);
    }
    for (const raw of await readQbo(ctx, "CreditMemo", where, `CreditMemo ${month.label}`)) {
      if (snowLines(raw, items, `CreditMemo ${month.label}`).length) memos.add(String(raw.Id));
    }
  }
  return { invoices: [...found.values()], creditMemos: memos.size };
}

// ── Storms from snowfall ──────────────────────────────────────────────

export interface BuiltStorm {
  startDate: string; endDate: string; snowfallIn: number; snowfallLowIn: number; snowfallHighIn: number; observerCount: number;
}
const round1 = (n: number) => Math.round(n * 10) / 10;
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
export function dateRange(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addCalendarDays(d, 1)) out.push(d);
  return out;
}

/**
 * A storm is a run of days whose observer median is 0.1" or more, joined across
 * at most one dry day. Its totals add each observer's days plus the following
 * day (many report at 7 AM). Storms under 0.4" are dropped.
 */
export function buildStorms(stations: Pick<DailySnowfallStation, "values">[], dates: string[]): BuiltStorm[] {
  const wet = dates.filter(date => {
    const reports = stations.flatMap(s => s.values[date] && !s.values[date].trace ? [s.values[date].valueIn] : []);
    return reports.length > 0 && median(reports) >= 0.1;
  });
  const runs: { start: string; end: string }[] = [];
  for (const date of wet) {
    const last = runs[runs.length - 1];
    if (last && date <= addCalendarDays(last.end, 2)) last.end = date;
    else runs.push({ start: date, end: date });
  }
  return runs.flatMap((run, i) => {
    const days = dateRange(run.start, run.end);
    const next = addCalendarDays(run.end, 1);
    const counted = next === runs[i + 1]?.start ? days : [...days, next];
    const totals = stations.filter(s => days.some(d => s.values[d]))
      .map(s => round1(counted.reduce((sum, d) => sum + (s.values[d]?.valueIn ?? 0), 0)));
    if (!totals.length) return [];
    const snowfallIn = round1(median(totals));
    if (snowfallIn < 0.4) return [];
    return [{ startDate: run.start, endDate: run.end, snowfallIn,
      snowfallLowIn: Math.min(...totals), snowfallHighIn: Math.max(...totals), observerCount: totals.length }];
  });
}

/** Reads `dates` in pieces (dailySnowfall returns at most 60 days per call) and joins each observer. */
export async function readSnowfall(lat: number, lng: number, dates: string[], options: Pick<NoaaFetchOptions, "fetchImpl"> = {}) {
  const dLat = OBSERVER_RADIUS_MI / 69 + 0.01;
  const dLng = OBSERVER_RADIUS_MI / (69 * Math.cos(lat * Math.PI / 180)) + 0.01;
  const bbox = [lng - dLng, lat - dLat, lng + dLng, lat + dLat].map(n => Number(n.toFixed(4))) as [number, number, number, number];
  const stations = new Map<string, DailySnowfallStation>();
  for (let i = 0; i < dates.length; i += SNOWFALL_CHUNK_DAYS) {
    const chunk = dates.slice(i, i + SNOWFALL_CHUNK_DAYS);
    const detail = `${chunk[0]} – ${chunk[chunk.length - 1]}`;
    let found: DailySnowfallStation[];
    try { found = await dailySnowfall(lat, lng, chunk, { ...options, bbox }); }
    catch { throw new SnowHistoryReadError("noaa", detail); }
    const near = found.filter(s => s.distanceMi <= OBSERVER_RADIUS_MI);
    // Two weeks or more with no report from any observer is a failed read, not a dry spell.
    if (chunk.length >= 14 && !near.some(s => Object.keys(s.values).length)) throw new SnowHistoryReadError("noaa", detail);
    for (const station of near) {
      const key = `${station.sid}|${station.name}`;
      const known = stations.get(key);
      if (known) Object.assign(known.values, station.values);
      else stations.set(key, { ...station, values: { ...station.values } });
    }
  }
  return [...stations.values()];
}

async function readStorms(companyId: string, fromWinter: number, toWinter: number, today: string, deps: SnowHistoryDeps) {
  const located = await db.select({ lat: customers.locationLat, lng: customers.locationLng }).from(customers).where(and(
    eq(customers.companyId, companyId), eq(customers.status, "active"), ne(customers.active, "false"),
    isNotNull(customers.locationLat), isNotNull(customers.locationLng)));
  if (!located.length) throw new SnowHistoryReadError("locations", "");
  const lat = located.reduce((n, c) => n + c.lat!, 0) / located.length;
  const lng = located.reduce((n, c) => n + c.lng!, 0) / located.length;
  const storms: BuiltStorm[] = [];
  const windows: { start: string; end: string }[] = [];
  for (let winter = fromWinter; winter <= toWinter; winter++) {
    const bounds = winterBounds(winter);
    const start = addCalendarDays(bounds.start, -LOOKBACK_DAYS);
    const end = bounds.end < today ? bounds.end : today;
    if (start > end) continue;
    const dates = dateRange(start, end);
    const after = addCalendarDays(end, 1);
    const stations = await readSnowfall(lat, lng, after <= today ? [...dates, after] : dates, deps);
    storms.push(...buildStorms(stations, dates));
    windows.push({ start, end });
  }
  return { storms, windows };
}

// ── Matching ──────────────────────────────────────────────────────────

/** Invoices are usually written 0 to 4 days after the snow; allow 8 after the storm ends. */
export function matchInvoice<S extends { id: string; startDate: string; endDate: string }>(invoiceDate: string, storms: S[]) {
  const earliestEnd = addCalendarDays(invoiceDate, -8);
  const candidates = storms.filter(s => s.startDate <= invoiceDate && s.endDate >= earliestEnd)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  return {
    stormId: candidates[candidates.length - 1]?.id ?? null,
    matchStatus: candidates.length === 1 ? "auto" as const : "needs_review" as const,
  };
}

// ── Save ──────────────────────────────────────────────────────────────

const chunks = <T>(rows: T[], size = 500) => Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));

async function save(tx: AppTransaction, companyId: string, read: { invoices: HistoryInvoice[]; creditMemos: number },
  built: { storms: BuiltStorm[]; windows: { start: string; end: string }[] }, now: Date): Promise<SnowHistoryImportCounts> {
  const owned = new Set((await tx.select({ id: invoices.qboInvoiceId }).from(invoices)
    .where(and(eq(invoices.companyId, companyId), isNotNull(invoices.qboInvoiceId)))).map(r => r.id));
  const external = read.invoices.filter(i => !owned.has(i.qboInvoiceId));
  const kept = external.filter(i => i.totalCents !== 0);

  for (const batch of chunks(built.storms)) {
    await tx.insert(snowHistoryStorms).values(batch.map(s => ({ ...s, companyId, updatedAt: now }))).onConflictDoUpdate({
      target: [snowHistoryStorms.companyId, snowHistoryStorms.startDate],
      set: { endDate: sql`excluded.end_date`, snowfallIn: sql`excluded.snowfall_in`, snowfallLowIn: sql`excluded.snowfall_low_in`,
        snowfallHighIn: sql`excluded.snowfall_high_in`, observerCount: sql`excluded.observer_count`, updatedAt: now },
    });
  }
  const all = await tx.select().from(snowHistoryStorms).where(eq(snowHistoryStorms.companyId, companyId));
  // Storms inside a rebuilt winter that snowfall no longer produces.
  const starts = new Set(built.storms.map(s => s.startDate));
  const stale = new Set(all.filter(s => !starts.has(s.startDate) && built.windows.some(w => s.startDate >= w.start && s.startDate <= w.end))
    .map(s => s.id));
  const candidates = all.filter(s => !stale.has(s.id));

  const existing = new Map((await tx.select().from(snowHistoryInvoices).where(eq(snowHistoryInvoices.companyId, companyId)))
    .map(r => [r.qboInvoiceId, r]));
  let needsReview = 0;
  const values = kept.map(invoice => {
    const before = existing.get(invoice.qboInvoiceId);
    const personSet = before?.matchStatus === "confirmed" || before?.matchStatus === "excluded";
    const match = personSet
      ? { stormId: before.stormId, matchStatus: before.matchStatus, matchedById: before.matchedById, matchedAt: before.matchedAt }
      : { ...matchInvoice(invoice.invoiceDate, candidates), matchedById: null, matchedAt: null };
    if (match.matchStatus === "needs_review") needsReview++;
    return { companyId, qboInvoiceId: invoice.qboInvoiceId, docNumber: invoice.docNumber, invoiceDate: invoice.invoiceDate,
      qboCustomerId: invoice.qboCustomerId, qboCustomerName: invoice.qboCustomerName, importedAt: now, ...match };
  });
  const ids = new Map<string, string>();
  for (const batch of chunks(values)) {
    const saved = await tx.insert(snowHistoryInvoices).values(batch).onConflictDoUpdate({
      target: [snowHistoryInvoices.companyId, snowHistoryInvoices.qboInvoiceId],
      set: { docNumber: sql`excluded.doc_number`, invoiceDate: sql`excluded.invoice_date`, qboCustomerId: sql`excluded.qbo_customer_id`,
        qboCustomerName: sql`excluded.qbo_customer_name`, stormId: sql`excluded.storm_id`, matchStatus: sql`excluded.match_status`,
        matchedById: sql`excluded.matched_by_id`, matchedAt: sql`excluded.matched_at`, importedAt: now },
    }).returning({ id: snowHistoryInvoices.id, qboInvoiceId: snowHistoryInvoices.qboInvoiceId });
    for (const row of saved) ids.set(row.qboInvoiceId, row.id);
  }
  for (const batch of chunks([...ids.values()])) {
    await tx.delete(snowHistoryLines).where(and(eq(snowHistoryLines.companyId, companyId), inArray(snowHistoryLines.historyInvoiceId, batch)));
  }
  const lines = kept.flatMap(invoice => invoice.lines.map(line => ({ ...line, companyId, historyInvoiceId: ids.get(invoice.qboInvoiceId)! })));
  for (const batch of chunks(lines)) await tx.insert(snowHistoryLines).values(batch);

  // Never delete a storm that still has invoices.
  if (stale.size) {
    const used = tx.select({ id: snowHistoryInvoices.stormId }).from(snowHistoryInvoices)
      .where(and(eq(snowHistoryInvoices.companyId, companyId), isNotNull(snowHistoryInvoices.stormId)));
    await tx.delete(snowHistoryStorms).where(and(eq(snowHistoryStorms.companyId, companyId),
      inArray(snowHistoryStorms.id, [...stale]), notInArray(snowHistoryStorms.id, used)));
  }
  return { invoices: kept.length, storms: built.storms.length, needsReview, skippedCrm: read.invoices.length - external.length,
    skippedZero: external.length - kept.length, creditMemos: read.creditMemos };
}

// ── Background run and status ─────────────────────────────────────────

export function toImportDto(row: typeof snowHistoryImports.$inferSelect): SnowHistoryImportDto {
  return {
    id: row.id, status: row.status, fromWinter: row.fromWinter, toWinter: row.toWinter,
    counts: (row.counts ?? null) as SnowHistoryImportCounts | null, failedPart: row.failedPart, error: row.error,
    startedAt: row.startedAt.toISOString(), finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

export async function expireStaleImports(companyId: string, connection: typeof db | AppTransaction = db, now = new Date()) {
  await connection.update(snowHistoryImports).set({ status: "failed", failedPart: "restart", finishedAt: now })
    .where(and(eq(snowHistoryImports.companyId, companyId), eq(snowHistoryImports.status, "running"),
      lt(snowHistoryImports.heartbeatAt, new Date(now.getTime() - IMPORT_STALE_MS))));
}

async function run(companyId: string, importId: string, ctx: QboContext, fromWinter: number, toWinter: number, deps: SnowHistoryDeps) {
  const mine = and(eq(snowHistoryImports.id, importId), eq(snowHistoryImports.companyId, companyId), eq(snowHistoryImports.status, "running"));
  const beat = setInterval(() => {
    void db.update(snowHistoryImports).set({ heartbeatAt: new Date() }).where(mine).catch(() => {});
  }, HEARTBEAT_MS);
  try {
    const now = deps.now?.() ?? new Date(), today = companyToday(now);
    const read = await readQuickBooks(ctx, fromWinter, toWinter, today);
    const built = await readStorms(companyId, fromWinter, toWinter, today, deps);
    await db.transaction(async tx => {
      await lockSnowCompany(tx, companyId);
      const [claim] = await tx.select().from(snowHistoryImports).where(mine).for("update");
      // Expired while we were reading: a newer import may own the history now.
      if (!claim) return;
      const counts = await save(tx, companyId, read, built, now);
      await tx.update(snowHistoryImports).set({ status: "done", counts, finishedAt: new Date() }).where(mine);
    });
  } catch (error) {
    const known = error instanceof SnowHistoryReadError ? error : null;
    if (!known) console.error(`[snowHistory] import ${importId} failed:`, error);
    await db.update(snowHistoryImports).set({ status: "failed", failedPart: known?.part ?? "save",
      error: known?.detail || null, finishedAt: new Date() }).where(mine);
  } finally {
    clearInterval(beat);
  }
}

/** Claims the company's one running import and starts it without waiting. */
export async function startSnowHistoryImport(companyId: string, actorId: string,
  input: { fromWinter?: number; toWinter?: number }, deps: SnowHistoryDeps = {}): Promise<SnowHistoryImportDto> {
  const today = companyToday(deps.now?.() ?? new Date());
  const defaults = defaultWinterRange(today);
  const fromWinter = input.fromWinter ?? defaults.fromWinter, toWinter = input.toWinter ?? defaults.toWinter;
  if (fromWinter < SNOW_HISTORY_MIN_WINTER || toWinter > currentWinter(today) || fromWinter > toWinter)
    throw new SnowError(422, `Choose winters from ${SNOW_HISTORY_MIN_WINTER} to ${currentWinter(today)}, in order`);
  const [conn] = await db.select().from(qboConnections).where(eq(qboConnections.companyId, companyId));
  if (!conn || conn.status !== "connected") throw new SnowError(409, "Connect QuickBooks before loading snow history");
  const row = await db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    await expireStaleImports(companyId, tx);
    const [running] = await tx.select({ id: snowHistoryImports.id }).from(snowHistoryImports)
      .where(and(eq(snowHistoryImports.companyId, companyId), eq(snowHistoryImports.status, "running")));
    if (running) throw new SnowError(409, "Snow history is already loading");
    return (await tx.insert(snowHistoryImports).values({ companyId, status: "running", fromWinter, toWinter, startedById: actorId }).returning())[0];
  });
  const ctx: QboContext = { companyId, conn: { realmId: conn.realmId, environment: conn.environment }, request: deps.request ?? qboRequest };
  void run(companyId, row.id, ctx, fromWinter, toWinter, deps)
    .catch(error => console.error(`[snowHistory] import ${row.id} could not record its result:`, error));
  return toImportDto(row);
}
