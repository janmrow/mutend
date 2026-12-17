import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyReport, maxTestExecutions, plannedSequenceStrings } from "../src/reporting/report.js";
import { renderText } from "../src/reporting/render.js";
import { validateReport } from "../src/protocol/validate.js";
import type { ExperimentV1 } from "../src/protocol/types.js";

const EXPERIMENT: ExperimentV1 = {
  version: 1,
  id: "demo",
  base: "0123456789abcdef0123456789abcdef01234567",
  intent: "i",
  oracle: "o",
  expectedChange: "c",
  build: null,
  test: { project: "chromium", file: "e2e/a.spec.ts", title: "t", assertionLine: 1 },
  mutation: { file: "src/a.js", before: "a", after: "b" },
  candidate: { before: "c", after: "d", assertionLine: 1 },
};

test("planned sequence and max executions reflect candidate and confirm", () => {
  assert.equal(maxTestExecutions(EXPERIMENT, false), 4);
  assert.equal(maxTestExecutions(EXPERIMENT, true), 8);
  const { candidate: _omit, ...twoCell } = EXPERIMENT;
  assert.equal(maxTestExecutions(twoCell, false), 2);
  assert.equal(maxTestExecutions(twoCell, true), 4);
  assert.ok(plannedSequenceStrings(EXPERIMENT, true).some((s) => s.includes("confirmation")));
  assert.ok(!plannedSequenceStrings(twoCell, false).some((s) => s.includes("candidate")));
});

test("text rendering shows cells, expected/received and sanitizes ANSI", () => {
  const report = emptyReport("run");
  report.id = "demo";
  report.status = "ok";
  report.exitCode = 0;
  report.observation = "improvement_observed";
  report.message = "done\u001B[31mred\u001B[0m";
  report.cells = [
    { cell: "A", production: "original", testKind: "original", outcome: "passed", reasonCode: null, assertionLine: 1, expected: null, received: null, fingerprint: null, diagnostic: null, durationMs: 1 },
    { cell: "B", production: "mutated", testKind: "original", outcome: "inconclusive", reasonCode: "build_failed", assertionLine: 1, expected: null, received: null, fingerprint: null, diagnostic: "Build script failed: syntax error near line 3", durationMs: 1 },
    { cell: "D", production: "mutated", testKind: "candidate", outcome: "failed_at_target", reasonCode: null, assertionLine: 1, expected: "\"8 EUR\"", received: "\"3 EUR\"", fingerprint: "f".repeat(64), diagnostic: null, durationMs: 1 },
  ];
  const text = renderText(report);
  assert.match(text, /FAIL at target/);
  assert.match(text, /INCONCLUSIVE \(build_failed\)/);
  assert.match(text, /Build script failed: syntax error near line 3/);
  assert.match(text, /Expected\s+"8 EUR"/);
  assert.ok(!text.includes("\u001B["), "rendered text must not contain ANSI escapes");
  assert.equal(validateReport(report), null);
});
