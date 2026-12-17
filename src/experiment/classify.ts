import { createHash } from "node:crypto";
import { normalizeForFingerprint, sanitizeText, stripAnsi } from "../text.js";
import type { CellTarget, Classification, EvidenceStep, ReporterEvidence } from "../playwright/evidence.js";

function inconclusive(reasonCode: string, diagnostic: string | null = null): Classification {
  return { kind: "inconclusive", reasonCode, expected: null, received: null, fingerprint: null, diagnostic };
}

function firstLine(text: string): string {
  const line = text.split("\n").find((entry) => entry.trim().length > 0) ?? "";
  return sanitizeText(line.trim(), 300);
}

function parseExpectedReceived(message: string): { expected: string | null; received: string | null } {
  const clean = stripAnsi(message);
  let expected: string | null = null;
  let received: string | null = null;
  for (const rawLine of clean.split("\n")) {
    const line = rawLine.trim();
    if (expected === null) {
      const match = /^Expected(?: substring)?\s*:\s*(.*)$/.exec(line);
      if (match?.[1] !== undefined && match[1].length > 0) expected = sanitizeText(match[1], 512);
    }
    if (received === null) {
      const match = /^Received(?: array)?\s*:\s*(.*)$/.exec(line);
      if (match?.[1] !== undefined && match[1].length > 0) received = sanitizeText(match[1], 512);
    }
  }
  return { expected, received };
}

function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

function atTarget(step: EvidenceStep, target: CellTarget): boolean {
  return step.file === target.file && step.line === target.assertionLine;
}

/**
 * Classify one executed cell from structured reporter evidence plus the runner
 * process exit code. Pure: no I/O. Conservative by design — anything ambiguous
 * is inconclusive, never a pass or a detection.
 */
