import { describe, expect, it } from "vitest";
import { compareRfpRows, flattenRfpBoard, isRfpAction, RFP_ONBOARDING_KEYS, type RfpActionTicket } from "@workspace/db/estimate-contracts";
import { rfpNextAction } from "./rfpNextAction";
import { companyDateString } from "../lib/companyDay";

const TODAY = "2026-11-30";
const base: RfpActionTicket = {
  id: "rfp", title: "Request", typeKey: "rfp_request", statusKey: "new", statusName: "Renamed",
  customer: null, assignee: null, priority: "normal", daysInStage: 0, followUpDate: null, followUpNote: null,
  answers: {}, contracts: [], nextAction: { bucket: "start", urgency: null, reason: { key: "" } },
};
const classify = (change: Partial<RfpActionTicket>) => rfpNextAction({ ...base, ...change }, TODAY);

describe("every RFP classifier row and exact age boundaries", () => {
  it.each([
    ["new", 2, false, "start", null, "unassigned"],
    ["new", 3, false, "start", "red", "unassigned"],
    ["new", 2, true, "start", null, "new"],
    ["new", 3, true, "start", "amber", "new"],
    ["reviewing", 6, true, "review", null, "reviewing"],
    ["reviewing", 7, true, "review", "amber", "reviewing"],
    ["reviewing", 13, true, "review", "amber", "reviewing"],
    ["reviewing", 14, true, "review", "red", "reviewing"],
    ["waiting_info", 100, true, "waiting", null, "askedForInfoDays"],
    ["site_visit", 2, true, "review", null, "walkNotScheduled"],
    ["site_visit", 3, true, "review", "amber", "walkNotScheduled"],
    ["proposal_draft", 4, true, "draft", null, "noContract"],
    ["proposal_draft", 5, true, "draft", "amber", "noContract"],
    ["proposal_sent", 13, true, "waiting", null, "sent"],
    ["proposal_sent", 14, true, "follow_up", "amber", "noAnswer"],
    ["proposal_sent", 29, true, "follow_up", "amber", "noAnswer"],
    ["proposal_sent", 30, true, "follow_up", "red", "noAnswer"],
    ["awarded", 13, true, "waiting", null, "verbalYes"],
    ["awarded", 14, true, "follow_up", "amber", "notSigned"],
    ["awarded", 29, true, "follow_up", "amber", "notSigned"],
    ["awarded", 30, true, "follow_up", "red", "notSigned"],
    ["onboarding", 13, true, "onboard", null, "checklist"],
    ["onboarding", 14, true, "onboard", "amber", "checklist"],
    ["onboarding", 29, true, "onboard", "amber", "checklist"],
    ["onboarding", 30, true, "onboard", "red", "checklist"],
  ])("%s at %i days assigned=%s", (statusKey, daysInStage, assigned, bucket, urgency, key) => {
    expect(classify({ statusKey, daysInStage, assignee: assigned ? { id: "u", name: "Staff" } : null })).toMatchObject({
      bucket, urgency, reason: { key: `rfpActions.reason.${key}` },
    });
  });
  it("uses keyed info and walk dates without stage-age urgency", () => {
    expect(classify({ statusKey: "waiting_info", daysInStage: 100, answers: { info_requested_date: "2026-11-20" } }))
      .toMatchObject({ urgency: null, reason: { key: "rfpActions.reason.askedForInfo", params: { date: "2026-11-20" } } });
    expect(classify({ statusKey: "site_visit", daysInStage: 100, answers: { walk_date: "2026-12-04" } }))
      .toMatchObject({ urgency: null, reason: { key: "rfpActions.reason.walkOn", params: { date: "2026-12-04" } } });
  });
  it.each(["draft", "sent", "signed", "active", "expired", "lost", "cancelled"])("uses the exact live-season predicate for %s", displayStatus => {
    const contracts = [{ agreementId: "a", displayStatus }] as RfpActionTicket["contracts"];
    const live = !["lost", "cancelled"].includes(displayStatus);
    for (const age of [4, 5]) expect(classify({ statusKey: "proposal_draft", daysInStage: age, contracts })).toMatchObject({
      bucket: "draft", urgency: age === 5 ? "amber" : null,
      reason: { key: `rfpActions.reason.${live ? "contractNotSent" : "noContract"}` },
    });
  });
  it.each([
    ["2026-11-30", "amber", "followUpDue", 0],
    ["2026-11-29", "amber", "followUpOverdue", 1],
    ["2026-11-28", "red", "followUpOverdue", 2],
  ])("dated submitted follow-up %s", (followUpDate, urgency, key, count) => {
    expect(classify({ statusKey: "proposal_sent", daysInStage: 99, followUpDate, followUpNote: "Call manager" })).toEqual({
      bucket: "follow_up", urgency, reason: { key: `rfpActions.reason.${key}`, params: { count } },
      detail: { key: "rfpActions.reason.note", params: { note: "Call manager" } },
    });
  });
  it("future follow-up remains waiting despite long age; undated actions carry exact details", () => {
    expect(classify({ statusKey: "proposal_sent", daysInStage: 99, followUpDate: "2026-12-01" })).toMatchObject({
      bucket: "waiting", urgency: null, reason: { key: "rfpActions.reason.followUpOn", params: { date: "2026-12-01" } },
    });
    expect(classify({ statusKey: "proposal_sent", daysInStage: 14 }).detail?.key).toBe("rfpActions.reason.noFollowUp");
    expect(classify({ statusKey: "awarded", daysInStage: 14 }).detail?.key).toBe("rfpActions.reason.chaseSignature");
    expect(classify({ statusKey: "proposal_sent", followUpDate: TODAY }).detail).toBeNull();
  });
  it("counts only the four required nonblank answers, not unrelated onboarding fields", () => {
    expect(classify({ statusKey: "onboarding", answers: { customer_setup: "No", maps_created: " ", board_contacts_collected: "Yes", kickoff_date: "2026-12-01", optional: "Yes" } }).reason.params)
      .toEqual({ done: 3, total: 4 });
    expect(classify({ statusKey: "onboarding", answers: Object.fromEntries(RFP_ONBOARDING_KEYS.map(key => [key, "yes"])) }).reason.params)
      .toEqual({ done: 4, total: 4 });
  });
});

