// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { StepBand, StepPipeline, StepTracker } from "./StepBand";
import i18n from "@/i18n";
import "@/test/domMatchers";
import type { ReactNode } from "react";

beforeEach(() => { void i18n.changeLanguage("en"); });
afterEach(cleanup);

const wrap = (ui: ReactNode) => render(<Router hook={memoryLocation({ path: "/dashboard/projects" }).hook}>{ui}</Router>);

describe("StepBand", () => {
  it("shows the step eyebrow with the extra label, the title, description and watermark", () => {
    wrap(<StepBand step="work" crumb="Project Center › Work" title="In progress" description="Accepted projects." extraEyebrow="In progress" trailing={<StepTracker step="work" />} />);
    expect(screen.getByTestId("step-band-eyebrow")).toHaveTextContent("Step 3 of 5 · Work · In progress");
    expect(screen.getByTestId("step-band-title")).toHaveTextContent("In progress");
    expect(screen.getByTestId("step-band-description")).toHaveTextContent("Accepted projects.");
    expect(screen.getByTestId("step-band-watermark")).toHaveTextContent("3");
    expect(screen.getByTestId("step-band")).toHaveAttribute("data-step", "work");
    expect(screen.getByTestId("step-band").getAttribute("style")).toContain("var(--stage-work)");
  });

  it("uses the app green and no watermark without a step", () => {
    wrap(<StepBand crumb="Project Center" title="All projects" description="Every accepted estimate." />);
    expect(screen.getByTestId("step-band")).toHaveAttribute("data-step", "all");
    expect(screen.getByTestId("step-band").getAttribute("style")).toBeNull();
    expect(screen.queryByTestId("step-band-watermark")).toBeNull();
    expect(screen.getByTestId("step-band-eyebrow")).toHaveTextContent("The project flow");
  });

  it("speaks Spanish", async () => {
    await i18n.changeLanguage("es");
    wrap(<StepBand step="billing" crumb="x" title="Por facturar" description="d" />);
    expect(screen.getByTestId("step-band-eyebrow")).toHaveTextContent("Paso 4 de 5 · Por facturar");
  });
});

describe("StepTracker", () => {
  it("marks past, current and future steps and links each to its step", () => {
    wrap(<StepTracker step="billing" />);
    const state = (k: string) => screen.getByTestId(`tracker-${k}`).getAttribute("data-state");
    expect(["requests", "estimates", "work", "billing", "closed"].map(state)).toEqual(["past", "past", "past", "current", "future"]);
    expect(screen.getByTestId("tracker-billing")).toHaveAttribute("aria-current", "step");
    expect(screen.getByTestId("tracker-billing")).toHaveTextContent("4Needs Billing");
    expect(screen.getByTestId("tracker-requests").querySelector("svg")).not.toBeNull();
    expect(screen.getByTestId("tracker-requests")).not.toHaveTextContent("1");
    expect(screen.getByTestId("tracker-closed")).toHaveTextContent("5");
    expect(screen.getByTestId("tracker-closed")).not.toHaveTextContent("Closed");
    expect(screen.getByTestId("tracker-work")).toHaveAttribute("href", "/dashboard/projects?view=work");
    expect(screen.getByTestId("tracker-requests")).toHaveAttribute("href", "/dashboard/estimates?stage=requests");
  });

  it("has no past steps on the first step", () => {
    wrap(<StepTracker step="requests" />);
    expect(screen.getByTestId("tracker-requests")).toHaveAttribute("data-state", "current");
    expect(screen.getByTestId("tracker-estimates")).toHaveAttribute("data-state", "future");
  });
});

describe("StepPipeline", () => {
  it("renders one segment per step sized by its count, linking to the step", () => {
    wrap(<StepPipeline counts={{ requests: 3, estimates: 7, work: 11, billing: 6, closed: 8 }} />);
    const segs = within(screen.getByTestId("step-pipeline")).getAllByRole("link");
    expect(segs.map(s => s.getAttribute("data-testid"))).toEqual(["pipeline-requests", "pipeline-estimates", "pipeline-work", "pipeline-billing", "pipeline-closed"]);
    expect(screen.getByTestId("pipeline-work")).toHaveTextContent("11 Work");
    expect((screen.getByTestId("pipeline-work") as HTMLElement).style.flexGrow).toBe("11");
    expect(screen.getByTestId("pipeline-billing")).toHaveAttribute("href", "/dashboard/projects?view=needs_billing");
    expect(screen.getByTestId("pipeline-closed")).toHaveAttribute("href", "/dashboard/projects?view=closed");
  });
});
