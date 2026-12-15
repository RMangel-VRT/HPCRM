import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import express from "express";
import request from "supertest";
import {
  companies,
  customers,
  estimateLines,
  estimates,
  estimateSections,
  estimateVersions,
  invoiceLines,
  invoices,
  pool as schemaPool,
  settings,
  tickets,
  ticketTypes,
  ticketTypeStatuses,
  users,
} from "@workspace/db";
import { computeVersionTotals, versionDiscountShares } from "@workspace/db/estimate-math";
import { db, pool } from "../db";
import { lockVisitCompany } from "../lib/visitLocks";
import { registerProjectBillingRoutes } from "../routes/projectBilling";
import { transitionEstimate } from "./estimateLifecycle";
import { estimateInvoiceAccounting, listInvoiceChangeOrders } from "./invoiceChangeOrders";
import { createDraftFromJob } from "./invoiceFeeders";
import { acknowledgeEstimateTotal } from "./invoiceJobActions";
import { estimateTotalProblem } from "./invoiceJobSources";
import { listInvoices, readInvoice } from "./invoiceReads";
import {
  createInvoiceLine,
  deleteInvoiceLine,
  patchInvoiceLine,
  reviseInvoice,
  setInvoiceStatus,
} from "./invoices";
import { invoiceSourceSync } from "./invoiceSourceSync";
import {
  billProjectDeposit,
  billProjectProgress,
  billProjectRemaining,
  readProjectLedger,
  readTicketProjectLedger,
} from "./projectBilling";

const companyId = `pb1-${randomUUID()}`;
const otherCompanyId = `pb1-other-${randomUUID()}`;
const actor = randomUUID();
let customerId: string;
let typeId: string;
let inProgressStatusId: string;
let readyStatusId: string;
let doneStatusId: string;

function makeApp(role: string, tags: string[] = [], company = companyId) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
    req.user = {
      id: actor,
      activeCompanyId: company,
      activeRole: role,
      activeTags: tags,
    } as unknown as Express.User;
    next();
  });
  registerProjectBillingRoutes(app);
  return app;
}

async function issueAndDeliver(
  invoiceId: string,
  opts: { deliver?: boolean; paid?: boolean } = {},
) {
  const deliver = opts.deliver ?? true;
  await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await setInvoiceStatus(tx, companyId, invoiceId, "issued");
    const [inv] = await tx
      .update(invoices)
      .set({
        qboInvoiceId: `qbo-${invoiceId}`,
        issuedAt: new Date(),
        deliveryState: deliver ? "sent" : "not_sent",
        paymentState: opts.paid ? "paid" : "unpaid",
      })
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)))
      .returning();
    await invoiceSourceSync(tx, inv, "issue", actor);
    if (deliver) await invoiceSourceSync(tx, inv, "deliver", actor);
  });
}

async function voidIssued(invoiceId: string) {
  await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await setInvoiceStatus(tx, companyId, invoiceId, "void");
    const [inv] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)));
    await invoiceSourceSync(tx, inv, "void", actor);
  });
}

interface SampleLineSpec {
  key: string;
  section: string;
  name: string;
  quantity: string;
  unit: string;
  rateCents: number;
  amountCents: number;
  lineType?: "plant" | "hardscape" | "irrigation" | "labor" | "service" | "equipment" | "fee" | "custom";
  umbrellaKey?: "plants" | "landscape_materials" | "irrigation_materials" | "landscape_labor" | "irrigation_labor" | "fees_surcharges";
}

const EST_1042_LINES: SampleLineSpec[] = [
  { key: "turf", section: "Site Prep", name: "Turf removal", quantity: "42000.00", unit: "SF", rateCents: 45, amountCents: 1_890_000, lineType: "service", umbrellaKey: "landscape_materials" },
  { key: "grading", section: "Site Prep", name: "Fine grading", quantity: "42000.00", unit: "SF", rateCents: 18, amountCents: 756_000, lineType: "service", umbrellaKey: "landscape_materials" },
  { key: "mainline", section: "Irrigation", name: "Mainline", quantity: "1.00", unit: "lot", rateCents: 4_850_000, amountCents: 4_850_000, lineType: "irrigation", umbrellaKey: "irrigation_materials" },
  { key: "controllers", section: "Irrigation", name: "Controllers", quantity: "4.00", unit: "ea", rateCents: 285_000, amountCents: 1_140_000, lineType: "irrigation", umbrellaKey: "irrigation_materials" },
  { key: "drip", section: "Irrigation", name: "Drip zones", quantity: "26.00", unit: "ea", rateCents: 115_000, amountCents: 2_990_000, lineType: "irrigation", umbrellaKey: "irrigation_materials" },
  { key: "flagstone", section: "Hardscape", name: "Flagstone", quantity: "3200.00", unit: "SF", rateCents: 1_850, amountCents: 5_920_000, lineType: "hardscape", umbrellaKey: "landscape_materials" },
  { key: "boulder", section: "Hardscape", name: "Boulder wall", quantity: "180.00", unit: "LF", rateCents: 14_500, amountCents: 2_610_000, lineType: "hardscape", umbrellaKey: "landscape_materials" },
  { key: "shrubs", section: "Planting", name: "Shrubs", quantity: "640.00", unit: "ea", rateCents: 4_800, amountCents: 3_072_000, lineType: "plant", umbrellaKey: "plants" },
  { key: "trees", section: "Planting", name: "Trees", quantity: "38.00", unit: "ea", rateCents: 46_500, amountCents: 1_767_000, lineType: "plant", umbrellaKey: "plants" },
  { key: "sod", section: "Planting", name: "Sod", quantity: "18000.00", unit: "SF", rateCents: 92, amountCents: 1_656_000, lineType: "plant", umbrellaKey: "plants" },
];

