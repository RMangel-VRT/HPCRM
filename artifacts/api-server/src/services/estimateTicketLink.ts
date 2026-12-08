import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod/v4";
import { estimates, estimateVersions, tickets, ticketComments, ticketTypes, ticketTypeStatuses, users } from "@workspace/db";
import { db } from "../db";
import { lockVisitCompany, lockVisitTickets } from "../lib/visitLocks";
import { canLinkEstimate, estimateDrivesStatus } from "../shared/ticketCapabilities";
import { EstimateError, postgresCode, requireEstimate } from "./estimateErrors";
import { estimatePayload } from "./estimateReads";

export const linkEstimateTicketSchema = z.object({
  ticketId: z.string().trim().min(1).max(64).nullable(),
}).strict();

export const ticketCandidatesQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
});

export interface WorkLocationValue {
  label: string | null;
  details: string | null;
  text: string | null;
}

export interface WorkLocationConflict {
  estimate: WorkLocationValue;
  ticket: WorkLocationValue;
}

export interface TicketCandidateDto {
  id: string;
  shortId: string;
  title: string;
  typeId: string;
  typeKey: string | null;
  typeName: string;
  statusId: string;
  statusKey: string | null;
  statusName: string;
  createdAt: string;
  existingEstimate: { id: string; estimateNumber: string } | null;
}

function normalizeLocation(label: string | null | undefined, details: string | null | undefined): WorkLocationValue {
  const l = label?.trim() || null;
  const d = details?.trim() || null;
  return { label: l, details: d, text: [l, d].filter(Boolean).join("\n") || null };
}

