import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import i18n from "@/i18n";
import {
  SETTINGS_ALIASES, SETTINGS_GROUPS, SETTINGS_PAGES, canOpenSettingsPage, defaultSettingsPage, resolveSettingsKey, settingsPagesFor,
} from "../../../../../lib/db/src/settingsPages";
import { SETTINGS_PAGE_VIEWS } from "./settingsPageViews";
import { requestedSettingsPage, settingsParam, withSettingsParam } from "./settingsUrl";

/* The pre-modal Settings rail (SETTINGS_SECTIONS), in order. */
const expected = [
  ["Company", ["company", "documents", "seasons", "benchmarks", "crews", "subcontractors", "property-management"]],
  ["Services & catalog", ["service-plans", "work-item-templates", "chemical-products", "contracts"]],
  ["Scheduling", ["service-calendar"]],
  ["Communication", ["email-wording", "notification-templates", "shared-mailboxes"]],
  ["Integrations", ["billing", "qbo-customers"]],
  ["System", ["features", "database"]],
] as const;
const labels = [
  "Company profile", "Documents", "Seasons", "Benchmarks", "Crews", "Subcontractors", "Property managers",
  "Service plans", "Work item templates", "Chemical products", "Contract defaults",
  "Service calendar", "Email wording", "Notification templates", "Shared mailboxes",
  "QuickBooks invoicing", "QuickBooks customer mapping", "Feature flags", "Database",
];
const spanish = [
  "Perfil de la empresa", "Documentos", "Temporadas", "Referencias", "Cuadrillas", "Subcontratistas", "Administradores de propiedades",
  "Planes de servicio", "Plantillas de trabajo", "Productos químicos", "Valores de contrato",
  "Calendario de servicios", "Redacción de correos", "Plantillas de notificación", "Buzones compartidos",
  "Facturación de QuickBooks", "Vinculación de clientes de QuickBooks", "Funciones", "Base de datos",
];
/* Pre-modal list roles: item(key, roles) in settingsNav.ts. */
const OFFICE_LISTED = ["subcontractors", "property-management", "service-calendar", "email-wording"];
/* Pre-modal open roles: standalone route allowedRoles; SettingsPage tabs fell back to the default for anyone else. */
const OFFICE_OPENS = [...OFFICE_LISTED, "shared-mailboxes", "qbo-customers"];
const OTHER_ROLES = ["field", "field_manager", "chemical_manager", "irrigation_manager", "shop_manager", "landscape_supervisor", "crew_supervisor", "mapping"];
const keys = (groups: ReturnType<typeof settingsPagesFor>) => groups.flatMap(group => group.pages.map(page => page.key));
const app = readFileSync(new URL("../../App.tsx", import.meta.url), "utf8");

