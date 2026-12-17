import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { classifyCell } from "../src/experiment/classify.js";
import type { CellTarget, EvidenceError, EvidenceStep, ReporterEvidence } from "../src/playwright/evidence.js";

const TARGET: CellTarget = { project: "chromium", file: "e2e/slots.spec.ts", title: "shows the price", assertionLine: 7 };

function stepColumn(line: number): number {
  return 100 + line;
}

function expectStep(line: number, errorMessage: string | null = null, column: number = stepColumn(line)): EvidenceStep {
  return {
    category: "expect", title: "expect", file: "e2e/slots.spec.ts", line, column,
    errorMessage, errorMessageTruncated: false, errorMessageDigest: null,
  };
}

function evidenceError(message: string, file: string | null, line: number | null, column: number | null = null): EvidenceError {
  return { message, file, line, column, truncated: false, messageDigest: null };
}

function passEvidence(steps: EvidenceStep[] = [expectStep(7)]): ReporterEvidence {
  return {
    attemptId: "attempt-1",
    runnerStatus: "passed",
    globalErrors: [],
    globalErrorsTruncated: false,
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
      results: [{ status: "passed", retry: 0, durationMs: 10, errors: [], steps, stepsTruncated: false, errorsTruncated: false }],
    }],
  };
}

function failEvidence(message: string, steps: EvidenceStep[], errors = [evidenceError(message, "e2e/slots.spec.ts", 7, stepColumn(7))]): ReporterEvidence {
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
  const pass = classifyCell(passEvidence(), TARGET, 0);
  assert.equal(pass.kind, "valid_pass");
  assert.equal(pass.targetColumn, stepColumn(7));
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
  assert.equal(result.targetColumn, stepColumn(7));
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
  const ev = failEvidence(message, [expectStep(4, message)], [evidenceError(message, "e2e/slots.spec.ts", 4, stepColumn(4))]);
  const result = classifyCell(ev, TARGET, 1);
  assert.equal(result.kind, "inconclusive");
  assert.equal(result.reasonCode, "unrelated_failure");
});

test("REGRESSION GUARD: any non-zero exit alone is NOT detection (plain throw)", () => {
  const ev = failEvidence("Error: boom", [], [evidenceError("Error: boom", "e2e/slots.spec.ts", 7, stepColumn(7))]);
  const result = classifyCell(ev, TARGET, 1);
  assert.equal(result.kind, "inconclusive");
  assert.equal(result.reasonCode, "unrelated_failure");
});

test("hook failure competing with a target failure is inconclusive", () => {
  const ev = failEvidence(FAIL_MESSAGE, [
    expectStep(7, FAIL_MESSAGE),
    { category: "hook", title: "beforeEach", file: "e2e/slots.spec.ts", line: 2, column: null, errorMessage: "Error: hook broke", errorMessageTruncated: false, errorMessageDigest: null },
  ]);
  assert.equal(classifyCell(ev, TARGET, 1).reasonCode, "hook_failure");
});