export async function linkEstimateTicket(
  companyId: string,
  userId: string | null,
  estimateId: string,
  ticketId: string | null,
) {
  try {
    return await db.transaction(async tx => {
      await lockVisitCompany(tx, companyId);
      const scope = and(eq(estimates.companyId, companyId), eq(estimates.id, estimateId));
      const prelim = requireEstimate((await tx.select({ id: estimates.id, ticketId: estimates.ticketId }).from(estimates).where(scope))[0]);

      const lockIds = [...new Set([prelim.ticketId, ticketId].filter((v): v is string => !!v))];
      const lockedTickets = lockIds.length ? await lockVisitTickets(tx, companyId, lockIds) : [];
      const lockedById = new Map(lockedTickets.map(t => [t.id, t]));

      const estimate = requireEstimate((await tx.select().from(estimates).where(scope).for("update"))[0]);
      if (estimate.voidedAt) throw new EstimateError(409, "ESTIMATE_VOID");

      // If estimate.ticketId changed before our lock, lock the current old ticket too.
      if (estimate.ticketId && !lockedById.has(estimate.ticketId)) {
        const [extra] = await lockVisitTickets(tx, companyId, [estimate.ticketId]);
        if (extra) lockedById.set(extra.id, extra);
      }

      const previousTicketId = estimate.ticketId;
      let targetTicket = ticketId ? lockedById.get(ticketId) ?? null : null;
      let targetType: typeof ticketTypes.$inferSelect | null = null;

      if (ticketId !== null) {
        if (!targetTicket) throw new EstimateError(404, "NOT_FOUND");
        const [type] = await tx.select().from(ticketTypes)
          .where(and(eq(ticketTypes.companyId, companyId), eq(ticketTypes.id, targetTicket.ticketTypeId)));
        if (!type || !canLinkEstimate(type)) throw new EstimateError(400, "INVALID_TICKET_TYPE");
        targetType = type;
        if (!targetTicket.customerId || targetTicket.customerId !== estimate.customerId) {
          throw new EstimateError(400, "TICKET_CUSTOMER_MISMATCH");
        }
        const [existing] = await tx.select({ id: estimates.id, estimateNumber: estimates.estimateNumber })
          .from(estimates)
          .where(and(
            eq(estimates.companyId, companyId),
            eq(estimates.ticketId, ticketId),
            isNull(estimates.voidedAt),
            ne(estimates.id, estimate.id),
          ));
        if (existing) {
          throw new EstimateError(409, "TICKET_HAS_ESTIMATE", {
            estimateId: existing.id,
            estimateNumber: existing.estimateNumber,
          });
        }
      }

      const changed = previousTicketId !== ticketId;
      let workLocationConflict: WorkLocationConflict | undefined;
      if (changed && ticketId !== null && targetTicket && previousTicketId === null) {
        const estLoc = normalizeLocation(estimate.workLocationLabel, estimate.workLocationDescription);
        const ticketLoc = normalizeLocation(targetTicket.locationLabel, targetTicket.locationDescription);
        if ((estLoc.label || estLoc.details) && (estLoc.label !== ticketLoc.label || estLoc.details !== ticketLoc.details)) {
          workLocationConflict = { estimate: estLoc, ticket: ticketLoc };
        }
      }

      let refreshed = estimate;
      if (changed) {
        const now = new Date();
        [refreshed] = await tx.update(estimates)
          .set({ ticketId, updatedAt: now })
          .where(scope)
          .returning();

        // Mirror tickets.estimate_number: clear old only where it still matches this estimate's number.
        if (previousTicketId) {
          await tx.update(tickets)
            .set({ estimateNumber: null, updatedAt: now })
            .where(and(
              eq(tickets.companyId, companyId),
              eq(tickets.id, previousTicketId),
              eq(tickets.estimateNumber, estimate.estimateNumber),
            ));
        }
        if (ticketId !== null) {
          await tx.update(tickets)
            .set({ estimateNumber: estimate.estimateNumber, updatedAt: now })
            .where(and(eq(tickets.companyId, companyId), eq(tickets.id, ticketId)));
        }

        // Ticket activity entries (no customer data).
        if (userId) {
          const [actor] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
          const actorName = actor?.name?.trim() || "Unknown user";
          if (previousTicketId) {
            await tx.insert(ticketComments).values({
              ticketId: previousTicketId,
              authorId: userId,
              body: `Estimate ${estimate.estimateNumber} unlinked by ${actorName}`,
            });
          }
          if (ticketId !== null) {
            await tx.insert(ticketComments).values({
              ticketId,
              authorId: userId,
              body: `Estimate ${estimate.estimateNumber} linked by ${actorName}`,
            });
          }
        }
      }

      // Suggest (never perform) status move for estimate-request tickets linked to sent/accepted estimates.
      let suggestedStatusKey: "proposal_sent" | "ready_to_schedule" | undefined;
      let suggestedStatusName: string | undefined;
      if (ticketId !== null && targetTicket && targetType && estimateDrivesStatus(targetType)) {
        const versions = await tx.select({
          versionNumber: estimateVersions.versionNumber,
          status: estimateVersions.status,
          sentAt: estimateVersions.sentAt,
          acceptedAt: estimateVersions.acceptedAt,
          declinedAt: estimateVersions.declinedAt,
        }).from(estimateVersions)
          .where(and(eq(estimateVersions.companyId, companyId), eq(estimateVersions.estimateId, estimate.id)));
        const events = versions.filter(v => v.status !== "void").flatMap(v => [
          ...(v.acceptedAt ? [{ kind: "accept" as const, versionNumber: v.versionNumber, at: v.acceptedAt.getTime() }] : []),
          ...(v.declinedAt ? [{ kind: "decline" as const, versionNumber: v.versionNumber, at: v.declinedAt.getTime() }] : []),
          ...(v.sentAt ? [{ kind: "send" as const, versionNumber: v.versionNumber, at: v.sentAt.getTime() }] : []),
        ]).sort((a, b) => b.at - a.at || b.versionNumber - a.versionNumber || Number(a.kind === "send") - Number(b.kind === "send"));
        const latest = events[0];
        const targetKey = latest?.kind === "accept" ? "ready_to_schedule" : latest?.kind === "send" ? "proposal_sent" : null;
        if (targetKey) {
          const statuses = await tx.select().from(ticketTypeStatuses)
            .where(eq(ticketTypeStatuses.ticketTypeId, targetTicket.ticketTypeId));
          const current = statuses.find(s => s.id === targetTicket!.currentStatusId);
          const target = statuses.find(s => s.statusKey === targetKey);
          if (current && target && current.isFinal !== "true" && current.displayOrder < target.displayOrder) {
            suggestedStatusKey = targetKey;
            suggestedStatusName = target.name;
          }
        }
      }

      const detail = await estimatePayload(tx, companyId, refreshed);
      return {
        ...detail,
        ...(workLocationConflict ? { workLocationConflict } : {}),
        ...(suggestedStatusKey ? { suggestedStatusKey, suggestedStatusName } : {}),
      };
    });
  } catch (error) {
    if (ticketId && postgresCode(error) === "23505") {
      const [existing] = await db.select({ id: estimates.id, estimateNumber: estimates.estimateNumber })
        .from(estimates)
        .where(and(eq(estimates.companyId, companyId), eq(estimates.ticketId, ticketId), isNull(estimates.voidedAt)));
      if (existing) {
        throw new EstimateError(409, "TICKET_HAS_ESTIMATE", {
          estimateId: existing.id,
          estimateNumber: existing.estimateNumber,
        });
      }
    }
    throw error;
  }
}

