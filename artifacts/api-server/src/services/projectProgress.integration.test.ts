import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import express from "express";
import request from "supertest";
import {
  companies,
  crews,
  customers,
  estimateLines,
  estimates,
  estimateSections,
  estimateVersions,
  invoices,
  pool as schemaPool,
  projectLineProgress,
  projectProgressUpdates,
  settings,
  tickets,
  ticketTypes,
  ticketTypeStatuses,
  users,
  visits,
} from "@workspace/db";
import { versionDiscountShares } from "@workspace/db/estimate-math";
import type { ProjectLedgerDto } from "@workspace/db/invoice-contracts";
import { db, pool } from "../db";
import { lockVisitCompany } from "../lib/visitLocks";
import { registerProjectBillingRoutes } from "../routes/projectBilling";
import { transitionEstimate } from "./estimateLifecycle";
import { createDraftFromJob } from "./invoiceFeeders";
import { setInvoiceStatus } from "./invoices";
import { invoiceSourceSync } from "./invoiceSourceSync";
import {
  billProjectDeposit,
  billProjectProgress,
  listProjects,
  projectLedger,
  projectStep,
  recordProjectProgress,
  weekStartOf,
} from "./projectBilling";

const companyId = `pc1-${randomUUID()}`;
const otherCompanyId = `pc1-other-${randomUUID()}`;
const actor = randomUUID();
const TODAY = "2026-12-17"; // a Thursday, Colorado calendar day
let customerId: string;
let typeId: string;
let estimateRequestTypeId: string;
const status: Record<string, string> = {};

function makeApp(role: string, tags: string[] = [], company = companyId) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
    req.user = { id: actor, activeCompanyId: company, activeRole: role, activeTags: tags } as unknown as Express.User;
    next();
  });
  registerProjectBillingRoutes(app);
  return app;
}

async function issue(invoiceId: string, opts: { paid?: boolean } = {}) {
  await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await setInvoiceStatus(tx, companyId, invoiceId, "issued");
    const [inv] = await tx
      .update(invoices)
      .set({
        qboInvoiceId: `qbo-${invoiceId}`,
        issuedAt: new Date(),
        deliveryState: "sent",
        paymentState: opts.paid ? "paid" : "unpaid",
      })
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)))
      .returning();
    await invoiceSourceSync(tx, inv, "issue", actor);
    await invoiceSourceSync(tx, inv, "deliver", actor);
  });
}

interface LineSpec {
  key: string;
  section: string;
  name: string;
  quantity: string;
  unit: string;
  rateCents: number;
  amountCents: number;
}

const EST_1042_LINES: LineSpec[] = [
  { key: "turf", section: "Site Prep", name: "Turf removal", quantity: "42000.00", unit: "SF", rateCents: 45, amountCents: 1_890_000 },
  { key: "grading", section: "Site Prep", name: "Fine grading", quantity: "42000.00", unit: "SF", rateCents: 18, amountCents: 756_000 },
  { key: "mainline", section: "Irrigation", name: "Mainline", quantity: "1.00", unit: "lot", rateCents: 4_850_000, amountCents: 4_850_000 },
  { key: "controllers", section: "Irrigation", name: "Controllers", quantity: "4.00", unit: "ea", rateCents: 285_000, amountCents: 1_140_000 },
  { key: "drip", section: "Irrigation", name: "Drip zones", quantity: "26.00", unit: "ea", rateCents: 115_000, amountCents: 2_990_000 },
  { key: "flagstone", section: "Hardscape", name: "Flagstone", quantity: "3200.00", unit: "SF", rateCents: 1_850, amountCents: 5_920_000 },
  { key: "boulder", section: "Hardscape", name: "Boulder wall", quantity: "180.00", unit: "LF", rateCents: 14_500, amountCents: 2_610_000 },
  { key: "shrubs", section: "Planting", name: "Shrubs", quantity: "640.00", unit: "ea", rateCents: 4_800, amountCents: 3_072_000 },
  { key: "trees", section: "Planting", name: "Trees", quantity: "38.00", unit: "ea", rateCents: 46_500, amountCents: 1_767_000 },
  { key: "sod", section: "Planting", name: "Sod", quantity: "18000.00", unit: "SF", rateCents: 92, amountCents: 1_656_000 },
];

const TWO_LINES: LineSpec[] = [
  { key: "a", section: "Main", name: "Walkway", quantity: "10.00", unit: "SF", rateCents: 10_000, amountCents: 100_000 },
  { key: "b", section: "Main", name: "Lighting", quantity: "1.00", unit: "ea", rateCents: 50_000, amountCents: 50_000 },
];

