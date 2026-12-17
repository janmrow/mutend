import assert from "node:assert/strict";
import { test } from "node:test";
import { compareCells, runsConsistent, type CellDecisionInput } from "../src/experiment/compare.js";

function cell(
  letter: CellDecisionInput["cell"],
  kind: CellDecisionInput["kind"],
  reasonCode: string | null = null,
  fingerprint: string | null = null,
  expected: string | null = null,
  received: string | null = null,
  targetColumn: number | null = null,
): CellDecisionInput {
  return { cell: letter, kind, reasonCode, assertionLine: 7, fingerprint, expected, received, targetColumn };
}

test("A must validly pass, otherwise inconclusive", () => {
  assert.equal(compareCells([cell("A", "target_failure")], true).observation, "inconclusive");
  assert.equal(compareCells([cell("A", "target_failure")], true).reasonCode, "invalid_baseline");
  const infra = compareCells([cell("A", "inconclusive", "global_error")], false);
  assert.equal(infra.observation, "inconclusive");
  assert.equal(infra.reasonCode, "global_error");
});

test("B target failure stops with detection at target", () => {
  const result = compareCells([cell("A", "valid_pass"), cell("B", "target_failure", null, "fp1")], true);
  assert.equal(result.observation, "detected_at_target");
  assert.equal(result.activation.originalPair, "differential_observed");
  assert.equal(result.activation.candidatePair, null);
});

test("B inconclusive is never detection", () => {
  const result = compareCells([cell("A", "valid_pass"), cell("B", "inconclusive", "unrelated_failure")], false);
  assert.equal(result.observation, "inconclusive");
  assert.equal(result.reasonCode, "unrelated_failure");
});

test("two-cell survivor is no_detection_observed with unverified activation", () => {
  const result = compareCells([cell("A", "valid_pass"), cell("B", "valid_pass")], false);
  assert.equal(result.observation, "no_detection_observed");
  assert.equal(result.activation.originalPair, "unverified");
});

test("candidate baseline C must pass; failing candidate is inconclusive", () => {
  const cTarget = compareCells([cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "target_failure")], true);
  assert.equal(cTarget.observation, "inconclusive");
  assert.equal(cTarget.reasonCode, "candidate_baseline_failed");
  const cInfra = compareCells([cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "inconclusive", "test_timeout")], true);
  assert.equal(cInfra.reasonCode, "test_timeout");
});

test("D target failure after valid C is improvement_observed", () => {
  const result = compareCells(
    [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), cell("D", "target_failure", null, "fp")],
    true,
  );
  assert.equal(result.observation, "improvement_observed");
  assert.equal(result.activation.candidatePair, "differential_observed");
  assert.equal(result.activation.originalPair, "unverified");
});

test("D pass is no_improvement_observed; D inconclusive is inconclusive", () => {
  const pass = compareCells(
    [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), cell("D", "valid_pass")],
    true,
  );
  assert.equal(pass.observation, "no_improvement_observed");
  const infra = compareCells(
    [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), cell("D", "inconclusive", "build_failed")],
    true,
  );
  assert.equal(infra.observation, "inconclusive");
  assert.equal(infra.reasonCode, "build_failed");
});

test("confirmation consistency compares outcomes, locations and fingerprints", () => {
  const first = { observation: "improvement_observed" as const, cells: [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), cell("D", "target_failure", null, "fp-1")] };
  const same = { observation: "improvement_observed" as const, cells: [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), cell("D", "target_failure", null, "fp-1")] };
  assert.equal(runsConsistent(first, same).consistent, true);

  const differentFingerprint = { observation: "improvement_observed" as const, cells: [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), cell("D", "target_failure", null, "fp-2")] };
  assert.equal(runsConsistent(first, differentFingerprint).consistent, false);

  const differentOutcome = { observation: "no_improvement_observed" as const, cells: [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), cell("D", "valid_pass")] };
  assert.equal(runsConsistent(first, differentOutcome).consistent, false);

  const shorter = { observation: "improvement_observed" as const, cells: [cell("A", "valid_pass")] };
  assert.equal(runsConsistent(first, shorter).consistent, false);

  const differentLine = {
    observation: "improvement_observed" as const,
    cells: [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), { ...cell("D", "target_failure", null, "fp-1"), assertionLine: 9 }],
  };
  assert.equal(runsConsistent(first, differentLine).consistent, false);
});

