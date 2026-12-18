/**
 * Browser-safe registry of Settings pages. No database imports.
 *
 * This is the only place that says which Settings pages exist, their order,
 * their group and who may see or open them. The Settings modal list, in-app
 * links, old-URL redirects and (later) server read checks all read it.
 */
import { accessRole } from "./accessRole";

export type SettingsViewer = { activeRole?: string | null; isSuperAdminBool?: boolean | null } | null | undefined;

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
  /** Who sees the page in the Settings list. */
  listRoles: readonly string[];
  /** Who may open the page from a link or URL. */
  openRoles: readonly string[];
};

const ADMIN = ["admin"] as const;
const ADMIN_OFFICE = ["admin", "office"] as const;
const page = (
  key: string, group: SettingsGroupKey, listRoles: readonly string[] = ADMIN, openRoles: readonly string[] = listRoles,
): SettingsPageDef => ({ key, group, labelKey: `settings.rail.items.${key}`, listRoles, openRoles });

/** Ordered list of every Settings page. Role lists are copied from the pre-modal Settings code. */
export const SETTINGS_PAGES: readonly SettingsPageDef[] = [
  page("company", "company"),
  page("documents", "company"),
  page("seasons", "company"),
  page("benchmarks", "company"),
  page("crews", "company"),
  page("subcontractors", "company", ADMIN_OFFICE),
  page("property-management", "company", ADMIN_OFFICE),
  page("service-plans", "services"),
  page("work-item-templates", "services"),
  page("chemical-products", "services"),
  page("contracts", "services"),
  page("service-calendar", "scheduling", ADMIN_OFFICE),
  page("email-wording", "communication", ADMIN_OFFICE),
  page("notification-templates", "communication", ADMIN, ADMIN),
  page("shared-mailboxes", "communication", ADMIN, ADMIN_OFFICE),
  page("billing", "integrations"),
  page("qbo-customers", "integrations", ADMIN, ADMIN_OFFICE),
  page("features", "system"),
  page("database", "system"),
];

export const SETTINGS_PAGE_KEYS: readonly string[] = SETTINGS_PAGES.map(p => p.key);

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

function allows(user: SettingsViewer, roles: readonly string[]): boolean {
  if (!user) return false;
  if (user.isSuperAdminBool) return true;
  return roles.includes(accessRole(user.activeRole ?? ""));
}

export type SettingsPageGroup = { key: SettingsGroupKey; labelKey: string; pages: SettingsPageDef[] };

/** Pages this viewer sees in the Settings list, grouped in order. Empty groups are dropped. */
export function settingsPagesFor(user: SettingsViewer): SettingsPageGroup[] {
  if (!user) return [];
  return SETTINGS_GROUPS
    .map(group => ({
      key: group.key,
      labelKey: group.labelKey,
      pages: SETTINGS_PAGES.filter(p => p.group === group.key && allows(user, p.listRoles)),
    }))
    .filter(group => group.pages.length > 0);
}

export function canOpenSettingsPage(user: SettingsViewer, key: string): boolean {
  const def = settingsPage(key);
  return !!def && allows(user, def.openRoles);
}

/** Page opened when no (or no permitted) page is requested; null means no Settings for this viewer. */
export function defaultSettingsPage(user: SettingsViewer): string | null {
  if (!user) return null;
  if (user.isSuperAdminBool) return "company";
  const role = accessRole(user.activeRole ?? "");
  if (role === "admin") return "company";
  if (role === "office") return "property-management";
  return null;
}

/** Map aliases, then return the requested key if this viewer may open it, else their default page. */
export function resolveSettingsKey(user: SettingsViewer, requested: string | null | undefined): string | null {
  const key = requested ? SETTINGS_ALIASES[requested] ?? requested : null;
  if (key && canOpenSettingsPage(user, key)) return key;
  return defaultSettingsPage(user);
}
