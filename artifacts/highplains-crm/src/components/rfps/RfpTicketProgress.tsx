import { RfpStepLadder } from "@/components/rfps/RfpStepLadder";
import { rfpLadderModel, type LadderInput } from "@/lib/rfpLadder";
import { coloradoDayOf } from "@/lib/rfpActionList";
import { daysBetweenYmd } from "@/lib/estimateActionList";
import { denverToday } from "@/lib/estimateBuilder";

interface ProgressDetails {
  ticket: { currentStatusId: string; createdAt: string | Date };
  statuses: (LadderInput["statuses"][number] & {
    fields: { id: string; isRequired: string }[];
  })[];
  archivedStatuses?: LadderInput["statuses"];
  statusHistory: LadderInput["history"];
  fieldValues: { fieldId: string; value: string | null }[];
}

/** Adapt details to P2's model; all classification and rendering remain shared. */
export function RfpTicketProgress({ details }: { details: ProgressDetails }) {
  const statuses = [...(details.archivedStatuses ?? []), ...details.statuses];
  const currentKey = statuses.find(s => s.id === details.ticket.currentStatusId)?.statusKey;
  const latestEntry = details.statusHistory
    .filter(h => h.toStatusId === details.ticket.currentStatusId && h.createdAt)
    .reduce<string | Date | null>((latest, h) =>
      !latest || new Date(h.createdAt!).getTime() > new Date(latest).getTime() ? h.createdAt! : latest, null);
  const enteredDay = coloradoDayOf(String(latestEntry ?? details.ticket.createdAt));
  const required = details.statuses.find(s => s.statusKey === "onboarding")?.fields
    .filter(f => f.isRequired === "true") ?? [];
  const values = new Map(details.fieldValues.map(v => [v.fieldId, v.value]));
  const model = rfpLadderModel({
    statuses, currentKey, history: details.statusHistory,
    daysInStep: enteredDay ? Math.max(0, daysBetweenYmd(enteredDay, denverToday())) : 0,
    onboardingDone: required.filter(f => !!values.get(f.id)?.trim()).length,
    onboardingTotal: required.length,
  });
  return <RfpStepLadder model={model} testId="rfp-header-ladder" />;
}
