/**
 * Browser-safe registry of Settings pages. No database imports.
 *
 * This is the only place that says which Settings pages exist, their order,
 * their group, who sees them, who may change them and which app areas they
 * affect. The Settings modal list, in-app links, old-URL redirects and the
 * server read checks all read it.
 *
 * Visibility rule: a person sees a Settings page if they can open an app page
 * that setting affects. Changing a page follows today's server write gates and
 * never widens through this file.
 */
import { accessRole } from "./accessRole";

export type SettingsViewer = {
  activeRole?: string | null;
  activeTags?: readonly string[] | null;
  isSuperAdminBool?: boolean | null;
} | null | undefined;

export const SETTINGS_GROUPS = [
  { key: "company", labelKey: "settings.rail.sections.company" },
  { key: "services", labelKey: "settings.rail.sections.services" },
  { key: "scheduling", labelKey: "settings.rail.sections.scheduling" },
  { key: "communication", labelKey: "settings.rail.sections.communication" },
  { key: "integrations", labelKey: "settings.rail.sections.integrations" },
  { key: "system", labelKey: "settings.rail.sections.system" },
] as const;
export type SettingsGroupKey = typeof SETTINGS_GROUPS[number]["key"];

export type SettingsPageDef = {
  key: string;
  group: SettingsGroupKey;
  labelKey: string;
  /** Roles (besides admin, account manager and super admin) who see and may open the page. */
  seeRoles: readonly string[];
  /** Billing-tagged members of any role also see the page. */
  seeBilling: boolean;
  /** i18n keys of the app areas this setting affects. */
  usedBy: readonly string[];
};

const used = (...areas: string[]) => areas.map(area => `settings.usedBy.${area}`);
const page = (
  key: string, group: SettingsGroupKey, seeRoles: readonly string[], usedBy: readonly string[], seeBilling = false,
): SettingsPageDef => ({ key, group, labelKey: `settings.rail.items.${key}`, seeRoles, seeBilling, usedBy });

const OFFICE = ["office"];
const FIELD_LEADS = ["office", "field_manager", "chemical_manager", "irrigation_manager"];

/** Ordered list of every Settings page. */
export const SETTINGS_PAGES: readonly SettingsPageDef[] = [
  page("company", "company", [], used("everyPage")),
  page("documents", "company", OFFICE, used("estimates", "invoicing", "proposals"), true),
  page("seasons", "company", FIELD_LEADS, used("scheduling", "campaigns", "contracts")),
  page("benchmarks", "company", OFFICE, used("reports", "revenue")),
  page("crews", "company", ["office", "field_manager", "irrigation_manager"], used("scheduling", "routes")),
  page("subcontractors", "company", ["office", "field_manager"], used("snow", "scheduling")),
  page("property-management", "company", OFFICE, used("customers", "contracts")),
  page("service-plans", "services", [...FIELD_LEADS, "landscape_supervisor"], used("customers", "campaigns")),
  page("work-item-templates", "services", ["office", "field_manager"], used("tickets")),
  page("chemical-products", "services", FIELD_LEADS, used("campaigns")),
  page("contracts", "services", OFFICE, used("contracts", "estimates")),
  page("service-calendar", "scheduling", FIELD_LEADS, used("scheduling", "campaigns")),
  page("email-wording", "communication", OFFICE, used("threads", "estimates", "invoicing"), true),
  page("notification-templates", "communication", FIELD_LEADS, used("campaigns")),
  page("shared-mailboxes", "communication", OFFICE, used("threads")),
  page("billing", "integrations", OFFICE, used("invoicing")),
  page("qbo-customers", "integrations", OFFICE, used("customers", "invoicing"), true),
  page("features", "system", [], used("everyPage")),
  page("database", "system", [], used("system")),
];

export const SETTINGS_PAGE_KEYS: readonly string[] = SETTINGS_PAGES.map(p => p.key);

/**
 * Today's write rule for each page, read from what the page's save endpoints allow.
 * Super admins may always change. This table never grants a write the server refuses.
 * Seasons follows the company settings save (season months); season records keep
 * their own server gate but the page stays one rule.
 */
