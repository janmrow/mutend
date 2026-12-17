import type { ClassificationKind } from "../playwright/evidence.js";
import type { Activation, Observation } from "../protocol/types.js";
import { sanitizeText } from "../text.js";

export interface CellDecisionInput {
  cell: "A" | "B" | "C" | "D";
  kind: ClassificationKind;
  reasonCode: string | null;
  assertionLine: number | null;
  fingerprint: string | null;
  /** Bounded display excerpts, used only to explain confirmation disagreement. */
  expected?: string | null;
  received?: string | null;
  /** Source column of the executed target expect, when known. */
  targetColumn?: number | null;
}

function columnMismatch(a: CellDecisionInput, b: CellDecisionInput): boolean {
  return typeof a.targetColumn === "number" && typeof b.targetColumn === "number" && a.targetColumn !== b.targetColumn;
}

function pairColumnMismatch(
  cells: CellDecisionInput[],
  firstCell: "A" | "C",
  secondCell: "B" | "D",
): Comparison | null {
  const first = byCell(cells, firstCell);
  const second = byCell(cells, secondCell);
  if (!first || !second || !columnMismatch(first, second)) return null;
  const result = inconclusive(
    "ambiguous_failure",
    `Cell ${firstCell} executed the target assertion at column ${first.targetColumn}, but cell ${secondCell} executed a different expect at column ${second.targetColumn} on the same line; the declared line does not identify one assertion across the pair.`,
    "Put the target assertion on its own line (the only distinct expect on that line), then rerun.",
    cells,
  );
  // Neither mismatched pair differentially separated the implementations
  // at one identified assertion, whatever the individual cell kinds were.
  // (Both pairs are checked here: this early return fires on the original
  // pair before the candidate pair is otherwise evaluated.)
  const original = { a: byCell(cells, "A"), b: byCell(cells, "B") };
  if (original.a && original.b && columnMismatch(original.a, original.b)) result.activation.originalPair = "unverified";
  const candidate = { c: byCell(cells, "C"), d: byCell(cells, "D") };
  if (candidate.c && candidate.d && columnMismatch(candidate.c, candidate.d)) result.activation.candidatePair = "unverified";
  return result;
}

function outcomeLabel(cell: CellDecisionInput): string {
  if (cell.kind === "valid_pass") return "passed";
  if (cell.kind === "target_failure") return "failed_at_target";
  return cell.reasonCode ? `inconclusive (${cell.reasonCode})` : "inconclusive";
}

function valueDetail(cell: CellDecisionInput): string {
  const parts: string[] = [];
  if (cell.expected) parts.push(`expected ${sanitizeText(cell.expected, 80)}`);
  if (cell.received) parts.push(`received ${sanitizeText(cell.received, 80)}`);
  return parts.join(", ");
}

export interface Comparison {
  observation: Observation;
  reasonCode: string | null;
  message: string;
  nextAction: string | null;
  activation: { originalPair: Activation | null; candidatePair: Activation | null };
}

function byCell(cells: CellDecisionInput[], cell: string): CellDecisionInput | undefined {
  return cells.find((entry) => entry.cell === cell);
}

function inconclusive(reasonCode: string, message: string, nextAction: string | null, cells: CellDecisionInput[]): Comparison {
  const b = byCell(cells, "B");
  const d = byCell(cells, "D");
  return {
    observation: "inconclusive",
    reasonCode,
    message,
    nextAction,
    activation: {
      originalPair: b?.kind === "target_failure" ? "differential_observed" : b ? "unverified" : null,
      candidatePair: d?.kind === "target_failure" ? "differential_observed" : d?.kind === "valid_pass" ? "unverified" : null,
    },
  };
}

/**
 * Pure experiment decision rules over ordered cell classifications.
 * Sequence: A original/original, B mutated/original,
 * C original/candidate, D mutated/candidate.
 */
