import { useTranslation } from "react-i18next";
import { Check, X } from "lucide-react";
import type { LadderModel, LadderStep } from "@/lib/rfpLadder";
import { ticketHue } from "@/components/TicketIdentity";
import { cn } from "@/lib/utils";

const RFP = { typeKey: "rfp_request", name: "RFP" };
const GREY = "hsl(var(--muted-foreground) / 0.45)";

function currentColor(s: LadderStep) { return s.waiting ? "var(--ts-waiting)" : s.key === "new" ? "var(--ts-open)" : "var(--ts-active)"; }

/** Step ladder: done in RFP hue with a check, current in the universal status color with a halo, upcoming hollow grey. */
export function RfpStepLadder({ model, testId = "rfp-ladder" }: { model: LadderModel; testId?: string }) {
  const { t } = useTranslation();
  const hue = ticketHue(RFP);
  return (
    <div data-testid={testId}>
      <p className="mb-2 flex items-center justify-between gap-3 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
        <span>{t("rfpLadder.progress")}</span>
        <span data-testid={`${testId}-caption`}>{t(model.caption.key, model.caption.params)}</span>
      </p>
      <div className="overflow-x-auto pb-1">
        <ol role="list" className="flex min-w-max items-start" aria-label={t("rfpLadder.label")}>
          {model.steps.map((s, i) => {
            const next = model.steps[i + 1];
            const lineDone = !!next && (s.state === "done" || s.state === "skipped") && next.state !== "upcoming";
            const label = s.key === "closed_lost" ? t("rfpLadder.step.closed_lost") : t(`rfpLadder.step.${s.key}`);
            return (
              <li key={s.key} role="listitem" aria-current={s.state === "current" ? "step" : undefined}
                className="relative flex w-[92px] shrink-0 flex-col items-center text-center"
                data-testid={`${testId}-step-${s.key}`} data-state={s.state} data-waiting={s.waiting ? "true" : "false"}>
                {next && <span aria-hidden className="absolute left-1/2 top-[11px] h-[2px] w-[92px]"
                  style={{ background: lineDone ? hue : GREY, opacity: lineDone ? 1 : 0.5 }} />}
                <span className="relative z-[1] flex h-6 items-center justify-center">
                  {s.state === "done" && <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full" style={{ background: hue, color: "var(--tt-on-hue)" }}>
                    <Check className="h-3 w-3" strokeWidth={3} aria-hidden /></span>}
                  {s.state === "skipped" && <span className="h-[18px] w-[18px] rounded-full border-2 border-dashed bg-card" style={{ borderColor: hue }} />}
                  {s.state === "upcoming" && <span className="h-[14px] w-[14px] rounded-full border-2 bg-card" style={{ borderColor: GREY }} />}
                  {s.state === "lost" && <span className="flex h-[20px] w-[20px] items-center justify-center rounded-full text-white" style={{ background: "var(--ts-lost)" }}>
                    <X className="h-3 w-3" strokeWidth={3} aria-hidden /></span>}
                  {s.state === "current" && <span className="relative flex h-6 w-6 items-center justify-center">
                    <span aria-hidden className={cn("absolute inset-0 rounded-full border-2", s.waiting ? "border-dashed" : "border-solid")}
                      style={{ borderColor: currentColor(s), background: `color-mix(in srgb, ${currentColor(s)} 14%, transparent)` }} />
                    <span className="h-[14px] w-[14px] rounded-full" style={{ background: currentColor(s) }} />
                  </span>}
                </span>
                <span className={cn("mt-1 px-1 text-[11px] leading-tight", s.state === "current" ? "font-semibold text-foreground" : s.state === "lost" ? "font-semibold text-[var(--ts-lost)]" : "text-muted-foreground")}>
                  {label}
                </span>
                {s.sub && <span className="text-[10.5px] leading-tight text-muted-foreground" data-testid={`${testId}-sub-${s.key}`}>{t(s.sub.key, s.sub.params)}</span>}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
