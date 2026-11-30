import { describe, expect, it, vi } from "vitest";
vi.mock("../lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { logger } from "../lib/logger";
import { logQboDiagnostic, qboFaultSummary, qboFaults, qboNoReplySummary, qboUnexpectedReply, readQboReply, QBO_SUMMARY_MAX } from "./qboDiagnostics";

const reply = (status: number, tid?: string) => ({ status, headers: new Headers(tid ? { intuit_tid: tid } : {}) });

describe("qboFaultSummary", () => {
  it("formats every Fault.Error entry with step, status and tracking ID", () => {
    const d = qboFaultSummary(reply(400, "1-abc"), { Fault: { type: "ValidationFault", Error: [
      { code: "6000", Message: "A business validation error has occurred", Detail: "Invoice amount must be positive", element: "Line" },
      { code: "610", Message: "Object Not Found", Detail: "Something you're trying to use has been made inactive." },
    ] } }, "create");
    expect(d).toMatchObject({ step: "create", kind: "reply", status: 400, tid: "1-abc" });
    expect(d.summary).toBe("QuickBooks create failed (400, tid 1-abc): 6000 A business validation error has occurred — "
      + "Invoice amount must be positive (field Line); 610 Object Not Found — Something you're trying to use has been made inactive.");
    expect(d.faults).toHaveLength(2);
  });
  it("reads the lowercase fault.error shape", () => {
    const d = qboFaultSummary(reply(401), { fault: { error: [{ code: "100", message: "General Authentication Error", detail: "AuthenticationErrorGeneral" }] } }, "lookup");
    expect(d.summary).toBe("QuickBooks lookup failed (401, tid not provided): 100 General Authentication Error — AuthenticationErrorGeneral");
  });
  it("distinguishes invalid JSON, a non-OK reply without details and an empty fault", () => {
    expect(qboFaultSummary(reply(502, "t"), undefined, "read").summary).toBe("QuickBooks read failed (502, tid t): reply was not valid JSON");
    expect(qboFaultSummary(reply(500), {}, "void").summary).toBe("QuickBooks void failed (500, tid not provided): no error details in reply");
    expect(qboFaultSummary(reply(400), { Fault: {} }, "update").summary).toBe("QuickBooks update failed (400, tid not provided): fault reply with no error details");
    expect(qboUnexpectedReply({ status: 200, tid: "t" }, "lookup").summary).toBe("QuickBooks lookup failed (200, tid t): reply did not contain the expected invoice data");
  });
  it("strips control characters and bounds every field and the summary", () => {
    const [fault] = qboFaults({ Fault: { Error: [{ code: "1\n2", Message: "a\u0000b\r\nc", Detail: "d".repeat(2000) }] } });
    expect(fault.code).toBe("1 2"); expect(fault.message).toBe("a b c"); expect(fault.detail!.length).toBe(300);
    const many = { Fault: { Error: Array.from({ length: 20 }, () => ({ code: "1", Detail: "z".repeat(500) })) } };
    const d = qboFaultSummary({ status: 400, headers: { get: () => "x\u0007y" } }, many, "create");
    expect(d.tid).toBe("x y"); expect(d.summary.length).toBe(QBO_SUMMARY_MAX); expect(d.summary.endsWith("…")).toBe(true);
    expect(d.summary).not.toMatch(/[\u0000-\u001f]/);
  });
});

describe("qboNoReplySummary", () => {
  it("distinguishes timeouts, network failures and other request errors", () => {
    expect(qboNoReplySummary(new Error("QuickBooks request timed out after 30 seconds"), "create"))
      .toMatchObject({ kind: "timeout", status: null, tid: null, summary: "QuickBooks create failed (timeout, tid not provided): no reply received before the deadline" });
    expect(qboNoReplySummary(Object.assign(new DOMException("aborted", "AbortError")), "read").kind).toBe("timeout");
    const network = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    expect(qboNoReplySummary(network, "lookup").summary).toBe("QuickBooks lookup failed (network error, tid not provided): fetch failed (ECONNRESET)");
    expect(qboNoReplySummary(new Error("QuickBooks connection changed before invoice request"), "void").summary)
      .toBe("QuickBooks void failed (no reply, tid not provided): QuickBooks connection changed before invoice request");
    expect(qboNoReplySummary("weird", "read").summary).toBe("QuickBooks read failed (no reply, tid not provided): weird");
  });
});

describe("readQboReply / logQboDiagnostic", () => {
  it("returns no diagnostic for a clean OK reply and preserves the JSON parse error", async () => {
    expect((await readQboReply(new Response('{"QueryResponse":{}}'), "read")).diagnostic).toBeNull();
    const bad = await readQboReply(new Response("<html>", { status: 200, headers: { intuit_tid: "t" } }), "read");
    expect(bad.parseError).toBeInstanceOf(SyntaxError);
    expect(bad.diagnostic?.summary).toBe("QuickBooks read failed (200, tid t): reply was not valid JSON");
    const faulted = await readQboReply(new Response('{"Fault":{"Error":[{"code":"5010"}]}}', { status: 200 }), "update");
    expect(faulted.diagnostic?.summary).toBe("QuickBooks update failed (200, tid not provided): 5010");
  });
  it("logs identifiers and diagnostics only", () => {
    const d = qboFaultSummary(reply(400, "t"), { Fault: { Error: [{ code: "6000" }] } }, "payment_check");
    logQboDiagnostic({ companyId: "c1", operation: "payment_check" }, d);
    expect(logger.warn).toHaveBeenCalledWith({ companyId: "c1", operation: "payment_check", step: "payment_check", kind: "reply",
      status: 400, tid: "t", faults: d.faults, summary: d.summary }, "QuickBooks request failed");
  });
});
