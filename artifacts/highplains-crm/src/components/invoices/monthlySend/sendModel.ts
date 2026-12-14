import { invoiceEmailAddress, type InvoicePrefix, type InvoiceStatus, type MonthlySendListRow } from "@shared/schema";

export type ReviewSendRow = MonthlySendListRow & {
  status?: InvoiceStatus;
  title?: string;
  invoicePrefix?: InvoicePrefix;
};

/** lock: the send may have gone out (uncertain/in progress/receipt/no answer). No local retry until the list refreshes. */
export type SendOutcome = { state: "working" | "ok" | "error"; message?: string; at?: string; lock?: boolean };
export const UNSAFE_SEND_CODES = new Set(["INVOICE_EMAIL_DELIVERY_UNCERTAIN", "INVOICE_EMAIL_IN_PROGRESS", "INVOICE_EMAIL_RECEIPT_FAILED"]);
/** Only the server's explicit definitive rejection proves a 5xx did not deliver. */
export function isAmbiguousSendFailure(status: number | null, code: string | null): boolean {
  return UNSAFE_SEND_CODES.has(code ?? "") || status === null || (status >= 500 && code !== "INVOICE_EMAIL_FAILED");
}
export type SendFilter = "all" | "ready" | "sent" | "held";
export type RowStatus = "draft" | "ready" | "held" | "working" | "sent" | "failed" | "noEmail" | "blocked";

/** Runs `fn` over `items` with at most `limit` in flight. One rejection never stops the rest. */
export async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>, canContinue: () => boolean = () => true): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && canContinue()) {
      const item = items[next++];
      try { await fn(item); } catch { /* fn reports its own per-row outcome */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export const isDraftRow = (r: ReviewSendRow) => r.status === "draft";
export const isSentRow = (r: ReviewSendRow, o?: SendOutcome) => o?.state === "ok" || r.deliveryState === "sent" || r.blocked === "INVOICE_ALREADY_SENT";
/** Rows that can ever be ticked: drafts (not working/locked), or unsent unblocked issued invoices. */
export const isSelectable = (r: ReviewSendRow, o?: SendOutcome) => {
  if (o?.state === "working" || o?.lock) return false;
  if (isDraftRow(r)) return true;
  return !isSentRow(r, o) && !r.blocked;
};
/** A failure persisted by the server (survives reload). */
export const persistedFailure = (r: ReviewSendRow) => r.deliveryState === "failed" || !!r.lastError;
/** Monthly-statement customers start held in monthly mode; in storm mode drafts & unsent issued rows start ticked. */
export const defaultSelected = (r: ReviewSendRow, includeStatementRows = false) => {
  if (!isSelectable(r)) return false;
  if (isDraftRow(r)) return true;
  return includeStatementRows ? true : !r.sendMonthlyStatement;
};

export function rowStatus(r: ReviewSendRow, selected: boolean, to: string[], o?: SendOutcome): RowStatus {
  if (o?.state === "working") return "working";
  if (isSentRow(r, o)) return "sent";
  if (o?.state === "error") return "failed";
  if (isDraftRow(r)) return selected ? "draft" : "held";
  if (r.blocked) return "blocked";
  if (!o && persistedFailure(r)) return "failed";
  if (!selected) return "held";
  if (!to.length) return "noEmail";
  return "ready";
}

/** Retry is offered only when a resend is safe and has somewhere to go (issued rows only). */
export const canRetry = (r: ReviewSendRow, to: string[], o?: SendOutcome) =>
  !isDraftRow(r) && !r.blocked && !o?.lock && to.length > 0 && !isSentRow(r, o);

export function matchesFilter(status: RowStatus, f: SendFilter): boolean {
  if (f === "all") return true;
  if (f === "sent") return status === "sent";
  if (f === "held") return status === "held";
  return status === "ready" || status === "draft";
}
export function matchesSearch(r: ReviewSendRow, to: string[], q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [r.customerName, r.number, r.billingCustomerName, r.title ?? "", ...to].join(" ").toLowerCase().includes(s);
}

/** Validated, trimmed address or null. */
export function validEmail(raw: string): string | null {
  const p = invoiceEmailAddress.safeParse(raw);
  return p.success ? p.data : null;
}
/** 1–5 comma/semicolon separated addresses for a test send, or null when any is invalid. */
export function parseTestRecipients(raw: string): string[] | null {
  const parts = raw.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 1 || parts.length > 5) return null;
  const out = parts.map(validEmail);
  return out.every(Boolean) ? (out as string[]) : null;
}
export const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x.toLowerCase() === b[i]?.toLowerCase());
