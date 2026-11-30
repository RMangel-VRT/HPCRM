import { describe, expect, it } from "vitest";
import { RFP_LADDER_STEPS, rfpLadderModel } from "./rfpLadder";

const KEYS = ["new", "reviewing", "waiting_info", "site_visit", "proposal_draft", "proposal_sent", "awarded", "onboarding", "closed_won", "closed_lost"];
const statuses = KEYS.map(k => ({ id: `s-${k}`, statusKey: k }));
const hop = (from: string | null, to: string, at: string) => ({ fromStatusId: from ? `s-${from}` : null, toStatusId: `s-${to}`, createdAt: at });
const path = (...keys: string[]) => keys.map((k, i) => hop(i ? keys[i - 1] : null, k, `2026-11-${String(i + 1).padStart(2, "0")}T12:00:00Z`));
const base = { statuses, daysInStep: 4, onboardingDone: 0, onboardingTotal: 4 };
const states = (m: ReturnType<typeof rfpLadderModel>) => m.steps.map(s => `${s.key}:${s.state}`);

describe("rfpLadderModel", () => {
  it("normal path: done before, current with days, upcoming after", () => {
    const m = rfpLadderModel({ ...base, currentKey: "proposal_draft", history: path("new", "reviewing", "site_visit", "proposal_draft") });
    expect(m.steps.map(s => s.key)).toEqual([...RFP_LADDER_STEPS]);
    expect(states(m).slice(0, 5)).toEqual(["new:done", "reviewing:done", "site_visit:done", "proposal_draft:current", "proposal_sent:upcoming"]);
    expect(m.steps[3].sub).toEqual({ key: "rfpLadder.sub.days", params: { count: 4 } });
    expect(m.steps[3].waiting).toBe(false);
    expect(m.caption).toEqual({ key: "rfpLadder.caption.step", params: { n: 4, total: 8 } });
  });
  it("waiting on info sits on the Reviewing dot, dashed, with its sub-label", () => {
    const m = rfpLadderModel({ ...base, currentKey: "waiting_info", history: path("new", "reviewing", "waiting_info") });
    expect(m.steps).toHaveLength(8);
    expect(m.steps[1]).toMatchObject({ key: "reviewing", state: "current", waiting: true, sub: { key: "rfpLadder.sub.waitingInfo" } });
    expect(m.caption.params).toEqual({ n: 2, total: 8 });
  });
  it("skipped walk: past site_visit without entering it shows a dashed skipped dot", () => {
    const m = rfpLadderModel({ ...base, currentKey: "proposal_sent", history: path("new", "reviewing", "proposal_draft", "proposal_sent") });
    expect(m.steps[2]).toMatchObject({ key: "site_visit", state: "skipped", sub: { key: "rfpLadder.sub.skipped" } });
    expect(m.steps[4]).toMatchObject({ state: "current", waiting: true });
  });
  it("lost from Submitted stops at Submitted and ends with a Lost dot", () => {
    const m = rfpLadderModel({ ...base, currentKey: "closed_lost", history: path("new", "reviewing", "site_visit", "proposal_draft", "proposal_sent", "closed_lost") });
    expect(states(m)).toEqual(["new:done", "reviewing:done", "site_visit:done", "proposal_draft:done", "proposal_sent:done", "closed_lost:lost"]);
    expect(m.caption.key).toBe("rfpLadder.caption.lost");
    expect(m.currentIndex).toBeNull();
  });
  it("lost from waiting on info stops at Reviewing", () => {
    const m = rfpLadderModel({ ...base, currentKey: "closed_lost", history: path("new", "reviewing", "waiting_info", "closed_lost") });
    expect(states(m)).toEqual(["new:done", "reviewing:done", "closed_lost:lost"]);
  });
  it("won: every step done, caption Complete", () => {
    const m = rfpLadderModel({ ...base, currentKey: "closed_won", history: path("new", "reviewing", "site_visit", "proposal_draft", "proposal_sent", "awarded", "onboarding", "closed_won") });
    expect(m.steps.every(s => s.state === "done")).toBe(true);
    expect(m.caption.key).toBe("rfpLadder.caption.complete");
  });
  it("onboarding shows done of total on the current dot", () => {
    const m = rfpLadderModel({ ...base, onboardingDone: 3, currentKey: "onboarding", history: path("new", "reviewing", "site_visit", "proposal_draft", "proposal_sent", "awarded", "onboarding") });
    expect(m.steps[6]).toMatchObject({ state: "current", waiting: false, sub: { key: "rfpLadder.sub.onboarding", params: { done: 3, total: 4 } } });
    expect(m.caption.params).toEqual({ n: 7, total: 8 });
  });
});
