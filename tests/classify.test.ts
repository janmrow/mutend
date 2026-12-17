import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyCell } from "../src/experiment/classify.js";
import type { CellTarget, EvidenceStep, ReporterEvidence } from "../src/playwright/evidence.js";

const TARGET: CellTarget = { project: "chromium", file: "e2e/slots.spec.ts", title: "shows the price", assertionLine: 7 };

function expectStep(line: number, errorMessage: string | null = null): EvidenceStep {
  return { category: "expect", title: "expect", file: "e2e/slots.spec.ts", line, errorMessage };
}

function passEvidence(steps: EvidenceStep[] = [expectStep(7)]): ReporterEvidence {
  return {
    attemptId: "attempt-1",
    runnerStatus: "passed",
    globalErrors: [],
    config: { playwrightVersion: "1.66.0", workers: "1", forbidOnly: true, updateSnapshots: "none", webServers: [], webServerOccurrences: 0 },
    tests: [{
      project: "chromium",
      file: "e2e/slots.spec.ts",
      title: "shows the price",
      titlePath: ["shows the price"],
      locationLine: 3,
      expectedStatus: "passed",
      outcome: "expected",
      retries: 0,
      results: [{ status: "passed", retry: 0, durationMs: 10, errors: [], steps }],
    }],
  };
}

function failEvidence(message: string, steps: EvidenceStep[], errors = [{ message, file: "e2e/slots.spec.ts", line: 7 }]): ReporterEvidence {
  const ev = passEvidence(steps);
  ev.runnerStatus = "failed";
  const t = ev.tests[0];
  assert.ok(t);
  t.outcome = "unexpected";
  const r = t.results[0];
  assert.ok(r);
  r.status = "failed";
  r.errors = errors;
  return ev;
}

const FAIL_MESSAGE = "Error: expect(received).toBe(expected)\n\nExpected: \"8 EUR\"\nReceived: \"3 EUR\"";

test("valid pass requires a successful expect at the declared line", () => {
  assert.equal(classifyCell(passEvidence(), TARGET, 0).kind, "valid_pass");
  // Conditional early return: test passed but the declared assertion never executed.
  const noTarget = classifyCell(passEvidence([expectStep(5)]), TARGET, 0);
  assert.equal(noTarget.kind, "inconclusive");
  assert.equal(noTarget.reasonCode, "missing_target_assertion");
  const noSteps = classifyCell(passEvidence([]), TARGET, 0);
  assert.equal(noSteps.reasonCode, "missing_target_assertion");
});

test("target failure yields expected/received and a stable fingerprint", () => {
  const ev = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)]);
  const result = classifyCell(ev, TARGET, 1);
  assert.equal(result.kind, "target_failure");
  assert.equal(result.expected, "\"8 EUR\"");
  assert.equal(result.received, "\"3 EUR\"");
  assert.ok(result.fingerprint);
  // Same evidence in a different directory with ANSI noise fingerprints identically.
  const noisy = failEvidence(`\u001B[31m${FAIL_MESSAGE}\u001B[39m`, [expectStep(7, `\u001B[31m${FAIL_MESSAGE}`)]);
  noisy.tests[0]!.results[0]!.errors[0]!.message = FAIL_MESSAGE;
  assert.equal(classifyCell(noisy, TARGET, 1).fingerprint, result.fingerprint);
});

test("REGRESSION GUARD: a failure at another line is NOT detection", () => {
  const message = "Error: expect(received).toBe(expected)\n\nExpected: 1\nReceived: 99";
  const ev = failEvidence(message, [expectStep(4, message)], [{ message, file: "e2e/slots.spec.ts", line: 4 }]);
  const result = classifyCell(ev, TARGET, 1);
  assert.equal(result.kind, "inconclusive");
  assert.equal(result.reasonCode, "unrelated_failure");
});

test("REGRESSION GUARD: any non-zero exit alone is NOT detection (plain throw)", () => {
  const ev = failEvidence("Error: boom", [], [{ message: "Error: boom", file: "e2e/slots.spec.ts", line: 7 }]);
  const result = classifyCell(ev, TARGET, 1);
  assert.equal(result.kind, "inconclusive");
  assert.equal(result.reasonCode, "unrelated_failure");
});

