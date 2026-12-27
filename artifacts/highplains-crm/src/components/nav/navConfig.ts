import type { LucideIcon } from "lucide-react";
import { accessRole } from "../../../../../lib/db/src/accessRole";
import { hasSettingsPages } from "../../../../../lib/db/src/settingsPages";
import {
  LayoutDashboard, Building2, Settings, Shield, DollarSign, ClipboardList, UserCheck,
  Map, CalendarDays, FileText, FileBarChart, MessagesSquare, MessageSquare, Flag, Receipt,
  Users, Snowflake, FolderOpen, Megaphone, Wrench, FolderKanban, Gavel, Route,
} from "lucide-react";
import { showBillingSidebar } from "@/lib/billing";
import { localDateString } from "@/shared/scheduleBy";
import { firstMapHref, workViewsFor } from "./workNav";

export type NavRole =
  | "account_manager"
  | "admin" | "office" | "field_manager" | "chemical_manager" | "field"
  | "irrigation_manager" | "shop_manager" | "mapping" | "landscape_supervisor" | "crew_supervisor";

export interface NavUser {
  activeRole: NavRole;
  activeTags?: string[];
  isSuperAdminBool?: boolean;
}

export type NavBadge = "companyDocuments" | "billing" | "scheduling" | "flags" | "unsorted" | "mentions" | "qboReview";

export interface NavItemDef {
  key: string;
  labelKey: string | ((user: NavUser) => string);
  icon: LucideIcon;
  href: string | ((user: NavUser) => string);
  visible: (user: NavUser) => boolean;
  badge?: NavBadge;
  /** Independent second badge (never summed with badge). */
  secondaryBadge?: NavBadge;
  activeMatch?: string[];
}

export interface NavGroupDef {
  key: string;
  labelKey: string | null;
  items: NavItemDef[];
}

export interface ResolvedNavItem {
  key: string;
  labelKey: string;
  icon: LucideIcon;
  href: string;
  path: string;
  badge?: NavBadge;
  secondaryBadge?: NavBadge;
  activeMatch: string[];
}

export interface ResolvedNavGroup {
  key: string;
  labelKey: string | null;
  items: ResolvedNavItem[];
}

export function navItemIsActive(item: Pick<ResolvedNavItem, "key" | "activeMatch">, location: string) {
  // Route map belongs to Maps, not the customer-directory/detail family.
  if (item.key === "customers" && /^\/dashboard\/customers\/map(?:\/|$)/.test(location)) return false;
  return item.activeMatch.some(path => path === "/dashboard"
    ? location === path
    : location === path || location.startsWith(path + "/"));
}

const is = (...roles: NavRole[]) => (u: NavUser) => roles.includes(accessRole(u.activeRole));
const AO: NavRole[] = ["admin", "office"];

