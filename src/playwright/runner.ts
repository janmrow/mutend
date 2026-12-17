import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { baseChildEnv, resolveBrowsersPath } from "../execution/env.js";
import { runProcess } from "../execution/process.js";
import { MAX_CAPTURED_OUTPUT_BYTES, MAX_REPORTER_RESULT_BYTES, TIMEOUTS } from "../limits.js";
import { sanitizeText } from "../text.js";
import type { Classification, ReporterEvidence } from "./evidence.js";
import { classifyCell } from "../experiment/classify.js";

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface CellRunOutcome {
  classification: Classification;
  evidence: ReporterEvidence | null;
  processExitCode: number | null;
  diagnostic: string | null;
  durationMs: number;
}

function inconclusive(reasonCode: string, diagnostic: string | null = null): Classification {
  return { kind: "inconclusive", reasonCode, expected: null, received: null, fingerprint: null, diagnostic, targetColumn: null };
}

function tailDiagnostic(stdout: string, stderr: string): string | null {
  const combined = `${stderr}\n${stdout}`.trim();
  if (!combined) return null;
  return sanitizeText(combined.slice(-1200), 1200);
}

/**
 * Execute the selected test once in a prepared cell directory using the
 * consumer's locked Playwright runner and MutEnd's packaged reporter.
 */
