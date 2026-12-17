import { describe, expect, it } from "vitest";
import { resolveDisplayTicketType, typeHueVar, typeHueVarFor } from "./ticketVisuals";

const request = { name: "Estimate Request", typeKey: "estimate_request" };
const approved = ["ready_to_schedule", "scheduled", "work_completed", "ready_for_billing", "invoicing"];

describe("typeHueVarFor (Project Center stage hue)", () => {
  it("shows a new Estimate Request in the Requests hue", () => {
    expect(typeHueVarFor(request, "new")).toBe("var(--tt-request)");
  });

  it.each(["estimating", "proposal_draft", "proposal_sent", "decision_received", "closed_lost", "custom", null, undefined])(
    "keeps the Estimates hue while the request is being priced or has no recognised step (%s)", statusKey => {
      expect(typeHueVarFor(request, statusKey)).toBe("var(--tt-estimate)");
      expect(typeHueVarFor(request, statusKey)).toBe(typeHueVar(request));
    },
  );

  it.each(approved)("shows an approved request as a Project in the Work hue (%s)", statusKey => {
    expect(typeHueVarFor(resolveDisplayTicketType(request, statusKey), statusKey)).toBe("var(--tt-project)");
  });

  it("identifies unkeyed requests by their seeded name, as typeHueVar does", () => {
    expect(typeHueVarFor({ name: "Estimate Request" }, "new")).toBe("var(--tt-request)");
    expect(typeHueVarFor({ name: "Estimate Request", typeKey: "project" }, "new")).toBe("var(--tt-project)");
  });

  it.each([
    ["project", "var(--tt-project)"],
    ["rfp_request", "var(--tt-rfp)"],
    ["task", "var(--tt-extra)"],
    ["invoice", "var(--tt-invoice)"],
    ["todo", "var(--tt-todo)"],
  ])("leaves other types on their own hue at New (%s)", (typeKey, hue) => {
    expect(typeHueVarFor({ name: "Renamed", typeKey }, "new")).toBe(hue);
  });

  it("falls back for missing and custom types", () => {
    expect(typeHueVarFor(null, "new")).toBe("var(--tt-fallback)");
    expect(typeHueVarFor({ name: "Custom", typeKey: null }, "new")).toBe("var(--tt-fallback)");
  });
});