async function createAcceptedProject(opts: {
  estimateNumber?: string;
  title?: string;
  statusId?: string;
  lines: SampleLineSpec[];
  laborDiscountCents?: number;
  totalDiscountCents?: number;
  linkTicket?: boolean;
}) {
  let job: typeof tickets.$inferSelect | null = null;
  if (opts.linkTicket !== false) {
    const [inserted] = await db
      .insert(tickets)
      .values({
        companyId,
        customerId,
        ticketTypeId: typeId,
        currentStatusId: opts.statusId ?? inProgressStatusId,
        title: opts.title ?? "PB1 project",
        billingBehavior: "invoice_required",
        createdById: actor,
      })
      .returning();
    job = inserted;
  }

  const [estimate] = await db
    .insert(estimates)
    .values({
      companyId,
      customerId,
      ticketId: job?.id ?? null,
      estimateNumber: opts.estimateNumber ?? `EST-PB1-${randomUUID().slice(0, 8)}`,
      title: opts.title ?? "PB1 project",
    })
    .returning();

  const laborDisc = opts.laborDiscountCents ?? 0;
  const totalDisc = opts.totalDiscountCents ?? 0;
  const subtotal = opts.lines.reduce((s, l) => s + l.amountCents, 0);
  const net = subtotal - laborDisc - totalDisc;

  const [version] = await db
    .insert(estimateVersions)
    .values({
      companyId,
      estimateId: estimate.id,
      versionNumber: 1,
      status: "accepted",
      acceptedAt: new Date("2026-12-14T16:00:00Z"),
      acceptedOn: "2026-12-14",
      poNumber: "PO-1042",
      laborDiscountKind: laborDisc > 0 ? "amount" : null,
      laborDiscountValue: laborDisc > 0 ? laborDisc : null,
      laborDiscountLabel: laborDisc > 0 ? "Labor discount" : null,
      totalDiscountKind: totalDisc > 0 ? "amount" : null,
      totalDiscountValue: totalDisc > 0 ? totalDisc : null,
      totalDiscountLabel: totalDisc > 0 ? "Project discount" : null,
      frozenSubtotalCents: subtotal,
      frozenLaborDiscountCents: laborDisc,
      frozenTotalDiscountCents: totalDisc,
      frozenTotalCents: net,
    })
    .returning();

  const sectionNames = [...new Set(opts.lines.map(l => l.section))];
  const insertedSections = await db
    .insert(estimateSections)
    .values(sectionNames.map((name, sortOrder) => ({ companyId, versionId: version.id, name, sortOrder })))
    .returning();
  const sectionByName = new Map(insertedSections.map(s => [s.name, s.id]));

  const insertedLines = await db
    .insert(estimateLines)
    .values(
      opts.lines.map((l, sortOrder) => ({
        companyId,
        versionId: version.id,
        sectionId: sectionByName.get(l.section)!,
        lineType: l.lineType ?? "custom",
        priceSource: "manual" as const,
        name: l.name,
        unit: l.unit,
        quantity: l.quantity,
        unitPriceCents: l.rateCents,
        extendedCents: l.amountCents,
        umbrellaKey: l.umbrellaKey ?? "landscape_materials",
        sortOrder,
      })),
    )
    .returning();

  await db.update(estimates).set({ currentVersionId: version.id }).where(eq(estimates.id, estimate.id));

  const lineIdByKey = new Map<string, string>();
  opts.lines.forEach((spec, idx) => lineIdByKey.set(spec.key, insertedLines[idx].id));

  return { job, estimate, version, lines: insertedLines, lineIdByKey };
}

