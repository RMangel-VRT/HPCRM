import { logger } from "../lib/logger";

/** Persisted/logged QuickBooks diagnostic summaries never exceed this length. */
export const QBO_SUMMARY_MAX = 1000;
const FIELD_MAX = 300;

export interface QboFault { code: string | null; message: string | null; detail: string | null; element: string | null }
export type QboDiagnosticKind = "reply" | "invalid_json" | "unexpected_reply" | "timeout" | "network" | "request_error";
export interface QboDiagnostic {
  step: string;
  kind: QboDiagnosticKind;
  /** HTTP status, or null when no reply was received. */
  status: number | null;
  /** Intuit tracking ID from the `intuit_tid` response header, when provided. */
  tid: string | null;
  faults: QboFault[];
  /** Bounded, plain-text, single-line summary safe to persist and display. */
  summary: string;
}

/** Plain single-line text: control characters become spaces, then bounded. */
function clean(value: unknown, max = FIELD_MAX): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
export function capQboText(text: string, max = QBO_SUMMARY_MAX): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Reads both `Fault.Error` and the lowercase `fault.error` shapes Intuit returns. */
export function qboFaults(body: unknown): QboFault[] {
  if (!body || typeof body !== "object") return [];
  const raw = body as Record<string, any>;
  const errors = raw.Fault?.Error ?? raw.Fault?.error ?? raw.fault?.error ?? raw.fault?.Error;
  if (!Array.isArray(errors)) return [];
  return errors.filter(e => e && typeof e === "object").map((e: Record<string, unknown>) => ({
    code: clean(e.code ?? e.Code, 40),
    message: clean(e.Message ?? e.message),
    detail: clean(e.Detail ?? e.detail),
    element: clean(e.element ?? e.Element, 120),
  }));
}
function hasFault(body: unknown) {
  return !!body && typeof body === "object" && ("Fault" in body || "fault" in body);
}
function formatFault(f: QboFault) {
  const head = [f.code, f.message].filter(Boolean).join(" ") || "error";
  return `${head}${f.detail ? ` — ${f.detail}` : ""}${f.element ? ` (field ${f.element})` : ""}`;
}
function tidText(tid: string | null) { return tid ? `tid ${tid}` : "tid not provided"; }

/**
 * Summarizes a QuickBooks reply. Pass `body` as `undefined` when the reply
 * body could not be parsed as JSON.
 * Format: `QuickBooks {step} failed ({status}, tid X): {code} {Message} — {Detail}`,
 * with multiple errors joined by "; ".
 */
export function qboFaultSummary(response: { status: number; headers: Headers | { get(name: string): string | null } },
  body: unknown, step: string): QboDiagnostic {
  const tid = clean(response.headers.get("intuit_tid"), 80);
  const status = response.status;
  const prefix = `QuickBooks ${clean(step, 40) ?? "request"} failed (${status}, ${tidText(tid)})`;
  if (body === undefined)
    return { step, kind: "invalid_json", status, tid, faults: [], summary: capQboText(`${prefix}: reply was not valid JSON`) };
  const faults = qboFaults(body);
  const text = faults.length ? faults.map(formatFault).join("; ")
    : hasFault(body) ? "fault reply with no error details" : "no error details in reply";
  return { step, kind: "reply", status, tid, faults, summary: capQboText(`${prefix}: ${text}`) };
}

/** A reply that parsed and was not a fault, but lacked the expected data. */
export function qboUnexpectedReply(reply: { status: number; tid: string | null }, step: string, what = "the expected invoice data"): QboDiagnostic {
  return { step, kind: "unexpected_reply", status: reply.status, tid: reply.tid, faults: [],
    summary: capQboText(`QuickBooks ${clean(step, 40) ?? "request"} failed (${reply.status}, ${tidText(reply.tid)}): reply did not contain ${what}`) };
}

/** Summarizes a request that produced no usable reply: timeout, network failure, or a local request error. */
export function qboNoReplySummary(error: unknown, step: string): QboDiagnostic {
  const e = (error && typeof error === "object" ? error : {}) as { name?: unknown; message?: unknown; cause?: { code?: unknown } };
  const message = clean(e.message ?? (typeof error === "string" ? error : null)) ?? "unknown error";
  const label = clean(step, 40) ?? "request";
  if (e.name === "AbortError" || e.name === "TimeoutError" || /timed out/i.test(message))
    return { step, kind: "timeout", status: null, tid: null, faults: [],
      summary: capQboText(`QuickBooks ${label} failed (timeout, tid not provided): no reply received before the deadline`) };
  const causeCode = clean(e.cause?.code, 40);
  if (causeCode || (e.name === "TypeError" && /fetch failed/i.test(message)))
    return { step, kind: "network", status: null, tid: null, faults: [],
      summary: capQboText(`QuickBooks ${label} failed (network error, tid not provided): ${message}${causeCode ? ` (${causeCode})` : ""}`) };
  return { step, kind: "request_error", status: null, tid: null, faults: [],
    summary: capQboText(`QuickBooks ${label} failed (no reply, tid not provided): ${message}`) };
}

/**
 * Reads a QuickBooks JSON reply once. `diagnostic` is set when the reply is
 * non-OK, not valid JSON, or carries a fault; `parseError` preserves the
 * original JSON error so callers can rethrow the same type as `response.json()`.
 */
export async function readQboReply(response: Response, step: string) {
  const text = await response.text();
  let body: unknown, parseError: unknown = null;
  try { body = JSON.parse(text); } catch (error) { parseError = error; body = undefined; }
  const diagnostic = !response.ok || parseError || hasFault(body) ? qboFaultSummary(response, body, step) : null;
  return { body, parseError, diagnostic, status: response.status, tid: clean(response.headers.get("intuit_tid"), 80) };
}

/** Structured warning. Callers pass identifiers only — never request bodies, tokens or headers. */
export function logQboDiagnostic(context: Record<string, unknown>, diagnostic: QboDiagnostic) {
  logger.warn({ ...context, step: diagnostic.step, kind: diagnostic.kind, status: diagnostic.status,
    tid: diagnostic.tid, faults: diagnostic.faults, summary: diagnostic.summary }, "QuickBooks request failed");
}
