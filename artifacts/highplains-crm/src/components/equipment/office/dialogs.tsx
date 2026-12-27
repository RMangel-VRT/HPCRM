import { useRef, useState } from "react";
import { format } from "date-fns";
import { useMutation } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { DatePickerField } from "@/components/DatePickerField";
import { useCompanyDocuments } from "@/components/companyDocuments/companyDocumentsApi";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { patchUnit, useEquipmentWrite, type Policy, type UnitSummary } from "@/lib/equipmentOffice";
import { EQUIPMENT_FILE_ACCEPT, uploadEquipmentFile } from "@/lib/equipmentUpload";
import { parseCents, shopFailure, shopRequest, today, useRefreshShop, useShopText } from "@/lib/shop";
import { addMonthsClamped } from "../../../../../../lib/db/src/equipmentService";

const picker = (value: string) => value ? new Date(`${value}T00:00:00`) : undefined;
const picked = (date: Date | undefined) => date ? format(date, "yyyy-MM-dd") : "";

/** Mark a registration renewed: the new date, and the new card if there is one. */
export function RenewDialog({ unit, expiresOn, onClose }: {
  unit: { id: string; name: string }; expiresOn: string | null; onClose: () => void;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const [date, setDate] = useState(() => addMonthsClamped(expiresOn || today(), 12));
  const [file, setFile] = useState<File | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const write = useEquipmentWrite(onClose);
  const save = useMutation({
    mutationFn: async () => {
      // The file first, so a failed upload leaves the old date to try again.
      if (file) await uploadEquipmentFile(user?.activeCompanyId, unit.id, file, { documentKind: "registration" });
      await write.mutateAsync(patchUnit(unit.id, { registrationExpiration: date }));
    },
    onError: error => toast({ title: t("shop.saveFailed"), description: shopFailure(error).message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{t("eqo.renew.title", { name: unit.name })}</DialogTitle></DialogHeader>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (date) save.mutate(); }}>
          <div className="space-y-1.5">
            <Label>{t("eqo.renew.newDate")}</Label>
            <DatePickerField value={picker(date)} onChange={value => setDate(picked(value))} data-testid="input-renew-date" />
          </div>
          <div className="space-y-1.5">
            <input ref={input} type="file" accept={EQUIPMENT_FILE_ACCEPT} className="hidden"
              onChange={e => setFile(e.target.files?.[0] ?? null)} data-testid="input-renew-file" />
            <Button type="button" variant="outline" onClick={() => input.current?.click()}>
              <Upload className="mr-2 h-4 w-4" />{t("eqo.renew.attach")}
            </Button>
            {file && <p className="break-all text-sm text-muted-foreground">{file.name}</p>}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={!date || save.isPending} data-testid="button-save-renewal">{t("eqo.renew.save")}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RetireDialog({ unit, snowTeams, onClose }: {
  unit: { id: string; name: string; tollOnAccount: boolean }; snowTeams: UnitSummary["snowTeams"]; onClose: () => void;
}) {
  const { t } = useTranslation();
  const [date, setDate] = useState(today);
  const [price, setPrice] = useState("");
  const [note, setNote] = useState("");
  const write = useEquipmentWrite(onClose);
  const cents = parseCents(price);
  const priceOk = cents === null || (Number.isFinite(cents) && cents >= 0);
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <DialogHeader><DialogTitle>{t("eqo.retire.title", { name: unit.name })}</DialogTitle></DialogHeader>
        <form className="space-y-4" onSubmit={event => {
          event.preventDefault();
          if (date && priceOk) write.mutate({ method: "POST", url: `/api/equipment/${unit.id}/retire`,
            body: { date, salePriceCents: cents, note } });
        }}>
          <p className="text-sm">{t("eqo.retire.body")}</p>
          {snowTeams.map(team => (
            <p key={`${team.team}-${team.season}`} className="rounded-md border p-3 text-sm" role="alert" data-testid="text-retire-snow">
              {t("eqo.retire.snow", { name: unit.name, team: team.team, season: team.season })}
            </p>
          ))}
          {unit.tollOnAccount && (
            <p className="rounded-md border p-3 text-sm" role="alert" data-testid="text-retire-toll">{t("eqo.retire.toll")}</p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>{t("eqo.retire.date")}</Label>
              <DatePickerField value={picker(date)} onChange={value => setDate(picked(value))} data-testid="input-retire-date" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sale-price">{t("eqo.retire.price")}</Label>
              <Input id="sale-price" inputMode="decimal" value={price} aria-invalid={!priceOk}
                onChange={e => setPrice(e.target.value)} data-testid="input-sale-price" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="retire-note">{t("eqo.retire.note")}</Label>
            <Input id="retire-note" value={note} onChange={e => setNote(e.target.value)} data-testid="input-retire-note" />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={!date || !priceOk || write.isPending} data-testid="button-confirm-retire">
              {t("eqo.retire.confirm")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Put a unit on the E-470 account, or take it off. */
export function TollButton({ unit, onAccount }: { unit: { id: string }; onAccount: boolean }) {
  const { t } = useTranslation();
  const write = useEquipmentWrite();
  return (
    <Button size="sm" variant="outline" disabled={write.isPending} data-testid={`button-toll-${unit.id}`}
      onClick={() => write.mutate(patchUnit(unit.id, { tollOnAccount: !onAccount }))}>
      {t(onAccount ? "eqo.toll.remove" : "eqo.toll.add")}
    </Button>
  );
}

/**
 * The auto policy is renewed on Company documents. With nothing linked, offer
 * to choose the document.
 */
export function PolicyActions({ policy }: { policy: Policy }) {
  const { t } = useTranslation();
  const { t: text } = useShopText();
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshShop();
  const documents = useCompanyDocuments(policy.document ? null : user?.activeCompanyId);
  const choose = useMutation({
    mutationFn: (autoPolicyDocumentId: string) =>
      shopRequest(user?.activeCompanyId, "PATCH", "/settings", { autoPolicyDocumentId }),
    onSuccess: () => { refresh(); toast({ title: text("shop.saved") }); },
    onError: error => toast({ title: t("shop.saveFailed"), description: shopFailure(error).message, variant: "destructive" }),
  });
  if (policy.document) {
    return (
      <Button asChild size="sm" variant="outline">
        <Link href="/dashboard/company-documents" data-testid="link-renew-policy">{t("eqo.policy.renewOnDocuments")}</Link>
      </Button>
    );
  }
  const insurance = documents.data?.documents.filter(d => d.category === "insurance") ?? [];
  return insurance.length ? (
    <Select onValueChange={id => choose.mutate(id)}>
      <SelectTrigger className="w-56" aria-label={t("eqo.policy.choose")} data-testid="select-policy-document">
        <SelectValue placeholder={t("eqo.policy.choose")} />
      </SelectTrigger>
      <SelectContent>
        {insurance.map(document => <SelectItem key={document.id} value={document.id}>{document.name}</SelectItem>)}
      </SelectContent>
    </Select>
  ) : (
    <Button asChild size="sm" variant="outline">
      <Link href="/dashboard/company-documents" data-testid="link-add-policy">{t("eqo.policy.addOnDocuments")}</Link>
    </Button>
  );
}
