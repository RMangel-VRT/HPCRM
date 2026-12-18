import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  companies,
  customers,
  estimateLines,
  estimates,
  estimateSections,
  estimateVersions,
  invoices,
  settings,
  tickets,
  ticketTypes,
  ticketTypeStatuses,
  users,
} from "@workspace/db";
import { db, pool } from "../db";
import { lockVisitCompany } from "../lib/visitLocks";
import { billProjectDeposit, billProjectProgress, billProjectRemaining } from "./projectBilling";
import { setInvoiceStatus } from "./invoices";
import { invoiceSourceSync } from "./invoiceSourceSync";
import { renderInvoicePdf } from "./invoicePdf";
import { ensureIssuedInvoicePdf, issuedInvoicePdfs, readIssuedInvoicePdf } from "./invoiceIssuedPdf";
import { chromiumExecutable, closeDocumentBrowser } from "./documents/browser";

const companyId = `pb3-${randomUUID()}`;
const actor = randomUUID();
let customerId: string;
let typeId: string;
let inProgressStatusId: string;

const EST_1042_LINES = [
  { key: "turf", section: "Demolition & grading", name: "Turf removal & disposal", quantity: "42000.00", unit: "SF", rateCents: 45, amountCents: 1_890_000, lineType: "service" as const, umbrellaKey: "landscape_materials" as const },
  { key: "grading", section: "Demolition & grading", name: "Fine grading", quantity: "42000.00", unit: "SF", rateCents: 18, amountCents: 756_000, lineType: "service" as const, umbrellaKey: "landscape_materials" as const },
  { key: "mainline", section: "Irrigation", name: "Mainline & lateral replacement", quantity: "1.00", unit: "lot", rateCents: 4_850_000, amountCents: 4_850_000, lineType: "irrigation" as const, umbrellaKey: "irrigation_materials" as const },
  { key: "controllers", section: "Irrigation", name: "Controllers – Hunter HCC", quantity: "4.00", unit: "ea", rateCents: 285_000, amountCents: 1_140_000, lineType: "irrigation" as const, umbrellaKey: "irrigation_materials" as const },
  { key: "drip", section: "Irrigation", name: "Drip zones", quantity: "26.00", unit: "zones", rateCents: 115_000, amountCents: 2_990_000, lineType: "irrigation" as const, umbrellaKey: "irrigation_materials" as const },
  { key: "flagstone", section: "Hardscape", name: "Flagstone walkways", quantity: "3200.00", unit: "SF", rateCents: 1_850, amountCents: 5_920_000, lineType: "hardscape" as const, umbrellaKey: "landscape_materials" as const },
  { key: "boulder", section: "Hardscape", name: "Boulder retaining wall", quantity: "180.00", unit: "LF", rateCents: 14_500, amountCents: 2_610_000, lineType: "hardscape" as const, umbrellaKey: "landscape_materials" as const },
  { key: "shrubs", section: "Plants & sod", name: "Shrubs, 5 gal", quantity: "640.00", unit: "ea", rateCents: 4_800, amountCents: 3_072_000, lineType: "plant" as const, umbrellaKey: "plants" as const },
  { key: "trees", section: "Plants & sod", name: "Trees, 2\" caliper", quantity: "38.00", unit: "ea", rateCents: 46_500, amountCents: 1_767_000, lineType: "plant" as const, umbrellaKey: "plants" as const },
  { key: "sod", section: "Plants & sod", name: "Sod – Kentucky bluegrass", quantity: "18000.00", unit: "SF", rateCents: 92, amountCents: 1_656_000, lineType: "plant" as const, umbrellaKey: "plants" as const },
];

async function issueWithDate(invoiceId: string, txnDate: string) {
  await db.transaction(async tx => {
    await lockVisitCompany(tx, companyId);
    await setInvoiceStatus(tx, companyId, invoiceId, "issued");
    const [inv] = await tx
      .update(invoices)
      .set({
        txnDate,
        qboInvoiceId: `qbo-${invoiceId}`,
        issuedAt: new Date(`${txnDate}T16:00:00Z`),
        deliveryState: "sent",
        billToSnapshot: { name: "Legends at Hunters Glen", address: "Thornton, CO 80602" },
        workLocationSnapshot: { name: "Hunters Glen Commons", address: "Thornton, CO 80602" },
      })
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)))
      .returning();
    await invoiceSourceSync(tx, inv, "issue", actor);
    await invoiceSourceSync(tx, inv, "deliver", actor);
  });
}

