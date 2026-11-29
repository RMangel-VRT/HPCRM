/**
 * One-off IC10 completion gate, explicitly authorized by the project owner.
 * Does not change any declaration, database object, or default parity check.
 * Only the exact already-reviewed SN2 catalog report may be excepted.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const IC10_SN2_APPROVAL = Object.freeze({
  count: 93,
  sha256: "eb3bb097fc384cdc3f10e64354bd3b444b85475175bc60638339ec5ad747ce5f",
});
const sn2Objects = /^Missing in declarations: (table|column|constraint|index) (snow_people|snow_team_equipment|snow_team_members|snow_teams|subcontractors)([ .])/;
// The sole cross-table dependency in the approved SN2 report.
const subcontractorFk = 'Missing in declarations: constraint snow_season_equipment.snow_season_equipment_company_subcontractor_fkey ["FOREIGN KEY (company_id, subcontractor_id) REFERENCES subcontractors(company_id, id)",true,false,false]';

/** Exact definitions, count, direction and object ownership must all match.
 * The approval is explicit input for unit tests; the CLI has no override. */
export function validateExactSn2Report(output: string, exitCode: number | null,
  approval: Readonly<{ count: number; sha256: string }>): number {
  const lines = output.split(/\r?\n/);
  const headers = lines.filter(l => /^\d+ logical catalog differences \(Development vs\. disposable declarations\):$/.test(l));
  const differences = lines.filter(l => /^(Missing in declarations:|Extra in declarations:|Different )/.test(l));
  if (exitCode === 0 && !headers.length && !differences.length
    && lines.includes("Disposable declarations match the verified Development logical catalog.")) return 0;
  if (exitCode !== 1 || headers.length !== 1 || Number.parseInt(headers[0], 10) !== approval.count
    || differences.length !== approval.count
    || differences.some(l => !sn2Objects.test(l) && l !== subcontractorFk)) {
    throw new Error("Schema validation failed outside the exact authorized SN2 exception.");
  }
  const digest = createHash("sha256").update([...differences].sort().join("\n")).digest("hex");
  if (digest !== approval.sha256) {
    throw new Error("Catalog differences changed; no new, changed or additional exceptions are authorized.");
  }
  return differences.length;
}

function run(args: string[]) {
  const result = spawnSync("pnpm", args, {
    cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8",
    timeout: 300_000, maxBuffer: 8 * 1024 * 1024,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error || result.signal || result.status === null) throw new Error("Schema check did not finish successfully.");
  return result;
}

function main() {
  if (process.argv.length !== 2) throw new Error("This one-off gate accepts no flags or exception overrides.");
  // These gates remain strict. Never turn a failed extension, column/schema,
  // discovery, or required-SQL check into an SN2 exception.
  for (const args of [
    ["run", "check-required-extensions"],
    ["exec", "tsx", "./src/check-schema-drift.ts"],
    ["run", "check-required-sql-objects"],
  ]) {
    if (run(args).status !== 0) throw new Error("A mandatory schema prerequisite failed; nothing was excepted.");
  }
  const parity = run(["run", "check-declaration-parity"]);
  const count = validateExactSn2Report(`${parity.stdout}\n${parity.stderr}`, parity.status, IC10_SN2_APPROVAL);
  console.log(count
    ? `IC10 validation passed with exactly ${count} owner-authorized SN2 catalog entries excepted (SHA-256 ${IC10_SN2_APPROVAL.sha256}). Nothing else was excepted.`
    : "IC10 schema validation passed without any exceptions.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) {
    console.error(error instanceof Error ? error.message : "IC10 schema validation failed");
    process.exitCode = 1;
  }
}
