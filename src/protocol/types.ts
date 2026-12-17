export interface TestSelection {
  project: string;
  file: string;
  title: string;
  assertionLine: number;
}

export interface LiteralEdit {
  before: string;
  after: string;
}

export interface MutationEdit extends LiteralEdit {
  file: string;
}

export interface CandidateEdit extends LiteralEdit {
  assertionLine: number;
}

export interface ExperimentV1 {
  version: 1;
  id: string;
  base: string;
  intent: string;
  oracle: string;
  expectedChange: string;
  build: string | null;
  test: TestSelection;
  mutation: MutationEdit;
  candidate?: CandidateEdit;
}

export type CommandName = "check" | "run";
export type ReportStatus = "ok" | "error" | "inconclusive" | "interrupted";
export type Observation =
  | "detected_at_target"
  | "no_detection_observed"
  | "improvement_observed"
  | "no_improvement_observed"
  | "inconclusive";
export type CellOutcome = "passed" | "failed_at_target" | "inconclusive" | "not_run";
export type Activation = "unverified" | "differential_observed";

export interface EditPreview {
  file?: string;
  before: string;
  after: string;
  originalSha256: string;
  editedSha256: string;
}

export interface ReportCell {
  cell: "A" | "B" | "C" | "D";
  production: "original" | "mutated";
  testKind: "original" | "candidate";
  outcome: CellOutcome;
  reasonCode: string | null;
  assertionLine: number | null;
  expected: string | null;
  received: string | null;
  fingerprint: string | null;
  /** Bounded, sanitized per-cell explanation (stable reasonCode remains the machine contract). */
  diagnostic: string | null;
  durationMs: number | null;
}

export interface ReportV1 {
  version: 1;
  command: CommandName | null;
  id: string | null;
  status: ReportStatus;
  exitCode: number;
  reasonCode: string;
  message: string;
  nextAction: string | null;
  experimentDigest: string | null;
  base: string | null;
  resolvedBase: string | null;
  lockfileDigest: string | null;
  mutendVersion: string;
  nodeVersion: string;
  playwrightVersion: string | null;
  test: TestSelection | null;
  intent: string | null;
  oracle: string | null;
  expectedChange: string | null;
  preview: { mutation: Required<EditPreview>; candidate: (EditPreview & { assertionLine: number }) | null } | null;
  plannedSequence: string[];
  maxTestExecutions: number | null;
  warnings: string[];
  limitations: string[];
  cells: ReportCell[];
  observation: Observation | null;
  activation: { originalPair: Activation | null; candidatePair: Activation | null };
  repeatability: "not_checked" | "reproduced" | "inconsistent";
  semanticReviewRequired: boolean;
  cleanup: "ok" | "failed" | "not_needed";
  stage: string | null;
  durations: { totalMs: number; preparationMs: number | null };
}
