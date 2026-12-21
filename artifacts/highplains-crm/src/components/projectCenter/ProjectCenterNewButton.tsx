import { useState } from "react";
import { useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { ChevronDown, FilePlus2, Plus, Calculator } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { scopeOf } from "@/lib/estimateSettings";
import { projectCenterNewRequestHref } from "@/lib/ticketListReturn";
import { NewEstimateDialog } from "@/components/estimates/NewEstimateDialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface ProjectCenterNewButtonProps {
  /** Originating Project Center URL so the request form and builder return here. */
  returnUrl?: string | null;
  /** Optional assignee user ID to pre-fill on the native request form. */
  assigneeId?: string | null;
  /** Optional assignee display name to pre-fill when the page filters by manager name. */
  assigneeName?: string | null;
  /** Which action the primary half triggers directly (default: "request"). */
  primary?: "request" | "estimate";
}

/**
 * Shared "New" split button shown in the Project Center header across All projects
 * and every step view:
 * - Estimate request -> native Project Center request form (/dashboard/projects/requests/new)
 * - Estimate -> existing New estimate dialog -> Estimate Builder
 */
export function ProjectCenterNewButton({
  returnUrl,
  assigneeId,
  assigneeName,
  primary = "request",
}: ProjectCenterNewButtonProps) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const [estimateOpen, setEstimateOpen] = useState(false);

  if (!user || !["admin", "office"].includes(user.accessRole ?? "") || !user.activeCompanyId) {
    return null;
  }

  const requestHref = projectCenterNewRequestHref({
    returnUrl,
    assigneeId: assigneeId || null,
    assigneeName: assigneeName || null,
  });

  const openRequest = () => navigate(requestHref);
  const openEstimate = () => setEstimateOpen(true);

  return (
    <>
      <div className="inline-flex items-center rounded-md shadow-xs" data-testid="project-center-new-split">
        <Button
          type="button"
          size="sm"
          className="rounded-r-none border-r border-primary-foreground/20"
          onClick={primary === "estimate" ? openEstimate : openRequest}
          data-testid="button-project-center-new"
        >
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          {t("projectCenter.newButton.label")}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="sm"
              className="rounded-l-none px-2"
              aria-label={t("projectCenter.newButton.moreOptions")}
              data-testid="button-project-center-new-menu"
            >
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56" data-testid="menu-project-center-new">
            <DropdownMenuItem onSelect={openRequest} data-testid="menu-new-estimate-request">
              <Calculator className="mr-2 h-4 w-4" aria-hidden="true" />
              {t("projectCenter.newButton.estimateRequest")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={openEstimate} data-testid="menu-new-estimate">
              <FilePlus2 className="mr-2 h-4 w-4" aria-hidden="true" />
              {t("projectCenter.newButton.estimate")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <NewEstimateDialog
        open={estimateOpen}
        onClose={() => setEstimateOpen(false)}
        companyId={user.activeCompanyId}
        scope={scopeOf(user)}
        returnUrl={returnUrl}
      />
    </>
  );
}