test("REGRESSION: different target columns across a pair are ambiguous even when each cell saw one expect", () => {
  // Baseline executed the expect at column 16; the mutant executed a
  // different expect at column 50 on the same line (control-flow change).
  const detectedMismatch = compareCells([cell("A", "valid_pass", null, null, null, null, 16), cell("B", "target_failure", null, "fp", null, null, 50)], false);
  assert.equal(detectedMismatch.observation, "inconclusive");
  assert.equal(detectedMismatch.reasonCode, "ambiguous_failure");
  assert.equal(detectedMismatch.activation.originalPair, "unverified");

  const passMismatch = compareCells([cell("A", "valid_pass", null, null, null, null, 16), cell("B", "valid_pass", null, null, null, null, 50)], false);
  assert.equal(passMismatch.observation, "inconclusive");
  assert.equal(passMismatch.reasonCode, "ambiguous_failure");

  const candidateMismatch = compareCells([
    cell("A", "valid_pass", null, null, null, null, 16),
    cell("B", "valid_pass", null, null, null, null, 16),
    cell("C", "valid_pass", null, null, null, null, 20),
    cell("D", "target_failure", null, "fp", null, null, 44),
  ], true);
  assert.equal(candidateMismatch.observation, "inconclusive");
  assert.equal(candidateMismatch.reasonCode, "ambiguous_failure");
  assert.equal(candidateMismatch.activation.candidatePair, "unverified");

  // Same column across the pair stays conclusive.
  const matching = compareCells([cell("A", "valid_pass", null, null, null, null, 16), cell("B", "target_failure", null, "fp", null, null, 16)], false);
  assert.equal(matching.observation, "detected_at_target");

  // Both pairs mismatched: neither pair may claim differential activation.
  const bothMismatch = compareCells([
    cell("A", "valid_pass", null, null, null, null, 16),
    cell("B", "valid_pass", null, null, null, null, 50),
    cell("C", "valid_pass", null, null, null, null, 20),
    cell("D", "target_failure", null, "fp", null, null, 44),
  ], true);
  assert.equal(bothMismatch.observation, "inconclusive");
  assert.equal(bothMismatch.activation.originalPair, "unverified");
  assert.equal(bothMismatch.activation.candidatePair, "unverified");
});

test("confirmation disagreement explains the differing cell and values concisely", () => {
  const first = {
    observation: "improvement_observed" as const,
    cells: [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), cell("D", "target_failure", null, "fp-1", '"/checkout"', '"/cart"')],
  };
  const passedInstead = {
    observation: "no_improvement_observed" as const,
    cells: [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), cell("D", "valid_pass")],
  };
  const outcomeDetail = runsConsistent(first, passedInstead);
  assert.equal(outcomeDetail.consistent, false);
  assert.match(outcomeDetail.detail ?? "", /Cell D outcome differs: first run failed_at_target, confirmation passed\./);

  const differentValues = {
    observation: "improvement_observed" as const,
    cells: [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass"), cell("D", "target_failure", null, "fp-2", '"/checkout"', '"/login"')],
  };
  const fingerprintDetail = runsConsistent(first, differentValues);
  assert.equal(fingerprintDetail.consistent, false);
  assert.match(fingerprintDetail.detail ?? "", /Cell D assertion fingerprint differs\./);
  assert.match(fingerprintDetail.detail ?? "", /First run: expected "\/checkout", received "\/cart"/);
  assert.match(fingerprintDetail.detail ?? "", /confirmation: expected "\/checkout", received "\/login"/);

  // Early-stop length mismatch: the first differing cell in the common
  // prefix is named, not just the length difference.
  const stoppedEarly = {
    observation: "detected_at_target" as const,
    cells: [cell("A", "valid_pass"), cell("B", "target_failure", null, "fp")],
  };
  const lengthDetail = runsConsistent(first, stoppedEarly);
  assert.equal(lengthDetail.consistent, false);
  assert.match(lengthDetail.detail ?? "", /Cell B outcome differs: first run passed, confirmation failed_at_target\./);

  const prefixAgreeing = {
    observation: "improvement_observed" as const,
    cells: [cell("A", "valid_pass"), cell("B", "valid_pass"), cell("C", "valid_pass")],
  };
  const lengthOnly = runsConsistent(first, prefixAgreeing);
  assert.match(lengthOnly.detail ?? "", /different lengths \(first run 4 cells, confirmation 3 cells\)/);
});
