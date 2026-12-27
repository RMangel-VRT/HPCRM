import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { companyHeaders } from "@/lib/snow";
import { shopFailure, today, useRefreshShop, useShopText } from "@/lib/shop";
import { accessRole } from "../../../../lib/db/src/accessRole";
import type { MeterEstimate, MeterType, NextService, ShopOpinion, TaskDue } from "../../../../lib/db/src/equipmentService";
import type { CostRange, MissingDetail, ReplacementReason, ReplacementSuggestion, UnitFigures } from "../../../../lib/db/src/equipmentReports";

/** Admin (and account manager) or office. The server enforces the same rule. */
export const isOffice = (role: string | null | undefined) => ["admin", "office"].includes(accessRole(role ?? ""));

export interface UnitBrief {
  id: string; name: string; equipmentType: string; status: string; snowRole: string | null;
  licensePlate: string | null; description: string;
}
export interface Registration { unit: UnitBrief; expiresOn: string | null; daysLeft: number | null }
export interface Policy {
  carrier: string | null; number: string | null; expiresOn: string | null; daysLeft: number | null; platedUnits: number;
  document: { id: string; name: string; expiresOn: string | null } | null;
}
export interface TollGap { unit: UnitBrief; stillOn: boolean }
export interface Renewals { registrations: Registration[]; policy: Policy; tollGaps: TollGap[] }
export interface Accounts {
  policy: Policy;
  toll: { accountNumber: string | null; platesOn: UnitBrief[]; platesNotOn: UnitBrief[] };
  units: (UnitBrief & { tollOnAccount: boolean; tollTransponder: string | null; fuelCard: string | null })[];
  shopRateCents: number;
  meterCheckDays: number;
}
export interface Overview {
  totals: { fleet: number; down: number; overdue: number; spentCents: number };
  needs: {
    registrations: Registration[];
    policy: Policy | null;
    tollGaps: TollGap[];
    missing: { unit: UnitBrief; missing: MissingDetail[] }[];
    replacements: { unit: UnitBrief; suggestion: ReplacementSuggestion; shopOpinion: ShopOpinion | null }[];
  };
  down: { unit: UnitBrief; job: { id: string; title: string; status: "next" | "in_shop" | "waiting_parts"; partsHere: boolean } | null }[];
  pulse: { openJobs: number; finished30: number; lastMeterCheck: string | null; nextMeterCheck: string };
}
export interface CostRow extends Pick<UnitFigures,
  "totalCents" | "ourShopCents" | "outsideCents" | "repairCents" | "serviceCents" | "daysDown" | "costPerUseCents"> {
  unit: UnitBrief; meterType: MeterType;
}
export interface Costs {
  range: { key: CostRange; from: string; to: string }; shopRateCents: number; units: CostRow[];
}
export interface ReplacementRow {
  unit: UnitBrief; suggestion: ReplacementSuggestion; repairCents: number; currentValueCents: number | null;
  shopOpinion: ShopOpinion | null; decision: ShopOpinion | null; decidedOn: string | null;
}
export interface ReplacementPlan { units: ReplacementRow[] }
export interface UnitSummary {
  meterType: MeterType; estimate: MeterEstimate | null; nextService: NextService | null;
  tasks: {
    id: string; name: string; everyMeter: number | null; everyMonths: number | null;
    lastDone: { doneOn: string; meterValue: number | null } | null; due: TaskDue;
  }[];
  figures: UnitFigures; suggestion: ReplacementSuggestion;
  snowTeams: { team: string; season: string }[];
  shopOpinionByName: string | null;
}

/**
 * Keyed under /api/equipment so any unit change refreshes it, and read again on
 * every visit so a renewed policy shows at once.
 */
export function useEquipmentQuery<T>(path: string, enabled = true) {
  const { user } = useAuth();
  const companyId = user?.activeCompanyId;
  return useQuery<T>({
    queryKey: ["/api/equipment", "office", companyId ?? null, path],
    queryFn: async () => (await apiRequest("GET", path, undefined, companyHeaders(companyId))).json(),
    staleTime: 0,
    enabled,
  });
}

/** Any equipment write, with the company it was started for and one failure message. */
export function useEquipmentWrite(onDone?: () => void) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshShop();
  return useMutation({
    mutationFn: async ({ method, url, body }: { method: string; url: string; body?: unknown }) =>
      (await apiRequest(method, url, body, companyHeaders(user?.activeCompanyId))).json(),
    onSuccess: () => { refresh(); toast({ title: t("shop.saved") }); onDone?.(); },
    onError: error => {
      const failure = shopFailure(error) as ReturnType<typeof shopFailure> & { jobNumber?: number; jobTitle?: string };
      const description = failure.code === "OPEN_JOB"
        ? t("eqo.retire.openJob", { number: failure.jobNumber, title: failure.jobTitle })
        : failure.code === "EQUIPMENT_HAS_HISTORY" ? t("eqo.remove.hasHistory") : failure.message;
      toast({ title: t("shop.saveFailed"), description, variant: "destructive" });
    },
  });
}

export const patchUnit = (id: string, body: Record<string, unknown>) =>
  ({ method: "PATCH", url: `/api/equipment/${id}`, body });

/** The words for a replacement suggestion, with their numbers. */
export function useReasonText() {
  const { t, num, unit } = useShopText();
  return (reason: ReplacementReason) => {
    switch (reason.code) {
      case "age": return t("eqo.reason.age", { age: reason.age, expected: reason.expected });
      case "use": return t("eqo.reason.use", { value: num(Math.round(reason.value)), expected: num(reason.expected), unit: unit(reason.meterType) });
      case "repairCost": return reason.percent === null ? t("eqo.reason.repairCostNoValue") : t("eqo.reason.repairCost", { percent: reason.percent });
      case "down": return t("eqo.reason.down", { days: reason.days });
      case "system": return t("eqo.reason.system", { system: t(`shop.systems.${reason.system}`), count: reason.count });
    }
  };
}

export const VERDICT_TONE = { replace: "danger", watch: "warning", keep: "success", new: "info" } as const;

/** Why a unit has its suggestion, one line each. */
export function useSuggestionLines() {
  const { t } = useTranslation();
  const reason = useReasonText();
  return (suggestion: ReplacementSuggestion) =>
    suggestion.verdict === "new" ? [t("eqo.replacement.noHistory")]
      : suggestion.reasons.length ? suggestion.reasons.map(reason) : [t("eqo.replacement.low")];
}

/**
 * The office's decision in words. "Replace" names the year after it was
 * decided (`decidedOn`, a Colorado day), or next year while it is a choice.
 */
export function useDecisionText() {
  const { t } = useTranslation();
  return (decision: ShopOpinion | null, decidedOn?: string | null) =>
    decision ? t(`eqo.decision.${decision}`, { year: Number((decidedOn ?? today()).slice(0, 4)) + 1 })
      : t("eqo.replacement.notDecided");
}
