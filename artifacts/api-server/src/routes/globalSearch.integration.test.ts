import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  agreements, agreementTerms, companies, contacts, customers, estimates, estimateVersions, invoices,
  propertyManagementCompanies, propertyManagers, settings, ticketTypes, ticketTypeStatuses, tickets, users,
} from "@workspace/db";
import { db, pool } from "../db";
import { loadContractList } from "../lib/contractCenterPersistence";
import { registerGlobalSearchRoutes } from "./globalSearch";
import type { UserWithContext } from "../auth";

/** Real PostgreSQL in two throwaway companies; nothing outside them is read or changed. */
const tag = `zz${randomUUID().slice(0, 8)}`;
const companyIds: string[] = [];
const userIds: string[] = [];
let companyId = "", foreignId = "", viewerId = "", otherId = "";
let role = "admin", tags: string[] = [];
const ids: Record<string, string> = {};

const app = express();
app.use((req, _res, next) => {
  req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
  req.user = { id: viewerId, activeCompanyId: companyId, activeRole: role, accessRole: role === "account_manager" ? "admin" : role,
    activeTags: tags, isSuperAdminBool: false } as unknown as UserWithContext;
  next();
});
registerGlobalSearchRoutes(app);

const as = (next: string, nextTags: string[] = []) => { role = next; tags = nextTags; };
const search = async (q: string, type?: string) =>
  (await request(app).get("/api/search").query(type ? { q, type } : { q }).expect(200)).body.groups as any[];
const found = async (q: string, type: string) => (await search(q)).find(g => g.type === type)?.items ?? [];
const foundIds = async (q: string, type: string) => (await found(q, type)).map((i: any) => i.id);
const preview = (id: string) => request(app).get(`/api/search/customers/${id}`);

async function setInvoiceCenter(on: boolean) {
  await db.update(settings).set({ featureFlags: JSON.stringify({ invoiceCenter: on }) }).where(eq(settings.companyId, companyId));
}

beforeAll(async () => {
  for (const name of ["Search test", "Search foreign"]) {
    const [company] = await db.insert(companies).values({ name: `${name} ${tag}`, slug: `search-${randomUUID()}` }).returning();
    companyIds.push(company.id);
  }
  [companyId, foreignId] = companyIds;
  for (const name of ["Viewer", "Other"]) {
    const [user] = await db.insert(users).values({ name: `${name} ${tag}`, email: `${name}-${randomUUID()}@example.invalid`, passwordHash: "not-a-login" }).returning();
    userIds.push(user.id);
  }
  [viewerId, otherId] = userIds;
  await db.insert(settings).values({ companyId, companyName: "Search test", featureFlags: JSON.stringify({ invoiceCenter: true }) });
  const [pmc] = await db.insert(propertyManagementCompanies).values({ companyId, name: "PM firm" }).returning();
  const [manager] = await db.insert(propertyManagers).values({ companyId, propertyManagementCompanyId: pmc.id, name: "Mona Manager", phone: "720.555.0188" }).returning();

  const customer = async (key: string, values: Partial<typeof customers.$inferInsert>, company = companyId) => {
    const [row] = await db.insert(customers).values({ companyId: company, name: `${tag} ${key}`, street: "1 Main", city: "Parker", state: "CO", zip: "80134", ...values }).returning();
    ids[key] = row.id;
  };
  await customer("alpha", { gateCode: "4821#", billingPhone: "303-555-0199", billingContactName: "Bill Payer" });
  await customer("managed", { propertyManagerId: manager.id });
  await customer("percent", { name: `${tag} 100% Lawn` });
  await customer("plain", { name: `${tag} 100 Lawn` });
  await customer("inactive", { status: "inactive" });
  await customer("foreign", {}, foreignId);
  await db.insert(contacts).values([
    { companyId, customerId: ids.alpha, name: "Zed Primary", isPrimary: "true", phones: ["(303) 555-0142"] },
    { companyId: foreignId, customerId: ids.foreign, name: "Foreign", phones: ["(303) 555-0142"] },
  ]);

  const [type] = await db.insert(ticketTypes).values({ companyId, name: "Task", typeKey: "task" }).returning();
  const [open] = await db.insert(ticketTypeStatuses).values({ ticketTypeId: type.id, name: "Waiting on parts", displayOrder: 1 }).returning();
  const [done] = await db.insert(ticketTypeStatuses).values({ ticketTypeId: type.id, name: "Done", displayOrder: 2, isFinal: "true" }).returning();
  const ticket = async (key: string, assignedToId: string, statusId: string, extra: Partial<typeof tickets.$inferInsert> = {}) => {
    const [row] = await db.insert(tickets).values({ companyId, customerId: ids.alpha, ticketTypeId: type.id, currentStatusId: statusId,
      title: `${tag} ticket ${key}`, assignedToId, createdById: viewerId, ...extra }).returning();
    ids[key] = row.id;
  };
  await ticket("mine", viewerId, open.id);
  await ticket("theirs", otherId, open.id);
  await ticket("closed", viewerId, done.id, { invoiceNumber: `${tag}-QB77`, updatedAt: new Date("2030-01-01") });

  const [agreement] = await db.insert(agreements).values({ companyId, customerId: ids.alpha }).returning();
  ids.agreement = agreement.id;
  await db.insert(agreementTerms).values({ companyId, agreementId: agreement.id, line: "landscape", form: "ours", status: "signed",
    seasonLabel: "2026–27", startDate: "2026-01-01", endDate: "2099-12-31", billingType: "equal_monthly", annualPriceCents: 1200000 });

  const estimate = async (key: string, voided = false) => {
    const [row] = await db.insert(estimates).values({ companyId, customerId: ids.alpha, estimateNumber: `${tag}-${key}`,
      title: "Patio", voidedAt: voided ? new Date() : null }).returning();
    const [version] = await db.insert(estimateVersions).values({ companyId, estimateId: row.id, versionNumber: 1 }).returning();
    await db.update(estimates).set({ currentVersionId: version.id }).where(eq(estimates.id, row.id));
    ids[key] = row.id;
  };
  await estimate("estLive");
  await estimate("estVoid", true);

  const invoice = async (key: string, seq: number, status: "draft" | "issued" | "cancelled" | "superseded", revision = 0) => {
    const [row] = await db.insert(invoices).values({ companyId, customerId: ids.alpha, invoicePrefix: "MA", invoiceSeq: seq,
      revision, kind: "standalone", title: `${tag} invoice ${key}`, status }).returning();
    ids[key] = row.id;
  };
  await invoice("invOld", 987601, "superseded");
  await invoice("invNow", 987601, "issued", 1);
  await invoice("invCancelled", 987602, "cancelled");
}, 60_000);

