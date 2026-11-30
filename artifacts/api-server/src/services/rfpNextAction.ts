import { hasLiveRfpContract, rfpOnboardingDone, RFP_ONBOARDING_KEYS, type RfpActionTicket, type RfpNextAction } from "@workspace/db/estimate-contracts";
import { calendarDaysBetween } from "../lib/companyDay";

type Input = Pick<RfpActionTicket, "statusKey" | "assignee" | "daysInStage" | "answers" | "contracts" | "followUpDate" | "followUpNote">;
/** Classification is server-owned. today must be a Colorado calendar day. */
export function rfpNextAction(ticket: Input, today: string): RfpNextAction {
  const { statusKey: stage, daysInStage: days, answers, followUpDate } = ticket;
  const message = (key: string, params?: Record<string, string | number>) =>
    ({ key: `rfpActions.reason.${key}`, ...(params ? { params } : {}) });
  const result = (bucket: RfpNextAction["bucket"], urgency: RfpNextAction["urgency"], key: string, params?: Record<string, string | number>): RfpNextAction =>
    ({ bucket, urgency, reason: message(key, params) });
  let action: RfpNextAction;
  switch (stage) {
    case "new":
      action = result("start", days >= 3 ? ticket.assignee ? "amber" : "red" : null, ticket.assignee ? "new" : "unassigned", { count: days }); break;
    case "reviewing":
      action = result("review", days >= 14 ? "red" : days >= 7 ? "amber" : null, "reviewing", { count: days }); break;
    case "waiting_info":
      return answers.info_requested_date
        ? result("waiting", null, "askedForInfo", { date: answers.info_requested_date })
        : result("waiting", null, "askedForInfoDays", { count: days });
    case "site_visit":
      action = answers.walk_date ? result("review", null, "walkOn", { date: answers.walk_date })
        : result("review", days >= 3 ? "amber" : null, "walkNotScheduled"); break;
    case "proposal_draft":
      action = hasLiveRfpContract(ticket.contracts)
        ? result("draft", days >= 5 ? "amber" : null, "contractNotSent")
        : result("draft", days >= 5 ? "amber" : null, "noContract", { count: days }); break;
    case "proposal_sent":
      if (followUpDate && followUpDate <= today) {
        const late = calendarDaysBetween(followUpDate, today);
        return { ...result("follow_up", late >= 2 ? "red" : "amber", late ? "followUpOverdue" : "followUpDue", { count: late }),
          detail: ticket.followUpNote ? message("note", { note: ticket.followUpNote }) : null };
      }
      if (!followUpDate && days >= 14) return {
        ...result("follow_up", days >= 30 ? "red" : "amber", "noAnswer", { count: days }), detail: message("noFollowUp"),
      };
      return followUpDate ? result("waiting", null, "followUpOn", { date: followUpDate }) : result("waiting", null, "sent", { count: days });
    case "awarded":
      return days >= 14 ? { ...result("follow_up", days >= 30 ? "red" : "amber", "notSigned", { count: days }), detail: message("chaseSignature") }
        : result("waiting", null, "verbalYes");
    case "onboarding":
      return result("onboard", days >= 30 ? "red" : days >= 14 ? "amber" : null, "checklist", { done: rfpOnboardingDone(answers), total: RFP_ONBOARDING_KEYS.length });
    default: throw new Error(`Unsupported RFP status key: ${stage}`);
  }
  // A deadline changes the reason, never downgrades the stage's own urgency.
  if (answers.proposal_due_date) {
    const remaining = calendarDaysBetween(today, answers.proposal_due_date);
    const dueUrgency = remaining <= 3 ? "red" : remaining <= 7 ? "amber" : null;
    if (dueUrgency) action = {
      ...action, urgency: action.urgency === "red" || dueUrgency === "red" ? "red" : "amber",
      reason: message("responseDue", { count: remaining, date: answers.proposal_due_date }), detail: action.reason,
    };
  }
  return action;
}