export async function runCellPlaywright(options: {
  cellDir: string;
  cellHome: string;
  cellTmp: string;
  configFile: string;
  reporterPath: string;
  project: string;
  file: string;
  title: string;
  assertionLine: number;
  /** Locked @playwright/test version; the effective reporter version must match. */
  expectedPlaywrightVersion?: string;
  resultPath: string;
  abortSignal: AbortSignal;
}): Promise<CellRunOutcome> {
  const started = Date.now();
  const cliPath = join(options.cellDir, "node_modules", "@playwright", "test", "cli.js");
  if (!existsSync(cliPath)) {
    return {
      classification: inconclusive("infrastructure_failure", "The consumer Playwright CLI is missing after npm ci."),
      evidence: null,
      processExitCode: null,
      diagnostic: null,
      durationMs: Date.now() - started,
    };
  }
  await mkdir(dirname(options.resultPath), { recursive: true });
  await mkdir(options.cellHome, { recursive: true });
  await mkdir(options.cellTmp, { recursive: true });
  if (existsSync(options.resultPath)) {
    return {
      classification: inconclusive("evidence_inconsistent", "A stale reporter result already existed at the fresh result path."),
      evidence: null,
      processExitCode: null,
      diagnostic: null,
      durationMs: Date.now() - started,
    };
  }

  const attemptId = randomUUID();
  const env = baseChildEnv(options.cellHome, options.cellTmp);
  env["MUTEND_RESULT_PATH"] = options.resultPath;
  env["MUTEND_ATTEMPT_ID"] = attemptId;
  const browsersPath = resolveBrowsersPath();
  if (browsersPath) env["PLAYWRIGHT_BROWSERS_PATH"] = browsersPath;

  const args = [
    cliPath,
    "test",
    "--config",
    join(options.cellDir, options.configFile),
    "--project",
    options.project,
    "--workers=1",
    "--retries=0",
    "--repeat-each=1",
    "--forbid-only",
    "--update-snapshots=none",
    "--trace=off",
    "--no-deps",
    "--reporter",
    options.reporterPath,
    options.file,
    "-g",
    escapeRegExp(options.title),
  ];

  const proc = await runProcess({
    command: process.execPath,
    args,
    cwd: options.cellDir,
    env,
    timeoutMs: TIMEOUTS.testMs,
    maxOutputBytes: MAX_CAPTURED_OUTPUT_BYTES,
    abortSignal: options.abortSignal,
    trackDescendants: true,
  });
  const durationMs = Date.now() - started;
  const diagnostic = tailDiagnostic(proc.stdout, proc.stderr);

  let evidence: ReporterEvidence | null = null;
  if (existsSync(options.resultPath)) {
    try {
      const size = statSync(options.resultPath).size;
      if (size > MAX_REPORTER_RESULT_BYTES) {
        return { classification: inconclusive("evidence_malformed", "Reporter result exceeds the size bound."), evidence: null, processExitCode: proc.exitCode, diagnostic, durationMs };
      }
      const parsed = JSON.parse(await readFile(options.resultPath, "utf8")) as ReporterEvidence;
      if (typeof parsed !== "object" || parsed === null || parsed.attemptId !== attemptId || !Array.isArray(parsed.tests)) {
        return { classification: inconclusive("evidence_inconsistent", "Reporter result does not belong to this attempt."), evidence: null, processExitCode: proc.exitCode, diagnostic, durationMs };
      }
      evidence = parsed;
    } catch {
      return { classification: inconclusive("evidence_malformed", "Reporter result is not valid JSON."), evidence: null, processExitCode: proc.exitCode, diagnostic, durationMs };
    }
  }

  if (evidence === null) {
    if (proc.aborted) {
      return { classification: inconclusive("runner_interrupted", "Execution was interrupted."), evidence: null, processExitCode: proc.exitCode, diagnostic, durationMs };
    }
    if (proc.timedOut) {
      return { classification: inconclusive("execution_timeout", "The Playwright process exceeded the MutEnd time bound and was terminated."), evidence: null, processExitCode: proc.exitCode, diagnostic, durationMs };
    }
    if (/already in use|EADDRINUSE|address already/i.test(`${proc.stderr}\n${proc.stdout}`)) {
      return { classification: inconclusive("server_conflict", "The configured application port is already in use; MutEnd did not test an existing server."), evidence: null, processExitCode: proc.exitCode, diagnostic, durationMs };
    }
    if (proc.spawnError) {
      return { classification: inconclusive("infrastructure_failure", proc.spawnError), evidence: null, processExitCode: proc.exitCode, diagnostic, durationMs };
    }
    if (proc.signal) {
      return { classification: inconclusive("evidence_inconsistent", `The Playwright process terminated by signal ${proc.signal} without usable evidence.`), evidence: null, processExitCode: proc.exitCode, diagnostic, durationMs };
    }
    return { classification: inconclusive("evidence_missing", "The Playwright run ended without reporter evidence."), evidence: null, processExitCode: proc.exitCode, diagnostic, durationMs };
  }

  // Explicit process-result contract, applied before classification so
  // partial evidence can never override abnormal termination: timeout and
  // abort win first, then spawn errors and signal termination. A normal
  // completion is classified against the exact Playwright exit codes
  // (0 = passed, 1 = failed) inside classifyCell.
  if (proc.aborted) {
    return { classification: inconclusive("runner_interrupted", "Execution was interrupted."), evidence, processExitCode: proc.exitCode, diagnostic, durationMs };
  }
  if (proc.timedOut) {
    return { classification: inconclusive("execution_timeout", "The Playwright process exceeded the MutEnd time bound."), evidence, processExitCode: proc.exitCode, diagnostic, durationMs };
  }
  if (proc.spawnError) {
    return { classification: inconclusive("infrastructure_failure", proc.spawnError), evidence, processExitCode: proc.exitCode, diagnostic, durationMs };
  }
  if (proc.signal) {
    return { classification: inconclusive("evidence_inconsistent", `The Playwright process terminated by signal ${proc.signal}.`), evidence, processExitCode: proc.exitCode, diagnostic, durationMs };
  }
  const classification = classifyCell(
    evidence,
    {
      project: options.project,
      file: options.file,
      title: options.title,
      assertionLine: options.assertionLine,
      playwrightVersion: options.expectedPlaywrightVersion ?? null,
    },
    proc.exitCode,
  );
  return { classification, evidence, processExitCode: proc.exitCode, diagnostic, durationMs };
}