afterAll(async () => {
  if (companyIds.length) {
    for (const table of [invoices, estimateVersions, estimates, agreementTerms, agreements, tickets, contacts, customers, propertyManagers, propertyManagementCompanies, settings] as const) {
      await db.delete(table).where(inArray((table as typeof tickets).companyId, companyIds));
    }
    await db.delete(companies).where(inArray(companies.id, companyIds));
  }
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  await pool.end();
}, 60_000);

// role, result types, customer access
const ROLES: Array<[string, string[], "full" | "map" | null]> = [
  ["admin", ["customer", "ticket", "contract", "estimate", "invoice"], "full"],
  ["account_manager", ["customer", "ticket", "contract", "estimate", "invoice"], "full"],
  ["office", ["customer", "ticket", "contract", "estimate", "invoice"], "full"],
  ["field_manager", ["customer", "ticket"], "full"],
  ["chemical_manager", ["customer", "ticket"], "full"],
  ["field", ["customer", "ticket"], "map"],
  ["irrigation_manager", ["customer", "ticket"], "map"],
  ["landscape_supervisor", ["customer", "ticket"], "map"],
  ["mapping", ["customer"], "map"],
  ["shop_manager", ["ticket"], null],
  ["crew_supervisor", ["ticket"], null],
];

describe("header search access, one case per role", () => {
  it.each(ROLES)("%s gets exactly its types in search, recent items and preview", async (name, types, access) => {
    as(name);
    const groups = await search(tag);
    expect(groups.map(g => g.type)).toEqual(types);
    for (const type of ["customer", "ticket", "contract", "estimate", "invoice"]) {
      expect((await search(tag, type)).map(g => g.type)).toEqual(types.includes(type) ? [type] : []);
    }
    const refs = `customer:${ids.alpha},ticket:${ids.mine},contract:${ids.agreement},estimate:${ids.estLive},invoice:${ids.invNow}`;
    const recent = (await request(app).get("/api/search/recent").query({ items: refs }).expect(200)).body.items;
    expect(recent.map((i: any) => i.type)).toEqual(types);
    const response = await preview(ids.alpha);
    if (!access) { expect(response.status).toBe(404); return; }
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    if (access === "map") {
      expect(Object.keys(response.body).sort()).toEqual(["access", "address", "id", "name"]);
      const [row] = groups.find(g => g.type === "customer").items;
      expect(row.access).toBe("map");
      expect(row.href).toContain("/dashboard/maps?customerId=");
      const all = JSON.stringify([groups.find(g => g.type === "customer"), response.body]);
      for (const secret of ["4821#", "555-0142", "555-0199", "Zed Primary"]) expect(all).not.toContain(secret);
      for (const phone of ["(303) 555-0142", "303-555-0199", "7205550188"]) expect(await found(phone, "customer")).toEqual([]);
    } else {
      expect(response.body).toMatchObject({ access: "full", gateCode: "4821#",
        contact: { name: "Zed Primary", phone: "(303) 555-0142", manager: false } });
      expect(response.body.contract).toEqual([{ label: "2026–27", line: "landscape", state: expect.any(String) }]);
      expect(JSON.stringify(response.body)).not.toContain("1200000");
      expect("lastContact" in response.body).toBe(["admin", "office", "account_manager"].includes(name));
      // Office counts both open tickets; field roles only their own.
      expect(response.body.openTickets).toBe(["field_manager", "chemical_manager"].includes(name) ? 1 : 2);
    }
  });

  it("limits field roles to tickets assigned to them", async () => {
    as("field_manager");
    expect((await foundIds(`${tag} ticket`, "ticket")).sort()).toEqual([ids.mine, ids.closed].sort());
    const recent = await request(app).get("/api/search/recent").query({ items: `ticket:${ids.theirs},ticket:${ids.mine}` }).expect(200);
    expect(recent.body.items.map((i: any) => i.id)).toEqual([ids.mine]);
  });

  it("gives a billing-tagged field role invoices, but no contracts, estimates or other people's tickets", async () => {
    as("field", ["billing"]);
    const groups = await search(tag);
    expect(groups.map(g => g.type)).toEqual(["customer", "ticket", "invoice"]);
    expect(groups[1].items.map((i: any) => i.id)).not.toContain(ids.theirs);
  });

  it("returns no invoices with Invoice Center off", async () => {
    as("admin");
    await setInvoiceCenter(false);
    try {
      expect((await search(tag)).map(g => g.type)).not.toContain("invoice");
      expect((await request(app).get("/api/search/recent").query({ items: `invoice:${ids.invNow}` })).body.items).toEqual([]);
    } finally { await setInvoiceCenter(true); }
  });

  it("never returns another company's records", async () => {
    as("admin");
    expect(await foundIds(tag, "customer")).not.toContain(ids.foreign);
    expect(await foundIds("5550142", "customer")).toEqual([ids.alpha]);
    await preview(ids.foreign).expect(404);
    expect((await request(app).get("/api/search/recent").query({ items: `customer:${ids.foreign}` })).body.items).toEqual([]);
    await request(app).get("/api/search").query({ q: tag }).set("X-Company-Id", foreignId).expect(409);
  });
});

