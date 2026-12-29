/**
 * SG1: reading snow history, and the office's choices about it. Later storm
 * guide slices read history through loadSnowHistory only. History is reference
 * data: nothing here creates storms, invoices or billing lines.
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql, type SQL } from "drizzle-orm";
import {
  customers, invoiceLines, invoices, snowBillingLines, snowEvents, snowHistoryCustomerLinks, snowHistoryImports,
  snowHistoryInvoices, snowHistoryLines, snowHistoryStorms, snowStormWeather,
} from "@workspace/db";
import { formatInvoiceNumber } from "@workspace/db/invoice-contracts";
import { computeLineAmountCents } from "../../../../lib/db/src/snowBillingPricing";
import { currentWinter, defaultWinterRange, SNOW_HISTORY_MIN_WINTER, winterBounds, winterOf,
  type SnowHistoryInvoiceDto, type SnowHistoryInvoicePage, type SnowHistoryMatchStatus, type SnowHistoryRow,
  type SnowHistoryStormDto, type SnowHistorySummaryDto, type SnowWorkMeasure,
} from "../../../../lib/db/src/snowGuideContracts";
import { db, type AppTransaction } from "../db";
import { companyDateString, companyToday } from "../lib/companyDay";
import { expireStaleImports, matchInvoice, toImportDto } from "./snowHistoryImport";
import { lockSnowCompany, SnowError } from "./snowTeams";

type Connection = typeof db | AppTransaction;

const stormDto = (s: typeof snowHistoryStorms.$inferSelect): SnowHistoryStormDto => ({
  id: s.id, startDate: s.startDate, endDate: s.endDate, snowfallIn: s.snowfallIn,
  lowIn: s.snowfallLowIn, highIn: s.snowfallHighIn, observerCount: s.observerCount,
});

/** QuickBooks customer id to CRM property: the real link first, then a history link. Resolved on every read. */
async function resolveCustomers(connection: Connection, companyId: string) {
  const all = await connection.select({ id: customers.id, name: customers.name, qboCustomerId: customers.qboCustomerId })
    .from(customers).where(eq(customers.companyId, companyId)).orderBy(asc(customers.name), asc(customers.id));
  const links = await connection.select().from(snowHistoryCustomerLinks).where(eq(snowHistoryCustomerLinks.companyId, companyId));
  const names = new Map(all.map(c => [c.id, c.name]));
  const real = new Map(all.filter(c => c.qboCustomerId).map(c => [c.qboCustomerId!, c.id]));
  const linked = new Map(links.map(l => [l.qboCustomerId, l.customerId]));
  return { all, names, real, linked, of: (qboId: string) => real.get(qboId) ?? linked.get(qboId) ?? null };
}

/**
 * One row per property per storm. From the CRM's first storm on, history comes
 * from the CRM's own issued and sent snow invoices.
 */
