import { useState } from "react";
import { Download } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { csvAmount, downloadCsv, type CsvValue } from "@/components/revenue-v2/revenueContractViews";
import { LoadFailed, PageHeader, UnitStatusBadge } from "@/components/equipment/shopBits";
import { Muted, Rows, UnitName } from "@/components/equipment/office/bits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useEquipmentQuery, type CostRow, type Costs } from "@/lib/equipmentOffice";
import { SHOP_PATHS, useShopText } from "@/lib/shop";
import { SERVICE_EQUIPMENT_TYPES } from "../../../../../lib/db/src/equipmentService";
import { COST_RANGES, type CostRange } from "../../../../../lib/db/src/equipmentReports";

const ALL = "all";

export default function EquipmentCosts() {
  const { t } = useTranslation();
  const { money, num, unit: meterUnit } = useShopText();
  const [range, setRange] = useState<CostRange>("12m");
  const [type, setType] = useState(ALL);
  const { data, isError } = useEquipmentQuery<Costs>(`/api/equipment-costs?range=${range}`);

  const rows = (data?.units ?? []).filter(row => type === ALL || row.unit.equipmentType === type);
  const sum = (key: "totalCents" | "ourShopCents" | "outsideCents" | "daysDown") => rows.reduce((total, row) => total + row[key], 0);
  const total = sum("totalCents");
  // Rows arrive with the most expensive first.
  const top = rows[0]?.totalCents ? rows[0] : null;
  const max = top?.totalCents ?? 1;
  const retired = (row: CostRow) => row.unit.status === "retired";
  const perUse = (row: CostRow) =>
    row.costPerUseCents === null ? null : `${money(row.costPerUseCents)} / ${meterUnit(row.meterType)}`;

  const download = () => downloadCsv(`equipment-costs-${data!.range.key}-${data!.range.to}.csv`, [
    ["unit", "type", "retired", "total", "ourShop", "outside", "repairs", "service", "daysDown", "perUse", "perUnit"]
      .map(key => t(`eqo.costs.csv.${key}`)),
    ...rows.map((row): CsvValue[] => [
      row.unit.name, t(`equipment.types.${row.unit.equipmentType}`), t(retired(row) ? "eqo.yes" : "eqo.no"),
      csvAmount(row.totalCents), csvAmount(row.ourShopCents), csvAmount(row.outsideCents), csvAmount(row.repairCents),
      csvAmount(row.serviceCents), String(row.daysDown),
      row.costPerUseCents === null ? t("eqo.costs.noData") : csvAmount(row.costPerUseCents),
      row.costPerUseCents === null ? "" : meterUnit(row.meterType),
    ]),
  ]);

  const headline = !data ? t("shop.rail.costs") : total
    ? t(`eqo.costs.headline.${data.range.key}`, { amount: money(total) }) : t("eqo.costs.nothing");
  const subtitle = data && rows.length ? [
    top && t("eqo.costs.topUnit", { name: top.unit.name, percent: Math.round(top.totalCents / total * 100) }),
    t("eqo.costs.daysInAll", { count: sum("daysDown") }),
  ].filter(Boolean).join(" ") : undefined;

  return (
    <div className="space-y-4" data-testid="equipment-costs">
      <PageHeader title={headline} subtitle={subtitle} actions={<>
        <Select value={range} onValueChange={value => setRange(value as CostRange)}>
          <SelectTrigger className="w-44" aria-label={t("eqo.costs.range")} data-testid="select-range"><SelectValue /></SelectTrigger>
          <SelectContent>
            {COST_RANGES.map(key => <SelectItem key={key} value={key}>{t(`eqo.costs.ranges.${key}`)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={type} onValueChange={setType}>
          <SelectTrigger className="w-44" aria-label={t("equipment.filterByType")} data-testid="select-type"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("equipment.allTypes")}</SelectItem>
            {SERVICE_EQUIPMENT_TYPES.map(key => <SelectItem key={key} value={key}>{t(`equipment.types.${key}`)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button variant="outline" disabled={!rows.length} onClick={download} data-testid="button-csv">
          <Download className="mr-2 h-4 w-4" />{t("reports.downloadCsv")}
        </Button>
      </>} />
      {isError ? <LoadFailed /> : !data ? <Skeleton className="h-64 w-full" /> : (<>
        {total > 0 && (
          <Card className="p-4" data-testid="cost-bars">
            <div className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="h-3 w-3 rounded-sm bg-muted-foreground" />{t("eqo.costs.ourShop")} {money(sum("ourShopCents"))}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="h-3 w-3 rounded-sm bg-primary" />{t("eqo.costs.outside")} {money(sum("outsideCents"))}
              </span>
            </div>
            {rows.filter(row => row.totalCents > 0).map(row => (
              <Link key={row.unit.id} href={SHOP_PATHS.unit(row.unit.id)} data-testid={`bar-${row.unit.id}`}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] items-center gap-3 py-2 text-sm hover-elevate sm:grid-cols-[10rem_minmax(0,1fr)_7rem]">
                <span className="min-w-0 break-words font-semibold">
                  {row.unit.name}{retired(row) && <Muted> · {t("equipment.statusLabels.retired")}</Muted>}
                </span>
                <span className="flex h-4 overflow-hidden rounded-sm" aria-hidden="true">
                  <span className="bg-muted-foreground" style={{ width: `${row.ourShopCents / max * 100}%` }} />
                  <span className="bg-primary" style={{ width: `${row.outsideCents / max * 100}%` }} />
                </span>
                <span className="text-right tabular-nums">{money(row.totalCents)}</span>
              </Link>
            ))}
          </Card>
        )}
        <h2 className="text-base font-semibold">{t("eqo.costs.tableTitle")}</h2>
        <Rows template="minmax(0,2fr) repeat(4, minmax(0,1fr))"
          columns={[t("eqo.unit"), t("eqo.unitPage.daysDown"), t("eqo.costs.repairs"), t("eqo.costs.service"), t("eqo.costs.perUse")]}
          empty={t("eqo.costs.empty")}
          rows={rows.map(row => ({
            key: row.unit.id, testId: `cost-${row.unit.id}`,
            cells: [
              <div className="flex flex-wrap items-center gap-2">
                <UnitName id={row.unit.id} name={row.unit.name} description={row.unit.description} type={row.unit.equipmentType} />
                {retired(row) && <UnitStatusBadge status="retired" />}
              </div>,
              num(row.daysDown), money(row.repairCents), money(row.serviceCents),
              perUse(row) ?? <Muted>{t("eqo.costs.noData")}</Muted>,
            ],
          }))} />
        <p className="text-sm text-muted-foreground" data-testid="text-shop-rate">
          {t("eqo.costs.shopRate", { rate: money(data.shopRateCents) })}
        </p>
      </>)}
    </div>
  );
}
