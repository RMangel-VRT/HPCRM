/**
 * Owner-authorized IC11 completion gate. Reuses the exact IC10 SN2 fingerprint;
 * no declarations, database objects, default checks or exception scope change.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { IC10_SN2_APPROVAL, validateExactSn2Report } from "./check-ic10-schema";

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

try {
  if (process.argv.length !== 2) throw new Error("This one-off gate accepts no flags or exception overrides.");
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
    ? `IC11 validation passed with exactly ${count} owner-authorized SN2 catalog entries excepted (SHA-256 ${IC10_SN2_APPROVAL.sha256}). Nothing else was excepted.`
    : "IC11 schema validation passed without any exceptions.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "IC11 schema validation failed");
  process.exitCode = 1;
}
