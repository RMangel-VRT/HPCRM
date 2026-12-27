import { getNavForUser, navItemIsActive, type NavUser } from "@/components/nav/navConfig";

/**
 * Pages outside the sidebar navigation, most specific first. Only used when the
 * page publishes no breadcrumbs and no visible sidebar item is active.
 */
const SECTION_NAMES: Array<[prefix: string, labelKey: string]> = [
  ["/dashboard/tools/visual-scope", "topbar.visualScope"],
  ["/dashboard/tools/crew-worksheets", "topbar.crewWorksheets"],
  ["/dashboard/tools/plant-library", "topbar.plantLibrary"],
  ["/dashboard/tools/plant-palette", "topbar.plantLibrary"],
  ["/dashboard/tools/plant-matches", "topbar.plantLibrary"],
  ["/dashboard/tools/proposals", "topbar.proposalMaker"],
  ["/dashboard/tools", "nav.tools"],
  ["/dashboard/notifications", "nav.notifications"],
  ["/dashboard/equipment", "nav.equipment"],
  ["/dashboard/equipment-tickets", "nav.equipment"],
  ["/dashboard/scheduler", "nav.schedule"],
  ["/dashboard/schedule", "nav.schedule"],
  ["/dashboard/operations", "nav.operations"],
  ["/dashboard/seasons", "nav.operations"],
  ["/dashboard/billing", "nav.billing"],
  ["/dashboard/properties", "nav.customers"],
  ["/admin", "nav.adminHome"],
];

const matches = (location: string, prefix: string) => location === prefix || location.startsWith(prefix + "/");

/** The translation key naming the current page. Never empty. */
export function pageNameKey(location: string, user: NavUser | null, now?: Date): string {
  const path = location.split(/[?#]/)[0];
  if (user) {
    let best: { labelKey: string; length: number } | null = null;
    for (const group of getNavForUser(user, now)) {
      for (const item of group.items) {
        if (!navItemIsActive(item, path)) continue;
        const length = Math.max(...item.activeMatch.filter(p => p === path || path.startsWith(p + "/") || (p === "/dashboard" && path === p)).map(p => p.length));
        if (!best || length > best.length) best = { labelKey: item.labelKey, length };
      }
    }
    if (best) return best.labelKey;
  }
  const section = SECTION_NAMES.find(([prefix]) => matches(path, prefix));
  return section ? section[1] : "nav.dashboard";
}
