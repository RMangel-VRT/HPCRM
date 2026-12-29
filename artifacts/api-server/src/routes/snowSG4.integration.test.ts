// @vitest-environment node
import express from "express";
import request from "supertest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { agreements, agreementTerms, companies, companyUsers, customers, seasons, snowGuides, termRates, users,
  pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";
import { closeDocumentBrowser, renderDocumentPdf } from "../services/documents/render";
import { DocumentRendererUnavailable } from "../services/documents/browser";

vi.mock("../services/documents/render", async original => {
  const actual = await original<typeof import("../services/documents/render")>();
  return { ...actual, renderDocumentPdf: vi.fn(actual.renderDocumentPdf) };
});
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const company = randomUUID(), other = randomUUID(), actor = randomUUID();
const season = randomUUID(), lastSeason = randomUUID(), otherSeason = randomUUID();
const aspen = randomUUID(), flat = randomUUID(), none = randomUUID(), foreign = randomUUID();
function app(role = "admin", companyId = company, tags: string[] = []) {
  const instance = express();
  instance.use(express.json(), (req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => true, user: { id: actor, activeCompanyId: companyId, activeRole: role, activeTags: tags } });
    next();
  });
  registerSnowRoutes(instance);
  return instance;
}
async function contract(customerId: string, snowPricing: "time_and_materials" | "flat_rate", start = "2026-10-01") {
  const [agreement] = await db.insert(agreements).values({ companyId: company, customerId }).returning();
  const [term] = await db.insert(agreementTerms).values({ companyId: company, agreementId: agreement.id, seasonLabel: "2026-27 Snow",
    line: "snow", billingType: snowPricing === "flat_rate" ? "equal_monthly" : snowPricing, snowPricing, status: "active",
    startDate: start, endDate: "2027-05-31" }).returning();
  await db.insert(termRates).values(([["rate_hand_shovel", "HR", 7500], ["rate_ice_melt", "lb", 100]] as const)
    .map(([rateKey, unit, priceCents], sortOrder) => ({ companyId: company, termId: term.id, rateKey, unit,
      line: "snow" as const, category: "Snow", label: rateKey, priceCents, sortOrder })));
  return term.id;
}

const sheet = (customerId: string, query = `season=${season}`, agent = app()) =>
  request(agent).get(`/api/snow/guide/${customerId}/customer-sheet?${query}`)
    .buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on("data", part => parts.push(part)); res.on("end", () => done(null, Buffer.concat(parts))); });
const message = (res: { body: Buffer }) => JSON.parse(res.body.toString()).message as string;
const text = (res: { body: Buffer }) => execFileSync("pdftotext", ["-layout", "-", "-"], { input: res.body }).toString().replace(/\s+/g, " ");
const put = (customerId: string, standards: object[], approve: boolean, seasonId = season) =>
  request(app()).put(`/api/snow/guide/${customerId}?season=${seasonId}`).send({ standards, approve });
const hand = (quantity: number, band = "2_4", level = "full") => ({ level, band, measure: "hand", quantity });
const unpriced = { level: "full", band: "2_4", measure: "atv", quantity: 3 };
const blocks = async (customerId: string) => [
  (await request(app()).get(`/api/snow/guide/${customerId}?season=${season}`)).body.sheetBlock,
  (await request(app()).get(`/api/snow/guide?season=${season}`)).body.properties.find((p: { customerId: string }) => p.customerId === customerId)?.sheetBlock,
];
let aspenTerm = "";
const property = (id: string, name: string, companyId = company) =>
  ({ id, companyId, name, street: "1 Synthetic", city: "Test", state: "CO", zip: "80000" });

