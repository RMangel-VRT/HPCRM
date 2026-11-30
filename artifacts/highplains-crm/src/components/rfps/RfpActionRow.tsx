import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowRight, ChevronRight, Clock, FilePlus2, FileSignature, MoreHorizontal, PhoneCall, UserPlus } from "lucide-react";
import type { RfpActionTicket } from "@shared/schema";
import { draftContract, formatDollars, formatRfpDate, hasLiveRfpContract, primaryContract, responseDueIn, rfpMessage, rfpAnswerKey } from "@/lib/rfpActionList";
import { RfpRowDetails } from "@/components/rfps/RfpRowDetails";
import { StatusPill } from "@/components/contracts/ContractBadges";
import { ticketHue } from "@/components/TicketIdentity";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export interface RfpMember { id: string; name: string }
const RED = "hsl(var(--est-danger))";
const AMBER = "hsl(var(--est-warn))";
const INTERACTIVE = "a,button,input,select,textarea,[role='menuitem'],[role='menu'],[data-no-toggle]";

export const rfpTicketHref = (id: string) => `/dashboard/tickets/${encodeURIComponent(id)}?from=rfps`;

function AssignMenu({ members, onPick, disabled, testId, trigger, meId }: { members: RfpMember[]; onPick: (m: RfpMember) => void; disabled: boolean; testId: string; trigger: ReactNode; meId: string }) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid={`${testId}-menu`}>
        <DropdownMenuLabel>{t("rfpActions.actions.assignTo")}</DropdownMenuLabel>
        {members.length === 0 && <DropdownMenuItem disabled>{t("rfpActions.actions.noTeam")}</DropdownMenuItem>}
        {members.map((m) => (
          <DropdownMenuItem key={m.id} onSelect={() => onPick(m)} data-testid={`${testId}-${m.id}`}>
            {m.id === meId ? t("rfpActions.actions.me", { name: m.name }) : m.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RfpActionRow(props: {
  ticket: RfpActionTicket; busy: boolean; members: RfpMember[]; meId: string; today: string; open: boolean;
  onToggle: (id: string) => void; onFollowUp: (t: RfpActionTicket) => void; onAssign: (t: RfpActionTicket, m: RfpMember) => void;
  onBeforeNavigate: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { ticket: r, busy, open } = props;
  const lang = i18n.language;
  const na = r.nextAction;
  const customer = r.customer?.name ?? t("rfpActions.noProperty");
  const service = r.answers?.service_request_type;
  const [rk, rp] = rfpMessage(na.reason, lang);
  const reasonText = t(rk, rp);
  const detailText = na.detail ? t(...rfpMessage(na.detail, lang)) : null;
  const href = rfpTicketHref(r.id);
  const hue = ticketHue({ typeKey: "rfp_request", name: "RFP" });
  const contract = primaryContract(r);
  const dueIn = responseDueIn(r, props.today);
  const due = r.answers?.proposal_due_date;
  const panelId = `rfp-panel-${r.id}`;

  const toggleFromClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest(INTERACTIVE) && target.closest(INTERACTIVE) !== e.currentTarget) return;
    props.onToggle(r.id);
  };
  const toggleFromKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault(); props.onToggle(r.id);
  };

  let primary: ReactNode;
  const draft = draftContract(r);
  if (na.bucket === "start" && !r.assignee) {
    primary = <AssignMenu members={props.members} meId={props.meId} disabled={busy} onPick={(m) => props.onAssign(r, m)} testId={`assign-${r.id}`}
      trigger={<Button size="sm" disabled={busy} data-testid={`act-${r.id}`} data-action="assign"><UserPlus className="mr-1.5 h-3.5 w-3.5" />{t("rfpActions.actions.assign")}</Button>} />;
  } else if (na.bucket === "follow_up") {
    primary = <Button size="sm" onClick={() => props.onFollowUp(r)} disabled={busy} data-testid={`act-${r.id}`} data-action="followUp"><PhoneCall className="mr-1.5 h-3.5 w-3.5" />{t("rfpActions.actions.logFollowUp")}</Button>;
  } else if (na.bucket === "draft" && !hasLiveRfpContract(r.contracts)) {
    primary = <Button size="sm" asChild><Link href={`/dashboard/contracts/new?fromRfp=${encodeURIComponent(r.id)}`} data-testid={`act-${r.id}`} data-action="createContract">
      <FilePlus2 className="mr-1.5 h-3.5 w-3.5" />{t("rfpActions.actions.createContract")}</Link></Button>;
  } else if (na.bucket === "draft" && draft) {
    primary = <Button size="sm" asChild><Link href={`/dashboard/contracts/${encodeURIComponent(draft.agreementId)}`} data-testid={`act-${r.id}`} data-action="openContract">
      <FileSignature className="mr-1.5 h-3.5 w-3.5" />{t("rfpActions.actions.openContract")}</Link></Button>;
  } else {
    primary = <Button size="sm" variant="outline" asChild><Link href={href} onClick={props.onBeforeNavigate} data-testid={`act-${r.id}`} data-action="openTicket">
      {t("rfpActions.actions.openTicket")}<ArrowRight className="ml-1.5 h-3.5 w-3.5" /></Link></Button>;
  }

  const band = open ? hue : na.urgency === "red" ? RED : na.urgency === "amber" ? AMBER : "transparent";
  return (
    <li className={cn("border-b last:border-b-0", open ? "rfp-open" : na.bucket === "waiting" ? "bg-muted/20" : "bg-card")}
      style={{ boxShadow: `inset 4px 0 0 ${band}` }} data-testid={`row-${r.id}`} data-bucket={na.bucket} data-urgency={na.urgency ?? "none"} data-open={open ? "true" : "false"}>
      <div role="button" tabIndex={0} aria-expanded={open} aria-controls={open ? panelId : undefined}
        aria-label={t("rfpActions.toggleRow", { customer })} onClick={toggleFromClick} onKeyDown={toggleFromKey}
        className="grid cursor-pointer items-center gap-x-4 gap-y-2 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,1.5fr)_232px]"
        data-testid={`toggle-${r.id}`}>
        <div className="flex min-w-0 items-start gap-2">
          <ChevronRight aria-hidden className={cn("mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")} />
          <div className="min-w-0">
            <Link href={href} onClick={props.onBeforeNavigate} className="block truncate text-sm font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid={`link-ticket-${r.id}`}>{customer}</Link>
            <div className="truncate text-[13px] text-muted-foreground" data-testid={`text-service-${r.id}`}>{service ? t(rfpAnswerKey("service", service), { defaultValue: service }) : r.title}</div>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground" data-testid={`text-stage-${r.id}`}>{t(`rfpLadder.step.${r.statusKey}`, { defaultValue: r.statusName })}</span>
          {contract && <span className="inline-flex items-center gap-1.5" data-testid={`text-contract-${r.id}`}>
            <StatusPill status={contract.displayStatus} />
            {contract.annualPriceCents != null && <span className="font-semibold tabular-nums">{formatDollars(contract.annualPriceCents, lang)}</span>}
          </span>}
          {due && dueIn !== null && <span className={cn("tabular-nums", dueIn <= 7 ? "font-semibold text-[hsl(var(--est-danger))]" : "text-muted-foreground")}
            data-testid={`text-due-${r.id}`} data-soon={dueIn <= 7 ? "true" : "false"}>{t("rfpActions.dueOn", { date: formatRfpDate(due, lang, props.today) })}</span>}
        </div>
        <div className="min-w-0 text-xs">
          <div className={cn("flex items-center gap-1.5 font-semibold", na.urgency === "red" ? "text-[hsl(var(--est-danger))]" : na.urgency === "amber" ? "text-[hsl(var(--est-warn))]" : "text-foreground")}
            data-testid={`text-reason-${r.id}`}>
            {na.urgency ? <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden /> : <Clock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />}
            <span className="truncate">{reasonText}</span>
          </div>
          {detailText && <div className="mt-0.5 truncate text-muted-foreground" data-testid={`text-detail-${r.id}`}>{detailText}</div>}
          <div className="mt-0.5 text-muted-foreground" data-testid={`text-assignee-${r.id}`}>{r.assignee?.name ?? t("rfpActions.unassigned")}</div>
        </div>
        <div className="flex items-center justify-end gap-1.5" data-no-toggle>
          <div className="w-[176px] [&>*]:w-full">{primary}</div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={t("rfpActions.actions.more", { customer })} data-testid={`menu-${r.id}`}>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" data-testid={`menu-content-${r.id}`}>
              <DropdownMenuItem asChild><Link href={href} onClick={props.onBeforeNavigate} data-testid={`menu-ticket-${r.id}`}>{t("rfpActions.actions.openTicket")}</Link></DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger disabled={busy} data-testid={`menu-assign-${r.id}`}>{t("rfpActions.actions.assignToMenu")}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {props.members.length === 0 && <DropdownMenuItem disabled>{t("rfpActions.actions.noTeam")}</DropdownMenuItem>}
                  {props.members.map((m) => (
                    <DropdownMenuItem key={m.id} disabled={m.id === r.assignee?.id} onSelect={() => props.onAssign(r, m)} data-testid={`menu-assign-${r.id}-${m.id}`}>
                      {m.id === props.meId ? t("rfpActions.actions.me", { name: m.name }) : m.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem disabled={busy} onSelect={() => props.onFollowUp(r)} data-testid={`menu-follow-up-${r.id}`}>{t("rfpActions.actions.logFollowUp")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {open && <div id={panelId}>
        <RfpRowDetails row={r} today={props.today} ticketHref={href} onBeforeNavigate={props.onBeforeNavigate} />
      </div>}
    </li>
  );
}
