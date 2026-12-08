import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  companies,
  ticketFieldValues,
  tickets,
  ticketTypeFields,
  users,
} from "@workspace/db";
import { db } from "../db";
import { companyDateString, companyNoon } from "./companyDay";
import { retireWorkCompletedFields } from "./workCompletedFieldRetirement";
import {
  ensureEstimateRequestTicketType,
  ensureProjectTicketType,
  ensureTaskTicketType,
} from "../routes/routes";

const PREFIX = `tj2_retire_${Date.now()}`;
let companyId = "";
let userId = "";

describe("TJ2 Work Completed field retirement (real PostgreSQL)", () => {
  beforeAll(async () => {
    const [co] = await db
      .insert(companies)
      .values({ name: `${PREFIX}_co`, slug: `${PREFIX}-co` })
      .returning();
    companyId = co.id;
    const [u] = await db
      .insert(users)
      .values({ email: `${PREFIX}@example.com`, passwordHash: "hash", name: "Retire Tester" })
      .returning();
    userId = u.id;
  });

  afterAll(async () => {
    if (companyId) await db.delete(companies).where(eq(companies.id, companyId));
    if (userId) await db.delete(users).where(eq(users.id, userId));
  });

  it("fresh seeds for Task, Project, and Estimate Request contain no retired Work Completed fields", async () => {
    const task = await ensureTaskTicketType(companyId);
    const project = await ensureProjectTicketType(companyId);
    const est = await ensureEstimateRequestTicketType(companyId);

    const retired = [
      "completion_date",
      "actual_hours",
      "completion_notes",
      "pne_completion_date",
      "pne_actual_hours",
      "pne_completion_notes",
    ];

    for (const typeId of [task!.typeId, project!.typeId, est!.typeId]) {
      const fields = await db
        .select()
        .from(ticketTypeFields)
        .where(and(eq(ticketTypeFields.ticketTypeId, typeId), inArray(ticketTypeFields.fieldKey, retired)));
      expect(fields).toHaveLength(0);
    }
  });

  it("carries over legacy values without overwriting populated columns, reports and preserves bad dates, and is idempotent on rerun", async () => {
    const task = await ensureTaskTicketType(companyId);
    const workCompletedStatusId = task!.statuses.get("work_completed")!;

    // Re-insert legacy fields to simulate a pre-TJ2 database
    const [fDate, fHours, fNotes] = await db
      .insert(ticketTypeFields)
      .values([
        { ticketTypeId: task!.typeId, statusId: workCompletedStatusId, fieldKey: "completion_date", fieldLabel: "Completion Date", fieldType: "date", isRequired: "false", displayOrder: 0 },
        { ticketTypeId: task!.typeId, statusId: workCompletedStatusId, fieldKey: "actual_hours", fieldLabel: "Actual Hours", fieldType: "number", isRequired: "false", displayOrder: 1 },
        { ticketTypeId: task!.typeId, statusId: workCompletedStatusId, fieldKey: "completion_notes", fieldLabel: "Completion Notes", fieldType: "textarea", isRequired: "false", displayOrder: 2 },
      ])
      .returning();

    // Ticket A: empty new columns -> all 3 carry over
    const [ticketA] = await db
      .insert(tickets)
      .values({
        companyId,
        ticketTypeId: task!.typeId,
        currentStatusId: workCompletedStatusId,
        title: "Carry over all",
        createdById: userId,
      })
      .returning();

    // Ticket B: already populated date & hours -> must NOT overwrite; notes still append
    const [ticketB] = await db
      .insert(tickets)
      .values({
        companyId,
        ticketTypeId: task!.typeId,
        currentStatusId: workCompletedStatusId,
        title: "Already populated",
        createdById: userId,
        workCompletedDate: companyNoon("2026-11-15"),
        workLaborHours: "4.00",
        internalCompletionNotes: "Existing internal note",
      })
      .returning();

    // Ticket C: unparseable date -> reported AND preserved in internalCompletionNotes
    const [ticketC] = await db
      .insert(tickets)
      .values({
        companyId,
        ticketTypeId: task!.typeId,
        currentStatusId: workCompletedStatusId,
        title: "Bad date",
        createdById: userId,
      })
      .returning();

    await db.insert(ticketFieldValues).values([
      { ticketId: ticketA.id, fieldId: fDate.id, value: "2026-12-01", capturedById: userId },
      { ticketId: ticketA.id, fieldId: fHours.id, value: "2.5", capturedById: userId },
      { ticketId: ticketA.id, fieldId: fNotes.id, value: "Legacy crew note A", capturedById: userId },

      { ticketId: ticketB.id, fieldId: fDate.id, value: "2026-10-01", capturedById: userId },
      { ticketId: ticketB.id, fieldId: fHours.id, value: "9.0", capturedById: userId },
      { ticketId: ticketB.id, fieldId: fNotes.id, value: "Legacy note B", capturedById: userId },

      { ticketId: ticketC.id, fieldId: fDate.id, value: "last tuesday", capturedById: userId },
    ]);

    const firstRun = await retireWorkCompletedFields();
    expect(firstRun).not.toBeNull();
    expect(firstRun!.ticketsCarriedOver).toBeGreaterThanOrEqual(3);
    expect(firstRun!.datesCarriedOver).toBeGreaterThanOrEqual(1);
    expect(firstRun!.hoursCarriedOver).toBeGreaterThanOrEqual(1);
    expect(firstRun!.notesCarriedOver).toBeGreaterThanOrEqual(2);
    expect(firstRun!.unparseableDates).toBeGreaterThanOrEqual(1);
    expect(firstRun!.unparseableValues).toEqual(
      expect.arrayContaining([{ ticketId: ticketC.id, fieldKey: "completion_date", value: "last tuesday" }]),
    );
    expect(firstRun!.fieldsDeleted).toBeGreaterThanOrEqual(3);

    const [aAfter] = await db.select().from(tickets).where(eq(tickets.id, ticketA.id));
    expect(companyDateString(aAfter.workCompletedDate!)).toBe("2026-12-01");
    expect(aAfter.workLaborHours).toBe("2.50");
    expect(aAfter.internalCompletionNotes).toBe("Legacy crew note A");

    const [bAfter] = await db.select().from(tickets).where(eq(tickets.id, ticketB.id));
    expect(companyDateString(bAfter.workCompletedDate!)).toBe("2026-11-15");
    expect(bAfter.workLaborHours).toBe("4.00");
    expect(bAfter.internalCompletionNotes).toContain("Existing internal note");
    expect(bAfter.internalCompletionNotes).toContain("Legacy note B");

    const [cAfter] = await db.select().from(tickets).where(eq(tickets.id, ticketC.id));
    expect(cAfter.workCompletedDate).toBeNull();
    expect(cAfter.internalCompletionNotes).toContain("[Legacy completion date: last tuesday]");

    // Second run changes nothing
    const secondRun = await retireWorkCompletedFields();
    expect(secondRun).toEqual({
      ticketsCarriedOver: 0,
      datesCarriedOver: 0,
      hoursCarriedOver: 0,
      notesCarriedOver: 0,
      unparseableDates: 0,
      unparseableHours: 0,
      unparseableValues: [],
      fieldValuesDeleted: 0,
      fieldsDeleted: 0,
    });
  });
});
