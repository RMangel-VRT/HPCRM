/** Pure RFP step-ladder model. Reused by the RFPs list (P2) and the ticket header (P3). */
export const RFP_LADDER_STEPS = ["new", "reviewing", "site_visit", "proposal_draft", "proposal_sent", "awarded", "onboarding", "closed_won"] as const;
export type RfpLadderStepKey = typeof RFP_LADDER_STEPS[number];
/** Steps where the RFP is waiting on the customer (dashed halo). */
const WAITING_KEYS = new Set(["waiting_info", "proposal_sent", "awarded"]);

export interface LadderMessage { key: string; params?: Record<string, string | number> }
export type LadderState = "done" | "current" | "upcoming" | "skipped" | "lost";
export interface LadderStep {
  key: RfpLadderStepKey | "closed_lost";
  state: LadderState;
  /** Current step is a waiting step (dashed halo, waiting color). */
  waiting: boolean;
  sub: LadderMessage | null;
}
export interface LadderModel { steps: LadderStep[]; caption: LadderMessage; currentIndex: number | null }

export interface LadderInput {
  statuses: readonly { id: string; statusKey?: string | null }[];
  currentKey: string | null | undefined;
  history: readonly { fromStatusId: string | null; toStatusId: string; createdAt?: string | Date | null }[];
  daysInStep: number;
  onboardingDone: number;
  onboardingTotal: number;
}

const msg = (key: string, params?: Record<string, string | number>): LadderMessage =>
  params ? { key: `rfpLadder.${key}`, params } : { key: `rfpLadder.${key}` };
const mainIndex = (key: string | null | undefined) =>
  RFP_LADDER_STEPS.indexOf((key === "waiting_info" ? "reviewing" : key) as RfpLadderStepKey);
const time = (v: string | Date | null | undefined) => (v ? new Date(v).getTime() : 0) || 0;

export function rfpLadderModel(input: LadderInput): LadderModel {
  const keyOf = new Map(input.statuses.map(s => [s.id, s.statusKey ?? null]));
  const enteredWalk = input.history.some(h => keyOf.get(h.toStatusId) === "site_visit");
  const walkIdx = RFP_LADDER_STEPS.indexOf("site_visit");
  const pastStep = (key: RfpLadderStepKey, i: number): LadderStep =>
    ({ key, state: i === walkIdx && !enteredWalk ? "skipped" : "done", waiting: false, sub: i === walkIdx && !enteredWalk ? msg("sub.skipped") : null });

  if (input.currentKey === "closed_lost") {
    const lostRows = input.history.filter(h => keyOf.get(h.toStatusId) === "closed_lost")
      .sort((a, b) => time(b.createdAt) - time(a.createdAt));
    const from = lostRows[0]?.fromStatusId ? keyOf.get(lostRows[0].fromStatusId!) : null;
    const stop = Math.max(0, mainIndex(from));
    const steps = RFP_LADDER_STEPS.slice(0, stop + 1).map((k, i) => pastStep(k, i));
    // The stopped-at step itself was reached; it is done, not skipped.
    steps[stop] = { key: RFP_LADDER_STEPS[stop], state: "done", waiting: false, sub: null };
    steps.push({ key: "closed_lost", state: "lost", waiting: false, sub: null });
    return { steps, caption: msg("caption.lost"), currentIndex: null };
  }
  if (input.currentKey === "closed_won") {
    return { steps: RFP_LADDER_STEPS.map((k, i) => pastStep(k, i)), caption: msg("caption.complete"), currentIndex: null };
  }
  const idx = Math.max(0, mainIndex(input.currentKey));
  const steps = RFP_LADDER_STEPS.map((k, i): LadderStep => {
    if (i < idx) return pastStep(k, i);
    if (i > idx) return { key: k, state: "upcoming", waiting: false, sub: null };
    const sub = input.currentKey === "waiting_info" ? msg("sub.waitingInfo")
      : k === "onboarding" ? msg("sub.onboarding", { done: input.onboardingDone, total: input.onboardingTotal })
      : msg("sub.days", { count: input.daysInStep });
    return { key: k, state: "current", waiting: WAITING_KEYS.has(input.currentKey ?? ""), sub };
  });
  return { steps, caption: msg("caption.step", { n: idx + 1, total: RFP_LADDER_STEPS.length }), currentIndex: idx };
}