beforeAll(async () => {
  await db.insert(companies).values([companyId, otherCompanyId].map(id => ({ id, slug: id, name: "PB1 disposable" })));
  await db.insert(users).values({ id: actor, name: "PB1 Reviewer", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "PB1 disposable", featureFlags: '{"invoiceCenter":true}' });
  [customerId] = (
    await db
      .insert(customers)
      .values({ companyId, name: "PB1 Customer", street: "100 Main St", city: "Denver", state: "CO", zip: "80202" })
      .returning()
  ).map(c => c.id);
  [typeId] = (
    await db
      .insert(ticketTypes)
      .values({ companyId, name: "Project", typeKey: "project", category: "project" })
      .returning()
  ).map(t => t.id);
  const statuses = await db
    .insert(ticketTypeStatuses)
    .values([
      { ticketTypeId: typeId, name: "In Progress", statusKey: "in_progress", displayOrder: 0 },
      { ticketTypeId: typeId, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 1 },
      { ticketTypeId: typeId, name: "Done", statusKey: "closed_won", displayOrder: 2, isFinal: "true" },
    ])
    .returning();
  inProgressStatusId = statuses[0].id;
  readyStatusId = statuses[1].id;
  doneStatusId = statuses[2].id;
});

afterAll(async () => {
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(sql`${companies.id} IN (${companyId}, ${otherCompanyId})`);
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});

