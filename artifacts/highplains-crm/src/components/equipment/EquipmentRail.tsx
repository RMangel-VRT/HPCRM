import { CalendarDays, ChartColumn, FileCheck, Gauge, History, Landmark, LayoutDashboard, ListChecks, Package, TrendingUp, Truck, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";
import { SectionRail, type RailItem, type RailSection } from "@/components/nav/SectionRail";
import { useAuth } from "@/hooks/use-auth";
import { isOffice } from "@/lib/equipmentOffice";
import { SHOP_PATHS, useShopQuery, worksShop, type EquipmentRailKey, type ShopCounts } from "@/lib/shop";
import { accessRole } from "../../../../../lib/db/src/accessRole";

export function equipmentRailSections(t: (key: string) => string, role: string, counts?: ShopCounts): RailSection[] {
  const shopWorker = worksShop(role);
  const item = (key: EquipmentRailKey, href: string, icon: RailItem["icon"], badge?: number): RailItem =>
    ({ key, href, icon, label: t(`shop.rail.${key}`), badge: badge || undefined });
  const shop: RailSection = { label: t("shop.rail.shopSection"), items: [
    item("shop", SHOP_PATHS.shop, Wrench, counts?.jobs),
    ...(shopWorker ? [
      item("meter", SHOP_PATHS.meter, Gauge, counts?.meterCheckDue ? counts.meterUnits : 0),
      item("parts", SHOP_PATHS.parts, Package, counts?.partsNotHere),
    ] : []),
    item("schedule", SHOP_PATHS.schedule, CalendarDays),
    item("history", SHOP_PATHS.history, History),
  ] };
  const office = isOffice(role);
  const fleet: RailSection = { label: t("shop.rail.fleetSection"), items: [
    ...(office ? [item("overview", SHOP_PATHS.overview, LayoutDashboard)] : []),
    item("list", SHOP_PATHS.list, Truck),
    ...(office ? [
      item("renewals", SHOP_PATHS.renewals, FileCheck, counts?.renewalsDue),
      item("accounts", SHOP_PATHS.accounts, Landmark),
    ] : []),
  ] };
  const reports: RailSection = { label: t("shop.rail.reportsSection"), items: [
    item("replacement", SHOP_PATHS.replacement, TrendingUp, counts?.replacementsDue),
    item("costs", SHOP_PATHS.costs, ChartColumn),
  ] };
  const setup: RailSection = { label: t("shop.rail.setupSection"), items: [item("plans", SHOP_PATHS.plans, ListChecks)] };
  return accessRole(role) === "shop_manager" ? [shop, fleet, reports, setup] : [fleet, reports, shop, setup];
}

export function EquipmentRail({ activeKey }: { activeKey: EquipmentRailKey }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const role = user?.activeRole ?? "";
  const allowed = ["admin", "office", "shop_manager"].includes(accessRole(role));
  const { data } = useShopQuery<ShopCounts>("/counts", allowed);
  if (!allowed) return null;
  const title = t("nav.equipment");
  return <SectionRail title={title} ariaLabel={title} activeKey={activeKey} sections={equipmentRailSections(t, role, data)} />;
}
