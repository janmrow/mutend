import { MUTEND_VERSION } from "../version.js";
import type { ExperimentV1, ReportV1 } from "../protocol/types.js";

export function emptyReport(command: ReportV1["command"]): ReportV1 {
  return {
    version: 1,
    command,
    id: null,
    status: "error",
    exitCode: 1,
    reasonCode: "internal_error",
    message: "",
    nextAction: null,
    experimentDigest: null,
    base: null,
    resolvedBase: null,
    lockfileDigest: null,
    mutendVersion: MUTEND_VERSION,
    nodeVersion: process.version.startsWith("v") ? process.version.slice(1) : process.version,
    playwrightVersion: null,
    test: null,
    intent: null,
    oracle: null,
    expectedChange: null,
    preview: null,
    plannedSequence: [],
    maxTestExecutions: null,
    warnings: [],
    limitations: [],
    cells: [],
    observation: null,
    activation: { originalPair: null, candidatePair: null },
    repeatability: "not_checked",
    semanticReviewRequired: true,
    cleanup: "not_needed",
    stage: null,
    durations: { totalMs: 0, preparationMs: null },
  };
}

export function fillFromExperiment(report: ReportV1, experiment: ExperimentV1): void {
  report.id = experiment.id;
  report.base = experiment.base;
  report.test = { ...experiment.test };
  report.intent = experiment.intent;
  report.oracle = experiment.oracle;
  report.expectedChange = experiment.expectedChange;
}

export function plannedSequenceStrings(experiment: ExperimentV1, confirm: boolean): string[] {
  const sequence = [
    "prepare pinned snapshot",
    "install dependencies (npm ci --ignore-scripts)",
    "A original code / original test",
    "B mutated code / original test",
  ];
  if (experiment.candidate) {
    sequence.push("C original code / candidate test", "D mutated code / candidate test");
  }
  if (confirm) sequence.push("repeat applicable sequence once (independent confirmation)");
  return sequence;
}

export function maxTestExecutions(experiment: ExperimentV1, confirm: boolean): number {
  const base = experiment.candidate ? 4 : 2;
  return confirm ? base * 2 : base;
}