export async function loadSnowHistory(companyId: string, customerIds?: string[],
  connection: typeof db | AppTransaction = db): Promise<SnowHistoryRow[]> {
  if (customerIds && !customerIds.length) return [];
  const wanted = customerIds ? new Set(customerIds) : null;
  const rows = new Map<string, SnowHistoryRow>();
  const add = (key: string, base: Omit<SnowHistoryRow, "quantities" | "amountCents" | "invoiceNumbers">,
    measure: SnowWorkMeasure | null, quantity: number, amountCents: number, invoiceNumber: string) => {
    const row = rows.get(key) ?? { ...base, quantities: {}, amountCents: 0, invoiceNumbers: [] };
    if (measure) row.quantities[measure] = Math.round(((row.quantities[measure] ?? 0) + quantity) * 100) / 100;
    row.amountCents += amountCents;
    if (invoiceNumber && !row.invoiceNumbers.includes(invoiceNumber)) row.invoiceNumbers.push(invoiceNumber);
    rows.set(key, row);
  };

  const resolver = await resolveCustomers(connection, companyId);
  const [first] = await connection.select({ start: snowEvents.eventStartDateTime }).from(snowEvents)
    .where(eq(snowEvents.companyId, companyId)).orderBy(asc(snowEvents.eventStartDateTime)).limit(1);
  const crmFrom = first ? companyDateString(first.start) : null;

  const history = await connection.select({ invoice: snowHistoryInvoices, storm: snowHistoryStorms, line: snowHistoryLines })
    .from(snowHistoryInvoices)
    .innerJoin(snowHistoryStorms, and(eq(snowHistoryStorms.id, snowHistoryInvoices.stormId), eq(snowHistoryStorms.companyId, companyId)))
    .innerJoin(snowHistoryLines, and(eq(snowHistoryLines.historyInvoiceId, snowHistoryInvoices.id), eq(snowHistoryLines.companyId, companyId)))
    .where(and(eq(snowHistoryInvoices.companyId, companyId), inArray(snowHistoryInvoices.matchStatus, ["auto", "confirmed"]),
      eq(snowHistoryLines.kind, "work")))
    .orderBy(asc(snowHistoryInvoices.invoiceDate), asc(snowHistoryInvoices.docNumber));
  for (const { invoice, storm, line } of history) {
    const customerId = resolver.of(invoice.qboCustomerId);
    if (!customerId || (wanted && !wanted.has(customerId)) || (crmFrom && storm.startDate >= crmFrom)) continue;
    add(`q|${customerId}|${storm.id}`, { customerId, source: "quickbooks", stormDate: storm.startDate, snowfallIn: storm.snowfallIn },
      line.measure, Number(line.quantity ?? 0), line.amountCents, invoice.docNumber);
  }

  const billed = await connection.select({ line: snowBillingLines, event: snowEvents, measured: snowStormWeather.snowfallIn,
    prefix: invoices.invoicePrefix, seq: invoices.invoiceSeq })
    .from(snowBillingLines)
    .innerJoin(invoiceLines, and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.sourceType, "snow_billing_line"),
      eq(invoiceLines.sourceId, snowBillingLines.id), eq(invoiceLines.live, true)))
    .innerJoin(invoices, and(eq(invoices.id, invoiceLines.invoiceId), eq(invoices.companyId, companyId),
      eq(invoices.status, "issued"), eq(invoices.deliveryState, "sent")))
    .innerJoin(snowEvents, and(eq(snowEvents.id, snowBillingLines.snowEventId), eq(snowEvents.companyId, companyId)))
    .leftJoin(snowStormWeather, and(eq(snowStormWeather.companyId, companyId),
      eq(snowStormWeather.snowEventId, snowBillingLines.snowEventId), eq(snowStormWeather.customerId, snowBillingLines.customerId)))
    .where(and(eq(snowBillingLines.companyId, companyId), eq(snowBillingLines.included, true),
      inArray(snowBillingLines.kind, ["service", "ice_melt"]),
      customerIds ? inArray(snowBillingLines.customerId, customerIds) : undefined))
    .orderBy(asc(snowEvents.eventStartDateTime), asc(invoices.invoiceSeq));
  for (const { line, event, measured, prefix, seq } of billed) {
    const snowfallIn = measured ?? event.triggerInches;
    if (snowfallIn == null) continue;
    add(`c|${line.customerId}|${event.id}`,
      { customerId: line.customerId, source: "crm", eventId: event.id, stormDate: companyDateString(event.eventStartDateTime), snowfallIn },
      line.kind === "ice_melt" ? "ice_melt_lbs" : line.method, Number(line.quantity),
      computeLineAmountCents(line.quantity, line.rateCents) ?? 0, formatInvoiceNumber(prefix, seq));
  }
  return [...rows.values()].sort((a, b) => a.stormDate.localeCompare(b.stormDate) || a.customerId.localeCompare(b.customerId));
}

