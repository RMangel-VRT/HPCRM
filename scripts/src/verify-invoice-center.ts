/**
 * IC2 proof: clean, socket-only PostgreSQL. No managed database connections.
 * pnpm --filter @workspace/scripts exec tsx src/verify-invoice-center.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { preserveRepeatedUniqueConstraints } from "./replay-declaration-sql";

const root = resolve(import.meta.dirname, "../..");
const scratch = mkdtempSync(join(tmpdir(), "ic2-proof-"));
const env = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8" };
const port = 57563, user = "ic2_proof", database = "postgres";
function run(bin: string, args: string[], extra = {}) {
  return execFileSync(bin, args, { cwd: root, env: { ...env, ...extra }, encoding: "utf8", maxBuffer: 25 * 1024 * 1024, timeout: 240000 });
}
let started = false;
try {
  run("initdb", ["-D", join(scratch, "data"), "--auth=trust", "--username", user]);
  run("pg_ctl", ["-D", join(scratch, "data"), "-l", join(scratch, "server.log"), "-o", `-c listen_addresses='' -c unix_socket_directories='${scratch}' -p ${port}`, "-w", "start"]);
  started = true;
  const client = new pg.Client({ host: scratch, port, user, database, ssl: false });
  await client.connect();
  try {
    const { rows: [identity] } = await client.query("SELECT current_user AS role, inet_server_addr() IS NULL AS local, current_setting('port') AS port, current_setting('neon.endpoint_id', true) AS managed");
    if (identity.role !== user || !identity.local || identity.port !== String(port) || identity.managed) throw new Error("Disposable identity failed");
    console.info("Verified disposable socket-only PostgreSQL identity");
    const ddl = run("pnpm", ["--filter", "@workspace/db", "exec", "drizzle-kit", "export", "--sql", "--dialect", "postgresql", "--schema", "./src/schema/index.ts"]);
    const schemaPath = join(scratch, "schema.sql");
    writeFileSync(schemaPath, "CREATE EXTENSION IF NOT EXISTS pg_trgm;\n" + preserveRepeatedUniqueConstraints(ddl));
    run("psql", ["-X", "-w", "-v", "ON_ERROR_STOP=1", "-h", scratch, "-p", String(port), "-U", user, "-d", database, "-f", schemaPath]);
    // Build invoice tables from their original migration, not current declarations.
    await client.query("DROP TABLE invoice_events, invoice_sends, invoice_qbo_pushes, invoice_lines, invoice_number_sequences, invoices CASCADE");
    await client.query(readFileSync(join(root, ".migration-backup/migrations/0060_invoices.sql"), "utf8"));
    await client.query("INSERT INTO companies(id,name,slug) VALUES ('migration-proof','Proof','migration-proof')");
    await client.query("INSERT INTO customers(id,company_id,name,street,city,state,zip) VALUES ('migration-customer','migration-proof','Proof','Test','Test','CO','00000')");
    await client.query("INSERT INTO invoices(id,company_id,customer_id,invoice_prefix,invoice_seq,kind,title,subtotal_cents) VALUES ('legacy-proof','migration-proof','migration-customer','MA',1001,'standalone','Legacy',1000)");
    // Additional historical/custom names must not leave a narrow check behind.
    await client.query("ALTER TABLE invoices ADD CONSTRAINT historical_prefix_check CHECK(invoice_prefix IN ('MA','SN'))");
    await client.query("ALTER TABLE invoice_number_sequences ADD CONSTRAINT historical_sequence_check CHECK(prefix IN ('MA','SN'))");
    const migration = readFileSync(join(root, ".migration-backup/migrations/0097_invoice_draft_editor.sql"), "utf8");
    await client.query(migration);
    const { rows: [legacy] } = await client.query("SELECT pre_tax_total_cents FROM invoices WHERE id='legacy-proof'");
    if (legacy.pre_tax_total_cents !== 1000) throw new Error("Legacy backfill failed");
    await client.query("UPDATE invoices SET labor_discount_kind='amount',labor_discount_value=100,labor_discount_cents=100,pre_tax_total_cents=900 WHERE id='legacy-proof'");
    await client.query(migration);
    const { rows: [discounted] } = await client.query("SELECT pre_tax_total_cents FROM invoices WHERE id='legacy-proof'");
    if (discounted.pre_tax_total_cents !== 900) throw new Error("Rerun overwrote discounted total");
    await client.query("INSERT INTO invoices(company_id,customer_id,invoice_prefix,invoice_seq,kind,title) VALUES ('migration-proof','migration-customer','PR',1001,'standalone','Project')");
    await client.query("INSERT INTO invoice_number_sequences(company_id,prefix) VALUES ('migration-proof','PR')");
    const names = (await client.query("SELECT conname FROM pg_constraint WHERE conrelid IN ('invoices'::regclass,'invoice_number_sequences'::regclass) AND contype='c'")).rows.map(r => r.conname);
    for (const old of ["invoices_invoice_prefix_check", "invoice_number_sequences_prefix_check", "historical_prefix_check", "historical_sequence_check"])
      if (names.includes(old)) throw new Error(`Narrow constraint retained: ${old}`);
    for (const name of ["invoices_invoice_prefix_v2_check", "invoice_number_sequences_prefix_v2_check"])
      if (!names.includes(name)) throw new Error(`Missing widened check: ${name}`);
    let rejected = 0;
    for (const kind of ["labor", "total"]) {
      for (const pair of [["NULL", "1", "NULL"], ["'amount'", "NULL", "NULL"], ["NULL", "NULL", "'orphan'"], ["'percent'", "10001", "NULL"], ["'amount'", "0", "NULL"]]) {
        try {
          await client.query(`UPDATE invoices SET ${kind}_discount_kind=${pair[0]},${kind}_discount_value=${pair[1]},${kind}_discount_label=${pair[2]} WHERE id='legacy-proof'`);
          throw new Error("Invalid discount accepted");
        } catch (error) {
          if ((error as { code?: string }).code !== "23514") throw error;
          rejected++;
        }
      }
    }
    console.info(`Migration proof passed: two replays, legacy backfill, discounted rerun preservation, PR invoice/sequence inserts, old/new names, ${rejected} invalid discount pairs rejected`);
    await client.query("DELETE FROM invoices WHERE company_id='migration-proof'; DELETE FROM companies WHERE id='migration-proof'");
  } finally { await client.end(); }
  const url = `postgresql://${user}@localhost:${port}/${database}?host=${encodeURIComponent(scratch)}`;
  console.info(run("pnpm", ["--filter", "@workspace/api-server", "exec", "vitest", "run",
    "src/services/invoices.integration.test.ts", "src/services/invoiceEditor.integration.test.ts"],
    { DATABASE_URL: url, NODE_ENV: "test" }));
} finally {
  if (started) run("pg_ctl", ["-D", join(scratch, "data"), "-m", "fast", "-w", "stop"]);
  rmSync(scratch, { recursive: true, force: true });
}
