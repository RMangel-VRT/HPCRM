import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type SeasonCorrection = { termId: string; companyId: string; reason: string };

/** Exact allowlist: never pass a correction reason to lifecycle or document writes. */
export function correctionHeaders(correction: SeasonCorrection | null, companyId: string, termId: string | undefined,
  method: string, url: string): Record<string, string> {
  if (!correction || correction.companyId !== companyId || correction.termId !== termId) return {};
  const base = `/api/contract-center/terms/${correction.termId}`;
  if (!(method === "PATCH" && url === base) &&
    !(method === "PUT" && ["scope", "payments", "rates"].some(part => url === `${base}/${part}`)) &&
    !(method === "POST" && ["charges", "charges/end", "charges/change"].some(part => url === `${base}/${part}`))) return {};
  return { "X-Contract-Correction-Reason": encodeURIComponent(correction.reason) };
}

export function PastSeasonCorrectionDialog({ open, onClose, onStart }: {
  open: boolean; onClose: () => void; onStart: (reason: string) => void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const trimmed = reason.trim();
  const valid = trimmed.length >= 5 && trimmed.length <= 500;
  return <Dialog open={open} onOpenChange={value => { if (!value) onClose(); }}>
    <DialogContent data-testid="dialog-correct-season">
      <DialogHeader>
        <DialogTitle>{t("pastSeasonCorrection.title")}</DialogTitle>
        <DialogDescription>{t("pastSeasonCorrection.description")}</DialogDescription>
      </DialogHeader>
      <label htmlFor="past-season-reason">{t("pastSeasonCorrection.reason")}</label>
      <Textarea id="past-season-reason" data-testid="input-correction-reason" required minLength={5}
        value={reason} onChange={event => setReason(event.target.value)} aria-describedby="correction-reason-limit" />
      <p id="correction-reason-limit" className="text-sm text-muted-foreground">{t("pastSeasonCorrection.limit")}</p>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>{t("pastSeasonCorrection.cancel")}</Button>
        <Button disabled={!valid} data-testid="button-start-correcting" onClick={() => { if (valid) onStart(trimmed); }}>
          {t("pastSeasonCorrection.start")}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
