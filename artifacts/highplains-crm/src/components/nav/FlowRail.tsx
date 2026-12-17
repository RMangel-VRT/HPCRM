import type { CSSProperties, JSX } from "react";
import { Fragment, useEffect, useId, useRef } from "react";
import { Link } from "wouter";
import { ArrowUpRight, type LucideIcon } from "lucide-react";
import { useIsNarrow, type RailItem } from "@/components/nav/SectionRail";
import { cn } from "@/lib/utils";
import "./FlowRail.css";

export type FlowSub = { key: string; label: string; href: string; count?: number };
export type FlowShortcut = { label: string; caption: string; href: string; icon: LucideIcon };
export type FlowStep = {
  key: string; number: number; label: string; href: string;
  /** A PC0 token reference, e.g. `var(--stage-work)`. */
  color: string;
  count?: number; subs?: FlowSub[]; shortcut?: FlowShortcut;
};
export type FlowToolGroup = { key: string; label: string; color: "catalog" | "settings"; items: RailItem[] };
export interface FlowRailProps {
  title: string; ariaLabel: string; activeKey: string;
  all: { key: string; label: string; href: string };
  flowLabel: string; steps: FlowStep[];
  toolGroups?: FlowToolGroup[];
}

const TOOL_COLOR: Record<FlowToolGroup["color"], string> = { catalog: "var(--tool-catalog)", settings: "var(--tool-settings)" };
const scStyle = (color: string) => ({ "--sc": color }) as CSSProperties;
const gcStyle = (color: FlowToolGroup["color"]) => ({ "--gc": TOOL_COLOR[color] }) as CSSProperties;
const current = (active: boolean) => (active ? "page" as const : undefined);

function Count({ n }: { n?: number }) {
  if (!n || n <= 0) return null;
  return <span className="flow-rail__count" data-testid="flow-count">{n}</span>;
}

/** A step is current when it, or one of its subs, is the active view. */
export function stepIsCurrent(step: FlowStep, activeKey: string): boolean {
  return step.key === activeKey || !!step.subs?.some(s => s.key === activeKey);
}

function FlowPills({ props }: { props: FlowRailProps }): JSX.Element {
  const { activeKey, all, steps, toolGroups = [] } = props;
  const strip = useRef<HTMLDivElement>(null);
  // Bring the active pill into view so deep views (Needs Billing, Closed) aren't hidden off-screen.
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [activeKey]);
  const pill = (key: string, label: string, href: string, color?: string, count?: number) => (
    <Link
      key={key}
      href={href}
      aria-current={current(key === activeKey)}
      data-testid={`flow-${key}`}
      style={color ? scStyle(color) : undefined}
      className={cn("flow-pill", color && "flow-pill--step")}
    >
      {label}
      <Count n={count} />
    </Link>
  );
  return (
    <nav aria-label={props.ariaLabel} className="border-b border-rail-border bg-rail" data-testid="flow-rail-pills">
      <div ref={strip} className="flex gap-2 overflow-x-auto px-4 py-2.5">
        {pill(all.key, all.label, all.href)}
        {steps.map(step => (
          <Fragment key={step.key}>
            {pill(step.key, `${step.number} · ${step.label}`, step.href, step.color, step.count)}
            {step.subs?.map(sub => pill(sub.key, sub.label, sub.href, step.color, sub.count))}
            {step.shortcut && (
              <Link href={step.shortcut.href} data-testid={`flow-shortcut-${step.key}`} style={scStyle(step.color)} className="flow-pill flow-pill--step flow-pill--shortcut">
                {step.shortcut.label}
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            )}
          </Fragment>
        ))}
        {toolGroups.length > 0 && <span aria-hidden="true" className="mx-1 w-px shrink-0 self-stretch bg-rail-border" data-testid="flow-group-divider" />}
        {toolGroups.flatMap(g => g.items.map(it => (
          <Link
            key={it.key}
            href={it.href}
            aria-current={current(it.key === activeKey)}
            data-testid={`flow-${it.key}`}
            style={gcStyle(g.color)}
            className="flow-pill flow-pill--tool"
          >
            {it.label}
          </Link>
        )))}
      </div>
    </nav>
  );
}

/** The numbered "flow" side menu (Project Center now; reusable by the Contract Center). */
export function FlowRail(props: FlowRailProps): JSX.Element {
  const narrow = useIsNarrow();
  const headingId = useId();
  if (narrow) return <FlowPills props={props} />;
  const { title, ariaLabel, activeKey, all, flowLabel, steps, toolGroups = [] } = props;

  return (
    <nav aria-label={ariaLabel} className="flow-rail w-[236px] shrink-0 self-stretch overflow-y-auto border-r border-rail-border bg-rail px-3 py-5">
      <h2 className="px-2 pb-3 text-[20px] font-bold text-rail-active-foreground">{title}</h2>
      <Link href={all.href} aria-current={current(all.key === activeKey)} data-testid={`flow-${all.key}`} className="flow-rail__all">
        {all.label}
      </Link>
      <h3 id={`${headingId}-flow`} className="flow-rail__label">{flowLabel}</h3>
      <ol className="flow-rail__steps" aria-labelledby={`${headingId}-flow`}>
        {steps.map((step, i) => (
          <li
            key={step.key}
            style={scStyle(step.color)}
            className="flow-rail__step"
            data-current={stepIsCurrent(step, activeKey) || undefined}
            data-last={i === steps.length - 1 || undefined}
            data-testid={`flow-step-${step.key}`}
          >
            <Link href={step.href} aria-current={current(step.key === activeKey)} data-testid={`flow-${step.key}`} className="flow-rail__head">
              <span className="flow-rail__node" aria-hidden="true">{step.number}</span>
              <span className="flow-rail__name">{step.label}</span>
              <Count n={step.count} />
            </Link>
            {(step.subs?.length || step.shortcut) && (
              <div className="flow-rail__subs">
                {step.subs?.map(sub => (
                  <Link key={sub.key} href={sub.href} aria-current={current(sub.key === activeKey)} data-testid={`flow-${sub.key}`} className="flow-rail__sub">
                    <span className="truncate">{sub.label}</span>
                    <Count n={sub.count} />
                  </Link>
                ))}
                {step.shortcut && (() => {
                  const Icon = step.shortcut.icon;
                  return (
                    <Link href={step.shortcut.href} data-testid={`flow-shortcut-${step.key}`} className="flow-rail__shortcut">
                      <span className="flow-rail__shortcut-icon" aria-hidden="true"><Icon className="h-[15px] w-[15px]" /></span>
                      <span className="flow-rail__shortcut-text">
                        <b>{step.shortcut.label}</b>
                        <small>{step.shortcut.caption}</small>
                      </span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    </Link>
                  );
                })()}
              </div>
            )}
          </li>
        ))}
      </ol>
      {toolGroups.length > 0 && (
        <div className="flow-rail__tools" data-testid="flow-tools">
          {toolGroups.map(g => (
            <div key={g.key} className="flow-rail__group" style={gcStyle(g.color)} data-testid={`flow-group-${g.key}`}>
              <h3 id={`${headingId}-${g.key}`} className="flow-rail__group-heading">{g.label}</h3>
              <ul className="flow-rail__group-list" aria-labelledby={`${headingId}-${g.key}`}>
                {g.items.map(it => (
                  <li key={it.key}>
                    <Link
                      href={it.href}
                      title={it.label}
                      aria-current={current(it.key === activeKey)}
                      data-testid={`flow-${it.key}`}
                      className={cn("flow-rail__tool", it.indented && "flow-rail__tool--indented")}
                    >
                      <span className="truncate">{it.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </nav>
  );
}
