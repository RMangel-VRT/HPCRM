import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SNOW_ROLES, type SeasonEquipmentDraft, type SnowRole } from "@/lib/snow";

/** The season-equipment fields, shared by Snow → Equipment and the inline add in the team dialog. */
export function SeasonEquipmentFields({
  draft, onChange, subs, subsEnabled, idPrefix = "se",
}: {
  draft: SeasonEquipmentDraft;
  onChange: (p: Partial<SeasonEquipmentDraft>) => void;
  subs: { id: string; name: string }[];
  subsEnabled: boolean;
  idPrefix?: string;
}) {
  const { t } = useTranslation();
  const id = (k: string) => `${idPrefix}-${k}`;
  // The Snow → Equipment dialog keeps its SN1 test ids; other hosts get prefixed ones.
  const SN1: Record<string, string> = {
    "select-ownership": "select-ownership", "select-role": "select-season-role", "input-name": "input-season-name", "input-make": "input-season-make",
    "input-vendor": "input-rental-vendor", "input-rate": "input-rental-rate", "input-from": "input-rental-from", "input-to": "input-rental-to",
    "select-subcontractor": "select-subcontractor", "input-notes": "input-season-notes",
  };
  const tid = (k: string) => (idPrefix === "se" ? SN1[k] : `${idPrefix}-${k}`);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label>{t("snow.equip.whose")}</Label>
          <Select value={draft.ownership} onValueChange={v => onChange({ ownership: v as SeasonEquipmentDraft["ownership"] })}>
            <SelectTrigger data-testid={tid("select-ownership")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="rental">{t("snow.equip.rental")}</SelectItem>
              <SelectItem value="subcontractor">{t("snow.equip.subcontractorsOwn")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label>{t("snow.equip.role")}</Label>
          <Select value={draft.snowRole} onValueChange={v => onChange({ snowRole: v as SnowRole })}>
            <SelectTrigger data-testid={tid("select-role")}><SelectValue placeholder={t("snow.equip.pickRole")} /></SelectTrigger>
            <SelectContent>{SNOW_ROLES.map(r => <SelectItem key={r} value={r}>{t(`snow.roles.${r}`)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("name")}>{t("snow.equip.name")}</Label>
          <Input id={id("name")} value={draft.name} onChange={e => onChange({ name: e.target.value })} placeholder={t("snow.equip.namePh")} data-testid={tid("input-name")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("make")}>{t("snow.equip.makeModel")}</Label>
          <Input id={id("make")} value={draft.makeModel} onChange={e => onChange({ makeModel: e.target.value })} data-testid={tid("input-make")} />
        </div>
      </div>
      {draft.ownership === "rental" ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor={id("vendor")}>{t("snow.equip.rentedFrom")}</Label>
            <Input id={id("vendor")} value={draft.rentalVendor} onChange={e => onChange({ rentalVendor: e.target.value })} placeholder={t("snow.equip.rentedFromPh")} data-testid={tid("input-vendor")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={id("rate")}>{t("snow.equip.rate")}</Label>
            <Input id={id("rate")} value={draft.rentalRate} onChange={e => onChange({ rentalRate: e.target.value })} placeholder={t("snow.equip.ratePh")} data-testid={tid("input-rate")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={id("from")}>{t("snow.equip.from")}</Label>
            <Input id={id("from")} type="date" value={draft.rentalFrom} onChange={e => onChange({ rentalFrom: e.target.value })} data-testid={tid("input-from")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={id("to")}>{t("snow.equip.until")}</Label>
            <Input id={id("to")} type="date" value={draft.rentalTo} onChange={e => onChange({ rentalTo: e.target.value })} data-testid={tid("input-to")} />
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          <Label>{t("snow.equip.subcontractor")}</Label>
          <Select disabled={!subsEnabled} value={draft.subcontractorId} onValueChange={v => onChange({ subcontractorId: v })}>
            <SelectTrigger data-testid={tid("select-subcontractor")}><SelectValue placeholder={t("snow.equip.pickSub")} /></SelectTrigger>
            <SelectContent>{subs.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
          </Select>
          {subsEnabled && subs.length === 0 && <p className="text-xs text-muted-foreground">{t("snow.equip.noSubs")}</p>}
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor={id("notes")}>{t("snow.equip.notes")}</Label>
        <Textarea id={id("notes")} rows={2} value={draft.notes} onChange={e => onChange({ notes: e.target.value })} data-testid={tid("input-notes")} />
      </div>
    </div>
  );
}
