import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Building2, ChevronDown, ChevronRight, Plus, Wrench, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/hooks/use-auth";
import { guardLinkClick } from "@/lib/unsavedGuard";
import { apiRequest } from "@/lib/queryClient";

/** The customer whose pages are open, or null. Mirrors the app's customer-detail routes. */
export function customerIdFromLocation(location: string): string | null {
  const match = /^\/dashboard\/customers\/([^/?#]+)(?:[/?#]|$)/.exec(location);
  if (!match || ["map", "new", "by-qb"].includes(match[1])) return null;
  return decodeURIComponent(match[1]);
}

/** Adds the customer to a New destination; the target pages preselect it. */
export function withCustomer(href: string, customerId: string | null): string {
  if (!customerId) return href;
  return `${href}${href.includes("?") ? "&" : "?"}customerId=${encodeURIComponent(customerId)}`;
}

function Row({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="flex flex-col min-w-0">
      <span className="text-sm">{label}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

export default function TopbarMenus() {
  const { user } = useAuth();
  const { t } = useTranslation();
  const [taskOpen, setTaskOpen] = useState(false);
  const [location] = useLocation();
  const pageCustomerId = customerIdFromLocation(location);
  // Removing the chip applies to this customer only; another customer's pages bring it back.
  const [removedFor, setRemovedFor] = useState<string | null>(null);
  const allowed = !!user && !user.isSuperAdminBool && (user.accessRole === "admin" || user.accessRole === "office");
  // Same key and request as the customer page, so the name usually comes from its cache.
  const customerQuery = useQuery<{ id: string; name: string }>({
    queryKey: ["/api/customers", pageCustomerId, user?.activeCompanyId, user?.id],
    enabled: allowed && !!pageCustomerId && !!user?.activeCompanyId,
    queryFn: async ({ signal }) => (await apiRequest("GET", `/api/customers/${pageCustomerId}`, undefined,
      { headers: { "X-Company-Id": user!.activeCompanyId }, signal })).json(),
  });

  if (!user || !allowed) return null;
  const customer = pageCustomerId && removedFor !== pageCustomerId && customerQuery.data?.id === pageCustomerId
    ? customerQuery.data : null;
  const customerId = customer?.id ?? null;

  const tools = [
    { id: "visual-scope", href: "/dashboard/tools/visual-scope", label: t("topbar.visualScope") },
    { id: "crew-worksheets", href: "/dashboard/tools/crew-worksheets", label: t("topbar.crewWorksheets"), hint: t("topbar.crewWorksheetsHint") },
    { id: "plant-library", href: "/dashboard/estimates/catalogs/plants", label: t("topbar.plantLibrary") },
  ];
  const tasks = [
    { id: "contract", href: withCustomer("/dashboard/tickets/new?workType=contract", customerId), label: t("topbar.contractWork"), hint: t("topbar.contractWorkHint") },
    { id: "extra-work", href: withCustomer("/dashboard/tickets/new?workType=extra_work", customerId), label: t("topbar.billableWork"), hint: t("topbar.billableWorkHint") },
    { id: "todo", href: withCustomer("/dashboard/tickets/new?workType=admin", customerId), label: t("topbar.todo"), hint: t("topbar.todoHint") },
  ];

  return (
    <div className="flex items-center gap-1 sm:gap-2" onClickCapture={guardLinkClick as never}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="gap-1.5" data-testid="button-topbar-tools" aria-label={t("topbar.tools")}>
            <Wrench className="w-4 h-4" />
            <span className="hidden sm:inline">{t("topbar.tools")}</span>
            <ChevronDown className="w-3.5 h-3.5 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          {tools.map((tool) => (
            <DropdownMenuItem key={tool.id} asChild data-testid={`menu-tools-${tool.id}`}>
              <Link href={tool.href} className="cursor-pointer">
                <Row label={tool.label} hint={tool.hint} />
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu onOpenChange={(o) => { if (!o) setTaskOpen(false); }}>
        <DropdownMenuTrigger asChild>
          <Button size="sm" className="gap-1.5" data-testid="button-topbar-new">
            <Plus className="w-4 h-4" />
            <span>{t("topbar.new")}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          {customer && (
            <>
              <div className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">{t("headerBar.new.forCustomer")}</div>
              <DropdownMenuItem
                onSelect={(e) => { e.preventDefault(); setRemovedFor(customer.id); }}
                data-testid="chip-new-customer"
                aria-label={t("headerBar.new.removeCustomer", { name: customer.name })}
                className="mx-1 mb-1 cursor-pointer justify-between gap-2 rounded-full border bg-muted/50 px-3 py-1"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Building2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate text-sm font-medium" data-testid="text-new-customer-name">{customer.name}</span>
                </span>
                <X aria-hidden="true" className="h-3.5 w-3.5 shrink-0 opacity-70" />
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem
            onSelect={(e) => { e.preventDefault(); setTaskOpen((v) => !v); }}
            data-testid="menu-new-task"
            aria-expanded={taskOpen}
            className="cursor-pointer justify-between"
          >
            <span className="text-sm">{t("topbar.task")}</span>
            {taskOpen ? <ChevronDown className="w-4 h-4 opacity-60" /> : <ChevronRight className="w-4 h-4 opacity-60" />}
          </DropdownMenuItem>
          {taskOpen && tasks.map((task) => (
            <DropdownMenuItem key={task.id} asChild data-testid={`menu-new-task-${task.id}`}>
              <Link href={task.href} className="cursor-pointer pl-6">
                <Row label={task.label} hint={task.hint} />
              </Link>
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem asChild data-testid="menu-new-estimate-request">
            <Link href={withCustomer("/dashboard/projects/requests/new", customerId)} className="cursor-pointer">
              <Row label={t("topbar.estimateRequest")} />
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild data-testid="menu-new-contract">
            <Link href={withCustomer("/dashboard/contracts/new", customerId)} className="cursor-pointer">
              <Row label={t("topbar.contract")} hint={t("topbar.contractHint")} />
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild data-testid="menu-new-more">
            <Link href={withCustomer("/dashboard/tickets/new", customerId)} className="cursor-pointer">
              <Row label={t("topbar.more")} hint={t("topbar.moreHint")} />
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
