/**
 * Client visual system for tickets. Mirrors the server's identity vocabulary and
 * adds the presentation layer. Nothing imports this yet — visual slices V1+ do.
 */

import type { TicketTypeKey } from "./schema";
export type { TicketTypeKey } from "./schema";

/** Mirrors the server's TICKET_TYPE_NAMES_BY_KEY — keep in sync. */
export const TICKET_TYPE_NAMES_BY_KEY: Record<TicketTypeKey, string> = {
  todo: "To-Do",
  estimate_request: "Estimate Request",
  project: "Project",
  task: "Task",
  invoice: "Invoice",
  rfp_request: "RFP Request",
};

export interface TicketTypeIdentity {
  name: string;
  typeKey?: string | null;
}

/** Display only: approval never changes a ticket's stored identity. No name fallback. */
export function resolveDisplayTypeKey(
  typeKey: string | null | undefined,
  statusKey: string | null | undefined,
): string | null | undefined {
  return typeKey === "estimate_request" && (
    statusKey === "ready_to_schedule" || statusKey === "scheduled"
    || statusKey === "work_completed" || statusKey === "ready_for_billing"
    || statusKey === "invoicing"
  ) ? "project" : typeKey;
}

export function resolveDisplayTypeName<T extends string | null | undefined>(
  typeKey: string | null | undefined, statusKey: string | null | undefined, rawName: T,
): string | T {
  return resolveDisplayTypeKey(typeKey, statusKey) !== typeKey
    ? TICKET_TYPE_NAMES_BY_KEY.project : rawName;
}

/** Presentation, including display-type filters; retain the original for operational behavior. */
export function resolveDisplayTicketType<T extends TicketTypeIdentity>(
  type: T | null | undefined, statusKey: string | null | undefined,
): T | null | undefined {
  if (!type || resolveDisplayTypeKey(type.typeKey, statusKey) === type.typeKey) return type;
  return { ...type, typeKey: resolveDisplayTypeKey(type.typeKey, statusKey),
    name: resolveDisplayTypeName(type.typeKey, statusKey, type.name) };
}

/** Seeded display identity ignores copied raw IDs. Custom/unkeyed rows stay distinct by ID. */
export function displayTypeFilterIdentity(type: (TicketTypeIdentity & { id?: string }) | null | undefined): string | undefined {
  if (!type) return undefined;
  return type.typeKey && Object.hasOwn(TICKET_TYPE_NAMES_BY_KEY, type.typeKey)
    ? `key:${type.typeKey}` : type.id ? `id:${type.id}` : undefined;
}

/** Selected values remain catalog IDs for URL/back compatibility, never mutation IDs. */
export function matchesDisplayTypeFilter(
  type: (TicketTypeIdentity & { id?: string }) | null | undefined,
  statusKey: string | null | undefined,
  selectedIds: readonly string[],
  types: readonly (TicketTypeIdentity & { id: string })[],
): boolean {
  if (!selectedIds.length) return true;
  const identity = displayTypeFilterIdentity(resolveDisplayTicketType(type, statusKey));
  return identity !== undefined && types.some(option =>
    selectedIds.includes(option.id) && displayTypeFilterIdentity(option) === identity);
}

/** Key-first. A non-null key is authoritative; only unkeyed rows fall back to name. */
export function isSeededTicketType(
  type: TicketTypeIdentity | null | undefined,
  key: TicketTypeKey,
): boolean {
  if (!type) return false;
  if (type.typeKey != null) return type.typeKey === key;
  return type.name === TICKET_TYPE_NAMES_BY_KEY[key]
    || (key === "task" && type.name === "Extra Billable")
    || (key === "invoice" && type.name === "invoice");
}

export function findSeededTicketType<T extends TicketTypeIdentity>(
  types: readonly T[], key: TicketTypeKey,
): T | undefined {
  return types.find(type => type.typeKey === key)
    ?? types.find(type => isSeededTicketType(type, key));
}

const ESTIMATE_LINKABLE_TYPE_KEYS: readonly TicketTypeKey[] = ["estimate_request", "project", "task"];

/** Mirrors the server's canLinkEstimate — keep in sync. */
export function canLinkEstimate(type: TicketTypeIdentity | null | undefined): boolean {
  return ESTIMATE_LINKABLE_TYPE_KEYS.some(key => isSeededTicketType(type, key));
}

/** Mirrors the server's estimateDrivesStatus — only estimate_request tickets have status automation. */
export function estimateDrivesStatus(type: TicketTypeIdentity | null | undefined): boolean {
  return isSeededTicketType(type, "estimate_request");
}

/** Mirrors the server's ESTIMATE_OWNED_STATUS_KEYS — keep in sync. */
export const ESTIMATE_OWNED_STATUS_KEYS = [
  "proposal_sent",
  "decision_received",
  "ready_to_schedule",
  "closed_lost",
] as const;

export type EstimateOwnedStatusKey = (typeof ESTIMATE_OWNED_STATUS_KEYS)[number];

/** True when a status is owned by the estimate lifecycle. */
export function isEstimateOwnedStatus(status: TicketStatusIdentity | null | undefined): boolean {
  return ESTIMATE_OWNED_STATUS_KEYS.some(key => isSeededStatus(status, key));
}

/**
 * UTC cutoff for legacy estimate-request tickets created before Legacy Flow Guardrails.
 * Estimate-request tickets without a linked CRM estimate created before this timestamp
 * show the "Legacy request: no CRM estimate" badge.
 */
export const LEGACY_ESTIMATE_REQUEST_CUTOFF_ISO = "2026-12-21T23:05:00.000Z";

