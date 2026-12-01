import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { NON_RENEWAL_LABELS, NON_RENEWAL_REASONS } from "@shared/contractCatalog";
import { invalidateContractQueries } from "./AttentionWidgets";
import { dateOnly, errorText } from "./contractFormat";

export type EndEarlyTarget = {
  termId: string; seasonLabel: string; startDate: string; endDate: string;
  customerName: string; companyId: string; defaultDeactivate: boolean;
};
type Reason = typeof NON_RENEWAL_REASONS[number];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** CI1 "End season early". The company is captured when the dialog opens and sent on the request. */
export function EndEarlyDialog({ target, onClose }: { target: EndEarlyTarget | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={!!target} onOpenChange={o => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto" data-testid="dialog-end-early"
        onEscapeKeyDown={e => { if (busy) e.preventDefault(); }} onInteractOutside={e => { if (busy) e.preventDefault(); }}>
        {target && <Body key={target.termId} target={target} onClose={onClose} onBusy={setBusy} />}
      </DialogContent>
    </Dialog>
  );
}

function Body({ target, onClose, onBusy }: { target: EndEarlyTarget; onClose: () => void; onBusy: (b: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const lang: "en" | "es" = i18n.language?.startsWith("es") ? "es" : "en";
  const [day, setDay] = useState("");
  const [reason, setReason] = useState<Reason | "">("");
  const [competitor, setCompetitor] = useState("");
  const [note, setNote] = useState("");
  const [deactivate, setDeactivate] = useState(target.defaultDeactivate);
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const errDate = !DAY_RE.test(day) || day < target.startDate || day >= target.endDate ? t("endEarly.errDate") : null;
  const errReason = !reason ? t("endEarly.errReason") : null;
  const errComp = competitor.length > 120 ? t("endEarly.errLong", { max: 120 }) : null;
  const errNote = note.length > 1000 ? t("endEarly.errLong", { max: 1000 }) : null;
  const invalid = !!(errDate || errReason || errComp || errNote);

  async function submit() {
    setTried(true);
    if (invalid || saving) return;
    setSaving(true); onBusy(true); setError(null);
    try {
      await apiRequest("POST", `/api/contract-center/terms/${encodeURIComponent(target.termId)}/end-early`, {
        lastServiceDate: day, reason,
        competitor: reason === "competitor" && competitor.trim() ? competitor.trim() : null,
        note: note.trim() ? note.trim() : null,
        deactivateCustomer: deactivate,
      }, { headers: { "X-Company-Id": target.companyId } });
      await invalidateContractQueries(qc);
      toast({ title: t("endEarly.done") });
      onBusy(false); onClose();
    } catch (e) {
      setError(errorText(e)); setSaving(false); onBusy(false);
    }
  }

  const label = "text-xs font-medium text-muted-foreground";
  return (
    <>
      <DialogHeader>
        <DialogTitle data-testid="text-end-early-title">{t("endEarly.title", { season: target.seasonLabel })}</DialogTitle>
        <DialogDescription>{t("endEarly.description", { end: dateOnly(target.endDate) })}</DialogDescription>
      </DialogHeader>
      <div className="space-y-3 text-sm">
        <div className="flex items-start gap-2 rounded-md border border-[hsl(var(--warning))]/40 bg-[hsl(var(--est-warn-bg))] p-2 text-[hsl(var(--est-warn))]" data-testid="text-end-early-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{t("endEarly.warning")}
        </div>
        <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
          <label className="space-y-1">
            <span className={label}>{t("endEarly.lastDay")}</span>
            <Input type="date" value={day} min={target.startDate} disabled={saving} onChange={e => setDay(e.target.value)}
              aria-invalid={tried && !!errDate} data-testid="input-end-early-date" />
            {tried && errDate ? <span className="text-xs text-destructive" data-testid="error-end-early-date">{errDate}</span>
              : <span className="text-[11px] text-muted-foreground">{t("endEarly.lastDayHint", { start: dateOnly(target.startDate), end: dateOnly(target.endDate) })}</span>}
          </label>
          <div className="space-y-1">
            <span className={label}>{t("endEarly.reason")}</span>
            <Select value={reason} onValueChange={v => setReason(v as Reason)} disabled={saving}>
              <SelectTrigger aria-invalid={tried && !!errReason} data-testid="select-end-early-reason"><SelectValue placeholder={t("endEarly.reasonPlaceholder")} /></SelectTrigger>
              <SelectContent>
                {NON_RENEWAL_REASONS.map(r => <SelectItem key={r} value={r} data-testid={`option-end-early-reason-${r}`}>{NON_RENEWAL_LABELS[lang][r]}</SelectItem>)}
              </SelectContent>
            </Select>
            {tried && errReason && <span className="text-xs text-destructive" data-testid="error-end-early-reason">{errReason}</span>}
          </div>
        </div>
        {reason === "competitor" && (
          <label className="block space-y-1">
            <span className={label}>{t("endEarly.competitor")}</span>
            <Input value={competitor} maxLength={120} disabled={saving} onChange={e => setCompetitor(e.target.value)} data-testid="input-end-early-competitor" />
            {errComp && <span className="text-xs text-destructive">{errComp}</span>}
          </label>
        )}
        <label className="block space-y-1">
          <span className={label}>{t("endEarly.note")}</span>
          <Textarea rows={3} value={note} maxLength={1000} disabled={saving} onChange={e => setNote(e.target.value)} data-testid="input-end-early-note" />
          {errNote && <span className="text-xs text-destructive">{errNote}</span>}
        </label>
        <label className="flex items-start gap-2 rounded-md border bg-muted/40 p-2.5 cursor-pointer">
          <Checkbox checked={deactivate} disabled={saving} onCheckedChange={v => setDeactivate(v === true)} className="mt-0.5" data-testid="checkbox-end-early-deactivate" />
          <span>{t("endEarly.deactivate", { customer: target.customerName })}</span>
        </label>
      </div>
      {error && <div className="rounded-md border border-destructive/40 p-3 text-sm text-destructive" role="alert" data-testid="error-end-early">{error}</div>}
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={saving} data-testid="button-cancel-end-early">{t("endEarly.cancel")}</Button>
        <Button onClick={() => void submit()} disabled={saving || (tried && invalid)} data-testid="button-confirm-end-early">
          {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}{saving ? t("endEarly.saving") : t("endEarly.confirm")}
        </Button>
      </DialogFooter>
    </>
  );
}