export function compareCells(
  cells: CellDecisionInput[],
  hasCandidate: boolean,
): Comparison {
  const a = byCell(cells, "A");
  if (!a) return inconclusive("missing_baseline", "Cell A (original code, original test) was not executed.", "Fix the execution setup and retry.", cells);
  if (a.kind === "target_failure") {
    return inconclusive("invalid_baseline", "Cell A failed at the target assertion against the original implementation; the baseline test does not pass on correct code.", "Fix the original test or the experiment selection, then rerun.", cells);
  }
  if (a.kind === "inconclusive") {
    return inconclusive(a.reasonCode ?? "invalid_baseline", `Cell A (original code, original test) is inconclusive (${a.reasonCode ?? "unknown"}); a valid baseline pass is required.`, "Fix the baseline failure, then rerun the experiment.", cells);
  }

  const b = byCell(cells, "B");
  if (!b) return inconclusive("missing_cell", "Cell B (mutated code, original test) was not executed.", "Fix the execution setup and retry.", cells);
  if (b.kind === "inconclusive") {
    return inconclusive(b.reasonCode ?? "inconclusive", `Cell B is inconclusive (${b.reasonCode ?? "unknown"}); an infrastructure or unrelated failure is not evidence of detection.`, "Inspect the cell diagnostic, fix the cause, then rerun.", cells);
  }
  const originalMismatch = pairColumnMismatch(cells, "A", "B");
  if (originalMismatch) return originalMismatch;
  if (b.kind === "target_failure") {
    return {
      observation: "detected_at_target",
      reasonCode: null,
      message: "The original test failed at the target assertion against the mutated implementation.",
      nextAction: "Review whether the mutation is a realistic defect before relying on this detection.",
      activation: { originalPair: "differential_observed", candidatePair: null },
    };
  }
  // B valid_pass
  if (!hasCandidate) {
    return {
      observation: "no_detection_observed",
      reasonCode: null,
      message: "The original test passed against the mutated implementation; no detection was observed for this single mutation.",
      nextAction: "Strengthen the assertion or distinguishing test data, or check whether the mutated path is exercised at all.",
      activation: { originalPair: "unverified", candidatePair: null },
    };
  }

  const c = byCell(cells, "C");
  if (!c) return inconclusive("missing_cell", "Cell C (original code, candidate test) was not executed.", "Fix the execution setup and retry.", cells);
  if (c.kind === "target_failure") {
    return inconclusive("candidate_baseline_failed", "Cell C (candidate test against original code) failed at the candidate assertion; the candidate does not pass on correct code.", "Fix the candidate test so it passes against the original implementation.", cells);
  }
  if (c.kind === "inconclusive") {
    return inconclusive(c.reasonCode ?? "inconclusive", `Cell C is inconclusive (${c.reasonCode ?? "unknown"}).`, "Fix the candidate or environment problem, then rerun.", cells);
  }

  const d = byCell(cells, "D");
  if (!d) return inconclusive("missing_cell", "Cell D (mutated code, candidate test) was not executed.", "Fix the execution setup and retry.", cells);
  if (d.kind === "inconclusive") {
    return inconclusive(d.reasonCode ?? "inconclusive", `Cell D is inconclusive (${d.reasonCode ?? "unknown"}).`, "Inspect the cell diagnostic, fix the cause, then rerun.", cells);
  }
  const candidateMismatch = pairColumnMismatch(cells, "C", "D");
  if (candidateMismatch) return candidateMismatch;
  if (d.kind === "target_failure") {
    return {
      observation: "improvement_observed",
      reasonCode: null,
      message: "The candidate test passes against the original implementation and fails at the candidate assertion against the mutated implementation.",
      nextAction: "Review the intended behavior before adopting the candidate as a permanent test change.",
      activation: { originalPair: "unverified", candidatePair: "differential_observed" },
    };
  }
  return {
    observation: "no_improvement_observed",
    reasonCode: null,
    message: "The candidate test also passed against the mutated implementation; no improvement was observed for this mutation.",
    nextAction: "Strengthen the candidate assertion or its distinguishing data and replay the same mutation.",
    activation: { originalPair: "unverified", candidatePair: "unverified" },
  };
}

export interface RunSignature {
  observation: Observation;
  cells: CellDecisionInput[];
}

/** Confirm-run consistency: logical outcomes, failure locations and fingerprints must agree. */
export function runsConsistent(first: RunSignature, second: RunSignature): { consistent: boolean; detail: string | null } {
  // Compare the common prefix first: when the confirmation run stopped
  // early (or ran longer), the first differing cell is the actionable
  // explanation, not merely the length difference.
  const common = Math.min(first.cells.length, second.cells.length);
  for (let i = 0; i < common; i++) {
    const a = first.cells[i];
    const b = second.cells[i];
    if (!a || !b) continue;
    if (a.cell !== b.cell || a.kind !== b.kind) {
      return { consistent: false, detail: `Cell ${a.cell} outcome differs: first run ${outcomeLabel(a)}, confirmation ${outcomeLabel(b)}.` };
    }
    if (a.kind === "target_failure") {
      if (a.assertionLine !== b.assertionLine) {
        return { consistent: false, detail: `Cell ${a.cell} failure location differs (first run line ${a.assertionLine}, confirmation line ${b.assertionLine}).` };
      }
      if (columnMismatch(a, b)) {
        return { consistent: false, detail: `Cell ${a.cell} target assertion column differs (first run column ${a.targetColumn}, confirmation column ${b.targetColumn}).` };
      }
      if (a.fingerprint !== null && b.fingerprint !== null && a.fingerprint !== b.fingerprint) {
        const firstValues = valueDetail(a);
        const secondValues = valueDetail(b);
        const values = firstValues || secondValues
          ? ` First run: ${firstValues || "no excerpt"}; confirmation: ${secondValues || "no excerpt"}.`
          : "";
        return { consistent: false, detail: `Cell ${a.cell} assertion fingerprint differs.${values}` };
      }
    }
  }
  if (first.cells.length !== second.cells.length) {
    return { consistent: false, detail: `Executed cell sequences have different lengths (first run ${first.cells.length} cells, confirmation ${second.cells.length} cells) with agreeing common cells.` };
  }
  if (first.observation !== second.observation) {
    return { consistent: false, detail: `Observations differ (${first.observation} vs ${second.observation}).` };
  }
  return { consistent: true, detail: null };
}

/** Planned cell letters for the experiment shape. */
export function plannedCells(hasCandidate: boolean): Array<"A" | "B" | "C" | "D"> {
  return hasCandidate ? ["A", "B", "C", "D"] : ["A", "B"];
}
