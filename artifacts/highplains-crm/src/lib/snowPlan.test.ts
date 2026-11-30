import { describe, expect, it } from "vitest";
import { draftProblem, draftsFromProperty, moveStop, needsPayload, methodsForTeam, wholeCardPayload, triggerLabel, passesIssue } from "./snowPlan";

const c = { snowWalksInches: 2, snowDrivesInches: 4 };
const need = (method: any, extra: any = {}) => ({ id: method, method, teamId: null, triggerOverrideInches: null, overrideReason: null, scopeNote: null, effectiveTrigger: null, validTeam: false, ...extra });

describe("snow plan helpers", () => {
  it("moves a stop within the exact full set, keeping hidden ids", () => {
    expect(moveStop(["a", "b", "hidden", "c"], "c", "a")).toEqual(["c", "a", "b", "hidden"]);
    expect(moveStop(["a", "b"], "a", null)).toEqual(["b", "a"]);
    expect(moveStop(["a"], "x", null)).toEqual(["a"]);
  });
  it("override needs a reason; equal to contract is no override; clearing returns to contract", () => {
    const d = draftsFromProperty({ needs: [need("hand"), need("plow")] as any });
    d.hand.trigger = "3";
    expect(draftProblem(d, c)?.key).toBe("snow.plan.drawer.reasonRequired");
    d.hand.reason = "Steep steps";
    expect(draftProblem(d, c)).toBeNull();
    expect(needsPayload(d, c).needs[0]).toMatchObject({ method: "hand", triggerOverrideInches: 3, overrideReason: "Steep steps" });
    d.hand.trigger = "2";
    expect(needsPayload(d, c).needs[0]).toMatchObject({ triggerOverrideInches: null, overrideReason: null });
    d.plow.trigger = "abc";
    expect(draftProblem(d, c)?.key).toBe("snow.plan.drawer.badTrigger");
  });
  it("whole card moves only methods the team runs, else all for the server 409", () => {
    expect(methodsForTeam(["hand", "plow"], { methods: ["plow"] } as any)).toEqual(["plow"]);
    expect(methodsForTeam(["hand"], { methods: ["plow"] } as any)).toEqual(["hand"]);
    const body = wholeCardPayload({ needs: [need("plow"), need("hand", { teamId: "x" })] as any }, ["plow"], "t1");
    expect(body.needs.map(n => [n.method, n.teamId])).toEqual([["hand", "x"], ["plow", "t1"]]);
  });
  it("labels and filters", () => {
    expect(triggerLabel(0, { any: "Any", unknown: "?" })).toBe("Any");
    expect(triggerLabel(null, { any: "Any", unknown: "?" })).toBe("?");
    expect(passesIssue({ issues: [{ code: "map", reason: null }] }, "map")).toBe(true);
    expect(passesIssue({ issues: [] }, "trig")).toBe(false);
  });
});