export async function readSnowHistorySummary(companyId: string, canImport: boolean, now = new Date()): Promise<SnowHistorySummaryDto> {
  await expireStaleImports(companyId);
  const today = companyToday(now);
  const [latest] = await db.select().from(snowHistoryImports).where(eq(snowHistoryImports.companyId, companyId))
    .orderBy(desc(snowHistoryImports.startedAt)).limit(1);
  const [lastDone] = await db.select().from(snowHistoryImports)
    .where(and(eq(snowHistoryImports.companyId, companyId), eq(snowHistoryImports.status, "done")))
    .orderBy(desc(snowHistoryImports.startedAt)).limit(1);
  const resolver = await resolveCustomers(db, companyId);
  const all = await db.select().from(snowHistoryInvoices).where(eq(snowHistoryInvoices.companyId, companyId));
  const totals = new Map((await db.select({ id: snowHistoryLines.historyInvoiceId,
    cents: sql<string>`sum(${snowHistoryLines.amountCents})` }).from(snowHistoryLines)
    .where(eq(snowHistoryLines.companyId, companyId)).groupBy(snowHistoryLines.historyInvoiceId))
    .map(r => [r.id, Number(r.cents)]));

  const winters = new Map<number, { invoices: number; properties: Set<string>; totalCents: number }>();
  const unlinked = new Map<string, SnowHistorySummaryDto["unlinked"][number]>();
  for (const invoice of [...all].sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate))) {
    const cents = totals.get(invoice.id) ?? 0, customerId = resolver.of(invoice.qboCustomerId);
    const winter = winterOf(invoice.invoiceDate);
    if (winter != null) {
      const row = winters.get(winter) ?? { invoices: 0, properties: new Set<string>(), totalCents: 0 };
      row.invoices++; row.totalCents += cents;
      row.properties.add(customerId ?? `qbo:${invoice.qboCustomerId}`);
      winters.set(winter, row);
    }
    // Old QuickBooks customers without a real link, including ones already chosen here (so they can be cleared).
    if (!resolver.real.has(invoice.qboCustomerId)) {
      const row = unlinked.get(invoice.qboCustomerId)
        ?? { qboCustomerId: invoice.qboCustomerId, name: invoice.qboCustomerName, invoices: 0, totalCents: 0, customerId };
      row.invoices++; row.totalCents += cents; row.name = invoice.qboCustomerName;
      unlinked.set(invoice.qboCustomerId, row);
    }
  }
  const storms = await db.select().from(snowHistoryStorms).where(eq(snowHistoryStorms.companyId, companyId))
    .orderBy(desc(snowHistoryStorms.startDate));
  const otherLines = await db.select({ id: snowHistoryLines.id, docNumber: snowHistoryInvoices.docNumber,
    invoiceDate: snowHistoryInvoices.invoiceDate, qboCustomerName: snowHistoryInvoices.qboCustomerName,
    itemName: snowHistoryLines.itemName, description: snowHistoryLines.description, amountCents: snowHistoryLines.amountCents })
    .from(snowHistoryLines)
    .innerJoin(snowHistoryInvoices, and(eq(snowHistoryInvoices.id, snowHistoryLines.historyInvoiceId), eq(snowHistoryInvoices.companyId, companyId)))
    .where(and(eq(snowHistoryLines.companyId, companyId), eq(snowHistoryLines.kind, "other")))
    .orderBy(desc(snowHistoryInvoices.invoiceDate), asc(snowHistoryInvoices.docNumber), asc(snowHistoryLines.sortOrder));
  const review = all.filter(i => i.matchStatus === "needs_review");
  return {
    latestImport: latest ? toImportDto(latest) : null,
    lastDone: lastDone ? toImportDto(lastDone) : null,
    lastLoadedAt: lastDone?.finishedAt?.toISOString() ?? null,
    canImport, minWinter: SNOW_HISTORY_MIN_WINTER, currentWinter: currentWinter(today), defaults: defaultWinterRange(today),
    winters: [...winters.entries()].sort((a, b) => b[0] - a[0])
      .map(([winter, r]) => ({ winter, invoices: r.invoices, properties: r.properties.size, totalCents: r.totalCents })),
    needsReview: review.length, suggested: review.filter(i => i.stormId).length,
    storms: storms.map(stormDto),
    properties: resolver.all.map(c => ({ id: c.id, name: c.name })),
    unlinked: [...unlinked.values()].sort((a, b) => Number(!!a.customerId) - Number(!!b.customerId) || a.name.localeCompare(b.name)),
    otherLines,
  };
}

