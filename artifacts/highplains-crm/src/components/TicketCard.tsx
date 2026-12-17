import { Card, CardContent } from "@/components/ui/card";
import { useTranslation } from "react-i18next";
import { isNeedsSchedulingStatus } from "@/lib/schedulingStatus";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ChevronRight, CalendarDays, Check, User as UserIcon, MapPin, AlertCircle, Clock } from "lucide-react";
import { Link } from "wouter";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import type { Ticket, Customer, User as UserType } from "@shared/schema";
import type { WorkType } from "@shared/schema";
import { WORK_TYPE_CATALOG } from "@shared/workTypeCatalog";
import { TicketStatusPill, TicketTypeBadge, ticketHue } from "@/components/TicketIdentity";
import { isSeededTicketType, taskWorkflowStatuses, resolveDisplayTicketType } from "@shared/ticketVisuals";
import type { TicketLinkSummary } from "@shared/ticketLinks";
import { InvoiceLinkChip, InvoiceParentLine } from "./TicketLinkDisplay";

const WAITING_CATEGORY_LABELS: Record<string, string> = {
  customer: "Customer",
  vendor: "Vendor",
  internal: "Internal",
  other: "Other",
};

// Types from @shared/schema are `any` (drizzle-stub). Fields are written out
// explicitly so they are actually checked. Do not replace with a schema import
// or intersect with one — `any & T` is `any`.
export interface TicketWithDetails extends Ticket {
  linkSummary?: TicketLinkSummary;
  ticketType?: { id: string; name: string; color: string | null; typeKey?: string | null };
  currentStatus?: {
    id: string; name: string; color: string | null;
    statusKey?: string | null;
    actionType?: "needs_action" | "waiting" | null;
    isFinal?: "true" | "false" | null;
    waitingCategory?: "customer" | "vendor" | "internal" | "other" | null;
  };
  customer?: Customer;
}

// Types from @shared/schema are `any` (drizzle-stub). Fields are written out
// explicitly so they are actually checked. Do not replace with a schema import
// or intersect with one — `any & T` is `any`.
export interface TicketCardProps {
  ticket: TicketWithDetails;
  formatDueDate: (date: Date | null | undefined) => { text: string; className: string } | null;
  usersMap?: Map<string, UserType>;
  schedulingStatusSet?: ReadonlySet<string>;
  selectionMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: () => void;
  showCustomer?: boolean;
  hideInternalId?: boolean;
  workflowStatuses?: {
    id: string; name: string; color: string | null; displayOrder: number;
    statusKey?: string | null;
    actionType?: "needs_action" | "waiting" | null;
    isFinal?: "true" | "false" | null;
  }[];
  onNavigate?: () => void;
}

