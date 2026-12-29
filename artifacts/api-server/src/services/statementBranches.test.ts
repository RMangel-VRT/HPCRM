import { describe, expect, it } from "vitest";
import { branchCode, statementBranches, sumCents, type BranchInput } from "./statementBranches";
import { buildStatementInput, statementSendInput } from "@workspace/db/statement-contracts";

const fixture = (extra: Partial<BranchInput> = {}): BranchInput => ({ prefix: "MA", totalCents: 10000,
  workLocation: "", branchCustomerName: "", lines: [{ description: "FB58 - maintenance", amountCents: 10000 }], ...extra });
describe("statement display-only branch projection", () => {
  it.each(["FB02", "FB1B", "FB0E", "FB2F", "FB4A", "fb58"])("reads the two-character code %s", code => {
    expect(branchCode(`PNC - ${code} - Branch`)).toBe(code.toUpperCase());
    expect(branchCode(`${code} grounds`, true)).toBe(code.toUpperCase());
  });
  it.each(["FB58A", "FB5", "FB100", "FBAB", "FB1G"])("rejects %s", code => {
    expect(branchCode(`PNC ${code} site`)).toBeNull();
  });
  it("uses the PR customer name only when the work location has no code", () => {
    const pr = (workLocation: string) => statementBranches([fixture({ prefix: "PR", workLocation, branchCustomerName: "PNC - FB1B - Branch" })]).branches[0].code;
    expect(pr("North lot")).toBe("FB1B");
    expect(pr("PNC FB60")).toBe("FB60");
  });
  it("matches only a leading MA code", () => {
    const result = statementBranches([fixture({ lines: [{ description: "Grounds FB58", amountCents: 10000 }] })]);
    expect(result.unassignedCount).toBe(1); expect(result.branches[0].code).toBe("unassigned");
  });
  it("matches MA codes case insensitively and uses known branch names", () => {
    const result = statementBranches([fixture({ lines: [{ description: "fb58 grounds", amountCents: 10000 }] })], new Map([["FB58", "Tech Center"]]));
    expect(result.branches[0]).toMatchObject({ name: "Tech Center", maintenanceCents: 10000, totalCents: 10000 });
  });
  it("matches an external description before the branch customer fallback", () => {
    const result = statementBranches([fixture({ prefix: "external", branchCustomerName: "PNC - FB59 - Branch",
      lines: [{ description: "Repair FB58 irrigation", amountCents: 4000 }, { description: "Startup", amountCents: 6000 }] })]);
    expect(result.branches.map(b => [b.code, b.irrigationCents])).toEqual([["FB58", 4000], ["FB59", 6000]]);
  });
  it("keeps unmatched external lines counted and visible", () => {
    const result = statementBranches([fixture({ prefix: "external", lines: [{ description: "Repair", amountCents: 10000 }] })]);
    expect(result.unassignedCount).toBe(1); expect(result.branches[0].irrigationCents).toBe(10000);
  });
  it("uses the PR work location rather than project line descriptions", () => {
    const result = statementBranches([fixture({ prefix: "PR", workLocation: "PNC FB60", lines: [{ description: "FB58", amountCents: 10000 }] })]);
    expect(result.branches[0]).toMatchObject({ code: "FB60", projectsCents: 10000 });
  });
  it("omits SN entirely from the branch table", () => {
    expect(statementBranches([fixture({ prefix: "SN" })])).toEqual({ branches: [], unassignedCount: 0 });
  });
  it("leaves tax and discount differences unassigned, never prorating", () => {
    const result = statementBranches([fixture({ totalCents: 9900 })]);
    expect(result.branches).toHaveLength(2);
    expect(result.branches[0].maintenanceCents).toBe(10000);
    expect(result.branches[1]).toMatchObject({ code: "unassigned", totalCents: -100 });
    expect(sumCents(result.branches.map(b => b.totalCents))).toBe(9900);
  });
  it("counts empty invoice lines as unassigned", () => {
    expect(statementBranches([fixture({ lines: [] })]).unassignedCount).toBe(1);
  });
  it("does not accept a partial branch code", () => {
    expect(branchCode("FB58A")).toBeNull(); expect(branchCode("foo FB58 bar")).toBe("FB58");
  });
  it("rejects fractional and overflowing cents", () => {
    expect(() => sumCents([1.5])).toThrow(); expect(() => sumCents([Number.MAX_SAFE_INTEGER, 1])).toThrow();
  });
});
describe("statement boundary contracts", () => {
  it.each(["2026-00", "2026-13", "2026-11-02", "nonsense"])("rejects bad month %s", month => {
    expect(buildStatementInput.safeParse({ customerId: "test", month }).success).toBe(false);
  });
  it("normalizes a month without converting timezones", () => {
    expect(buildStatementInput.parse({ customerId: "test", month: "2026-11" }).month).toBe("2026-11-01");
  });
  it("rejects server-owned fields and injected email headers", () => {
    expect(buildStatementInput.safeParse({ customerId: "test", month: "2026-11", status: "sent" }).success).toBe(false);
    expect(statementSendInput.safeParse({ to: ["owner@example.test"], subject: "test\r\nBcc: wrong@example.test" }).success).toBe(false);
  });
});
