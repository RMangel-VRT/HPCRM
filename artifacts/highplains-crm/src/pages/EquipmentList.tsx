import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { Choices, DueLabel, LoadFailed, PageHeader, UnitStatusBadge } from "@/components/equipment/shopBits";
import { Expiry, Muted, Rows, UnitName } from "@/components/equipment/office/bits";
import { Dot } from "@/components/equipment/shopBits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { isOffice } from "@/lib/equipmentOffice";
import { equipmentDateInput, equipmentDescription } from "@/lib/equipmentPresentation";
import { useShopQuery, useShopText, type ScheduleUnit } from "@/lib/shop";
import type { EquipmentWithTicketCount } from "@shared/schema";
import { SERVICE_EQUIPMENT_TYPES } from "../../../../lib/db/src/equipmentService";
import { isPlated } from "../../../../lib/db/src/equipmentReports";

type Fleet = "fleet" | "retired" | "all";
type View = "service" | "paperwork";

export default function EquipmentList() {
  const { t } = useTranslation();
  const { num, unit: meterUnit, money } = useShopText();
  const { user } = useAuth();
  const office = isOffice(user?.activeRole);
  const [searchTerm, setSearchTerm] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [snowFilter, setSnowFilter] = useState<"all" | "snow" | "none">("all");
  const [fleet, setFleet] = useState<Fleet>("fleet");
  const [chosenView, setView] = useState<View>("service");
  const view: View = office ? chosenView : "service";

  const { data: equipment, isError } = useQuery<EquipmentWithTicketCount[]>({ queryKey: ["/api/equipment"] });
  const schedule = useShopQuery<ScheduleUnit[]>("/schedule");
  const settings = useShopQuery<{ policyDocument: { expiresOn: string | null } | null }>("/settings", view === "paperwork");
  const scheduled = new Map(schedule.data?.map(u => [u.id, u]));

  const term = searchTerm.trim().toLowerCase();
  const shown = equipment?.filter(item =>
    (!term || [item.name, item.make, item.model, item.licensePlate, item.serialNumber]
      .some(value => value?.toLowerCase().includes(term)))
    && (typeFilter === "all" || item.equipmentType === typeFilter)
    && (statusFilter === "all" || item.status === statusFilter)
    && (snowFilter === "all" || (snowFilter === "snow") === !!item.snowRole)
    && (fleet === "all" || (fleet === "retired") === (item.status === "retired")));
  const inFleet = equipment?.filter(item => item.status !== "retired").length ?? 0;

  const name = (item: EquipmentWithTicketCount) => <UnitName id={item.id} name={item.name} type={item.equipmentType}
    description={equipmentDescription(item)} photo={item.profilePhotoPath} />;
  const none = <Muted>{t("eqo.none")}</Muted>;

  const serviceRow = (item: EquipmentWithTicketCount) => {
    const unit = scheduled.get(item.id);
    return [
      name(item),
      <UnitStatusBadge status={item.status} />,
      unit?.nextService ? <DueLabel date={unit.nextService.dueDate} /> : none,
      unit?.estimate ? `${num(unit.estimate.value)} ${meterUnit(unit.meterType)}` : <Muted>{t("eqo.list.noMeter")}</Muted>,
      item.openJobCount || none,
      item.snowRole ? t(`snow.roles.${item.snowRole}`) : none,
    ];
  };
  const paperworkRow = (item: EquipmentWithTicketCount) => {
    const plated = isPlated(item);
    const notNeeded = <Muted>{t("eqo.notNeeded")}</Muted>;
    return [
      name(item),
      plated ? <Expiry date={equipmentDateInput(item.registrationExpiration) || null} /> : notNeeded,
      plated ? <Expiry date={settings.data?.policyDocument?.expiresOn ?? null} /> : notNeeded,
      item.tollOnAccount ? <Dot tone="success">{t("eqo.toll.on")}</Dot> : plated ? <Dot tone="warning">{t("eqo.toll.off")}</Dot> : notNeeded,
      item.gvwrLbs ? `${num(item.gvwrLbs)} lb` : <Muted>{t("eqo.notSet")}</Muted>,
      item.currentValueCents != null ? money(item.currentValueCents) : <Muted>{t("eqo.notSet")}</Muted>,
    ];
  };

  const select = (value: string, onChange: (v: string) => void, testId: string, label: string,
    options: { value: string; label: string }[]) => (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-full sm:w-44" aria-label={label} data-testid={testId}><SelectValue /></SelectTrigger>
      <SelectContent>{options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
    </Select>
  );

  return (
    <div className="space-y-4" data-testid="equipment-list-page">
      <PageHeader title={t("equipment.title")} subtitle={equipment && t("eqo.list.inFleetCount", { count: inFleet })}
        actions={
          <Button asChild data-testid="button-add-equipment">
            <Link href="/dashboard/equipment/new"><Plus className="mr-2 h-4 w-4" />{t("equipment.addEquipment")}</Link>
          </Button>
        } />
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative min-w-0 flex-1 sm:min-w-56">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder={t("equipment.searchPlaceholder")} aria-label={t("equipment.searchPlaceholder")} value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)} className="pl-10" data-testid="input-search" />
        </div>
        {select(typeFilter, setTypeFilter, "select-type-filter", t("equipment.filterByType"), [
          { value: "all", label: t("equipment.allTypes") },
          ...SERVICE_EQUIPMENT_TYPES.map(type => ({ value: type, label: t(`equipment.types.${type}`) })),
        ])}
        {select(statusFilter, setStatusFilter, "select-status-filter", t("equipment.filterByStatus"), [
          { value: "all", label: t("eqo.list.anyStatus") },
          ...["active", "in_repair", "out_of_service"].map(s => ({ value: s, label: t(`equipment.statusLabels.${s}`) })),
        ])}
        {select(snowFilter, v => setSnowFilter(v as typeof snowFilter), "select-snow-filter", t("equipment.snowRole"),
          ["all", "snow", "none"].map(v => ({ value: v, label: t(`equipment.snowFilter.${v}`) })))}
        {select(fleet, v => setFleet(v as Fleet), "select-fleet-filter", t("eqo.list.fleetLabel"),
          (["fleet", "retired", "all"] as const).map(v => ({ value: v, label: t(`eqo.list.fleet.${v}`) })))}
        {office && <Choices label={t("eqo.list.view")} value={view} onPick={setView}
          options={[{ value: "service", label: t("eqo.list.service") }, { value: "paperwork", label: t("eqo.list.paperwork") }]} />}
      </div>
      {isError || (view === "service" && schedule.isError) ? <LoadFailed />
        : !shown ? <Skeleton className="h-64 w-full" />
          : view === "service" ? (
            <Rows template="1.8fr 1fr 1fr 1fr .6fr 1fr" empty={t("equipment.noEquipmentFound")}
              columns={[t("eqo.unit"), t("common.status"), t("eqo.list.nextService"), t("eqo.list.estimated"), t("equipment.openJobs"), t("equipment.snowRole")]}
              rows={shown.map(item => ({ key: item.id, testId: `row-equipment-${item.id}`, cells: serviceRow(item) }))} />
          ) : (
            <Rows template="1.8fr 1.2fr 1.2fr 1fr .8fr .8fr" empty={t("equipment.noEquipmentFound")}
              columns={[t("eqo.unit"), t("eqo.paper.registration"), t("eqo.paper.insurance"), t("eqo.toll.short"), t("eqo.paper.gvwr"), t("eqo.list.value")]}
              rows={shown.map(item => ({ key: item.id, testId: `row-equipment-${item.id}`, cells: paperworkRow(item) }))} />
          )}
    </div>
  );
}