describe("header search matching", () => {
  it.each(["(303) 555-0142", "303-555-0142", "303.555.0142", "5550142", "1 303 555 0142"])("finds the customer by %s and says whose number it is", async q => {
    as("field_manager");
    expect(await found(q, "customer")).toEqual([expect.objectContaining({ id: ids.alpha, subtitle: "Zed Primary · (303) 555-0142" })]);
  });
  it("matches the property manager's phone, and billing phones for admin and office only", async () => {
    as("office");
    expect((await found("7205550188", "customer"))[0]).toMatchObject({ id: ids.managed, subtitle: "Mona Manager · 720.555.0188" });
    expect((await found("3035550199", "customer"))[0]).toMatchObject({ id: ids.alpha, subtitle: "Bill Payer · 303-555-0199" });
    as("chemical_manager");
    expect(await found("3035550199", "customer")).toEqual([]);
  });
  it("finds only the current invoice, by full number or digits", async () => {
    as("admin");
    for (const q of ["MA-987601", "987601"]) {
      expect(await found(q, "invoice")).toEqual([expect.objectContaining({ id: ids.invNow, title: `MA-987601 · ${tag} invoice invNow`, status: "issued" })]);
    }
    expect(await found("987602", "invoice")).toEqual([]);
  });
  it("leaves out voided estimates and inactive customers", async () => {
    as("admin");
    expect(await foundIds(tag, "estimate")).toEqual([ids.estLive]);
    expect(await foundIds(tag, "customer")).not.toContain(ids.inactive);
  });
  it("treats %, _ and \\ as plain text", async () => {
    as("admin");
    expect(await foundIds("100%", "customer")).toEqual([ids.percent]);
    for (const q of [`${tag}_`, "%%", "__", "\\\\"]) expect(await search(q)).toEqual([]);
  });
  it("shows the company's ticket status name, open tickets first", async () => {
    as("admin");
    const rows = await found(`${tag} ticket`, "ticket");
    expect(rows.at(-1)).toMatchObject({ id: ids.closed, status: "Done" });
    expect(rows[0].status).toBe("Waiting on parts");
    expect(await foundIds(`${tag}-QB77`, "ticket")).toEqual([ids.closed]);
  });
  it("shows the contract status the Contract Center shows", async () => {
    as("admin");
    const [row] = await loadContractList(db, companyId, { q: tag });
    expect(await found(tag, "contract")).toEqual([expect.objectContaining({ id: ids.agreement,
      status: row.current!.displayStatus, subtitle: "2026–27", line: "landscape" })]);
  });
  it("applies the length, type and paging limits", async () => {
    as("admin");
    expect(await search("z")).toEqual([]);
    await request(app).get("/api/search").query({ q: "a".repeat(101) }).expect(400);
    await request(app).get("/api/search").query({ q: tag, type: "note" }).expect(400);
    const [customersGroup] = await search(tag, "customer");
    expect(customersGroup.hasMore).toBe(false);
    expect(customersGroup.items.length).toBeGreaterThan(3);
  });
});
