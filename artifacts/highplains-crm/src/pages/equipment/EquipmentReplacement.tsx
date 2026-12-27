import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { Link } from "wouter";
import { csvAmount, downloadCsv, type CsvValue } from "@/components/revenue-v2/revenueContractViews";
import { Dot, LoadFailed, PageHeader } from "@/components/equipment/shopBits";
import { Muted, Rows, UnitName } from "@/components/equipment/office/bits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import {
  isOffice, patchUnit, useDecisionText, useEquipmentQuery, useEquipmentWrite, useSuggestionLines, VERDICT_TONE,
  type ReplacementPlan, type ReplacementRow,
} from "@/lib/equipmentOffice";
import { SHOP_PATHS, today, useShopText } from "@/lib/shop";
import { SERVICE_EQUIPMENT_TYPES, SHOP_OPINIONS, type ShopOpinion } from "../../../../../lib/db/src/equipmentService";
import { EXPECTED_LIFE } from "../../../../../lib/db/src/equipmentReports";

const NONE = "none";
const DECISIONS = [...SHOP_OPINIONS].reverse();

/** The points table, in words. */
function HowItWorks() {
  const { t, num, unit } = useShopText();
  return (
    <Card className="p-4">
      <details data-testid="how-it-works">
        <summary className="cursor-pointer font-semibold">{t("eqo.plan.how")}</summary>
        <div className="mt-3 max-w-2xl space-y-3 text-sm">
          <p className="text-muted-foreground">{t("eqo.plan.howIntro")}</p>
          <ul className="list-disc space-y-1 pl-5">
            {["age", "use", "repair15", "repair30", "down", "system"].map(key => <li key={key}>{t(`eqo.plan.points.${key}`)}</li>)}
          </ul>
          <p>{t("eqo.plan.verdicts")}</p>
          <p className="text-muted-foreground">{t("eqo.plan.service")}</p>
          <table className="w-full text-left">
            <thead>
              <tr className="text-muted-foreground">
                {["type", "years", "use"].map(key => <th key={key} className="py-1 pr-3 font-medium">{t(`eqo.plan.expected.${key}`)}</th>)}
              </tr>
            </thead>
            <tbody>
              {SERVICE_EQUIPMENT_TYPES.map(type => {
                const life = EXPECTED_LIFE[type];
                return (
                  <tr key={type} className="border-t" data-testid={`expected-${type}`}>
                    <td className="py-1 pr-3">{t(`equipment.types.${type}`)}</td>
                    <td className="py-1 pr-3">{life.years}</td>
                    <td className="py-1">{life.use && life.meter ? `${num(life.use)} ${unit(life.meter)}` : t("eqo.none")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </Card>
  );
}

export default function EquipmentReplacement() {
  const { t } = useTranslation();
  const { money } = useShopText();
  const { user } = useAuth();
  const office = isOffice(user?.activeRole);
  const lines = useSuggestionLines();
  const decisionText = useDecisionText();
  const write = useEquipmentWrite();
  const { data, isError } = useEquipmentQuery<ReplacementPlan>("/api/equipment-replacement");
  const rows = data?.units ?? [];
  const ready = rows.filter(row => row.suggestion.verdict === "replace").length;
  const opinion = (value: ShopOpinion | null) => value ? t(`eqo.opinion.${value}`) : t("eqo.plan.notYet");
  const missing = (row: ReplacementRow) => row.suggestion.missing.map(key => t(`eqo.replacement.add_${key}`));

  const download = () => downloadCsv(`replacement-plan-${today()}.csv`, [
    ["unit", "type", "suggestion", "points", "why", "repairs", "value", "opinion", "decision"].map(key => t(`eqo.plan.csv.${key}`)),
    ...rows.map((row): CsvValue[] => [
      row.unit.name, t(`equipment.types.${row.unit.equipmentType}`), t(`eqo.replacement.${row.suggestion.verdict}`),
      String(row.suggestion.points), [...lines(row.suggestion), ...missing(row)].join("; "), csvAmount(row.repairCents),
      row.currentValueCents == null ? "" : csvAmount(row.currentValueCents), opinion(row.shopOpinion),
      decisionText(row.decision, row.decidedOn),
    ]),
  ]);

  return (
    <div className="space-y-4" data-testid="equipment-replacement">
      <PageHeader
        title={!data ? t("shop.rail.replacement") : ready ? t("eqo.plan.ready", { count: ready }) : t("eqo.plan.none")}
        subtitle={`${t("eqo.plan.subtitle")} ${t(office ? "eqo.plan.youDecide" : "eqo.plan.officeDecides")}`}
        actions={<Button variant="outline" disabled={!rows.length} onClick={download} data-testid="button-csv">
          <Download className="mr-2 h-4 w-4" />{t("reports.downloadCsv")}
        </Button>} />
      {isError ? <LoadFailed /> : !data ? <Skeleton className="h-64 w-full" /> : (
        <Rows tableAt="xl" template="minmax(0,1.5fr) 5.5rem minmax(0,1.7fr) minmax(0,1fr) minmax(0,0.7fr) 10.5rem"
          columns={[t("eqo.unit"), t("eqo.plan.suggestion"), t("eqo.plan.why"), t("eqo.plan.repairs"), t("eqo.opinion.shopSays"),
            t(office ? "eqo.plan.yourDecision" : "eqo.plan.decision")]}
          empty={t("eqo.plan.empty")}
          rows={rows.map(row => {
            const { unit, suggestion } = row;
            return {
              key: unit.id, testId: `replace-${unit.id}`,
              cells: [
                <UnitName id={unit.id} name={unit.name} description={unit.description} type={unit.equipmentType} />,
                <Dot tone={VERDICT_TONE[suggestion.verdict]}>{t(`eqo.replacement.${suggestion.verdict}`)}</Dot>,
                <ul className="space-y-0.5">
                  {lines(suggestion).map((line, i) => <li key={i}>{line}</li>)}
                  {suggestion.missing.map(key => (
                    <li key={key}><Link href={`${SHOP_PATHS.unit(unit.id)}?tab=paperwork`} className="text-primary underline">
                      {t(`eqo.replacement.add_${key}`)}
                    </Link></li>
                  ))}
                </ul>,
                <>{money(row.repairCents)}
                  {row.currentValueCents != null && <div><Muted>{t("eqo.plan.worth", { value: money(row.currentValueCents) })}</Muted></div>}</>,
                row.shopOpinion ? opinion(row.shopOpinion) : <Muted>{opinion(null)}</Muted>,
                office ? (
                  <Select value={row.decision ?? NONE} disabled={write.isPending}
                    onValueChange={value => write.mutate(patchUnit(unit.id, { replacementDecision: value === NONE ? null : value }))}>
                    <SelectTrigger aria-label={t("eqo.plan.decisionFor", { name: unit.name })} data-testid={`select-decision-${unit.id}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{decisionText(null)}</SelectItem>
                      {DECISIONS.map(value => (
                        <SelectItem key={value} value={value}>
                          {decisionText(value, row.decision === value ? row.decidedOn : null)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : decisionText(row.decision, row.decidedOn),
              ],
            };
          })} />
      )}
      <HowItWorks />
    </div>
  );
}
