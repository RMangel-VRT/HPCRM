import type { CSSProperties, JSX, ReactNode } from "react";
import { Fragment } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import { FLOW_STEP, FLOW_STEP_KEYS, PROJECTS_PATH, type FlowStepKey } from "@/lib/projectCenter";
import "./StepBand.css";

const scStyle = (color: string) => ({ "--sc": color }) as CSSProperties;

export interface StepBandProps {
  step?: FlowStepKey;
  crumb: ReactNode;
  title: string;
  description: string;
  /** StepTracker for a step, StepPipeline for All projects. */
  trailing?: ReactNode;
  /** Optional header action controls (e.g. Project Center "New" split button). */
  actions?: ReactNode;
  /** Appended to the eyebrow, e.g. "In progress" → "Step 3 of 5 · Work · In progress". */
  extraEyebrow?: string;
}

/** The colour-band page header shared by the Project Center views (and later PC3/PC4 pages). */
export function StepBand({ step, crumb, title, description, trailing, actions, extraEyebrow }: StepBandProps): JSX.Element {
  const { t } = useTranslation();
  const def = step ? FLOW_STEP[step] : undefined;
  const eyebrow = def
    ? [t("projectCenter.band.stepOf", { n: def.number, total: FLOW_STEP_KEYS.length }), t(`projectCenter.steps.${step}`), extraEyebrow].filter(Boolean).join(" · ")
    : t("projectCenter.flowLabel");
  return (
    <section
      className="step-band"
      data-step={step ?? "all"}
      data-testid="step-band"
      style={def ? scStyle(def.color) : undefined}
    >
      <div className="step-band__top">
        <div className="step-band__crumb" data-testid="step-band-crumb">{crumb}</div>
        {actions && <div className="step-band__actions">{actions}</div>}
      </div>
      <div className="step-band__main">
        <div className="step-band__text">
          <span className="step-band__eyebrow" data-testid="step-band-eyebrow">{eyebrow}</span>
          <h1 className="step-band__title" data-testid="step-band-title">{title}</h1>
          <p className="step-band__desc" data-testid="step-band-description">{description}</p>
        </div>
        {def && trailing && <div className="step-band__side">{trailing}</div>}
      </div>
      {!def && trailing}
      {def && <span className="step-band__watermark" aria-hidden="true" data-testid="step-band-watermark">{def.number}</span>}
    </section>
  );
}

/** A flow-step page outside the projects list (Requests, Estimates): crumb back to the Project Center, the step's description and tracker. */
export function FlowStepBand({ step, title, extraEyebrow, actions }: { step: FlowStepKey; title: string; extraEyebrow?: string; actions?: ReactNode }): JSX.Element {
  const { t } = useTranslation();
  return (
    <StepBand
      step={step}
      crumb={<><Link href={PROJECTS_PATH} data-testid="link-crumb-project-center">{t("projectCenter.title")}</Link>{" › "}{t(`projectCenter.steps.${step}`)}</>}
      title={title}
      description={t(`projectCenter.desc.${step}`)}
      extraEyebrow={extraEyebrow}
      actions={actions}
      trailing={<StepTracker step={step} />}
    />
  );
}

/** Five dots: past steps filled with a check, the current step a pill with its name, future steps outlined. */
export function StepTracker({ step }: { step: FlowStepKey }): JSX.Element {
  const { t } = useTranslation();
  const ci = FLOW_STEP_KEYS.indexOf(step);
  return (
    <nav className="step-tracker" aria-label={t("projectCenter.band.trackerLabel")} data-testid="step-tracker">
      {FLOW_STEP_KEYS.map((k, i) => {
        const state = i < ci ? "past" : i === ci ? "current" : "future";
        const name = t(`projectCenter.steps.${k}`);
        return (
          <Fragment key={k}>
            {i > 0 && (
              <span
                aria-hidden="true"
                className="step-tracker__line"
                data-dim={i > ci || undefined}
                style={{ "--a": FLOW_STEP[FLOW_STEP_KEYS[i - 1]].color, "--b": FLOW_STEP[k].color } as CSSProperties}
              />
            )}
            <Link
              href={FLOW_STEP[k].href}
              className="step-tracker__step"
              data-state={state}
              data-testid={`tracker-${k}`}
              aria-current={state === "current" ? "step" : undefined}
              aria-label={`${FLOW_STEP[k].number} · ${name}`}
              title={name}
              style={scStyle(FLOW_STEP[k].color)}
            >
              <b>{state === "past" ? <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" /> : FLOW_STEP[k].number}</b>
              {state === "current" && <span>{name}</span>}
            </Link>
          </Fragment>
        );
      })}
    </nav>
  );
}

/** All projects only: one segment per step, as wide as its count. */
export function StepPipeline({ counts }: { counts: Record<FlowStepKey, number> }): JSX.Element {
  const { t } = useTranslation();
  return (
    <nav className="step-pipeline" aria-label={t("projectCenter.band.pipelineLabel")} data-testid="step-pipeline">
      {FLOW_STEP_KEYS.map(k => (
        <Link
          key={k}
          href={FLOW_STEP[k].href}
          className="step-pipeline__seg"
          data-testid={`pipeline-${k}`}
          style={{ ...scStyle(FLOW_STEP[k].color), flexGrow: counts[k] }}
        >
          <span className="step-pipeline__bar" aria-hidden="true" />
          <span className="step-pipeline__label"><b>{counts[k]}</b> {t(`projectCenter.steps.${k}`)}</span>
        </Link>
      ))}
    </nav>
  );
}