test("multiple failed expects (soft assertions) are ambiguous, not detection", () => {
  const ev = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE), expectStep(9, "other")], [
    evidenceError(FAIL_MESSAGE, "e2e/slots.spec.ts", 7, stepColumn(7)),
    evidenceError("other", "e2e/slots.spec.ts", 9, stepColumn(9)),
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
  global.globalErrors = [evidenceError("Error: worker crashed", null, null)];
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
  withGlobal.globalErrors = [evidenceError("Error: worker crashed", null, null)];
  assert.equal(classifyCell(withGlobal, TARGET, 1).reasonCode, "global_error");

  const mislocated = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)], [
    evidenceError(FAIL_MESSAGE, "e2e/slots.spec.ts", 9, stepColumn(9)),
  ]);
  assert.equal(classifyCell(mislocated, TARGET, 1).reasonCode, "ambiguous_failure");

  const fixture = failEvidence(FAIL_MESSAGE, [
    expectStep(7, FAIL_MESSAGE),
    { category: "fixture", title: "storageState", file: "e2e/slots.spec.ts", line: 3, column: null, errorMessage: "Error: fixture failed", errorMessageTruncated: false, errorMessageDigest: null },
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

function fingerprintOf(message: string): string | null {
  return classifyCell(failEvidence(message, [expectStep(7, message)]), TARGET, 1).fingerprint;
}

test("REGRESSION: different routes/URLs are different failures, not reproduced", () => {
  const cart = fingerprintOf('Error: expect(received).toBe(expected)\n\nExpected: "/checkout"\nReceived: "/cart"');
  const login = fingerprintOf('Error: expect(received).toBe(expected)\n\nExpected: "/checkout"\nReceived: "/login"');
  assert.ok(cart && login);
  assert.notEqual(cart, login);

  const checkoutUrl = fingerprintOf('Error: expect(locator).toHaveURL(expected)\n\nExpected: "http://127.0.0.1:4173/checkout"\nReceived: "http://127.0.0.1:4173/cart"');
  const otherUrl = fingerprintOf('Error: expect(locator).toHaveURL(expected)\n\nExpected: "http://127.0.0.1:4173/checkout"\nReceived: "http://127.0.0.1:4173/login"');
  assert.notEqual(checkoutUrl, otherUrl);

  const endpointA = fingerprintOf('Error: expect(received).toBe(expected)\n\nExpected: "/api/v1/orders/42"\nReceived: "/api/v1/orders/43"');
  const endpointB = fingerprintOf('Error: expect(received).toBe(expected)\n\nExpected: "/api/v1/orders/42"\nReceived: "/api/v1/orders/44"');
  assert.notEqual(endpointA, endpointB);

  // Application routes merely containing "/mutend-" are data, not workspace noise.
  const mutendRouteA = fingerprintOf('Error: expect(received).toBe(expected)\n\nExpected: "/mutend-dashboard/orders/1"\nReceived: "/mutend-dashboard/orders/1"');
  const mutendRouteB = fingerprintOf('Error: expect(received).toBe(expected)\n\nExpected: "/mutend-dashboard/orders/1"\nReceived: "/mutend-dashboard/orders/2"');
  assert.notEqual(mutendRouteA, mutendRouteB);
  const mutendUrlA = fingerprintOf('Error: expect(locator).toHaveURL(expected)\n\nExpected: "http://127.0.0.1:4173/mutend-orders/42"\nReceived: "http://127.0.0.1:4173/mutend-orders/42"');
  const mutendUrlB = fingerprintOf('Error: expect(locator).toHaveURL(expected)\n\nExpected: "http://127.0.0.1:4173/mutend-orders/42"\nReceived: "http://127.0.0.1:4173/mutend-orders/43"');
  assert.notEqual(mutendUrlA, mutendUrlB);
});

test("REGRESSION: meaningful whitespace differences change the fingerprint", () => {
  const oneSpace = fingerprintOf('Error: expect(received).toBe(expected)\n\nExpected: "a b"\nReceived: "a b"');
  const twoSpaces = fingerprintOf('Error: expect(received).toBe(expected)\n\nExpected: "a  b"\nReceived: "a b"');
  assert.notEqual(oneSpace, twoSpaces);
  const tabbed = fingerprintOf('Error: expect(received).toBe(expected)\n\nExpected: "a\tb"\nReceived: "a b"');
  assert.notEqual(oneSpace, tabbed);
});

test("equivalent failures in different temporary cell directories fingerprint identically", () => {
  const base = 'Error: expect(received).toBe(expected)\n\nExpected: "/checkout"\nReceived: "/cart"';
  const first = fingerprintOf(`${base}\n    at Object.<anonymous> (/tmp/mutend-aaaaaa/cell-B-1/e2e/slots.spec.ts:7:19)`);
  const confirm = fingerprintOf(`${base}\n    at Object.<anonymous> (/tmp/opencode/mutend-zzzzzz/cell-B-confirm-2/e2e/slots.spec.ts:7:19)`);
  assert.equal(first, confirm);
  const bareFirst = fingerprintOf(`${base}\nmissing file /tmp/mutend-aaaaaa/cell-B-1/data.json`);
  const bareConfirm = fingerprintOf(`${base}\nmissing file /tmp/mutend-zzzzzz/cell-B-confirm-2/data.json`);
  assert.equal(bareFirst, bareConfirm);
});

test("fingerprint distinguishes failures differing only past the 512-char display excerpt", () => {
  const pad = "x".repeat(600);
  const a = fingerprintOf(`Error: expect(received).toBe(expected)\n\nExpected: "${pad}-A"\nReceived: "1"`);
  const b = fingerprintOf(`Error: expect(received).toBe(expected)\n\nExpected: "${pad}-B"\nReceived: "1"`);
  assert.ok(a && b);
  assert.notEqual(a, b);
});

test("reporter-truncated messages use their completeness digest for confirmation", () => {
  const longMessage = `Error: expect(received).toBe(expected)\n\nExpected: "${"a".repeat(2000)}A"\nReceived: "1"`;
  const truncatedStep = (digest: string | null): EvidenceStep => ({
    ...expectStep(7, longMessage.slice(0, 1500)),
    errorMessageTruncated: true,
    errorMessageDigest: digest,
  });
  const truncatedError = (digest: string | null) => ({
    ...evidenceError(longMessage.slice(0, 1500), "e2e/slots.spec.ts", 7, stepColumn(7)),
    truncated: true,
    messageDigest: digest,
  });
  const first = classifyCell(failEvidence(longMessage.slice(0, 1500), [truncatedStep("d".repeat(64))], [truncatedError("d".repeat(64))]), TARGET, 1);
  assert.equal(first.kind, "target_failure");
  const differentTail = classifyCell(failEvidence(longMessage.slice(0, 1500), [truncatedStep("e".repeat(64))], [truncatedError("e".repeat(64))]), TARGET, 1);
  assert.equal(differentTail.kind, "target_failure");
  assert.notEqual(first.fingerprint, differentTail.fingerprint);
  const noDigest = classifyCell(failEvidence(longMessage.slice(0, 1500), [truncatedStep(null)], [truncatedError(null)]), TARGET, 1);
  assert.equal(noDigest.kind, "inconclusive");
  assert.equal(noDigest.reasonCode, "evidence_incomplete");
});

test("REGRESSION: truncated digests are over normalized text, so equivalent cell paths digest identically", () => {
  // Mirror the reporter's digest: SHA-256 of the fingerprint-normalized complete message.
  const reporterDigest = (full: string): string => createHash("sha256")
    .update(full.replace(/\r\n?/g, "\n").replace(/\S+\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts):\d+:\d+/g, "<location>").replace(/[^\s"'()<>]*\/mutend-[A-Za-z0-9]{6}\/cell-[^\s"'()<>]*/g, "<path>").trim())
    .digest("hex");
  const prefix = `Error: expect(received).toBe(expected)\n\nExpected: "${"a".repeat(1600)}"\nReceived: "/cart"\nlog: `;
  const fullA = `${prefix}/tmp/mutend-aaaaaa/cell-B-1/data.json`;
  const fullB = `${prefix}/tmp/mutend-zzzzzz/cell-B-confirm-2/data.json`;
  const fullC = `${prefix}totally-different-tail-value`;
  assert.ok(fullA.length > 1500);
  const truncated = (full: string, digest: string) => failEvidence(
    full.slice(0, 1500),
    [{ ...expectStep(7, full.slice(0, 1500)), errorMessageTruncated: true, errorMessageDigest: digest }],
    [{ ...evidenceError(full.slice(0, 1500), "e2e/slots.spec.ts", 7, stepColumn(7)), truncated: true, messageDigest: digest }],
  );
  const a = classifyCell(truncated(fullA, reporterDigest(fullA)), TARGET, 1);
  const b = classifyCell(truncated(fullB, reporterDigest(fullB)), TARGET, 1);
  const c = classifyCell(truncated(fullC, reporterDigest(fullC)), TARGET, 1);
  assert.equal(a.kind, "target_failure");
  assert.equal(a.fingerprint, b.fingerprint, "equivalent failures in different cells must confirm as reproduced");
  assert.notEqual(a.fingerprint, c.fingerprint, "meaningfully different tails must not confirm as reproduced");
});

test("material reporter truncation (steps/errors) is inconclusive, never a pass or detection", () => {
  const passTruncated = passEvidence();
  passTruncated.tests[0]!.results[0]!.stepsTruncated = true;
  assert.equal(classifyCell(passTruncated, TARGET, 0).reasonCode, "evidence_incomplete");

  const failTruncated = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)]);
  failTruncated.tests[0]!.results[0]!.errorsTruncated = true;
  assert.equal(classifyCell(failTruncated, TARGET, 1).reasonCode, "evidence_incomplete");

  const globalTruncated = passEvidence();
  globalTruncated.globalErrorsTruncated = true;
  assert.equal(classifyCell(globalTruncated, TARGET, 0).reasonCode, "evidence_incomplete");
});

test("REGRESSION: caught expect followed by a different same-line error is not attribution", () => {
  const expectMessage = 'Error: expect(received).toBe(expected)\n\nExpected: false\nReceived: true';
  // Real reporter evidence for: try { expect(...); } catch { throw new Error("unrelated") }
  // Failed expect at column 25, thrown error at column 54, same line.
  const byColumn = failEvidence(expectMessage, [expectStep(7, expectMessage, 25)], [
    evidenceError("Error: unrelated transport error", "e2e/slots.spec.ts", 7, 54),
  ]);
  const result = classifyCell(byColumn, TARGET, 1);
  assert.equal(result.kind, "inconclusive");
  assert.equal(result.reasonCode, "ambiguous_failure");

  // Same column but a different final error message is equally unattributable.
  const byMessage = failEvidence(expectMessage, [expectStep(7, expectMessage, 25)], [
    evidenceError("Error: unrelated transport error", "e2e/slots.spec.ts", 7, 25),
  ]);
  assert.equal(classifyCell(byMessage, TARGET, 1).reasonCode, "ambiguous_failure");
});

test("REGRESSION: multiple distinct expects on the target line are ambiguous", () => {
  const secondMessage = 'Error: expect(received).toBe(expected)\n\nExpected: 456\nReceived: 123';
  // Baseline executed only the first expect (column 16); the mutated run
  // also executed the second (column 50) which failed and produced the error.
  const ev = failEvidence(secondMessage, [expectStep(7, null, 16), expectStep(7, secondMessage, 50)], [
    evidenceError(secondMessage, "e2e/slots.spec.ts", 7, 50),
  ]);
  const result = classifyCell(ev, TARGET, 1);
  assert.equal(result.kind, "inconclusive");
  assert.equal(result.reasonCode, "ambiguous_failure");

  // A pass executing two distinct same-line expects is likewise ambiguous in v1.
  const passBoth = passEvidence([expectStep(7, null, 16), expectStep(7, null, 50)]);
  assert.equal(classifyCell(passBoth, TARGET, 0).reasonCode, "ambiguous_failure");

  // The same expect executed repeatedly (e.g. in a loop) keeps one column and stays attributable.
  const loopPass = passEvidence([expectStep(7, null, 16), expectStep(7, null, 16)]);
  assert.equal(classifyCell(loopPass, TARGET, 0).kind, "valid_pass");
});

test("REGRESSION: abnormal process termination never demonstrates detection", () => {
  const ev = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)]);
  for (const code of [null, 0, 2, 99, 130, 143] as Array<number | null>) {
    const result = classifyCell(structuredClone(ev), TARGET, code);
    assert.equal(result.kind, "inconclusive", `exit ${code}`);
    assert.equal(result.reasonCode, "evidence_inconsistent", `exit ${code}`);
  }
  assert.equal(classifyCell(structuredClone(ev), TARGET, 1).kind, "target_failure");
  assert.equal(classifyCell(passEvidence(), TARGET, null).reasonCode, "evidence_inconsistent");
});

