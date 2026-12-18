import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import i18n from "@/i18n";
import {
  SETTINGS_ALIASES, SETTINGS_EDIT_ROLES, SETTINGS_GROUPS, SETTINGS_PAGES, SETTINGS_PAGE_KEYS, canEditSettingsPage, canOpenSettingsPage,
  defaultSettingsPage, hasSettingsPages, resolveSettingsKey, settingsEditorsKey, settingsPage, settingsPagesFor, settingsReadAllowed,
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
/* S1 open rules: admin, account manager and super admin opened every page; office opened these. */
const S1_OFFICE_OPENS = ["subcontractors", "property-management", "service-calendar", "email-wording", "shared-mailboxes", "qbo-customers"];
const FIELD_LEAD_PAGES = ["seasons", "service-plans", "chemical-products", "service-calendar", "notification-templates"];
/* The S2 slice table: who sees each page besides admins. */
const VISIBLE: Record<string, string[]> = {
  office: ["documents", "seasons", "benchmarks", "crews", "subcontractors", "property-management", "service-plans", "work-item-templates",
    "chemical-products", "contracts", "service-calendar", "email-wording", "notification-templates", "shared-mailboxes", "billing", "qbo-customers"],
  field_manager: ["seasons", "crews", "subcontractors", "service-plans", "work-item-templates", "chemical-products", "service-calendar", "notification-templates"],
  chemical_manager: FIELD_LEAD_PAGES,
  irrigation_manager: ["seasons", "crews", "service-plans", "chemical-products", "service-calendar", "notification-templates"],
  landscape_supervisor: ["service-plans"],
  field: [], shop_manager: [], crew_supervisor: [], mapping: [],
};
const NO_PAGES = ["field", "shop_manager", "crew_supervisor", "mapping"];
const BILLING_PAGES = ["documents", "email-wording", "qbo-customers"];
/* Today's server write gates per page (S2 never widens these). */
const EDITORS: Record<string, string[]> = {
  company: ["admin"], documents: ["admin"], seasons: ["admin"], benchmarks: ["admin"], crews: ["admin", "office"],
  subcontractors: ["admin", "office"], "property-management": ["admin", "office"], "service-plans": ["admin"],
  "work-item-templates": ["admin", "office"], "chemical-products": ["admin", "chemical_manager"], contracts: ["admin"],
  "service-calendar": ["admin"], "email-wording": ["admin"], "notification-templates": ["admin"], "shared-mailboxes": ["admin", "office"],
  billing: ["admin"], "qbo-customers": ["admin", "office"], features: ["admin"], database: ["admin"],
};
const keys = (groups: ReturnType<typeof settingsPagesFor>) => groups.flatMap(group => group.pages.map(page => page.key));
const app = readFileSync(new URL("../../App.tsx", import.meta.url), "utf8");
const server = (file: string) => readFileSync(new URL(`../../../../api-server/src/routes/${file}`, import.meta.url), "utf8");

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

  it("shows each role the pages from the slice table and drops empty groups", () => {
    expect(keys(settingsPagesFor({ activeRole: "admin" }))).toHaveLength(19);
    expect(keys(settingsPagesFor({ activeRole: "account_manager" }))).toHaveLength(19);
    expect(keys(settingsPagesFor({ activeRole: "field", isSuperAdminBool: true }))).toHaveLength(19);
    for (const [activeRole, pages] of Object.entries(VISIBLE)) {
      expect(keys(settingsPagesFor({ activeRole })), activeRole).toEqual(pages);
      expect(hasSettingsPages({ activeRole }), activeRole).toBe(pages.length > 0);
    }
    expect(settingsPagesFor({ activeRole: "landscape_supervisor" }).map(group => group.key)).toEqual(["services"]);
    for (const activeRole of NO_PAGES) expect(settingsPagesFor({ activeRole })).toEqual([]);
    expect(settingsPagesFor(null)).toEqual([]);
    expect(hasSettingsPages(null)).toBe(false);
    expect(settingsPage("database")?.seeRoles).toEqual([]);
  });

  it("shows billing-tagged members of any role the billing pages", () => {
    expect(keys(settingsPagesFor({ activeRole: "field", activeTags: ["billing"] }))).toEqual(BILLING_PAGES);
    expect(hasSettingsPages({ activeRole: "crew_supervisor", activeTags: ["billing"] })).toBe(true);
    expect(keys(settingsPagesFor({ activeRole: "field_manager", activeTags: ["billing"] })))
      .toEqual(SETTINGS_PAGE_KEYS.filter(key => VISIBLE.field_manager.includes(key) || BILLING_PAGES.includes(key)));
    expect(keys(settingsPagesFor({ activeRole: "field", activeTags: ["other"] }))).toEqual([]);
    for (const page of SETTINGS_PAGES) expect(page.seeBilling, page.key).toBe(BILLING_PAGES.includes(page.key));
  });

  it("keeps every S1 open rule: admins, account managers and office still open their pages", () => {
    for (const page of SETTINGS_PAGES) {
      expect(canOpenSettingsPage({ activeRole: "admin" }, page.key), page.key).toBe(true);
      expect(canOpenSettingsPage({ activeRole: "account_manager" }, page.key), page.key).toBe(true);
      expect(canOpenSettingsPage({ activeRole: "crew_supervisor", isSuperAdminBool: true }, page.key), page.key).toBe(true);
      expect(canOpenSettingsPage({ activeRole: "office" }, page.key), page.key).toBe(VISIBLE.office.includes(page.key));
      for (const [activeRole, pages] of Object.entries(VISIBLE))
        expect(settingsReadAllowed({ activeRole }, page.key), `${activeRole} ${page.key}`).toBe(pages.includes(page.key));
    }
    for (const key of S1_OFFICE_OPENS) expect(canOpenSettingsPage({ activeRole: "office" }, key), key).toBe(true);
    expect(canOpenSettingsPage({ activeRole: "admin" }, "my-mailbox")).toBe(false);
  });

  it("records today's write rule per page and never lets a viewer edit what they cannot see", () => {
    expect(SETTINGS_EDIT_ROLES).toEqual(EDITORS);
    for (const page of SETTINGS_PAGES) {
      expect(canEditSettingsPage({ activeRole: "admin" }, page.key)).toBe(true);
      expect(canEditSettingsPage({ activeRole: "account_manager" }, page.key)).toBe(true);
      expect(canEditSettingsPage({ activeRole: "field", isSuperAdminBool: true }, page.key)).toBe(true);
      for (const [activeRole, pages] of Object.entries(VISIBLE))
        expect(canEditSettingsPage({ activeRole }, page.key), `${activeRole} ${page.key}`)
          .toBe(pages.includes(page.key) && EDITORS[page.key].includes(activeRole));
      expect(canEditSettingsPage({ activeRole: "field", activeTags: ["billing"] }, page.key)).toBe(false);
      expect(i18n.t(settingsEditorsKey(page.key))).not.toBe(settingsEditorsKey(page.key));
    }
    expect(i18n.t(settingsEditorsKey("crews"))).toBe("Admins and office");
    expect(i18n.t(settingsEditorsKey("email-wording"))).toBe("Admins");
  });

  it("matches the edit table to the server write gates it mirrors", () => {
    const body = (source: string, route: string) => source.slice(source.indexOf(route), source.indexOf(route) + 400);
    const crews = server("crewsAndMobile.ts");
    // Crews and work-item template writes keep the admin/office gate; their reads widen.
    expect(body(crews, 'app.post("/api/crews"')).toMatch(/adminOrOffice\(req, res\)/);
    expect(body(crews, 'app.post("/api/service-type-templates"')).toMatch(/adminOrOffice\(req, res\)/);
    expect(body(crews, 'app.get("/api/crews"')).toMatch(/adminOfficeOrSettingsViewer\(req, res, "crews"\)/);
    // Subcontractor writes stay admin/office; documents writes stay admin.
    expect(server("snow.ts")).toMatch(/\["GET", "HEAD"\]\.includes\(req\.method\) && settingsReadAllowed\(user, "subcontractors"\)[\s\S]{0,80}\["admin", "office"\]/);
    expect(server("documentSettings.ts")).toMatch(/\["GET", "HEAD"\]\.includes\(req\.method\) && settingsReadAllowed\(user, "documents"\)[\s\S]{0,40}user\.accessRole !== "admin"/);
    const routes = server("routes.ts");
    expect(body(routes, 'app.patch("/api/email-templates/:id"')).toMatch(/accessRole !== "admin"/);
  });

  it("resolves aliases and falls back to each viewer's first visible page", () => {
    expect(SETTINGS_ALIASES).toEqual({
      "email-templates": "email-wording", "mailbox-accounts": "shared-mailboxes", "my-mailbox": "shared-mailboxes", "service-timing": "service-calendar",
    });
    expect(defaultSettingsPage({ activeRole: "admin" })).toBe("company");
    expect(defaultSettingsPage({ activeRole: "account_manager" })).toBe("company");
    expect(defaultSettingsPage({ activeRole: "field", isSuperAdminBool: true })).toBe("company");
    expect(defaultSettingsPage({ activeRole: "office" })).toBe("documents");
    expect(defaultSettingsPage({ activeRole: "field_manager" })).toBe("seasons");
    expect(defaultSettingsPage({ activeRole: "landscape_supervisor" })).toBe("service-plans");
    expect(defaultSettingsPage({ activeRole: "field", activeTags: ["billing"] })).toBe("documents");
    for (const activeRole of NO_PAGES) expect(defaultSettingsPage({ activeRole })).toBeNull();
    expect(resolveSettingsKey({ activeRole: "admin" }, "email-templates")).toBe("email-wording");
    expect(resolveSettingsKey({ activeRole: "office" }, "my-mailbox")).toBe("shared-mailboxes");
    expect(resolveSettingsKey({ activeRole: "office" }, "service-timing")).toBe("service-calendar");
    expect(resolveSettingsKey({ activeRole: "field_manager" }, "crews")).toBe("crews");
    expect(resolveSettingsKey({ activeRole: "admin" }, "benchmarks")).toBe("benchmarks");
    expect(resolveSettingsKey({ activeRole: "admin" }, "unknown")).toBe("company");
    for (const key of ["company", "features", "database"])
      expect(resolveSettingsKey({ activeRole: "office" }, key)).toBe("documents");
    expect(resolveSettingsKey({ activeRole: "field_manager" }, "documents")).toBe("seasons");
    expect(resolveSettingsKey({ activeRole: "field" }, "company")).toBeNull();
    expect(resolveSettingsKey({ activeRole: "field" }, "my-mailbox")).toBeNull();
  });

  it("gives every page a Used by list with translations", async () => {
    await i18n.changeLanguage("en");
    for (const page of SETTINGS_PAGES) {
      expect(page.usedBy.length, page.key).toBeGreaterThan(0);
      for (const key of page.usedBy) expect(i18n.t(key), key).not.toBe(key);
    }
    expect(settingsPage("crews")?.usedBy.map(key => i18n.t(key))).toEqual(["Scheduling", "Routes"]);
  });

  it("gives every registry page exactly one view and icon, holding no roles of its own", () => {
    expect(Object.keys(SETTINGS_PAGE_VIEWS).sort()).toEqual(SETTINGS_PAGES.map(page => page.key).sort());
    for (const view of Object.values(SETTINGS_PAGE_VIEWS)) expect(view.icon).toBeTruthy();
  });

  it("opens every old settings route for anyone with a visible page, redirecting into the modal", () => {
    const gate = (path: string) => app.match(new RegExp(`<ProtectedRoute path="${path}" component=\\{SettingsRedirect\\} access=\\{(\\w+)\\} />`))?.[1];
    for (const key of ["shared-mailboxes", "mailbox-accounts", "email-templates", "email-wording", "notification-templates", "qbo-customers",
      "service-calendar", "service-timing", "crews", "subcontractors", ":tab"])
      expect(gate(`/dashboard/settings/${key}`), key).toBe("hasSettingsPages");
    expect(gate("/dashboard/settings")).toBe("hasSettingsPages");
    expect(app).not.toMatch(/component=\{SettingsRedirect\} allowedRoles=/);
    expect(app).toMatch(/path="\/dashboard\/settings\/my-mailbox">\s*\{hasSettingsPages\(user\) \? <SettingsRedirect \/> : <Redirect to="\/dashboard" replace \/>\}/);
    expect(app).not.toMatch(/\bSettingsPage\b|SettingsRailLayout|isSettingsRailPage/);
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
