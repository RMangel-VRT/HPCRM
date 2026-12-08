import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { invalidateContractQueries } from "./AttentionWidgets";
import { errorText } from "./contractFormat";

export type SeasonLifecycleTarget = {
  termId: string;
  seasonLabel: string;
  companyId: string;
};

/** CI4: Admin-only dialog to restore a lost or cancelled worked season back to signed. */
export function RestoreWorkedDialog({ target, onClose }: { target: SeasonLifecycleTarget | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={!!target} onOpenChange={o => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto" data-testid="dialog-restore-worked"
        onEscapeKeyDown={e => { if (busy) e.preventDefault(); }} onInteractOutside={e => { if (busy) e.preventDefault(); }}>
        {target && <RestoreWorkedBody key={target.termId} target={target} onClose={onClose} onBusy={setBusy} />}
      </DialogContent>
    </Dialog>
  );
}

function RestoreWorkedBody({ target, onClose, onBusy }: { target: SeasonLifecycleTarget; onClose: () => void; onBusy: (b: boolean) => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmed = reason.trim();
  const errReason = trimmed.length < 5 || trimmed.length > 500 ? t("seasonLifecycle.errReason") : null;

  async function submit() {
    setTried(true);
    if (errReason || saving) return;
    setSaving(true); onBusy(true); setError(null);
    try {
      await apiRequest("POST", `/api/contract-center/terms/${encodeURIComponent(target.termId)}/restore-worked`,
        { reason: trimmed }, { headers: { "X-Company-Id": target.companyId } });
      await invalidateContractQueries(qc);
      toast({ title: t("seasonLifecycle.restoreDone") });
      onBusy(false); onClose();
    } catch (e) {
      setError(errorText(e)); setSaving(false); onBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle data-testid="text-restore-worked-title">{t("seasonLifecycle.restoreTitle", { season: target.seasonLabel })}</DialogTitle>
        <DialogDescription data-testid="text-restore-worked-description">{t("seasonLifecycle.restoreDescription")}</DialogDescription>
      </DialogHeader>
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t("seasonLifecycle.reason")}</span>
          <Textarea rows={3} value={reason} maxLength={500} disabled={saving} onChange={e => setReason(e.target.value)}
            placeholder={t("seasonLifecycle.reasonPlaceholder")} aria-invalid={tried && !!errReason} data-testid="input-restore-worked-reason" />
          {tried && errReason && <span className="text-xs text-destructive" data-testid="error-restore-worked-reason">{errReason}</span>}
        </label>
      </div>
      {error && <div className="rounded-md border border-destructive/40 p-3 text-sm text-destructive" role="alert" data-testid="error-restore-worked">{error}</div>}
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={saving} data-testid="button-cancel-restore-worked">{t("seasonLifecycle.cancel")}</Button>
        <Button onClick={() => void submit()} disabled={saving || (tried && !!errReason)} data-testid="button-confirm-restore-worked">
          {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}{saving ? t("seasonLifecycle.saving") : t("seasonLifecycle.restoreConfirm")}
        </Button>
      </DialogFooter>
    </>
  );
}

/** CI4: Admin-only dialog to permanently delete a never-worked season. */
export function DeleteSeasonDialog({ target, onClose, onDeleted }: {
  target: SeasonLifecycleTarget | null; onClose: () => void; onDeleted: (auditTermId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={!!target} onOpenChange={o => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto" data-testid="dialog-delete-season"
        onEscapeKeyDown={e => { if (busy) e.preventDefault(); }} onInteractOutside={e => { if (busy) e.preventDefault(); }}>
        {target && <DeleteSeasonBody key={target.termId} target={target} onClose={onClose} onDeleted={onDeleted} onBusy={setBusy} />}
      </DialogContent>
    </Dialog>
  );
}

function DeleteSeasonBody({ target, onClose, onDeleted, onBusy }: {
  target: SeasonLifecycleTarget; onClose: () => void; onDeleted: (auditTermId: string) => void; onBusy: (b: boolean) => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmed = reason.trim();
  const errReason = trimmed.length < 5 || trimmed.length > 500 ? t("seasonLifecycle.errReason") : null;

  async function submit() {
    setTried(true);
    if (errReason || saving) return;
    setSaving(true); onBusy(true); setError(null);
    try {
      const res = await apiRequest("DELETE", `/api/contract-center/terms/${encodeURIComponent(target.termId)}`,
        { reason: trimmed }, { headers: { "X-Company-Id": target.companyId } });
      const data = await res.json().catch(() => ({})) as { auditTermId?: string };
      await invalidateContractQueries(qc);
      toast({ title: t("seasonLifecycle.deleteDone") });
      onBusy(false);
      onClose();
      if (data.auditTermId) onDeleted(data.auditTermId);
    } catch (e) {
      setError(errorText(e)); setSaving(false); onBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle data-testid="text-delete-season-title">{t("seasonLifecycle.deleteTitle", { season: target.seasonLabel })}</DialogTitle>
        <DialogDescription data-testid="text-delete-season-description">{t("seasonLifecycle.deleteDescription")}</DialogDescription>
      </DialogHeader>
      <div className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t("seasonLifecycle.reason")}</span>
          <Textarea rows={3} value={reason} maxLength={500} disabled={saving} onChange={e => setReason(e.target.value)}
            placeholder={t("seasonLifecycle.reasonPlaceholder")} aria-invalid={tried && !!errReason} data-testid="input-delete-season-reason" />
          {tried && errReason && <span className="text-xs text-destructive" data-testid="error-delete-season-reason">{errReason}</span>}
        </label>
      </div>
      {error && <div className="rounded-md border border-destructive/40 p-3 text-sm text-destructive" role="alert" data-testid="error-delete-season">{error}</div>}
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={saving} data-testid="button-cancel-delete-season">{t("seasonLifecycle.cancel")}</Button>
        <Button variant="destructive" onClick={() => void submit()} disabled={saving || (tried && !!errReason)} data-testid="button-confirm-delete-season">
          {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}{saving ? t("seasonLifecycle.deleting") : t("seasonLifecycle.deleteConfirm")}
        </Button>
      </DialogFooter>
    </>
  );
}
