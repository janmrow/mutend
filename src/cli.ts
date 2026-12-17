#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runEngine } from "./engine.js";
import { MutendError } from "./errors.js";
import { emptyReport } from "./reporting/report.js";
import { renderText } from "./reporting/render.js";
import { validateReport } from "./protocol/validate.js";
import type { CommandName, ReportV1 } from "./protocol/types.js";
import { MUTEND_VERSION } from "./version.js";

const HELP = `MutEnd — mutation testing beyond unit tests.

Usage:
  mutend --help
  mutend --version
  mutend check <experiment.json> [--repo DIR] [--json]
  mutend run <experiment.json> [--repo DIR] [--confirm] [--json]

Commands:
  check   Non-executing preflight: validates the experiment against the
          pinned committed snapshot without running consumer code.
  run     Execute the experiment cells (A/B, plus C/D with a candidate).

Options:
  --repo DIR    Target repository (default: current working directory).
                Paths inside the experiment are relative to its root.
  --confirm     (run only) Repeat the applicable sequence once with fresh
                environments and compare the outcomes.
  --json        Emit exactly one JSON report object to stdout.

Exit codes:
  0    Successful preflight or completed conclusive comparison.
  1    Invalid input, unsupported prerequisites, setup failure or tool error.
  2    The experiment was attempted but the result is inconclusive.
  130  Interrupted by SIGINT after cleanup.
  143  Interrupted by SIGTERM after cleanup.

Exit 0 does not imply that a test is strong; it means the comparison completed.
See docs/protocol.md and docs/execution.md in the MutEnd package.
`;

function packageVersion(): string {
  try {
    const url = new URL("../package.json", import.meta.url);
    const parsed = JSON.parse(readFileSync(url, "utf8")) as { version?: string };
    return parsed.version ?? MUTEND_VERSION;
  } catch {
    return MUTEND_VERSION;
  }
}

interface CliError {
  message: string;
  nextAction: string | null;
}

function errorReport(command: CommandName | null, error: CliError, reasonCode = "invalid_argument"): ReportV1 {
  const report = emptyReport(command);
  report.status = "error";
  report.exitCode = 1;
  report.reasonCode = reasonCode;
  report.stage = "cli";
  report.message = error.message;
  report.nextAction = error.nextAction;
  return report;
}

function emit(report: ReportV1, json: boolean): number {
  if (json) {
    const problem = validateReport(report);
    if (problem !== null) {
      // Last-resort guard: never emit a schema-invalid report.
      const fallback = errorReport(report.command, {
        message: `Internal error: generated report failed schema validation (${problem}).`,
        nextAction: "Please report this MutEnd internal error.",
      }, "internal_error");
      process.stdout.write(JSON.stringify(fallback) + "\n");
      return 1;
    }
    process.stdout.write(JSON.stringify(report) + "\n");
    return report.exitCode;
  }
  if (report.status === "error") {
    process.stderr.write(`MutEnd: ${report.message}\n`);
    if (report.nextAction) process.stderr.write(`Next: ${report.nextAction}\n`);
    return report.exitCode;
  }
  process.stdout.write(renderText(report));
  return report.exitCode;
}

interface ParsedArgs {
  command: CommandName;
  experimentPath: string;
  repoDir: string;
  confirm: boolean;
  json: boolean;
}

function parseCommandArgs(argv: string[], command: CommandName): { args?: ParsedArgs; error?: CliError } {
  let experimentPath: string | null = null;
  let repoDir: string | null = null;
  let confirm = false;
  let json = false;
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--json" || token === "--confirm" || token === "--repo" || token.startsWith("--repo=")) {
      const key = token.startsWith("--repo") ? "--repo" : token;
      if (seen.has(key)) return { error: { message: `Duplicate argument ${key}.`, nextAction: "Pass each flag at most once." } };
      seen.add(key);
      if (token === "--json") json = true;
      else if (token === "--confirm") confirm = true;
      else {
        const inline = token.startsWith("--repo=") ? token.slice("--repo=".length) : null;
        const value = inline ?? argv[++i];
        // A following flag is never a directory value: `--repo --json` is a
        // missing-value error, not a repository literally named "--json".
        if (!value || value.startsWith("-")) return { error: { message: "--repo requires a directory value.", nextAction: "Use --repo DIR." } };
        repoDir = value;
      }
      continue;
    }
    if (token.startsWith("-")) {
      return { error: { message: `Unknown argument "${token}" for \`mutend ${command}\`.`, nextAction: "Run `mutend --help` for the supported flags." } };
    }
    if (experimentPath !== null) {
      return { error: { message: `Unexpected extra argument "${token}".`, nextAction: "Provide exactly one experiment file." } };
    }
    experimentPath = token;
  }
  if (experimentPath === null) {
    return { error: { message: `Missing experiment file for \`mutend ${command}\`.`, nextAction: `Usage: mutend ${command} <experiment.json>` } };
  }
  if (confirm && command === "check") {
    return { error: { message: "--confirm is not applicable to `mutend check`.", nextAction: "Use --confirm with `mutend run`." } };
  }
  return {
    args: {
      command,
      experimentPath,
      repoDir: resolve(repoDir ?? process.cwd()),
      confirm,
      json,
    },
  };
}

async function main(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (argv.length === 1 && (argv[0] === "--version" || argv[0] === "-V")) {
    process.stdout.write(`mutend ${packageVersion()}\n`);
    return 0;
  }
  const commandToken = argv[0] ?? "";
  const wantsJson = argv.includes("--json");
  if (commandToken !== "check" && commandToken !== "run") {
    const report = errorReport(null, {
      message: `Unknown command "${commandToken}".`,
      nextAction: "Run `mutend --help` for usage.",
    });
    if (wantsJson) return emit(report, true);
    process.stderr.write(`MutEnd: ${report.message}\nNext: ${report.nextAction ?? ""}\n`);
    return 1;
  }
  const command = commandToken as CommandName;
  const parsed = parseCommandArgs(argv.slice(1), command);
  if (parsed.error || !parsed.args) {
    const report = errorReport(command, parsed.error ?? { message: "Invalid arguments.", nextAction: null });
    return emit(report, wantsJson);
  }
  const args = parsed.args;

  let experimentBytes: Buffer;
  try {
    experimentBytes = readFileSync(resolve(process.cwd(), args.experimentPath));
  } catch {
    const report = errorReport(command, {
      message: `Cannot read experiment file "${args.experimentPath}".`,
      nextAction: "Check the path; the experiment file is resolved relative to your current working directory.",
    }, "experiment_not_found");
    return emit(report, args.json);
  }

  const controller = new AbortController();
  const onSigint = (): void => controller.abort("SIGINT");
  const onSigterm = (): void => controller.abort("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  try {
    const { report } = await runEngine({
      command: args.command,
      repoDir: args.repoDir,
      experimentBytes,
      confirm: args.confirm,
      abortSignal: controller.signal,
    });
    return emit(report, args.json);
  } catch (error) {
    if (error instanceof MutendError) {
      const report = errorReport(command, { message: error.message, nextAction: error.nextAction }, error.reasonCode);
      report.stage = error.stage;
      return emit(report, args.json);
    }
    const report = errorReport(command, {
      message: error instanceof Error ? error.message : String(error),
      nextAction: "This is a MutEnd internal error; please report it.",
    }, "internal_error");
    return emit(report, args.json);
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
  }
}

const exitCode = await main(process.argv.slice(2));
process.exitCode = exitCode;
