import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { INVOICING_BASE, invoiceGet, invoiceSend, parseInvoiceError } from "@/lib/invoices";
import type { StatementDetail, StatementEmailPreview, StatementInvoice } from "@shared/schema";

export type { StatementDetail, StatementEmailPreview, StatementInvoice };
export const STATEMENTS_API = "/api/statements";
export const INVOICING_STATEMENTS_PATH = `${INVOICING_BASE}/runs/statements`;
export const statementPath = (id: string) => `${INVOICING_STATEMENTS_PATH}/${encodeURIComponent(id)}`;
export const statementApi = (id: string, rest = "") => `${STATEMENTS_API}/${encodeURIComponent(id)}${rest}`;

/** Keys always carry company and user so a switch never reuses another tenant's cache. */
export const statementKeys = {
  all: (c: string, u: string) => [STATEMENTS_API, c, u] as const,
  list: (c: string, u: string) => [STATEMENTS_API, c, u, "list"] as const,
  customers: (c: string, u: string) => [STATEMENTS_API, c, u, "customers"] as const,
  detail: (c: string, u: string, id: string) => [STATEMENTS_API, c, u, "detail", id] as const,
  setting: (c: string, u: string, customerId: string) => [STATEMENTS_API, c, u, "setting", customerId] as const,
};

/** First day of LAST month in Colorado time, as YYYY-MM-01. */
export function lastMonthStart(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", year: "numeric", month: "numeric" }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === "year")?.value); const m = Number(parts.find((p) => p.type === "month")?.value);
  const py = m === 1 ? y - 1 : y; const pm = m === 1 ? 12 : m - 1;
  return `${py}-${String(pm).padStart(2, "0")}-01`;
}
export function shiftMonthStart(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}
export function statementMonthLabel(month: string, lang: string): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  return new Intl.DateTimeFormat(lang === "es" ? "es-US" : "en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
}

/** Any included invoice without a known balance (or a missing one) makes the total untrustworthy. */
export function unknownBalance(s: StatementDetail): boolean {
  if (s.amountDueCents == null) return true;
  return s.invoices.some((i) => i.included && (i.missing || i.balanceCents == null || !i.pdfReady));
}
export type StatementState = "needs_check" | "ready" | "sent" | "paid";
export function statementState(s: StatementDetail): StatementState {
  if (s.status === "sent") return s.displayStatus === "paid" && !unknownBalance(s) ? "paid" : "sent";
  if (unknownBalance(s)) return "needs_check";
  return s.displayStatus === "paid" ? "paid" : "ready";
}
export function canSendStatement(s: StatementDetail): boolean {
  return !s.locked && s.status === "draft" && !unknownBalance(s) && s.invoices.some((i) => i.included);
}

type T = (key: string, opts?: Record<string, unknown>) => string;
/** Server message when supplied ({error, message}); otherwise a plain wording by code/status. */
export function statementErrorMessage(error: unknown, t: T): string {
  const { status, code } = parseInvoiceError(error);
  if (error instanceof Error) {
    const m = /^\d{3}: ([\s\S]*)$/.exec(error.message);
    if (m) { try { const b = JSON.parse(m[1]);
      if (typeof b?.invoiceNumber === "string" && b.invoiceNumber) return t("statements.errors.invoicePdf", { number: b.invoiceNumber });
      if (typeof b?.message === "string" && b.message.trim()) return b.message; } catch { /* plain */ } }
  }
  if (code === "INVOICE_CENTER_DISABLED") return t("statements.errors.disabled");
  if (code === "STATEMENT_LOCKED") return t("statements.errors.locked");
  if (code === "STATEMENT_MAILBOX_UNAVAILABLE") return t("statements.errors.mailbox");
  if (code === "STATEMENT_EMAIL_DELIVERY_UNCERTAIN" || code === "STATEMENT_EMAIL_RECEIPT_FAILED") return t("statements.errors.uncertain");
  if (code === "STATEMENT_EMAIL_FAILED") return t("statements.errors.failed");
  if (code === "STATEMENT_QBO_BINDING_CHANGED") return t("statements.errors.binding");
  if (status === 409) return t("statements.errors.conflict");
  if (status === 403) return t("statements.errors.forbidden");
  if (status === 404) return t("statements.errors.notFound");
  if (status === 400) return t("statements.errors.invalid");
  if (status === 502 || status === 503 || status === 504) return t("statements.errors.qbo");
  return t("statements.errors.generic");
}

export function useStatementList(c: string, u: string) {
  return useQuery<StatementDetail[]>({
    queryKey: statementKeys.list(c, u), queryFn: ({ signal }) => invoiceGet(STATEMENTS_API, c, signal),
    enabled: !!c && !!u, staleTime: 10_000, refetchOnMount: "always",
  });
}
export function useStatementCustomers(c: string, u: string, enabled = true) {
  return useQuery<{ id: string; name: string }[]>({
    queryKey: statementKeys.customers(c, u), queryFn: ({ signal }) => invoiceGet(`${STATEMENTS_API}/customers`, c, signal),
    enabled: enabled && !!c && !!u, staleTime: 30_000,
  });
}
export function useStatement(c: string, u: string, id: string) {
  return useQuery<StatementDetail>({
    queryKey: statementKeys.detail(c, u, id), queryFn: ({ signal }) => invoiceGet(statementApi(id), c, signal),
    enabled: !!c && !!u && !!id, staleTime: 5_000, refetchOnMount: "always",
  });
}
export function storeStatement(c: string, u: string, s: StatementDetail) {
  queryClient.setQueryData(statementKeys.detail(c, u, s.id), s);
  queryClient.setQueryData<StatementDetail[]>(statementKeys.list(c, u), (old) =>
    old ? (old.some((x) => x.id === s.id) ? old.map((x) => (x.id === s.id ? s : x)) : [s, ...old]) : old);
  void queryClient.invalidateQueries({ queryKey: statementKeys.list(c, u) });
}

export const statementRequests = {
  create: (c: string, body: { customerId: string; month: string }) => invoiceSend<StatementDetail>("POST", STATEMENTS_API, c, body),
  select: (c: string, id: string, itemId: string, included: boolean) =>
    invoiceSend<StatementDetail>("PATCH", statementApi(id, `/items/${encodeURIComponent(itemId)}`), c, { included }),
  refresh: (c: string, id: string) => invoiceSend<StatementDetail>("POST", statementApi(id, "/refresh"), c, {}),
  emailPreview: (c: string, id: string, body: { subject?: string; note?: string }) =>
    invoiceSend<StatementEmailPreview>("POST", statementApi(id, "/email-preview"), c, body),
  send: (c: string, id: string, body: { to: string[]; subject?: string; note?: string }) =>
    invoiceSend<StatementDetail>("POST", statementApi(id, "/send"), c, body),
  setting: (c: string, customerId: string) => invoiceGet<{ enabled: boolean }>(`${STATEMENTS_API}/customer/${encodeURIComponent(customerId)}/setting`, c),
  saveSetting: (c: string, customerId: string, enabled: boolean) =>
    invoiceSend<{ enabled: boolean }>("PATCH", `${STATEMENTS_API}/customer/${encodeURIComponent(customerId)}/setting`, c, { enabled }),
};