describe("PB1 progress billing engine & project ledger", { timeout: 60000 }, () => {
  it("proves migration 0127 idempotency, constraints, and index swap on a migration-built schema", async () => {
    const migration = await readFile("../../.migration-backup/migrations/0127_progress_billing.sql", "utf8");
    const client = await pool.connect();
    try {
      await client.query(`
        BEGIN;
        CREATE SCHEMA pb1_proof;
        SET LOCAL search_path TO pb1_proof;
        CREATE TABLE estimates (id varchar PRIMARY KEY);
        CREATE TABLE invoices (id varchar PRIMARY KEY, company_id varchar NOT NULL);
        CREATE TABLE invoice_lines (
          id varchar PRIMARY KEY,
          company_id varchar NOT NULL,
          invoice_id varchar NOT NULL REFERENCES invoices(id),
          source_type text NOT NULL,
          source_id varchar,
          live boolean NOT NULL DEFAULT true
        );
        CREATE UNIQUE INDEX invoice_lines_live_source_idx
          ON invoice_lines (company_id, source_type, source_id)
          WHERE live AND source_id IS NOT NULL;
      `);

      // Apply twice to prove idempotency.
      await client.query(migration);
      await client.query(migration);

      // Verify old index is dropped and new indexes exist.
      const idxRows = await client.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'pb1_proof' AND tablename = 'invoice_lines' ORDER BY indexname`,
      );
      const names = idxRows.rows.map((r: { indexname: string }) => r.indexname);
      expect(names).not.toContain("invoice_lines_live_source_idx");
      expect(names).toContain("invoice_lines_live_source_v2_idx");
      expect(names).toContain("invoice_lines_estimate_line_once_per_invoice_idx");

      await client.query("INSERT INTO estimates(id) VALUES ('est-1')");
      await client.query("INSERT INTO invoices(id, company_id, billing_stage, progress_estimate_id, progress_expected_cents) VALUES ('inv-1','co-1','deposit','est-1',1000)");
      await client.query("INSERT INTO invoices(id, company_id, billing_stage, progress_estimate_id, progress_expected_cents) VALUES ('inv-2','co-1','progress','est-1',2000)");

      // Same estimate_line on TWO different invoices is allowed.
      await client.query("INSERT INTO invoice_lines(id, company_id, invoice_id, source_type, source_id, live, progress_fraction) VALUES ('l1','co-1','inv-1','estimate_line','el-1',true,0.25)");
      await client.query("INSERT INTO invoice_lines(id, company_id, invoice_id, source_type, source_id, live, progress_fraction) VALUES ('l2','co-1','inv-2','estimate_line','el-1',true,0.75)");

      // A second live estimate_line on the SAME invoice is refused.
      await client.query("SAVEPOINT dup_same_inv");
      await expect(
        client.query("INSERT INTO invoice_lines(id, company_id, invoice_id, source_type, source_id, live) VALUES ('l3','co-1','inv-1','estimate_line','el-1',true)"),
      ).rejects.toMatchObject({ code: "23505" });
      await client.query("ROLLBACK TO SAVEPOINT dup_same_inv");

      // Non-estimate sources still cannot be live on two invoices.
      await client.query("INSERT INTO invoice_lines(id, company_id, invoice_id, source_type, source_id, live) VALUES ('t1','co-1','inv-1','ticket','tk-1',true)");
      await client.query("SAVEPOINT dup_ticket");
      await expect(
        client.query("INSERT INTO invoice_lines(id, company_id, invoice_id, source_type, source_id, live) VALUES ('t2','co-1','inv-2','ticket','tk-1',true)"),
      ).rejects.toMatchObject({ code: "23505" });
      await client.query("ROLLBACK TO SAVEPOINT dup_ticket");

      // CHECK constraints reject invalid values.
      await client.query("SAVEPOINT bad_stage");
      await expect(
        client.query("INSERT INTO invoices(id, company_id, billing_stage) VALUES ('inv-bad','co-1','bogus')"),
      ).rejects.toMatchObject({ code: "23514" });
      await client.query("ROLLBACK TO SAVEPOINT bad_stage");

      await client.query("SAVEPOINT bad_frac");
      await expect(
        client.query("INSERT INTO invoice_lines(id, company_id, invoice_id, source_type, source_id, live, progress_fraction) VALUES ('lbad','co-1','inv-1','estimate_line','el-2',true,0)"),
      ).rejects.toMatchObject({ code: "23514" });
      await client.query("ROLLBACK TO SAVEPOINT bad_frac");
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("bills EST-1042 ($260,000 net) across Deposit 25% -> Progress 1 -> Progress 2 -> Remaining with exact reconciliation", async () => {
    const project = await createAcceptedProject({
      estimateNumber: `EST-1042-${randomUUID().slice(0, 6)}`,
      title: "Highland Park Renovation",
      statusId: readyStatusId,
      lines: EST_1042_LINES,
      totalDiscountCents: 651_000,
    });
    const L = (key: string) => project.lineIdByKey.get(key)!;

    // Verify shared estimate math agrees with EST-1042 figures.
    const shares = versionDiscountShares(
      project.lines.map(l => ({
        id: l.id,
        quantity: l.quantity,
        unitPriceCents: l.unitPriceCents,
        lineType: l.lineType,
        sortOrder: l.sortOrder,
        extendedCents: l.extendedCents,
      })),
      { total: { kind: "amount", value: 651_000 } },
    );
    expect(shares.subtotalCents).toBe(26_651_000);
    expect(shares.totalDiscountCents).toBe(651_000);
    expect(shares.totalCents).toBe(26_000_000);
    expect(shares.totalShares.reduce((a, b) => a + b, 0)).toBe(651_000);

    // 1) Deposit 25% (~$65,000.00 net)
    const dep = await billProjectDeposit(companyId, actor, project.estimate.id, { percent: 25 });
    expect(dep.billingStage).toBe("deposit");
    expect(dep.progressEstimateId).toBe(project.estimate.id);
    expect(dep.lines).toHaveLength(10);
    expect(Math.abs(dep.preTaxTotalCents - 6_500_000)).toBeLessThanOrEqual(5);
    expect(dep.progressExpectedCents).toBe(dep.preTaxTotalCents);
    expect(dep.pushReadiness.problems.some(p => p.code === "ESTIMATE_TOTAL_MISMATCH")).toBe(false);

    // Issue, send, and mark deposit paid; job must stay open!
    await issueAndDeliver(dep.id, { deliver: true, paid: true });
    const [jobAfterDep] = await db.select().from(tickets).where(eq(tickets.id, project.job!.id));
    expect(jobAfterDep.currentStatusId).toBe(readyStatusId);
    expect(jobAfterDep.completedAt).toBeNull();

    const ledgerAfterDep = await readProjectLedger(companyId, project.estimate.id);
    expect(ledgerAfterDep.depositPaid).toBe(true);
    expect(ledgerAfterDep.totals.paidCents).toBe(dep.preTaxTotalCents);
    expect(ledgerAfterDep.totals.billedCents).toBe(dep.preTaxTotalCents);
    expect(ledgerAfterDep.totals.draftCents).toBe(0);
    expect(ledgerAfterDep.totals.leftToBillCents).toBe(26_000_000 - dep.preTaxTotalCents);

    // Ticket project-billing endpoint returns the same ledger.
    const ticketLedger = await readTicketProjectLedger(companyId, project.job!.id);
    expect(ticketLedger.estimate.estimateId).toBe(project.estimate.id);
    expect(ticketLedger.totals).toEqual(ledgerAfterDep.totals);

    // 2) Progress 1: turf 100%, grading 100%, mainline 60%, drip 10 of 26 -> $40,845.00 gross, ~$39,847.29 net
    const p1 = await billProjectProgress(companyId, actor, project.estimate.id, {
      lines: [
        { estimateLineId: L("turf"), donePercent: 100 },
        { estimateLineId: L("grading"), donePercent: 100 },
        { estimateLineId: L("mainline"), donePercent: 60 },
        { estimateLineId: L("drip"), doneQuantity: 10 },
      ],
    });
    expect(p1.billingStage).toBe("progress");
    expect(p1.subtotalCents).toBe(4_084_500);
    expect(Math.abs(p1.preTaxTotalCents - 3_984_729)).toBeLessThanOrEqual(5);
    await issueAndDeliver(p1.id, { deliver: true });

    // Still open after Progress 1.
    const [jobAfterP1] = await db.select().from(tickets).where(eq(tickets.id, project.job!.id));
    expect(jobAfterP1.currentStatusId).toBe(readyStatusId);

    // 3) Progress 2: mainline 100%, controllers 4 of 4, drip 26 of 26, flagstone 1,200 of 3,200 -> ~$52,437.06 net
    const p2 = await billProjectProgress(companyId, actor, project.estimate.id, {
      lines: [
        { estimateLineId: L("mainline"), donePercent: 100 },
        { estimateLineId: L("controllers"), doneQuantity: 4 },
        { estimateLineId: L("drip"), doneQuantity: 26 },
        { estimateLineId: L("flagstone"), doneQuantity: 1200 },
      ],
    });
    expect(p2.billingStage).toBe("progress");
    expect(Math.abs(p2.preTaxTotalCents - 5_243_706)).toBeLessThanOrEqual(5);
    await issueAndDeliver(p2.id, { deliver: true });

    // 4) Remaining: bills everything left -> final
    const rem = await billProjectRemaining(companyId, actor, project.estimate.id);
    expect(rem.billingStage).toBe("final");

    // Issue without sending first -> job must still stay open until sent.
    await issueAndDeliver(rem.id, { deliver: false });
    const [jobBeforeFinalSend] = await db.select().from(tickets).where(eq(tickets.id, project.job!.id));
    expect(jobBeforeFinalSend.currentStatusId).toBe(readyStatusId);

    // Now deliver final -> job completes!
    await issueAndDeliver(rem.id, { deliver: true });
    const [jobAfterFinal] = await db.select().from(tickets).where(eq(tickets.id, project.job!.id));
    expect(jobAfterFinal.currentStatusId).toBe(doneStatusId);
    expect(jobAfterFinal.completedAt).not.toBeNull();

    // Exact final sums across all 4 invoices.
    const totalDiscounts = dep.totalDiscountCents + p1.totalDiscountCents + p2.totalDiscountCents + rem.totalDiscountCents;
    const totalNet = dep.preTaxTotalCents + p1.preTaxTotalCents + p2.preTaxTotalCents + rem.preTaxTotalCents;
    expect(totalDiscounts).toBe(651_000);
    expect(totalNet).toBe(26_000_000);

    const finalLedger = await readProjectLedger(companyId, project.estimate.id);
    expect(finalLedger.invoices).toHaveLength(4);
    expect(finalLedger.totals.billedCents).toBe(26_000_000);
    expect(finalLedger.totals.draftCents).toBe(0);
    expect(finalLedger.totals.leftToBillCents).toBe(0);
    for (const line of finalLedger.lines) {
      expect(line.leftCents).toBe(0);
      expect(line.doneToDate).toBe(1);
      expect(line.overBilled).toBe(false);
    }
  });

  it("reconciles labor discount + total discount to the exact cent across 50% deposit and remaining", async () => {
    const lines: SampleLineSpec[] = [
      { key: "lab1", section: "Install", name: "Crew install", quantity: "43.00", unit: "HR", rateCents: 8_500, amountCents: 365_500, lineType: "labor", umbrellaKey: "landscape_labor" },
      { key: "lab2", section: "Install", name: "Irrigation tech", quantity: "17.00", unit: "HR", rateCents: 9_500, amountCents: 161_500, lineType: "labor", umbrellaKey: "irrigation_labor" },
      { key: "mat1", section: "Materials", name: "Mulch", quantity: "35.00", unit: "CY", rateCents: 6_500, amountCents: 227_500, lineType: "custom", umbrellaKey: "landscape_materials" },
    ];
    const totals = computeVersionTotals(
      lines.map((l, i) => ({
        quantity: l.quantity,
        unitPriceCents: l.rateCents,
        unitCostCents: null,
        sectionId: l.section,
        umbrellaKey: l.umbrellaKey!,
        lineType: l.lineType!,
        sortOrder: i,
      })),
      { labor: { kind: "amount", value: 33_333 }, total: { kind: "amount", value: 11_111 } },
    );

    const project = await createAcceptedProject({
      title: "Labor discount test",
      lines,
      laborDiscountCents: totals.laborDiscountCents,
      totalDiscountCents: totals.totalDiscountCents,
    });

    const first = await billProjectDeposit(companyId, actor, project.estimate.id, { percent: 50 });
    await issueAndDeliver(first.id);
    const second = await billProjectRemaining(companyId, actor, project.estimate.id);
    await issueAndDeliver(second.id);

    expect(first.laborDiscountCents + second.laborDiscountCents).toBe(project.version.frozenLaborDiscountCents);
    expect(first.totalDiscountCents + second.totalDiscountCents).toBe(project.version.frozenTotalDiscountCents);
    expect(first.preTaxTotalCents + second.preTaxTotalCents).toBe(project.version.frozenTotalCents);
  });

  it("enforces engine guards: single draft, manual line preservation, no decrease, 100% cap, one-shot remaining, locked edits, and revisions", async () => {
    const project = await createAcceptedProject({
      title: "Engine guards project",
      statusId: readyStatusId,
      lines: [
        { key: "a", section: "Work", name: "Line A", quantity: "10.00", unit: "ea", rateCents: 10_000, amountCents: 100_000 },
        { key: "b", section: "Work", name: "Line B", quantity: "20.00", unit: "ea", rateCents: 5_000, amountCents: 100_000 },
      ],
    });
    const lineA = project.lineIdByKey.get("a")!;
    const lineB = project.lineIdByKey.get("b")!;

    // Deposit 30% -> creates 1 draft.
    const dep = await billProjectDeposit(companyId, actor, project.estimate.id, { percent: 30 });
    expect(dep.preTaxTotalCents).toBe(60_000);

    // Add a manual extra line to the draft.
    const withManual = await createInvoiceLine(companyId, actor, dep.id, {
      category: "fees_surcharges",
      description: "Permit fee",
      unit: "lot",
      quantity: "1",
      rateCents: 5_000,
    });
    expect(withManual.lines.some(l => l.sourceType === "manual" && l.description === "Permit fee")).toBe(true);

    // estimateTotalProblem catches the manual change (65000 vs expected 60000), and acknowledge-with-note clears it.
    const problem = await estimateTotalProblem(db, companyId, dep.id, withManual.preTaxTotalCents);
    expect(problem).toEqual({ code: "ESTIMATE_TOTAL_MISMATCH", expectedCents: 60_000, actualCents: 65_000 });
    const listWithProblem = await listInvoices(companyId, { customerId });
    const listItem = listWithProblem.find(i => i.id === dep.id);
    expect(listItem?.pushReadiness.problems.some(p => p.code === "ESTIMATE_TOTAL_MISMATCH")).toBe(true);
    await acknowledgeEstimateTotal(companyId, actor, dep.id, { note: "Permit fee approved" });
    expect(await estimateTotalProblem(db, companyId, dep.id, withManual.preTaxTotalCents)).toBeNull();

    // Billing again (40% deposit) updates the SAME draft and preserves the manual line.
    const rebuilt = await billProjectDeposit(companyId, actor, project.estimate.id, { percent: 40 });
    expect(rebuilt.id).toBe(dep.id);
    expect(rebuilt.lines.some(l => l.sourceType === "manual" && l.description === "Permit fee")).toBe(true);
    const ledgerWithExtra = await readProjectLedger(companyId, project.estimate.id);
    expect(ledgerWithExtra.invoices).toHaveLength(1);
    expect(ledgerWithExtra.extras).toHaveLength(1);
    expect(ledgerWithExtra.extras[0].label).toBe("Extra (not on estimate)");

    // Quantity & rate edits on progress lines are refused with PROGRESS_LINE_LOCKED; removing is allowed.
    const progLine = rebuilt.lines.find(l => l.sourceType === "estimate_line" && l.sourceId === lineA)!;
    await expect(patchInvoiceLine(companyId, actor, dep.id, progLine.id, { quantity: "5" })).rejects.toMatchObject({
      status: 409,
      error: "PROGRESS_LINE_LOCKED",
    });
    await expect(patchInvoiceLine(companyId, actor, dep.id, progLine.id, { rateCents: 9999 })).rejects.toMatchObject({
      status: 409,
      error: "PROGRESS_LINE_LOCKED",
    });
    await deleteInvoiceLine(companyId, actor, dep.id, progLine.id);
    const afterDeleteLedger = await readProjectLedger(companyId, project.estimate.id);
    expect(afterDeleteLedger.lines.find(l => l.id === lineA)?.draftCents).toBe(0);

    // Rebuild 40% deposit and issue it.
    const depFinal = await billProjectDeposit(companyId, actor, project.estimate.id, { percent: 40 });
    await issueAndDeliver(depFinal.id);

    // Deposit at 40% again -> NOTHING_TO_BILL.
    await expect(billProjectDeposit(companyId, actor, project.estimate.id, { percent: 40 })).rejects.toMatchObject({
      status: 409,
      error: "NOTHING_TO_BILL",
    });

    // Progress on line A to 80%, then adjust unissued draft downward to 60% -> allowed!
    const p1High = await billProjectProgress(companyId, actor, project.estimate.id, {
      lines: [{ estimateLineId: lineA, donePercent: 80 }],
    });
    expect(p1High.lines).toHaveLength(1);
    expect(p1High.lines[0].amountCents).toBe(40_000); // 80k - 40k deposit
    const p1 = await billProjectProgress(companyId, actor, project.estimate.id, {
      lines: [{ estimateLineId: lineA, donePercent: 60 }],
    });
    expect(p1.id).toBe(p1High.id);
    expect(p1.lines).toHaveLength(1);
    expect(p1.lines[0].amountCents).toBe(20_000); // 60k - 40k deposit
    await issueAndDeliver(p1.id);

    // After issuing 60%, trying to decrease to 50% is refused with DONE_TO_DATE_DECREASE.
    await expect(
      billProjectProgress(companyId, actor, project.estimate.id, {
        lines: [{ estimateLineId: lineA, donePercent: 50 }],
      }),
    ).rejects.toMatchObject({ status: 409, error: "DONE_TO_DATE_DECREASE" });

    // Revising an issued progress invoice preserves billing_stage, progress_estimate_id, and line fields.
    const revDraft = await reviseInvoice(companyId, actor, p1.id);
    expect(revDraft.billingStage).toBe("progress");
    expect(revDraft.progressEstimateId).toBe(project.estimate.id);
    expect(revDraft.progressExpectedCents).toBe(p1.progressExpectedCents);
    expect(revDraft.lines[0].progressFraction).toBe(p1.lines[0].progressFraction);
    expect(revDraft.lines[0].progressDoneToDate).toBe(p1.lines[0].progressDoneToDate);

    // Billing while an issued invoice has an open revision draft must NOT overwrite the revision draft
    // and must still count its billed amount in billedBefore (no double-billing).
    const nextWhileRevOpen = await billProjectProgress(companyId, actor, project.estimate.id, {
      lines: [{ estimateLineId: lineA, donePercent: 75 }],
    });
    expect(nextWhileRevOpen.id).not.toBe(revDraft.id);
    expect(nextWhileRevOpen.lines).toHaveLength(1);
    expect(nextWhileRevOpen.lines[0].amountCents).toBe(15_000); // 75k - 60k already billed
    const revDraftCheck = await readInvoice(companyId, revDraft.id);
    expect(revDraftCheck.supersedesInvoiceId).toBe(p1.id);
    expect(revDraftCheck.preTaxTotalCents).toBe(20_000);

    // Cancel the open revision draft and standalone draft so we can test the one-shot remaining path cleanly.
    await db.transaction(async tx => {
      await setInvoiceStatus(tx, companyId, nextWhileRevOpen.id, "cancelled");
      await setInvoiceStatus(tx, companyId, revDraft.id, "cancelled");
      await setInvoiceStatus(tx, companyId, p1.id, "issued", true);
    });

    // One-shot path (createDraftFromJob) after progress bills runs remaining and returns that draft.
    const remFromOneShot = await createDraftFromJob(companyId, project.job!.id, actor);
    expect(remFromOneShot.id).not.toBe(depFinal.id);
    expect(remFromOneShot.id).not.toBe(p1.id);
    expect(remFromOneShot.billingStage).toBe("final");
    // Line A remaining = 40,000; Line B remaining = 60,000 -> total 100,000 (never past 100%).
    expect(remFromOneShot.preTaxTotalCents).toBe(100_000);
    expect(remFromOneShot.lines.find(l => l.sourceId === lineA)?.amountCents).toBe(40_000);
    expect(remFromOneShot.lines.find(l => l.sourceId === lineB)?.amountCents).toBe(60_000);
  });

  it("handles voiding, legacy one-shot column, estimate revisions (removed & over_billed), and skips change orders", async () => {
    // 1) Legacy one-shot invoice appears as a single 'final' column in the ledger.
    const legacyProj = await createAcceptedProject({
      title: "Legacy one-shot project",
      statusId: readyStatusId,
      lines: [{ key: "one", section: "Main", name: "Patio", quantity: "1.00", unit: "lot", rateCents: 50_000, amountCents: 50_000 }],
    });
    const oneShot = await createDraftFromJob(companyId, legacyProj.job!.id, actor);
    expect(oneShot.billingStage).toBeNull();
    await issueAndDeliver(oneShot.id, { paid: true });
    const legacyLedger = await readProjectLedger(companyId, legacyProj.estimate.id);
    expect(legacyLedger.hasProgressInvoices).toBe(false);
    expect(legacyLedger.invoices).toHaveLength(1);
    expect(legacyLedger.invoices[0].stage).toBe("final");
    expect(legacyLedger.totals.billedCents).toBe(50_000);
    expect(legacyLedger.totals.paidCents).toBe(50_000);
    expect(legacyLedger.totals.leftToBillCents).toBe(0);

    // 2) Voiding a mid-project bill returns amounts to left-to-bill and does NOT move an open job.
    const voidProj = await createAcceptedProject({
      title: "Void test project",
      statusId: inProgressStatusId,
      lines: [{ key: "x", section: "Main", name: "Fence", quantity: "100.00", unit: "LF", rateCents: 1_000, amountCents: 100_000 }],
    });
    const vDep = await billProjectDeposit(companyId, actor, voidProj.estimate.id, { percent: 50 });
    await issueAndDeliver(vDep.id);
    expect((await readProjectLedger(companyId, voidProj.estimate.id)).totals.leftToBillCents).toBe(50_000);

    await voidIssued(vDep.id);
    const afterVoidLedger = await readProjectLedger(companyId, voidProj.estimate.id);
    expect(afterVoidLedger.invoices).toHaveLength(0);
    expect(afterVoidLedger.totals.billedCents).toBe(0);
    expect(afterVoidLedger.totals.leftToBillCents).toBe(100_000);
    const [jobAfterMidVoid] = await db.select().from(tickets).where(eq(tickets.id, voidProj.job!.id));
    // Job stayed in In Progress (did NOT jump to Ready to invoice).
    expect(jobAfterMidVoid.currentStatusId).toBe(inProgressStatusId);

    // 3) Estimate revision after progress bill: removed line + over_billed line + change order skipped.
    const revProj = await createAcceptedProject({
      title: "Revision ledger project",
      statusId: readyStatusId,
      lines: [
        { key: "keep", section: "Main", name: "Walkway", quantity: "10.00", unit: "SF", rateCents: 10_000, amountCents: 100_000 },
        { key: "drop", section: "Main", name: "Old bench", quantity: "1.00", unit: "ea", rateCents: 40_000, amountCents: 40_000 },
      ],
    });
    const revDep = await billProjectDeposit(companyId, actor, revProj.estimate.id, { percent: 50 });
    await issueAndDeliver(revDep.id);

    // Revise estimate to v2: cut Walkway from $1,000 to $300 (over_billed since $500 billed) and delete Old bench.
    const v2 = await transitionEstimate(companyId, actor, revProj.estimate.id, revProj.version.id, "revise", {});
    const v2Row = (await db.select().from(estimateVersions).where(eq(estimateVersions.id, v2.version.id)))[0];
    const lineMap = v2Row.revisionIdMap!.lines!;
    const keepV2Id = lineMap[revProj.lineIdByKey.get("keep")!];
    const dropV2Id = lineMap[revProj.lineIdByKey.get("drop")!];

    await db.update(estimateLines).set({ quantity: "3.00", extendedCents: 30_000 }).where(eq(estimateLines.id, keepV2Id));
    await db.delete(estimateLines).where(eq(estimateLines.id, dropV2Id));
    await transitionEstimate(companyId, actor, revProj.estimate.id, v2.version.id, "send", { method: "email" });
    await transitionEstimate(companyId, actor, revProj.estimate.id, v2.version.id, "accept", { method: "phone" });

    const revLedger = await readProjectLedger(companyId, revProj.estimate.id);
    const keepLedgerLine = revLedger.lines.find(l => l.id === keepV2Id)!;
    expect(keepLedgerLine.removed).toBe(false);
    expect(keepLedgerLine.amountCents).toBe(30_000);
    expect(keepLedgerLine.billedCents).toBe(50_000);
    expect(keepLedgerLine.overBilled).toBe(true);

    const removedLine = revLedger.lines.find(l => l.removed)!;
    expect(removedLine.name).toBe("Old bench");
    expect(removedLine.billedCents).toBe(20_000);
    expect(removedLine.overBilled).toBe(true);

    // Change orders must skip progress estimates.
    const acct = await estimateInvoiceAccounting(db, companyId, revProj.estimate.id);
    expect(acct.changeOrder).toBeNull();
    const allChangeOrders = await listInvoiceChangeOrders(companyId);
    expect(allChangeOrders.some(c => c.estimateId === revProj.estimate.id)).toBe(false);
  });

  it("enforces role access on HTTP routes and serializes concurrent POSTs into a single draft", async () => {
    const project = await createAcceptedProject({
      title: "HTTP & concurrency project",
      statusId: inProgressStatusId,
      lines: [
        { key: "k1", section: "Main", name: "Gravel", quantity: "10.00", unit: "CY", rateCents: 10_000, amountCents: 100_000 },
      ],
    });
    const k1 = project.lineIdByKey.get("k1")!;

    // Field and field_manager without billing tag are refused (403).
    for (const role of ["field", "field_manager"]) {
      const deniedApp = makeApp(role);
      expect((await request(deniedApp).get(`/api/estimates/${project.estimate.id}/billing`)).status).toBe(403);
      expect((await request(deniedApp).post(`/api/estimates/${project.estimate.id}/billing/deposit`).send({ percent: 25 })).status).toBe(403);
      expect((await request(deniedApp).get(`/api/tickets/${project.job!.id}/project-billing`)).status).toBe(403);
    }

    // Billing-tagged user and office/admin users are allowed (200).
    const billingApp = makeApp("field_manager", ["billing"]);
    expect((await request(billingApp).get(`/api/estimates/${project.estimate.id}/billing`)).status).toBe(200);
    expect((await request(billingApp).get(`/api/tickets/${project.job!.id}/project-billing`)).status).toBe(200);

    // Ticket without accepted estimate returns 404 on /api/tickets/:id/project-billing.
    const [noEstTicket] = await db
      .insert(tickets)
      .values({ companyId, customerId, ticketTypeId: typeId, currentStatusId: inProgressStatusId, title: "No estimate", createdById: actor })
      .returning();
    expect((await request(billingApp).get(`/api/tickets/${noEstTicket.id}/project-billing`)).status).toBe(404);

    // Two simultaneous progress POSTs serialize cleanly under locks and produce ONE draft.
    const officeApp = makeApp("office");
    const [res1, res2] = await Promise.all([
      request(officeApp)
        .post(`/api/estimates/${project.estimate.id}/billing/progress`)
        .send({ lines: [{ estimateLineId: k1, donePercent: 50 }] }),
      request(officeApp)
        .post(`/api/estimates/${project.estimate.id}/billing/progress`)
        .send({ lines: [{ estimateLineId: k1, donePercent: 50 }] }),
    ]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res1.body.id).toBe(res2.body.id);

    const ledger = await readProjectLedger(companyId, project.estimate.id);
    expect(ledger.invoices).toHaveLength(1);
    expect(ledger.totals.draftCents).toBe(50_000);
  });
});