export async function listSnowHistoryInvoices(companyId: string, query: {
  page: number; pageSize: number; customerId?: string; winter?: number; status?: SnowHistoryMatchStatus;
}): Promise<SnowHistoryInvoicePage> {
  const { page, pageSize } = query;
  const resolver = await resolveCustomers(db, companyId);
  const where: (SQL | undefined)[] = [eq(snowHistoryInvoices.companyId, companyId)];
  if (query.status) where.push(eq(snowHistoryInvoices.matchStatus, query.status));
  if (query.winter) {
    const { start, end } = winterBounds(query.winter);
    where.push(gte(snowHistoryInvoices.invoiceDate, start), lte(snowHistoryInvoices.invoiceDate, end));
  }
  if (query.customerId) {
    const qboIds = [...new Set([...resolver.real.keys(), ...resolver.linked.keys()])].filter(id => resolver.of(id) === query.customerId);
    if (!qboIds.length) return { items: [], total: 0, page, pageSize };
    where.push(inArray(snowHistoryInvoices.qboCustomerId, qboIds));
  }
  const [{ total }] = await db.select({ total: sql<string>`count(*)` }).from(snowHistoryInvoices).where(and(...where));
  const found = await db.select().from(snowHistoryInvoices).where(and(...where))
    // Invoices with no suggested storm are the least clear, so they come first.
    .orderBy(sql`(${snowHistoryInvoices.stormId} IS NOT NULL)`, desc(snowHistoryInvoices.invoiceDate),
      asc(snowHistoryInvoices.docNumber), asc(snowHistoryInvoices.id))
    .limit(pageSize).offset((page - 1) * pageSize);
  const ids = found.map(r => r.id);
  const lines = ids.length ? await db.select().from(snowHistoryLines)
    .where(and(eq(snowHistoryLines.companyId, companyId), inArray(snowHistoryLines.historyInvoiceId, ids)))
    .orderBy(asc(snowHistoryLines.sortOrder)) : [];
  const stormIds = found.map(r => r.stormId).filter((id): id is string => !!id);
  const storms = new Map(stormIds.length ? (await db.select().from(snowHistoryStorms)
    .where(and(eq(snowHistoryStorms.companyId, companyId), inArray(snowHistoryStorms.id, stormIds)))).map(s => [s.id, stormDto(s)]) : []);
  const items: SnowHistoryInvoiceDto[] = found.map(invoice => {
    const mine = lines.filter(l => l.historyInvoiceId === invoice.id);
    const customerId = resolver.of(invoice.qboCustomerId);
    return {
      id: invoice.id, docNumber: invoice.docNumber, invoiceDate: invoice.invoiceDate,
      qboCustomerId: invoice.qboCustomerId, qboCustomerName: invoice.qboCustomerName,
      customerId, customerName: customerId ? resolver.names.get(customerId) ?? null : null,
      matchStatus: invoice.matchStatus, storm: invoice.stormId ? storms.get(invoice.stormId) ?? null : null,
      amountCents: mine.reduce((n, l) => n + l.amountCents, 0),
      services: mine.map(l => ({ kind: l.kind, measure: l.measure, itemName: l.itemName, quantity: l.quantity == null ? null : Number(l.quantity) })),
    };
  });
  return { items, total: Number(total), page, pageSize };
}