async function createProject(opts: {
  lines: LineSpec[];
  statusKey?: string;
  customer?: string;
  totalDiscountCents?: number;
  versionStatus?: "accepted" | "draft";
  voided?: boolean;
  linkTicket?: boolean;
  assignedToId?: string;
}) {
  const customer = opts.customer ?? customerId;
  let job: typeof tickets.$inferSelect | null = null;
  if (opts.linkTicket !== false) {
    [job] = await db
      .insert(tickets)
      .values({
        companyId,
        customerId: customer,
        ticketTypeId: typeId,
        currentStatusId: status[opts.statusKey ?? "in_progress"],
        title: "PC1 job",
        billingBehavior: "invoice_required",
        createdById: actor,
        assignedToId: opts.assignedToId ?? null,
      })
      .returning();
  }
  const [estimate] = await db
    .insert(estimates)
    .values({
      companyId,
      customerId: customer,
      ticketId: job?.id ?? null,
      estimateNumber: `EST-PC1-${randomUUID().slice(0, 8)}`,
      title: "PC1 project",
      voidedAt: opts.voided ? new Date() : null,
    })
    .returning();
  const totalDisc = opts.totalDiscountCents ?? 0;
  const subtotal = opts.lines.reduce((s, l) => s + l.amountCents, 0);
  const accepted = (opts.versionStatus ?? "accepted") === "accepted";
  const [version] = await db
    .insert(estimateVersions)
    .values({
      companyId,
      estimateId: estimate.id,
      versionNumber: 1,
      status: accepted ? "accepted" : "draft",
      acceptedAt: accepted ? new Date("2026-12-14T16:00:00Z") : null,
      acceptedOn: accepted ? "2026-12-14" : null,
      totalDiscountKind: totalDisc > 0 ? "amount" : null,
      totalDiscountValue: totalDisc > 0 ? totalDisc : null,
      totalDiscountLabel: totalDisc > 0 ? "Project discount" : null,
      frozenSubtotalCents: accepted ? subtotal : null,
      frozenLaborDiscountCents: accepted ? 0 : null,
      frozenTotalDiscountCents: accepted ? totalDisc : null,
      frozenTotalCents: accepted ? subtotal - totalDisc : null,
    })
    .returning();
  const sectionNames = [...new Set(opts.lines.map(l => l.section))];
  const sections = await db
    .insert(estimateSections)
    .values(sectionNames.map((name, sortOrder) => ({ companyId, versionId: version.id, name, sortOrder })))
    .returning();
  const sectionByName = new Map(sections.map(s => [s.name, s.id]));
  const lines = await db
    .insert(estimateLines)
    .values(opts.lines.map((l, sortOrder) => ({
      companyId,
      versionId: version.id,
      sectionId: sectionByName.get(l.section)!,
      lineType: "custom" as const,
      priceSource: "manual" as const,
      name: l.name,
      unit: l.unit,
      quantity: l.quantity,
      unitPriceCents: l.rateCents,
      extendedCents: l.amountCents,
      umbrellaKey: "landscape_materials" as const,
      sortOrder,
    })))
    .returning();
  await db.update(estimates).set({ currentVersionId: version.id }).where(eq(estimates.id, estimate.id));
  const lineId = new Map(opts.lines.map((l, idx) => [l.key, lines[idx].id]));
  return { job, estimate, version, lines, L: (key: string) => lineId.get(key)! };
}

