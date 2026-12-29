// @vitest-environment node
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { companies, companyUsers, customers, invoiceLines, invoices, qboConnections, snowBillingLines, snowEvents,
  snowHistoryCustomerLinks, snowHistoryImports, snowHistoryInvoices, snowHistoryLines, snowHistoryStorms, snowStormWeather,
  users, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";
import { loadSnowHistory } from "../services/snowHistory";
import { dateRange } from "../services/snowHistoryImport";

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const company = randomUUID(), other = randomUUID(), actor = randomUUID();
const aspen = randomUUID(), birch = randomUUID(), cedar = randomUUID(), foreign = randomUUID();

// ── Fake QuickBooks ──────────────────────────────────────────────────
type Raw = Record<string, unknown>;
const methods: string[] = [];
const items: Raw[] = [
  { Id: "1", FullyQualifiedName: "Snow Removal:Hand Shoveling", Active: true },
  { Id: "2", FullyQualifiedName: "Snow Removal:Plow Truck (deleted)", Active: false },
  { Id: "3", FullyQualifiedName: "Snow Removal:Check if service needed", Active: true },
  { Id: "4", FullyQualifiedName: "Landscape Materials:Trees:Spring Snow", Active: true },
  { Id: "5", FullyQualifiedName: "Ice Melt Bucket", Active: true },
];
const line = (id: string, item: string, qty: number, price: number, description = "") => ({
  Id: id, DetailType: "SalesItemLineDetail", Description: description, Amount: Math.round(qty * price * 100) / 100,
  SalesItemLineDetail: { ItemRef: { value: item, name: "stale name" }, Qty: qty, UnitPrice: price },
});
const invoice = (id: string, date: string, customer: string, lines: Raw[], extra: Raw = {}): Raw => ({
  Id: id, DocNumber: `D${id}`, TxnDate: date, CustomerRef: { value: customer, name: `QB ${customer}` },
  TotalAmt: lines.reduce((n, l) => n + (l.Amount as number), 0), Line: [...lines, { DetailType: "SubTotalLineDetail", Amount: 1 }], ...extra,
});
let books: Raw[] = [];
let memos: Raw[] = [];
let failQbo: string | null = null;
const qbo = vi.fn(async (_company: string, method: string, path: string) => {
  methods.push(method);
  const query = decodeURIComponent(path.slice(path.indexOf("=") + 1));
  const entity = /FROM (\w+)/.exec(query)![1];
  if (failQbo === entity) return new Response(JSON.stringify({ Fault: { Error: [] } }), { status: 500 });
  const start = Number(/STARTPOSITION (\d+)/.exec(query)![1]);
  const [, from, to] = /TxnDate >= '([\d-]+)' AND TxnDate < '([\d-]+)'/.exec(query) ?? [];
  if (entity === "Item") expect(query).toContain("Active IN (true, false)");
  const all = entity === "Item" ? items : (entity === "Invoice" ? books : memos)
    .filter(r => (r.TxnDate as string) >= from && (r.TxnDate as string) < to);
  return new Response(JSON.stringify({ QueryResponse: { [entity]: all.slice(start - 1, start + 999) } }), { status: 200 });
});

// ── Fake NOAA ────────────────────────────────────────────────────────
let snow: Record<string, number> = {};
let failNoaa = false;
const fetchImpl = (async (_url: string, init: RequestInit) => {
  if (failNoaa) return new Response("down", { status: 400 });
  const body = JSON.parse(String(init.body));
  const days = dateRange(body.sdate, body.edate);
  return new Response(JSON.stringify({ data: ["One", "Two", "Three"].map(name => (
    { meta: { name, sids: [name], ll: [-105, 40] }, data: days.map(d => [String(snow[d] ?? 0)]) })) }), { status: 200 });
}) as typeof fetch;

function app(role = "admin", companyId = company, tags: string[] = []) {
  const instance = express();
  instance.use(express.json(), (req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => true, user: { id: actor, activeCompanyId: companyId, activeRole: role, activeTags: tags } });
    next();
  });
  registerSnowRoutes(instance, { history: { request: qbo, fetchImpl, now: () => new Date("2024-06-15T12:00:00Z") } });
  return instance;
}
const summary = async (companyId = company) => (await request(app("admin", companyId)).get("/api/snow/history")).body;
async function load(body: object = { fromWinter: 2023, toWinter: 2023 }) {
  const started = await request(app()).post("/api/snow/history/import").send(body);
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  for (let i = 0; i < 600; i++) {
    const [row] = await db.select().from(snowHistoryImports).where(eq(snowHistoryImports.id, started.body.id));
    if (row.status !== "running") return row;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("import did not finish");
}
const saved = () => db.select().from(snowHistoryInvoices).where(eq(snowHistoryInvoices.companyId, company));
const byDoc = async (doc: string) => (await saved()).find(i => i.docNumber === doc)!;
const storms = () => db.select().from(snowHistoryStorms).where(eq(snowHistoryStorms.companyId, company))
  .orderBy(snowHistoryStorms.startDate);
const snapshot = async () => ({
  storms: await storms(), invoices: (await saved()).sort((a, b) => a.id.localeCompare(b.id)),
  lines: (await db.select().from(snowHistoryLines).where(eq(snowHistoryLines.companyId, company))).sort((a, b) => a.id.localeCompare(b.id)),
});

describe("SG1 snow history", () => {
  beforeAll(async () => {
    await db.insert(companies).values([{ id: company, name: "Synthetic SG1", slug: company }, { id: other, name: "Other SG1", slug: other }]);
    await db.insert(users).values({ id: actor, name: "SG1 Admin", passwordHash: "not-a-login" });
    await db.insert(companyUsers).values({ companyId: company, userId: actor, role: "admin" });
    const place = { street: "1 Synthetic", city: "Test", state: "CO", zip: "80000" };
    await db.insert(customers).values([
      { id: aspen, companyId: company, name: "Aspen", qboCustomerId: "100", locationLat: 40, locationLng: -105, ...place },
      { id: birch, companyId: company, name: "Birch", ...place },
      { id: cedar, companyId: company, name: "Cedar", qboCustomerId: "300", ...place },
      { id: foreign, companyId: other, name: "Foreign", qboCustomerId: "100", ...place },
    ]);
    await db.insert(qboConnections).values({ companyId: company, realmId: "synthetic", accessTokenEnc: "x", refreshTokenEnc: "x",
      tokenExpiresAt: new Date("2099-01-01"), environment: "sandbox" });
    // An invoice the CRM itself created in QuickBooks, since voided.
    await db.insert(invoices).values({ companyId: company, customerId: aspen, invoicePrefix: "SN", invoiceSeq: 900001,
      kind: "standalone", title: "CRM made", status: "void", qboInvoiceId: "crm-1" });

    snow = { "2023-11-25": 3, "2023-12-10": 2, "2023-12-14": 4, "2024-01-20": 5 };
    books = [
      invoice("a1", "2023-11-26", "100", [line("1", "1", 3, 75), line("2", "3", 1, 75)]),
      invoice("a2", "2023-11-27", "100", [line("1", "1", 2, 75), line("2", "2", 1, 150), line("3", "4", 1, 40)]),
      invoice("check", "2023-11-26", "300", [line("1", "3", 1, 75)]),
      invoice("two", "2023-12-15", "200", [line("1", "2", 2, 150), line("2", "5", 1, 30, "bucket of melt")]),
      invoice("none", "2024-03-01", "200", [line("1", "1", 1, 75)]),
      invoice("late", "2024-01-22", "300", [line("1", "2", 1, 150)]),
      invoice("crm-1", "2023-11-26", "100", [line("1", "1", 9, 75)]),
      invoice("zero", "2023-11-26", "100", [line("1", "1", 1, 0)]),
      invoice("tree", "2023-11-26", "100", [line("1", "4", 1, 400)]),
    ];
    memos = [invoice("memo", "2023-12-01", "100", [line("1", "1", 1, 75)])];
  });
  afterAll(async () => {
    await db.delete(invoices).where(eq(invoices.companyId, company));
    await db.delete(companies).where(inArray(companies.id, [company, other]));
    await db.delete(users).where(eq(users.id, actor));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("imports snow lines only, skipping CRM and zero-total invoices, and matches storms", async () => {
    const run = await load();
    expect(run, run.error ?? "").toMatchObject({ status: "done", failedPart: null });
    expect(run.counts).toEqual({ invoices: 6, storms: 4, needsReview: 2, skippedCrm: 1, skippedZero: 1, creditMemos: 1 });
    expect((await saved()).map(i => i.docNumber).sort()).toEqual(["Da1", "Da2", "Dcheck", "Dlate", "Dnone", "Dtwo"]);
    const all = await storms();
    expect(all.map(s => s.startDate)).toEqual(["2023-11-25", "2023-12-10", "2023-12-14", "2024-01-20"]);
    expect(await byDoc("Da1")).toMatchObject({ matchStatus: "auto", stormId: all[0].id, qboCustomerName: "QB 100" });
    expect(await byDoc("Dtwo")).toMatchObject({ matchStatus: "needs_review", stormId: all[2].id });
    expect(await byDoc("Dnone")).toMatchObject({ matchStatus: "needs_review", stormId: null });
    const a2 = await db.select().from(snowHistoryLines)
      .where(eq(snowHistoryLines.historyInvoiceId, (await byDoc("Da2")).id)).orderBy(snowHistoryLines.sortOrder);
    // The deleted item is resolved by id; the Spring Snow tree is left out.
    expect(a2.map(l => [l.itemName, l.kind, l.measure, l.quantity, l.rateCents, l.amountCents])).toEqual([
      ["Snow Removal:Hand Shoveling", "work", "hand", "2.00", 7500, 15000],
      ["Snow Removal:Plow Truck (deleted)", "work", "plow", "1.00", 15000, 15000],
    ]);
    expect(methods.length).toBeGreaterThan(0);
    expect(new Set(methods)).toEqual(new Set(["GET"]));
  });

  it("shows totals, unlinked customers and unrecognized lines, and pages the invoices", async () => {
    const body = await summary();
    expect(body.winters).toEqual([{ winter: 2023, invoices: 6, properties: 3, totalCents: 30000 + 30000 + 7500 + 33000 + 7500 + 15000 }]);
    expect(body.unlinked).toMatchObject([{ qboCustomerId: "200", name: "QB 200", invoices: 2, customerId: null }]);
    expect(body.otherLines).toMatchObject([{ itemName: "Ice Melt Bucket", amountCents: 3000 }]);
    expect(body).toMatchObject({ needsReview: 2, suggested: 1, canImport: true });
    const page = (await request(app("office")).get("/api/snow/history/invoices?status=needs_review&pageSize=1")).body;
    expect(page).toMatchObject({ total: 2, items: [{ docNumber: "Dnone", storm: null }] }); // no suggestion first
    const mine = (await request(app()).get(`/api/snow/history/invoices?customerId=${aspen}&winter=2023`)).body;
    expect(mine.items.map((i: { docNumber: string }) => i.docNumber).sort()).toEqual(["Da1", "Da2"]);
  });

  it("links an old customer without touching the real link, and validates the choice", async () => {
    const put = (qboId: string, customerId: string | null) =>
      request(app("office")).put(`/api/snow/history/customer-links/${qboId}`).send({ customerId });
    expect((await put("200", foreign)).status).toBe(422);
    expect((await put("100", birch)).status).toBe(409);
    expect((await put("999", birch)).status).toBe(404);
    expect((await put("200", birch)).status).toBe(200);
    expect((await summary()).unlinked).toMatchObject([{ qboCustomerId: "200", customerId: birch }]);
    expect((await db.select().from(customers).where(eq(customers.id, birch)))[0].qboCustomerId).toBeNull();
  });

  it("confirms, chooses, leaves out and reopens, and a second import keeps those choices", async () => {
    const all = await storms();
    const patch = async (doc: string, body: object) =>
      request(app("office")).patch(`/api/snow/history/invoices/${(await byDoc(doc)).id}`).send(body);
    expect((await patch("Dnone", { status: "confirmed", stormId: "" })).status).toBe(422);
    expect((await patch("Dnone", { status: "confirmed", stormId: randomUUID() })).status).toBe(422);
    expect((await patch("Da1", { status: "excluded" })).status).toBe(200);
    expect((await patch("Dnone", { status: "confirmed", stormId: all[3].id })).status).toBe(200);
    expect((await request(app()).post("/api/snow/history/confirm-suggested")).body).toEqual({ confirmed: 1 });
    expect((await patch("Dtwo", { status: "needs_review" })).status).toBe(200);
    expect(await byDoc("Dtwo")).toMatchObject({ matchStatus: "needs_review", stormId: all[2].id, matchedById: null });
    expect((await patch("Dtwo", { status: "confirmed", stormId: all[1].id })).status).toBe(200);

    const before = await snapshot();
    books = books.map(b => b.Id === "a1" ? { ...b, Line: [line("1", "1", 4, 75)], TotalAmt: 300 } : b)
      .filter(b => b.Id !== "late"); // no longer returned: stays as it is
    expect((await load()).status).toBe("done");
    const after = await snapshot();
    expect(after.invoices.map(i => i.id)).toEqual(before.invoices.map(i => i.id));
    expect(after.storms.map(s => s.id)).toEqual(before.storms.map(s => s.id));
    expect(after.lines).toHaveLength(before.lines.length - 1); // a1's check line was removed in QuickBooks
    expect(await byDoc("Da1")).toMatchObject({ matchStatus: "excluded", stormId: all[0].id, matchedById: actor });
    expect(await byDoc("Dtwo")).toMatchObject({ matchStatus: "confirmed", stormId: all[1].id, matchedById: actor });
    expect(await byDoc("Dnone")).toMatchObject({ matchStatus: "confirmed", stormId: all[3].id });
    expect(await byDoc("Dlate")).toBeTruthy();
  });

  it("rebuilds storms by start date and keeps one that has invoices", async () => {
    const before = await storms();
    snow = { "2023-11-25": 6, "2023-12-10": 2, "2023-12-14": 4, "2024-02-05": 1 }; // January storm gone
    expect((await load()).status).toBe("done");
    const after = await storms();
    expect(after.map(s => s.startDate)).toEqual(["2023-11-25", "2023-12-10", "2023-12-14", "2024-01-20", "2024-02-05"]);
    expect(after[0]).toMatchObject({ id: before[0].id, snowfallIn: 6 });
    snow = { "2023-11-25": 6, "2023-12-10": 2, "2023-12-14": 4, "2024-01-20": 5 };
    expect((await load()).status).toBe("done");
    expect((await storms()).map(s => s.startDate)).toEqual(before.map(s => s.startDate)); // unused February storm removed
  });

  it("saves nothing when a QuickBooks or NOAA read fails", async () => {
    const before = await snapshot();
    const extra = invoice("new", "2023-12-15", "100", [line("1", "1", 1, 75)]);
    books = [...books, extra];
    snow = { ...snow, "2024-03-10": 3 };
    for (const [entity, part] of [["Item", "quickbooks"], ["Invoice", "quickbooks"], ["CreditMemo", "quickbooks"]]) {
      failQbo = entity;
      expect(await load()).toMatchObject({ status: "failed", failedPart: part });
    }
    failQbo = null; failNoaa = true;
    expect(await load()).toMatchObject({ status: "failed", failedPart: "noaa" });
    failNoaa = false;
    expect(await snapshot()).toEqual(before);
    const body = await summary();
    expect(body.latestImport).toMatchObject({ status: "failed", failedPart: "noaa" });
    expect(body.lastDone.status).toBe("done");
    books = books.filter(b => b !== extra);
  });

  it("reads past 1,000 invoices in one month", async () => {
    const before = books;
    books = [...books, ...Array.from({ length: 1005 }, (_, i) => invoice(`p${i}`, "2024-04-02", "300", [line("1", "1", 1, 1)]))];
    qbo.mockClear();
    const run = await load();
    expect(run.status).toBe("done");
    expect((run.counts as { invoices: number }).invoices).toBe(1010);
    expect(qbo.mock.calls.some(c => decodeURIComponent(c[2]).includes("STARTPOSITION 1001"))).toBe(true);
    await db.delete(snowHistoryInvoices).where(and(eq(snowHistoryInvoices.companyId, company), eq(snowHistoryInvoices.invoiceDate, "2024-04-02")));
    books = before;
  });

  it("loads one row per property per storm from QuickBooks and sent CRM invoices", async () => {
    const all = await storms();
    await request(app()).patch(`/api/snow/history/invoices/${(await byDoc("Da1")).id}`).send({ status: "confirmed" });

    const [sent, draft, noDepth] = await db.insert(snowEvents).values(["2026-12-02", "2026-12-10", "2026-12-18"].map(day => ({
      companyId: company, createdByUserId: actor, snowRange: '2-4"' as const, triggerInches: day === "2026-12-18" ? null : 2.5,
      eventStartDateTime: new Date(`${day}T18:00:00Z`) }))).returning();
    await db.insert(snowStormWeather).values({ companyId: company, snowEventId: sent.id, customerId: aspen, snowfallIn: 3.4 });
    let seq = 900100;
    const bill = async (eventId: string, customerId: string, status: "draft" | "issued", delivery: "sent" | "not_sent") => {
      const lines = await db.insert(snowBillingLines).values([
        { companyId: company, snowEventId: eventId, customerId, kind: "service" as const, method: "hand" as const, description: "Hand", quantity: "28", unit: "HR", rateCents: 7500 },
        { companyId: company, snowEventId: eventId, customerId, kind: "ice_melt" as const, description: "Melt", quantity: "400", unit: "LB", rateCents: 125 },
        { companyId: company, snowEventId: eventId, customerId, kind: "check" as const, description: "Check", quantity: "1", unit: "EA", rateCents: 7500 },
        { companyId: company, snowEventId: eventId, customerId, kind: "service" as const, method: "plow" as const, description: "Left off", quantity: "1", unit: "HR", rateCents: 1, included: false },
      ]).returning();
      const [row] = await db.insert(invoices).values({ companyId: company, customerId, invoicePrefix: "SN", invoiceSeq: seq++,
        kind: "standalone", title: "Snow", status, deliveryState: delivery }).returning();
      await db.insert(invoiceLines).values(lines.filter(l => l.included).map(l => ({ companyId: company, invoiceId: row.id,
        category: "snow_services" as const, description: l.description, unit: l.unit, quantity: l.quantity, rateCents: l.rateCents,
        amountCents: Math.round(Number(l.quantity) * l.rateCents!), sourceType: "snow_billing_line" as const, sourceId: l.id })));
    };
    await bill(sent.id, aspen, "issued", "sent");
    await bill(draft.id, aspen, "draft", "not_sent");
    await bill(sent.id, cedar, "issued", "not_sent");
    await bill(noDepth.id, birch, "issued", "sent"); // no measured snowfall and no trigger depth

    const rows = await loadSnowHistory(company);
    expect(rows.find(r => r.source === "quickbooks" && r.customerId === aspen)).toEqual({
      customerId: aspen, source: "quickbooks", stormDate: all[0].startDate, snowfallIn: all[0].snowfallIn,
      quantities: { hand: 6, plow: 1 }, amountCents: 30000 + 15000 + 15000, invoiceNumbers: ["Da1", "Da2"],
    });
    // Cedar's only November invoice was an accumulation check.
    expect(rows.filter(r => r.customerId === cedar).map(r => r.stormDate)).toEqual(["2024-01-20"]);
    expect(rows.filter(r => r.source === "crm")).toEqual([{
      customerId: aspen, source: "crm", eventId: sent.id, stormDate: "2026-12-02", snowfallIn: 3.4,
      quantities: { hand: 28, ice_melt_lbs: 400 }, amountCents: 210000 + 50000, invoiceNumbers: [expect.stringContaining("900100")],
    }]);
    await db.delete(snowStormWeather).where(eq(snowStormWeather.companyId, company));
    expect((await loadSnowHistory(company, [aspen])).find(r => r.source === "crm")!.snowfallIn).toBe(2.5);
    expect((await loadSnowHistory(company, [birch])).every(r => r.source === "quickbooks")).toBe(true);
    expect(await loadSnowHistory(company, [])).toEqual([]);

    // From the CRM's first storm on, QuickBooks history gives way to the CRM.
    await db.insert(snowEvents).values({ companyId: company, createdByUserId: actor, snowRange: '2-4"',
      eventStartDateTime: new Date("2023-12-01T18:00:00Z") });
    expect((await loadSnowHistory(company)).filter(r => r.source === "quickbooks").map(r => r.stormDate)).toEqual(["2023-11-25"]);
    expect(await loadSnowHistory(other)).toEqual([]);
  });

  it("keeps companies apart", async () => {
    expect(await summary(other)).toMatchObject({ winters: [], storms: [], unlinked: [], otherLines: [], latestImport: null });
    const id = (await byDoc("Da1")).id;
    expect((await request(app("admin", other)).patch(`/api/snow/history/invoices/${id}`).send({ status: "excluded" })).status).toBe(404);
    expect((await request(app("admin", other)).post("/api/snow/history/confirm-suggested")).body).toEqual({ confirmed: 0 });
    expect((await request(app("admin", other)).get("/api/snow/history/invoices")).body.total).toBe(0);
    expect((await request(app()).get("/api/snow/history").set("X-Company-Id", other)).status).toBe(409);
    expect((await request(app("admin", other)).post("/api/snow/history/import").send({})).status).toBe(409); // not connected
    expect(await db.select().from(snowHistoryCustomerLinks).where(eq(snowHistoryCustomerLinks.companyId, other))).toEqual([]);
  });

  it("limits access by role", async () => {
    expect((await request(app("account_manager")).get("/api/snow/history")).status).toBe(200);
    expect((await request(app("office")).get("/api/snow/history")).body.canImport).toBe(false);
    expect((await request(app("office")).post("/api/snow/history/import").send({})).status).toBe(403);
    for (const [role, tags] of [["field_manager", []], ["field_manager", ["billing"]], ["crew_supervisor", []]] as const) {
      const caller = request(app(role, company, [...tags]));
      expect((await caller.get("/api/snow/history")).status).toBe(403);
      expect((await request(app(role, company, [...tags])).post("/api/snow/history/confirm-suggested")).status).toBe(403);
      expect((await request(app(role, company, [...tags])).get("/api/snow/history/invoices")).status).toBe(403);
    }
  });

  it("allows one import at a time and reports an interrupted one as failed", async () => {
    for (const body of [{ fromWinter: 2014 }, { toWinter: 2030 }, { fromWinter: 2023, toWinter: 2022 }])
      expect((await request(app()).post("/api/snow/history/import").send(body)).status).toBeOneOf([400, 422]);
    const [running] = await db.insert(snowHistoryImports).values({ companyId: company, status: "running", fromWinter: 2023, toWinter: 2023 }).returning();
    expect((await request(app()).post("/api/snow/history/import").send({})).status).toBe(409);
    expect((await summary()).latestImport.status).toBe("running");
    // The server restarted: the heartbeat stopped.
    await db.update(snowHistoryImports).set({ heartbeatAt: new Date(Date.now() - 120_000) }).where(eq(snowHistoryImports.id, running.id));
    expect((await summary()).latestImport).toMatchObject({ id: running.id, status: "failed", failedPart: "restart" });
    expect((await load()).status).toBe("done");
  });
});