/** Confirm, choose a storm, leave out, or reopen. */
export async function setSnowHistoryMatch(companyId: string, actorId: string, id: string,
  input: { status: "confirmed" | "excluded" | "needs_review"; stormId?: string }) {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const scope = and(eq(snowHistoryInvoices.companyId, companyId), eq(snowHistoryInvoices.id, id));
    const [invoice] = await tx.select().from(snowHistoryInvoices).where(scope);
    if (!invoice) throw new SnowError(404, "History invoice not found");
    const storms = await tx.select().from(snowHistoryStorms).where(eq(snowHistoryStorms.companyId, companyId));
    if (input.stormId && !storms.some(s => s.id === input.stormId)) throw new SnowError(422, "Storm not found in this company");
    let stormId = input.stormId ?? invoice.stormId;
    if (input.status === "confirmed" && !stormId) throw new SnowError(422, "Choose a storm before confirming");
    // Reopening goes back to the office, keeping the storm or suggesting one.
    if (input.status === "needs_review") stormId ??= matchInvoice(invoice.invoiceDate, storms).stormId;
    const person = input.status !== "needs_review";
    const [saved] = await tx.update(snowHistoryInvoices).set({
      stormId, matchStatus: input.status, matchedById: person ? actorId : null, matchedAt: person ? new Date() : null,
    }).where(scope).returning();
    return { id: saved.id, matchStatus: saved.matchStatus, stormId: saved.stormId };
  });
}

export async function confirmSuggestedMatches(companyId: string, actorId: string) {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const rows = await tx.update(snowHistoryInvoices).set({ matchStatus: "confirmed", matchedById: actorId, matchedAt: new Date() })
      .where(and(eq(snowHistoryInvoices.companyId, companyId), eq(snowHistoryInvoices.matchStatus, "needs_review"),
        isNotNull(snowHistoryInvoices.stormId))).returning({ id: snowHistoryInvoices.id });
    return { confirmed: rows.length };
  });
}

/** Sets or clears the history-only link. Never writes customers.qbo_customer_id. */
export async function setSnowHistoryCustomerLink(companyId: string, actorId: string, qboCustomerId: string, customerId: string | null) {
  return db.transaction(async tx => {
    await lockSnowCompany(tx, companyId);
    const scope = and(eq(snowHistoryCustomerLinks.companyId, companyId), eq(snowHistoryCustomerLinks.qboCustomerId, qboCustomerId));
    if (!customerId) {
      await tx.delete(snowHistoryCustomerLinks).where(scope);
      return { qboCustomerId, customerId };
    }
    const [known] = await tx.select({ id: snowHistoryInvoices.id }).from(snowHistoryInvoices)
      .where(and(eq(snowHistoryInvoices.companyId, companyId), eq(snowHistoryInvoices.qboCustomerId, qboCustomerId))).limit(1);
    if (!known) throw new SnowError(404, "QuickBooks customer not found in snow history");
    const [property] = await tx.select({ id: customers.id }).from(customers)
      .where(and(eq(customers.companyId, companyId), eq(customers.id, customerId)));
    if (!property) throw new SnowError(422, "Property not found in this company");
    const [real] = await tx.select({ id: customers.id }).from(customers)
      .where(and(eq(customers.companyId, companyId), eq(customers.qboCustomerId, qboCustomerId)));
    if (real) throw new SnowError(409, "This QuickBooks customer is already linked to a property");
    await tx.insert(snowHistoryCustomerLinks).values({ companyId, qboCustomerId, customerId, createdById: actorId })
      .onConflictDoUpdate({ target: [snowHistoryCustomerLinks.companyId, snowHistoryCustomerLinks.qboCustomerId],
        set: { customerId, createdById: actorId, createdAt: new Date() } });
    return { qboCustomerId, customerId };
  });
}
