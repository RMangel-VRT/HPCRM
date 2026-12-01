import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { isNotRenewing } from "@shared/contractCatalog";
import { dateOnly } from "./contractFormat";
import { LineBadge } from "./ContractBadges";
import { NonRenewalChip } from "./NonRenewalChip";
import { statusWords } from "./ContractWidgets";
import { seasonTag } from "./contractTone";
import { termForm, termLine } from "./contractTypes";
import type { ContractDetail, DetailTerm } from "./contractTypes";

export function SeasonTag({ term, current }: { term: DetailTerm; current: DetailTerm | undefined }) {
  const { t } = useTranslation();
  const tag = seasonTag(term, current);
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-semibold"
      style={{ color: `color-mix(in srgb, ${tag.tone} 80%, hsl(var(--foreground)))`, background: `color-mix(in srgb, ${tag.tone} 12%, transparent)`, borderColor: `color-mix(in srgb, ${tag.tone} 40%, transparent)` }}
      data-testid={`tag-season-${term.id}`}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: tag.tone }} />
      {t(`ci3.tag.${tag.key}`)}
    </span>
  );
}

/** CI3: compact season selector, newest first. Selection goes through the page's guarded selectTerm. */
export function SeasonSelector({ detail, term, current, disabled, priceText, onSelect }: {
  detail: ContractDetail; term: DetailTerm; current: DetailTerm | undefined; disabled?: boolean;
  priceText: (t: DetailTerm) => string; onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const seasons = [...detail.terms].sort((a, b) => b.startDate.localeCompare(a.startDate));

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); trigger.current?.focus(); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const items = Array.from(list.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const n = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[n]?.focus();
  };

  return (
    <div ref={wrap} className="relative w-full sm:w-auto" onKeyDown={open ? onKey : undefined}>
      <button ref={trigger} type="button" disabled={disabled} aria-haspopup="menu" aria-expanded={open} aria-label={`${t("ci3.chooseSeason")}: ${term.seasonLabel}`}
        onClick={() => setOpen(!open)}
        className="inline-flex min-h-9 w-full items-center gap-2 rounded-lg border bg-card px-3 py-1.5 text-sm shadow-sm transition-colors hover:bg-muted/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60 sm:w-auto"
        data-testid="button-season-selector">
        <span className="text-xs text-muted-foreground">{t("ci3.season")}</span>
        <b className="font-semibold tabular-nums" data-testid="text-season-selector-label">{term.seasonLabel}</b>
        <SeasonTag term={term} current={current} />
        <ChevronDown className={cn("ml-auto h-4 w-4 text-muted-foreground transition-transform sm:ml-0", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <div ref={list} role="menu" aria-label={t("ci3.seasonList")}
          className="absolute left-0 z-30 mt-1 flex max-h-[70vh] w-full min-w-0 flex-col gap-0.5 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg sm:w-[23rem]"
          data-testid="menu-season-selector">
          {seasons.map(s => {
            const on = s.id === term.id;
            return (
              <button key={s.id} type="button" role="menuitemradio" aria-checked={on} aria-current={on}
                onClick={() => { setOpen(false); onSelect(s.id); trigger.current?.focus(); }}
                className={cn("w-full rounded-md px-2.5 py-2 text-left outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-primary/50", on && "bg-primary/10")}
                data-testid={`chip-term-${s.id}`}>
                <span className="flex flex-wrap items-center gap-2">
                  <b className="text-sm font-semibold tabular-nums">{s.seasonLabel}</b>
                  <SeasonTag term={s} current={current} />
                  {s.id === current?.id && <span className="text-xs text-muted-foreground" data-testid={`text-season-current-${s.id}`}>{t("ci3.current")}</span>}
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                  {dateOnly(s.startDate)} {"\u2013"} {dateOnly(s.endDate)} {"\u00b7"} {priceText(s)}
                </span>
                <span className="mt-0.5 block text-xs" data-testid={`text-term-status-words-${s.id}`}>{statusWords(s)}</span>
                <span className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted-foreground" data-testid={`chip-term-badges-${s.id}`}>
                  <LineBadge line={termLine(s, detail.line)} />
                  {isNotRenewing(s) && <NonRenewalChip />}
                  <span>{termForm(s, detail.form) === "ours" ? "Our form" : "Their form"}</span>
                  {s.renewalSet && s.renewalSet.length > 1 && <span>Year {s.renewalSet.year} of {s.renewalSet.length}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