describe("SG4 customer sheet endpoint", () => {
  beforeAll(async () => {
    await db.insert(companies).values([{ id: company, name: "Synthetic SG4", slug: company }, { id: other, name: "Other SG4", slug: other }]);
    await db.insert(users).values({ id: actor, name: "SG4 Admin", passwordHash: "not-a-login" });
    await db.insert(companyUsers).values({ companyId: company, userId: actor, role: "admin" });
    await db.insert(seasons).values([
      { id: season, companyId: company, name: "2026-27", startDate: "2026-10-01", endDate: "2027-05-31" },
      { id: lastSeason, companyId: company, name: "2025-26", startDate: "2025-10-01", endDate: "2026-05-31" },
      { id: otherSeason, companyId: other, name: "Other", startDate: "2026-10-01", endDate: "2027-05-31" },
    ]);
    await db.insert(customers).values([property(aspen, 'Aspen "Ñ" / <Ridge>'), property(flat, "Flat"), property(none, "Nocontract"),
      property(foreign, "Foreign", other)]);
    aspenTerm = await contract(aspen, "time_and_materials");
    await contract(flat, "flat_rate");
  });
  afterAll(async () => {
    await closeDocumentBrowser();
    await db.delete(companies).where(inArray(companies.id, [company, other]));
    await db.delete(users).where(eq(users.id, actor));
    await Promise.all([pool.end(), schemaPool.end()]);
  });

  it("returns 409 for an unapproved guide, including one approved only last season", async () => {
    for (const step of [async () => {}, () => put(aspen, [hand(44)], true, lastSeason), () => put(aspen, [hand(44)], false)]) {
      await step();
      const res = await sheet(aspen);
      expect(res.status).toBe(409);
      expect(res.headers["cache-control"]).toBe("private, no-store");
      expect(message(res)).toContain("until this season's storm guide is approved");
      expect(await blocks(aspen)).toEqual(["not_approved", "not_approved"]);
    }
  });

  it("returns 409 for a flat rate and for no snow contract", async () => {
    expect((await put(flat, [hand(44)], true)).status).toBe(200);
    expect((await put(none, [hand(44)], true)).status).toBe(200);
    const flatSheet = await sheet(flat), noneSheet = await sheet(none);
    expect([flatSheet.status, noneSheet.status]).toEqual([409, 409]);
    expect(message(flatSheet)).toContain("flat rate");
    expect(message(noneSheet)).toContain("no snow contract");
    expect(await blocks(flat)).toEqual(["flat_rate", "flat_rate"]);
    expect((await blocks(none))[0]).toBe("no_contract");
  });

  it("returns 409 when a missing rate leaves nothing priced", async () => {
    expect((await put(aspen, [unpriced], true)).status).toBe(200);
    const res = await sheet(aspen);
    expect(res.status).toBe(409);
    expect(message(res)).toContain("no part of the guide has a price");
    expect(await blocks(aspen)).toEqual(["no_price", "no_price"]);
  });

  it("makes a fresh PDF from the approved guide and current rates, and stores nothing", async () => {
    // A cell that can't be priced reads "Varies" beside the ones that can.
    expect((await put(aspen, [hand(44), { ...unpriced, band: "4_6" }], true)).status).toBe(200);
    expect(await blocks(aspen)).toEqual([null, null]);
    const before = await db.select().from(snowGuides).where(eq(snowGuides.companyId, company));
    const res = await sheet(aspen);
    expect(res.status, res.body.toString()).toBe(200);
    expect(res.headers["content-type"]).toContain("application/pdf");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    const filename = 'Snow Storm Guide - Aspen _Ñ_ _ _Ridge_ - 2026-27.pdf';
    expect(res.headers["content-disposition"]).toBe(`inline; filename="${filename.replace("Ñ", "-")}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    expect((await sheet(aspen, `season=${season}&download=1`)).headers["content-disposition"]).toMatch(/^attachment;/);
    const body = text(res);
    expect(body).toContain("1 Synthetic, Test, CO 80000");
    expect(body).toContain("$2,650 – $3,950");
    expect(body).toContain("Varies");
    expect(body).not.toContain("Light visit ");
    expect(body).toContain("These are typical costs for one storm at your property.");
    await db.update(termRates).set({ priceCents: 10000 }).where(and(eq(termRates.termId, aspenTerm), eq(termRates.rateKey, "rate_hand_shovel")));
    expect(text(await sheet(aspen))).toContain("$3,500 – $5,300");
    expect(await db.select().from(snowGuides).where(eq(snowGuides.companyId, company))).toEqual(before);
  });

  it("reports an unavailable renderer as 503", async () => {
    vi.mocked(renderDocumentPdf).mockRejectedValueOnce(new DocumentRendererUnavailable());
    const res = await sheet(aspen);
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body.toString())).toEqual({ error: "DOCUMENT_RENDERER_UNAVAILABLE" });
  });

  it("allows admin and office only, inside their own company", async () => {
    for (const [role, tags, status] of [["admin", [], 200], ["account_manager", [], 200], ["office", [], 200],
      ["field_manager", [], 403], ["field_manager", ["billing"], 403], ["crew_supervisor", [], 403]] as const) {
      expect((await sheet(aspen, undefined, app(role, company, [...tags]))).status, `${role} ${tags}`).toBe(status);
    }
    expect((await sheet(aspen, "")).status).toBe(400);
    expect((await sheet(aspen, `season=${season}&download=yes`)).status).toBe(400);
    expect((await sheet(foreign)).status).toBe(404);
    expect((await sheet(aspen, `season=${otherSeason}`)).status).toBe(404);
    expect((await sheet(aspen, undefined, app("admin", other))).status).toBe(404);
    expect((await request(app()).get(`/api/snow/guide/${aspen}/customer-sheet?season=${season}`).set("X-Company-Id", other)).status).toBe(409);
    const signedOut = express(); registerSnowRoutes(signedOut);
    expect((await request(signedOut).get(`/api/snow/guide/${aspen}/customer-sheet?season=${season}`)).status).toBe(401);
  });
});
