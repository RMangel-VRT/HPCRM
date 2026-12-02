import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("replays document migrations twice, retires historical category checks and preserves old rows", () => {
  const scratch = mkdtempSync(join(tmpdir(), "sn7-migration-"));
  const data = join(scratch, "cluster"), role = "sn7_rehearsal", port = "57483";
  const env = { HOME: process.env.HOME, PATH: process.env.PATH, LANG: "C.UTF-8" };
  const run = (bin: string, args: string[], input?: string) => execFileSync(bin, args, {
    env, input, encoding: "utf8", timeout: 90_000, stdio: ["pipe", "pipe", "pipe"],
  });
  const query = (input: string) => run("psql", ["-X", "-w", "-v", "ON_ERROR_STOP=1", "-At",
    "-h", scratch, "-p", port, "-U", role, "-d", "postgres"], input);
  let started = false;
  try {
    run("initdb", ["--auth=trust", "--username", role, "-D", data]);
    run("pg_ctl", ["-D", data, "-l", join(scratch, "postgres.log"), "-o",
      `-c listen_addresses='' -c unix_socket_directories='${scratch}' -p ${port}`, "-w", "start"]);
    started = true;
    // Explicit socket identity checked before any DDL; no workspace PG credentials inherited.
    expect(query("SELECT current_database(), current_user, inet_server_addr() IS NULL, current_setting('port');").trim())
      .toBe(`postgres|${role}|t|${port}`);
    // Minimal historical owner/support tables, before CP5's in-place migration.
    query(`CREATE TABLE users (id varchar PRIMARY KEY);
      CREATE TABLE customer_map_documents (id varchar PRIMARY KEY, company_id varchar NOT NULL,
        customer_id varchar NOT NULL, name text NOT NULL, file_path text NOT NULL, file_type text NOT NULL,
        file_size integer, created_at timestamp NOT NULL DEFAULT now(), category text DEFAULT 'map',
        CONSTRAINT customer_map_documents_category_check CHECK(category IN ('map','site_plan','irrigation','photo','other')));
      INSERT INTO customer_map_documents(id,company_id,customer_id,name,file_path,file_type)
      VALUES ('old','company','property','Original','unchanged','pdf');`);
    const cp5 = readFileSync(new URL("../../../../.migration-backup/migrations/0073_customer_documents.sql", import.meta.url), "utf8");
    query(cp5);
    const sn7 = readFileSync(new URL("../../../../.migration-backup/migrations/0116_customer_snow_maps.sql", import.meta.url), "utf8");
    query(sn7); query(sn7);
    query(`INSERT INTO customer_documents(id,company_id,customer_id,name,file_path,file_type,category)
      VALUES ('snow','company','property','Snow','synthetic','pdf','snow_map');`);
    expect(query("SELECT id,category,file_path FROM customer_documents ORDER BY id;").trim()).toBe("old|map|unchanged\nsnow|snow_map|synthetic");
    expect(query(`SELECT conname FROM pg_constraint WHERE conrelid='customer_documents'::regclass
      AND contype='c' ORDER BY conname;`).trim()).toBe("customer_documents_category_check_v2\ncustomer_documents_note_check");
    expect(() => query(`INSERT INTO customer_documents(id,company_id,customer_id,name,file_path,file_type,category)
      VALUES ('bad','company','property','Bad','synthetic','pdf','unknown');`)).toThrow(/customer_documents_category_check_v2/);
  } finally {
    if (started) run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
