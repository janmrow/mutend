import { createHash } from "node:crypto";
import { normalizeForFingerprint, sanitizeText, stripAnsi } from "../text.js";
import type { CellTarget, Classification, EvidenceStep, ReporterEvidence } from "../playwright/evidence.js";

function inconclusive(reasonCode: string, diagnostic: string | null = null): Classification {
  return { kind: "inconclusive", reasonCode, expected: null, received: null, fingerprint: null, diagnostic, targetColumn: null };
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

/** Distinct source columns among expect steps at the target line (nulls ignored for older evidence). */
function distinctTargetColumns(steps: EvidenceStep[], target: CellTarget): number[] {
  const columns = new Set<number>();
  for (const step of steps) {
    if (step.category !== "expect" || !atTarget(step, target)) continue;
    if (typeof step.column === "number") columns.add(step.column);
  }
  return [...columns];
}

/**
 * Do the failed expect step and the recorded test error describe the same
 * failure? Real Playwright evidence carries the identical message (and
 * identical location, including column) in both places for a genuine
 * expect failure. A caught expect followed by a different throw on the
 * same line matches neither.
 */
function messagesCorrespond(step: EvidenceStep, errorMessage: string, errorTruncated: boolean, errorDigest: string | null): boolean {
  if ((step.errorMessageTruncated || errorTruncated) && step.errorMessageDigest && errorDigest) {
    return step.errorMessageDigest === errorDigest;
  }
  return stripAnsi(step.errorMessage ?? "").trim() === stripAnsi(errorMessage).trim();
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
  if (target.playwrightVersion && evidence.config.playwrightVersion !== target.playwrightVersion) {
    return inconclusive(
      "playwright_version_mismatch",
      `The effective Playwright reporter version "${evidence.config.playwrightVersion ?? "unknown"}" does not match the locked version "${target.playwrightVersion}".`,
    );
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
  // Material reporter truncation: omitted steps/errors could contain a
  // competing failure or the target assertion itself, so no outcome from
  // this evidence can be trusted. (Bounded message text is handled
  // separately via digests; presentation excerpts never feed attribution.)
  if (result.stepsTruncated || result.errorsTruncated || evidence.globalErrorsTruncated) {
    return inconclusive(
      "evidence_incomplete",
      "Reporter evidence was truncated (step or error bound reached); omitted evidence could change attribution or classification.",
    );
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
    if (distinctTargetColumns(result.steps, target).length > 1) {
      return inconclusive("ambiguous_failure", "Multiple distinct expect assertions executed on the target line; the line alone does not identify which assertion is the target in v1.");
    }
    if (targetSteps.some((step) => typeof step.column !== "number")) {
      return inconclusive("ambiguous_failure", "An expect step at the target line carries no source column in reporter evidence, so its assertion identity cannot be verified.");
    }
    const successfulTargetSteps = targetSteps.filter((step) => step.errorMessage === null);
    if (successfulTargetSteps.length === 0) {
      return inconclusive("missing_target_assertion", `No successful expect executed at ${target.file}:${target.assertionLine}.`);
    }
    return {
      kind: "valid_pass", reasonCode: null, expected: null, received: null, fingerprint: null, diagnostic: null,
      targetColumn: distinctTargetColumns(result.steps, target)[0] ?? null,
    };
  }

  // result.status === "failed"
  // Supported process contract: Playwright exits 1 for a failed run and 0
  // for a passed run (130 when interrupted). Null (signal/spawn failure),
  // 0, and any other code never demonstrate detection.
  if (processExitCode !== 1 || evidence.runnerStatus !== "failed") {
    return inconclusive(
      "evidence_inconsistent",
      `Test failed but the runner did not complete with the expected Playwright failure exit code 1 (exit ${processExitCode ?? "null"}, runner status "${evidence.runnerStatus}").`,
    );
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
  if (distinctTargetColumns(result.steps, target).length > 1) {
    return inconclusive("ambiguous_failure", "Multiple distinct expect assertions executed on the target line; the line alone does not identify which assertion failed in v1.");
  }
  const failedStep = targetFailures[0];
  if (!failedStep) return inconclusive("unrelated_failure");
  if (typeof failedStep.column !== "number" || typeof error.column !== "number") {
    return inconclusive("ambiguous_failure", "The failed expect or the recorded test error carries no source column in reporter evidence, so their correspondence cannot be verified.");
  }
  if (targetSteps.some((step) => typeof step.column !== "number")) {
    return inconclusive("ambiguous_failure", "An expect step at the target line carries no source column in reporter evidence, so its assertion identity cannot be verified.");
  }
  if (failedStep.column !== error.column) {
    return inconclusive(
      "ambiguous_failure",
      `The recorded test error at ${target.file}:${target.assertionLine}:${error.column} does not correspond to the failed expect at ${target.file}:${target.assertionLine}:${failedStep.column}.`,
    );
  }
  if (!messagesCorrespond(failedStep, error.message, error.truncated === true, error.messageDigest ?? null)) {
    return inconclusive("ambiguous_failure", "The recorded test error does not correspond to the failed expect at the target assertion (a caught assertion followed by a different error cannot be attributed).");
  }
  if (failedStep.errorMessageTruncated && !failedStep.errorMessageDigest) {
    return inconclusive("evidence_incomplete", "The failed expect message was truncated without a completeness digest; confirmation evidence is insufficient.");
  }
  const message = failedStep.errorMessage ?? error.message;
  const { expected, received } = parseExpectedReceived(message);
  const fingerprintSource = [
    target.title,
    String(target.assertionLine),
    normalizeForFingerprint(message),
    failedStep.errorMessageDigest ?? "",
  ].join("\n");
  const fingerprint = createHash("sha256").update(fingerprintSource).digest("hex");
  return {
    kind: "target_failure",
    reasonCode: null,
    expected,
    received,
    fingerprint,
    diagnostic: firstLine(message),
    targetColumn: failedStep.column ?? null,
  };
}
