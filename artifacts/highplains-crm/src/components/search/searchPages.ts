import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { CalendarDays, ChartColumn, ClipboardList, FileCheck, Gauge, History, Landmark, LayoutDashboard, Leaf, ListChecks, Package, PencilRuler, Snowflake, TrendingUp, Truck, Wrench, type LucideIcon } from "lucide-react";
import { getNavForUser, type NavUser } from "@/components/nav/navConfig";
import { accessRole } from "../../../../../lib/db/src/accessRole";

export interface SearchPage { href: string; label: string; icon: LucideIcon }

const OFFICE = ["admin", "office"];
const CREW_WORKSHEETS = [...OFFICE, "field_manager", "chemical_manager", "field", "irrigation_manager",
  "shop_manager", "landscape_supervisor", "crew_supervisor", "mapping"];
/** "Tools and actions"; each role list mirrors its route in App.tsx. */
const TOOLS: Array<{ href: string; labelKey: string; icon: LucideIcon; roles: string[] }> = [
  { href: "/dashboard/tools/visual-scope", labelKey: "topbar.visualScope", icon: PencilRuler, roles: OFFICE },
  { href: "/dashboard/estimates/catalogs/plants", labelKey: "topbar.plantLibrary", icon: Leaf, roles: OFFICE },
  { href: "/dashboard/tools/crew-worksheets", labelKey: "topbar.crewWorksheets", icon: ClipboardList, roles: CREW_WORKSHEETS },
  { href: "/dashboard/snow/new", labelKey: "headerBar.search.logSnow", icon: Snowflake, roles: OFFICE },
];

const EQUIPMENT = [...OFFICE, "shop_manager"];
const SHOP_WORK = ["admin", "shop_manager"];
/** The Equipment section's pages; each role list mirrors its route in App.tsx. */
const EQUIPMENT_PAGES: typeof TOOLS = [
  { href: "/dashboard/equipment/overview", labelKey: "shop.rail.overview", icon: LayoutDashboard, roles: OFFICE },
  { href: "/dashboard/equipment/renewals", labelKey: "shop.rail.renewals", icon: FileCheck, roles: OFFICE },
  { href: "/dashboard/equipment/accounts", labelKey: "shop.rail.accounts", icon: Landmark, roles: OFFICE },
  { href: "/dashboard/equipment/replacement", labelKey: "shop.rail.replacement", icon: TrendingUp, roles: EQUIPMENT },
  { href: "/dashboard/equipment/costs", labelKey: "shop.rail.costs", icon: ChartColumn, roles: EQUIPMENT },
  { href: "/dashboard/equipment", labelKey: "shop.rail.list", icon: Truck, roles: EQUIPMENT },
  { href: "/dashboard/equipment/shop", labelKey: "shop.rail.shop", icon: Wrench, roles: EQUIPMENT },
  { href: "/dashboard/equipment/meter-check", labelKey: "shop.rail.meter", icon: Gauge, roles: SHOP_WORK },
  { href: "/dashboard/equipment/parts", labelKey: "shop.rail.parts", icon: Package, roles: SHOP_WORK },
  { href: "/dashboard/equipment/schedule", labelKey: "shop.rail.schedule", icon: CalendarDays, roles: EQUIPMENT },
  { href: "/dashboard/equipment/history", labelKey: "shop.rail.history", icon: History, roles: EQUIPMENT },
  { href: "/dashboard/equipment/service-plans", labelKey: "shop.rail.plans", icon: ListChecks, roles: EQUIPMENT },
];

export function useSearchPages(user: NavUser): { pages: SearchPage[]; tools: SearchPage[] } {
  const { t } = useTranslation();
  return useMemo(() => {
    const role: string = accessRole(user.activeRole);
    const tools = TOOLS.filter(tool => tool.roles.includes(role))
      .map(tool => ({ href: tool.href, label: t(tool.labelKey), icon: tool.icon }));
    const items = getNavForUser(user).flatMap(group => group.items);
    // The Equipment link opens a different page per role, so its pages are listed by name instead.
    const nav = items.filter(item => item.key !== "equipment")
      .map(item => ({ href: item.href, label: t(item.labelKey), icon: item.icon }));
    // Only for people whose navigation has Equipment at all.
    const equipment = items.some(item => item.key === "equipment")
      ? EQUIPMENT_PAGES.filter(page => page.roles.includes(role))
        .map(page => ({ href: page.href, label: t(page.labelKey), icon: page.icon }))
      : [];
    return { tools, pages: [...nav, ...equipment, ...tools] };
  }, [user, t]);
}

const plain = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const matchPages = (pages: SearchPage[], q: string) => pages.filter(page => plain(page.label).includes(plain(q)));
