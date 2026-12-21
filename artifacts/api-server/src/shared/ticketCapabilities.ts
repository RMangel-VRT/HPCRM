import type { TerminalBehavior, TicketTypeKey } from "@workspace/db";
import { RFP_STATUSES } from "../lib/rfpWorkflowDefinitions";

/**
 * Slice A: capability flags + stable status keys for the six seeded ticket types.
 * These are written to the database (schema columns + startup backfill) but are
 * NOT read anywhere yet — readers migrate off display-name matching in Slice B.
 */
export interface TicketTypeCapabilities {
  requiresCustomer: "true" | "false";
  requiresScheduling: "true" | "false";
  requiresCompletion: "true" | "false";
  requiresInvoicing: "true" | "false";
  terminalBehavior: TerminalBehavior;
}

// Capability flags for all six seeded ticket types, keyed by display name
// (post-rename/consolidation names — the backfill migration runs after those).
export const TICKET_TYPE_CAPABILITIES: Record<string, TicketTypeCapabilities> = {
  "To-Do": {
    requiresCustomer: "false", // falls back to the "Internal Tasks" customer
    requiresScheduling: "false",
    requiresCompletion: "false",
    requiresInvoicing: "false",
    terminalBehavior: "close",
  },
  "Estimate Request": {
    requiresCustomer: "true",
    requiresScheduling: "true",
    requiresCompletion: "true",
    requiresInvoicing: "true",
    terminalBehavior: "invoice",
  },
  "Project": {
    requiresCustomer: "true",
    requiresScheduling: "true",
    requiresCompletion: "true",
    requiresInvoicing: "true",
    terminalBehavior: "invoice",
  },
  "Task": {
    requiresCustomer: "true",
    requiresScheduling: "true",
    requiresCompletion: "true",
    requiresInvoicing: "false",
    terminalBehavior: "close",
  },
  "Invoice": {
    requiresCustomer: "true",
    requiresScheduling: "false",
    requiresCompletion: "false",
    requiresInvoicing: "false", // an Invoice ticket IS the billing artifact
    terminalBehavior: "close",
  },
  "RFP Request": {
    requiresCustomer: "false", // a prospect, not yet a customer
    // Site walk and Kickoff still have no scheduling mechanism; the calendar
    // slice covers them separately.
    requiresScheduling: "false",
    requiresCompletion: "false",
    requiresInvoicing: "false",
    terminalBehavior: "handoff",
  },
};

/**
 * Stable machine identity → legacy display name for the six seeded types.
 * Display names remain the fallback only for rows that have not been backfilled.
 */
export const TICKET_TYPE_NAMES_BY_KEY: Record<TicketTypeKey, string> = {
  todo: "To-Do",
  estimate_request: "Estimate Request",
  project: "Project",
  task: "Task",
  invoice: "Invoice",
  rfp_request: "RFP Request",
};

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

export function displayTypeMetadata(
  typeKey: string | null, statusKey: string | null | undefined, typeName: string | null,
) {
  return {
    displayTypeKey: resolveDisplayTypeKey(typeKey, statusKey),
    displayTypeName: resolveDisplayTypeName(typeKey, statusKey, typeName),
  };
}

/**
 * Display name → stable machine identity, retained for seed/backfill writes.
 */
export const TICKET_TYPE_KEYS: Record<string, TicketTypeKey> = Object.fromEntries(
  Object.entries(TICKET_TYPE_NAMES_BY_KEY).map(([typeKey, name]) => [name, typeKey])
) as Record<string, TicketTypeKey>;

export interface TicketTypeIdentity {
  name: string;
  typeKey?: TicketTypeKey | null;
}

// A historical Snow path accepted this lowercase spelling. Keep it available
// only as an unkeyed legacy fallback while missed rows are manually keyable.
const LEGACY_TICKET_TYPE_NAME_ALIASES: Partial<Record<TicketTypeKey, readonly string[]>> = {
  invoice: ["invoice"],
  task: ["Extra Billable"],
};

/**
 * Checks one ticket type using its stable key when present. A non-null key is
 * authoritative; only unkeyed rows may fall back to a legacy display name.
 */
export function isSeededTicketType(
  ticketType: TicketTypeIdentity | null | undefined,
  typeKey: TicketTypeKey
): boolean {
  if (!ticketType) return false;
  if (ticketType.typeKey != null) return ticketType.typeKey === typeKey;

  return ticketType.name === TICKET_TYPE_NAMES_BY_KEY[typeKey]
    || LEGACY_TICKET_TYPE_NAME_ALIASES[typeKey]?.includes(ticketType.name) === true;
}

/**
 * Resolves a seeded type from a collection. Keyed rows are searched before the
 * legacy name fallback so an unkeyed duplicate cannot shadow the stable row.
 */