test("hook failure competing with a target failure is inconclusive", () => {
  const ev = failEvidence(FAIL_MESSAGE, [
    expectStep(7, FAIL_MESSAGE),
    { category: "hook", title: "beforeEach", file: "e2e/slots.spec.ts", line: 2, errorMessage: "Error: hook broke" },
  ]);
  assert.equal(classifyCell(ev, TARGET, 1).reasonCode, "hook_failure");
});

test("multiple failed expects (soft assertions) are ambiguous, not detection", () => {
  const ev = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE), expectStep(9, "other")], [
    { message: FAIL_MESSAGE, file: "e2e/slots.spec.ts", line: 7 },
    { message: "other", file: "e2e/slots.spec.ts", line: 9 },
  ]);
  assert.equal(classifyCell(ev, TARGET, 1).reasonCode, "ambiguous_failure");
});

test("test-level timeout is inconclusive even if an expect error is present", () => {
  const ev = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)]);
  ev.tests[0]!.results[0]!.status = "timedOut";
  const result = classifyCell(ev, TARGET, 1);
  assert.equal(result.kind, "inconclusive");
  assert.equal(result.reasonCode, "test_timeout");
});

test("skipped, fixme and expected-failure tests cannot be valid passes", () => {
  const skipped = passEvidence([]);
  skipped.tests[0]!.expectedStatus = "skipped";
  skipped.tests[0]!.results[0]!.status = "skipped";
  assert.equal(classifyCell(skipped, TARGET, 0).reasonCode, "expected_status_not_passed");

  const runtimeSkipped = passEvidence([]);
  runtimeSkipped.tests[0]!.results[0]!.status = "skipped";
  assert.equal(classifyCell(runtimeSkipped, TARGET, 0).reasonCode, "test_skipped");

  const expectedFail = passEvidence([expectStep(7)]);
  expectedFail.tests[0]!.expectedStatus = "failed";
  assert.equal(classifyCell(expectedFail, TARGET, 0).reasonCode, "expected_status_not_passed");
});

test("wrong selection: missing, multiple, wrong project/file/title", () => {
  const missing = passEvidence();
  missing.tests = [];
  assert.equal(classifyCell(missing, TARGET, 0).reasonCode, "missing_test");

  const multiple = passEvidence();
  multiple.tests.push(structuredClone(multiple.tests[0]!));
  assert.equal(classifyCell(multiple, TARGET, 0).reasonCode, "multiple_tests");

  const wrongProject = passEvidence();
  wrongProject.tests[0]!.project = "firefox";
  assert.equal(classifyCell(wrongProject, TARGET, 0).reasonCode, "wrong_selection");

  const wrongTitle = passEvidence();
  wrongTitle.tests[0]!.title = "another test";
  wrongTitle.tests[0]!.titlePath = ["another test"];
  assert.equal(classifyCell(wrongTitle, TARGET, 0).reasonCode, "wrong_selection");

  const extraTest = passEvidence();
  extraTest.tests.push({ ...structuredClone(extraTest.tests[0]!), project: "webkit" });
  assert.equal(classifyCell(extraTest, TARGET, 0).reasonCode, "wrong_selection");
});

test("retries and repeat executions are inconclusive", () => {
  const ev = passEvidence();
  const r = ev.tests[0]!.results[0]!;
  ev.tests[0]!.results.push({ ...r, retry: 1 });
  assert.equal(classifyCell(ev, TARGET, 0).reasonCode, "disallowed_retry");
});

