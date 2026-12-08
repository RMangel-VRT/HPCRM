import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { fetchJson, formatCents } from "@/lib/hardscapeCatalog";
import { ESTIMATES_API, formatDate } from "@/lib/estimateBuilder";
import type { EstimateListItemDto, EstimateTicketCandidateDto, EstimateWorkLocationConflict } from "@shared/schema";
import { StatusPill } from "./StatusPill";

export function TicketLinkDialog({
  open, onOpenChange, estimateId, companyId, customerName, currentTicketId, busy, error, onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  estimateId: string;
  companyId: string;
  customerName: string;
  currentTicketId: string | null;
  busy: boolean;
  error: string | null;
  onSelect: (ticketId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [search, setSearch] = useState("");
  const queryUrl = `${ESTIMATES_API}/${encodeURIComponent(estimateId)}/ticket-candidates${search.trim() ? `?q=${encodeURIComponent(search.trim())}` : ""}`;
  const candidates = useQuery<EstimateTicketCandidateDto[]>({
    queryKey: [ESTIMATES_API, "ticket-candidates", companyId, estimateId, search.trim()],
    queryFn: ({ signal }) => fetchJson(queryUrl, companyId, signal),
    enabled: open && !!companyId && !!estimateId,
    staleTime: 0,
  });

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) { if (!next) setSearch(""); onOpenChange(next); } }}>
      <DialogContent className="max-w-lg" data-testid="dialog-link-ticket">
        <DialogHeader>
          <DialogTitle>{currentTicketId ? t("estimateTicket.link.changeTitle") : t("estimateTicket.link.pickerTitle")}</DialogTitle>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("estimateTicket.link.searchPlaceholder")}
            className="pl-8"
            data-testid="input-ticket-candidate-search"
          />
        </div>
        {error && <p role="alert" className="text-sm text-destructive" data-testid="text-link-ticket-error">{error}</p>}
        <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
          {candidates.isLoading ? (
            <p role="status" className="py-6 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
          ) : candidates.isError ? (
            <p role="alert" className="py-6 text-center text-sm text-destructive">{t("estimateTicket.link.linkFailed")}</p>
          ) : !candidates.data?.length ? (
            <p className="py-6 text-center text-sm text-muted-foreground" data-testid="text-no-ticket-candidates">
              {t("estimateTicket.link.noCandidates", { customer: customerName })}
            </p>
          ) : (
            candidates.data.map((c) => {
              const occupied = !!c.existingEstimate && c.existingEstimate.id !== estimateId;
              const isCurrent = c.id === currentTicketId;
              const disabled = busy || occupied || isCurrent;
              return (
                <button
                  key={c.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => onSelect(c.id)}
                  data-testid={`candidate-ticket-${c.id}`}
                  className="flex w-full items-start justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-55"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs font-semibold text-muted-foreground">#{c.shortId}</span>
                      <span className="truncate font-medium">{c.title}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <Badge variant="outline" className="text-[11px] font-normal">{c.typeName}</Badge>
                      <span>{c.statusName}</span>
                      <span>· {formatDate(c.createdAt, i18n.language)}</span>
                    </div>
                  </div>
                  {occupied && c.existingEstimate && (
                    <Badge variant="secondary" className="shrink-0 text-[11px]" data-testid={`badge-has-estimate-${c.id}`}>
                      {t("estimateTicket.link.hasEstimate", { number: c.existingEstimate.estimateNumber })}
                    </Badge>
                  )}
                </button>
              );
            })
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function UnlinkTicketDialog({
  open, onOpenChange, busy, error, onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent className="max-w-md" data-testid="dialog-unlink-ticket">
        <DialogHeader>
          <DialogTitle>{t("estimateTicket.link.unlinkTitle")}</DialogTitle>
          <DialogDescription>{t("estimateTicket.link.unlinkConfirm")}</DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button variant="destructive" disabled={busy} onClick={onConfirm} data-testid="button-confirm-unlink">
            {t("estimateTicket.link.unlinkAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function WorkLocationConflictDialog({
  conflict, busy, onUseTicket, onKeepEstimate,
}: {
  conflict: EstimateWorkLocationConflict | null;
  busy: boolean;
  onUseTicket: () => void;
  onKeepEstimate: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={!!conflict} onOpenChange={(next) => { if (!next && !busy) onUseTicket(); }}>
      <DialogContent className="max-w-md" data-testid="dialog-work-location-conflict">
        <DialogHeader>
          <DialogTitle>{t("estimateTicket.link.conflictTitle")}</DialogTitle>
          <DialogDescription>{t("estimateTicket.link.conflictDescription")}</DialogDescription>
        </DialogHeader>
        {conflict && (
          <div className="space-y-3 text-sm">
            <div className="rounded-md border p-2.5">
              <div className="text-xs font-medium text-muted-foreground">{t("estimateTicket.link.ticketLocation")}</div>
              <div className="mt-0.5 whitespace-pre-wrap" data-testid="text-conflict-ticket-location">
                {conflict.ticket.text || t("estimateTicket.link.noTicketLocation")}
              </div>
            </div>
            <div className="rounded-md border p-2.5">
              <div className="text-xs font-medium text-muted-foreground">{t("estimateTicket.link.estimateLocation")}</div>
              <div className="mt-0.5 whitespace-pre-wrap" data-testid="text-conflict-estimate-location">
                {conflict.estimate.text}
              </div>
            </div>
          </div>
        )}
        <DialogFooter className="flex-col gap-2 sm:flex-col">
          <Button disabled={busy} onClick={onUseTicket} data-testid="button-use-ticket-location">
            {t("estimateTicket.link.useTicketLocation")}
          </Button>
          <Button variant="outline" disabled={busy} onClick={onKeepEstimate} data-testid="button-keep-estimate-location">
            {t("estimateTicket.link.keepEstimateLocation")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function LinkExistingEstimateDialog({
  open, onOpenChange, ticketId, ticketTypeKey, customerId, companyId, busy, error, onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ticketId: string;
  ticketTypeKey: string | null | undefined;
  customerId: string;
  companyId: string;
  busy: boolean;
  error: string | null;
  onSelect: (estimate: EstimateListItemDto) => void;
}) {
  const { t, i18n } = useTranslation();
  const listQuery = useQuery<EstimateListItemDto[]>({
    queryKey: [ESTIMATES_API, "linkable-for-ticket", companyId, customerId, ticketId],
    queryFn: ({ signal }) => fetchJson(`${ESTIMATES_API}?customerId=${encodeURIComponent(customerId)}&includeVoid=false`, companyId, signal),
    enabled: open && !!companyId && !!customerId,
    staleTime: 0,
  });

  const eligible = (listQuery.data ?? []).filter(e =>
    !e.voidedAt && (!e.ticketId || (e.ticketId !== ticketId && e.ticketTypeKey !== ticketTypeKey))
  );

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent className="max-w-lg" data-testid="dialog-link-existing-estimate">
        <DialogHeader>
          <DialogTitle>{t("estimateTicket.link.linkExistingTitle")}</DialogTitle>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
          {listQuery.isLoading ? (
            <p role="status" className="py-6 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
          ) : listQuery.isError ? (
            <p role="alert" className="py-6 text-center text-sm text-destructive">{t("estimateTicket.loadFailed")}</p>
          ) : !eligible.length ? (
            <p className="py-6 text-center text-sm text-muted-foreground" data-testid="text-no-linkable-estimates">
              {t("estimateTicket.link.linkExistingEmpty")}
            </p>
          ) : (
            eligible.map((est) => {
              const previousLabel = est.ticketId ? (est.ticketTitle || `#${est.ticketId.slice(0, 8)}`) : null;
              return (
                <button
                  key={est.id}
                  type="button"
                  disabled={busy}
                  onClick={() => onSelect(est)}
                  data-testid={`linkable-estimate-${est.id}`}
                  className="flex w-full items-start justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-55"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs font-semibold">{est.estimateNumber}</span>
                      <span className="truncate font-medium">{est.title}</span>
                      {est.currentVersionStatus && (
                        <StatusPill status={est.currentVersionStatus} label={t(`estimateBuilder.status.${est.currentVersionStatus}`)} />
                      )}
                    </div>
                    {previousLabel && (
                      <div className="mt-1 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400" data-testid={`moves-from-${est.id}`}>
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>{t("estimateTicket.link.movesFrom", { ticket: previousLabel })}</span>
                      </div>
                    )}
                  </div>
                  <span className="shrink-0 font-semibold tabular-nums">
                    {est.totalCents == null ? "—" : formatCents(est.totalCents, i18n.language)}
                  </span>
                </button>
              );
            })
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