export function classifyCell(evidence: ReporterEvidence, target: CellTarget, processExitCode: number | null): Classification {
  // Effective server configuration must be fail-closed. Playwright does not
  // expose top-level webServer arrays in FullConfig, so hidden servers are
  // detected by comparing config-file occurrences with visible servers.
  const visibleServers = evidence.config.webServers ?? [];
  const occurrences = evidence.config.webServerOccurrences;
  if (occurrences !== null && occurrences > visibleServers.length) {
    return inconclusive(
      "unsupported_server_config",
      "The Playwright configuration declares webServer entries that are not visible in reporter evidence (for example a top-level webServer array), so server reuse and loopback binding cannot be verified.",
    );
  }
  for (const server of visibleServers) {
    if (server.scope !== "top" && server.scope !== `project:${target.project}`) continue;
    if (server.reuseExistingServer === true) {
      return inconclusive("server_reuse", "The Playwright configuration allows reusing an existing server (reuseExistingServer).");
    }
    if (server.url === null) {
      return inconclusive("unsupported_server", "A webServer entry has no verifiable loopback URL (port-only entries are not supported).");
    }
    if (!isLoopbackUrl(server.url)) {
      return inconclusive("unsupported_server", `The webServer URL "${server.url}" is not a loopback address.`);
    }
  }
  const selected = evidence.tests.filter((test) => test.project === target.project && test.file === target.file);
  if (evidence.tests.length !== selected.length) {
    return inconclusive("wrong_selection", "The runner discovered tests outside the selected project or file.");
  }
  if (selected.length === 0) {
    return inconclusive("missing_test", "No test matched the selected project, file and title.");
  }
  if (selected.length > 1) {
    return inconclusive("multiple_tests", `${selected.length} tests matched the selection; exactly one is required.`);
  }
  const test = selected[0];
  if (!test) return inconclusive("missing_test");
  const leafTitle = test.titlePath[test.titlePath.length - 1] ?? test.title;
  if (test.title !== target.title || leafTitle !== target.title) {
    return inconclusive("wrong_selection", `Runner matched "${test.title}" instead of "${target.title}".`);
  }
  if (test.expectedStatus !== "passed") {
    return inconclusive("expected_status_not_passed", `Expected status is "${test.expectedStatus}" (skipped, fixme or expected-failure tests cannot prove anything).`);
  }
  if (test.results.length !== 1) {
    return inconclusive("disallowed_retry", `The test was executed ${test.results.length} times; exactly one attempt is required.`);
  }
  const result = test.results[0];
  if (!result) return inconclusive("evidence_inconsistent");
  if (result.retry !== 0) {
    return inconclusive("disallowed_retry", `Attempt retry index is ${result.retry}.`);
  }
  // Selection/identity problems above are more specific than a global error
  // (e.g. Playwright reports "no tests found" as a global error). Once the
  // intended test is identified, any global error competes with its outcome.
  if (evidence.globalErrors.length > 0) {
    return inconclusive("global_error", firstLine(evidence.globalErrors[0]?.message ?? ""));
  }
  if (result.status === "skipped") {
    return inconclusive("test_skipped", "The test was skipped at runtime.");
  }
  if (result.status === "timedOut") {
    return inconclusive("test_timeout", "The test timed out.");
  }
  if (result.status === "interrupted") {
    return inconclusive("runner_interrupted", "The test was interrupted.");
  }
  if (result.status !== "passed" && result.status !== "failed") {
    return inconclusive("evidence_inconsistent", `Unknown result status "${result.status}".`);
  }

  const hookErrors = result.steps.filter(
    (step) => (step.category === "hook" || step.category === "fixture") && step.errorMessage !== null,
  );
  if (hookErrors.length > 0) {
    return inconclusive("hook_failure", firstLine(hookErrors[0]?.errorMessage ?? ""));
  }
  const failedExpects = result.steps.filter((step) => step.category === "expect" && step.errorMessage !== null);
  const targetSteps = result.steps.filter((step) => step.category === "expect" && atTarget(step, target));
  const targetFailures = failedExpects.filter((step) => atTarget(step, target));

  if (result.status === "passed") {
    if (processExitCode !== 0 || evidence.runnerStatus !== "passed") {
      return inconclusive("evidence_inconsistent", "Test passed but the runner did not complete successfully.");
    }
    if (result.errors.length > 0) {
      return inconclusive("evidence_inconsistent", "Test passed but recorded errors.");
    }
    if (failedExpects.length > 0) {
      return inconclusive("evidence_inconsistent", "Test passed but a failed expect step was recorded.");
    }
    const successfulTargetSteps = targetSteps.filter((step) => step.errorMessage === null);
    if (successfulTargetSteps.length === 0) {
      return inconclusive("missing_target_assertion", `No successful expect executed at ${target.file}:${target.assertionLine}.`);
    }
    return { kind: "valid_pass", reasonCode: null, expected: null, received: null, fingerprint: null, diagnostic: null };
  }

  // result.status === "failed"
  if (processExitCode === 0 || evidence.runnerStatus !== "failed") {
    return inconclusive("evidence_inconsistent", "Test failed but the runner reported success.");
  }
  if (result.errors.length === 0) {
    return inconclusive("evidence_inconsistent", "Test failed without a recorded test error.");
  }
  if (targetFailures.length === 0) {
    return inconclusive(
      "unrelated_failure",
      firstLine(result.errors[0]?.message ?? ""),
    );
  }
  if (failedExpects.length !== 1 || targetFailures.length !== 1) {
    return inconclusive("ambiguous_failure", "Multiple expects failed; the failure cannot be attributed to the target assertion alone.");
  }
  if (result.errors.length !== 1) {
    return inconclusive("ambiguous_failure", "The test recorded multiple errors; attribution to the target assertion is ambiguous.");
  }
  const error = result.errors[0];
  if (!error || error.file !== target.file || error.line !== target.assertionLine) {
    return inconclusive("ambiguous_failure", "The recorded test error is not located at the target assertion.");
  }
  const message = targetFailures[0]?.errorMessage ?? error.message;
  const { expected, received } = parseExpectedReceived(message);
  const fingerprintSource = [
    target.title,
    String(target.assertionLine),
    normalizeForFingerprint(message),
  ].join("\n");
  const fingerprint = createHash("sha256").update(fingerprintSource).digest("hex");
  return {
    kind: "target_failure",
    reasonCode: null,
    expected,
    received,
    fingerprint,
    diagnostic: firstLine(message),
  };
}
