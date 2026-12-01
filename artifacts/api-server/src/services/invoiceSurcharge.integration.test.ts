import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { companies, customers, users, invoices, pool as schemaPool } from "@workspace/db";
import { db, pool } from "../db";
import { createDraftInvoice, createInvoiceLine, patchDraftInvoice, reviseInvoice, setInvoiceStatus } from "./invoices";
import { listInvoices } from "./invoiceReads";
const companyId = `ic15-${randomUUID()}`, actor = randomUUID();
let customerId: string;
beforeAll(async () => {
  await db.insert(companies).values({ id: companyId, slug: companyId, name: "Disposable surcharge fixture" });
  await db.insert(users).values({ id: actor, name: "Fixture actor", passwordHash: "not-a-login" });
  customerId = (await db.insert(customers).values({ companyId, name: "Fixture property", street: "Test", city: "Test", state: "CO", zip: "00000" }).returning())[0].id;
});
afterAll(async () => {
  await db.delete(invoices).where(eq(invoices.companyId, companyId));
  await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(users).where(eq(users.id, actor));
  await Promise.all([pool.end(), schemaPool.end()]);
});
describe("IC15 PostgreSQL persistence", () => {
  it("builds invoices from migration 0060, reruns 0114 and rejects every invalid/NULL pair", async () => {
    const base = await readFile("../../.migration-backup/migrations/0060_invoices.sql", "utf8");
    const migration = await readFile("../../.migration-backup/migrations/0114_invoice_fuel_surcharge.sql", "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN; CREATE SCHEMA ic15_proof; SET LOCAL search_path TO ic15_proof");
      await client.query("CREATE TABLE companies(id varchar PRIMARY KEY); CREATE TABLE customers(id varchar PRIMARY KEY); CREATE TABLE users(id varchar PRIMARY KEY); CREATE TABLE email_logs(id varchar PRIMARY KEY)");
      await client.query(base);
      await client.query(migration); await client.query(migration);
      await client.query("INSERT INTO companies VALUES ('c'); INSERT INTO customers VALUES ('p')");
      const insert = `INSERT INTO invoices(company_id, customer_id, invoice_prefix, invoice_seq, kind, title, fuel_surcharge_kind, fuel_surcharge_value, fuel_surcharge_label, fuel_surcharge_cents) VALUES ('c','p','MA',1,'standalone','Fixture',$1,$2,$3,$4)`;
      for (const invalid of [["bogus", 299, null, 0], ["percent", null, null, 0], [null, 299, null, 0],
        [null, null, "orphan", 0], ["amount", 0, null, 0], ["amount", -1, null, 0],
        ["percent", 0, null, 0], ["percent", 10001, null, 0], [null, null, null, -1]]) {
        await client.query("SAVEPOINT invalid");
        await expect(client.query(insert, invalid)).rejects.toMatchObject({ code: "23514" });
        await client.query("ROLLBACK TO SAVEPOINT invalid");
      }
      for (const valid of [[null, null, null, 0], ["percent", 1, "Fuel", 1], ["percent", 10000, null, 20], ["amount", 999999, null, 999999]]) {
        await client.query("SAVEPOINT valid"); await client.query(insert, valid); await client.query("ROLLBACK TO SAVEPOINT valid");
      }
      const checks = await client.query("SELECT conname FROM pg_constraint WHERE conrelid='invoices'::regclass AND conname LIKE 'invoices_fuel%' ORDER BY conname");
      expect(checks.rows.map(r => r.conname)).toEqual(["invoices_fuel_surcharge_amount_check", "invoices_fuel_surcharge_check"]);
    } finally { await client.query("ROLLBACK"); client.release(); }
  });
  it.each(["PR", "MA", "SN"] as const)("adds, edits, removes and revision-copies surcharge on %s without direct issued edits", async prefix => {
    let d = await createDraftInvoice(companyId, actor, { customerId, prefix, kind: "standalone", title: "Surcharge fixture" });
    d = await createInvoiceLine(companyId, actor, d.id, { category: "fees_surcharges", description: "Work", unit: "ea", quantity: "1", rateCents: 200000 });
    d = await patchDraftInvoice(companyId, actor, d.id, { fuelSurcharge: { kind: "percent", value: "2.99", label: "Fuel surcharge" } });
    expect(d).toMatchObject({ fuelSurchargeValue: 299, fuelSurchargeCents: 5980, preTaxTotalCents: 205980 });
    d = await patchDraftInvoice(companyId, actor, d.id, { totalDiscount: { kind: "percent", value: "10" } });
    expect(d).toMatchObject({ fuelSurchargeCents: 5382, preTaxTotalCents: 185382 });
    expect((await listInvoices(companyId, {})).find(i => i.id === d.id)?.preTaxTotalCents).toBe(185382);
    d = await patchDraftInvoice(companyId, actor, d.id, { fuelSurcharge: { kind: "amount", value: "3000", label: "Custom fuel" } });
    expect(d).toMatchObject({ fuelSurchargeCents: 300000, preTaxTotalCents: 480000 });
    d = await patchDraftInvoice(companyId, actor, d.id, { fuelSurcharge: null });
    expect(d).toMatchObject({ fuelSurchargeKind: null, fuelSurchargeValue: null, fuelSurchargeLabel: null, fuelSurchargeCents: 0, preTaxTotalCents: 180000 });
    d = await patchDraftInvoice(companyId, actor, d.id, { fuelSurcharge: { kind: "percent", value: "2.99", label: "Fuel" } });
    await db.transaction(async tx => {
      await setInvoiceStatus(tx, companyId, d.id, "issued");
      await tx.update(invoices).set({ qboInvoiceId: "mock-only" }).where(eq(invoices.id, d.id));
    });
    await expect(patchDraftInvoice(companyId, actor, d.id, { fuelSurcharge: null })).rejects.toMatchObject({ error: "INVOICE_NOT_DRAFT" });
    const revision = await reviseInvoice(companyId, actor, d.id);
    expect(revision).toMatchObject({ status: "draft", fuelSurchargeKind: "percent", fuelSurchargeValue: 299,
      fuelSurchargeLabel: "Fuel", fuelSurchargeCents: 5382, preTaxTotalCents: 185382 });
    const changed = await patchDraftInvoice(companyId, actor, revision.id, { fuelSurcharge: null });
    expect(changed.revisionChanges).toMatchObject({ beforeCents: 185382, afterCents: 180000 });
  });
});
