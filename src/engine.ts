import { cp, chmod, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { MutendError, fail } from "./errors.js";
import { compareCells, plannedCells, runsConsistent, type CellDecisionInput } from "./experiment/compare.js";
import { preflight } from "./experiment/preflight.js";
import { baseChildEnv } from "./execution/env.js";
import { runProcess } from "./execution/process.js";
import { resolveRepo, sha256Hex, verifyIntegrity, materialize, type TrackedFileState } from "./execution/snapshot.js";
import { LIMITATIONS_RUN, TIMEOUTS } from "./limits.js";
import { parseExperiment } from "./protocol/validate.js";
import type { CommandName, ExperimentV1, ReportCell, ReportV1 } from "./protocol/types.js";
import { runCellPlaywright } from "./playwright/runner.js";
import { emptyReport, fillFromExperiment, maxTestExecutions, plannedSequenceStrings } from "./reporting/report.js";
import { sanitizeText } from "./text.js";

const REPORTER_PATH = fileURLToPath(new URL("./playwright/reporter.js", import.meta.url));

class Interrupted extends Error {
  readonly exitCode: number;
  constructor(exitCode: number) {
    super("Interrupted");
    this.exitCode = exitCode;
  }
}

/**
 * Copy the prepared project into a fresh experiment cell.
 *
 * `verbatimSymlinks: true` preserves npm's relative `.bin` symlinks as
 * written, so `node_modules/.bin/playwright` resolves to the copy inside
 * this cell. Without it, Node 24 resolves relative links against the
 * source and copied binaries escape back into the shared preparation
 * directory, breaking cell isolation.
 */
export async function copyPreparedTree(sourceDir: string, cellDir: string): Promise<void> {
  await cp(sourceDir, cellDir, { recursive: true, dereference: false, verbatimSymlinks: true });
}

/**
 * Return a description when an npm-generated binary in `node_modules/.bin`
 * resolves outside `cellDir`; otherwise null. Ordinary `npm ci` binaries
 * are relative links inside the cell. A merely broken link whose target
 * stays inside the cell does not affect isolation (and any test that
 * needs it fails on its own), so it is not reported; a broken link that
 * lexically escapes is.
 */
export async function findEscapingBinLink(cellDir: string): Promise<string | null> {
  const binDir = join(cellDir, "node_modules", ".bin");
  let entries;
  try {
    entries = await readdir(binDir, { withFileTypes: true });
  } catch {
    return null;
  }
  let cellReal: string;
  try {
    cellReal = await realpath(cellDir);
  } catch {
    return "The experiment cell directory could not be resolved.";
  }
  const cellAbsolute = resolve(cellDir);
  for (const entry of entries) {
    if (!entry.isSymbolicLink()) continue;
    const linkPath = join(binDir, entry.name);
    let targetReal: string;
    try {
      targetReal = await realpath(linkPath);
    } catch {
      // Broken link: fall back to its lexical destination.
      try {
        const lexical = resolve(binDir, await readlink(linkPath));
        if (lexical !== cellAbsolute && !lexical.startsWith(cellAbsolute + sep)) {
          return `Dependency binary "node_modules/.bin/${entry.name}" resolves outside the experiment cell, so the copy is not isolated.`;
        }
      } catch {
        return `Dependency binary "node_modules/.bin/${entry.name}" could not be inspected in the experiment cell.`;
      }
      continue;
    }
    if (targetReal !== cellReal && !targetReal.startsWith(cellReal + sep)) {
      return `Dependency binary "node_modules/.bin/${entry.name}" resolves outside the experiment cell, so the copy is not isolated.`;
    }
  }
  return null;
}

export interface EngineOptions {
  command: CommandName;
  repoDir: string;
  experimentBytes: Buffer;
  confirm: boolean;
  abortSignal: AbortSignal;
}

interface SequenceResult {
  decisions: CellDecisionInput[];
  cells: ReportCell[];
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const reason = signal.reason;
  throw new Interrupted(reason === "SIGTERM" ? 143 : 130);
}

async function makeWorkspace(repoRoot: string): Promise<string> {
  const candidates = [tmpdir(), "/tmp/opencode", dirname(repoRoot)];
  for (const candidate of candidates) {
    const resolved = resolve(candidate);
    if (resolved === repoRoot || resolved.startsWith(repoRoot + sep)) continue;
    if (!existsSync(resolved)) continue;
    try {
      const dir = await mkdtemp(join(resolved, "mutend-"));
      try {
        await chmod(dir, 0o700);
      } catch (error) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
      return dir;
    } catch {
      // Candidate exists but is not writable/usable; try the next fallback
      // instead of failing the whole run on the first candidate.
      continue;
    }
  }
  return fail("preparation", "workspace_unavailable", "No writable temporary directory outside the consumer repository is available.");
}

function cellLine(cell: "A" | "B" | "C" | "D", experiment: ExperimentV1): { production: "original" | "mutated"; testKind: "original" | "candidate"; assertionLine: number } {
  switch (cell) {
    case "A": return { production: "original", testKind: "original", assertionLine: experiment.test.assertionLine };
    case "B": return { production: "mutated", testKind: "original", assertionLine: experiment.test.assertionLine };
    case "C": return { production: "original", testKind: "candidate", assertionLine: experiment.candidate?.assertionLine ?? experiment.test.assertionLine };
    case "D": return { production: "mutated", testKind: "candidate", assertionLine: experiment.candidate?.assertionLine ?? experiment.test.assertionLine };
  }
}

async function runEngineInternal(options: EngineOptions): Promise<{ report: ReportV1; exitCode: number }> {
  const started = Date.now();
  const report = emptyReport(options.command);
  let workspace: string | null = null;
  let cleanupFailed = false;

  // Cleanup failure invalidates an otherwise successful observation: a
  // leftover cell could contaminate later work, so its result must never
  // be presented as a trustworthy conclusive outcome.
  const invalidateOnCleanupFailure = (): void => {
    if (!cleanupFailed || report.status !== "ok") return;
    report.status = "error";
    report.exitCode = 1;
    report.reasonCode = "cleanup_failed";
    if (report.observation !== null) report.observation = "inconclusive";
    report.message = "Temporary execution directories could not be removed completely.";
    report.nextAction = "Remove the leftover mutend-* temporary directory manually, then rerun.";
  };

  const finalize = (): { report: ReportV1; exitCode: number } => {
    report.durations.totalMs = Date.now() - started;
    if (workspace !== null) {
      report.cleanup = cleanupFailed ? "failed" : "ok";
    }
    invalidateOnCleanupFailure();
    return { report, exitCode: report.exitCode };
  };

  try {
    const parsed = parseExperiment(options.experimentBytes);
    const experiment = parsed.experiment;
    report.experimentDigest = parsed.digest;
    fillFromExperiment(report, experiment);

    const pf = await preflight(options.repoDir, experiment, options.abortSignal);
    report.resolvedBase = pf.repo.head;
    report.lockfileDigest = pf.lockfileDigest;
    report.playwrightVersion = pf.playwrightVersion;
    report.preview = pf.preview;
    report.plannedSequence = plannedSequenceStrings(experiment, options.command === "run" && options.confirm);
    report.maxTestExecutions = maxTestExecutions(experiment, options.command === "run" && options.confirm);
    report.warnings = [
      `Local uncommitted changes in ${pf.repo.root} are excluded; only commit ${pf.repo.head.slice(0, 12)}… is used.`,
    ];

    if (options.command === "check") {
      throwIfAborted(options.abortSignal);
      report.status = "ok";
      report.exitCode = 0;
      report.reasonCode = "preflight_ok";
      report.stage = "preflight";
      report.message = "Preflight passed. No consumer code was executed; runtime test discovery and browser availability were not verified.";
      report.nextAction = "Run the experiment with `mutend run`, or inspect the preview above.";
      report.limitations = [
        "Preflight is structural only: it does not prove the declared assertion executes at runtime.",
        "MutEnd is intended for trusted local projects; temporary copies are not a security sandbox.",
      ];
      return finalize();
    }

    throwIfAborted(options.abortSignal);
    workspace = await makeWorkspace(pf.repo.root);
    const preparationStarted = Date.now();
    const preparedDir = join(workspace, "prepared");
    await mkdir(preparedDir, { recursive: true });
    const preparedState = await materialize(pf.repo.root, pf.entries, preparedDir, options.abortSignal);

    // Dependency preparation: once per invocation, no lifecycle scripts, no user npm config.
    const homePrepare = join(workspace, "home-prepare");
    const tmpPrepare = join(workspace, "tmp-prepare");
    const cacheDir = process.env["MUTEND_NPM_CACHE_DIR"] ? resolve(process.env["MUTEND_NPM_CACHE_DIR"]) : join(workspace, "npm-cache");
    await mkdir(homePrepare, { recursive: true });
    await mkdir(tmpPrepare, { recursive: true });
    await mkdir(cacheDir, { recursive: true });
    const emptyUserconfig = join(workspace, "empty.npmrc");
    await writeFile(emptyUserconfig, "", { encoding: "utf8" });
    const prepareEnv = baseChildEnv(homePrepare, tmpPrepare);
    prepareEnv["npm_config_cache"] = cacheDir;
    prepareEnv["npm_config_userconfig"] = emptyUserconfig;
    const ci = await runProcess({
      command: "npm",
      args: ["ci", "--include=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--cache", cacheDir, "--userconfig", emptyUserconfig],
      cwd: preparedDir,
      env: prepareEnv,
      timeoutMs: TIMEOUTS.prepareMs,
      abortSignal: options.abortSignal,
    });
    throwIfAborted(options.abortSignal);
    if (ci.spawnError || ci.timedOut || ci.exitCode !== 0) {
      const detail = sanitizeText((ci.stderr || ci.stdout).trim().split("\n").slice(0, 3).join(" "), 400);
      fail(
        "preparation",
        ci.timedOut ? "preparation_timeout" : "dependency_preparation_failed",
        `Dependency preparation (npm ci) failed${ci.exitCode !== null ? ` with exit ${ci.exitCode}` : ""}: ${detail}`,
        "Check network/registry access and the committed lockfile, then rerun. Browsers are never downloaded automatically; install Chromium for the locked Playwright version separately.",
      );
    }
    await verifyIntegrity(preparedDir, preparedState, "After dependency preparation");
    // Provenance: what npm ci actually installed must be the locked runner.
    // (package-lock.json is the single supported lockfile; a tracked
    // npm-shrinkwrap.json is rejected at preflight because npm would let
    // it override the lockfile.)
    let installedPlaywrightVersion: string | null = null;
    try {
      const manifest = JSON.parse(await readFile(join(preparedDir, "node_modules", "@playwright", "test", "package.json"), "utf8")) as { version?: unknown };
      installedPlaywrightVersion = typeof manifest.version === "string" ? manifest.version : null;
    } catch {
      installedPlaywrightVersion = null;
    }
    if (installedPlaywrightVersion !== pf.playwrightVersion) {
      fail(
        "preparation",
        "playwright_version_mismatch",
        `Installed @playwright/test version "${installedPlaywrightVersion ?? "missing"}" does not match the locked version "${pf.playwrightVersion}".`,
        "Check the committed package-lock.json and rerun; MutEnd never reports a conclusive result with contradictory runner-version evidence.",
      );
    }
    report.durations.preparationMs = Date.now() - preparationStarted;
    report.limitations = [...LIMITATIONS_RUN];

    let cellCounter = 0;
    const executeCell = async (cell: "A" | "B" | "C" | "D", runSuffix: string): Promise<{ decision: CellDecisionInput; reportCell: ReportCell }> => {
      throwIfAborted(options.abortSignal);
      const shape = cellLine(cell, experiment);
      cellCounter += 1;
      const name = `cell-${cell}${runSuffix}-${cellCounter}`;
      const cellDir = join(workspace as string, name);
      const cellHome = join(workspace as string, `${name}-home`);
      const cellTmp = join(workspace as string, `${name}-tmp`);
      const startedCell = Date.now();
      await copyPreparedTree(preparedDir, cellDir);

      const expected = new Map<string, TrackedFileState>(preparedState);
      const drift = async (reasonCode: string, message: string): Promise<{ decision: CellDecisionInput; reportCell: ReportCell }> => {
        await rm(cellDir, { recursive: true, force: true }).catch(() => { cleanupFailed = true; });
        const diagnostic = sanitizeText(message, 512);
        return {
          decision: { cell, kind: "inconclusive", reasonCode, assertionLine: shape.assertionLine, fingerprint: null },
          reportCell: {
            cell, production: shape.production, testKind: shape.testKind, outcome: "inconclusive",
            reasonCode, assertionLine: shape.assertionLine, expected: null, received: null, fingerprint: null,
            diagnostic,
            durationMs: Date.now() - startedCell,
          },
        };
      };

      const escapingBin = await findEscapingBinLink(cellDir);
      if (escapingBin !== null) {
        return drift("dependency_isolation_failed", escapingBin);
      }

      // Apply the declared edits and verify the resulting bytes exactly.
      const applyEdit = async (relativePath: string, editedText: string): Promise<boolean> => {
        const target = join(cellDir, relativePath);
        const wantHash = expected.get(relativePath)?.sha256;
        try {
          const current = await readFile(target);
          if (sha256Hex(current) !== wantHash) return false;
        } catch {
          return false;
        }
        const bytes = Buffer.from(editedText, "utf8");
        await writeFile(target, bytes);
        expected.set(relativePath, { sha256: sha256Hex(bytes), mode: expected.get(relativePath)?.mode ?? "100644" });
        return true;
      };

      if (shape.production === "mutated") {
        if (!(await applyEdit(experiment.mutation.file, pf.mutationEditedText))) {
          return drift("source_drift", `Mutation target diverged before execution in cell ${cell}.`);
        }
      }
      if (shape.testKind === "candidate") {
        if (!pf.testCandidateText || !(await applyEdit(experiment.test.file, pf.testCandidateText))) {
          return drift("source_drift", `Candidate target diverged before execution in cell ${cell}.`);
        }
      }
      try {
        await verifyIntegrity(cellDir, expected, `Before execution in cell ${cell}`);
      } catch (error) {
        if (error instanceof MutendError) return drift(error.reasonCode, error.message);
        throw error;
      }

      // Optional declared build, per cell, without implicit lifecycle scripts.
      if (experiment.build !== null) {
        await mkdir(cellHome, { recursive: true });
        await mkdir(cellTmp, { recursive: true });
        const build = await runProcess({
          command: "npm",
          args: ["run", experiment.build, "--ignore-scripts"],
          cwd: cellDir,
          env: baseChildEnv(cellHome, cellTmp),
          timeoutMs: TIMEOUTS.buildMs,
          abortSignal: options.abortSignal,
          trackDescendants: true,
        });
        throwIfAborted(options.abortSignal);
        if (build.spawnError || build.timedOut || build.exitCode !== 0) {
          const tail = sanitizeText(`${build.stderr}\n${build.stdout}`.trim().slice(-400), 400);
          const detail = build.spawnError ?? (build.timedOut ? "timed out" : tail || `exit ${build.exitCode ?? "null"}`);
          return drift(build.timedOut ? "build_timeout" : "build_failed", `Build script "${experiment.build}" failed in cell ${cell}: ${detail}`);
        }
        try {
          await verifyIntegrity(cellDir, expected, `After build in cell ${cell}`);
        } catch (error) {
          if (error instanceof MutendError) return drift(error.reasonCode, error.message);
          throw error;
        }
      }

      const resultPath = join(workspace as string, "results", `${name}-${randomUUID()}.json`);
      const outcome = await runCellPlaywright({
        cellDir,
        cellHome,
        cellTmp,
        configFile: pf.configFile,
        reporterPath: REPORTER_PATH,
        project: experiment.test.project,
        file: experiment.test.file,
        title: experiment.test.title,
        assertionLine: shape.assertionLine,
        expectedPlaywrightVersion: pf.playwrightVersion,
        resultPath,
        abortSignal: options.abortSignal,
      });
      throwIfAborted(options.abortSignal);

      let classification = outcome.classification;
      try {
        await verifyIntegrity(cellDir, expected, `After test execution in cell ${cell}`);
      } catch (error) {
        if (error instanceof MutendError) {
          classification = { kind: "inconclusive", reasonCode: "source_drift", expected: null, received: null, fingerprint: null, diagnostic: error.message, targetColumn: null };
        } else {
          throw error;
        }
      }
      await rm(cellDir, { recursive: true, force: true }).catch(() => { cleanupFailed = true; });
      await rm(cellHome, { recursive: true, force: true }).catch(() => { cleanupFailed = true; });
      await rm(cellTmp, { recursive: true, force: true }).catch(() => { cleanupFailed = true; });

      const outcomeName: ReportCell["outcome"] =
        classification.kind === "valid_pass" ? "passed" : classification.kind === "target_failure" ? "failed_at_target" : "inconclusive";
      const cellDiagnostic =
        classification.diagnostic ??
        (classification.kind === "inconclusive" ? outcome.diagnostic : null);
      return {
        decision: {
          cell,
          kind: classification.kind,
          reasonCode: classification.reasonCode,
          assertionLine: shape.assertionLine,
          fingerprint: classification.fingerprint,
          expected: classification.expected,
          received: classification.received,
          targetColumn: classification.targetColumn,
        },
        reportCell: {
          cell,
          production: shape.production,
          testKind: shape.testKind,
          outcome: outcomeName,
          reasonCode: classification.reasonCode,
          assertionLine: shape.assertionLine,
          expected: classification.expected,
          received: classification.received,
          fingerprint: classification.fingerprint,
          diagnostic: cellDiagnostic ? sanitizeText(cellDiagnostic, 512) : null,
          durationMs: Date.now() - startedCell,
        },
      };
    };

    const runSequence = async (runSuffix: string): Promise<SequenceResult> => {
      const decisions: CellDecisionInput[] = [];
      const cells: ReportCell[] = [];
      const letters = plannedCells(Boolean(experiment.candidate));
      for (const cell of letters) {
        const { decision, reportCell } = await executeCell(cell, runSuffix);
        decisions.push(decision);
        cells.push(reportCell);
        // Early-stop rules: never run later cells once the outcome is decided.
        if (cell === "A" && decision.kind !== "valid_pass") break;
        if (cell === "B" && decision.kind !== "valid_pass") break;
        if (cell === "B" && decision.kind === "valid_pass" && !experiment.candidate) break;
        if (cell === "C" && decision.kind !== "valid_pass") break;
      }
      // Fill not-run planned cells for a complete report picture.
      for (const cell of letters) {
        if (!decisions.some((entry) => entry.cell === cell)) {
          const shape = cellLine(cell, experiment);
          cells.push({
            cell, production: shape.production, testKind: shape.testKind, outcome: "not_run",
            reasonCode: null, assertionLine: shape.assertionLine, expected: null, received: null, fingerprint: null, diagnostic: null, durationMs: null,
          });
        }
      }
      cells.sort((a, b) => a.cell.localeCompare(b.cell));
      return { decisions, cells };
    };

    const first = await runSequence("");
    const comparison = compareCells(first.decisions, Boolean(experiment.candidate));
    report.cells = first.cells;
    report.observation = comparison.observation;
    report.activation = comparison.activation;
    report.stage = "execution";

    if (options.confirm && comparison.observation !== "inconclusive") {
      const second = await runSequence("-confirm");
      const consistency = runsConsistent(
        { observation: comparison.observation, cells: first.decisions },
        { observation: compareCells(second.decisions, Boolean(experiment.candidate)).observation, cells: second.decisions },
      );
      if (consistency.consistent) {
        report.repeatability = "reproduced";
      } else {
        report.repeatability = "inconsistent";
        report.observation = "inconclusive";
        report.reasonCode = "inconsistent_confirmation";
        report.status = "inconclusive";
        report.exitCode = 2;
        report.message = `The confirmation run disagreed with the first run: ${consistency.detail ?? "outcomes differ."}`;
        report.nextAction = "Investigate flakiness or environment instability, then rerun the complete experiment.";
        report.stage = "confirmation";
      }
    }

    if (report.observation !== "inconclusive") {
      report.status = "ok";
      report.exitCode = 0;
      report.reasonCode = comparison.observation;
      report.message = comparison.message;
      report.nextAction = comparison.nextAction;
    } else if (report.reasonCode !== "inconsistent_confirmation") {
      report.status = "inconclusive";
      report.exitCode = 2;
      report.reasonCode = comparison.reasonCode ?? "inconclusive";
      report.message = comparison.message;
      report.nextAction = comparison.nextAction;
    }
    return finalize();
  } catch (caught) {
    // A signal that arrived at any point wins over later failures: the exit
    // code must reflect the interruption (130/143), not a raced error.
    const error =
      options.abortSignal.aborted && !(caught instanceof Interrupted)
        ? new Interrupted(options.abortSignal.reason === "SIGTERM" ? 143 : 130)
        : caught;
    if (error instanceof Interrupted) {
      report.status = "interrupted";
      report.exitCode = error.exitCode;
      report.reasonCode = "interrupted";
      report.message = error.exitCode === 143 ? "Interrupted by SIGTERM; owned processes were terminated and temporary directories are being removed." : "Interrupted by SIGINT; owned processes were terminated and temporary directories are being removed.";
      report.nextAction = null;
      report.stage = "execution";
      report.observation = "inconclusive";
    } else if (error instanceof MutendError) {
      report.status = "error";
      report.exitCode = error.exitCode;
      report.reasonCode = error.reasonCode;
      report.stage = error.stage;
      report.message = sanitizeText(error.message, 2000);
      report.nextAction = error.nextAction ? sanitizeText(error.nextAction, 1000) : null;
      if (report.resolvedBase === null) {
        try {
          report.resolvedBase = (await resolveRepo(options.repoDir)).head;
        } catch {
          // Repository itself is unavailable; resolvedBase stays null.
        }
      }
    } else {
      report.status = "error";
      report.exitCode = 1;
      report.reasonCode = "internal_error";
      report.stage = "internal";
      report.message = sanitizeText(error instanceof Error ? error.message : String(error), 500);
      report.nextAction = "This is a MutEnd internal error; please report it with the experiment file (without secrets).";
    }
    return finalize();
  } finally {
    if (workspace !== null) {
      const created = workspace;
      // Guard: only remove the directory this invocation created.
      if (created.includes("mutend-")) {
        await rm(created, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => { cleanupFailed = true; });
        if (existsSync(created)) cleanupFailed = true;
      }
      // The returned report object is shared with finalize(); sync the final
      // cleanup outcome into it (cleanup runs after finalize() computed it).
      // runEngine's wrapper re-reads report.exitCode after this finally
      // block, so the returned exit code can never disagree with the report.
      report.cleanup = cleanupFailed ? "failed" : "ok";
      invalidateOnCleanupFailure();
    }
  }
}

/**
 * Public entry point. The internal run's `finally` block performs workspace
 * cleanup and may invalidate a successful report after `finalize()` ran;
 * re-reading `report.exitCode` here (after the internal promise resolves)
 * guarantees the returned exitCode and report.exitCode always agree.
 */
export async function runEngine(options: EngineOptions): Promise<{ report: ReportV1; exitCode: number }> {
  const { report } = await runEngineInternal(options);
  return { report, exitCode: report.exitCode };
}
