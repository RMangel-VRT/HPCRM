/** Disposable development-only IC2 browser fixture; never touches real companies. */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { db, pool, companies, customers, users, companyUsers, settings, agreements, agreementTerms, termRates,
  rateCardItems, invoices, hashPassword } from "@workspace/db";

const root = resolve(import.meta.dirname, "../..");
const fixturePath = resolve(root, "generated-artifacts/ic2/browser-fixture.json");
const host = new URL(process.env.DATABASE_URL!).hostname;
if (!/^ep-square-brook-[a-z0-9-]+\.(?:c-\d+\.)?us-east-2\.aws\.neon\.tech$/.test(host))
  throw new Error("Only the verified Development database is allowed");
try {
  const { rows: [identity] } = await pool.query("SELECT current_setting('neon.endpoint_id',true) AS endpoint");
  if (identity.endpoint !== host.split(".")[0]) throw new Error("Development identity mismatch");
  if (process.argv.includes("--cleanup")) {
    const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
    if (!fixture.companyId.startsWith("ic2-browser-") || !fixture.userId.startsWith("ic2-browser-"))
      throw new Error("Not an IC2 disposable fixture");
    await db.transaction(async tx => {
      await tx.delete(invoices).where(eq(invoices.companyId, fixture.companyId));
      await tx.delete(companies).where(eq(companies.id, fixture.companyId));
      await tx.delete(users).where(eq(users.id, fixture.userId));
    });
    console.info("Removed only the disposable IC2 browser company and login");
  } else {
    const suffix = randomUUID().slice(0, 10);
    const companyId = `ic2-browser-${suffix}`, userId = `ic2-browser-${suffix}`;
    const email = `ic2-${suffix}@example.invalid`, password = `IC2-test-${randomUUID()}`;
    let customerId = "";
    await db.transaction(async tx => {
      await tx.insert(companies).values({ id: companyId, name: "IC2 Browser Verification", slug: companyId });
      await tx.insert(users).values({ id: userId, name: "Invoice Test Staff", email, passwordHash: await hashPassword(password), defaultCompanyId: companyId });
      await tx.insert(companyUsers).values({ companyId, userId, role: "admin", status: "active", tags: ["billing"] });
      await tx.insert(settings).values({ companyId, companyName: "IC2 Browser Verification", featureFlags: '{"invoiceCenter":true,"unexposedExample":true}' });
      const [customer] = await tx.insert(customers).values({ companyId, name: "IC2 Verification Property", street: "123 Test Lane", city: "Thornton", state: "CO", zip: "80020" }).returning();
      customerId = customer.id;
      const [agreement] = await tx.insert(agreements).values({ companyId, customerId }).returning();
      const [term] = await tx.insert(agreementTerms).values({ companyId, agreementId: agreement.id,
        line: "landscape", seasonLabel: "2026 Verification", startDate: "2020-01-01", endDate: "2099-12-31",
        billingType: "time_and_materials", status: "active" }).returning();
      await tx.insert(rateCardItems).values([
        { companyId, rateKey: "rate_general_labor", label: "General labor", line: "landscape", category: "Labor", unit: "hour", priceCents: 10000 },
        { companyId, rateKey: "rate_irrigation_labor", label: "Irrigation technician", line: "irrigation", category: "Labor", unit: "hour", priceCents: 12000 },
      ]);
      await tx.insert(termRates).values({ companyId, termId: term.id, rateKey: "rate_general_labor",
        line: "landscape", category: "Labor", label: "General labor", unit: "hour", priceCents: 8500 });
    });
    mkdirSync(resolve(root, "generated-artifacts/ic2"), { recursive: true });
    writeFileSync(fixturePath, JSON.stringify({ companyId, userId, email, password, customerId }));
    console.info("Created isolated IC2 browser company; disposable login saved in ignored fixture file");
  }
} finally { await pool.end(); }