export const NAV_GROUPS: NavGroupDef[] = [
  {
    key: "top",
    labelKey: null,
    items: [
      { key: "dashboard", labelKey: "nav.dashboard", icon: LayoutDashboard, href: "/dashboard",
        visible: is("admin", "office", "field_manager", "chemical_manager", "irrigation_manager", "shop_manager", "landscape_supervisor", "field") },
      { key: "mentions", labelKey: "nav.mentions", icon: MessageSquare, href: "/dashboard/mentions",
        badge: "mentions", visible: () => true },
      { key: "flags", labelKey: "nav.flags", icon: Flag, href: "/dashboard/flags", badge: "flags", visible: is(...AO) },
    ],
  },
  {
    key: "work",
    labelKey: "nav.work",
    items: [
      { key: "tickets",
        labelKey: (u) => (u.activeRole === "landscape_supervisor" ? "nav.myWork" : "nav.tickets"),
        icon: ClipboardList, href: "/dashboard/tickets/my",
        // Shown only for billing-tagged users without Invoicing (AppSidebar decides).
        secondaryBadge: "qboReview",
        activeMatch: ["/dashboard/tickets", "/dashboard/my-batches"],
        visible: (u) => workViewsFor("tickets", u.activeRole).some(item => item.key === "mine") || !!u.activeTags?.includes("billing") },
      { key: "scheduling", labelKey: "nav.scheduling", icon: CalendarDays, href: "/dashboard/scheduling",
        badge: "scheduling", visible: is("admin", "office", "field_manager") },
      { key: "routes", labelKey: "nav.routes", icon: Route, href: "/dashboard/routes",
        visible: is("admin", "office", "field_manager", "irrigation_manager") },
      { key: "campaigns", labelKey: "nav.campaigns", icon: Megaphone, href: "/dashboard/campaigns",
        visible: is("admin", "office", "field_manager", "chemical_manager", "irrigation_manager") },
      { key: "equipment", labelKey: "nav.equipment", icon: Wrench,
        href: (u) => (is(...AO)(u) ? "/dashboard/equipment/overview" : "/dashboard/equipment/shop"),
        activeMatch: ["/dashboard/equipment"],
        visible: is("admin", "office", "shop_manager") },
      { key: "snow", labelKey: "nav.snow", icon: Snowflake, href: "/dashboard/snow",
        visible: is("admin", "office", "field_manager") },
    ],
  },
  {
    key: "customers",
    labelKey: "nav.customersGroup",
    items: [
      { key: "customers", labelKey: "nav.customers", icon: Building2,
        href: (u) => (is("admin", "office", "field_manager")(u) ? "/dashboard/customers" : "/dashboard/field-customers"),
        visible: is("admin", "office", "field_manager", "chemical_manager", "irrigation_manager", "landscape_supervisor") },
      { key: "contracts", labelKey: "nav.contracts", icon: FileText, href: "/dashboard/contracts", visible: is(...AO) },
      { key: "maps",
        labelKey: (u) => (u.activeRole === "mapping" ? "nav.customerMaps" : "nav.maps"),
        icon: Map, href: (u) => firstMapHref(u.activeRole)!,
        activeMatch: ["/dashboard/maps", "/dashboard/customers/map"],
        visible: (u) => !!firstMapHref(u.activeRole) },
      { key: "inbox", labelKey: "nav.threads", icon: MessagesSquare,
        href: "/dashboard/communications",
        activeMatch: ["/dashboard/communications"], badge: "unsorted", visible: is(...AO) },
    ],
  },
  {
    key: "business",
    labelKey: "nav.business",
    items: [
      // The Project Center owns the estimates pages too, so it stays active on both families.
      { key: "projects", labelKey: "nav.projectCenter", icon: FolderKanban, href: "/dashboard/projects",
        activeMatch: ["/dashboard/projects", "/dashboard/estimates"], visible: is(...AO) },
      { key: "bids", labelKey: "nav.bids", icon: Gavel, href: "/dashboard/bids", visible: is(...AO) },
      { key: "billing", labelKey: "nav.invoicing", icon: Receipt, href: "/dashboard/invoicing", badge: "billing", secondaryBadge: "qboReview",
        visible: (u) => showBillingSidebar(u) },
      { key: "revenue", labelKey: "nav.revenue", icon: DollarSign, href: "/dashboard/revenue", visible: is(...AO) },
      { key: "reports", labelKey: "nav.reports", icon: FileBarChart, href: "/dashboard/reports", visible: is(...AO) },
    ],
  },
  {
    key: "footer",
    labelKey: null,
    items: [
      { key: "companyDocuments", labelKey: "nav.companyDocuments", icon: FolderOpen, href: "/dashboard/company-documents",
        visible: () => true, badge: "companyDocuments" },
      { key: "settings", labelKey: "nav.settings", icon: Settings, href: "/dashboard/settings",
        // Anyone with at least one visible Settings page (registry rule).
        visible: (u) => hasSettingsPages(u) },
      { key: "team", labelKey: "nav.team", icon: Users, href: "/dashboard/users", visible: is("admin") },
    ],
  },
];

const SUPER_ADMIN_GROUPS: NavGroupDef[] = [
  {
    key: "platform",
    labelKey: "nav.platformAdmin",
    items: [{ key: "adminHome", labelKey: "nav.adminHome", icon: Shield, href: "/admin", visible: () => true }],
  },
  {
    key: "superTop",
    labelKey: "nav.dashboard",
    items: [
      { key: "mentions", labelKey: "nav.mentions", icon: MessageSquare, href: "/dashboard/mentions",
        badge: "mentions", visible: () => true },
      { key: "myTickets", labelKey: "nav.myTickets", icon: UserCheck, href: "/dashboard/tickets/my", visible: (u) => showBillingSidebar(u) },
      { key: "billing", labelKey: "nav.invoicing", icon: Receipt, href: "/dashboard/invoicing", badge: "billing", secondaryBadge: "qboReview", visible: (u) => showBillingSidebar(u) },
    ],
  },
];

/** Resolve identity from the shared definitions, independently of permission checks. */
export function navigationIcon(key: string): LucideIcon {
  const item = [...NAV_GROUPS, ...SUPER_ADMIN_GROUPS].flatMap(group => group.items).find(item => item.key === key);
  if (!item) throw new Error(`Unknown navigation key: ${key}`);
  return item.icon;
}

function isWinterSeason(now: Date): boolean {
  const month = Number(localDateString(now).slice(5, 7));
  return month >= 11 || month <= 4;
}

function resolve(def: NavItemDef, user: NavUser): ResolvedNavItem {
  const href = typeof def.href === "function" ? def.href(user) : def.href;
  const activeMatch = def.activeMatch ?? [href];
  return {
    key: def.key,
    labelKey: typeof def.labelKey === "function" ? def.labelKey(user) : def.labelKey,
    icon: def.icon,
    href,
    path: href.split("?")[0],
    badge: def.badge,
    ...(def.secondaryBadge ? { secondaryBadge: def.secondaryBadge } : {}),
    activeMatch,
  };
}

export function getNavForUser(user: NavUser, now: Date = new Date()): ResolvedNavGroup[] {
  const groups = user.isSuperAdminBool ? SUPER_ADMIN_GROUPS : NAV_GROUPS;
  const winter = isWinterSeason(now);
  return groups
    .map((g) => {
      let defs = g.items.filter((i) => i.visible(user));
      if (g.key === "work") {
        const snow = defs.find((i) => i.key === "snow");
        if (snow) {
          const rest = defs.filter((i) => i !== snow);
          defs = winter ? [snow, ...rest] : [...rest, snow];
        }
      }
      return { key: g.key, labelKey: g.labelKey, items: defs.map((d) => resolve(d, user)) };
    })
    .filter((g) => g.items.length > 0);
}

