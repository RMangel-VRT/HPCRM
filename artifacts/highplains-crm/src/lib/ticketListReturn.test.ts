import { describe, expect, it } from "vitest";
import {
  isSafeOriginUrl,
  isProjectCenterOriginUrl,
  validateProjectCenterReturnUrl,
  projectCenterOriginMeta,
  projectCenterRequestHref,
  projectCenterJobHref,
  projectCenterEstimateHref,
  projectCenterNewRequestHref,
} from "./ticketListReturn";

const O = "https://crm.test";
const ok = (p: string) => isSafeOriginUrl(new URL(p, O), O);

describe("safe ticket return origins", () => {
  it("keeps existing Tickets list origins", () => {
    expect(ok("/dashboard/tickets")).toBe(true);
    expect(ok("/dashboard/tickets?view=kanban-type&q=x&completedPage=2")).toBe(true);
    expect(ok("/dashboard/tickets?view=billing")).toBe(false);
    expect(ok("/dashboard/tickets?evil=1")).toBe(false);
  });
  it("accepts Billing and My Tickets invoice/other tabs only", () => {
    expect(ok("/dashboard/billing")).toBe(true);
    expect(ok("/dashboard/invoicing")).toBe(true);
    expect(ok("/dashboard/tickets/my?tab=invoice")).toBe(true);
    expect(ok("/dashboard/tickets/my?tab=other")).toBe(true);
  });
  it("accepts Project Center and Estimates views strictly", () => {
    expect(ok("/dashboard/projects")).toBe(true);
    expect(ok("/dashboard/projects?view=all")).toBe(true);
    expect(ok("/dashboard/projects?view=work")).toBe(true);
    expect(ok("/dashboard/projects?view=ready_to_schedule")).toBe(true);
    expect(ok("/dashboard/projects?view=scheduled")).toBe(true);
    expect(ok("/dashboard/projects?view=in_progress")).toBe(true);
    expect(ok("/dashboard/projects?view=needs_billing")).toBe(true);
    expect(ok("/dashboard/projects?view=closed")).toBe(true);
    expect(ok("/dashboard/estimates")).toBe(true);
    expect(ok("/dashboard/estimates?stage=requests")).toBe(true);
    expect(ok("/dashboard/estimates?stage=estimates")).toBe(true);
    expect(ok("/dashboard/estimates/builder")).toBe(true);
    expect(ok("/dashboard/estimates/builder?status=open")).toBe(true);
    expect(ok("/dashboard/estimates/builder?status=sent")).toBe(true);
    expect(ok("/dashboard/estimates/builder?status=accepted")).toBe(true);
    expect(ok("/dashboard/estimates/builder?status=declined")).toBe(true);
    expect(ok("/dashboard/estimates/builder?status=void")).toBe(true);
  });
  it("rejects unsafe, foreign, or unknown variants", () => {
    expect(ok("/dashboard/billing?x=1")).toBe(false);
    expect(ok("/dashboard/invoicing?x=1")).toBe(false);
    expect(ok("/dashboard/tickets/my")).toBe(false);
    expect(ok("/dashboard/tickets/my?tab=evil")).toBe(false);
    expect(ok("/dashboard/tickets/my?tab=invoice&q=1")).toBe(false);
    expect(ok("/dashboard/tickets/my?tab=invoice&tab=other")).toBe(false);
    expect(ok("/dashboard/users")).toBe(false);
    expect(ok("/dashboard/projects?view=evil")).toBe(false);
    expect(ok("/dashboard/projects?view=work&evil=1")).toBe(false);
    expect(ok("/dashboard/projects?view=work&view=closed")).toBe(false);
    expect(ok("/dashboard/estimates?stage=evil")).toBe(false);
    expect(ok("/dashboard/estimates?stage=requests&extra=1")).toBe(false);
    expect(ok("/dashboard/estimates/builder?status=bogus")).toBe(false);
    expect(ok("/dashboard/estimates/builder?status=open&status=sent")).toBe(false);
    expect(isSafeOriginUrl(new URL("https://evil.test/dashboard/billing"), O)).toBe(false);
    expect(isProjectCenterOriginUrl(new URL("https://evil.test/dashboard/projects"), O)).toBe(false);
    expect(isProjectCenterOriginUrl(new URL("/dashboard/tickets", O), O)).toBe(false);
  });

  it("validates Project Center ?return= params and rejects open redirects", () => {
    expect(validateProjectCenterReturnUrl("/dashboard/projects?view=needs_billing", O)).toBe("/dashboard/projects?view=needs_billing");
    expect(validateProjectCenterReturnUrl("/dashboard/estimates?stage=requests", O)).toBe("/dashboard/estimates?stage=requests");
    expect(validateProjectCenterReturnUrl("/dashboard/estimates/builder?status=open", O)).toBe("/dashboard/estimates/builder?status=open");
    expect(validateProjectCenterReturnUrl("https://evil.test/dashboard/projects", O)).toBeNull();
    expect(validateProjectCenterReturnUrl("//evil.test/dashboard/projects", O)).toBeNull();
    expect(validateProjectCenterReturnUrl("/\\evil.test", O)).toBeNull();
    expect(validateProjectCenterReturnUrl("/dashboard/tickets", O)).toBeNull();
    expect(validateProjectCenterReturnUrl("/dashboard/projects?view=invalid", O)).toBeNull();
    expect(validateProjectCenterReturnUrl(null, O)).toBeNull();
  });

  it("builds Project Center detail, builder, and new-request hrefs with validated return URLs", () => {
    expect(projectCenterRequestHref("t1", "/dashboard/estimates?stage=requests")).toBe(
      "/dashboard/projects/requests/t1?return=%2Fdashboard%2Festimates%3Fstage%3Drequests",
    );
    expect(projectCenterRequestHref("t1", "https://evil.test")).toBe("/dashboard/projects/requests/t1");
    expect(projectCenterJobHref("t2", "/dashboard/projects?view=needs_billing", { billWork: true, hash: "project-billing" })).toBe(
      "/dashboard/projects/jobs/t2?bill=work&return=%2Fdashboard%2Fprojects%3Fview%3Dneeds_billing#project-billing",
    );
    expect(projectCenterEstimateHref("e1", "/dashboard/estimates/builder?status=sent")).toBe(
      "/dashboard/estimates/builder/e1?return=%2Fdashboard%2Festimates%2Fbuilder%3Fstatus%3Dsent",
    );
    expect(projectCenterNewRequestHref({ returnUrl: "/dashboard/projects?view=work", assigneeName: "Ben Cole" })).toBe(
      "/dashboard/projects/requests/new?return=%2Fdashboard%2Fprojects%3Fview%3Dwork&assigneeName=Ben+Cole",
    );
  });

  it("maps validated Project Center origins to their step label, rail key, and fallback", () => {
    expect(projectCenterOriginMeta("/dashboard/estimates?stage=requests")).toMatchObject({
      labelKey: "projectCenter.steps.requests",
      railKey: "requests",
      step: "requests",
    });
    expect(projectCenterOriginMeta("/dashboard/estimates/builder?status=open")).toMatchObject({
      labelKey: "projectCenter.subs.estDrafts",
      railKey: "est_drafts",
      step: "estimates",
    });
    expect(projectCenterOriginMeta("/dashboard/projects?view=needs_billing")).toMatchObject({
      labelKey: "projectCenter.steps.billing",
      railKey: "needs_billing",
      step: "billing",
    });
    expect(projectCenterOriginMeta(null)).toEqual({
      href: "/dashboard/projects",
      labelKey: "projectCenter.allProjects",
      railKey: "all",
      step: undefined,
    });
  });
});
