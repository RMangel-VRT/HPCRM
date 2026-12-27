import type { ReactNode } from "react";
import { CheckCircle, WrenchIcon, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { daysUntil, useShopText } from "@/lib/shop";
import { PART_STATES, type PartState } from "../../../../../lib/db/src/equipmentService";

export type Tone = "danger" | "warning" | "success" | "info";
const DOT: Record<Tone, string> = {
  danger: "bg-destructive", warning: "bg-[hsl(var(--warning))]", success: "bg-[hsl(var(--success))]", info: "bg-primary",
};

/** Dates and job states: a coloured dot with a label. */
export function Dot({ tone, children, testId }: { tone: Tone; children: ReactNode; testId?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm" data-testid={testId}>
      <span aria-hidden="true" className={cn("h-2 w-2 shrink-0 rounded-full", DOT[tone])} />
      {children}
    </span>
  );
}

export function DueLabel({ date }: { date: string }) {
  const { t, day } = useShopText();
  const days = daysUntil(date);
  if (days < 0) return <Dot tone="danger">{t("shop.due.overdue", { count: -days })}</Dot>;
  if (days === 0) return <Dot tone="warning">{t("shop.due.today")}</Dot>;
  if (days <= 14) return <Dot tone="warning">{t("shop.due.in", { count: days })}</Dot>;
  return <Dot tone="success">{day(date)}</Dot>;
}

/** Unit status keeps the solid badges used on the equipment list. */
export function UnitStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const label = t(`equipment.statusLabels.${status}`);
  if (status === "active") return <Badge className="bg-green-600 hover:bg-green-600"><CheckCircle className="mr-1 h-3 w-3" />{label}</Badge>;
  if (status === "in_repair") return <Badge className="bg-yellow-600 hover:bg-yellow-600"><WrenchIcon className="mr-1 h-3 w-3" />{label}</Badge>;
  if (status === "out_of_service") return <Badge className="bg-red-600 hover:bg-red-600"><XCircle className="mr-1 h-3 w-3" />{label}</Badge>;
  return <Badge variant="secondary"><XCircle className="mr-1 h-3 w-3" />{label}</Badge>;
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <h1 className="break-words text-2xl font-bold" data-testid="text-page-title">{title}</h1>
        {subtitle && <p className="text-muted-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A pair or trio of tap targets; one may be pressed. */
export function Choices<T extends string>({ value, options, onPick, label, disabled }: {
  value: T | null; options: { value: T; label: string; tone?: Tone }[];
  onPick: (value: T) => void; label: string; disabled?: boolean;
}) {
  const pressed: Record<Tone, string> = {
    success: "border-[hsl(var(--success))] bg-[hsl(var(--success))]/15 font-semibold",
    danger: "border-destructive bg-destructive/15 font-semibold",
    warning: "border-[hsl(var(--warning))] bg-[hsl(var(--warning))]/15 font-semibold",
    info: "border-primary bg-primary/15 font-semibold",
  };
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map(option => (
        <button key={option.value} type="button" disabled={disabled} aria-pressed={value === option.value}
          onClick={() => onPick(option.value)}
          className={cn("min-h-9 rounded-md border px-3 text-sm disabled:opacity-60",
            value === option.value ? pressed[option.tone ?? "info"] : "bg-background hover:bg-muted")}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export const PART_TONE: Record<PartState, Tone> = { need: "danger", ordered: "warning", here: "success" };

export function PartStateChoices({ value, onPick, partName }: {
  value: PartState; onPick: (state: PartState) => void; partName: string;
}) {
  const { t } = useTranslation();
  return <Choices label={`${t("shop.parts.where")}: ${partName}`} value={value} onPick={onPick}
    options={PART_STATES.map(state => ({ value: state, label: t(`shop.parts.states.${state}`), tone: PART_TONE[state] }))} />;
}

export function LoadFailed() {
  const { t } = useTranslation();
  return <p className="text-destructive" role="alert">{t("shop.loadFailed")}</p>;
}