export const SETTINGS_EDIT_ROLES: Readonly<Record<string, readonly string[]>> = {
  company: ["admin"],
  documents: ["admin"],
  seasons: ["admin"],
  benchmarks: ["admin"],
  crews: ["admin", "office"],
  subcontractors: ["admin", "office"],
  "property-management": ["admin", "office"],
  "service-plans": ["admin"],
  "work-item-templates": ["admin", "office"],
  "chemical-products": ["admin", "chemical_manager"],
  contracts: ["admin"],
  "service-calendar": ["admin"],
  "email-wording": ["admin"],
  "notification-templates": ["admin"],
  "shared-mailboxes": ["admin", "office"],
  billing: ["admin"],
  "qbo-customers": ["admin", "office"],
  features: ["admin"],
  database: ["admin"],
};

/** Retired settings URL segments and the page each one now opens. */
export const SETTINGS_ALIASES: Readonly<Record<string, string>> = {
  "email-templates": "email-wording",
  "mailbox-accounts": "shared-mailboxes",
  "my-mailbox": "shared-mailboxes",
  "service-timing": "service-calendar",
};

export function settingsPage(key: string): SettingsPageDef | undefined {
  return SETTINGS_PAGES.find(p => p.key === key);
}

function canSee(user: SettingsViewer, def: SettingsPageDef): boolean {
  if (!user) return false;
  if (user.isSuperAdminBool) return true;
  const role = accessRole(user.activeRole ?? "");
  if (role === "admin") return true;
  if (def.seeRoles.includes(role)) return true;
  return def.seeBilling && !!user.activeTags?.includes("billing");
}

export type SettingsPageGroup = { key: SettingsGroupKey; labelKey: string; pages: SettingsPageDef[] };

/** Pages this viewer sees in the Settings list, grouped in order. Empty groups are dropped. */
export function settingsPagesFor(user: SettingsViewer): SettingsPageGroup[] {
  if (!user) return [];
  return SETTINGS_GROUPS
    .map(group => ({
      key: group.key,
      labelKey: group.labelKey,
      pages: SETTINGS_PAGES.filter(p => p.group === group.key && canSee(user, p)),
    }))
    .filter(group => group.pages.length > 0);
}

/** True when the viewer has at least one visible Settings page (drives the sidebar, profile menu and redirects). */
export function hasSettingsPages(user: SettingsViewer): boolean {
  return SETTINGS_PAGES.some(p => canSee(user, p));
}

/** Seeing a page and opening it from a link or URL are the same rule. */
export function canOpenSettingsPage(user: SettingsViewer, key: string): boolean {
  const def = settingsPage(key);
  return !!def && canSee(user, def);
}

/** Server reads behind a page are allowed for anyone who can see the page. */
export function settingsReadAllowed(user: SettingsViewer, key: string): boolean {
  return canOpenSettingsPage(user, key);
}

/** Today's write rule for the page. Never true for a page the viewer cannot see. */
export function canEditSettingsPage(user: SettingsViewer, key: string): boolean {
  if (!user || !canOpenSettingsPage(user, key)) return false;
  if (user.isSuperAdminBool) return true;
  return (SETTINGS_EDIT_ROLES[key] ?? []).includes(accessRole(user.activeRole ?? ""));
}

/** i18n key naming who can change the page ("Admins", "Admins and office", ...). */
export function settingsEditorsKey(key: string): string {
  return `settings.viewOnly.who.${(SETTINGS_EDIT_ROLES[key] ?? ["admin"]).join("_")}`;
}

/** Page opened when no (or no permitted) page is requested: the first visible page, or null. */
export function defaultSettingsPage(user: SettingsViewer): string | null {
  return SETTINGS_PAGES.find(p => canSee(user, p))?.key ?? null;
}

/** Map aliases, then return the requested key if this viewer may open it, else their default page. */
export function resolveSettingsKey(user: SettingsViewer, requested: string | null | undefined): string | null {
  const key = requested ? SETTINGS_ALIASES[requested] ?? requested : null;
  if (key && canOpenSettingsPage(user, key)) return key;
  return defaultSettingsPage(user);
}
