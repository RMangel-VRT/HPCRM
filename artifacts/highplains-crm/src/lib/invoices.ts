import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { companyHeaders } from "@/lib/hardscapeCatalog";
import type {
  InvoiceCategory, InvoiceDetailDto, InvoiceEventDto, InvoiceListItemDto, InvoicePrefix, InvoiceReadinessProblem,
} from "@shared/schema";
import type { RatePreviewRow } from "@/lib/estimateSettings";

export const INVOICES_API = "/api/invoices";
export const INVOICING_BASE = "/dashboard/invoicing";
export const INVOICING_DRAFTS_PATH = `${INVOICING_BASE}/drafts`;
export const INVOICING_IN_QBO_PATH = `${INVOICING_BASE}/in-quickbooks`;
export const INVOICING_PAID_PATH = `${INVOICING_BASE}/paid`;
export const INVOICING_QBO_REVIEW_PATH = `${INVOICING_BASE}/quickbooks-review`;
export const QBO_ITEMS_SETTINGS_PATH = "/dashboard/estimates/settings/quickbooks";
export const QBO_CUSTOMERS_PATH = "/dashboard/settings/qbo-customers";
export const MONTHLY_RUN_API = `${INVOICES_API}/runs/monthly`;
export const INVOICING_MONTHLY_RUN_PATH = `${INVOICING_BASE}/runs/monthly`;
export const INVOICING_REVENUE_BY_TRADE_PATH = `${INVOICING_BASE}/reports/revenue-by-trade`;
export const INVOICING_TIE_OUT_PATH = `${INVOICING_BASE}/reports/tie-out`;
/** Contract billing item keys for the QuickBooks setup card; estimates keep their six UMBRELLA_KEYS. */
import { CONTRACT_ITEM_KEYS, LABOR_POSTING_KEYS, type ContractItemKey } from "@shared/estimateSetup";
export { CONTRACT_ITEM_KEYS, type ContractItemKey };
export const isContractItemKey = (k: string): k is ContractItemKey => (CONTRACT_ITEM_KEYS as readonly string[]).includes(k);
/** First day of next month in Colorado time, as YYYY-MM-01. */
export function nextMonthStart(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", year: "numeric", month: "numeric" }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === "year")?.value); const m = Number(parts.find((p) => p.type === "month")?.value);
  const ny = m === 12 ? y + 1 : y; const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, "0")}-01`;
}
export const monthlyRunKeys = {
  run: (companyId: string, userId: string, month: string) => [INVOICES_API, companyId, userId, "monthly-run", month] as const,
  reminder: (companyId: string, userId: string) => [INVOICES_API, companyId, userId, "monthly-reminder"] as const,
  unbilled: (companyId: string, userId: string) => [INVOICES_API, companyId, userId, "monthly-unbilled"] as const,
};
export const invoiceEditorPath = (id: string) => `${INVOICING_BASE}/invoices/${encodeURIComponent(id)}`;
export const isInvoicingPage = (location: string) => location === INVOICING_BASE || location.startsWith(`${INVOICING_BASE}/`);

export const LABOR_CATEGORIES: readonly InvoiceCategory[] = LABOR_POSTING_KEYS;

/** Labor-rate menu shape returned by GET /:id/labor-rates (previewEstimateRates). */
export interface InvoiceLaborRates {
  items: RatePreviewRow[];
  governingContexts?: { line: string; termId: string | null; seasonLabel: string | null }[];
}

// Query keys always carry company and user so a switch never reuses another tenant's cache.
export const invoiceKeys = {
  all: (companyId: string, userId: string) => [INVOICES_API, companyId, userId] as const,
  feature: (companyId: string, userId: string) => [INVOICES_API, companyId, userId, "feature"] as const,
  list: (companyId: string, userId: string) => [INVOICES_API, companyId, userId, "list"] as const,
  detail: (companyId: string, userId: string, id: string) => [INVOICES_API, companyId, userId, "detail", id] as const,
  events: (companyId: string, userId: string, id: string) => [INVOICES_API, companyId, userId, "events", id] as const,
  photos: (companyId: string, userId: string, id: string) => [INVOICES_API, companyId, userId, "photos", id] as const,
  laborRates: (companyId: string, userId: string, id: string) => [INVOICES_API, companyId, userId, "labor-rates", id] as const,
};

/** Any INVOICE_CENTER_DISABLED answer flips that company's cached flag off: the hub falls back and the editor leaves. */
export function markInvoiceCenterDisabled(companyId: string) {
  queryClient.setQueriesData<{ enabled: boolean }>(
    { predicate: (q) => q.queryKey[0] === INVOICES_API && q.queryKey[1] === companyId && q.queryKey[3] === "feature" },
    { enabled: false },
  );
}
export function noteInvoiceError(error: unknown, companyId: string) {
  if (parseInvoiceError(error).code === "INVOICE_CENTER_DISABLED") markInvoiceCenterDisabled(companyId);
}
export async function invoiceGet<T>(url: string, companyId: string, signal?: AbortSignal): Promise<T> {
  try {
    const res = await apiRequest("GET", url, undefined, { headers: companyHeaders(companyId), signal });
    return await (res.json() as Promise<T>);
  } catch (error) { noteInvoiceError(error, companyId); throw error; }
}
export async function invoiceSend<T>(method: "POST" | "PATCH" | "PUT" | "DELETE", url: string, companyId: string, body?: unknown): Promise<T> {
  try {
    const res = await apiRequest(method, url, body, { headers: companyHeaders(companyId) });
    return await (res.json() as Promise<T>);
  } catch (error) { noteInvoiceError(error, companyId); throw error; }
}

/** Reads the flag. Loading or failing both count as off, so today's page is the fallback. */
export function useInvoiceCenterFeature(companyId: string | null | undefined, userId: string | null | undefined, enabled = true) {
  const q = useQuery<{ enabled: boolean }>({
    queryKey: invoiceKeys.feature(companyId ?? "", userId ?? ""),
    queryFn: ({ signal }) => invoiceGet(`${INVOICES_API}/feature`, companyId ?? "", signal),
    enabled: enabled && !!companyId && !!userId,
    staleTime: 30_000,
    refetchOnMount: true,
  });
  return { enabled: q.data?.enabled === true, settled: !q.isLoading };
}

export function useInvoiceList(companyId: string, userId: string, enabled = true, poll = false) {
  return useQuery<InvoiceListItemDto[]>({
    queryKey: invoiceKeys.list(companyId, userId),
    queryFn: ({ signal }) => invoiceGet(INVOICES_API, companyId, signal),
    enabled: enabled && !!companyId,
    refetchInterval: poll && enabled ? 60_000 : false,
    staleTime: 15_000,
    refetchOnMount: true,
  });
}

/** Mirror of the latest captured company so async completions can detect a switch. */
export function useCompanyGuard(companyId: string) {
  const ref = useRef(companyId);
  const mounted = useRef(true);
  useEffect(() => { ref.current = companyId; }, [companyId]);
  // Views are keyed by company, so an unmounted view means the company changed: drop its late responses.
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return (captured: string) => mounted.current && ref.current === captured;
}

/** Stores an authoritative detail returned by any mutation, plus list/event refreshes. */
export function storeInvoiceDetail(companyId: string, userId: string, detail: InvoiceDetailDto) {
  queryClient.setQueryData(invoiceKeys.detail(companyId, userId, detail.id), detail);
  // Cancelling or voiding frees payments, and issuing can set the billing start.
  if (detail.status !== "draft") void queryClient.invalidateQueries({ queryKey: monthlyRunKeys.unbilled(companyId, userId) });
  void queryClient.invalidateQueries({ queryKey: [...invoiceKeys.all(companyId, userId), "change-orders"] });
  if (detail.supplementsInvoiceId) void queryClient.invalidateQueries({ queryKey: invoiceKeys.detail(companyId, userId, detail.supplementsInvoiceId) });
  for (const member of detail.revisions ?? []) if (member.id !== detail.id) {
    void queryClient.invalidateQueries({ queryKey: invoiceKeys.detail(companyId, userId, member.id) });
    void queryClient.invalidateQueries({ queryKey: invoiceKeys.events(companyId, userId, member.id) });
  }
  void queryClient.invalidateQueries({ queryKey: invoiceKeys.list(companyId, userId) });
  void queryClient.invalidateQueries({ queryKey: invoiceKeys.events(companyId, userId, detail.id) });
  // The customer may have changed; the rate menu must preview the current customer's contract.
  void queryClient.invalidateQueries({ queryKey: invoiceKeys.laborRates(companyId, userId, detail.id) });
}

export type InvoiceErrorInfo = { status: number | null; code: string | null };
export function parseInvoiceError(error: unknown): InvoiceErrorInfo {
  if (!(error instanceof Error)) return { status: null, code: null };
  const m = /^(\d{3}): ([\s\S]*)$/.exec(error.message);
  if (!m) return { status: null, code: null };
  let code: string | null = null;
  try { const body = JSON.parse(m[2]); code = typeof body?.error === "string" ? body.error : typeof body?.code === "string" ? body.code : null; } catch { /* plain-text body */ }
  return { status: Number(m[1]), code };
}

/** Safe server codes from push, void and issued-PDF calls that have their own plain wording. */
export const PUSH_ERROR_CODES = new Set([
  "DOC_NUMBER_IN_USE", "PUSH_IN_PROGRESS", "NOT_READY", "WARNINGS_NOT_ACKNOWLEDGED", "QBO_NOT_CONNECTED", "QBO_WRITE_OFF",
  "QBO_AUTH", "QBO_VALIDATION", "QBO_UNAVAILABLE", "QBO_ERROR", "CATEGORY_NOT_LINKED", "CUSTOMER_NOT_SYNCED", "CUSTOMER_NOT_LINKED",
  "INVOICE_NOT_ISSUED", "VOID_REQUIRES_ADMIN", "PDF_RENDER_FAILED", "PDF_NOT_READY", "REASON_REQUIRED",
  "QBO_OUTCOME_UNKNOWN", "PUSH_RECOVERY_REQUIRED", "QBO_REQUEST_FAILED", "QBO_INVALID_RESPONSE", "QBO_COMPANY_CHANGED", "QBO_ISSUANCE_NOT_VERIFIED",
  "QBO_SANDBOX_REQUIRED", "QBO_STALE_OBJECT", "ADMIN_REQUIRED", "ISSUED_PDF_NOT_FOUND",
  "INVOICE_NOT_DRIFTED", "OFFICE_REQUIRED",
]);
/** Error text for a persisted lastPushError: known codes translate, anything else uses the generic push failure. */
export function pushErrorText(err: { code: string; message: string }, t: (key: string, opts?: Record<string, unknown>) => string): string {
  return PUSH_ERROR_CODES.has(err.code) ? t(`invoiceCenter.errors.push.${err.code}`) : t("invoiceCenter.errors.push.QBO_ERROR");
}

/** Server sentences that predate QuickBooks diagnostics; they add nothing beyond the translated text. */
const LEGACY_PUSH_MESSAGES = [
  "QuickBooks may have received this invoice. Retry to look up the existing invoice; do not create another.",
  "QuickBooks could not complete this operation. Check the invoice readiness and retry.",
  "QuickBooks operation failed",
];
/** QuickBooks' own reason for a persisted push failure, or null when only a generic sentence was stored. */
export function pushErrorDetail(err: { message?: string | null }): string | null {
  let text = (err.message ?? "").trim();
  for (const legacy of LEGACY_PUSH_MESSAGES) if (text.startsWith(legacy)) text = text.slice(legacy.length).trim();
  return text || null;
}

type T = (key: string, opts?: Record<string, unknown>) => string;
/** Safe send-email codes with their own wording (definitive ones release; uncertain/receipt ones block a duplicate). */
export const SEND_ERROR_CODES = new Set([
  "INVOICE_EMAIL_MAILBOX_UNAVAILABLE", "INVOICE_EMAIL_IN_PROGRESS", "INVOICE_EMAIL_DELIVERY_UNCERTAIN", "INVOICE_EMAIL_RECEIPT_FAILED",
  "INVOICE_EMAIL_FAILED", "INVOICE_EMAIL_TOO_LARGE", "INVOICE_EMAIL_MIRROR_MISSING",
]);
/** Plain-English message for any invoice request failure. */
export function invoiceErrorMessage(error: unknown, t: T, prefix?: InvoicePrefix): string {
  const { status, code } = parseInvoiceError(error);
  if (code === "BEFORE_BILLING_START") return t("invoiceCenter.errors.beforeBillingStart");
  if (code === "INVOICE_PAID") return t("invoiceRevisions.paid");
  if (code === "REVISION_IN_PROGRESS" || code === "REVISION_IDENTITY_LOCKED") return t(`invoiceRevisions.${code}`);
  if (code === "INVOICE_NOT_DRAFT") return t("invoiceCenter.errors.notDraft");
  if (code === "PREFIX_CATEGORY_MISMATCH") return t("invoiceCenter.errors.prefixMismatch", { type: prefix ? t(`invoiceCenter.typeShort.${prefix}`) : "" });
  if (code === "SOURCE_LINE_REQUIRED") return t("invoiceCenter.ic8.sourceLineKept");
  if (code === "RATE_NOT_FOUND") return t("invoiceCenter.errors.rateNotFound");
  if (code === "INVOICE_CENTER_DISABLED") return t("invoiceCenter.errors.disabled");
  if (code === "CUSTOMER_NOT_FOUND") return t("invoiceCenter.errors.customerNotFound");
  if (code === "CUSTOMER_CHANGE_REQUIRES_EMPTY_INVOICE") return t("invoiceCenter.errors.customerLocked");
  if (code === "LEGACY_INVOICE_ALREADY_FINAL") return t("invoiceCenter.legacyMove.alreadyFinal");
  if (code === "PARENT_HAS_LIVE_INVOICE") return t("invoiceCenter.legacyMove.parentHasInvoice");
  if (code && SEND_ERROR_CODES.has(code)) return t(`invoiceCenter.errors.send.${code}`);
  if (code && PUSH_ERROR_CODES.has(code)) return t(`invoiceCenter.errors.push.${code}`);
  if (status === 409) return t("invoiceCenter.errors.conflict");
  if (status === 502 || status === 503 || status === 504) return t("invoiceCenter.errors.qboUnavailable");
  if (status === 422) return t("invoiceCenter.errors.tooLarge");
  if (status === 404) return t("invoiceCenter.errors.notFound");
  if (status === 403) return t("invoiceCenter.errors.forbidden");
  if (status === 400) return t("invoiceCenter.errors.invalid");
  return t("invoiceCenter.errors.generic");
}
export const isFeatureDisabledError = (error: unknown) => parseInvoiceError(error).code === "INVOICE_CENTER_DISABLED";

/** Exact dollars → cents with no float math. Blank → null; invalid → undefined. */
export function dollarsToCents(input: string): number | null | undefined {
  const s = input.trim().replace(/^\$/, "").replace(/,/g, "");
  if (s === "") return null;
  const m = /^(\d{1,8})(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return undefined;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}
export function centsToInput(cents: number | null): string {
  if (cents == null) return "";
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}
/** Quantity is sent exactly as typed (the server validates up to two decimals). */
export function normalizeQty(input: string): string | null | undefined {
  const s = input.trim();
  if (s === "") return null;
  return /^\d{1,10}(\.\d{1,2})?$/.test(s) && Number(s) > 0 ? s : undefined;
}
export function displayQty(q: string | null): string {
  if (q == null) return "";
  return q.replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

const denverDateTime = (lang: string) => new Intl.DateTimeFormat(lang === "es" ? "es-US" : "en-US", {
  timeZone: "America/Denver", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});
const denverDate = (lang: string) => new Intl.DateTimeFormat(lang === "es" ? "es-US" : "en-US", {
  timeZone: "America/Denver", month: "short", day: "numeric", year: "numeric",
});
/** Colorado time: "Nov 24, 3:10 PM". */
export function formatDenver(iso: string | null | undefined, lang: string, withTime = true): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return (withTime ? denverDateTime(lang) : denverDate(lang)).format(d);
}

/** Status pill copy: "Ready to push", or the first blocking problem. */
export function firstProblemKey(problems: InvoiceReadinessProblem[]): string | null {
  const p = problems[0];
  if (!p) return null;
  return `invoiceCenter.problemShort.${p.code}`;
}

export interface MoveLegacyInvoiceResult {
  invoice: InvoiceDetailDto;
  invoiceNumber: string;
  legacyTicketId: string;
  parentTicketId: string | null;
}

export function moveLegacyInvoiceToCenter(companyId: string, ticketId: string): Promise<MoveLegacyInvoiceResult> {
  return invoiceSend<MoveLegacyInvoiceResult>("POST", `/api/tickets/${encodeURIComponent(ticketId)}/move-to-invoice-center`, companyId, {});
}

export type { InvoiceDetailDto, InvoiceEventDto, InvoiceListItemDto };
