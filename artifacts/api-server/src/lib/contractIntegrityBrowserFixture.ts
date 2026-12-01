/** Development-only disposable data for the CI1 signed-in verification. */
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { agreements, termBillingMonths } from "@workspace/db";
import { createNonRenewalFixture, removeNonRenewalFixture } from "./contractNonRenewalFixture";
import { db, pool } from "../db";
import { writeTerm, replaceRows } from "./contractCenterPersistence";
import { preparePayments } from "./contractCenterService";
import { companyToday } from "./companyDay";

const dir = resolve(import.meta.dirname, "../../../../generated-artifacts/ci1");
const path = `${dir}/browser-fixture.json`;
try {
  if (process.env.NODE_ENV === "production") throw new Error("Development only");
  if (process.argv[2] === "cleanup") {
    const f = JSON.parse(await readFile(path, "utf8"));
    await removeNonRenewalFixture(f.companyId, f.userId);
    await unlink(path);
  } else {
    const f = await createNonRenewalFixture();
    const year = Number(companyToday().slice(0, 4)), startDate = `${year}-01-01`, endDate = `${year + 1}-02-28`;
    const payments = [{ component: "CI1 service", months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, amountCents: 10000 })) }];
    const prepared = preparePayments(payments, startDate, endDate, "landscape");
    const data = await db.transaction(async tx => {
      const [agreement] = await tx.insert(agreements).values({ companyId: f.companyId, customerId: f.customerId }).returning();
      const { rows, preStart: _pre, ...fields } = prepared;
      const term = await writeTerm(tx, f.companyId, f.userId, null, { agreementId: agreement.id, line: "landscape",
        form: "theirs", seasonLabel: "CI1 verification", startDate, endDate, status: "active", ...fields }, "Disposable CI1 browser fixture");
      await replaceRows(tx, f.companyId, term.id, termBillingMonths, rows);
      await tx.insert(termBillingMonths).values({ companyId: f.companyId, termId: term.id,
        component: "Old outside payment", month: `${year + 1}-03-01`, amountCents: 999, isFee: false });
      return { agreementId: agreement.id, termId: term.id };
    });
    const cut = new Date(`${companyToday()}T12:00:00Z`); cut.setUTCMonth(cut.getUTCMonth() - 2, 1);
    await mkdir(dir, { recursive: true });
    await writeFile(path, JSON.stringify({ companyId: f.companyId, userId: f.userId, ...data,
      email: f.email, password: f.password, startDate, endDate, lastServiceDate: cut.toISOString().slice(0, 10) }), { mode: 0o600 });
    console.log("Prepared disposable CI1 browser fixture.");
  }
} finally { await pool.end(); }
