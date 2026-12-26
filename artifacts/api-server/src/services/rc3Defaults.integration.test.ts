// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  campaignItems,
  campaigns,
  companies,
  customers,
  estimateQuickItems,
  estimateServiceCategories,
  invoiceLines,
  qboUmbrellaItems,
  rateCardItems,
  settings,
  snowBillingLines,
  snowEvents,
  snowRunStops,
  ticketFieldValues,
  ticketLinks,
  tickets,
  ticketTypeFields,
  ticketTypes,
  ticketTypeStatuses,
  users,
  type TicketWorkLine,
} from "@workspace/db";
import { db } from "../db";
import { buildRecordedWorkInvoiceLines, createDraftFromJob, moveLegacyInvoiceTicket } from "./invoiceFeeders";
import { createStormInvoices } from "./snowBilling";
import { estimateQuickCatalog } from "./estimateQuickItems";
import { estimateCategoryCatalog } from "./estimateServiceCategories";
import { listRevenueGrid, provisionUmbrellas, setUmbrellaActive } from "./qboItems";

const companyId = `rc3-${randomUUID()}`;
const actorId = `rc3-u-${randomUUID()}`;
let customerId: string;

beforeAll(async () => {
  await db.insert(companies).values({ id: companyId, slug: companyId, name: "RC3 Fixture Co" });
  await db.insert(users).values({ id: actorId, name: "RC3 Tester", passwordHash: "not-a-login" });
  await db.insert(settings).values({ companyId, companyName: "RC3 Fixture Co", featureFlags: '{"invoiceCenter":true}' });
  const [cust] = await db.insert(customers).values({
    companyId,
    name: "RC3 Property",
    street: "100 Main",
    city: "Denver",
    state: "CO",
    zip: "80202",
  }).returning();
  customerId = cust.id;
  await db.insert(rateCardItems).values([
    { companyId, rateKey: "extra_work_labor", category: "labor", label: "General Labor", line: "landscape", priceCents: 8500, unit: "HR", active: true, sortOrder: 0 },
    { companyId, rateKey: "irrigation_tech", category: "labor", label: "Irrigation Tech", line: "irrigation", priceCents: 11000, unit: "HR", active: true, sortOrder: 1 },
  ]);
  await provisionUmbrellas(companyId);
});

afterAll(async () => {
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actorId));
});

