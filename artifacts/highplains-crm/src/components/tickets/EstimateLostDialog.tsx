import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

interface EstimateLostDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reasons?: string[] | null;
  busy: boolean;
  error?: string | null;
  onConfirm: (data: { lossReason: string; lossNotes: string }) => void;
}

export function EstimateLostDialog({
  open,
  onOpenChange,
  reasons,
  busy,
  error,
  onConfirm,
}: EstimateLostDialogProps) {
  const { t } = useTranslation();
  const [lossReason, setLossReason] = useState("");
  const [lossNotes, setLossNotes] = useState("");

  useEffect(() => {
    if (!open) {
      setLossReason("");
      setLossNotes("");
    }
  }, [open]);

  const hasOptions = Array.isArray(reasons) && reasons.length > 0;
  const canSubmit = lossReason.trim().length > 0 && !busy;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    onConfirm({ lossReason: lossReason.trim(), lossNotes: lossNotes.trim() });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent className="sm:max-w-md" data-testid="dialog-estimate-lost">
        <DialogHeader>
          <DialogTitle>{t("ticketDetail.estimateGuard.closeLostTitle")}</DialogTitle>
          <DialogDescription>{t("ticketDetail.estimateGuard.closeLostDescription")}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-2">
            <Label htmlFor="estimate-loss-reason">
              {t("ticketDetail.estimateGuard.lossReasonLabel")} <span className="text-destructive">*</span>
            </Label>
            {hasOptions ? (
              <select
                id="estimate-loss-reason"
                value={lossReason}
                onChange={(e) => setLossReason(e.target.value)}
                className="w-full h-10 px-3 border rounded-md bg-background"
                disabled={busy}
                required
                data-testid="select-estimate-loss-reason"
              >
                <option value="" disabled>{t("ticketDetail.estimateGuard.chooseLossReason")}</option>
                {reasons.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            ) : (
              <Input
                id="estimate-loss-reason"
                value={lossReason}
                onChange={(e) => setLossReason(e.target.value)}
                placeholder={t("ticketDetail.estimateGuard.lossReasonPlaceholder")}
                disabled={busy}
                required
                data-testid="input-estimate-loss-reason"
              />
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="estimate-loss-notes">{t("ticketDetail.estimateGuard.lossNotesLabel")}</Label>
            <Textarea
              id="estimate-loss-notes"
              value={lossNotes}
              onChange={(e) => setLossNotes(e.target.value)}
              rows={3}
              disabled={busy}
              data-testid="input-estimate-loss-notes"
            />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
              data-testid="button-cancel-estimate-loss"
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={!canSubmit}
              data-testid="button-confirm-estimate-loss"
            >
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {t("ticketDetail.estimateGuard.closeLost")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