const ledgerOf = (estimateId: string, today = TODAY) =>
  db.transaction(tx => projectLedger(tx, companyId, estimateId, { today }), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
const lineOf = (ledger: ProjectLedgerDto, id: string) => ledger.lines.find(l => l.id === id)!;
const net = (l: ProjectLedgerDto["lines"][number]) => l.amountCents - l.laborDiscountShareCents - l.totalDiscountShareCents;
const updateCount = async (estimateId: string) =>
  (await db.select().from(projectProgressUpdates).where(eq(projectProgressUpdates.estimateId, estimateId))).length;

beforeAll(async () => {
  await db.insert(companies).values([companyId, otherCompanyId].map(id => ({ id, slug: id, name: "PC1 disposable" })));
  await db.insert(users).values({ id: actor, name: "PC1 Office", passwordHash: "not-a-login" });
  await db.insert(settings).values([companyId, otherCompanyId].map(id => ({
    companyId: id,
    companyName: "PC1 disposable",
    featureFlags: '{"invoiceCenter":true}',
  })));
  [{ id: customerId }] = await db
    .insert(customers)
    .values({ companyId, name: "PC1 Customer", street: "1 Main", city: "Denver", state: "CO", zip: "80202" })
    .returning();
  [{ id: typeId }] = await db
    .insert(ticketTypes)
    .values({ companyId, name: "Project", typeKey: "project", category: "project" })
    .returning();
  const rows = await db
    .insert(ticketTypeStatuses)
    .values([
      { ticketTypeId: typeId, name: "In Progress", statusKey: "in_progress", displayOrder: 0 },
      { ticketTypeId: typeId, name: "Work completed", statusKey: "work_completed", displayOrder: 1 },
      { ticketTypeId: typeId, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 2 },
      { ticketTypeId: typeId, name: "Done", statusKey: "closed_won", displayOrder: 3, isFinal: "true" },
    ])
    .returning();
  for (const row of rows) status[row.statusKey!] = row.id;
  [{ id: estimateRequestTypeId }] = await db
    .insert(ticketTypes)
    .values({ companyId, name: "Estimate Request", typeKey: "estimate_request", category: "project" })
    .returning();
  const erRows = await db
    .insert(ticketTypeStatuses)
    .values([
      { ticketTypeId: estimateRequestTypeId, name: "New", statusKey: "new", displayOrder: 0 },
      { ticketTypeId: estimateRequestTypeId, name: "Estimating", statusKey: "estimating", displayOrder: 1 },
      { ticketTypeId: estimateRequestTypeId, name: "Proposal sent", statusKey: "proposal_sent", displayOrder: 2 },
    ])
    .returning();
  for (const row of erRows) status[`er_${row.statusKey}`] = row.id;
});

afterAll(async () => {
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(sql`${companies.id} IN (${companyId}, ${otherCompanyId})`);
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});

describe("PC1 progress records and projects API", { timeout: 60000 }, () => {
  it("applies migration 0130 idempotently with named constraints", async () => {
    const migration = await readFile("../../.migration-backup/migrations/0130_project_progress.sql", "utf8");
    const client = await pool.connect();
    try {
      await client.query(`
        BEGIN;
        CREATE SCHEMA pc1_proof;
        SET LOCAL search_path TO pc1_proof;
        CREATE TABLE companies (id varchar PRIMARY KEY);
        CREATE TABLE users (id varchar PRIMARY KEY);
        CREATE TABLE estimates (id varchar PRIMARY KEY);
        CREATE TABLE invoices (id varchar PRIMARY KEY);
        CREATE TABLE estimate_lines (id varchar PRIMARY KEY);
        INSERT INTO companies VALUES ('co'); INSERT INTO estimates VALUES ('est');
        INSERT INTO estimate_lines VALUES ('el'); INSERT INTO invoices VALUES ('inv');
      `);
      await client.query(migration);
      await client.query(migration);
      await client.query("SAVEPOINT s1");
      await expect(client.query(
        "INSERT INTO project_progress_updates(company_id, estimate_id, source) VALUES ('co','est','manual')",
      )).rejects.toMatchObject({ code: "23514", constraint: "project_progress_updates_source_check" });
      await client.query("ROLLBACK TO SAVEPOINT s1");
      await expect(client.query(
        "INSERT INTO project_progress_updates(company_id, estimate_id, source, invoice_id) VALUES ('co','est','update','inv')",
      )).rejects.toMatchObject({ code: "23514", constraint: "project_progress_updates_invoice_source_check" });
      await client.query("ROLLBACK TO SAVEPOINT s1");
      const { rows: [u] } = await client.query(
        "INSERT INTO project_progress_updates(id, company_id, estimate_id, source, invoice_id) VALUES ('u1','co','est','invoice','inv') RETURNING id",
      );
      expect(u.id).toBe("u1");
      await client.query("SAVEPOINT s2");
      await expect(client.query(
        "INSERT INTO project_line_progress(company_id, update_id, estimate_line_id, complete_fraction) VALUES ('co','u1','el',1.5)",
      )).rejects.toMatchObject({ code: "23514", constraint: "project_line_progress_complete_fraction_check" });
      await client.query("ROLLBACK TO SAVEPOINT s2");
      await client.query("INSERT INTO project_progress_updates(id, company_id, estimate_id, source) VALUES ('u2','co','est','update')");
      await client.query("INSERT INTO project_line_progress(company_id, update_id, estimate_line_id, complete_fraction) VALUES ('co','u2','el',0.333333)");
      await expect(client.query(
        "INSERT INTO project_line_progress(company_id, update_id, estimate_line_id, complete_fraction) VALUES ('co','u2','el',0.5)",
      )).rejects.toMatchObject({ code: "23505", constraint: "project_line_progress_update_line_unique" });
      await client.query("ROLLBACK TO SAVEPOINT s2");
      // Deleting the invoice keeps the record but clears the link.
      await client.query("DELETE FROM invoices WHERE id = 'inv'");
      const { rows: [kept] } = await client.query("SELECT invoice_id FROM project_progress_updates WHERE id = 'u1'");
      expect(kept.invoice_id).toBeNull();
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("converts quantities and percents, validates input and drops unchanged lines", async () => {
    const p = await createProject({ lines: TWO_LINES });
    const app = makeApp("office");
    const url = `/api/estimates/${p.estimate.id}/progress`;

    const ok = await request(app).post(url).send({
      lines: [{ estimateLineId: p.L("a"), completeQuantity: "2.5" }, { estimateLineId: p.L("b"), completePercent: 40 }],
      note: "Walkway forms set",
    });
    expect(ok.status).toBe(200);
    const ledger = ok.body as ProjectLedgerDto;
    expect(lineOf(ledger, p.L("a")).completeToDate).toBe(0.25);
    expect(lineOf(ledger, p.L("a")).valueCompleteCents).toBe(25_000);
    expect(lineOf(ledger, p.L("b")).completeToDate).toBe(0.4);
    expect(lineOf(ledger, p.L("b")).valueCompleteCents).toBe(20_000);
    expect(ledger.progress.workCompleteCents).toBe(45_000);
    expect(ledger.progress.needsBillingCents).toBe(45_000);
    expect(ledger.progress.step).toBe("needs_billing");
    expect(ledger.progress.lastUpdate).toMatchObject({ byName: "PC1 Office", source: "update", invoiceNumber: null });
    expect(ledger.progress.history).toHaveLength(1);
    expect(ledger.progress.history[0]).toMatchObject({ note: "Walkway forms set", workCompleteCents: 45_000 });

    // Over the line quantity, both fields, neither field, bad note, unknown key, wrong line.
    const bad = [
      { lines: [{ estimateLineId: p.L("a"), completeQuantity: 11 }] },
      { lines: [{ estimateLineId: p.L("a"), completeQuantity: 2, completePercent: 20 }] },
      { lines: [{ estimateLineId: p.L("a") }] },
      { lines: [{ estimateLineId: p.L("a"), completePercent: 101 }] },
      { lines: [{ estimateLineId: p.L("a"), completeQuantity: 1.005 }] },
      { lines: [] },
      { lines: [{ estimateLineId: p.L("a"), completePercent: 10 }], note: "x".repeat(501) },
      { lines: [{ estimateLineId: p.L("a"), completePercent: 10 }], extra: true },
    ];
    for (const body of bad) expect((await request(app).post(url).send(body)).status).toBe(400);
    const notOnEstimate = await request(app).post(url).send({ lines: [{ estimateLineId: randomUUID(), completePercent: 10 }] });
    expect(notOnEstimate.status).toBe(400);
    expect(notOnEstimate.body.error).toBe("LINE_NOT_ON_ESTIMATE");

    // A full quantity is allowed; percent 25 on line a is unchanged and is dropped.
    expect(await updateCount(p.estimate.id)).toBe(1);
    const unchanged = await request(app).post(url).send({ lines: [{ estimateLineId: p.L("a"), completePercent: 25 }] });
    expect(unchanged.status).toBe(200);
    expect(await updateCount(p.estimate.id)).toBe(1);
    const full = await request(app).post(url).send({
      lines: [{ estimateLineId: p.L("a"), completePercent: 25 }, { estimateLineId: p.L("b"), completeQuantity: 1 }],
    });
    expect(full.status).toBe(200);
    expect(await updateCount(p.estimate.id)).toBe(2);
    const rows = await db.select().from(projectLineProgress).where(eq(projectLineProgress.companyId, companyId));
    const latest = rows.filter(r => r.estimateLineId === p.L("b")).map(r => r.completeFraction).sort();
    expect(latest).toEqual(["0.400000", "1.000000"]);
    // Line a was dropped from the second update: still only one row for it.
    expect(rows.filter(r => r.estimateLineId === p.L("a"))).toHaveLength(1);

    // A thirds fraction is rounded to 6 places.
    const thirds = await createProject({ lines: [{ key: "t", section: "Main", name: "Posts", quantity: "3.00", unit: "ea", rateCents: 10_000, amountCents: 30_000 }] });
    const t = await recordProjectProgress(companyId, actor, { estimateId: thirds.estimate.id }, { lines: [{ estimateLineId: thirds.L("t"), completeQuantity: 1 }] });
    expect(lineOf(t, thirds.L("t")).completeToDate).toBe(0.333333);
    expect(lineOf(t, thirds.L("t")).valueCompleteCents).toBe(10_000);
  });

  it("uses the newest record, allows lowering and shows billed ahead", async () => {
    const p = await createProject({ lines: TWO_LINES });
    await recordProjectProgress(companyId, actor, { estimateId: p.estimate.id }, { lines: [{ estimateLineId: p.L("a"), completePercent: 60 }] });
    const bill = await billProjectProgress(companyId, actor, p.estimate.id, { lines: [{ estimateLineId: p.L("a"), donePercent: 60 }] });
    const lowered = await recordProjectProgress(companyId, actor, { estimateId: p.estimate.id }, {
      lines: [{ estimateLineId: p.L("a"), completePercent: 30 }],
      note: "Measured again",
    });
    const a = lineOf(lowered, p.L("a"));
    expect(a.completeToDate).toBe(0.3);
    expect(a.valueCompleteCents).toBe(30_000);
    expect(a.doneToDate).toBe(0.6); // billed done-to-date is untouched
    expect(lowered.totals.draftCents).toBe(60_000);
    expect(lowered.progress.workCompleteCents).toBe(30_000);
    expect(lowered.progress.billedAheadCents).toBe(30_000);
    expect(lowered.progress.needsBillingCents).toBe(0);
    expect(lowered.progress.step).toBe("in_progress");
    // Lowering never touched the draft.
    const [draft] = await db.select().from(invoices).where(eq(invoices.id, bill.id));
    expect(draft.status).toBe("draft");
    // Two updates; billing at 60% matched the record, so it wrote nothing.
    expect(lowered.progress.history.map(h => [h.source, h.workCompleteCents])).toEqual([["update", 30_000], ["update", 60_000]]);
  });

  it("follows change orders forward and drops lines removed in the new version", async () => {
    const p = await createProject({ lines: TWO_LINES });
    await recordProjectProgress(companyId, actor, { estimateId: p.estimate.id }, {
      lines: [{ estimateLineId: p.L("a"), completePercent: 50 }, { estimateLineId: p.L("b"), completePercent: 100 }],
    });
    const v2 = await transitionEstimate(companyId, actor, p.estimate.id, p.version.id, "revise", {});
    const [v2Row] = await db.select().from(estimateVersions).where(eq(estimateVersions.id, v2.version.id));
    const map = v2Row.revisionIdMap!.lines!;
    const aV2 = map[p.L("a")];
    await db.delete(estimateLines).where(eq(estimateLines.id, map[p.L("b")]));
    await transitionEstimate(companyId, actor, p.estimate.id, v2.version.id, "send", { method: "email" });
    await transitionEstimate(companyId, actor, p.estimate.id, v2.version.id, "accept", { method: "phone" });

    const ledger = await ledgerOf(p.estimate.id);
    expect(ledger.lines.map(l => l.id)).toEqual([aV2]);
    expect(lineOf(ledger, aV2).completeToDate).toBe(0.5);
    expect(ledger.progress.workCompleteCents).toBe(50_000);
    expect(ledger.progress.history[0].workCompleteCents).toBe(50_000);

    // The v1 line id is no longer on the estimate.
    await expect(recordProjectProgress(companyId, actor, { estimateId: p.estimate.id }, {
      lines: [{ estimateLineId: p.L("a"), completePercent: 70 }],
    })).rejects.toMatchObject({ status: 400, error: "LINE_NOT_ON_ESTIMATE" });
    const moved = await recordProjectProgress(companyId, actor, { estimateId: p.estimate.id }, {
      lines: [{ estimateLineId: aV2, completePercent: 70 }],
    });
    expect(lineOf(moved, aV2).completeToDate).toBe(0.7);
  });

  it("records progress when a bill moves it past the record, but never for deposits", async () => {
    const p = await createProject({ lines: TWO_LINES });
    await recordProjectProgress(companyId, actor, { estimateId: p.estimate.id }, {
      lines: [{ estimateLineId: p.L("a"), completePercent: 40 }, { estimateLineId: p.L("b"), completePercent: 80 }],
    });
    const bill = await billProjectProgress(companyId, actor, p.estimate.id, {
      lines: [{ estimateLineId: p.L("a"), donePercent: 60 }, { estimateLineId: p.L("b"), donePercent: 50 }],
    });
    const ups = await db.select().from(projectProgressUpdates)
      .where(and(eq(projectProgressUpdates.estimateId, p.estimate.id), eq(projectProgressUpdates.source, "invoice")));
    expect(ups).toHaveLength(1);
    expect(ups[0].invoiceId).toBe(bill.id);
    expect(ups[0].recordedById).toBe(actor);
    const rows = await db.select().from(projectLineProgress).where(eq(projectLineProgress.updateId, ups[0].id));
    expect(rows.map(r => [r.estimateLineId, r.completeFraction])).toEqual([[p.L("a"), "0.600000"]]);

    const ledger = await ledgerOf(p.estimate.id);
    expect(lineOf(ledger, p.L("a")).completeToDate).toBe(0.6);
    expect(lineOf(ledger, p.L("b")).completeToDate).toBe(0.8);
    expect(ledger.progress.lastUpdate).toMatchObject({ source: "invoice", invoiceNumber: bill.number });
    expect(ledger.progress.history[0]).toMatchObject({ source: "invoice", invoiceNumber: bill.number, workCompleteCents: 100_000 });

    // A discarded draft leaves its progress in place.
    await db.transaction(async tx => {
      await lockVisitCompany(tx, companyId);
      await setInvoiceStatus(tx, companyId, bill.id, "void");
    });
    const afterDiscard = await ledgerOf(p.estimate.id);
    expect(lineOf(afterDiscard, p.L("a")).completeToDate).toBe(0.6);

    const dep = await createProject({ lines: TWO_LINES });
    await billProjectDeposit(companyId, actor, dep.estimate.id, { percent: 50 });
    expect(await updateCount(dep.estimate.id)).toBe(0);
  });

  it("computes EST-1042 numbers through deposit, progress and steps", async () => {
    const p = await createProject({ lines: EST_1042_LINES, totalDiscountCents: 651_000 });
    const shares = versionDiscountShares(
      p.lines.map(l => ({
        id: l.id, quantity: l.quantity, unitPriceCents: l.unitPriceCents,
        lineType: l.lineType, sortOrder: l.sortOrder, extendedCents: l.extendedCents,
      })),
      { total: { kind: "amount", value: 651_000 } },
    );
    const lineNet = (key: string) => {
      const idx = EST_1042_LINES.findIndex(l => l.key === key);
      return EST_1042_LINES[idx].amountCents - shares.totalShares[idx];
    };
    // Hand check: shares are 651,000 × amount ÷ 26,651,000, floored, with the 5 leftover cents
    // going to the largest remainders (flagstone .957, sod .865, turf .748, grading .699, controllers .609).
    expect(lineNet("turf")).toBe(1_890_000 - 46_167);
    expect(lineNet("mainline")).toBe(4_850_000 - 118_470);
    expect(lineNet("flagstone")).toBe(5_920_000 - 144_607);

    const fresh = await ledgerOf(p.estimate.id);
    expect(fresh.progress).toMatchObject({ workCompleteCents: 0, needsBillingCents: 0, billedAheadCents: 0, step: "ready_to_schedule" });

    // Deposit 25% issued, no progress: billed ahead by the whole deposit.
    const dep = await billProjectDeposit(companyId, actor, p.estimate.id, { percent: 25 });
    await issue(dep.id);
    const afterDeposit = await ledgerOf(p.estimate.id);
    // 25% of each line rounds per line, so the deposit bills 3 cents under $65,000 (existing PB1 behaviour).
    expect(afterDeposit.totals.billedCents).toBe(6_499_997);
    expect(afterDeposit.progress).toMatchObject({ workCompleteCents: 0, needsBillingCents: 0, billedAheadCents: 6_499_997, step: "ready_to_schedule" });
    expect(afterDeposit.lines.every(l => l.completeToDate === 0)).toBe(true);

    // Turf 100%, mainline 50%: 1,843,833 + 2,365,765 = 4,209,598 → still billed ahead.
    const mid = await recordProjectProgress(companyId, actor, { estimateId: p.estimate.id }, {
      lines: [{ estimateLineId: p.L("turf"), completePercent: 100 }, { estimateLineId: p.L("mainline"), completePercent: 50 }],
    });
    expect(mid.progress.workCompleteCents).toBe(4_209_598);
    expect(mid.progress.billedAheadCents).toBe(6_499_997 - 4_209_598);
    expect(mid.progress.needsBillingCents).toBe(0);
    expect(mid.progress.step).toBe("in_progress");

    // Flagstone 100% adds 5,775,393 → 9,984,991 work complete → 3,484,994 needs billing.
    const more = await recordProjectProgress(companyId, actor, { estimateId: p.estimate.id }, {
      lines: [{ estimateLineId: p.L("flagstone"), completeQuantity: "3200" }],
    });
    expect(more.progress.workCompleteCents).toBe(9_984_991);
    expect(more.progress.needsBillingCents).toBe(3_484_994);
    expect(more.progress.billedAheadCents).toBe(0);
    expect(more.progress.step).toBe("needs_billing");
    expect(more.progress.history.map(h => h.workCompleteCents)).toEqual([9_984_991, 4_209_598]);
    expect(more.lines.reduce((s, l) => s + l.valueCompleteCents, 0)).toBe(9_984_991);
    expect(lineOf(more, p.L("turf")).valueCompleteCents).toBe(net(lineOf(more, p.L("turf"))));
  });

  it("treats a finished job with no records as 100% complete until its draft exists", async () => {
    const p = await createProject({ lines: EST_1042_LINES, totalDiscountCents: 651_000, statusKey: "work_completed" });
    const before = await ledgerOf(p.estimate.id);
    expect(before.lines.every(l => l.completeToDate === 1)).toBe(true);
    expect(before.progress.workCompleteCents).toBe(26_000_000);
    expect(before.progress.needsBillingCents).toBe(26_000_000);
    expect(before.progress.step).toBe("needs_billing");

    await db.update(tickets).set({ currentStatusId: status.ready_for_billing }).where(eq(tickets.id, p.job!.id));
    const draft = await createDraftFromJob(companyId, p.job!.id, actor);
    const after = await ledgerOf(p.estimate.id);
    expect(after.invoices.map(i => i.id)).toEqual([draft.id]);
    expect(after.totals.draftCents).toBe(26_000_000);
    expect(after.progress.workCompleteCents).toBe(26_000_000);
    expect(after.progress.needsBillingCents).toBe(0);
    expect(after.progress.step).toBe("needs_billing");

    // A final status counts too; an open status does not.
    const done = await createProject({ lines: TWO_LINES, statusKey: "closed_won" });
    expect((await ledgerOf(done.estimate.id)).progress.workCompleteCents).toBe(150_000);
    const open = await createProject({ lines: TWO_LINES, statusKey: "in_progress" });
    expect((await ledgerOf(open.estimate.id)).progress.workCompleteCents).toBe(0);

    // The first record on a finished job keeps every other line at its 100%: a line resubmitted
    // unchanged at 100% and a line left out both stay complete.
    const recorded = await createProject({ lines: TWO_LINES, statusKey: "work_completed" });
    const r = await recordProjectProgress(companyId, actor, { estimateId: recorded.estimate.id }, {
      lines: [{ estimateLineId: recorded.L("a"), completePercent: 20 }, { estimateLineId: recorded.L("b"), completePercent: 100 }],
    });
    expect(lineOf(r, recorded.L("a")).completeToDate).toBe(0.2);
    expect(lineOf(r, recorded.L("b")).completeToDate).toBe(1);
    expect(r.progress.workCompleteCents).toBe(70_000);
    const leftOut = await createProject({ lines: TWO_LINES, statusKey: "ready_for_billing" });
    const lo = await recordProjectProgress(companyId, actor, { estimateId: leftOut.estimate.id }, {
      lines: [{ estimateLineId: leftOut.L("a"), completePercent: 50 }],
    });
    expect(lineOf(lo, leftOut.L("b")).completeToDate).toBe(1);
    expect(lo.progress.history).toHaveLength(1);
    expect(lo.progress.history[0].workCompleteCents).toBe(100_000);

    // On an open job, unrecorded lines fall back to billed done-to-date and nothing is carried.
    const openRec = await createProject({ lines: TWO_LINES, statusKey: "in_progress" });
    const o = await recordProjectProgress(companyId, actor, { estimateId: openRec.estimate.id }, {
      lines: [{ estimateLineId: openRec.L("a"), completePercent: 20 }],
    });
    expect(lineOf(o, openRec.L("b")).completeToDate).toBe(0);
    const carried = await db.select().from(projectLineProgress).where(eq(projectLineProgress.estimateLineId, openRec.L("b")));
    expect(carried).toHaveLength(0);
  });

  it("keeps earlier history entries as they were when a later bill moves another line", async () => {
    const p = await createProject({ lines: TWO_LINES });
    await recordProjectProgress(companyId, actor, { estimateId: p.estimate.id }, {
      lines: [{ estimateLineId: p.L("a"), completePercent: 40 }],
    });
    const bill = await billProjectProgress(companyId, actor, p.estimate.id, {
      lines: [{ estimateLineId: p.L("b"), donePercent: 100 }],
    });
    const ledger = await ledgerOf(p.estimate.id);
    expect(ledger.progress.history.map(h => [h.source, h.invoiceNumber, h.workCompleteCents])).toEqual([
      ["invoice", bill.number, 90_000],
      ["update", null, 40_000],
    ]);
    expect(ledger.progress.workCompleteCents).toBe(90_000);
  });

  it("reads the next visit from the scheduler and sets the step", async () => {
    const p = await createProject({ lines: TWO_LINES });
    expect((await ledgerOf(p.estimate.id)).progress).toMatchObject({ nextVisit: null, step: "ready_to_schedule" });

    const [crew] = await db.insert(crews).values({ companyId, name: `Crew ${randomUUID().slice(0, 6)}`, supervisorUserId: actor }).returning();
    await db.insert(visits).values([
      { companyId, ticketId: p.job!.id, crewId: crew.id, visitDate: "2026-12-18", status: "done" },
      { companyId, ticketId: p.job!.id, crewId: crew.id, visitDate: "2026-12-10", status: "planned" },
      { companyId, ticketId: p.job!.id, crewId: crew.id, visitDate: "2026-12-23", status: "planned" },
      { companyId, ticketId: p.job!.id, crewId: null, visitDate: "2026-12-30", status: "planned" },
    ]);
    const scheduled = await ledgerOf(p.estimate.id);
    expect(scheduled.progress.step).toBe("scheduled");
    expect(scheduled.progress.nextVisit).toMatchObject({ date: "2026-12-23", crewName: crew.name, status: "planned" });

    const list = await listProjects(companyId, {}, { today: TODAY });
    const item = list.items.find(i => i.estimateId === p.estimate.id)!;
    expect(item.nextVisit).toEqual({ date: "2026-12-23", crewName: crew.name, weekStart: "2026-12-21" });
    expect(item.step).toBe("scheduled");

    // Past planned visits don't count; a running visit does when nothing is ahead.
    await db.delete(visits).where(and(eq(visits.ticketId, p.job!.id), sql`${visits.visitDate} >= '2026-12-20'`));
    expect((await ledgerOf(p.estimate.id)).progress).toMatchObject({ nextVisit: null, step: "ready_to_schedule" });
    await db.insert(visits).values({ companyId, ticketId: p.job!.id, crewId: crew.id, visitDate: "2026-12-15", status: "in_progress" });
    expect((await ledgerOf(p.estimate.id)).progress.nextVisit).toMatchObject({ date: "2026-12-15", status: "in_progress" });

    expect(weekStartOf("2026-12-21")).toBe("2026-12-21");
    expect(weekStartOf("2026-12-27")).toBe("2026-12-21");
    expect(weekStartOf("2027-01-01")).toBe("2026-12-28");
  });

  it("lists accepted non-void projects with counts, totals, filters and sort order", async () => {
    const [{ id: listCustomer }] = await db
      .insert(customers)
      .values({ companyId, name: "PC1 List Customer", street: "2 Main", city: "Denver", state: "CO", zip: "80202" })
      .returning();
    const ready = await createProject({ lines: TWO_LINES, customer: listCustomer, assignedToId: actor });
    await createProject({ lines: TWO_LINES, customer: listCustomer, voided: true });
    await createProject({ lines: TWO_LINES, customer: listCustomer, versionStatus: "draft" });
    const billing = await createProject({ lines: TWO_LINES, customer: listCustomer });
    await recordProjectProgress(companyId, actor, { estimateId: billing.estimate.id }, {
      lines: [{ estimateLineId: billing.L("a"), completePercent: 50 }],
    });
    const bigger = await createProject({ lines: TWO_LINES, customer: listCustomer });
    await recordProjectProgress(companyId, actor, { estimateId: bigger.estimate.id }, {
      lines: [{ estimateLineId: bigger.L("a"), completePercent: 80 }],
    });
    const closed = await createProject({ lines: TWO_LINES, customer: listCustomer, statusKey: "ready_for_billing" });
    const oneShot = await createDraftFromJob(companyId, closed.job!.id, actor);
    await issue(oneShot.id, { paid: true });

    const list = await listProjects(companyId, { customerId: listCustomer }, { today: TODAY });
    expect(list.items.map(i => i.estimateId)).toEqual([
      ready.estimate.id, bigger.estimate.id, billing.estimate.id, closed.estimate.id,
    ]);
    expect(list.items.map(i => i.step)).toEqual(["ready_to_schedule", "needs_billing", "needs_billing", "closed"]);
    expect(list.counts).toEqual({ all: 3, readyToSchedule: 1, scheduled: 0, inProgress: 0, needsBilling: 2, closed: 1 });
    expect(list.totals).toEqual({
      valueCents: 450_000,
      workCompleteCents: 130_000,
      billedCents: 0,
      paidCents: 0,
      needsBillingCents: 130_000,
      leftToBillCents: 450_000,
    });

    const readyItem = list.items[0];
    expect(readyItem).toMatchObject({
      customerId: listCustomer,
      customerName: "PC1 List Customer",
      ticketId: ready.job!.id,
      ticketTitle: "PC1 job",
      managerName: "PC1 Office",
      acceptedAt: "2026-12-14T16:00:00.000Z",
      valueCents: 150_000,
      lastInvoice: null,
      draft: null,
      deposit: "none",
      nextVisit: null,
      lastUpdate: null,
    });
    expect(list.items[1].lastUpdate).toMatchObject({ byName: "PC1 Office", source: "update" });
    const closedItem = list.items[3];
    expect(closedItem).toMatchObject({ paidCents: 150_000, leftToBillCents: 0, managerName: null });
    expect(closedItem.lastInvoice).toMatchObject({ id: oneShot.id, status: "issued", stage: "final", paymentState: "paid" });

    const open = await listProjects(companyId, { customerId: listCustomer, includeClosed: false }, { today: TODAY });
    expect(open.items.map(i => i.estimateId)).not.toContain(closed.estimate.id);
    expect(open.counts).toEqual(list.counts);

    // Deposit states and the draft summary.
    const [{ id: depCustomer }] = await db
      .insert(customers)
      .values({ companyId, name: "PC1 Deposit Customer", street: "3 Main", city: "Denver", state: "CO", zip: "80202" })
      .returning();
    const dep = await createProject({ lines: TWO_LINES, customer: depCustomer });
    const depBill = await billProjectDeposit(companyId, actor, dep.estimate.id, { percent: 20 });
    let depList = await listProjects(companyId, { customerId: depCustomer }, { today: TODAY });
    expect(depList.items[0]).toMatchObject({
      deposit: "unpaid",
      draft: { id: depBill.id, totalCents: 30_000 },
      lastInvoice: { id: depBill.id, status: "draft", stage: "deposit" },
      billedAheadCents: 30_000,
    });
    await issue(depBill.id, { paid: true });
    depList = await listProjects(companyId, { customerId: depCustomer }, { today: TODAY });
    expect(depList.items[0]).toMatchObject({ deposit: "paid", draft: null, billedCents: 30_000, paidCents: 30_000 });
  });

  it("enforces access on the progress, list and counts routes", async () => {
    const p = await createProject({ lines: TWO_LINES });
    const body = { lines: [{ estimateLineId: p.L("a"), completePercent: 10 }] };

    for (const app of [makeApp("field_manager", ["billing"]), makeApp("field")]) {
      expect((await request(app).post(`/api/estimates/${p.estimate.id}/progress`).send(body)).status).toBe(403);
      expect((await request(app).post(`/api/tickets/${p.job!.id}/progress`).send(body)).status).toBe(403);
      expect((await request(app).get("/api/projects")).status).toBe(403);
      expect((await request(app).get("/api/projects/counts")).status).toBe(403);
    }
    expect(await updateCount(p.estimate.id)).toBe(0);

    const office = makeApp("office");
    expect((await request(office).post(`/api/estimates/${p.estimate.id}/progress`).send(body)).status).toBe(200);
    const viaTicket = await request(office).post(`/api/tickets/${p.job!.id}/progress`)
      .send({ lines: [{ estimateLineId: p.L("a"), completePercent: 20 }] });
    expect(viaTicket.status).toBe(200);
    expect(lineOf(viaTicket.body, p.L("a")).completeToDate).toBe(0.2);
    expect((await request(makeApp("admin")).post(`/api/estimates/${p.estimate.id}/progress`).send({
      lines: [{ estimateLineId: p.L("a"), completePercent: 30 }],
    })).status).toBe(200);

    // Another company's estimate or ticket is not found.
    const other = makeApp("office", [], otherCompanyId);
    expect((await request(other).post(`/api/estimates/${p.estimate.id}/progress`).send(body)).status).toBe(404);
    expect((await request(other).post(`/api/tickets/${p.job!.id}/progress`).send(body)).status).toBe(404);

    // Estimates without an accepted version, and tickets without an accepted estimate.
    const draftOnly = await createProject({ lines: TWO_LINES, versionStatus: "draft" });
    const noAccepted = await request(office).post(`/api/estimates/${draftOnly.estimate.id}/progress`)
      .send({ lines: [{ estimateLineId: draftOnly.L("a"), completePercent: 10 }] });
    expect(noAccepted.status).toBe(404);
    expect(noAccepted.body.error).toBe("NO_ACCEPTED_ESTIMATE");
    const [noEstTicket] = await db.insert(tickets).values({
      companyId, customerId, ticketTypeId: typeId, currentStatusId: status.in_progress, title: "No estimate", createdById: actor,
    }).returning();
    const noEst = await request(office).post(`/api/tickets/${noEstTicket.id}/progress`).send(body);
    expect(noEst.status).toBe(404);
    expect(noEst.body.error).toBe("NO_ACCEPTED_ESTIMATE");

    // The list and counts.
    const list = await request(office).get(`/api/projects?customerId=${customerId}&includeClosed=false`);
    expect(list.status).toBe(200);
    expect(list.body.items.some((i: { estimateId: string }) => i.estimateId === p.estimate.id)).toBe(true);
    expect((await request(office).get("/api/projects?includeClosed=maybe")).status).toBe(400);

    await db.insert(tickets).values([
      { companyId, customerId, ticketTypeId: estimateRequestTypeId, currentStatusId: status.er_new, title: "Req 1", createdById: actor },
      { companyId, customerId, ticketTypeId: estimateRequestTypeId, currentStatusId: status.er_new, title: "Req 2", createdById: actor },
      { companyId, customerId, ticketTypeId: estimateRequestTypeId, currentStatusId: status.er_estimating, title: "Est 1", createdById: actor },
      { companyId, customerId, ticketTypeId: estimateRequestTypeId, currentStatusId: status.er_proposal_sent, title: "Est 2", createdById: actor },
    ]);
    const counts = await request(office).get("/api/projects/counts");
    expect(counts.status).toBe(200);
    const all = await listProjects(companyId);
    expect(counts.body).toEqual({ ...all.counts, requests: 2, estimates: 2 });

    // Invoice Center off → 404.
    await db.update(settings).set({ featureFlags: "{}" }).where(eq(settings.companyId, otherCompanyId));
    const off = await request(other).get("/api/projects");
    expect(off.status).toBe(404);
    expect(off.body.error).toBe("INVOICE_CENTER_DISABLED");
  });

  it("derives the step from the figures, first match wins", () => {
    const base = { valueCents: 1000, workCompleteCents: 0, needsBillingCents: 0, draftCents: 0, paidCents: 0, leftToBillCents: 1000, hasNextVisit: false };
    expect(projectStep(base)).toBe("ready_to_schedule");
    expect(projectStep({ ...base, hasNextVisit: true })).toBe("scheduled");
    expect(projectStep({ ...base, workCompleteCents: 1, hasNextVisit: true })).toBe("in_progress");
    expect(projectStep({ ...base, workCompleteCents: 400, needsBillingCents: 100 })).toBe("needs_billing");
    expect(projectStep({ ...base, workCompleteCents: 1000 })).toBe("needs_billing");
    expect(projectStep({ ...base, workCompleteCents: 1000, leftToBillCents: 0, paidCents: 1000 })).toBe("closed");
    expect(projectStep({ ...base, workCompleteCents: 1000, leftToBillCents: 0, paidCents: 1000, draftCents: 5 })).toBe("needs_billing");
  });
});
