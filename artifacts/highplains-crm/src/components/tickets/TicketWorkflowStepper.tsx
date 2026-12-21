import { Lock } from "lucide-react";
import { deriveStatusState, STATUS_STATE_VAR, type TicketStatusIdentity } from "@shared/ticketVisuals";

export interface StepperStatus extends TicketStatusIdentity {
  id: string;
  name: string;
  displayOrder: number;
}

export interface StepperHistoryEntry {
  fromStatusId?: string | null;
  toStatusId?: string | null;
}

export function getFilteredWorkflowStatuses<T extends StepperStatus>(
  sortedStatuses: readonly T[],
  options: {
    isRfp: boolean;
    rfpStage?: string | null;
    currentStatusId?: string | null;
    statusHistory: readonly StepperHistoryEntry[];
  },
): T[] {
  if (!options.isRfp) return [...sortedStatuses];
  return sortedStatuses.filter(s => {
    if (s.statusKey === "waiting_info") {
      return (
        s.id === options.currentStatusId ||
        options.statusHistory.some(h => h.fromStatusId === s.id || h.toStatusId === s.id)
      );
    }
    return options.rfpStage === "closed_lost"
      ? !["awarded", "onboarding", "closed_won"].includes(s.statusKey ?? "")
      : s.statusKey !== "closed_lost";
  });
}

interface TicketWorkflowStepperProps<T extends StepperStatus> {
  filteredStatuses: readonly T[];
  sortedStatuses: readonly T[];
  currentStatusId: string | null | undefined;
  statusHistory: readonly StepperHistoryEntry[];
  hue: string;
  isRfp?: boolean;
  lockedStatusIds?: ReadonlySet<string>;
  expanded: boolean;
  onExpand: () => void;
  onSelectStatus: (statusId: string) => void;
  testIdPrefix?: string;
}

