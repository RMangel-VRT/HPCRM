import { and, eq, isNull } from "drizzle-orm";
import { estimates, estimateVersions } from "@workspace/db";
import type { AppTransaction } from "../db";
import {
  estimateDrivesStatus,
  isEstimateOwnedStatus,
  isSeededStatus,
  type TicketStatusIdentity,
  type TicketTypeIdentity,
} from "../shared/ticketCapabilities";

export const ESTIMATE_LIFECYCLE_SOURCE = "estimate_lifecycle" as const;

export class EstimateStatusGuardError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface EstimateStatusGuardInput {
  tx: Pick<AppTransaction, "select">;
  companyId: string;
  ticketId: string;
  ticketType: TicketTypeIdentity | null | undefined;
  targetStatus: TicketStatusIdentity | null | undefined;
  source?: unknown;
  lossReason?: unknown;
  statusChangeNotes?: unknown;
  fieldValues?: readonly { fieldKey?: string; value?: unknown }[];
}

function hasNonEmptyLossReason(input: EstimateStatusGuardInput): boolean {
  if (typeof input.lossReason === "string" && input.lossReason.trim().length > 0) return true;
  if (typeof input.statusChangeNotes === "string" && input.statusChangeNotes.trim().length > 0) return true;
  if (input.fieldValues) {
    for (const fv of input.fieldValues) {
      if (
        (fv.fieldKey === "loss_reason" || fv.fieldKey === "loss_notes" || fv.fieldKey === "denial_reason") &&
        typeof fv.value === "string" &&
        fv.value.trim().length > 0
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Resolves the status key authorized by the linked non-void estimate's latest
 * committed lifecycle event (send -> proposal_sent, accept -> ready_to_schedule,
 * decline -> closed_lost). Returns null if no non-void linked estimate exists or
 * it has no committed lifecycle event yet.
 */
export async function resolveAuthorizedEstimateStatusKey(
  tx: Pick<AppTransaction, "select">,
  companyId: string,
  ticketId: string,
): Promise<"proposal_sent" | "ready_to_schedule" | "closed_lost" | null> {
  const [estimate] = await tx
    .select({ id: estimates.id })
    .from(estimates)
    .where(and(
      eq(estimates.companyId, companyId),
      eq(estimates.ticketId, ticketId),
      isNull(estimates.voidedAt),
    ))
    .limit(1);
  if (!estimate) return null;

  const versions = await tx
    .select({
      versionNumber: estimateVersions.versionNumber,
      status: estimateVersions.status,
      sentAt: estimateVersions.sentAt,
      acceptedAt: estimateVersions.acceptedAt,
      declinedAt: estimateVersions.declinedAt,
    })
    .from(estimateVersions)
    .where(and(
      eq(estimateVersions.companyId, companyId),
      eq(estimateVersions.estimateId, estimate.id),
    ));

  const events = versions
    .filter(v => v.status !== "void")
    .flatMap(v => [
      ...(v.acceptedAt ? [{ kind: "accept" as const, versionNumber: v.versionNumber, at: v.acceptedAt.getTime() }] : []),
      ...(v.declinedAt ? [{ kind: "decline" as const, versionNumber: v.versionNumber, at: v.declinedAt.getTime() }] : []),
      ...(v.sentAt ? [{ kind: "send" as const, versionNumber: v.versionNumber, at: v.sentAt.getTime() }] : []),
    ])
    .sort((a, b) =>
      b.at - a.at ||
      b.versionNumber - a.versionNumber ||
      Number(a.kind === "send") - Number(b.kind === "send")
    );

  const latest = events[0];
  if (!latest) return null;
  if (latest.kind === "accept") return "ready_to_schedule";
  if (latest.kind === "decline") return "closed_lost";
  return "proposal_sent";
}

export async function guardEstimateRequestStatus(input: EstimateStatusGuardInput): Promise<void> {
  if (!estimateDrivesStatus(input.ticketType)) return;
  if (!isEstimateOwnedStatus(input.targetStatus)) return;

  // (a) Estimate lifecycle orchestration: verify marker against the real linked estimate state.
  if (input.source === ESTIMATE_LIFECYCLE_SOURCE) {
    const authorizedKey = await resolveAuthorizedEstimateStatusKey(input.tx, input.companyId, input.ticketId);
    if (authorizedKey && isSeededStatus(input.targetStatus, authorizedKey)) {
      return;
    }
    throw new EstimateStatusGuardError(
      422,
      "ESTIMATE_DRIVES_STATUS",
      "Estimate status does not match this ticket transition.",
    );
  }

  // (b) Manual Closed – Lost is always allowed with a reason, rejected without one.
  if (isSeededStatus(input.targetStatus, "closed_lost")) {
    if (hasNonEmptyLossReason(input)) return;
    throw new EstimateStatusGuardError(
      422,
      "ESTIMATE_DRIVES_STATUS",
      "A reason is required to close an estimate request as lost.",
      { reasonRequired: true },
    );
  }

  throw new EstimateStatusGuardError(
    422,
    "ESTIMATE_DRIVES_STATUS",
    "This status is managed by the estimate lifecycle. Send, accept, or decline the estimate instead.",
  );
}