describe("RC3 active-cell-gated defaults, validation, and qboItemName", () => {
  it("exposes qboItemName in listRevenueGrid with plants fallback to landscape_materials", async () => {
    await db.update(qboUmbrellaItems)
      .set({ qboItemId: "qbo-101", qboItemName: "Landscape Materials QBO" })
      .where(and(eq(qboUmbrellaItems.companyId, companyId), eq(qboUmbrellaItems.key, "landscape_materials")));

    const grid = await listRevenueGrid(companyId);
    const mat = grid.find((i) => i.key === "landscape_materials");
    const plants = grid.find((i) => i.key === "plants");
    const maint = grid.find((i) => i.key === "maintenance_labor");

    expect(mat?.qboItemName).toBe("Landscape Materials QBO");
    expect(plants?.qboItemName).toBe("Landscape Materials QBO");
    expect(maint?.qboItemName).toBeNull();
  });

  it("gates ticket extra-work labor and equipment defaults on active cells", async () => {
    const equipWorkLine = (category: string): TicketWorkLine => ({
      id: randomUUID(),
      companyId,
      ticketId: randomUUID(),
      lineType: "equipment",
      catalogRef: null,
      name: "Skid Steer",
      detail: null,
      quantity: "2.00",
      unit: "HR",
      unitPriceCents: 15000,
      category: category as TicketWorkLine["category"],
      priceSource: "manual",
      sortOrder: 0,
      createdById: actorId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Inactive new cells: produces today's exact keys
    const inactiveLines = await buildRecordedWorkInvoiceLines(
      db,
      companyId,
      { id: randomUUID(), customerId, workLaborHours: "3.00", workLaborRateKey: "extra_work_labor" },
      [equipWorkLine("landscape_materials")],
      actorId,
    );
    expect(inactiveLines[0].category).toBe("landscape_labor");
    expect(inactiveLines[1].category).toBe("landscape_materials");

    // Irrigation labor always maps to irrigation_labor
    const irrInactive = await buildRecordedWorkInvoiceLines(
      db,
      companyId,
      { id: randomUUID(), customerId, workLaborHours: "1.50", workLaborRateKey: "irrigation_tech" },
      [],
      actorId,
    );
    expect(irrInactive[0].category).toBe("irrigation_labor");

    // Turn on maintenance_labor, maintenance_equipment, and landscape_equipment
    await setUmbrellaActive(companyId, "maintenance_labor", true);
    await setUmbrellaActive(companyId, "maintenance_equipment", true);
    await setUmbrellaActive(companyId, "landscape_equipment", true);

    const activeLines = await buildRecordedWorkInvoiceLines(
      db,
      companyId,
      { id: randomUUID(), customerId, workLaborHours: "3.00", workLaborRateKey: "extra_work_labor" },
      [equipWorkLine("landscape_materials"), equipWorkLine("landscape_equipment")],
      actorId,
    );
    expect(activeLines[0].category).toBe("maintenance_labor");
    expect(activeLines[1].category).toBe("maintenance_equipment");
    expect(activeLines[2].category).toBe("landscape_equipment");

    // Irrigation labor still stays irrigation_labor even when maintenance_labor is active
    const irrActive = await buildRecordedWorkInvoiceLines(
      db,
      companyId,
      { id: randomUUID(), customerId, workLaborHours: "1.50", workLaborRateKey: "irrigation_tech" },
      [],
      actorId,
    );
    expect(irrActive[0].category).toBe("irrigation_labor");

    // Reset back to inactive for subsequent tests
    await setUmbrellaActive(companyId, "maintenance_labor", false);
    await setUmbrellaActive(companyId, "maintenance_equipment", false);
    await setUmbrellaActive(companyId, "landscape_equipment", false);
  });

  it("gates snow billing ice_melt category on snow_materials active status", async () => {
    async function runStorm(name: string) {
      const [ev] = await db.insert(snowEvents).values({
        companyId,
        eventName: name,
        eventStartDateTime: new Date("2026-12-10T06:00:00Z"),
        snowRange: "2-4",
        status: "review",
        createdByUserId: actorId,
      }).returning();
      await db.insert(snowRunStops).values({
        companyId,
        snowEventId: ev.id,
        customerId,
        methods: ["plow"],
        sortOrder: 0,
        status: "done",
        arrivedAt: new Date("2026-12-10T06:15:00Z"),
        leftAt: new Date("2026-12-10T06:45:00Z"),
      });
      const insertedBillingLines = await db.insert(snowBillingLines).values([
        {
          companyId,
          snowEventId: ev.id,
          customerId,
          kind: "service",
          description: "Plowing",
          quantity: "1.00",
          unit: "PUSH",
          rateCents: 25000,
          computedRateCents: 25000,
          sortOrder: 0,
        },
        {
          companyId,
          snowEventId: ev.id,
          customerId,
          kind: "ice_melt",
          description: "Ice melt",
          quantity: "100.00",
          unit: "LB",
          rateCents: 50,
          computedRateCents: 50,
          sortOrder: 1,
        },
      ]).returning({ id: snowBillingLines.id });
      await createStormInvoices(companyId, ev.id, actorId, [customerId]);
      const lines = await db.select().from(invoiceLines).where(
        and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.sourceType, "snow_billing_line")),
      );
      const ids = new Set(insertedBillingLines.map((b) => b.id));
      return lines.filter((l) => l.sourceId && ids.has(l.sourceId));
    }

    // Inactive snow_materials: ice_melt falls back to snow_services
    await setUmbrellaActive(companyId, "snow_materials", false);
    const inactiveLines = await runStorm("RC3 Storm Inactive");
    expect(inactiveLines.find((l) => l.description === "Plowing")?.category).toBe("snow_services");
    expect(inactiveLines.find((l) => l.description === "Ice melt")?.category).toBe("snow_services");

    // Active snow_materials: ice_melt uses snow_materials; service stays snow_services
    await setUmbrellaActive(companyId, "snow_materials", true);
    const activeLines = await runStorm("RC3 Storm Active");
    expect(activeLines.find((l) => l.description === "Plowing")?.category).toBe("snow_services");
    expect(activeLines.find((l) => l.description === "Ice melt")?.category).toBe("snow_materials");

    await setUmbrellaActive(companyId, "snow_materials", false);
  });

  it("enforces quick-item defaults and key validation while preserving existing stored keys", async () => {
    // Inactive landscape_equipment: new equipment defaults to landscape_labor
    await setUmbrellaActive(companyId, "landscape_equipment", false);
    const eqLegacy = await estimateQuickCatalog.create(companyId, {
      kind: "equipment",
      label: "Mini Excavator Legacy",
      defaultUnit: "HR",
      defaultRateCents: 12500,
    });
    expect(eqLegacy.umbrellaKey).toBe("landscape_labor");

    // Equipment rejects non-equipment key (landscape_materials)
    await expect(
      estimateQuickCatalog.create(companyId, {
        kind: "equipment",
        label: "Bad Equipment",
        defaultUnit: "HR",
        defaultRateCents: 10000,
        umbrellaKey: "landscape_materials",
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Equipment rejects inactive equipment key
    await expect(
      estimateQuickCatalog.create(companyId, {
        kind: "equipment",
        label: "Inactive Equipment",
        defaultUnit: "HR",
        defaultRateCents: 10000,
        umbrellaKey: "landscape_equipment",
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Non-landscape equipment active without landscape_equipment: defaults to active equipment key
    await setUmbrellaActive(companyId, "maintenance_equipment", true);
    const eqMaintDefault = await estimateQuickCatalog.create(companyId, {
      kind: "equipment",
      label: "Mower Trailer Default",
      defaultUnit: "HR",
      defaultRateCents: 9500,
    });
    expect(eqMaintDefault.umbrellaKey).toBe("maintenance_equipment");
    await setUmbrellaActive(companyId, "maintenance_equipment", false);

    // Turn on landscape_equipment: new equipment defaults to landscape_equipment
    await setUmbrellaActive(companyId, "landscape_equipment", true);
    const eqNew = await estimateQuickCatalog.create(companyId, {
      kind: "equipment",
      label: "Skid Steer Active",
      defaultUnit: "HR",
      defaultRateCents: 15000,
    });
    expect(eqNew.umbrellaKey).toBe("landscape_equipment");

    // Updating the legacy row preserves its stored landscape_labor key
    const updatedLegacy = await estimateQuickCatalog.update(companyId, eqLegacy.id, {
      label: "Mini Excavator Renamed",
    });
    expect(updatedLegacy?.umbrellaKey).toBe("landscape_labor");

    // Changing kind from fee to equipment cannot keep fees_surcharges
    const feeRow = await estimateQuickCatalog.create(companyId, {
      kind: "fee",
      label: "Trip Fee",
      defaultUnit: "FLAT",
      defaultRateCents: 3500,
    });
    await expect(
      estimateQuickCatalog.update(companyId, feeRow.id, {
        kind: "equipment",
        umbrellaKey: "fees_surcharges",
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Fee rejects non-fees key
    await expect(
      estimateQuickCatalog.create(companyId, {
        kind: "fee",
        label: "Bad Fee",
        defaultUnit: "FLAT",
        defaultRateCents: 5000,
        umbrellaKey: "landscape_labor",
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Service category rejects inactive key
    await expect(
      estimateCategoryCatalog.create(companyId, {
        name: "Inactive Cat",
        defaultUmbrellaKey: "chemical_labor",
        defaultUnit: "HR",
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Clean up quick items and reset cell
    await db.delete(estimateQuickItems).where(eq(estimateQuickItems.companyId, companyId));
    await db.delete(estimateServiceCategories).where(eq(estimateServiceCategories.companyId, companyId));
    await setUmbrellaActive(companyId, "landscape_equipment", false);
  });
});

describe.each([
  { maintenanceActive: true, fallback: "maintenance_labor" },
  { maintenanceActive: false, fallback: "landscape_labor" },
])("RC3B job and legacy invoice default category (maintenance_labor active: $maintenanceActive)", ({ maintenanceActive, fallback }) => {
  type TypeKey = "task" | "project" | "estimate_request" | "invoice";
  const types = {} as Record<TypeKey, { typeId: string; statusId: string }>;
  let amountFieldId: string;

  beforeAll(async () => {
    await setUmbrellaActive(companyId, "maintenance_labor", maintenanceActive);
    const existing = await db.select().from(ticketTypes).where(eq(ticketTypes.companyId, companyId));
    for (const [typeKey, name] of [["task", "Task"], ["project", "Project"], ["estimate_request", "Estimate Request"], ["invoice", "Invoice"]] as const) {
      const type = existing.find(t => t.typeKey === typeKey)
        ?? (await db.insert(ticketTypes).values({ companyId, name, typeKey }).returning())[0];
      let statuses = await db.select().from(ticketTypeStatuses).where(eq(ticketTypeStatuses.ticketTypeId, type.id));
      if (!statuses.length) {
        statuses = await db.insert(ticketTypeStatuses).values(typeKey === "invoice"
          ? [
            { ticketTypeId: type.id, name: "Pending Invoice", statusKey: "pending_invoice", displayOrder: 0, isFinal: "false" as const },
            { ticketTypeId: type.id, name: "Invoiced", statusKey: "invoiced", displayOrder: 1, isFinal: "true" as const },
          ]
          : [{ ticketTypeId: type.id, name: "Ready to invoice", statusKey: "ready_for_billing", displayOrder: 0, isFinal: "false" as const }]).returning();
      }
      const openKey = typeKey === "invoice" ? "pending_invoice" : "ready_for_billing";
      types[typeKey] = { typeId: type.id, statusId: statuses.find(st => st.statusKey === openKey)!.id };
    }
    const [field] = await db.select().from(ticketTypeFields).where(eq(ticketTypeFields.ticketTypeId, types.invoice.typeId));
    amountFieldId = field?.id ?? (await db.insert(ticketTypeFields).values({
      ticketTypeId: types.invoice.typeId, fieldKey: "invoice_amount", fieldLabel: "Invoice Amount", fieldType: "currency", displayOrder: 0,
    }).returning())[0].id;
  });

  afterAll(async () => {
    await setUmbrellaActive(companyId, "maintenance_labor", false);
  });

  async function makeTicket(typeKey: TypeKey, extra: Partial<typeof tickets.$inferInsert> = {}) {
    const [row] = await db.insert(tickets).values({
      companyId,
      customerId,
      ticketTypeId: types[typeKey].typeId,
      currentStatusId: types[typeKey].statusId,
      title: "RC3B job",
      workType: "extra_work",
      billingBehavior: "invoice_required",
      createdById: actorId,
      ...extra,
    }).returning();
    return row;
  }

  async function onlyLine(invoiceId: string) {
    const lines = await db.select().from(invoiceLines)
      .where(and(eq(invoiceLines.companyId, companyId), eq(invoiceLines.invoiceId, invoiceId)));
    expect(lines).toHaveLength(1);
    return lines[0];
  }

  async function draftLine(ticketId: string) {
    const draft = await createDraftFromJob(companyId, ticketId, actorId);
    return onlyLine(draft.id);
  }

  it("defaults a Task with a quoted price", async () => {
    const job = await makeTicket("task", { quotedPriceCents: 45000 });
    expect(await draftLine(job.id)).toMatchObject({
      category: fallback, quantity: "1.00", unit: "lot", rateCents: 45000, amountCents: 45000,
      rateSource: "quoted", sourceType: "ticket", sourceId: job.id,
    });
  });

  it("defaults a Task with no price", async () => {
    const job = await makeTicket("task");
    expect(await draftLine(job.id)).toMatchObject({
      category: fallback, quantity: null, rateCents: null, amountCents: null,
      rateSource: null, sourceType: "ticket", sourceId: job.id, sourceLabel: "Source job",
    });
  });

  it("defaults an extra billable campaign ticket with an estimated amount", async () => {
    const job = await makeTicket("task");
    const [campaign] = await db.insert(campaigns).values({
      companyId, title: "RC3B extras", category: "extra_billable",
      windowStart: "2026-12-01", windowEnd: "2026-12-31",
    }).returning();
    await db.insert(campaignItems).values({
      companyId, campaignId: campaign.id, customerId, customerName: "RC3 Property",
      ticketId: job.id, estimatedAmount: "325.50",
    });
    expect(await draftLine(job.id)).toMatchObject({
      category: fallback, rateCents: 32550, amountCents: 32550, sourceLabel: "Campaign estimate",
    });
  });

  it.each(["project", "estimate_request"] as const)("keeps a %s without an accepted estimate on landscape_labor", async (typeKey) => {
    const job = await makeTicket(typeKey, { quotedPriceCents: 90000 });
    expect(await draftLine(job.id)).toMatchObject({ category: "landscape_labor", amountCents: 90000 });
  });

  it.each([
    { label: "with", value: "$1,250.00", amountCents: 125000 },
    { label: "without", value: null, amountCents: null },
  ])("defaults a parentless legacy invoice $label an amount", async ({ value, amountCents }) => {
    const legacy = await makeTicket("invoice", { title: "RC3B legacy", billingBehavior: "internal" });
    if (value) {
      await db.insert(ticketFieldValues).values({ ticketId: legacy.id, fieldId: amountFieldId, value, capturedById: actorId });
    }
    const moved = await moveLegacyInvoiceTicket(companyId, actorId, legacy.id);
    expect(moved.parentTicketId).toBeNull();
    expect(await onlyLine(moved.invoice.id)).toMatchObject({
      category: fallback, amountCents, rateCents: amountCents,
      rateSource: amountCents == null ? null : "manual", sourceType: "manual", sourceId: null,
    });
  });

  it("defaults a legacy invoice through its Task parent", async () => {
    const parent = await makeTicket("task", { quotedPriceCents: 60000 });
    const legacy = await makeTicket("invoice", { title: "RC3B child", billingBehavior: "internal" });
    await db.insert(ticketLinks).values({
      sourceTicketId: parent.id, targetTicketId: legacy.id, linkType: "invoice_for",
    });
    const moved = await moveLegacyInvoiceTicket(companyId, actorId, legacy.id);
    expect(moved.parentTicketId).toBe(parent.id);
    expect(await onlyLine(moved.invoice.id)).toMatchObject({
      category: fallback, amountCents: 60000, sourceType: "ticket", sourceId: parent.id,
    });
  });
});
