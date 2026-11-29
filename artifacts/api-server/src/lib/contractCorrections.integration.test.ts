import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agreements, agreementTerms, termBillingMonths, termRates, termScopeLines, termStatusHistory } from "@workspace/db";
import { db, pool } from "../db";
import { registerContractCenterRoutes } from "../routes/contractCenter";
import { createNonRenewalFixture, removeNonRenewalFixture } from "./contractNonRenewalFixture";
import { writeTerm, replaceRows, lockAgreement } from "./contractCenterPersistence";
import { expandPayments } from "./contractCenterService";
import { loadContractRevenueRows, monthlyTotals } from "./contractRevenue";
import * as companyDay from "./companyDay";

const enabled = process.env.CONTRACT_CORRECTIONS_DB_TEST === "1" && process.env.NODE_ENV !== "production";
const base = "/api/contract-center";
const reason = "Compared with the signed document / revisión";
const header = encodeURIComponent(`  ${reason}  `);
const pattern = [{ component: "Grounds", months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, amountCents: 164500 })) }];
describe.skipIf(!enabled)("past-season corrections in disposable PostgreSQL companies", () => {
  let f: Awaited<ReturnType<typeof createNonRenewalFixture>>;
  beforeEach(async () => {
    vi.spyOn(companyDay, "companyToday").mockReturnValue("2026-11-25");
    f = await createNonRenewalFixture();
  });
  afterEach(async () => { if (f) await removeNonRenewalFixture(f.companyId, f.userId); vi.restoreAllMocks(); });
  afterAll(async () => { await pool.end(); });
  function api(role = "admin", companyId = f.companyId) {
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => {
      Object.assign(req, { isAuthenticated: () => true, user: { id: f.userId, activeCompanyId: companyId,
        accessRole: role, activeRole: role, isSuperAdminBool: false } }); next();
    });
    registerContractCenterRoutes(app); return request(app);
  }
  async function seed(extra: Partial<typeof agreementTerms.$inferInsert> = {}, agreementId?: string) {
    return db.transaction(async tx => {
      const agreement = agreementId ? await lockAgreement(tx, f.companyId, agreementId) :
        (await tx.insert(agreements).values({ companyId: f.companyId, customerId: f.customerId }).returning())[0];
      return writeTerm(tx, f.companyId, f.userId, null, { agreementId: agreement.id, line: "landscape", form: "theirs",
        seasonLabel: "Old", status: "renewed", startDate: "2025-11-01", endDate: "2026-10-31",
        annualPriceCents: 1974000, billingType: "equal_monthly", ...extra }, "Disposable correction fixture");
    });
  }
  async function snapshot(id: string) {
    return {
      term: await db.select().from(agreementTerms).where(eq(agreementTerms.id, id)),
      payments: await db.select().from(termBillingMonths).where(eq(termBillingMonths.termId, id)),
      scope: await db.select().from(termScopeLines).where(eq(termScopeLines.termId, id)),
      rates: await db.select().from(termRates).where(eq(termRates.termId, id)),
      history: await db.select().from(termStatusHistory).where(eq(termStatusHistory.termId, id)),
    };
  }
  const endpoint = (id: string, part: string) => `${base}/terms/${id}${part ? `/${part}` : ""}`;
  function send(id: string, part: string, body: object, h: string | null = header, role = "admin", company: string = f.companyId) {
    const call = part ? api(role).put(endpoint(id, part)) : api(role).patch(endpoint(id, part));
    call.set("X-Company-Id", company);
    if (h !== null) call.set("X-Contract-Correction-Reason", h);
    return call.send(body);
  }
  it.each(["signed", "active", "renewed"] as const)("corrects expired %s on all four endpoints with attributable outcome notes", async status => {
    const term = await seed({ status });
    await send(term.id, "", { notes: "Corrected legal facts" }).expect(200);
    await send(term.id, "scope", [{ serviceKey: "mowing", included: true }]).expect(200);
    await send(term.id, "payments", { schedule: "explicit", rows: [{ component: "Grounds", month: "2026-10-01", amountCents: 100 }] }).expect(200);
    await send(term.id, "rates", [{ rateKey: "other:fixture", label: "Fixture labor", line: "landscape", category: "Labor", unit: "hour", priceCents: 7500 }]).expect(200);
    const s = await snapshot(term.id), notes = s.history.filter(h => h.note?.startsWith("Corrected past season"));
    expect(notes).toHaveLength(4);
    expect(notes.map(h => h.note)).toEqual(expect.arrayContaining([
      `Corrected past season (${reason}): notes`, `Corrected past season (${reason}): scope`,
      `Corrected past season (${reason}): payments`, expect.stringContaining(`Corrected past season (${reason}): Rates updated:`),
    ]));
    expect(notes.every(h => h.changedBy === f.userId && h.oldStatus === status && h.newStatus === status)).toBe(true);
    expect(s.history.some(h => h.note?.startsWith("Edited after signing:"))).toBe(false);
    expect(s.scope).toHaveLength(1); expect(s.rates[0].priceCents).toBe(7500); expect(s.payments).toHaveLength(1);
  });
  it.each(["", "scope", "payments", "rates"])("enforces all refusals for %s without data or history changes", async part => {
    const term = await seed(), body = part ? [] : { notes: "Should not land" };
    const before = await snapshot(term.id);
    await send(term.id, part, body, null).expect(409, { message: "Past season, read only" });
    await send(term.id, part, body, header, "office").expect(403, { message: "Only an admin can correct a past season." });
    for (const h of ["", "%20%20%20", "four", "a".repeat(501), "%E0%A4%A", "%"]) await send(term.id, part, body, h).expect(400);
    await send(term.id, part, body, header, "admin", "different-company").expect(409, { message: "Active company changed. Reload and try again." });
    const missingCompany = part ? api().put(endpoint(term.id, part)) : api().patch(endpoint(term.id, part));
    await missingCompany.set("X-Contract-Correction-Reason", header).send(body).expect(409);
    expect(await snapshot(term.id)).toEqual(before);
    for (const status of ["lost", "cancelled", "draft", "sent", "signed", "active", "renewed"] as const) {
      await db.update(agreementTerms).set({ status, endDate: status === "lost" || status === "cancelled" ? "2026-10-31" : "2026-11-25" }).where(eq(agreementTerms.id, term.id));
      const unchanged = await snapshot(term.id);
      await send(term.id, part, body).expect(409, { message: ["lost", "cancelled"].includes(status) ? "Closed season, read only" : "This season can be edited normally" });
      expect(await snapshot(term.id)).toEqual(unchanged);
    }
  });
  it("returns role-only detail capability and isolates a real foreign company", async () => {
    const foreign = await createNonRenewalFixture();
    try {
      for (const role of ["admin", "office"]) {
        const detail = await api(role).get(`${base}/contracts/${f.agreement.id}`).expect(200);
        expect(detail.body.canCorrectPastSeasons).toBe(role === "admin");
      }
      const before = await snapshot(foreign.term.id);
      await send(foreign.term.id, "", { notes: "Foreign write" }).expect(404);
      expect(await snapshot(foreign.term.id)).toEqual(before);
      await api("admin", foreign.companyId).get(`${base}/contracts/${f.agreement.id}`).expect(404);
    } finally { await removeNonRenewalFixture(foreign.companyId, foreign.userId); }
  });
  it("rejects inclusive overlaps at both endpoints, ignores closed neighbors and blocks only actual non-renewal date changes", async () => {
    const term = await seed();
    await seed({ seasonLabel: "Previous", startDate: "2024-11-01", endDate: "2025-10-31" }, term.agreementId);
    await seed({ seasonLabel: "Next", startDate: "2026-12-01", endDate: "2027-11-30", status: "sent" }, term.agreementId);
    await seed({ seasonLabel: "Cancelled", status: "cancelled", startDate: "2026-11-01", endDate: "2026-11-30" }, term.agreementId);
    await seed({ seasonLabel: "Lost", status: "lost", startDate: "2026-11-01", endDate: "2026-11-30" }, term.agreementId);
    for (const [dates, message] of [
      [{ startDate: "2025-10-31" }, "Old would overlap Previous."],
      [{ endDate: "2026-12-01" }, "Old would overlap Next."],
    ] as const) {
      const before = await snapshot(term.id);
      await send(term.id, "", dates).expect(409, { message }); expect(await snapshot(term.id)).toEqual(before);
    }
    await db.update(agreementTerms).set({ nonRenewalReason: "board", nonRenewalOn: "2026-10-01",
      nonRenewalBy: f.userId }).where(eq(agreementTerms.id, term.id));
    const before = await snapshot(term.id);
    await send(term.id, "", { endDate: "2026-11-30" }).expect(409, { message: "Undo Not renewing on Old before changing its dates." });
    expect(await snapshot(term.id)).toEqual(before);
    await send(term.id, "", { startDate: term.startDate, endDate: term.endDate, notes: "Same dates" }).expect(200);
    for (const part of ["payments", "scope", "rates"]) await send(term.id, part, []).expect(200);
    await db.update(agreementTerms).set({ nonRenewalReason: null, nonRenewalOn: null, nonRenewalBy: null }).where(eq(agreementTerms.id, term.id));
    await send(term.id, "", { endDate: "2026-11-30" }).expect(200);
  });
  it("preserves exact rows/window/pre-start authorization and pattern re-expansion with rollback", async () => {
    const term = await seed({ paymentSchedule: "explicit", startDate: "2025-11-01" });
    const rows = [{ component: "Grounds", month: "2025-10-01", amountCents: 100 }, { component: "Grounds", month: "2026-10-01", amountCents: 100 }];
    const before = await snapshot(term.id);
    await send(term.id, "payments", { schedule: "explicit", rows }).expect(400);
    expect(await snapshot(term.id)).toEqual(before);
    await send(term.id, "payments", { schedule: "explicit", rows, allowPreStart: true }).expect(200);
    const authorized = await snapshot(term.id);
    expect(authorized.history.some(h => h.note?.startsWith("Authorized pre-start payments"))).toBe(true);
    for (const edit of [{ startDate: "2025-12-01" }, { endDate: "2026-09-30" }]) {
      await send(term.id, "", edit).expect(400); expect(await snapshot(term.id)).toEqual(authorized);
    }
    await send(term.id, "", { endDate: "2026-11-30" }).expect(200);
    expect((await snapshot(term.id)).payments).toEqual(authorized.payments);
    const patterned = await seed({ startDate: "2025-01-01", endDate: "2025-12-31" });
    await send(patterned.id, "payments", pattern).expect(200);
    await send(patterned.id, "", { endDate: "2026-10-31" }).expect(200);
    const after = await snapshot(patterned.id);
    expect(after.payments.map(r => [r.month, r.amountCents]).sort()).toEqual(expandPayments(pattern, "2025-01-01", "2026-10-31").map(r => [r.month, r.amountCents]).sort());
    const snow = await seed({ line: "snow", snowPricing: "time_and_materials" });
    const snowBefore = await snapshot(snow.id);
    await send(snow.id, "payments", pattern).expect(400);
    expect(await snapshot(snow.id)).toEqual(snowBefore);
  });
  it("returns to ordinary editing when corrected dates make the season current", async () => {
    const term = await seed({ paymentSchedule: "explicit" });
    await send(term.id, "", { endDate: "2026-11-30" }).expect(200);
    const before = await snapshot(term.id);
    await send(term.id, "payments", []).expect(409, { message: "This season can be edited normally" });
    expect(await snapshot(term.id)).toEqual(before);
    await send(term.id, "payments", { schedule: "explicit", rows: [{ component: "Grounds", month: "2026-11-01", amountCents: 394500 }] }, null).expect(200);
    expect((await snapshot(term.id)).history.some(h => h.note === "Edited after signing: payments")).toBe(true);
  });
  it.each(["draft", "sent", "signed", "active", "renewed"] as const)("keeps header-free %s editing and ordinary history unchanged", async status => {
      const term = await seed({ status, endDate: "2026-11-25" }), before = (await snapshot(term.id)).history.length;
      for (const [part, body] of [["", { notes: "Ordinary" }], ["scope", []], ["payments", []], ["rates", []]] as const)
        await send(term.id, part, body, null).expect(200);
      const history = (await snapshot(term.id)).history;
      const notes = history.slice(before).map(h => h.note);
      expect(history).toHaveLength(before + (status === "draft" || status === "sent" ? 1 : 4));
      expect(notes.some(n => n?.includes("Corrected past season"))).toBe(false);
      if (status === "signed") expect(notes).toContain("Edited after signing: notes");
  });
  it("gains exactly the Hyland-shaped November payment and removes Twin Shores-shaped duplicate payments", async () => {
    vi.mocked(companyDay.companyToday).mockReturnValue("2026-12-01");
    const revenue = async () => monthlyTotals(await loadContractRevenueRows(db, f.companyId, "2026-01-01", "2026-12-01"), 2026).reduce((n, v) => n + v, 0);
    const old = await seed({ paymentSchedule: "explicit", seasonLabel: "Hyland-like old" });
    await seed({ startDate: "2026-12-01", endDate: "2027-11-30", seasonLabel: "Hyland-like next", status: "signed" }, old.agreementId);
    const rows = [{ component: "Grounds", month: "2026-10-01", amountCents: 394500 }];
    await send(old.id, "payments", { schedule: "explicit", rows }).expect(200);
    const beforeHyland = await revenue();
    await send(old.id, "", { endDate: "2026-11-30" }).expect(200);
    await send(old.id, "payments", { schedule: "explicit", rows: [...rows, { ...rows[0], month: "2026-11-01" }] }).expect(200);
    expect(await revenue() - beforeHyland).toBe(394500);
    const twin = await seed({ seasonLabel: "Twin-like old", endDate: "2026-02-28" });
    const next = await seed({ seasonLabel: "Twin-like next", startDate: "2026-03-01", endDate: "2027-02-28", status: "signed" }, twin.agreementId);
    await db.transaction(async tx => {
      await replaceRows(tx, f.companyId, twin.id, termBillingMonths, expandPayments(pattern, twin.startDate, twin.endDate));
      await replaceRows(tx, f.companyId, next.id, termBillingMonths, expandPayments([{ ...pattern[0], months: pattern[0].months.map(m => ({ ...m, amountCents: 167000 })) }], next.startDate, next.endDate));
    });
    const beforeTwin = await revenue(), nextBefore = await snapshot(next.id);
    const retained = expandPayments(pattern, twin.startDate, twin.endDate).filter(r => r.month <= twin.endDate)
      .map(({ isFee, ...r }) => ({ ...r, fee: isFee }));
    await send(twin.id, "payments", { schedule: "explicit", rows: retained }).expect(200);
    expect(beforeTwin - await revenue()).toBe(8 * 164500);
    expect(await snapshot(next.id)).toEqual(nextBefore);
  }, 20000);
});