export function TicketWorkflowStepper<T extends StepperStatus>({
  filteredStatuses,
  sortedStatuses,
  currentStatusId,
  statusHistory,
  hue,
  isRfp = false,
  lockedStatusIds,
  expanded,
  onExpand,
  onSelectStatus,
  testIdPrefix = "card-status",
}: TicketWorkflowStepperProps<T>) {
  if (filteredStatuses.length === 0) return null;

  const progressIndex = filteredStatuses.findIndex(s => s.id === currentStatusId);
  const visitedIds = new Set(statusHistory.map(h => h.toStatusId));
  const currentStatusOrder =
    sortedStatuses.find(s => s.id === currentStatusId)?.displayOrder ?? 0;

  const getStepState = (status: T) => {
    const isCurrent = status.id === currentStatusId;
    const isCompleted =
      visitedIds.has(status.id) &&
      !isCurrent &&
      parseInt(String(status.displayOrder), 10) <= parseInt(String(currentStatusOrder), 10);
    return { isCurrent, isCompleted, isPending: !isCompleted && !isCurrent };
  };

  const getStepColor = (status: T) => {
    const { isCurrent, isCompleted } = getStepState(status);
    if (isCompleted) return `color-mix(in srgb, ${hue} 78%, var(--border))`;
    if (isCurrent) return STATUS_STATE_VAR[deriveStatusState(status)];
    return "var(--border)";
  };

  const collapsedItems: Array<
    { kind: "step"; index: number } | { kind: "more"; count: number; afterIndex: number }
  > = [];
  if (filteredStatuses.length > 8 && !expanded) {
    const shownIndexes = Array.from(
      new Set([
        0,
        progressIndex - 1,
        progressIndex,
        progressIndex + 1,
        filteredStatuses.length - 1,
        ...(isRfp ? [filteredStatuses.findIndex(s => s.statusKey === "waiting_info")] : []),
      ]),
    )
      .filter(index => index >= 0 && index < filteredStatuses.length)
      .sort((a, b) => a - b);
    let previousIndex = -1;
    shownIndexes.forEach(index => {
      if (index > previousIndex + 1) {
        collapsedItems.push({
          kind: "more",
          count: index - previousIndex - 1,
          afterIndex: previousIndex,
        });
      }
      collapsedItems.push({ kind: "step", index });
      previousIndex = index;
    });
  }

  const renderStepLabel = (status: T, index: number, compact = false) => {
    const { isCurrent, isCompleted } = getStepState(status);
    const isLocked = !!lockedStatusIds?.has(status.id) && !isCurrent && !isCompleted;
    const stepColor = getStepColor(status);
    const waitingOverlay =
      status.actionType === "waiting"
        ? "repeating-linear-gradient(135deg, transparent 0 3px, rgba(255,255,255,.55) 3px 6px)"
        : undefined;

    return (
      <button
        type="button"
        key={status.id}
        className={`group min-w-0 text-left ${compact ? "flex flex-col items-center gap-1" : "flex-1"} ${isLocked ? "opacity-65" : ""}`}
        onClick={() => onSelectStatus(status.id)}
        data-testid={`${testIdPrefix}-${status.id}`}
        data-estimate-locked={isLocked ? "true" : undefined}
        aria-current={isCurrent ? "step" : undefined}
      >
        {compact ? (
          <>
            <span
              className={`${isCurrent ? "h-[11px] w-[11px]" : "h-[9px] w-[9px]"} rounded-full transition-transform group-hover:scale-125`}
              style={{
                background: stepColor,
                boxShadow: isCurrent
                  ? `0 0 0 3px color-mix(in srgb, ${stepColor} 26%, transparent)`
                  : undefined,
              }}
            />
            <span
              className={`max-w-[5.75rem] text-center text-[10px] leading-3 line-clamp-2 ${isCurrent ? "font-semibold text-foreground" : "text-muted-foreground"}`}
            >
              {isLocked && <Lock className="mr-0.5 inline h-2.5 w-2.5 align-[-1px]" aria-hidden="true" />}
              {index + 1}. {status.name}
            </span>
          </>
        ) : (
          <>
            <span
              className="block h-[5px] rounded-full transition-shadow"
              style={{
                background: waitingOverlay ? `${waitingOverlay}, ${stepColor}` : stepColor,
                boxShadow: isCurrent
                  ? `0 0 0 3px color-mix(in srgb, ${stepColor} 26%, transparent)`
                  : undefined,
              }}
            />
            <span
              className={`mt-2 block line-clamp-2 text-center text-xs leading-4 ${isCurrent ? "font-semibold text-foreground" : isCompleted ? "text-foreground/80" : "text-muted-foreground"}`}
            >
              {isLocked && <Lock className="mr-1 inline h-3 w-3 align-[-2px]" aria-hidden="true" />}
              {index + 1}. {status.name}
            </span>
          </>
        )}
      </button>
    );
  };

  return (
    <div className="space-y-2">
      <p className="text-[11px] font-semibold tracking-[0.12em] text-muted-foreground">
        PROGRESS · {progressIndex + 1} OF {filteredStatuses.length}
      </p>

      {filteredStatuses.length <= 8 || expanded ? (
        <div className="flex gap-2 px-1 pt-1">
          {filteredStatuses.map((status, index) => renderStepLabel(status, index))}
        </div>
      ) : (
        <div className="flex items-start gap-2 overflow-x-auto px-1 py-2">
          {collapsedItems.map((item, itemIndex) => (
            <div
              key={
                item.kind === "step"
                  ? filteredStatuses[item.index].id
                  : `more-${item.afterIndex}`
              }
              className="flex items-center gap-2"
            >
              {itemIndex > 0 && (
                <span
                  className="h-[1.5px] w-5 shrink-0"
                  style={{
                    background:
                      item.kind === "step" && item.index <= progressIndex
                        ? `color-mix(in srgb, ${hue} 70%, var(--border))`
                        : "var(--border)",
                  }}
                />
              )}
              {item.kind === "step" ? (
                renderStepLabel(filteredStatuses[item.index], item.index, true)
              ) : (
                <button
                  type="button"
                  className="rounded-full border border-dashed px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted"
                  onClick={onExpand}
                >
                  +{item.count} more
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