export function isLegacyEstimateRequest(
  ticket: { createdAt?: string | Date | null } | null | undefined,
  ticketType: TicketTypeIdentity | null | undefined,
  hasLinkedEstimate: boolean,
): boolean {
  if (!ticket || hasLinkedEstimate || !estimateDrivesStatus(ticketType)) return false;
  if (!ticket.createdAt) return false;
  const createdMs = new Date(ticket.createdAt).getTime();
  if (Number.isNaN(createdMs)) return false;
  return createdMs < Date.parse(LEGACY_ESTIMATE_REQUEST_CUTOFF_ISO);
}

/** Task-only workflow projection; unrelated branching workflows remain unchanged. */
export function taskWorkflowStatuses<T extends { statusKey?: string | null }>(
  statuses: readonly T[],
  type: TicketTypeIdentity | null | undefined,
  billingBehavior: string | null | undefined,
): T[] {
  return statuses.filter(status => !(
    isSeededTicketType(type, "task")
    && billingBehavior !== "invoice_required"
    && status.statusKey === "ready_for_billing"
  ));
}

/** Each ticket type has its own hue, independent of its workflow status. */
const TYPE_HUE_VAR: Record<TicketTypeKey, string> = {
  estimate_request: "--tt-estimate",
  project:          "--tt-project",
  rfp_request:      "--tt-rfp",
  task:             "--tt-extra",
  invoice:          "--tt-invoice",
  todo:             "--tt-todo",
};

export function typeHueVar(type: TicketTypeIdentity | null | undefined): string {
  for (const key of Object.keys(TYPE_HUE_VAR) as Array<keyof typeof TYPE_HUE_VAR>) {
    if (isSeededTicketType(type, key)) return `var(${TYPE_HUE_VAR[key]})`;
  }
  return "var(--tt-fallback)";
}

/**
 * Stage-aware hue (Project Center PC0). A new Estimate Request is still in
 * Requests, so it takes the request hue; once it is being priced it falls back to
 * the Estimates hue, and approved requests already display as Project (Work).
 * Pass the display type from resolveDisplayTicketType and the current status key.
 */
export function typeHueVarFor(
  type: TicketTypeIdentity | null | undefined,
  statusKey: string | null | undefined,
): string {
  return statusKey === "new" && isSeededTicketType(type, "estimate_request")
    ? "var(--tt-request)" : typeHueVar(type);
}

export type TicketStatusState = "open" | "active" | "waiting" | "done" | "lost";

export const STATUS_STATE_LABEL: Record<TicketStatusState, string> = {
  open: "Not started", active: "In progress", waiting: "Waiting",
  done: "Complete", lost: "Lost",
};

export const STATUS_STATE_VAR: Record<TicketStatusState, string> = {
  open: "var(--ts-open)", active: "var(--ts-active)", waiting: "var(--ts-waiting)",
  done: "var(--ts-done)", lost: "var(--ts-lost)",
};

export interface TicketStatusIdentity {
  name?: string;
  statusKey?: string | null;
  actionType?: "needs_action" | "waiting" | null;
  isFinal?: "true" | "false" | null;
}

/** Scheduling identity mirrors the server; legacy labels apply only to unkeyed rows. */
export function isSeededStatus(
  status: TicketStatusIdentity | null | undefined,
  key: "new" | "ready_to_schedule" | "scheduled" | "ready_for_billing" | "decision_received"
    | "awarded" | "closed_lost" | "proposal_draft" | "proposal_sent" | "estimating",
): boolean {
  if (!status) return false;
  if (status.statusKey != null) return status.statusKey === key;
  if (key === "awarded") return status.name === "Awarded";
  if (key === "closed_lost") return status.name === "Closed - Lost";
  if (key === "proposal_draft") return status.name === "Create Proposal" || status.name === "Estimate draft";
  if (key === "proposal_sent") return status.name === "Proposal Sent" || status.name === "Estimate sent";
  if (key === "estimating") return status.name === "Estimating";
  if (key === "decision_received") return status.name === "Decision Received";
  if (key === "ready_for_billing") return status.name === "Ready for Billing" || status.name === "Ready to invoice";
  if (key === "new") return status.name === "New";
  return key === "ready_to_schedule"
    ? status.name === "Ready to Schedule" || status.name === "Needs scheduling"
    : status.name === "Scheduled";
}

/** Prefer an authoritative keyed match anywhere in the list over an unkeyed name match. */
export function findSeededStatus<T extends TicketStatusIdentity>(
  statuses: readonly T[],
  key: Parameters<typeof isSeededStatus>[1],
): T | undefined {
  return statuses.find(s => s.statusKey === key)
    ?? statuses.find(s => s.statusKey == null && isSeededStatus(s, key));
}

const OPEN_KEYS = new Set(["new", "pending_invoice"]);
const DONE_KEYS = new Set(["closed_won", "invoiced", "invoicing"]);

/**
 * Collapse any workflow status onto the five universal states.
 * Order matters: `closed_lost` is also isFinal, so it is tested first.
 * A status with no key still resolves from actionType/isFinal — the graceful path.
 */
export function deriveStatusState(s: TicketStatusIdentity | null | undefined): TicketStatusState {
  if (!s) return "open";
  const key = s.statusKey ?? undefined;
  if (key === "closed_lost") return "lost";
  if (key && DONE_KEYS.has(key)) return "done";
  if (s.actionType === "waiting") return "waiting";
  if (key && OPEN_KEYS.has(key)) return "open";
  if (!key && s.isFinal === "true") return "done";
  return "active";
}