describe("response deadline applies only to four pre-submission states", () => {
  for (const statusKey of ["new", "reviewing", "site_visit", "proposal_draft"]) {
    it.each([
      ["2026-11-29", "red", -1], [TODAY, "red", 0], ["2026-12-03", "red", 3],
      ["2026-12-04", "amber", 4], ["2026-12-07", "amber", 7], ["2026-12-08", null, 8],
    ])(`${statusKey} due %s`, (date, urgency, count) => {
      const action = classify({ statusKey, answers: { proposal_due_date: date } });
      expect(action.urgency).toBe(urgency);
      if (urgency) {
        expect(action.reason).toEqual({ key: "rfpActions.reason.responseDue", params: { count, date } });
        expect(action.detail?.key).not.toBe(action.reason.key);
        expect(action.detail).toEqual(classify({ statusKey }).reason);
      } else expect(action.detail).toBeUndefined();
    });
  }
  it.each(["waiting_info", "proposal_sent", "awarded", "onboarding"])("does not override %s", statusKey => {
    expect(classify({ statusKey, answers: { proposal_due_date: "2026-11-01" } }).reason.key).not.toBe("rfpActions.reason.responseDue");
  });
  it("never downgrades stage red to deadline amber and retains stage urgency beyond seven days", () => {
    for (const statusKey of ["new", "reviewing"]) {
      expect(classify({ statusKey, daysInStage: 14, answers: { proposal_due_date: "2026-12-07" } }).urgency).toBe("red");
      expect(classify({ statusKey, daysInStage: 14, answers: { proposal_due_date: "2026-12-08" } }).urgency).toBe("red");
    }
  });
  it("uses Colorado today across UTC midnight", () => {
    const today = companyDateString(new Date("2026-12-01T01:00:00Z"));
    expect(today).toBe(TODAY);
    expect(rfpNextAction({ ...base, answers: { proposal_due_date: "2026-12-04" } }, today).urgency).toBe("amber");
  });
});

it("uses urgency then longest days, not card order, and deduplicates IDs", () => {
  const row = (id: string, statusKey: string, daysInStage: number): RfpActionTicket => ({
    ...base, id, statusKey, daysInStage, nextAction: classify({ statusKey, daysInStage }),
  });
  const rows = [row("start", "new", 3), row("review", "reviewing", 14), row("draft", "proposal_draft", 20), row("waiting", "waiting_info", 100)];
  const board = { stages: [{ tickets: rows }, { tickets: [rows[0]] }] };
  expect(flattenRfpBoard(board).sort(compareRfpRows).map(r => r.id)).toEqual(["review", "start", "draft", "waiting"]);
  expect(rows.filter(r => isRfpAction(r.nextAction.bucket))).toHaveLength(3);
});
