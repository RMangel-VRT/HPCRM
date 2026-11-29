import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { companies, users, settings, customers, agreements, agreementTerms, termBillingMonths, invoices, invoiceLines,
  pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { registerContractCenterRoutes } from "../routes/contractCenter";
import { createMonthlyRun, previewMonthlyRun } from "./invoiceMonthly";
import { setInvoiceStatus } from "./invoices";
import { closeDocumentBrowser } from "./documents/browser";

const companyId = `ic7-schedule-${randomUUID()}`, actor = randomUUID(), month = "2033-01-01";
let termId: string;
const app = express(); app.use(express.json());
app.use((req, _res, next) => {
  req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
  req.user = { id: actor, activeCompanyId: companyId, activeRole: "admin", accessRole: "admin", activeTags: [] } as unknown as Express.User;
  next();
});
registerContractCenterRoutes(app);
const save = (payments: unknown) => request(app).put(`/api/contract-center/terms/${termId}/payments`)
  .set("X-Company-Id", companyId).send({ payments });
const changeDates = (body: object) => request(app).patch(`/api/contract-center/terms/${termId}`)
  .set("X-Company-Id", companyId).send(body);
const pattern = (jan = 10000, feb = 20000, component = "Contract", fee = false) =>
  [{ component, fee, months: [{ month: 1, amountCents: jan }, { month: 2, amountCents: feb }] }];
const explicit = (jan = 10000, feb = 30000) => ({ schedule: "explicit", rows: [
  { component: "Contract", month, amountCents: jan },
  { component: "Contract", month: "2033-02-01", amountCents: feb },
] });
async function payments() {
  return db.select().from(termBillingMonths).where(and(eq(termBillingMonths.companyId, companyId), eq(termBillingMonths.termId, termId)));
}
async function assertNoDuplicate(id: string) {
  const result = await createMonthlyRun(companyId, actor, { month });
  expect(result).toMatchObject({ created: 0, errors: [] });
  const run = await previewMonthlyRun(companyId, month);
  expect(run.groups).toEqual([]);
  expect(run.invoices).toHaveLength(1);
  expect(run.invoices[0]).toMatchObject({ id, lineCount: 1, preTaxTotalCents: 10000 });
  expect(run.invoices[0].lines[0].amountCents).toBe(10000);
  expect(run.exceptions[0].reasons).toEqual(["already_billed"]);
}
beforeAll(async () => {
  await db.insert(companies).values({ id: companyId, name: "IC7 schedule identity fixture", slug: companyId });
  await db.insert(users).values({ id: actor, name: "IC7 schedule fixture", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "IC7 fixture", featureFlags: '{"invoiceCenter":true}' });
  const [customer] = await db.insert(customers).values({ companyId, name: "IC7 schedule fixture",
    street: "1 Fixture Lane", city: "Test", state: "CO", zip: "00000", qboCustomerId: "no-provider-fixture" }).returning();
  const [agreement] = await db.insert(agreements).values({ companyId, customerId: customer.id }).returning();
  const [term] = await db.insert(agreementTerms).values({ companyId, agreementId: agreement.id, line: "landscape", form: "ours",
    seasonLabel: "2033", startDate: "2033-01-01", endDate: "2033-12-31", billingType: "monthly_variable", status: "signed" }).returning();
  termId = term.id;
});
afterAll(async () => {
  await closeDocumentBrowser();
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});

it("keeps payment claims through actual schedule saves, future edits, date expansion and issuance", async () => {
  expect((await save(pattern())).status).toBe(200);
  const original = await payments(), januaryId = original.find(r => r.month === month)!.id;
  expect((await createMonthlyRun(companyId, actor, { month })).created).toBe(1);
  const draft = (await previewMonthlyRun(companyId, month)).invoices[0];

  // The real owner endpoint used to DELETE/reinsert all rows, duplicating January
  // in this draft even when the editor saved identical payments.
  expect((await save(pattern())).status).toBe(200);
  expect((await payments()).map(r => r.id).sort()).toEqual(original.map(r => r.id).sort());
  await assertNoDuplicate(draft.id);
  expect((await save(pattern(10000, 30000))).status).toBe(200);
  expect((await payments()).find(r => r.month === month)!.id).toBe(januaryId);
  expect((await payments()).find(r => r.month === "2033-02-01")!.amountCents).toBe(30000);
  await assertNoDuplicate(draft.id);

  // Pattern date changes use the same owner replacement path.
  expect((await changeDates({ endDate: "2034-12-31" })).status).toBe(200);
  expect(await payments()).toHaveLength(4);
  expect((await payments()).find(r => r.month === month)!.id).toBe(januaryId);
  await assertNoDuplicate(draft.id);
  expect((await changeDates({ startDate: "2033-02-01" })).status).toBe(409);
  expect((await db.select().from(agreementTerms).where(eq(agreementTerms.id, termId)))[0].startDate).toBe("2033-01-01");

  // Billed commercial changes, fee changes, renames and removals are explicit
  // conflicts, not silently ignored edits or fresh billable identities.
  for (const changed of [pattern(10001, 30000), pattern(10000, 30000, "Grounds maintenance"),
    pattern(10000, 30000, "Contract", true), []]) {
    const response = await save(changed);
    expect(response.status).toBe(409);
    expect(response.body.message).toContain("Billed payments cannot be changed or removed");
  }
  await assertNoDuplicate(draft.id);

  // Exact-date saves must preserve identity too. Removing unbilled future years
  // is allowed; the claimed January row remains the same obligation.
  expect((await save(explicit())).status).toBe(200);
  expect(await payments()).toHaveLength(2);
  expect((await payments()).find(r => r.month === month)!.id).toBe(januaryId);
  await assertNoDuplicate(draft.id);

  // Seed only the local lifecycle state through its sole writer; no provider.
  await db.transaction(tx => setInvoiceStatus(tx, companyId, draft.id, "issued"));
  expect((await save(explicit())).status).toBe(200);
  expect((await save(explicit(10000, 40000))).status).toBe(200);
  await assertNoDuplicate(draft.id);
  expect((await save(explicit(50000, 40000))).status).toBe(409);
  expect((await save({ schedule: "explicit", rows: [] })).status).toBe(409);

  // Once explicitly voided, an obligation can be corrected and billed again.
  // The old issued invoice's snapshot is never rewritten.
  await db.transaction(tx => setInvoiceStatus(tx, companyId, draft.id, "void"));
  expect((await save(explicit(50000, 40000))).status).toBe(200);
  expect((await payments()).find(r => r.month === month)!.id).toBe(januaryId);
  expect((await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, draft.id)))[0].amountCents).toBe(10000);
  expect((await createMonthlyRun(companyId, actor, { month })).created).toBe(1);
  const next = (await previewMonthlyRun(companyId, month)).invoices[0];
  expect(next.id).not.toBe(draft.id);
  expect(next.preTaxTotalCents).toBe(50000);
}, 90000);