async function voidInvoice(invoiceId: string) {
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

function pdfText(bytes: Buffer): string {
  return execFileSync("pdftotext", ["-", "-"], { input: bytes }).toString();
}
function flatText(text: string): string {
  return text.replace(/\s+/g, " ");
}

let chromiumUnavailable = false;
try { await chromiumExecutable(); } catch { chromiumUnavailable = true; }

describe.skipIf(chromiumUnavailable)("PB3 progress billing PDF sequence & issued PDF freeze", () => {
  const frozenStore = new Map<string, Buffer>();

  beforeAll(async () => {
    vi.spyOn(issuedInvoicePdfs, "read").mockImplementation(async key => frozenStore.get(key) ?? null);
    vi.spyOn(issuedInvoicePdfs, "save").mockImplementation(async (key, bytes) => { frozenStore.set(key, bytes); });

    await db.insert(companies).values({ id: companyId, slug: companyId, name: "PB3 disposable" });
    await db.insert(users).values({ id: actor, name: "PB3 Tester", passwordHash: "not-a-login" });
    await db.insert(settings).values({ companyId, companyName: "High Plains Property Maintenance", featureFlags: '{"invoiceCenter":true}' });
    const [cust] = await db
      .insert(customers)
      .values({ companyId, name: "Legends at Hunters Glen", street: "100 Commons Pkwy", city: "Thornton", state: "CO", zip: "80602" })
      .returning();
    customerId = cust.id;
    const [tt] = await db
      .insert(ticketTypes)
      .values({ companyId, name: "Project", typeKey: "project", category: "project" })
      .returning();
    typeId = tt.id;
    const [st] = await db
      .insert(ticketTypeStatuses)
      .values({ ticketTypeId: typeId, name: "In Progress", statusKey: "in_progress", isFinal: "false", displayOrder: 1 })
      .returning();
    inProgressStatusId = st.id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await closeDocumentBrowser();
    await db.delete(companies).where(eq(companies.id, companyId));
    await db.delete(users).where(eq(users.id, actor));
    await pool.end();
  });

  it("renders all 4 EST-1042 PDFs as a clean sequence and keeps issued PDFs frozen after later bills and earlier voids", async () => {
    // Seed EST-1042 v2 ($266,510 gross, $6,510 discount, $260,000 net).
    const [job] = await db.insert(tickets).values({
      companyId,
      customerId,
      ticketTypeId: typeId,
      currentStatusId: inProgressStatusId,
      title: "Hunters Glen Commons – Phase 2 Renovation",
      billingBehavior: "invoice_required",
      createdById: actor,
    }).returning();

    const [estimate] = await db.insert(estimates).values({
      companyId,
      customerId,
      ticketId: job.id,
      estimateNumber: "EST-1042",
      title: "Hunters Glen Commons – Phase 2 Renovation",
    }).returning();

    const subtotal = EST_1042_LINES.reduce((s, l) => s + l.amountCents, 0);
    const totalDiscount = 651_000;
    const net = subtotal - totalDiscount;
    const [version] = await db.insert(estimateVersions).values({
      companyId,
      estimateId: estimate.id,
      versionNumber: 2,
      status: "accepted",
      acceptedAt: new Date("2026-09-22T16:00:00Z"),
      acceptedOn: "2026-09-22",
      poNumber: "PO-1042",
      totalDiscountKind: "amount",
      totalDiscountValue: totalDiscount,
      totalDiscountLabel: "Project discount",
      frozenSubtotalCents: subtotal,
      frozenLaborDiscountCents: 0,
      frozenTotalDiscountCents: totalDiscount,
      frozenTotalCents: net,
    }).returning();

    const sectionNames = [...new Set(EST_1042_LINES.map(l => l.section))];
    const insertedSections = await db
      .insert(estimateSections)
      .values(sectionNames.map((name, sortOrder) => ({ companyId, versionId: version.id, name, sortOrder })))
      .returning();
    const sectionByName = new Map(insertedSections.map(s => [s.name, s.id]));

    const insertedLines = await db
      .insert(estimateLines)
      .values(EST_1042_LINES.map((l, sortOrder) => ({
        companyId,
        versionId: version.id,
        sectionId: sectionByName.get(l.section)!,
        lineType: l.lineType,
        priceSource: "manual" as const,
        name: l.name,
        unit: l.unit,
        quantity: l.quantity,
        unitPriceCents: l.rateCents,
        extendedCents: l.amountCents,
        umbrellaKey: l.umbrellaKey,
        sortOrder,
      })))
      .returning();
    const lineId = new Map(EST_1042_LINES.map((l, idx) => [l.key, insertedLines[idx].id]));
    await db.update(estimates).set({ currentVersionId: version.id }).where(eq(estimates.id, estimate.id));

    // 1. Deposit 25%
    const dep = await billProjectDeposit(companyId, actor, estimate.id, { percent: 25 });
    await issueWithDate(dep.id, "2026-10-06");
    await ensureIssuedInvoicePdf(companyId, dep.id);
    const depPdf = await readIssuedInvoicePdf(companyId, dep.id);
    const depText = pdfText(depPdf.buffer);
    expect(depText).toContain("Deposit – 25% of the accepted estimate");
    expect(depText).toContain("$260,000.00");
    expect(depText).toContain("none");
    expect(depText).toContain("Deposit: 25% of this line");
    expect(depText).toContain("Deposit invoice: a share of each line of the accepted estimate, billed before work begins.");

    // 2. Progress 1
    const p1 = await billProjectProgress(companyId, actor, estimate.id, {
      lines: [
        { estimateLineId: lineId.get("turf")!, doneQuantity: "42000.00" },
        { estimateLineId: lineId.get("grading")!, doneQuantity: "42000.00" },
        { estimateLineId: lineId.get("mainline")!, donePercent: 60 },
        { estimateLineId: lineId.get("drip")!, doneQuantity: "10.00" },
      ],
    });
    await issueWithDate(p1.id, "2026-11-03");
    await ensureIssuedInvoicePdf(companyId, p1.id);
    const p1Pdf = await readIssuedInvoicePdf(companyId, p1.id);
    const p1Text = pdfText(p1Pdf.buffer);
    const p1Flat = flatText(p1Text);
    expect(p1Flat).toContain("Progress 1 – work completed through Nov 3, 2026");
    expect(p1Flat).toContain(dep.number);
    expect(p1Flat).toContain("Complete to date: 60% · previously billed $12,125.00");
    expect(p1Flat).toContain("Progress invoice: amounts reflect work completed to date on the accepted estimate");

    // 3. Progress 2
    const p2 = await billProjectProgress(companyId, actor, estimate.id, {
      lines: [
        { estimateLineId: lineId.get("mainline")!, donePercent: 100 },
        { estimateLineId: lineId.get("controllers")!, doneQuantity: "4.00" },
        { estimateLineId: lineId.get("drip")!, doneQuantity: "26.00" },
        { estimateLineId: lineId.get("flagstone")!, doneQuantity: "1200.00" },
      ],
    });
    await issueWithDate(p2.id, "2026-12-01");
    await ensureIssuedInvoicePdf(companyId, p2.id);
    const p2PdfInitial = await readIssuedInvoicePdf(companyId, p2.id);
    const p2Text = pdfText(p2PdfInitial.buffer);
    const p2Flat = flatText(p2Text);
    expect(p2Flat).toContain("Progress 2 – work completed through Dec 1, 2026");
    expect(p2Flat).toContain(`${dep.number}, ${p1.number}`);
    expect(p2Flat).toContain("Complete to date: 26 of 26 zones · previously billed $11,500.00");
    expect(p2Flat).toContain("Project discount – this invoice's share of the $6,510.00 estimate discount");

    // 4. Final (remaining) — render as draft first, then issue
    const finalBill = await billProjectRemaining(companyId, actor, estimate.id);
    await db.update(invoices).set({ txnDate: "2026-12-14" }).where(and(eq(invoices.companyId, companyId), eq(invoices.id, finalBill.id)));
    const finalDraftPdf = await renderInvoicePdf(companyId, finalBill.id);
    const finalFlat = flatText(pdfText(finalDraftPdf.buffer));
    expect(finalFlat).toContain("Final – work completed through Dec 14, 2026");
    expect(finalFlat).toContain(`${dep.number}, ${p1.number}, ${p2.number}`);
    expect(finalFlat).toContain("$0.00");

    // Freeze test 1: issuing a later bill (Final) does NOT alter Progress 2's issued PDF.
    await issueWithDate(finalBill.id, "2026-12-14");
    await ensureIssuedInvoicePdf(companyId, finalBill.id);
    const p2AfterFinal = await readIssuedInvoicePdf(companyId, p2.id);
    expect(p2AfterFinal.buffer.equals(p2PdfInitial.buffer)).toBe(true);

    // Freeze test 2: voiding an earlier bill (Progress 1) does NOT alter Progress 2's frozen issued PDF.
    await voidInvoice(p1.id);
    const p2AfterVoid = await readIssuedInvoicePdf(companyId, p2.id);
    expect(p2AfterVoid.buffer.equals(p2PdfInitial.buffer)).toBe(true);
    expect(pdfText(p2AfterVoid.buffer)).toContain(`${dep.number}, ${p1.number}`);

    // Freeze test 3 (PC4 wording): a PDF issued before the "Complete to date" change keeps its
    // stored bytes, including the old "Done to date" line; only new renders use the new wording.
    const [p1Row] = await db.select({ key: invoices.pdfObjectKey }).from(invoices)
      .where(and(eq(invoices.companyId, companyId), eq(invoices.id, p1.id)));
    const legacyBytes = Buffer.concat([p1Pdf.buffer, Buffer.from("\n% legacy render: Done to date: 60%\n")]);
    frozenStore.set(p1Row.key!, legacyBytes);
    await ensureIssuedInvoicePdf(companyId, p1.id);
    const p1AfterWording = await readIssuedInvoicePdf(companyId, p1.id);
    expect(p1AfterWording.buffer.equals(legacyBytes)).toBe(true);

    // Meanwhile, a new draft created after voiding Progress 1 omits voided Progress 1 from its progress box.
    const rebill = await billProjectRemaining(companyId, actor, estimate.id);
    const rebillPdf = await renderInvoicePdf(companyId, rebill.id);
    const rebillText = pdfText(rebillPdf.buffer);
    expect(rebillText).toContain(dep.number);
    expect(rebillText).toContain(p2.number);
    expect(rebillText).not.toContain(p1.number);
  }, 60_000);
});
