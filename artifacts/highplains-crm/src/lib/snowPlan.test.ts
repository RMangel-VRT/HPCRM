import { describe, expect, it } from "vitest";
import { cardMethods, wholeCardMethods, draftProblem, draftsFromProperty, moveStop, needsPayload, methodsForTeam, wholeCardPayload, triggerLabel, passesIssue } from "./snowPlan";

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
  it("groups team-specific notes and IDs under shared triggers; validates duplicates and blanks", () => {
    const d = draftsFromProperty({ needs: [need("plow", { id: "a", teamId: "one", scopeNote: "front", triggerOverrideInches: 3, overrideReason: "Hill" }),
      need("plow", { id: "b", teamId: "two", scopeNote: "back", triggerOverrideInches: 3, overrideReason: "Hill" })] });
    expect(d.plow.teams).toEqual([{ needId: "a", teamId: "one", note: "front" }, { needId: "b", teamId: "two", note: "back" }]);
    expect(needsPayload(d, c).needs.map(n => [n.teamId, n.scopeNote, n.triggerOverrideInches, n.overrideReason]))
      .toEqual([["one", "front", 3, "Hill"], ["two", "back", 3, "Hill"]]);
    d.plow.teams[1].teamId = "one";
    expect(draftProblem(d, c)?.key).toBe("snow.plan.drawer.duplicateTeam");
    d.plow.teams[1].teamId = "";
    expect(draftProblem(d, c)?.key).toBe("snow.plan.drawer.emptyTeam");
    d.plow.teams = [];
    expect(needsPayload(d, c).needs[0].teamId).toBeNull();
  });
  it("moves only carried IDs, skips destination-owned methods and preserves all other facts", () => {
    const p = { needs: [
      need("plow", { id: "a", teamId: "source", validTeam: true, scopeNote: "front" }),
      need("plow", { id: "b", teamId: "dest", validTeam: true, scopeNote: "back" }),
      need("hand", { id: "c", teamId: "source", validTeam: true }),
      need("skid", { id: "d", teamId: null }),
      need("hand", { id: "e", teamId: "other", validTeam: true }),
    ] };
    expect(cardMethods(p, "source")).toEqual(["c", "a"]);
    expect(cardMethods(p, "queue")).toEqual(["d"]);
    const ids = wholeCardMethods(p, { id: "dest", methods: ["plow", "hand", "skid"] }, "source");
    expect(ids).toEqual(["c"]);
    expect(wholeCardPayload(p, ids, "dest").needs).toEqual([
      { method: "hand", teamId: "dest", triggerOverrideInches: null, overrideReason: null, scopeNote: null },
      { method: "hand", teamId: "other", triggerOverrideInches: null, overrideReason: null, scopeNote: null },
      { method: "plow", teamId: "source", triggerOverrideInches: null, overrideReason: null, scopeNote: "front" },
      { method: "plow", teamId: "dest", triggerOverrideInches: null, overrideReason: null, scopeNote: "back" },
      { method: "skid", teamId: null, triggerOverrideInches: null, overrideReason: null, scopeNote: null },
    ]);
  });
});
