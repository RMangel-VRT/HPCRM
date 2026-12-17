import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import { CalendarDays } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { FlowRail, type FlowStep, type FlowToolGroup } from "@/components/nav/FlowRail";
import { ESTIMATE_BUILDER_LIST_PATH, estimatesRailSections } from "@/components/nav/estimatesRail";
import { FLOW_STEP, PROJECTS_PATH, SCHEDULING_PATH, projectViewHref, useProjectRailCounts } from "@/lib/projectCenter";
import type { ProjectRailCountsDto } from "@shared/schema";

type T = (k: string) => string;

/** Shorter tool labels used in this menu only; page titles keep their full names. */
const SHORT_TOOL_LABEL: Record<string, string> = {
  hardscape: "projectCenter.tools.hardscape",
  irrigation: "projectCenter.tools.irrigation",
  plant_library: "projectCenter.tools.plantLibrary",
  services: "projectCenter.tools.services",
  equipment_fees: "projectCenter.tools.equipmentFees",
  labor_rates: "projectCenter.tools.laborRates",
  quickbooks: "projectCenter.tools.quickbooks",
};

export function projectCenterSteps(t: T, counts: Partial<ProjectRailCountsDto> | undefined): FlowStep[] {
  const builder = (status: string) => `${ESTIMATE_BUILDER_LIST_PATH}?status=${status}`;
  return [
    { key: "requests", number: 1, label: t("projectCenter.steps.requests"), href: FLOW_STEP.requests.href, color: FLOW_STEP.requests.color,
      count: counts?.requests },
    { key: "estimates", number: 2, label: t("projectCenter.steps.estimates"), href: FLOW_STEP.estimates.href, color: FLOW_STEP.estimates.color,
      subs: [
        { key: "est_drafts", label: t("projectCenter.subs.estDrafts"), href: builder("open") },
        { key: "est_sent", label: t("projectCenter.subs.estSent"), href: builder("sent") },
        { key: "est_accepted", label: t("projectCenter.subs.estAccepted"), href: builder("accepted") },
        { key: "est_declined", label: t("projectCenter.subs.estDeclined"), href: builder("declined") },
      ] },
    { key: "work", number: 3, label: t("projectCenter.steps.work"), href: FLOW_STEP.work.href, color: FLOW_STEP.work.color,
      subs: [
        { key: "ready_to_schedule", label: t("projectCenter.subs.readyToSchedule"), href: projectViewHref("ready_to_schedule"), count: counts?.readyToSchedule },
        { key: "scheduled", label: t("projectCenter.subs.scheduled"), href: projectViewHref("scheduled") },
        { key: "in_progress", label: t("projectCenter.subs.inProgress"), href: projectViewHref("in_progress") },
      ],
      shortcut: { label: t("projectCenter.shortcut.scheduling"), caption: t("projectCenter.shortcut.caption"), href: SCHEDULING_PATH, icon: CalendarDays } },
    { key: "needs_billing", number: 4, label: t("projectCenter.steps.billing"), href: FLOW_STEP.billing.href, color: FLOW_STEP.billing.color,
      count: counts?.needsBilling },
    { key: "closed", number: 5, label: t("projectCenter.steps.closed"), href: FLOW_STEP.closed.href, color: FLOW_STEP.closed.color },
  ];
}

/** Catalog and Settings reuse the Estimates rail's keys and destinations, minus its All/Builder group. */
export function projectCenterToolGroups(t: T): FlowToolGroup[] {
  const [, catalog, settings] = estimatesRailSections(t);
  const relabel = (items: typeof catalog.items) => items.map(it => ({ ...it, label: SHORT_TOOL_LABEL[it.key] ? t(SHORT_TOOL_LABEL[it.key]) : it.label }));
  return [
    { key: "catalog", label: t("estimates.catalogs"), color: "catalog", items: relabel(catalog.items) },
    { key: "settings", label: t("estimates.settings"), color: "settings", items: relabel(settings.items) },
  ];
}

export function ProjectCenterRail({ activeKey }: { activeKey: string }): JSX.Element {
  const { t } = useTranslation();
  const { user } = useAuth();
  const counts = useProjectRailCounts(user?.activeCompanyId ?? "", user?.id ?? "");
  return (
    <FlowRail
      title={t("projectCenter.title")}
      ariaLabel={t("projectCenter.railLabel")}
      activeKey={activeKey}
      all={{ key: "all", label: t("projectCenter.allProjects"), href: PROJECTS_PATH }}
      flowLabel={t("projectCenter.flowLabel")}
      steps={projectCenterSteps(t, counts.data)}
      toolGroups={projectCenterToolGroups(t)}
    />
  );
}
