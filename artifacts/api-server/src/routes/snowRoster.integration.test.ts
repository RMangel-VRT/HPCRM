import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { companies, companyUsers, customers, equipment, seasons, snowPlanNeeds, snowPeople, snowSeasonEquipment, snowTeamEquipment, snowTeamMembers, snowTeams, subcontractors, users, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { registerSnowRoutes } from "./snow";
import { CompanyDocumentObjects } from "../services/companyDocumentObjects";
import { CustomerDocumentError } from "../services/customerDocumentContent";
import { signDocumentGrant } from "../services/customerDocumentGrants";
import { insuranceStatus, snowTeamWarnings } from "../../../../lib/db/src/snowRosterContracts";

const a = randomUUID(), b = randomUUID(), season = randomUUID(), earlier = randomUUID(), oldest = randomUUID(), otherSeason = randomUUID();
const actor = randomUUID(), foreignUser = randomUUID(), asset = randomUUID(), foreignAsset = randomUUID(), gear = randomUUID(), foreignGear = randomUUID();
const person = randomUUID(), second = randomUUID(), leaderA = randomUUID(), leaderB = randomUUID(), foreignPerson = randomUUID();
const sub = randomUUID(), foreignSub = randomUUID(), previousGear = randomUUID();
class MemoryObjects extends CompanyDocumentObjects {
  bytes = new Map<string, Buffer>(); signed: string[] = [];
  override async upload(relative: string) {
    const path = `/objects/${relative}`; this.signed.push(path);
    this.bytes.set(path, Buffer.from("%PDF-1.7\nSynthetic insurance\n%%EOF"));
    return { uploadURL: `https://example.invalid/${relative}`, objectPath: path };
  }
  override async read(path: string, company: string, document: string) {
    if (!path.startsWith(`/objects/company-documents/${company}/${document}/`)) throw new CustomerDocumentError(404, "DOCUMENT_NOT_FOUND");
    const bytes = this.bytes.get(path); if (!bytes) throw new CustomerDocumentError(404, "DOCUMENT_NOT_FOUND");
    return Buffer.from(bytes);
  }
  override async save(relative: string, bytes: Buffer) { const path = `/objects/${relative}`; this.bytes.set(path, bytes); return path; }
  override async remove(path: string) { this.bytes.delete(path); }
}
const objects = new MemoryObjects();
function app(role = "admin", company = a, sessionID = "synthetic-sn2", authenticated = true) {
  const instance = express();
  instance.use(express.json());
  instance.use((req, _res, next) => {
    Object.assign(req, { isAuthenticated: () => authenticated, sessionID,
      user: { id: actor, activeCompanyId: company, activeRole: role, accessRole: role } });
    next();
  });
  registerSnowRoutes(instance, { insuranceObjects: objects });
  return instance;
}
const teamUrl = (id?: string, selected = season) => `/api/snow/teams${id ? `/${id}` : ""}?season=${selected}`;
const crew = (leader: string, extra: Record<string, unknown> = {}) => ({
  name: `Synthetic ${randomUUID()}`, kind: "crew", leaderPersonId: leader, methods: ["hand"], personIds: [], equipmentIds: [], seasonEquipmentIds: [], ...extra,
});
async function leaderMoveFixture() {
  const selected = randomUUID(), ids = Array.from({ length: 4 }, () => randomUUID());
  await db.insert(seasons).values({ id: selected, companyId: a, name: "Leader move", startDate: "2026-10-01", endDate: "2027-04-30" });
  await db.insert(snowPeople).values(ids.map((id, n) => ({ id, companyId: a, name: `Leader fixture ${n}` })));
  const left = await request(app()).post(teamUrl(undefined, selected)).send(crew(ids[0], { personIds: [ids[2]] }));
  const right = await request(app()).post(teamUrl(undefined, selected)).send(crew(ids[1]));
  expect(left.status).toBe(201); expect(right.status).toBe(201);
  return { selected, ids, left: left.body, right: right.body };
}
describe("SN2 real database assignment, scope, copy and insurance routes", () => {
  beforeAll(async () => {
    for (const name of ["0103_snow_shell_equipment.sql", "0104_snow_season_unique_constraint.sql", "0108_snow_people_teams.sql"]) {
      const ddl = readFileSync(new URL(`../../../../.migration-backup/migrations/${name}`, import.meta.url), "utf8");
      await db.execute(sql.raw(ddl)); await db.execute(sql.raw(ddl));
    }
    await db.insert(companies).values([{ id: a, name: "Disposable SN2 A", slug: a }, { id: b, name: "Disposable SN2 B", slug: b }]);
    await db.insert(users).values([{ id: actor, name: "Synthetic actor", passwordHash: "not-a-login" }, { id: foreignUser, name: "Synthetic foreign", passwordHash: "not-a-login" }]);
    await db.insert(companyUsers).values([{ companyId: a, userId: actor, role: "admin", status: "active" }, { companyId: b, userId: foreignUser, role: "admin", status: "active" }]);
    await db.insert(seasons).values([
      { id: season, companyId: a, name: "Current", startDate: "2026-10-01", endDate: "2027-04-30" },
      { id: earlier, companyId: a, name: "Earlier", startDate: "2025-10-01", endDate: "2026-04-30" },
      { id: oldest, companyId: a, name: "Oldest", startDate: "2024-10-01", endDate: "2025-04-30" },
      { id: otherSeason, companyId: b, name: "Foreign", startDate: "2026-10-01", endDate: "2027-04-30" },
    ]);
    await db.insert(equipment).values([
      { id: asset, companyId: a, name: "Synthetic plow", equipmentType: "truck", snowRole: "plow_truck" },
      { id: foreignAsset, companyId: b, name: "Foreign plow", equipmentType: "truck", snowRole: "plow_truck" },
    ]);
    await db.insert(subcontractors).values([{ id: sub, companyId: a, name: "Synthetic sub" }, { id: foreignSub, companyId: b, name: "Foreign sub" }]);
    await db.insert(snowPeople).values([
      ...[person, second, leaderA, leaderB].map((id, i) => ({ id, companyId: a, name: `Synthetic person ${i}`, roles: ["shoveler"] })),
      { id: foreignPerson, companyId: b, name: "Foreign person" },
    ]);
    await db.insert(snowSeasonEquipment).values([
      { id: gear, companyId: a, seasonId: season, name: "Synthetic rental", snowRole: "skid_loader", ownership: "rental", rentalTo: "2027-01-01" },
      { id: previousGear, companyId: a, seasonId: earlier, name: "Earlier rental", snowRole: "atv", ownership: "rental" },
      { id: foreignGear, companyId: b, seasonId: otherSeason, name: "Foreign rental", snowRole: "atv", ownership: "rental" },
    ]);
  });
  afterAll(async () => {
    await db.delete(companies).where(inArray(companies.id, [a, b]));
    await db.delete(users).where(inArray(users.id, [actor, foreignUser]));
    await Promise.all([pool.end(), schemaPool.end()]);
  });
  it("deletes redundant team needs before SET NULL, retaining an existing blank and sole-row identity", async () => {
    const customer = randomUUID(), target = randomUUID();
    await db.execute(sql.raw(readFileSync(new URL("../../../../.migration-backup/migrations/0115_snow_multiple_teams.sql", import.meta.url), "utf8")));
    await db.insert(customers).values({ id: customer, companyId: a, name: "Synthetic collision", street: "1 Test", city: "Test", state: "CO", zip: "80000" });
    await db.insert(snowTeams).values({ id: target, companyId: a, seasonId: season, name: "Synthetic delete", kind: "crew", leaderPersonId: leaderA, methods: ["plow", "hand"] });
    const [blank, redundant, sole] = await db.insert(snowPlanNeeds).values([
      { companyId: a, seasonId: season, customerId: customer, method: "plow", teamId: null },
      { companyId: a, seasonId: season, customerId: customer, method: "plow", teamId: target },
      { companyId: a, seasonId: season, customerId: customer, method: "hand", teamId: target },
    ]).returning();
    expect((await request(app()).delete(teamUrl(target))).status).toBe(204);
    const after = await db.select().from(snowPlanNeeds).where(eq(snowPlanNeeds.customerId, customer));
    expect(after.map(n => n.id).sort()).toEqual([blank.id, sole.id].sort());
    expect(after.some(n => n.id === redundant.id)).toBe(false);
    expect(after.every(n => n.teamId === null)).toBe(true);
  }, 30000);
  it("permits snow viewing only for admin, office and field_manager and edits only for admin/office", async () => {
    for (const role of ["admin", "office", "field_manager"]) expect((await request(app(role)).get(teamUrl())).status).toBe(200);
    for (const role of ["field", "shop_manager", "crew_supervisor"]) expect((await request(app(role)).get(teamUrl())).status).toBe(403);
    // Existing CRM office-equivalent access remains normalized by accessRole.
    expect((await request(app("account_manager")).get(teamUrl())).status).toBe(200);
    expect((await request(app("field_manager")).post(teamUrl()).send(crew(leaderA))).status).toBe(403);
    // Settings S2: field managers see Subcontractors view-only, so the list read widens; writes stay admin/office.
    expect((await request(app("field_manager")).get("/api/subcontractors")).status).toBe(200);
    expect((await request(app("field_manager")).post("/api/subcontractors").send({ name: "Blocked" })).status).toBe(403);
    expect((await request(app("field")).get("/api/subcontractors")).status).toBe(403);
    expect((await request(app("office")).get("/api/subcontractors")).status).toBe(200);
    expect((await request(app("admin", a, "synthetic", false)).get(teamUrl())).status).toBe(401);
    expect((await request(app()).get(teamUrl()).set("X-Company-Id", b)).status).toBe(409);
  });
  it("moves a person and both types of equipment atomically and allows separate seasons", async () => {
    const instance = app();
    const first = await request(instance).post(teamUrl()).send(crew(leaderA, { personIds: [person], equipmentIds: [asset], seasonEquipmentIds: [gear] }));
    expect(first.status).toBe(201);
    const next = await request(instance).post(teamUrl()).send(crew(leaderB, { personIds: [person], equipmentIds: [asset], seasonEquipmentIds: [gear] }));
    expect(next.status).toBe(201);
    const teams = (await request(instance).get(teamUrl())).body;
    const old = teams.find((t: { id: string }) => t.id === first.body.id);
    expect(old.members.map((p: { id: string }) => p.id)).toEqual([leaderA]);
    expect(old.equipment).toEqual([]);
    expect(next.body.members.map((p: { id: string }) => p.id).sort()).toEqual([leaderB, person].sort());
    expect(next.body.equipment).toHaveLength(2);
    const differentSeason = await request(instance).post(teamUrl(undefined, earlier)).send(crew(leaderB, { personIds: [person], equipmentIds: [asset], seasonEquipmentIds: [previousGear] }));
    expect(differentSeason.status).toBe(201);
    // A rejected reference rolls back the entire move, including the leader and valid asset.
    expect((await request(instance).patch(teamUrl(first.body.id)).send({ personIds: [person, foreignPerson], equipmentIds: [asset] })).status).toBe(422);
    const unchanged = (await request(instance).get(teamUrl())).body.find((t: { id: string }) => t.id === next.body.id);
    expect(unchanged.equipment).toHaveLength(2);
    expect(unchanged.members.some((p: { id: string }) => p.id === person)).toBe(true);
  });
  it("serializes simultaneous person and equipment moves", async () => {
    const teams = (await request(app()).get(teamUrl())).body;
    const [left, right] = teams;
    const responses = await Promise.all([left, right].map(team => request(app()).patch(teamUrl(team.id))
      .send({ personIds: [person, second], equipmentIds: [asset], seasonEquipmentIds: [gear] })));
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    const result = (await request(app()).get(teamUrl())).body;
    for (const id of [person, second]) expect(result.filter((t: { members: { id: string }[] }) => t.members.some(p => p.id === id))).toHaveLength(1);
    for (const id of [asset, gear]) expect(result.filter((t: { equipment: { equipmentId: string; seasonEquipmentId: string }[] }) =>
      t.equipment.some(e => e.equipmentId === id || e.seasonEquipmentId === id))).toHaveLength(1);
  });
  it("PATCH omissions preserve members, equipment, methods and roster defaults", async () => {
    const team = (await request(app()).get(teamUrl())).body.find((t: { equipment: unknown[] }) => t.equipment.length);
    const changed = await request(app()).patch(teamUrl(team.id)).send({ name: "Renamed only" });
    expect(changed.status).toBe(200);
    expect(changed.body.members).toEqual(team.members);
    expect(changed.body.equipment.map((e: { equipmentId: string }) => e.equipmentId)).toEqual(team.equipment.map((e: { equipmentId: string }) => e.equipmentId));
    const p = await request(app()).post("/api/snow/people").send({ name: "No login", roles: ["atv_driver"], isActive: false, phone: "555" });
    expect(p.status).toBe(201);
    const renamed = await request(app()).patch(`/api/snow/people/${p.body.id}`).send({ name: "Still no login" });
    expect(renamed.body).toMatchObject({ roles: ["atv_driver"], isActive: false, phone: "555" });
    expect((await request(app()).delete(`/api/snow/people/${p.body.id}`)).status).toBe(204);
  });
  it("rejects foreign company, season, user, person, subcontractor and equipment links", async () => {
    for (const payload of [
      crew(foreignPerson), crew(leaderA, { personIds: [foreignPerson] }), crew(leaderA, { equipmentIds: [foreignAsset] }),
      crew(leaderA, { seasonEquipmentIds: [foreignGear] }), crew(leaderA, { seasonEquipmentIds: [previousGear] }),
      { name: "Wrong sub", kind: "subcontractor", subcontractorId: foreignSub },
    ]) expect((await request(app()).post(teamUrl()).send(payload)).status).toBe(422);
    expect((await request(app()).post(teamUrl(undefined, otherSeason)).send(crew(leaderA))).status).toBe(404);
    expect((await request(app()).get(`/api/snow/people?season=${otherSeason}`)).status).toBe(404);
    for (const endpoint of ["/api/snow/people", "/api/subcontractors"]) {
      expect((await request(app()).post(endpoint).send({ name: "Invalid link", userId: foreignUser })).status).toBe(422);
    }
    expect((await request(app()).patch(`/api/subcontractors/${foreignSub}`).send({ name: "Cannot change" })).status).toBe(404);
    expect((await request(app()).delete(`/api/snow/people/${foreignPerson}`)).status).toBe(404);
    expect((await request(app()).get("/api/subcontractors")).body.some((s: { id: string }) => s.id === foreignSub)).toBe(false);
    const link = await request(app()).post("/api/snow/people").send({ name: "With login", userId: actor });
    expect(link.status).toBe(201);
    expect((await request(app()).post("/api/snow/people").send({ name: "Duplicate login", userId: actor })).status).toBe(409);
    expect((await request(app()).patch(`/api/snow/people/${link.body.id}`).send({ userId: "" })).body.userId).toBeNull();
    expect((await request(app()).delete(`/api/snow/people/${link.body.id}`)).status).toBe(204);
  });
  it("enforces NULL-safe crew/subcontractor and exactly-one-equipment checks in PostgreSQL", async () => {
    for (const bad of [
      { kind: "crew" as const, leaderPersonId: null, subcontractorId: null },
      { kind: "subcontractor" as const, leaderPersonId: null, subcontractorId: null },
      { kind: "crew" as const, leaderPersonId: leaderA, subcontractorId: sub },
      { kind: "subcontractor" as const, leaderPersonId: leaderA, subcontractorId: sub },
    ]) await expect(db.insert(snowTeams).values({ companyId: a, seasonId: season, name: "Invalid", ...bad })).rejects.toThrow();
    const team = (await request(app()).get(teamUrl())).body[0];
    for (const bad of [{ equipmentId: null, seasonEquipmentId: null }, { equipmentId: asset, seasonEquipmentId: gear }])
      await expect(db.insert(snowTeamEquipment).values({ companyId: a, teamId: team.id, ...bad })).rejects.toThrow();
    await expect(db.insert(snowTeamMembers).values({ companyId: b, teamId: team.id, personId: foreignPerson })).rejects.toThrow();
  });
  it("returns live equipment, rental and insurance warnings without changing team assignments", async () => {
    const team = await request(app()).post(teamUrl()).send({ name: "Warnings", kind: "subcontractor", subcontractorId: sub,
      methods: ["plow", "skid", "atv"], personIds: [], equipmentIds: [asset], seasonEquipmentIds: [gear] });
    expect(team.status).toBe(201);
    const codes = (row: { warnings: { code: string }[] }) => row.warnings.map(w => w.code);
    expect(codes(team.body).sort()).toEqual(["missing_atv", "rental_ends_early", "insurance_missing"].sort());
    await db.update(equipment).set({ status: "in_repair" }).where(eq(equipment.id, asset));
    let current = (await request(app("field_manager")).get(teamUrl())).body.find((t: { id: string }) => t.id === team.body.id);
    expect(codes(current)).toContain("equipment_in_repair");
    await db.update(equipment).set({ status: "out_of_service", snowRole: null }).where(eq(equipment.id, asset));
    current = (await request(app()).get(teamUrl())).body.find((t: { id: string }) => t.id === team.body.id);
    expect(codes(current)).toContain("equipment_out_of_service");
    expect(codes(current)).toContain("missing_plow_truck");
    await db.update(equipment).set({ status: "active", snowRole: "plow_truck" }).where(eq(equipment.id, asset));
  });
  it("copies the most recent earlier teams, members and owned links, not seasonal equipment; rejects nonempty target", async () => {
    const copied = await request(app()).post(`/api/snow/teams/copy-forward?season=${oldest}`);
    expect(copied.status).toBe(404);
    const target = randomUUID();
    await db.insert(seasons).values({ id: target, companyId: a, name: "Next", startDate: "2027-10-01", endDate: "2028-04-30" });
    const original = (await request(app()).get(teamUrl())).body;
    const result = await request(app()).post(`/api/snow/teams/copy-forward?season=${target}`);
    expect(result.status).toBe(201); expect(result.body).toHaveLength(original.length);
    expect(result.body.flatMap((t: { equipment: { seasonEquipmentId: string | null }[] }) => t.equipment).every((e: { seasonEquipmentId: string | null }) => !e.seasonEquipmentId)).toBe(true);
    for (const row of result.body) {
      const source = original.find((t: { name: string }) => t.name === row.name);
      expect(row.id).not.toBe(source.id);
      expect(row.members).toEqual(source.members);
      expect(row.equipment.map((e: { equipmentId: string }) => e.equipmentId)).toEqual(source.equipment.filter((e: { equipmentId: string }) => e.equipmentId).map((e: { equipmentId: string }) => e.equipmentId));
    }
    expect((await request(app()).post(`/api/snow/teams/copy-forward?season=${target}`)).status).toBe(409);
    expect((await request(app("field_manager")).post(`/api/snow/teams/copy-forward?season=${target}`)).status).toBe(403);
    expect((await request(app()).post(`/api/snow/teams/copy-forward?season=${otherSeason}`)).status).toBe(404);
  });
  it("manages subcontractors, links seasonal gear, and prevents deleting referenced records", async () => {
    const created = await request(app()).post("/api/subcontractors").send({ name: "Synthetic editable", handles: ["A free label"], isActive: false, hasAppLogin: true, userId: actor, email: "" });
    expect(created.status).toBe(201); expect(created.body.email).toBeNull();
    const changed = await request(app()).patch(`/api/subcontractors/${created.body.id}`).send({ phone: "555", coiExpiresOn: "" });
    expect(changed.body).toMatchObject({ isActive: false, hasAppLogin: true, handles: ["A free label"], userId: actor, coiExpiresOn: null });
    const link = await request(app()).post(`/api/snow/season-equipment?season=${season}`).send({ name: "Sub gear", snowRole: "atv", ownership: "subcontractor", subcontractorId: created.body.id });
    expect(link.status).toBe(201);
    const listed = (await request(app()).get("/api/subcontractors")).body.find((s: { id: string }) => s.id === created.body.id);
    expect(listed.equipment.map((e: { id: string }) => e.id)).toContain(link.body.id);
    expect((await request(app()).delete(`/api/subcontractors/${created.body.id}`)).status).toBe(409);
    expect((await request(app()).delete(`/api/snow/people/${leaderA}`)).status).toBe(409);
    expect((await request(app()).delete(`/api/snow/season-equipment/${link.body.id}?season=${season}`)).status).toBe(204);
    expect((await request(app()).delete(`/api/subcontractors/${created.body.id}`)).status).toBe(204);
  });
  it("protects insurance files by role/company/session, validates bytes and never signs accepted paths", async () => {
    const root = `/api/subcontractors/${sub}/insurance`;
    const metadata = { fileName: "insurance.pdf", fileSize: 40, contentType: "application/pdf" };
    expect((await request(app("field_manager")).post(`${root}/upload-url`).send(metadata)).status).toBe(403);
    expect((await request(app("admin", b)).post(`${root}/upload-url`).send(metadata)).status).toBe(404);
    expect((await request(app()).patch(`/api/subcontractors/${sub}`).send({ coiFilePath: "/objects/forged" })).status).toBe(400);
    const signed = await request(app()).post(`${root}/upload-url`).send(metadata);
    expect(signed.status).toBe(200);
    expect((await request(app("admin", a, "another-session")).post(root).send({ uploadToken: signed.body.uploadToken })).status).toBe(404);
    expect((await request(app()).post(root).send({ uploadToken: `${signed.body.uploadToken}bad` })).status).toBe(404);
    const accepted = await request(app()).post(root).send({ uploadToken: signed.body.uploadToken });
    expect(accepted.status).toBe(201);
    expect(accepted.body.coiFilePath).toContain("/accepted/");
    expect(objects.signed).not.toContain(accepted.body.coiFilePath);
    expect((await request(app()).get(root)).status).toBe(200);
    expect((await request(app()).get(root)).headers["content-security-policy"]).toBe("sandbox");
    // Viewing the certificate is a read on the Subcontractors page, which field managers now see; uploads stay admin/office.
    expect((await request(app("field_manager")).get(root)).status).toBe(200);
    expect((await request(app("field_manager")).post(`${root}/upload-url`).send(metadata)).status).toBe(403);
    expect((await request(app("field_manager")).post(root).send({ uploadToken: signed.body.uploadToken })).status).toBe(403);
    expect((await request(app("crew_supervisor")).get(root)).status).toBe(403);
    expect((await request(app("admin", b)).get(root)).status).toBe(404);
    // Successful tokens cannot be replayed even if staging cleanup fails.
    objects.bytes.set(objects.signed.at(-1)!, Buffer.from("%PDF-1.7\nSynthetic insurance\n%%EOF"));
    expect((await request(app()).post(root).send({ uploadToken: signed.body.uploadToken })).status).toBe(409);
    expect((await request(app()).get(`/api/subcontractors/${sub}`)).body.coiFilePath).toBe(accepted.body.coiFilePath);
    const expired = signDocumentGrant({ id: randomUUID(), companyId: a, customerId: `snow-insurance-${sub}`, userId: actor,
      path: "bad", filename: "", expires: 0 }, "synthetic-sn2");
    expect((await request(app()).post(root).send({ uploadToken: expired })).status).toBe(404);
    const malformed = await request(app()).post(`${root}/upload-url`).send(metadata);
    const pending = objects.signed.at(-1)!; objects.bytes.set(pending, Buffer.from("<script>bad</script>"));
    expect((await request(app()).post(root).send({ uploadToken: malformed.body.uploadToken })).status).toBe(422);
    expect((await request(app()).get(root)).status).toBe(200);
  });
  it("allows removing an assigned asset after its owner clears the snow role", async () => {
    const f = await leaderMoveFixture(), url = teamUrl(f.left.id, f.selected);
    expect((await request(app()).patch(url).send({ equipmentIds: [asset] })).status).toBe(200);
    await db.update(equipment).set({ snowRole: null }).where(eq(equipment.id, asset));
    try {
      expect((await request(app()).patch(url).send({ equipmentIds: [asset] })).status).toBe(422);
      const cleared = await request(app()).patch(url).send({ name: "Updated after removing role-less asset", equipmentIds: [] });
      expect(cleared.status).toBe(200);
      expect(cleared.body.equipment).toEqual([]);
    } finally {
      await db.update(equipment).set({ snowRole: "plow_truck" }).where(eq(equipment.id, asset));
    }
  });
  it("requires a valid same-save replacement and atomically moves the old leader on PATCH", async () => {
    const f = await leaderMoveFixture(), url = teamUrl(f.right.id, f.selected);
    const people = { personIds: [f.ids[0]] };
    expect((await request(app()).patch(url).send(people)).status).toBe(409);
    for (const leaderReplacements of [
      [{ teamId: f.left.id, personId: foreignPerson }],
      [{ teamId: randomUUID(), personId: f.ids[2] }],
      [{ teamId: f.left.id, personId: f.ids[0] }],
      [{ teamId: f.right.id, personId: f.ids[2] }],
      [{ teamId: f.left.id, personId: f.ids[2] }, { teamId: f.left.id, personId: f.ids[3] }],
    ]) expect((await request(app()).patch(url).send({ ...people, leaderReplacements })).status).toBe(422);
    const before = (await request(app()).get(teamUrl(undefined, f.selected))).body;
    expect(before.find((t: { id: string }) => t.id === f.left.id).leaderPersonId).toBe(f.ids[0]);
    expect(before.find((t: { id: string }) => t.id === f.right.id).members.map((p: { id: string }) => p.id)).toEqual([f.ids[1]]);
    expect((await request(app()).patch(url).send({
      ...people, leaderReplacements: [{ teamId: f.left.id, personId: f.ids[2] }],
    })).status).toBe(200);
    const after = (await request(app()).get(teamUrl(undefined, f.selected))).body;
    const old = after.find((t: { id: string }) => t.id === f.left.id);
    expect(old.leaderPersonId).toBe(f.ids[2]);
    expect(old.members.map((p: { id: string }) => p.id)).toEqual([f.ids[2]]);
    expect(after.find((t: { id: string }) => t.id === f.right.id).members.map((p: { id: string }) => p.id).sort()).toEqual([f.ids[0], f.ids[1]].sort());
  });
  it("supports taking a leader when creating a team and assigns an unassigned replacement", async () => {
    const f = await leaderMoveFixture();
    const result = await request(app()).post(teamUrl(undefined, f.selected)).send(crew(f.ids[0], {
      leaderReplacements: [{ teamId: f.left.id, personId: f.ids[3] }],
    }));
    expect(result.status).toBe(201);
    const after = (await request(app()).get(teamUrl(undefined, f.selected))).body;
    expect(after).toHaveLength(3);
    const old = after.find((t: { id: string }) => t.id === f.left.id);
    expect(old.leaderPersonId).toBe(f.ids[3]);
    expect(old.members.map((p: { id: string }) => p.id).sort()).toEqual([f.ids[2], f.ids[3]].sort());
    expect(result.body.members.map((p: { id: string }) => p.id)).toEqual([f.ids[0]]);
  });
  it("validates all replacement-induced leader moves before writing and supports an atomic chain", async () => {
    const f = await leaderMoveFixture();
    const third = await request(app()).post(teamUrl(undefined, f.selected)).send(crew(f.ids[3]));
    expect(third.status).toBe(201);
    const body = { personIds: [f.ids[0]], leaderReplacements: [{ teamId: f.left.id, personId: f.ids[3] }] };
    const url = teamUrl(f.right.id, f.selected);
    expect((await request(app()).patch(url).send(body)).status).toBe(409);
    expect((await request(app()).patch(url).send({
      ...body, leaderReplacements: [...body.leaderReplacements, { teamId: third.body.id, personId: f.ids[2] }],
    })).status).toBe(200);
    const after = (await request(app()).get(teamUrl(undefined, f.selected))).body;
    expect(after.find((t: { id: string }) => t.id === f.left.id).leaderPersonId).toBe(f.ids[3]);
    expect(after.find((t: { id: string }) => t.id === third.body.id).leaderPersonId).toBe(f.ids[2]);
    const assignments = after.flatMap((t: { members: { id: string }[] }) => t.members.map(p => p.id));
    expect(new Set(assignments).size).toBe(assignments.length);
    for (const team of after) expect(team.members.some((p: { id: string }) => p.id === team.leaderPersonId)).toBe(true);
  });
});

describe("all SN2 warning boundaries", () => {
  const today = "2026-12-01", end = "2027-04-30";
  const valid = { coiFilePath: "private", coiExpiresOn: "2027-01-01" };
  it("requires both a certificate and its expiration, inclusive 30-day horizon and Colorado calendar strings", () => {
    expect(insuranceStatus({}, today)).toBe("missing");
    expect(insuranceStatus({ coiFilePath: "private" }, today)).toBe("missing");
    expect(insuranceStatus({ coiExpiresOn: "2027-01-01" }, today)).toBe("missing");
    expect(insuranceStatus({ ...valid, coiExpiresOn: "2026-11-30" }, today)).toBe("expired");
    expect(insuranceStatus({ ...valid, coiExpiresOn: today }, today)).toBe("expiring");
    expect(insuranceStatus({ ...valid, coiExpiresOn: "2026-12-31" }, today)).toBe("expiring");
    expect(insuranceStatus(valid, today)).toBe("valid");
  });
  it("warns for each missing method role, each live equipment state, early rental and each COI state", () => {
    expect(snowTeamWarnings({ methods: ["plow", "skid", "atv"] }, [], end, null, today).map(w => w.code))
      .toEqual(["missing_plow_truck", "missing_skid_loader", "missing_atv"]);
    const base = { name: "Fixture", snowRole: "plow_truck", status: "active", ownership: "owned" };
    expect(snowTeamWarnings({ methods: ["plow"] }, [base], end, valid, today)).toEqual([]);
    expect(snowTeamWarnings({ methods: [] }, [{ ...base, status: "in_repair" }, { ...base, status: "out_of_service" },
      { ...base, ownership: "rental", rentalTo: "2027-04-29" }], end, null, today).map(w => w.code))
      .toEqual(["equipment_in_repair", "equipment_out_of_service", "rental_ends_early"]);
    for (const [date, code] of [[null, "insurance_missing"], ["2026-11-30", "insurance_expired"], ["2026-12-31", "insurance_expiring"]]) {
      expect(snowTeamWarnings({ methods: [] }, [], end, { coiFilePath: "private", coiExpiresOn: date }, today).map(w => w.code)).toEqual([code]);
    }
    expect(snowTeamWarnings({ methods: ["hand", "snowblower", "ice_melt"] }, [{ ...base, ownership: "rental", rentalTo: end }], end, null, today)).toEqual([]);
  });
});
