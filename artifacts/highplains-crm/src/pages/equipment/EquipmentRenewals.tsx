import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadFailed, PageHeader } from "@/components/equipment/shopBits";
import { Expiry, Rows, UnitName } from "@/components/equipment/office/bits";
import { PolicyActions, RenewDialog, TollButton } from "@/components/equipment/office/dialogs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useEquipmentQuery, type Registration, type Renewals } from "@/lib/equipmentOffice";

export default function EquipmentRenewals() {
  const { t } = useTranslation();
  const { data, isError } = useEquipmentQuery<Renewals>("/api/equipment-renewals");
  const [renewing, setRenewing] = useState<Registration | null>(null);

  const rows = data && [
    ...data.registrations.map(item => ({
      date: item.expiresOn,
      row: {
        key: item.unit.id, testId: `row-renewal-${item.unit.id}`,
        cells: [
          <span className="font-semibold">{t("eqo.renewals.registration")}</span>,
          <div>
            <UnitName id={item.unit.id} name={item.unit.name} description={item.unit.description} type={item.unit.equipmentType} />
          </div>,
          <Expiry date={item.expiresOn} />,
          <Button size="sm" variant="outline" onClick={() => setRenewing(item)} data-testid={`button-renew-${item.unit.id}`}>
            {t("eqo.renewals.markRenewed")}
          </Button>,
        ],
      },
    })),
    {
      date: data.policy.expiresOn,
      row: {
        key: "policy", testId: "row-renewal-policy",
        cells: [
          <span className="font-semibold">{t("eqo.policy.name")}</span>,
          <span>{t("eqo.policy.platedUnits", { count: data.policy.platedUnits })}</span>,
          <Expiry date={data.policy.expiresOn} empty={t(data.policy.document ? "eqo.policy.noDate" : "eqo.policy.notLinked")} />,
          <PolicyActions policy={data.policy} />,
        ],
      },
    },
    // Soonest first; anything without a date goes last.
  ].sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999")).map(item => item.row);

  return (
    <div className="space-y-4" data-testid="equipment-renewals">
      <PageHeader title={t("shop.rail.renewals")} subtitle={t("eqo.renewals.subtitle")} />
      {isError ? <LoadFailed /> : !data || !rows ? <Skeleton className="h-64 w-full" /> : (<>
        {data.tollGaps.length > 0 && (
          <Card className="divide-y" data-testid="renewals-toll">
            {data.tollGaps.map(gap => (
              <div key={gap.unit.id} className="flex flex-col gap-2 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                <span>{t(gap.stillOn ? "eqo.overview.stillOnToll" : "eqo.overview.notOnToll", { name: gap.unit.name })}</span>
                <TollButton unit={gap.unit} onAccount={gap.stillOn} />
              </div>
            ))}
          </Card>
        )}
        <Rows template="1.2fr 1.6fr 1.3fr auto" empty={t("eqo.renewals.none")}
          columns={[t("eqo.renewals.item"), t("eqo.renewals.for"), t("eqo.renewals.expires"), ""]} rows={rows} />
      </>)}
      {renewing && <RenewDialog unit={renewing.unit} expiresOn={renewing.expiresOn} onClose={() => setRenewing(null)} />}
    </div>
  );
}
