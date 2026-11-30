import express from "express";
import request from "supertest";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";

// Exercise the existing handler, not a second implementation of its response.
const source = readFileSync(new URL("./routes.ts", import.meta.url), "utf8");
const start = source.indexOf('  app.get("/api/tickets/:id/details",');
const end = source.indexOf("  // Customer Map Layers", start);
if (start < 0 || end < 0) throw new Error("Ticket details handler not found");

it("serializes stable archived status keys with the RFP history", async () => {
  const ticket = { id: "rfp", companyId: "company", ticketTypeId: "type", currentStatusId: "lost" };
  const history = [{ fromStatusId: "old-submitted", toStatusId: "lost", createdAt: "2026-11-29T12:00:00Z" }];
  const storage: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const name of ["getTicketFieldValues", "getTicketComments", "getTicketTypeFieldsByStatuses",
    "getTicketLinks", "getTicketsByIds", "getTicketTypesByIds", "getTicketTypeStatusesByTypeIds"]) {
    storage[name] = vi.fn().mockResolvedValue([]);
  }
  storage.getTicketById = vi.fn().mockResolvedValue(ticket);
  storage.getTicketTypeById = vi.fn().mockResolvedValue({ id: "type", typeKey: "rfp_request" });
  storage.getTicketTypeStatuses = vi.fn().mockResolvedValue([{ id: "lost", statusKey: "closed_lost", displayOrder: 9 }]);
  storage.getTicketStatusHistory = vi.fn().mockResolvedValue(history);
  const archived = { id: "old-submitted", name: "Renamed archived step", statusKey: "proposal_sent" };
  const columns = { id: "id", name: "name", statusKey: "statusKey", ticketTypeId: "ticketTypeId" };
  const where = vi.fn();
  const db = { select: vi.fn((projection: Record<string, keyof typeof archived>) => ({
    from: () => ({ innerJoin: () => ({ where: (filter: unknown) => {
      where(filter);
      return Promise.resolve([Object.fromEntries(Object.entries(projection).map(([key, column]) => [key, archived[column]]))]);
    } }) }),
  })) };
  const deps = { storage, db, ticketTypeStatuses: columns, ticketTypes: { id: "type-id", companyId: "company-id" },
    ticketEditAvailability: async () => ({}), isSchedulingGateType: () => false,
    eq: (...args: unknown[]) => args, and: (...args: unknown[]) => args,
    inArray: (...args: unknown[]) => args };
  const mount = new Function("app", ...Object.keys(deps), transformSync(source.slice(start, end), { loader: "ts" }).code);
  const app = express();
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => true) as any;
    req.user = { id: "staff", activeCompanyId: "company", activeRole: "office" } as any;
    next();
  });
  mount(app, ...Object.values(deps));
  const response = await request(app).get("/api/tickets/rfp/details");
  expect(response.status).toBe(200);
  expect(response.body.archivedStatuses).toEqual([archived]);
  expect(response.body.statusHistory).toEqual(history);
  expect(where).toHaveBeenCalledWith(["id", ["old-submitted"]]);
});
