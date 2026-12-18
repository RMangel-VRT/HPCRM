import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { StepBand, StepTracker } from "@/components/nav/StepBand";
import { PROJECTS_PATH, flowStepOf } from "@/lib/projectCenter";
import type { ProjectStep } from "@shared/schema";
import { useProjectLedgerGate } from "./useProjectLedgerGate";

const SUB_VIEW_KEY: Partial<Record<ProjectStep, string>> = {
  ready_to_schedule: "readyToSchedule",
  scheduled: "scheduled",
  in_progress: "inProgress",
};

export interface ProjectStepBandProps {
  estimateId: string;
  /** Project title; defaults to the estimate title. */
  title?: string | null;
  customerName?: string | null;
  managerName?: string | null;
}

/** PC4: the project's colour band at the top of its ticket page and accepted estimate. */
export function ProjectStepBand({ estimateId, title, customerName, managerName }: ProjectStepBandProps) {
  const { t } = useTranslation();
  const gate = useProjectLedgerGate(estimateId);
  const ledger = gate.ledger;
  if (!gate.enabled || !ledger) return null;
  const step = flowStepOf(ledger.progress.step);
  const subKey = SUB_VIEW_KEY[ledger.progress.step];
  const stepName = t(`projectCenter.steps.${step}`);
  const est = ledger.estimate;
  const description = [customerName, `${est.estimateNumber} v${est.versionNumber}`, managerName]
    .filter(part => !!part && String(part).trim()).join(" · ");
  return (
    <StepBand
      step={step}
      crumb={gate.isOffice
        ? <><Link href={PROJECTS_PATH} data-testid="link-crumb-project-center">{t("projectCenter.title")}</Link>{" › "}{stepName}</>
        : <>{t("projectCenter.title")}{" › "}{stepName}</>}
      title={title?.trim() || est.title}
      description={description}
      extraEyebrow={subKey ? t(`projectCenter.subs.${subKey}`) : undefined}
      trailing={gate.isOffice ? <StepTracker step={step} /> : undefined}
    />
  );
}
