/**
 * Settings S2: reads behind newly visible Settings pages widen to page viewers;
 * every write on the same routes keeps today's gate.
 *
 * The routes.ts handlers are extracted from source (same technique as
 * crewLinks.integration.test.ts) so the real gate code runs against a mocked store.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express, { type Express } from "express";
import request from "supertest";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { insertSettingsSchema, insertEmailTemplateSchema } from "@workspace/db";
import { settingsReadAllowed } from "../../../../lib/db/src/settingsPages";
import { accessRole } from "../../../../lib/db/src/accessRole";
import { matchesCapturedCompany } from "../lib/capturedCompany";
import { pickProvided } from "../lib/patchBody";

const calendar = vi.hoisted(() => ({
  listServiceCalendar: vi.fn(async () => ({ entries: [] })),
  replaceServiceCalendar: vi.fn(), loadStartingServiceCalendar: vi.fn(),
  CalendarConflict: class extends Error {},
}));
vi.mock("../services/serviceCalendar", () => calendar);
import { registerServiceCalendarRoutes } from "./serviceCalendar";

const fullSettings = {
  companyId: "a", companyName: "Fixture Co", mowingSeasonMonths: ["Apr"], cleanupSeasonMonths: ["Oct"],
  hourlyRateBenchmarks: { mowing: 60 }, featureFlags: "{\"qbo_write\":true}",
  defaultMailboxVisibility: "private", defaultSyncIntervalMinutes: 15,
};
const storage = {
  getSettings: vi.fn(async () => fullSettings), updateSettings: vi.fn(async () => fullSettings),
  getEmailTemplates: vi.fn(async () => []), updateEmailTemplate: vi.fn(async () => ({ id: "t" })),
  getSeasons: vi.fn(async () => []), createSeason: vi.fn(async () => ({ id: "s" })),
  getSeasonById: vi.fn(async () => ({ id: "s" })), updateSeason: vi.fn(async () => ({ id: "s" })), deleteSeason: vi.fn(),
  getChemicalNotificationTemplates: vi.fn(async () => []), getChemicalNotificationTemplate: vi.fn(async () => ({ id: "t" })),
  getCampaignsByTemplate: vi.fn(async () => []), deleteChemicalNotificationTemplate: vi.fn(),
};

const source = readFileSync(new URL("./routes.ts", import.meta.url), "utf8");
function block(startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + 1);
  if (start < 0 || end < 0) throw new Error(`Handler block moved: ${startMarker}`);
  return source.slice(start, end);
}
const handlers = [
  block('  app.get("/api/settings", async', '  // Company mail settings'),
  block('  app.get("/api/email-templates", async', '  // Get email rules for company'),
  block('  const seasonManagerRoles = ', '  app.patch("/api/campaigns/:id/season"'),
  block('  const isTemplateAdmin = ', '  // ─── Template-level label PDF signed URL'),
].join("\n");
const compiled = transformSync(handlers, { loader: "ts", target: "es2022" }).code;

function app(role: string, opts: { tags?: string[]; superAdmin?: boolean } = {}): Express {
  const instance = express(); instance.use(express.json());
  instance.use((req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => true, user: {
      id: "actor", activeCompanyId: "a", activeRole: role, accessRole: accessRole(role),
      activeTags: opts.tags ?? [], isSuperAdminBool: !!opts.superAdmin,
    } });
    next();
  });
  new Function("deps", `const { app, storage, settingsReadAllowed, matchesCapturedCompany, insertSettingsSchema, insertEmailTemplateSchema, pickProvided } = deps;\n${compiled}`)({
    app: instance, storage, settingsReadAllowed, matchesCapturedCompany, insertSettingsSchema, insertEmailTemplateSchema, pickProvided,
  });
  registerServiceCalendarRoutes(instance);
  return instance;
}

beforeEach(() => vi.clearAllMocks());

describe("GET /api/settings projection", () => {
  it("returns only the safe projection to Seasons/Benchmarks viewers and the full row to admins", async () => {
    for (const role of ["office", "field_manager", "chemical_manager", "irrigation_manager"]) {
      const r = await request(app(role)).get("/api/settings");
      expect(r.status, role).toBe(200);
      expect(r.body).toEqual({ companyId: "a", companyName: "Fixture Co", mowingSeasonMonths: ["Apr"],
        cleanupSeasonMonths: ["Oct"], hourlyRateBenchmarks: { mowing: 60 } });
      expect(r.body).not.toHaveProperty("featureFlags");
      expect(r.body).not.toHaveProperty("defaultMailboxVisibility");
      expect(r.body).not.toHaveProperty("defaultSyncIntervalMinutes");
    }
    for (const role of ["admin", "account_manager"]) expect((await request(app(role)).get("/api/settings")).body).toHaveProperty("featureFlags");
    expect((await request(app("office", { superAdmin: true })).get("/api/settings")).body).toHaveProperty("featureFlags");
  });
  it("still refuses outsiders and every non-admin save", async () => {
    for (const role of ["field", "crew_supervisor", "shop_manager"]) expect((await request(app(role)).get("/api/settings")).status, role).toBe(403);
    for (const role of ["office", "field_manager", "chemical_manager", "irrigation_manager"])
      expect((await request(app(role)).patch("/api/settings").send({ mowingSeasonMonths: [] })).status, role).toBe(403);
    expect(storage.updateSettings).not.toHaveBeenCalled();
  });
});

describe("GET /api/seasons", () => {
  it("widens to Seasons viewers while season writes keep admin, office and chemical manager", async () => {
    for (const role of ["field_manager", "irrigation_manager"]) {
      const a = app(role);
      expect((await request(a).get("/api/seasons")).status, role).toBe(200);
      expect((await request(a).post("/api/seasons").send({ name: "New" })).status, role).toBe(403);
      expect((await request(a).patch("/api/seasons/s").send({ name: "Renamed" })).status, role).toBe(403);
      expect((await request(a).delete("/api/seasons/s")).status, role).toBe(403);
    }
    expect((await request(app("field")).get("/api/seasons")).status).toBe(403);
    expect(storage.createSeason).not.toHaveBeenCalled();
    expect(storage.updateSeason).not.toHaveBeenCalled();
    expect(storage.deleteSeason).not.toHaveBeenCalled();
  });
});

describe("GET /api/email-templates", () => {
  it("widens to billing-tagged Email wording viewers; saves stay admin-only", async () => {
    for (const [role, tags] of [["field", ["billing"]], ["field_manager", ["billing"]]] as const) {
      const a = app(role, { tags: [...tags] });
      expect((await request(a).get("/api/email-templates")).status, role).toBe(200);
      expect((await request(a).patch("/api/email-templates/t").send({ subject: "x" })).status, role).toBe(403);
    }
    expect((await request(app("office")).patch("/api/email-templates/t").send({ subject: "x" })).status).toBe(403);
    expect((await request(app("field")).get("/api/email-templates")).status).toBe(403);
    expect(storage.updateEmailTemplate).not.toHaveBeenCalled();
  });
});

describe("GET /api/chemical-notification-templates", () => {
  it("widens list and detail to Notification template viewers; delete and campaign lookups stay admin-only", async () => {
    for (const role of ["field_manager", "chemical_manager", "irrigation_manager"]) {
      const a = app(role);
      expect((await request(a).get("/api/chemical-notification-templates")).status, role).toBe(200);
      expect((await request(a).get("/api/chemical-notification-templates/t")).status, role).toBe(200);
      expect((await request(a).delete("/api/chemical-notification-templates/t")).status, role).toBe(403);
      expect((await request(a).get("/api/chemical-notification-templates/t/campaigns")).status, role).toBe(403);
    }
    expect((await request(app("field")).get("/api/chemical-notification-templates")).status).toBe(403);
    expect(storage.deleteChemicalNotificationTemplate).not.toHaveBeenCalled();
  });
});

describe("GET /api/service-calendar", () => {
  const row = { kind: "round", position: 1, name: "Spring", opensMd: "03-01", dueMd: "05-31", inStandard: true };
  it("widens to Service calendar viewers; replace and load-starting stay admin-only", async () => {
    for (const role of ["field_manager", "chemical_manager", "irrigation_manager"]) {
      const a = app(role);
      expect((await request(a).get("/api/service-calendar")).status, role).toBe(200);
      expect((await request(a).put("/api/service-calendar/aeration").send({ entries: [row] })).status, role).toBe(403);
      expect((await request(a).post("/api/service-calendar/load-starting").send({})).status, role).toBe(403);
    }
    for (const role of ["field", "crew_supervisor"]) expect((await request(app(role)).get("/api/service-calendar")).status, role).toBe(403);
    expect(calendar.replaceServiceCalendar).not.toHaveBeenCalled();
    expect(calendar.loadStartingServiceCalendar).not.toHaveBeenCalled();
  });
});
