import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import express from "express";
import request from "supertest";
import { companies, customers, users, settings, tickets, ticketTypes, ticketTypeStatuses,
  estimates, estimateVersions, estimateSections, estimateLines, invoices, invoiceLines,
  invoiceNumberSequences, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { createDraftFromJob } from "./invoiceFeeders";
import { transitionEstimate } from "./estimateLifecycle";
import { createSupplementalInvoice, listInvoiceChangeOrders, estimateInvoiceAccounting } from "./invoiceChangeOrders";
import { sourceInvoicePanel } from "./invoiceJobSources";
import { acknowledgeEstimateTotal } from "./invoiceJobActions";
import { readInvoice, listInvoices } from "./invoiceReads";
import { setInvoiceStatus, patchInvoiceLine, cancelDraftInvoice, reviseInvoice, patchDraftInvoice, createDraftInvoice, mutateDraft } from "./invoices";
import { pushInvoice } from "./invoiceQbo";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { lockVisitCompany } from "../lib/visitLocks";
import { registerInvoiceRoutes } from "../routes/invoices";

const companyId = `ic10-${randomUUID()}`, other = `ic10-other-${randomUUID()}`, actor = randomUUID();
let customerId: string, typeId: string, ready: string, done: string;
async function issue(id: string) {
  await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await setInvoiceStatus(tx, companyId, id, "issued");
    const [i] = await tx.update(invoices).set({ qboInvoiceId: `fixture-${id}`, issuedAt: new Date(), deliveryState: "sent" })
      .where(eq(invoices.id, id)).returning();
    await invoiceSourceSync(tx, i, "issue", actor);
    await invoiceSourceSync(tx, i, "deliver", actor);
  });
}
async function fixture(options: { issued?: boolean; accept?: boolean; legacy?: boolean; shrub?: string; labor?: string;
  fee?: boolean; oldLaborDiscount?: number; newLaborDiscount?: number; oldDiscount?: number; newDiscount?: number; total?: number } = {}) {
  const [job] = await db.insert(tickets).values({ companyId, customerId, ticketTypeId: typeId, currentStatusId: ready,
    title: "Disposable change-order job", billingBehavior: "invoice_required", createdById: actor }).returning();
  const [estimate] = await db.insert(estimates).values({ companyId, customerId, ticketId: job.id,
    estimateNumber: `EST-2032-${randomUUID()}`, title: "Fixture landscaping" }).returning();
  const oldDiscount = options.oldDiscount ?? 0, oldLabor = options.oldLaborDiscount ?? 0;
  const [old] = await db.insert(estimateVersions).values({ companyId, estimateId: estimate.id, versionNumber: 1,
    status: "accepted", acceptedAt: new Date("2032-11-01T17:00:00Z"), acceptedOn: "2032-11-01",
    frozenSubtotalCents: 4000, frozenTotalCents: options.legacy ? null : 4000 - oldDiscount - oldLabor,
    frozenLaborDiscountCents: options.legacy ? null : oldLabor, frozenTotalDiscountCents: options.legacy ? null : oldDiscount }).returning();
  const [section] = await db.insert(estimateSections).values({ companyId, versionId: old.id, name: "Front", sortOrder: 1 }).returning();
  const makeLine = (versionId: string, sectionId: string, name: string, quantity: string, labor = false, sortOrder = 0) => ({
    companyId, versionId, sectionId, name, quantity, unit: "ea", lineType: "labor" as const, priceSource: "manual" as const,
    unitPriceCents: 1000, extendedCents: Number(quantity) * 1000, umbrellaKey: labor ? "landscape_labor" as const : "plants" as const, sortOrder,
  });
  await db.insert(estimateLines).values([makeLine(old.id, section.id, "Shrub", "2"), makeLine(old.id, section.id, "Prune", "2", true, 1)]);
  await db.update(estimates).set({ currentVersionId: old.id }).where(eq(estimates.id, estimate.id));
  const original = await createDraftFromJob(companyId, job.id, actor);
  if (options.issued !== false) await issue(original.id);
  const shrub = options.shrub ?? "3", labor = options.labor ?? "2";
  const subtotal = Number(shrub) * 1000 + Number(labor) * 1000 + (options.fee === false ? 0 : 1000);
  const [next] = await db.insert(estimateVersions).values({ companyId, estimateId: estimate.id, versionNumber: 2,
    status: "sent", sentAt: new Date(), createdFromVersionId: old.id, poNumber: null,
    frozenSubtotalCents: subtotal, frozenTotalCents: options.legacy ? null
      : options.total ?? subtotal - (options.newDiscount ?? 0) - (options.newLaborDiscount ?? 0),
    frozenLaborDiscountCents: options.legacy ? null : options.newLaborDiscount ?? 0,
    frozenTotalDiscountCents: options.legacy ? null : options.newDiscount ?? 0 }).returning();
  const [newSection] = await db.insert(estimateSections).values({ companyId, versionId: next.id, name: "Front", sortOrder: 1 }).returning();
  const newLines = await db.insert(estimateLines).values([
    makeLine(next.id, newSection.id, "Shrub", shrub), makeLine(next.id, newSection.id, "Prune", labor, true, 1),
    ...(options.fee === false ? [] : [makeLine(next.id, newSection.id, "Tree", "1", false, 2)]),
  ]).returning();
  await db.update(estimates).set({ currentVersionId: next.id }).where(eq(estimates.id, estimate.id));
  if (options.accept !== false) await transitionEstimate(companyId, actor, estimate.id, next.id, "accept",
    { method: "phone", acceptedOn: "2032-11-23", poNumber: "NEW-PO" });
  return { job, estimate, old, next, original, newLines };
}
beforeAll(async () => {
  await db.insert(companies).values([companyId, other].map(id => ({ id, slug: id, name: "IC10 disposable" })));
  await db.insert(users).values({ id: actor, name: "Fixture Reviewer", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "IC10 disposable", featureFlags: '{"invoiceCenter":true}' });
  [customerId] = (await db.insert(customers).values({ companyId, name: "IC10 disposable customer", street: "123 Fixture",
    city: "Test", state: "CO", zip: "00000" }).returning()).map(c => c.id);
  [typeId] = (await db.insert(ticketTypes).values({ companyId, name: "Task", typeKey: "task", category: "quick_task" }).returning()).map(t => t.id);
  const statuses = await db.insert(ticketTypeStatuses).values([
    { ticketTypeId: typeId, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 0 },
    { ticketTypeId: typeId, name: "Done", statusKey: "closed_won", displayOrder: 1, isFinal: "true" },
  ]).returning();
  ready = statuses[0].id; done = statuses[1].id;
});
afterAll(async () => {
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(sql`${companies.id} IN (${companyId}, ${other})`);
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});
// Multi-generation/revision fixtures make many serialized round trips to Development.
describe("IC10 supplemental invoices", { timeout: 60000 }, () => {
  it("replays the migration twice and proves nullable FK/link cleanup on PostgreSQL", async () => {
    const migration = await readFile("../../.migration-backup/migrations/0106_invoice_supplements.sql", "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN; CREATE SCHEMA ic10_proof; SET LOCAL search_path TO ic10_proof; CREATE TABLE invoices(id varchar PRIMARY KEY)");
      await client.query(migration); await client.query(migration);
      await client.query("INSERT INTO invoices(id) VALUES ('original'); INSERT INTO invoices VALUES ('supplement','original')");
      await client.query("SAVEPOINT invalid");
      await expect(client.query("INSERT INTO invoices VALUES ('bad','missing')")).rejects.toMatchObject({ code: "23503" });
      await client.query("ROLLBACK TO SAVEPOINT invalid; DELETE FROM invoices WHERE id='original'");
      expect((await client.query("SELECT supplements_invoice_id FROM invoices WHERE id='supplement'")).rows[0]).toEqual({ supplements_invoice_id: null });
    } finally { await client.query("ROLLBACK"); client.release(); }
  });
  it("detects only replacement acceptance with an issued earlier accepted source", async () => {
    const unissued = await fixture({ issued: false });
    expect((await sourceInvoicePanel(companyId, "estimate", unissued.estimate.id)).changeOrder).toBeNull();
    const pending = await fixture({ accept: false });
    expect((await sourceInvoicePanel(companyId, "estimate", pending.estimate.id)).changeOrder).toBeNull();
    await transitionEstimate(companyId, actor, pending.estimate.id, pending.next.id, "accept", { method: "phone" });
    expect((await sourceInvoicePanel(companyId, "estimate", pending.estimate.id)).changeOrder?.differenceCents).toBe(2000);
    expect((await readInvoice(companyId, pending.original.id)).preTaxTotalCents).toBe(4000);
  });
  it("creates a fresh PR with exact metadata, new source IDs and links in both directions", async () => {
    const f = await fixture();
    const before = await readInvoice(companyId, f.original.id);
    const draft = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    expect(draft.number).not.toBe(before.number);
    expect(draft).toMatchObject({ invoicePrefix: "PR", supplementsInvoiceId: before.id, supersedesInvoiceId: null,
      title: "Fixture landscaping — change order", poNumber: "NEW-PO",
      sourceSummary: `Change order · ${f.estimate.estimateNumber} v2`, preTaxTotalCents: 2000 });
    expect(draft.memo).toBe(`Supplemental to ${before.number} · per accepted estimate ${f.estimate.estimateNumber} version 2 (accepted 2032-11-23)`);
    expect(draft.lines.map(l => [l.description, l.quantity, l.amountCents])).toEqual([["Shrub (added)", "1.00", 1000], ["Tree", "1.00", 1000]]);
    expect(draft.lines.every(l => l.sectionLabel === "Front" && f.newLines.some(n => n.id === l.sourceId))).toBe(true);
    expect(draft.supplementalContext?.original.id).toBe(before.id);
    expect((await readInvoice(companyId, before.id)).supplementalInvoices?.map(i => i.id)).toContain(draft.id);
    const after = await readInvoice(companyId, before.id);
    expect(after.lines).toEqual(before.lines); expect(after.memo).toEqual(before.memo);
    expect((await sourceInvoicePanel(companyId, "estimate", f.estimate.id)).changeOrder?.differenceCents).toBe(0);
    expect((await listInvoiceChangeOrders(companyId)).some(c => c.estimateId === f.estimate.id)).toBe(false);
  });
  it("serializes concurrent retries, allocates once, and returns the same draft", async () => {
    const f = await fixture();
    const [before] = await db.select().from(invoiceNumberSequences).where(and(eq(invoiceNumberSequences.companyId, companyId), eq(invoiceNumberSequences.prefix, "PR")));
    const results = await Promise.all(Array.from({ length: 4 }, () => createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id)));
    expect(new Set(results.map(i => i.id)).size).toBe(1);
    const [after] = await db.select().from(invoiceNumberSequences).where(and(eq(invoiceNumberSequences.companyId, companyId), eq(invoiceNumberSequences.prefix, "PR")));
    expect(after.nextValue).toBe(before.nextValue + 1);
    await issue(results[0].id);
    expect((await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id)).id).toBe(results[0].id);
  });
  it.each(["earlier-first", "later-first"])("keeps successive supplements valued against their own baseline: %s", async order => {
    const f = await fixture();
    const earlier = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    const [third] = await db.insert(estimateVersions).values({ companyId, estimateId: f.estimate.id, versionNumber: 3,
      status: "sent", sentAt: new Date(), createdFromVersionId: f.next.id, frozenSubtotalCents: 7000, frozenTotalCents: 7000 }).returning();
    const [section] = await db.insert(estimateSections).values({ companyId, versionId: third.id, name: "Front", sortOrder: 1 }).returning();
    await db.insert(estimateLines).values(f.newLines.map(({ id: _id, createdAt: _created, updatedAt: _updated, ...line }) => ({
      ...line, versionId: third.id, sectionId: section.id,
      ...(line.name === "Tree" ? { quantity: "2.00", extendedCents: 2000 } : {}),
    })));
    await db.update(estimates).set({ currentVersionId: third.id }).where(eq(estimates.id, f.estimate.id));
    await transitionEstimate(companyId, actor, f.estimate.id, third.id, "accept", { method: "phone", acceptedOn: "2032-11-24" });
    const later = await createSupplementalInvoice(companyId, actor, f.estimate.id, third.id);
    expect(earlier.preTaxTotalCents).toBe(2000); expect(later.preTaxTotalCents).toBe(1000);
    for (const id of [earlier.id, later.id]) {
      const detail = await readInvoice(companyId, id);
      expect(detail.pushReadiness.problems.some(p => p.code === "SUPPLEMENT_TOTAL_MISMATCH")).toBe(false);
      // Prove the real push gate passes the comparison without any external
      // write: these isolated fixtures intentionally have no QBO customer link.
      await expect(pushInvoice(companyId, actor, id, {})).rejects.toMatchObject({ error: "CUSTOMER_NOT_LINKED" });
    }
    const sequence = order === "earlier-first" ? [earlier, later] : [later, earlier];
    await issue(sequence[0].id);
    expect((await db.select().from(tickets).where(eq(tickets.id, f.job.id)))[0].currentStatusId).toBe(ready);
    expect((await readInvoice(companyId, sequence[1].id)).pushReadiness.problems.some(p => p.code === "SUPPLEMENT_TOTAL_MISMATCH")).toBe(false);
    await issue(sequence[1].id);
    expect((await db.select().from(tickets).where(eq(tickets.id, f.job.id)))[0].currentStatusId).toBe(done);
    // Revision copies invoice-owned cohort provenance; the later obligation
    // must not retroactively reduce the earlier supplemental's expected $20.
    const revision = await reviseInvoice(companyId, actor, earlier.id);
    expect(revision.preTaxTotalCents).toBe(2000);
    expect(revision.pushReadiness.problems.some(p => p.code === "SUPPLEMENT_TOTAL_MISMATCH")).toBe(false);
    expect((await estimateInvoiceAccounting(db, companyId, f.estimate.id)).difference).toBe(0);
  });
  it("counts multiple originals once each and links the supplemental from every original", async () => {
    const f = await fixture({ issued: false });
    const second = await createDraftInvoice(companyId, actor, { customerId, prefix: "PR", kind: "standalone", title: "Historical split fixture" });
    await db.update(invoiceLines).set({ invoiceId: second.id }).where(eq(invoiceLines.id, f.original.lines[1].id));
    await mutateDraft(companyId, f.original.id, async () => {});
    await mutateDraft(companyId, second.id, async () => {});
    await issue(f.original.id); await issue(second.id);
    const change = (await sourceInvoicePanel(companyId, "estimate", f.estimate.id)).changeOrder!;
    expect(change.differenceCents).toBe(2000); expect(change.originals).toHaveLength(2);
    const draft = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    expect(draft.preTaxTotalCents).toBe(2000);
    expect(draft.memo).toContain(`${f.original.number}, ${second.number}`);
    expect((await readInvoice(companyId, second.id)).supplementalInvoices?.map(i => i.id)).toContain(draft.id);
  });
  it("applies only increased labor and total frozen discounts as amounts", async () => {
    const f = await fixture({ labor: "3", oldLaborDiscount: 100, newLaborDiscount: 300, oldDiscount: 100, newDiscount: 300 });
    const draft = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    expect(draft).toMatchObject({ laborDiscountKind: "amount", laborDiscountValue: 200, totalDiscountKind: "amount",
      totalDiscountValue: 200, preTaxTotalCents: 2600 });
    expect(draft.pushReadiness.problems.some(p => p.code === "SUPPLEMENT_TOTAL_MISMATCH")).toBe(false);
  });
  it.each([{ labor: "1" }, { oldDiscount: 500, newDiscount: 100 }])("blocks reductions/shrunk discounts until a note or adjustment %j", async options => {
    const f = await fixture(options);
    let draft = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    expect(draft.pushReadiness.problems[0].code).toBe("SUPPLEMENT_TOTAL_MISMATCH");
    await expect(pushInvoice(companyId, actor, draft.id, {})).rejects.toMatchObject({ error: "SUPPLEMENT_TOTAL_MISMATCH" });
    expect((await listInvoices(companyId, {})).find(i => i.id === draft.id)?.pushReadiness.problems[0].code).toBe("SUPPLEMENT_TOTAL_MISMATCH");
    await expect(acknowledgeEstimateTotal(companyId, actor, draft.id, { note: "  " })).rejects.toThrow();
    draft = await acknowledgeEstimateTotal(companyId, actor, draft.id, { note: "Reviewer accepted the explicit reduction treatment" });
    expect(draft.pushReadiness.problems.some(p => p.code === "SUPPLEMENT_TOTAL_MISMATCH")).toBe(false);
    draft = await patchInvoiceLine(companyId, actor, draft.id, draft.lines[0].id, { rateCents: 999 });
    expect(draft.pushReadiness.problems[0].code).toBe("SUPPLEMENT_TOTAL_MISMATCH");
  });
  it("clears a mismatch through deliberate amount adjustment", async () => {
    const f = await fixture({ labor: "1" });
    let draft = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    draft = await patchInvoiceLine(companyId, actor, draft.id, draft.lines[0].id, { rateCents: 0 });
    expect(draft.preTaxTotalCents).toBe(1000);
    expect(draft.pushReadiness.problems.some(p => p.code === "SUPPLEMENT_TOTAL_MISMATCH")).toBe(false);
  });
  it("excludes original, revision and supplemental surcharges from accepted cohort differences", async () => {
    const f = await fixture({ issued: false });
    await patchDraftInvoice(companyId, actor, f.original.id, { fuelSurcharge: { kind: "amount", value: "5" } });
    await issue(f.original.id);
    expect((await sourceInvoicePanel(companyId, "estimate", f.estimate.id)).changeOrder?.differenceCents).toBe(2000);
    let supplement = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    supplement = await patchDraftInvoice(companyId, actor, supplement.id, { fuelSurcharge: { kind: "percent", value: "2.99" } });
    expect(supplement).toMatchObject({ fuelSurchargeCents: 60, preTaxTotalCents: 2060 });
    expect(supplement.pushReadiness.problems.some(p => p.code === "SUPPLEMENT_TOTAL_MISMATCH")).toBe(false);
    expect((await sourceInvoicePanel(companyId, "estimate", f.estimate.id)).differenceCents).toBe(0);
    const revision = await reviseInvoice(companyId, actor, f.original.id);
    const changed = await patchDraftInvoice(companyId, actor, revision.id, { fuelSurcharge: { kind: "amount", value: "99" } });
    expect(changed.preTaxTotalCents).toBe(13900);
    expect((await sourceInvoicePanel(companyId, "estimate", f.estimate.id)).differenceCents).toBe(0);
    expect((await readInvoice(companyId, supplement.id)).pushReadiness.problems.some(p => p.code === "SUPPLEMENT_TOTAL_MISMATCH")).toBe(false);
  });
  it("uses legacy frozen subtotal without inventing discounts", async () => {
    const f = await fixture({ legacy: true });
    expect((await sourceInvoicePanel(companyId, "estimate", f.estimate.id)).changeOrder?.differenceCents).toBe(2000);
    const draft = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    expect(draft.preTaxTotalCents).toBe(2000); expect(draft.totalDiscountKind).toBeNull();
  });
  it("offers only unpaid revision for negatives; paid/partial get credit guidance; zero never creates", async () => {
    const f = await fixture({ shrub: "1", fee: false });
    let panel = await sourceInvoicePanel(companyId, "estimate", f.estimate.id);
    expect(panel.changeOrder).toMatchObject({ differenceCents: -1000, reviseInvoice: { id: f.original.id } });
    for (const paymentState of ["paid", "partial"] as const) {
      await db.update(invoices).set({ paymentState }).where(eq(invoices.id, f.original.id));
      panel = await sourceInvoicePanel(companyId, "estimate", f.estimate.id);
      expect(panel.changeOrder?.reviseInvoice).toBeNull();
    }
    await expect(createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id)).rejects.toMatchObject({ error: "NO_POSITIVE_CHANGE_ORDER" });
    const zero = await fixture({ shrub: "2", fee: false });
    expect((await sourceInvoicePanel(companyId, "estimate", zero.estimate.id)).changeOrder?.differenceCents).toBe(0);
    await expect(createSupplementalInvoice(companyId, actor, zero.estimate.id, zero.next.id)).rejects.toMatchObject({ error: "NO_POSITIVE_CHANGE_ORDER" });
  });
  it("counts revision compositions once, cancels/releases supplements, and keeps the job open until issue", async () => {
    const f = await fixture();
    let draft = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    expect((await db.select().from(tickets).where(eq(tickets.id, f.job.id)))[0].currentStatusId).toBe(ready);
    const revision = await reviseInvoice(companyId, actor, f.original.id);
    expect((await estimateInvoiceAccounting(db, companyId, f.estimate.id)).difference).toBe(0);
    // IC9 keeps the issued predecessor effective for job/campaign mirrors.
    await issue(draft.id);
    expect((await db.select().from(tickets).where(eq(tickets.id, f.job.id)))[0].currentStatusId).toBe(done);
    await cancelDraftInvoice(companyId, actor, revision.id, "Fixture retry");
    // Cancellation of the unrelated revision does not issue or rewrite the supplemental.
    const g = await fixture();
    draft = await createSupplementalInvoice(companyId, actor, g.estimate.id, g.next.id);
    await cancelDraftInvoice(companyId, actor, draft.id, "Fixture cancellation");
    const replacement = await createSupplementalInvoice(companyId, actor, g.estimate.id, g.next.id);
    expect(replacement.id).not.toBe(draft.id);
    await issue(replacement.id);
    expect((await db.select().from(tickets).where(eq(tickets.id, g.job.id)))[0].currentStatusId).toBe(done);
  });
  it("uses merged IC9 number guards, revision rows and cancellation fallback for supplemental accounting", async () => {
    const f = await fixture();
    const current = async () => {
      const accounting = await estimateInvoiceAccounting(db, companyId, f.estimate.id);
      const index = await listInvoices(companyId, { search: f.original.number });
      expect(accounting.live.filter(i => i.invoiceSeq === f.original.invoiceSeq).map(i => i.id)).toEqual(index.map(i => i.id));
      return accounting;
    };
    const revision = await reviseInvoice(companyId, actor, f.original.id);
    expect(revision).toMatchObject({ revision: 1, status: "draft", supersedesInvoiceId: f.original.id,
      invoiceSeq: f.original.invoiceSeq, number: f.original.number });
    expect((await readInvoice(companyId, f.original.id)).status).toBe("issued");
    const changed = await patchInvoiceLine(companyId, actor, revision.id, revision.lines[0].id, { quantity: "3" });
    expect(changed.preTaxTotalCents).toBe(5000);
    expect((await current()).difference).toBe(1000);
    // The merged guard allows an issued predecessor alongside its draft, but
    // forbids promotion without IC9's atomic predecessor-superseding path.
    await expect(db.transaction(tx => setInvoiceStatus(tx, companyId, revision.id, "issued")))
      .rejects.toMatchObject({ cause: { code: "23505", constraint: "invoices_issued_number_idx" } });
    expect((await readInvoice(companyId, revision.id)).status).toBe("draft");
    const supplemental = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    expect(supplemental.preTaxTotalCents).toBe(1000);
    expect(supplemental.pushReadiness.problems.some(p => p.code === "SUPPLEMENT_TOTAL_MISMATCH")).toBe(false);
    await cancelDraftInvoice(companyId, actor, revision.id, "Use the merged IC9 cancellation path");
    const restored = await current();
    expect(restored.live.some(i => i.id === f.original.id)).toBe(true);
    expect(restored.live.some(i => i.id === revision.id)).toBe(false);
    expect(restored.difference).toBe(1000);
    const mismatch = (await readInvoice(companyId, supplemental.id)).pushReadiness.problems.find(p => p.code === "SUPPLEMENT_TOTAL_MISMATCH");
    expect(mismatch).toMatchObject({ expectedCents: 2000, actualCents: 1000 });
  });
  it("links an empty discount-shrink draft to its source job and blocks review", async () => {
    const f = await fixture({ shrub: "2", fee: false, oldDiscount: 500, newDiscount: 0 });
    let draft = await createSupplementalInvoice(companyId, actor, f.estimate.id, f.next.id);
    expect(draft.lines).toHaveLength(0); expect(draft.sourceJob?.id).toBe(f.job.id);
    expect(draft.pushReadiness.problems[0]).toMatchObject({ code: "SUPPLEMENT_TOTAL_MISMATCH", expectedCents: 500, actualCents: 0 });
    expect((await sourceInvoicePanel(companyId, "estimate", f.estimate.id)).invoices.some(i => i.id === draft.id)).toBe(true);
    draft = await patchDraftInvoice(companyId, actor, draft.id, { memo: "Explicit review" });
    expect(draft.sourceJob?.id).toBe(f.job.id);
  });
  it("enforces route access, feature/company boundaries, strict input and stale-version rejection", async () => {
    const f = await fixture();
    const appFor = (company = companyId, role = "office") => {
      const app = express(); app.use(express.json()); app.use((req, _res, next) => {
        req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
        req.user = { id: actor, activeCompanyId: company, activeRole: role } as Express.User; next();
      }); registerInvoiceRoutes(app); return app;
    };
    const url = `/api/invoices/estimates/${f.estimate.id}/supplement`;
    expect((await request(appFor()).post(url).send({ versionId: f.old.id })).status).toBe(409);
    expect((await request(appFor()).post(url).send({ versionId: f.next.id, extra: true })).status).toBe(400);
    expect((await request(appFor(companyId, "field")).post(url).send({ versionId: f.next.id })).status).toBe(403);
    await expect(createSupplementalInvoice(other, actor, f.estimate.id, f.next.id)).rejects.toMatchObject({ error: "INVOICE_CENTER_DISABLED" });
    await db.insert(settings).values({ companyId: other, companyName: "Other disposable", featureFlags: '{"invoiceCenter":true}' });
    expect((await request(appFor(other)).post(url).send({ versionId: f.next.id })).status).toBe(404);
    expect((await request(appFor()).post(url).send({ versionId: f.next.id })).status).toBe(201);
    expect((await request(appFor()).get("/api/invoices/change-orders")).status).toBe(200);
  });
});