export function findSeededTicketType<T extends TicketTypeIdentity>(
  ticketTypes: readonly T[],
  typeKey: TicketTypeKey
): T | undefined {
  return ticketTypes.find(ticketType => ticketType.typeKey === typeKey)
    ?? ticketTypes.find(ticketType => isSeededTicketType(ticketType, typeKey));
}

const ESTIMATE_LINKABLE_TYPE_KEYS: readonly TicketTypeKey[] = ["estimate_request", "project", "task"];

/** Ticket types that carry priced customer work and may hold an estimate. */
export function canLinkEstimate(ticketType: TicketTypeIdentity | null | undefined): boolean {
  return ESTIMATE_LINKABLE_TYPE_KEYS.some(key => isSeededTicketType(ticketType, key));
}

/** Only estimate-request tickets have automatic status transitions driven by the estimate lifecycle. */
export function estimateDrivesStatus(ticketType: TicketTypeIdentity | null | undefined): boolean {
  return isSeededTicketType(ticketType, "estimate_request");
}

/**
 * Status keys owned by the estimate lifecycle on estimate-request tickets.
 * Manual moves into these statuses are blocked unless verified against the
 * linked estimate (source: "estimate_lifecycle") or closing as lost with a reason.
 */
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

// Stable machine keys for every seeded status: [type name][status name] -> statusKey.
// User-created custom statuses are intentionally absent and stay NULL.
export const STATUS_KEY_BACKFILL: Record<string, Record<string, string>> = {
  "To-Do": {
    "Open": "new",
    "Done": "closed_won",
  },
  "Invoice": {
    "Pending Invoice": "pending_invoice",
    "Invoiced": "invoiced",
  },
  "Estimate Request": {
    "New": "new",
    "Estimating": "estimating",
    "Create Proposal": "proposal_draft",
    "Estimate draft": "proposal_draft",
    "Proposal Sent": "proposal_sent",
    "Estimate sent": "proposal_sent",
    "Decision Received": "decision_received",
    "Ready to Schedule": "ready_to_schedule",
    "Needs scheduling": "ready_to_schedule",
    "Scheduled": "scheduled",
    "Work Completed": "work_completed",
    "Ready for Billing": "ready_for_billing",
    "Ready to invoice": "ready_for_billing",
    "Invoicing": "invoicing",
    "Closed - Lost": "closed_lost",
  },
  "Task": {
    "New": "new",
    "Ready to Schedule": "ready_to_schedule",
    "Needs scheduling": "ready_to_schedule",
    "Scheduled": "scheduled",
    "In Progress": "in_progress",
    "Work Completed": "work_completed",
    "Ready for Billing": "ready_for_billing",
    "Ready to invoice": "ready_for_billing",
    "Done": "closed_won",
  },
  "Project": {
    "New": "new",
    "Ready to Schedule": "ready_to_schedule",
    "Needs scheduling": "ready_to_schedule",
    "Scheduled": "scheduled",
    "Work Completed": "work_completed",
    "Ready for Billing": "ready_for_billing",
    "Ready to invoice": "ready_for_billing",
    "Invoicing": "invoicing",
    "Closed - Lost": "closed_lost",
  },
  "RFP Request": {
    ...Object.fromEntries(RFP_STATUSES.map(({ name, statusKey }) => [name, statusKey])),
    "Request Received": "new",
    "Review Requirements": "reviewing",
    "Request Missing Info": "waiting_info",
    "Pre-Proposal Walk": "site_visit",
    "Proposal Drafted": "proposal_draft",
    "Proposal Submitted": "proposal_sent",
    "Closed - Lost": "closed_lost",
    "Closed - Won": "closed_won",
  },
};

export interface TicketStatusIdentity {
  name: string;
  statusKey?: string | null;
}

/**
 * Every display name that has ever mapped to a given status key, derived from
 * STATUS_KEY_BACKFILL so there is exactly one source of truth. Used only for
 * the legacy fallback path — a row with a non-null status_key never consults this.
 */
const STATUS_NAMES_BY_KEY: Record<string, Set<string>> = (() => {
  const out: Record<string, Set<string>> = {};
  for (const byName of Object.values(STATUS_KEY_BACKFILL)) {
    for (const [name, key] of Object.entries(byName)) {
      if (!out[key]) out[key] = new Set<string>();
      out[key].add(name);
    }
  }
  return out;
})();

/** Key-first. A non-null key is authoritative; only unkeyed rows fall back to name. */
export function isSeededStatus(
  status: TicketStatusIdentity | null | undefined,
  key: string,
): boolean {
  if (!status) return false;
  if (status.statusKey != null) return status.statusKey === key;
  return STATUS_NAMES_BY_KEY[key]?.has(status.name) ?? false;
}

/** Array convenience mirroring findSeededTicketType. */
export function findSeededStatus<T extends TicketStatusIdentity>(
  statuses: readonly T[],
  key: string,
): T | undefined {
  return statuses.find(status => status.statusKey === key)
    ?? statuses.find(status => status.statusKey == null && isSeededStatus(status, key));
}
