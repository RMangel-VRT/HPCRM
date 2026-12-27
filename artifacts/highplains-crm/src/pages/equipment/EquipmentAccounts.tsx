import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useCompanyDocuments } from "@/components/companyDocuments/companyDocumentsApi";
import { Dot, LoadFailed, PageHeader } from "@/components/equipment/shopBits";
import { Expiry, FactCard, Muted, Rows, UnitName } from "@/components/equipment/office/bits";
import { PolicyActions } from "@/components/equipment/office/dialogs";
import { FieldDialog, type FieldDef } from "@/components/equipment/office/FieldDialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { patchUnit, useEquipmentQuery, useEquipmentWrite, type Accounts } from "@/lib/equipmentOffice";
import { shopFailure, shopRequest, useRefreshShop, useShopText } from "@/lib/shop";

type Editing = "policy" | "toll" | "shop" | { unit: Accounts["units"][number] } | null;

/** Company settings for Equipment only; they are deliberately not in the Settings window. */
export default function EquipmentAccounts() {
  const { money } = useShopText();
  const { t } = useTranslation();
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshShop();
  const { data, isError } = useEquipmentQuery<Accounts>("/api/equipment-accounts");
  const documents = useCompanyDocuments(user?.activeCompanyId);
  const [editing, setEditing] = useState<Editing>(null);
  const close = () => setEditing(null);
  const unitWrite = useEquipmentWrite(close);
  const settings = useMutation({
    mutationFn: (body: Record<string, unknown>) => shopRequest(user?.activeCompanyId, "PATCH", "/settings", body),
    onSuccess: () => { refresh(); toast({ title: t("shop.saved") }); close(); },
    onError: error => toast({ title: t("shop.saveFailed"), description: shopFailure(error).message, variant: "destructive" }),
  });
  const edit = (target: Editing, label = t("common.edit")) =>
    <Button size="sm" variant="outline" onClick={() => setEditing(target)}
      data-testid={`button-edit-${typeof target === "string" ? target : target!.unit.id}`}>{label}</Button>;

  const dialog = () => {
    if (!data || !editing) return null;
    if (typeof editing !== "string") {
      const unit = editing.unit;
      const fields: FieldDef[] = [
        { key: "licensePlate", label: t("equipment.licensePlate") },
        { key: "tollOnAccount", label: t("eqo.paper.onAccount"), kind: "check" },
        { key: "tollTransponder", label: t("eqo.paper.transponder") },
        { key: "fuelCard", label: t("eqo.paper.fuelCard"), help: t("eqo.paper.fuelCardHelp") },
      ];
      return <FieldDialog title={t("eqo.editTitle", { name: unit.name })} fields={fields} initial={unit}
        saving={unitWrite.isPending} onClose={close} onSave={changes => unitWrite.mutate(patchUnit(unit.id, changes))} />;
    }
    const forms: Record<string, { title: string; fields: FieldDef[]; initial: object }> = {
      policy: {
        title: t("eqo.policy.name"),
        fields: [
          { key: "autoPolicyCarrier", label: t("eqo.policy.carrier") },
          { key: "autoPolicyNumber", label: t("eqo.policy.number") },
          { key: "autoPolicyDocumentId", label: t("eqo.policy.document"), kind: "select", help: t("eqo.policy.documentHelp"),
            options: [{ value: "", label: t("eqo.none") }, ...(documents.data?.documents ?? [])
              .filter(d => d.category === "insurance").map(d => ({ value: d.id, label: d.name }))] },
        ],
        initial: { autoPolicyCarrier: data.policy.carrier, autoPolicyNumber: data.policy.number, autoPolicyDocumentId: data.policy.document?.id },
      },
      toll: {
        title: t("eqo.toll.name"),
        fields: [{ key: "tollAccountNumber", label: t("eqo.toll.account") }],
        initial: { tollAccountNumber: data.toll.accountNumber },
      },
      shop: {
        title: t("eqo.accounts.shop"),
        fields: [
          { key: "shopRateCents", label: t("eqo.accounts.shopRate"), kind: "money", required: true },
          { key: "meterCheckDays", label: t("eqo.accounts.meterDays"), kind: "number", required: true },
        ],
        initial: data,
      },
    };
    return <FieldDialog {...forms[editing]} saving={settings.isPending} onClose={close}
      onSave={changes => settings.mutate(changes)} />;
  };

  const plates = (units: { name: string; licensePlate: string | null }[]) =>
    units.length ? units.map(u => `${u.licensePlate} (${u.name})`).join(", ") : t("eqo.none");

  return (
    <div className="space-y-4" data-testid="equipment-accounts">
      <PageHeader title={t("shop.rail.accounts")} subtitle={t("eqo.accounts.subtitle")} />
      {isError ? <LoadFailed /> : !data ? <Skeleton className="h-64 w-full" /> : (<>
        <div className="grid items-start gap-4 lg:grid-cols-3">
          <FactCard title={t("eqo.policy.name")} testId="card-policy" action={edit("policy")} facts={[
            [t("eqo.policy.carrier"), data.policy.carrier ?? <Muted>{t("eqo.notSet")}</Muted>],
            [t("eqo.policy.number"), data.policy.number ?? <Muted>{t("eqo.notSet")}</Muted>],
            [t("eqo.policy.document"), data.policy.document?.name ?? <Muted>{t("eqo.policy.notLinked")}</Muted>],
            [t("eqo.renewals.expires"), <Expiry date={data.policy.expiresOn} testId="text-policy-expiry" />],
            [t("eqo.policy.covers"), t("eqo.policy.platedUnits", { count: data.policy.platedUnits })],
          ]}>
            <PolicyActions policy={data.policy} />
          </FactCard>
          <FactCard title={t("eqo.toll.name")} testId="card-toll" action={edit("toll")} facts={[
            [t("eqo.toll.account"), data.toll.accountNumber ?? <Muted>{t("eqo.notSet")}</Muted>],
            [t("eqo.toll.platesOn"), plates(data.toll.platesOn)],
            [t("eqo.toll.platesNotOn"), plates(data.toll.platesNotOn)],
          ]} />
          <FactCard title={t("eqo.accounts.shop")} testId="card-shop-settings" action={edit("shop")} facts={[
            [t("eqo.accounts.shopRate"), money(data.shopRateCents)],
            [t("eqo.accounts.meterDays"), data.meterCheckDays],
          ]} />
        </div>
        <h2 className="pt-2 text-lg font-semibold">{t("eqo.accounts.byUnit")}</h2>
        <Rows template="1.6fr .8fr 1fr 1fr 1fr auto" empty={t("eqo.accounts.noPlates")}
          columns={[t("eqo.unit"), t("eqo.paper.plate"), t("eqo.toll.short"), t("eqo.paper.transponder"), t("eqo.paper.fuelCard"), ""]}
          rows={data.units.map(unit => ({
            key: unit.id, testId: `row-account-${unit.id}`,
            cells: [
              <UnitName id={unit.id} name={unit.name} description={unit.description} type={unit.equipmentType} />,
              unit.licensePlate,
              unit.tollOnAccount ? <Dot tone="success">{t("eqo.toll.on")}</Dot> : <Dot tone="warning">{t("eqo.toll.off")}</Dot>,
              unit.tollTransponder ?? <Muted>{t(unit.equipmentType === "trailer" ? "eqo.toll.plateOnly" : "eqo.none")}</Muted>,
              unit.fuelCard ?? <Muted>{t(unit.equipmentType === "truck" ? "eqo.toll.missing" : "eqo.notNeeded")}</Muted>,
              edit({ unit }),
            ],
          }))} />
      </>)}
      {dialog()}
    </div>
  );
}
