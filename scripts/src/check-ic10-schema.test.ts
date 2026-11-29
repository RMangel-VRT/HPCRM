import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { IC10_SN2_APPROVAL, validateExactSn2Report } from "./check-ic10-schema";

// Small synthetic report tests the matcher without copying SN2 declarations.
// The production invocation always uses the pinned 93-entry approval above.
const findings = [
  'Missing in declarations: table snow_people ["r","p",false,false,null,null]',
  'Missing in declarations: column snow_people.name ["text",true,null,"","",null]',
];
const approval = { count: findings.length, sha256: createHash("sha256").update([...findings].sort().join("\n")).digest("hex") };
const report = (rows = findings, count = rows.length) =>
  `${count} logical catalog differences (Development vs. disposable declarations):\n${rows.join("\n")}`;

test("accepts strict parity success without using an exception", () => {
  assert.equal(validateExactSn2Report("Disposable declarations match the verified Development logical catalog.", 0, IC10_SN2_APPROVAL), 0);
});
test("matches exact approved definitions independently of ordering", () => {
  assert.equal(validateExactSn2Report(report([...findings].reverse()), 1, approval), 2);
  assert.equal(validateExactSn2Report(report().replaceAll("\n", "\r\n"), 1, approval), 2);
});
test("the CLI approval pins the owner's full 93-entry report", () => {
  assert.equal(IC10_SN2_APPROVAL.count, 93);
  assert.equal(IC10_SN2_APPROVAL.sha256, "eb3bb097fc384cdc3f10e64354bd3b444b85475175bc60638339ec5ad747ce5f");
  assert.throws(() => validateExactSn2Report(report(), 1, IC10_SN2_APPROVAL));
});
test("rejects invoice and other unrelated differences", () => {
  for (const object of ["column invoices.total", "table customers", "table snow_unapproved"]) {
    assert.throws(() => validateExactSn2Report(report([...findings, `Missing in declarations: ${object} []`]), 1, approval));
  }
});
test("rejects additional or changed SN2 columns rather than widening the exception", () => {
  assert.throws(() => validateExactSn2Report(report([...findings, "Missing in declarations: column snow_people.extra []"]), 1, approval));
  assert.throws(() => validateExactSn2Report(report([findings[0], findings[1].replace('"text"', '"integer"')]), 1, approval));
});
test("rejects new constraints on existing Snow tables", () => {
  assert.throws(() => validateExactSn2Report(report([...findings,
    "Missing in declarations: constraint snow_season_equipment.other []"]), 1, approval));
});
test("rejects different or extra-in-declarations findings", () => {
  for (const direction of ["Different", "Extra in declarations:"]) {
    assert.throws(() => validateExactSn2Report(report([findings[0], findings[1].replace("Missing in declarations:", direction)]), 1, approval));
  }
});
test("rejects incomplete, duplicate, malformed and failed executions", () => {
  for (const [output, status] of [
    [report(findings, 93), 1], [report([findings[0], findings[0]]), 1],
    [report() + "\n" + report(), 1], [report(), null], [report(), 2], [report(), 0],
    ["Connection failed", 1], ["", 0],
  ] as const) assert.throws(() => validateExactSn2Report(output, status, approval));
});