export default function TicketCard({
  ticket,
  formatDueDate,
  usersMap,
  schedulingStatusSet,
  selectionMode,
  isSelected,
  onToggleSelect,
  showCustomer = true,
  hideInternalId = false,
  workflowStatuses = [],
  onNavigate,
}: TicketCardProps) {
  const { t } = useTranslation();
  const dueInfo = formatDueDate(ticket.dueDate);

  const createdDate = ticket.createdAt ? new Date(ticket.createdAt) : null;
  const createdLabel = createdDate
    ? createdDate.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        ...(createdDate.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
      })
    : null;

  const displayType = resolveDisplayTicketType(ticket.ticketType, ticket.currentStatus?.statusKey);
  const hue = ticketHue(displayType, ticket.currentStatus?.statusKey);
  workflowStatuses = taskWorkflowStatuses(workflowStatuses, ticket.ticketType, ticket.billingBehavior);

  const needsScheduling = isNeedsSchedulingStatus(schedulingStatusSet, ticket.currentStatusId);

  const cardInner = (
    <Card
      className={`hover-elevate active-elevate-2 cursor-pointer transition-colors ${isSelected ? "ring-2 ring-primary" : ""} ${needsScheduling ? "ring-2 ring-pink-500 dark:ring-pink-400 animate-pulse" : ""}`}
      data-testid={`card-ticket-${ticket.id}`}
    >
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          {selectionMode && (
            <div
              className="flex items-center justify-center pt-1"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onToggleSelect?.();
              }}
            >
              <Checkbox
                checked={isSelected}
                data-testid={`checkbox-ticket-${ticket.id}`}
              />
            </div>
          )}
          <div
            className="w-1.5 self-stretch rounded-full"
            style={{ backgroundColor: hue }}
          />

          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              {showCustomer && ticket.customer && (
                <div className="flex items-center gap-1.5 min-w-0">
                  <MapPin className="w-3 h-3 shrink-0 text-muted-foreground" />
                  <span className="truncate text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
                    {ticket.customer.name}
                  </span>
                </div>
              )}
              {!hideInternalId && <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground" data-testid={`text-ticket-id-${ticket.id}`}>
                #{ticket.id.slice(0, 8)}
              </span>}
              {!selectionMode && (
                <ChevronRight className="w-5 h-5 shrink-0 text-muted-foreground" />
              )}
            </div>

            <h3 className="mt-0.5 font-semibold text-base leading-tight line-clamp-2" data-testid={`text-ticket-title-${ticket.id}`}>
              {ticket.title}
            </h3>
            <InvoiceParentLine summary={ticket.linkSummary} typeKey={ticket.ticketType?.typeKey} />

            <div className="flex items-center gap-2 flex-wrap mt-2">
              <TicketTypeBadge
                type={displayType}
                statusKey={ticket.currentStatus?.statusKey}
                billingBehavior={ticket.billingBehavior}
                testId={`text-tickettype-${ticket.id}`}
              />
              {dueInfo?.text === "Overdue" && (
                <Badge
                  variant="destructive"
                  className="text-xs font-semibold"
                  data-testid={`badge-overdue-${ticket.id}`}
                >
                  Overdue
                </Badge>
              )}
              {!isSeededTicketType(ticket.ticketType, "task") && ticket.workType && WORK_TYPE_CATALOG[ticket.workType as WorkType] && (
                <Badge
                  variant={WORK_TYPE_CATALOG[ticket.workType as WorkType].badgeVariant}
                  className="text-xs font-normal"
                  data-testid={`badge-worktype-${ticket.id}`}
                >
                  {WORK_TYPE_CATALOG[ticket.workType as WorkType].billingLabel}
                </Badge>
              )}
              {needsScheduling && (
                <Badge
                  className="text-xs font-semibold bg-pink-500 text-white border-pink-600 dark:bg-pink-600 dark:border-pink-500"
                  data-testid={`badge-needs-scheduling-${ticket.id}`}
                >
                  {t("tickets.needsScheduling")}
                </Badge>
              )}
              {ticket.currentStatus && !ticket.completedAt && (
                ticket.currentStatus.actionType === "waiting" ? (
                  <Badge
                    className="text-xs font-normal bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-700 gap-1"
                    data-testid={`badge-action-type-waiting-${ticket.id}`}
                  >
                    <Clock className="w-3 h-3" />
                    Waiting{ticket.currentStatus.waitingCategory ? ` · ${WAITING_CATEGORY_LABELS[ticket.currentStatus.waitingCategory] || ticket.currentStatus.waitingCategory}` : ""}
                  </Badge>
                ) : (
                  <Badge
                    className="text-xs font-normal bg-blue-50 text-blue-700 border-blue-300 dark:bg-blue-950 dark:text-blue-300 dark:border-blue-700 gap-1"
                    data-testid={`badge-action-type-needs-action-${ticket.id}`}
                  >
                    <AlertCircle className="w-3 h-3" />
                    Needs Action
                  </Badge>
                )
              )}
              {isSeededTicketType(ticket.ticketType, "invoice") && ticket.invoiceCategory && (
                <Badge
                  variant="outline"
                  className={`text-xs font-normal ${
                    ticket.invoiceCategory === "snow"
                      ? "bg-blue-50 border-blue-300 text-blue-700 dark:bg-blue-950 dark:border-blue-700 dark:text-blue-300"
                      : "bg-amber-50 border-amber-300 text-amber-800 dark:bg-amber-950 dark:border-amber-700 dark:text-amber-300"
                  }`}
                  data-testid={`badge-invoice-category-${ticket.id}`}
                >
                  {ticket.invoiceCategory === "snow" ? "Snow" : "Maintenance"}
                </Badge>
              )}
            </div>

            <div className="flex items-center flex-wrap justify-between gap-2 mt-3 pt-3 border-t">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                {workflowStatuses.length > 0 && ticket.currentStatus && (() => {
                  const currentIndex = workflowStatuses.findIndex(s => s.id === ticket.currentStatusId);
                  const isOnFinalStep = currentIndex === workflowStatuses.length - 1;

                  return (
                    <div className="flex items-center min-w-0 overflow-hidden" data-testid={`workflow-progress-${ticket.id}`}>
                      {workflowStatuses.map((status, index) => {
                        const isCompleted = index < currentIndex || isOnFinalStep;
                        const isCurrent = index === currentIndex && !isOnFinalStep;
                        const isFirst = index === 0;

                        return (
                          <div key={status.id} className="flex items-center">
                            {!isFirst && (
                              <div
                                className="w-2 h-0.5 bg-muted-foreground/30 dark:bg-muted-foreground/20"
                                style={isCompleted || isCurrent || isOnFinalStep ? { backgroundColor: hue } : undefined}
                              />
                            )}

                            {isCurrent ? (
                              <span className="mx-0.5">
                                <TicketStatusPill
                                  status={status}
                                  testId={`badge-current-status-${ticket.id}`}
                                />
                              </span>
                            ) : (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <div
                                    className="w-2.5 h-2.5 rounded-full cursor-default transition-all shrink-0 bg-muted-foreground/30 dark:bg-muted-foreground/20"
                                    style={isCompleted ? { backgroundColor: hue } : undefined}
                                    data-testid={`bubble-status-${status.id}`}
                                  />
                                </TooltipTrigger>
                                <TooltipContent side="top" className="text-xs">
                                  <span
                                    className={isCompleted ? "" : "text-muted-foreground"}
                                    style={isCompleted ? { color: hue } : undefined}
                                  >
                                    {status.name}
                                    {isCompleted && " \u2713"}
                                  </span>
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                        );
                      })}

                      {isOnFinalStep && (
                        <>
                           <div className="w-2 h-0.5" style={{ backgroundColor: hue }} />
                          <Badge
                            variant="outline"
                             className="text-xs mx-0.5"
                             style={{ borderColor: "var(--ts-done)", color: "var(--ts-done)" }}
                            data-testid={`badge-complete-${ticket.id}`}
                          >
                            <Check className="w-3 h-3 mr-1" />
                            Complete
                          </Badge>
                        </>
                      )}
                    </div>
                  );
                })()}
                {workflowStatuses.length === 0 && ticket.currentStatus && (
                  <TicketStatusPill status={ticket.currentStatus} />
                )}
                <InvoiceLinkChip summary={ticket.linkSummary} />
                {dueInfo && dueInfo.text !== "Overdue" && (
                  <span className={`text-xs flex items-center gap-1 ${dueInfo.className}`}>
                    <CalendarDays className="w-3 h-3" />
                    {dueInfo.text}
                  </span>
                )}
                {createdLabel && (
                  <span className="text-xs text-muted-foreground" data-testid={`text-created-at-${ticket.id}`}>
                    Created {createdLabel}
                  </span>
                )}
              </div>

              {ticket.assignedToId && usersMap && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <Avatar className="w-6 h-6">
                    <AvatarFallback className="text-[10px] bg-muted">
                      <UserIcon className="w-3 h-3" />
                    </AvatarFallback>
                  </Avatar>
                  <span className="text-xs text-muted-foreground truncate max-w-[80px] hidden sm:inline" data-testid={`text-assignee-${ticket.id}`}>
                    {usersMap.get(ticket.assignedToId)?.name || usersMap.get(ticket.assignedToId)?.email?.split('@')[0] || 'Assigned'}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );

  if (selectionMode) {
    return (
      <div onClick={() => onToggleSelect?.()}>
        {cardInner}
      </div>
    );
  }

  return (
    <Link href={`/dashboard/tickets/${ticket.id}`} onClick={onNavigate}>
      {cardInner}
    </Link>
  );
}
