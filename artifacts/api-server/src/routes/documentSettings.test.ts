import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ readDocumentSettings: vi.fn(), updateDocumentSettings: vi.fn(), checkDocumentRenderer: vi.fn(), log: vi.fn() }));
vi.mock("../services/documentSettings", () => mocks);
vi.mock("../services/documents/health", () => mocks);
vi.mock("../lib/logger", () => ({ logger: { error: mocks.log } }));
import { registerDocumentSettingsRoutes } from "./documentSettings";
function appFor(role: string | null = "admin", company: string | null = "a", tags: string[] = []) {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => role !== null) as typeof req.isAuthenticated;
    req.user = { id: "actor", activeRole: role, accessRole: role, activeCompanyId: company, activeTags: tags } as Express.User; next();
  });
  registerDocumentSettingsRoutes(app); return app;
}
beforeEach(() => { vi.resetAllMocks(); mocks.readDocumentSettings.mockResolvedValue({ phone: "a" }); mocks.updateDocumentSettings.mockResolvedValue({ phone: "new" }); });
describe("admin document settings", () => {
  it("guards the real renderer check with the same role/company and no-store policy", async () => {
    // Settings S2: office (and billing-tagged members) see Documents view-only, so the renderer read is theirs too.
    expect((await request(appFor("office")).get("/api/settings/documents/renderer")).status).toBe(200);
    mocks.checkDocumentRenderer.mockReset();
    for (const role of [null, "field_manager", "crew_supervisor"]) {
      const response = await request(appFor(role)).get("/api/settings/documents/renderer");
      expect(response.status).toBe(role === null ? 401 : 403);
      expect(response.headers["cache-control"]).toBe("no-store");
    }
    expect((await request(appFor("admin", null)).get("/api/settings/documents/renderer")).status).toBe(403);
    expect((await request(appFor()).get("/api/settings/documents/renderer").set("X-Company-Id", "b")).status).toBe(409);
    expect(mocks.checkDocumentRenderer).not.toHaveBeenCalled();
    const status = { status: "ready", reason: null, executableSource: "PATH", attempts: [
      { source: "PUPPETEER_EXECUTABLE_PATH", outcome: "NOT_FOUND" },
      { source: "BUILD_MANIFEST", outcome: "NOT_FOUND" }, { source: "PATH_CHROMIUM", outcome: "SELECTED" },
    ], browserVersion: "Chrome/138", checkedAt: new Date().toISOString() };
    mocks.checkDocumentRenderer.mockResolvedValue(status);
    const response = await request(appFor()).get("/api/settings/documents/renderer");
    expect(response.headers["cache-control"]).toBe("no-store"); expect(response.body).toEqual(status);
  });
  it.each(["get", "patch"] as const)("guards %s auth/role/company and sets no-store even on errors", async method => {
    for (const role of [null, ...(method === "patch" ? ["office"] : []), "field_manager", "crew_supervisor"]) {
      const response = await request(appFor(role))[method]("/api/settings/documents").send({ phone: "new" });
      expect(response.status).toBe(role === null ? 401 : 403); expect(response.headers["cache-control"]).toBe("no-store");
    }
    expect((await request(appFor("admin", null))[method]("/api/settings/documents")).status).toBe(403);
    expect((await request(appFor())[method]("/api/settings/documents").set("X-Company-Id", "b")).status).toBe(409);
    expect(mocks.readDocumentSettings).not.toHaveBeenCalled(); expect(mocks.updateDocumentSettings).not.toHaveBeenCalled();
  });
  it("widens GET to Documents viewers (office, billing-tagged) while every write stays admin-only", async () => {
    for (const [role, tags] of [["office", []], ["field", ["billing"]], ["field_manager", ["billing"]]] as const) {
      expect((await request(appFor(role, "a", [...tags])).get("/api/settings/documents")).status, role).toBe(200);
      expect((await request(appFor(role, "a", [...tags])).patch("/api/settings/documents").send({ phone: "new" })).status, role).toBe(403);
    }
    expect((await request(appFor("field", "a", [])).get("/api/settings/documents")).status).toBe(403);
    expect(mocks.updateDocumentSettings).not.toHaveBeenCalled();
  });
  it("binds reads and writes to the session company and preserves omitted fields", async () => {
    expect((await request(appFor()).get("/api/settings/documents")).status).toBe(200);
    expect(mocks.readDocumentSettings).toHaveBeenCalledWith("a");
    expect((await request(appFor("admin", "b")).patch("/api/settings/documents").send({ phone: "" })).status).toBe(200);
    expect(mocks.updateDocumentSettings).toHaveBeenCalledWith("b", "actor", { phone: "" });
  });
  it.each([{}, { companyId: "b", phone: "bad" }, { companyName: "duplicate" }, { updatedById: "forged" }, { warrantyText: "a".repeat(8001) }])("rejects invalid/server-owned fields", async body => {
    expect((await request(appFor()).patch("/api/settings/documents").send(body)).status).toBe(400);
    expect(mocks.updateDocumentSettings).not.toHaveBeenCalled();
  });
  it("returns sanitized failures and logs no customer fields", async () => {
    mocks.readDocumentSettings.mockRejectedValue(new Error("private SQL data"));
    expect((await request(appFor()).get("/api/settings/documents")).body).toEqual({ error: "INTERNAL_ERROR" });
    expect(mocks.log).toHaveBeenCalledExactlyOnceWith("DOCUMENT_SETTINGS_READ_FAILED");
  });
});
