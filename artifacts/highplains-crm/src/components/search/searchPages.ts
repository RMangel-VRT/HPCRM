import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ClipboardList, Leaf, PencilRuler, Snowflake, type LucideIcon } from "lucide-react";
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

export function useSearchPages(user: NavUser): { pages: SearchPage[]; tools: SearchPage[] } {
  const { t } = useTranslation();
  return useMemo(() => {
    const role: string = accessRole(user.activeRole);
    const tools = TOOLS.filter(tool => tool.roles.includes(role))
      .map(tool => ({ href: tool.href, label: t(tool.labelKey), icon: tool.icon }));
    const nav = getNavForUser(user).flatMap(group => group.items)
      .map(item => ({ href: item.href, label: t(item.labelKey), icon: item.icon }));
    return { tools, pages: [...nav, ...tools] };
  }, [user, t]);
}

const plain = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const matchPages = (pages: SearchPage[], q: string) => pages.filter(page => plain(page.label).includes(plain(q)));
