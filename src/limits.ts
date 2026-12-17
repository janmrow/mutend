/** Bounded sizes and durations. Documented in docs/execution.md. */

export const MAX_EXPERIMENT_BYTES = 256 * 1024;
export const MAX_EDITED_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_SNAPSHOT_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_SNAPSHOT_TOTAL_BYTES = 1024 * 1024 * 1024;
export const MAX_SNAPSHOT_FILES = 100_000;
export const MAX_REPORTER_RESULT_BYTES = 4 * 1024 * 1024;
export const MAX_CAPTURED_OUTPUT_BYTES = 2 * 1024 * 1024;

function envMs(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** Duration defaults (ms). Operators may override within bounds via environment. */
export const TIMEOUTS = {
  gitMs: 60_000,
  prepareMs: envMs("MUTEND_PREPARE_TIMEOUT_MS", 600_000, 10_000, 1_800_000),
  buildMs: envMs("MUTEND_BUILD_TIMEOUT_MS", 300_000, 5_000, 1_800_000),
  testMs: envMs("MUTEND_TEST_TIMEOUT_MS", 180_000, 5_000, 1_800_000),
  killGraceMs: 5_000,
};

export const LIMITATIONS_RUN = [
  "MutEnd is intended for trusted local projects; temporary copies are not a security sandbox.",
  "Bounded assertion excerpts may contain sensitive project data; review reports before sharing.",
  "A conclusive result describes only the selected test and the single declared mutation.",
  "Semantic review by a human remains required before adopting a candidate test change.",
  "A line on which several distinct expect assertions execute cannot be attributed to one assertion in v1 and is reported inconclusive.",
];