export async function listEstimateTicketCandidates(
  companyId: string,
  estimateId: string,
  q?: string,
): Promise<TicketCandidateDto[]> {
  const [estimate] = await db.select({ id: estimates.id, customerId: estimates.customerId })
    .from(estimates)
    .where(and(eq(estimates.companyId, companyId), eq(estimates.id, estimateId)));
  const est = requireEstimate(estimate);

  const rows = await db.select({
    id: tickets.id,
    title: tickets.title,
    createdAt: tickets.createdAt,
    typeId: ticketTypes.id,
    typeKey: ticketTypes.typeKey,
    typeName: ticketTypes.name,
    statusId: ticketTypeStatuses.id,
    statusKey: ticketTypeStatuses.statusKey,
    statusName: ticketTypeStatuses.name,
    isFinal: ticketTypeStatuses.isFinal,
  }).from(tickets)
    .innerJoin(ticketTypes, and(eq(ticketTypes.id, tickets.ticketTypeId), eq(ticketTypes.companyId, companyId)))
    .innerJoin(ticketTypeStatuses, and(eq(ticketTypeStatuses.id, tickets.currentStatusId), eq(ticketTypeStatuses.ticketTypeId, tickets.ticketTypeId)))
    .where(and(
      eq(tickets.companyId, companyId),
      eq(tickets.customerId, est.customerId),
      ne(ticketTypeStatuses.isFinal, "true"),
    ))
    .orderBy(desc(tickets.createdAt), desc(tickets.id));

  const query = q?.trim().toLowerCase() ?? "";
  const eligible = rows.filter(row => {
    if (!canLinkEstimate({ name: row.typeName, typeKey: row.typeKey })) return false;
    if (!query) return true;
    return row.title.toLowerCase().includes(query) || row.id.slice(0, 8).toLowerCase().includes(query);
  });

  const ids = eligible.map(r => r.id);
  const existingRows = ids.length
    ? await db.select({ id: estimates.id, estimateNumber: estimates.estimateNumber, ticketId: estimates.ticketId })
      .from(estimates)
      .where(and(eq(estimates.companyId, companyId), isNull(estimates.voidedAt), inArray(estimates.ticketId, ids)))
    : [];
  const existingByTicket = new Map(existingRows.map(e => [e.ticketId!, { id: e.id, estimateNumber: e.estimateNumber }]));

  return eligible.map(row => ({
    id: row.id,
    shortId: row.id.slice(0, 8),
    title: row.title,
    typeId: row.typeId,
    typeKey: row.typeKey ?? null,
    typeName: row.typeName,
    statusId: row.statusId,
    statusKey: row.statusKey ?? null,
    statusName: row.statusName,
    createdAt: row.createdAt.toISOString(),
    existingEstimate: existingByTicket.get(row.id) ?? null,
  }));
}