test("effective reporter version must match the locked version", () => {
  const versionedTarget: CellTarget = { ...TARGET, playwrightVersion: "1.66.0" };
  const mismatch = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)]);
  mismatch.config.playwrightVersion = "1.55.0";
  assert.equal(classifyCell(mismatch, versionedTarget, 1).reasonCode, "playwright_version_mismatch");

  const matching = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)]);
  assert.equal(classifyCell(matching, versionedTarget, 1).kind, "target_failure");

  const unknown = passEvidence();
  unknown.config.playwrightVersion = null;
  assert.equal(classifyCell(unknown, versionedTarget, 0).reasonCode, "playwright_version_mismatch");
});

test("expect evidence without a source column cannot be attributed", () => {
  const passNoColumn = passEvidence([{ ...expectStep(7), column: null }]);
  assert.equal(classifyCell(passNoColumn, TARGET, 0).reasonCode, "ambiguous_failure");

  const failNoStepColumn = failEvidence(FAIL_MESSAGE, [{ ...expectStep(7, FAIL_MESSAGE), column: null }]);
  assert.equal(classifyCell(failNoStepColumn, TARGET, 1).reasonCode, "ambiguous_failure");

  const failNoErrorColumn = failEvidence(FAIL_MESSAGE, [expectStep(7, FAIL_MESSAGE)], [
    evidenceError(FAIL_MESSAGE, "e2e/slots.spec.ts", 7, null),
  ]);
  assert.equal(classifyCell(failNoErrorColumn, TARGET, 1).reasonCode, "ambiguous_failure");

  // Mixed numeric/null columns at the target line are likewise unattributable.
  const passMixed = passEvidence([{ ...expectStep(7), column: null }, expectStep(7)]);
  assert.equal(classifyCell(passMixed, TARGET, 0).reasonCode, "ambiguous_failure");
  const failMixed = failEvidence(FAIL_MESSAGE, [{ ...expectStep(7), column: null }, expectStep(7, FAIL_MESSAGE)]);
  assert.equal(classifyCell(failMixed, TARGET, 1).reasonCode, "ambiguous_failure");
});

test("legitimate locator and custom-message failures remain attributable", () => {
  const locatorMessage = 'Error: expect(locator).toHaveText(expected) failed\n\nLocator: getByTestId(\'x\')\nExpected: "goodbye"\nReceived: "hello"\nTimeout: 1000ms\n\nCall log:\n  - waiting for getByTestId(\'x\')';
  const locator = classifyCell(failEvidence(locatorMessage, [expectStep(7, locatorMessage, 39)], [
    evidenceError(locatorMessage, "e2e/slots.spec.ts", 7, 39),
  ]), TARGET, 1);
  assert.equal(locator.kind, "target_failure");
  assert.equal(locator.expected, '"goodbye"');
  assert.equal(locator.received, '"hello"');

  const customMessage = 'Error: price mismatch here\n\nExpected: 8\nReceived: 3';
  const custom = classifyCell(failEvidence(customMessage, [expectStep(7, customMessage, 36)], [
    evidenceError(customMessage, "e2e/slots.spec.ts", 7, 36),
  ]), TARGET, 1);
  assert.equal(custom.kind, "target_failure");
});
