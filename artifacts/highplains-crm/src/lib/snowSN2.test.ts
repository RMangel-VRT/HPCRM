import { describe, expect, it } from "vitest";
import { displacedLeaderTeams, leaderReplacementsPayload, replacementCandidates, teamEquipmentChoices, apiErrorText, emptySeasonEquipmentDraft, isConflict, seasonEquipmentProblem, shortDateYear, teamAssignments, teamPayload, type SnowTeam } from "@/lib/snow";

describe("SN2 snow helpers", () => {
  it("keeps assigned assets removable after their snow role is cleared without offering unrelated non-snow assets", () => {
    const rows = [{ id: "assigned", snowRole: null }, { id: "unused", snowRole: null }, { id: "plow", snowRole: "plow_truck" }];
    expect(teamEquipmentChoices(rows, ["assigned"]).map(e => e.id)).toEqual(["assigned", "plow"]);
    expect(teamEquipmentChoices(rows, []).map(e => e.id)).toEqual(["plow"]);
  });
  it("team payload includes the leader, drops crew fields for subcontractor teams, orders methods", () => {
    const base = { name: " Banks ", color: "#2f5fd0", leaderPersonId: "p1", subcontractorId: "s1", methods: ["ice_melt", "hand"] as const, personIds: ["p2"], equipmentIds: ["e1"], seasonEquipmentIds: ["x1"] };
    const crew = teamPayload({ ...base, methods: [...base.methods], kind: "crew" });
    expect(crew).toMatchObject({ name: "Banks", leaderPersonId: "p1", subcontractorId: null, personIds: ["p1", "p2"], methods: ["hand", "ice_melt"] });
    const sub = teamPayload({ ...base, methods: [...base.methods], kind: "subcontractor" });
    expect(sub).toMatchObject({ leaderPersonId: null, subcontractorId: "s1", personIds: [], equipmentIds: ["e1"], seasonEquipmentIds: ["x1"] });
  });
  it("maps equipment assignments from the teams projection", () => {
    const team = { id: "t1", name: "A", equipment: [{ equipmentId: "e1", seasonEquipmentId: null }, { equipmentId: null, seasonEquipmentId: "x1" }] } as unknown as SnowTeam;
    const a = teamAssignments([team]);
    expect(a.byEquipment.get("e1")?.id).toBe("t1");
    expect(a.bySeasonEquipment.get("x1")?.id).toBe("t1");
  });
  it("requires a subcontractor for subcontractor season equipment", () => {
    expect(seasonEquipmentProblem({ ...emptySeasonEquipmentDraft(), name: "Plow", snowRole: "plow_truck", ownership: "subcontractor" })).toBe("snow.equip.subRequired");
  });
  it("surfaces server conflict messages", () => {
    const e = new Error('409: {"message":"Cannot leave Banks without a leader"}');
    expect(isConflict(e)).toBe(true);
    expect(apiErrorText(e)).toBe("Cannot leave Banks without a leader");
    expect(shortDateYear("2027-03-31")).toBe("03/31/27");
  });
});

describe("leader replacements", () => {
  const A = { id: "tA", name: "A", color: null, leaderPersonId: "a1" };
  const B = { id: "tB", name: "B", color: null, leaderPersonId: "b1" };
  const E = { id: "tE", name: "E", color: null, leaderPersonId: "e1" };
  const people = [
    { id: "a1", isActive: true, team: A }, { id: "a2", isActive: true, team: A },
    { id: "b1", isActive: true, team: B }, { id: "free", isActive: true, team: null }, { id: "off", isActive: false, team: null },
    { id: "e1", isActive: true, team: E }, { id: "e2", isActive: true, team: E },
  ];
  const draft = { kind: "crew" as const, leaderPersonId: "e2", personIds: ["a1", "b1"] };
  it("finds crews losing their leader, not the edited team", () => {
    expect(displacedLeaderTeams(draft, "tE", people).map(t => t.id)).toEqual(["tA", "tB"]);
    expect(displacedLeaderTeams({ ...draft, personIds: ["a2"] }, "tE", people)).toEqual([]);
    expect(displacedLeaderTeams({ ...draft, kind: "subcontractor" }, "tE", people)).toEqual([]);
  });
  it("offers free/nonleader/edited-team's former leader; excludes target, inactive, other picks, unrelated leaders", () => {
    const ids = replacementCandidates("tA", draft, "tE", people, { tB: "free" }).map(p => p.id);
    expect(ids).toEqual(["a2", "e1"]);
    expect(replacementCandidates("tB", draft, "tE", people, {}).map(p => p.id)).toEqual(["a2", "free", "e1"]);
  });
  it("payload keeps only valid picks for currently affected crews", () => {
    expect(leaderReplacementsPayload(draft, "tE", people, { tA: "a2", tB: "free", tX: "e1" })).toEqual([{ teamId: "tA", personId: "a2" }, { teamId: "tB", personId: "free" }]);
    expect(leaderReplacementsPayload({ ...draft, personIds: ["a1", "a2"] }, "tE", people, { tA: "a2" })).toEqual([]);
    expect(leaderReplacementsPayload({ ...draft, personIds: [] }, "tE", people, { tA: "a2" })).toEqual([]);
    expect(leaderReplacementsPayload({ ...draft, personIds: ["a1"] }, "tE", people, { tA: "free", tB: "free" }))
      .toEqual([{ teamId: "tA", personId: "free" }]);
  });
});