test("global errors, server reuse and non-loopback servers fail closed", () => {
  const global = passEvidence();
  global.globalErrors = [{ message: "Error: worker crashed", file: null, line: null }];
  assert.equal(classifyCell(global, TARGET, 0).reasonCode, "global_error");

  const reuse = passEvidence();
  reuse.config.webServers = [{ scope: "top", url: "http://127.0.0.1:4173/", port: null, reuseExistingServer: true }];
  reuse.config.webServerOccurrences = 1;
  assert.equal(classifyCell(reuse, TARGET, 0).reasonCode, "server_reuse");

  const remote = passEvidence();
  remote.config.webServers = [{ scope: "top", url: "http://192.168.1.10:4173/", port: null, reuseExistingServer: false }];
  remote.config.webServerOccurrences = 1;
  assert.equal(classifyCell(remote, TARGET, 0).reasonCode, "unsupported_server");

  const loopbackWithCiDefaults = passEvidence();
  loopbackWithCiDefaults.config.webServers = [{ scope: "top", url: "http://localhost:4173/", port: null, reuseExistingServer: null }];
  loopbackWithCiDefaults.config.webServerOccurrences = 1;
  assert.equal(classifyCell(loopbackWithCiDefaults, TARGET, 0).kind, "valid_pass");
});

test("hidden top-level webServer arrays and port-only servers fail closed", () => {
  // Top-level array: config file mentions webServer once, reporter sees none.
  const hidden = passEvidence();
  hidden.config.webServerOccurrences = 1;
  assert.equal(classifyCell(hidden, TARGET, 0).reasonCode, "unsupported_server_config");

  const portOnly = passEvidence();
  portOnly.config.webServers = [{ scope: "project:chromium", url: null, port: 4173, reuseExistingServer: false }];
  portOnly.config.webServerOccurrences = 1;
  assert.equal(classifyCell(portOnly, TARGET, 0).reasonCode, "unsupported_server");

  const projectReuse = passEvidence();
  projectReuse.config.webServers = [{ scope: "project:chromium", url: "http://127.0.0.1:4173/", port: null, reuseExistingServer: true }];
  projectReuse.config.webServerOccurrences = 1;
  assert.equal(classifyCell(projectReuse, TARGET, 0).reasonCode, "server_reuse");

  // A different project's server settings do not block the selected project.
  const otherProject = passEvidence();
  otherProject.config.webServers = [{ scope: "project:webkit", url: "http://192.168.1.10:4173/", port: null, reuseExistingServer: true }];
  otherProject.config.webServerOccurrences = 1;
  assert.equal(classifyCell(otherProject, TARGET, 0).kind, "valid_pass");
});

test("competing failures veto detection: global error, mislocated error, fixture error, zero errors", () => {
  const withGlobal = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)]);
  withGlobal.globalErrors = [{ message: "Error: worker crashed", file: null, line: null }];
  assert.equal(classifyCell(withGlobal, TARGET, 1).reasonCode, "global_error");

  const mislocated = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)], [
    { message: FAIL_MESSAGE, file: "e2e/slots.spec.ts", line: 9 },
  ]);
  assert.equal(classifyCell(mislocated, TARGET, 1).reasonCode, "ambiguous_failure");

  const fixture = failEvidence(FAIL_MESSAGE, [
    expectStep(7, FAIL_MESSAGE),
    { category: "fixture", title: "storageState", file: "e2e/slots.spec.ts", line: 3, errorMessage: "Error: fixture failed" },
  ]);
  assert.equal(classifyCell(fixture, TARGET, 1).reasonCode, "hook_failure");

  const noErrors = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)], []);
  assert.equal(classifyCell(noErrors, TARGET, 1).reasonCode, "evidence_inconsistent");
});

test("contradictory process/runner statuses are inconclusive", () => {
  assert.equal(classifyCell(passEvidence(), TARGET, 1).reasonCode, "evidence_inconsistent");
  const failedButRunnerPassed = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)]);
  failedButRunnerPassed.runnerStatus = "passed";
  assert.equal(classifyCell(failedButRunnerPassed, TARGET, 1).reasonCode, "evidence_inconsistent");
});

test("passed test with a failed expect step recorded is inconsistent", () => {
  const ev = passEvidence([expectStep(7), expectStep(8, "Error: soft failure")]);
  assert.equal(classifyCell(ev, TARGET, 0).reasonCode, "evidence_inconsistent");
});