describe("Settings page registry", () => {
  it("has the same 19 keys, order and six groups as the pre-modal Settings rail", async () => {
    await i18n.changeLanguage("en");
    expect(SETTINGS_PAGES.map(page => page.key)).toEqual(expected.flatMap(([, k]) => k));
    expect(SETTINGS_PAGES).toHaveLength(19);
    expect(SETTINGS_GROUPS.map(group => i18n.t(group.labelKey))).toEqual(expected.map(([label]) => label));
    const groups = settingsPagesFor({ activeRole: "admin" });
    expect(groups.map(group => [i18n.t(group.labelKey), group.pages.map(page => page.key)])).toEqual(expected);
    expect(SETTINGS_PAGES.map(page => i18n.t(page.labelKey))).toEqual(labels);
    await i18n.changeLanguage("es");
    expect(SETTINGS_GROUPS.map(group => i18n.t(group.labelKey))).toEqual(["Empresa", "Servicios y catálogo", "Programación", "Comunicación", "Integraciones", "Sistema"]);
    expect(SETTINGS_PAGES.map(page => i18n.t(page.labelKey))).toEqual(spanish);
    await i18n.changeLanguage("en");
  });

  it("shows each role today's visible pages and drops empty groups", () => {
    expect(keys(settingsPagesFor({ activeRole: "admin" }))).toHaveLength(19);
    expect(keys(settingsPagesFor({ activeRole: "account_manager" }))).toHaveLength(19);
    expect(keys(settingsPagesFor({ activeRole: "field", isSuperAdminBool: true }))).toHaveLength(19);
    const office = settingsPagesFor({ activeRole: "office" });
    expect(office.map(group => group.key)).toEqual(["company", "scheduling", "communication"]);
    expect(keys(office)).toEqual(OFFICE_LISTED);
    for (const activeRole of OTHER_ROLES) expect(settingsPagesFor({ activeRole })).toEqual([]);
    expect(settingsPagesFor(null)).toEqual([]);
  });

  it("matches today's open rules: standalone route roles, otherwise the list roles", () => {
    for (const page of SETTINGS_PAGES) {
      expect(canOpenSettingsPage({ activeRole: "admin" }, page.key), page.key).toBe(true);
      expect(canOpenSettingsPage({ activeRole: "crew_supervisor", isSuperAdminBool: true }, page.key), page.key).toBe(true);
      expect(canOpenSettingsPage({ activeRole: "office" }, page.key), page.key).toBe(OFFICE_OPENS.includes(page.key));
      for (const activeRole of OTHER_ROLES) expect(canOpenSettingsPage({ activeRole }, page.key)).toBe(false);
    }
    expect(SETTINGS_PAGES.find(page => page.key === "notification-templates")?.openRoles).toEqual(["admin"]);
    expect(canOpenSettingsPage({ activeRole: "admin" }, "my-mailbox")).toBe(false);
  });

  it("resolves aliases and falls back to each viewer's default page", () => {
    expect(SETTINGS_ALIASES).toEqual({
      "email-templates": "email-wording", "mailbox-accounts": "shared-mailboxes", "my-mailbox": "shared-mailboxes", "service-timing": "service-calendar",
    });
    expect(defaultSettingsPage({ activeRole: "admin" })).toBe("company");
    expect(defaultSettingsPage({ activeRole: "account_manager" })).toBe("company");
    expect(defaultSettingsPage({ activeRole: "field", isSuperAdminBool: true })).toBe("company");
    expect(defaultSettingsPage({ activeRole: "office" })).toBe("property-management");
    for (const activeRole of OTHER_ROLES) expect(defaultSettingsPage({ activeRole })).toBeNull();
    expect(resolveSettingsKey({ activeRole: "admin" }, "email-templates")).toBe("email-wording");
    expect(resolveSettingsKey({ activeRole: "office" }, "my-mailbox")).toBe("shared-mailboxes");
    expect(resolveSettingsKey({ activeRole: "office" }, "service-timing")).toBe("service-calendar");
    expect(resolveSettingsKey({ activeRole: "admin" }, "benchmarks")).toBe("benchmarks");
    expect(resolveSettingsKey({ activeRole: "admin" }, "unknown")).toBe("company");
    for (const key of ["contracts", "company", "seasons", "features", "notification-templates"])
      expect(resolveSettingsKey({ activeRole: "office" }, key)).toBe("property-management");
    expect(resolveSettingsKey({ activeRole: "field" }, "company")).toBeNull();
    expect(resolveSettingsKey({ activeRole: "field" }, "my-mailbox")).toBeNull();
  });

  it("gives every registry page exactly one view and icon, holding no roles of its own", () => {
    expect(Object.keys(SETTINGS_PAGE_VIEWS).sort()).toEqual(SETTINGS_PAGES.map(page => page.key).sort());
    for (const view of Object.values(SETTINGS_PAGE_VIEWS)) expect(view.icon).toBeTruthy();
  });

  it("keeps every old settings route behind today's role gate, redirecting into the modal", () => {
    const gate = (path: string) => app.match(new RegExp(`<ProtectedRoute path="${path}" component=\\{SettingsRedirect\\} allowedRoles=\\{(\\[[^\\]]+\\])\\} />`))?.[1];
    for (const key of ["shared-mailboxes", "mailbox-accounts", "email-templates", "email-wording", "qbo-customers", "service-calendar", "service-timing", "crews", "subcontractors", ":tab"])
      expect(JSON.parse(gate(`/dashboard/settings/${key}`) ?? "null"), key).toEqual(["admin", "office"]);
    expect(JSON.parse(gate("/dashboard/settings/notification-templates") ?? "null")).toEqual(["admin"]);
    expect(JSON.parse(gate("/dashboard/settings") ?? "null")).toEqual(["admin", "office"]);
    expect(app).toMatch(/path="\/dashboard\/settings\/my-mailbox">\s*\{user\?\.isSuperAdminBool \|\| user\?\.accessRole === "admin" \|\| user\?\.accessRole === "office"\s*\? <SettingsRedirect \/> : <Redirect to="\/dashboard" replace \/>\}/);
    expect(app).not.toMatch(/SettingsPage|SettingsRailLayout|isSettingsRailPage/);
    expect(app).toMatch(/<AppSidebar[\s\S]*?\/>\s*<SettingsModal \/>/);
    expect(app.indexOf("<SettingsModal />")).toBeGreaterThan(app.indexOf("<BreadcrumbsProvider>"));
  });

  it("reads and writes only the settings query parameter", () => {
    expect(settingsParam("a=1&settings=seasons")).toBe("seasons");
    expect(settingsParam("a=1")).toBeNull();
    expect(withSettingsParam("filter=a%26b%3Dc&settings=old&x=1", "seasons")).toBe("filter=a%26b%3Dc&x=1&settings=seasons");
    expect(withSettingsParam("filter=a%26b&settings=old", null)).toBe("filter=a%26b");
    expect(requestedSettingsPage("/dashboard/settings")).toBeNull();
    expect(requestedSettingsPage("/dashboard/settings/")).toBeNull();
    expect(requestedSettingsPage("/dashboard/settings/crews")).toBe("crews");
    expect(requestedSettingsPage("/dashboard/seasons")).toBe("seasons");
    expect(requestedSettingsPage("/dashboard/seasons/abc")).toBeUndefined();
    expect(requestedSettingsPage("/dashboard/estimates/settings/rates")).toBeUndefined();
  });
});
