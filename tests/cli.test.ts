import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { validateReport } from "../src/protocol/validate.js";
import type { ReportV1 } from "../src/protocol/types.js";
import { makeTempRepo, minimalConsumerFiles, minimalExperiment } from "./helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "src", "cli.js");

function runCli(args: string[], cwd?: string) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: cwd ?? here });
}

function parseSingleJson(stdout: string): ReportV1 {
  const trimmed = stdout.trim();
  const parsed = JSON.parse(trimmed) as ReportV1;
  assert.equal(validateReport(parsed), null);
  return parsed;
}

test("--help and --version", () => {
  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /mutend check/);
  const version = runCli(["--version"]);
  assert.equal(version.status, 0);
  assert.match(version.stdout, /^mutend \d+\.\d+\.\d+/);
});

test("unknown command and unknown flags are exit 1 with JSON on stdout when --json", () => {
  const unknown = runCli(["frobnicate"]);
  assert.equal(unknown.status, 1);
  const badFlag = runCli(["check", "x.json", "--bogus", "--json"]);
  assert.equal(badFlag.status, 1);
  const report = parseSingleJson(badFlag.stdout);
  assert.equal(report.reasonCode, "invalid_argument");
  assert.equal(report.command, "check");
});

test("REGRESSION: --repo without a value is an argument error and never consumes --json", () => {
  const dir = mkdtempSync(join(tmpdir(), "mutend-cli-"));
  try {
    const experimentPath = join(dir, "experiment.json");
    writeFileSync(experimentPath, "{}", "utf8");
    for (const args of [
      ["run", experimentPath, "--repo", "--json"],
      ["run", experimentPath, "--json", "--repo"],
      ["check", experimentPath, "--repo", "--json"],
    ]) {
      const result = runCli(args, dir);
      assert.equal(result.status, 1, args.join(" "));
      assert.equal(result.stderr, "", `${args.join(" ")}: stdout must stay JSON-only`);
      const report = parseSingleJson(result.stdout);
      assert.equal(report.reasonCode, "invalid_argument");
      assert.match(report.message, /--repo requires a directory value/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check --confirm is rejected; missing experiment file is reported", () => {
  const dir = mkdtempSync(join(tmpdir(), "mutend-cli-"));
  try {
    const confirmBad = runCli(["check", "x.json", "--confirm", "--json"], dir);
    assert.equal(confirmBad.status, 1);
    assert.equal(parseSingleJson(confirmBad.stdout).reasonCode, "invalid_argument");
    const missing = runCli(["check", "nope.json", "--json"], dir);
    assert.equal(missing.status, 1);
    assert.equal(parseSingleJson(missing.stdout).reasonCode, "experiment_not_found");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check on a minimal valid consumer succeeds; stale base fails with a next action", () => {
  const repo = makeTempRepo(minimalConsumerFiles());
  const dir = mkdtempSync(join(tmpdir(), "mutend-cli-"));
  try {
    const experimentPath = join(dir, "experiment.json");
    writeFileSync(experimentPath, JSON.stringify(minimalExperiment(repo.sha)), "utf8");
    const ok = runCli(["check", experimentPath, "--repo", repo.dir, "--json"]);
    assert.equal(ok.status, 0, ok.stdout || ok.stderr);
    const okReport = parseSingleJson(ok.stdout);
    assert.equal(okReport.status, "ok");
    assert.equal(okReport.resolvedBase, repo.sha);
    assert.match(okReport.message, /No consumer code was executed/);

    writeFileSync(experimentPath, JSON.stringify(minimalExperiment("0".repeat(40))), "utf8");
    const stale = runCli(["check", experimentPath, "--repo", repo.dir, "--json"]);
    assert.equal(stale.status, 1);
    const staleReport = parseSingleJson(stale.stdout);
    assert.equal(staleReport.reasonCode, "stale_base");
    assert.equal(staleReport.resolvedBase, repo.sha);
    assert.ok(staleReport.nextAction && staleReport.nextAction.includes("rev-parse"));
  } finally {
    repo.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check rejects unsupported project shapes at preflight", () => {
  const cases: Array<{ name: string; mutate: (files: Record<string, string>) => void; reason: string }> = [
    {
      name: "workspaces",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"] ?? "{}") as Record<string, unknown>;
        pkg["workspaces"] = ["packages/*"];
        files["package.json"] = JSON.stringify(pkg);
      },
      reason: "unsupported_workspace",
    },
    {
      name: "tracked .npmrc",
      mutate: (files) => { files[".npmrc"] = "registry=https://example.invalid/\n"; },
      reason: "unsupported_npmrc",
    },
    {
      name: "tracked npm-shrinkwrap.json alongside package-lock.json",
      mutate: (files) => {
        const lock = JSON.parse(files["package-lock.json"] ?? "{}") as Record<string, unknown>;
        const packages = lock["packages"] as Record<string, Record<string, unknown>>;
        packages["node_modules/@playwright/test"] = { version: "1.66.0", dev: true };
        files["npm-shrinkwrap.json"] = JSON.stringify({ ...lock, packages: { ...packages, "node_modules/@playwright/test": { version: "1.55.0" } } });
        files["package-lock.json"] = JSON.stringify({ ...lock, packages: { ...packages, "node_modules/@playwright/test": { version: "1.55.0" } } });
      },
      reason: "conflicting_lockfile",
    },
    {
      name: "gitlab dependency in optionalDependencies",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"] ?? "{}") as Record<string, unknown>;
        pkg["optionalDependencies"] = { "some-lib": "gitlab:owner/repo" };
        files["package.json"] = JSON.stringify(pkg);
      },
      reason: "unsupported_dependency",
    },
    {
      name: "owner/repo shorthand dependency",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"] ?? "{}") as Record<string, unknown>;
        pkg["dependencies"] = { "some-lib": "owner/repo" };
        files["package.json"] = JSON.stringify(pkg);
      },
      reason: "unsupported_dependency",
    },
    {
      name: "file: dependency",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"] ?? "{}") as Record<string, unknown>;
        pkg["devDependencies"] = { "@playwright/test": "1.66.0", "some-lib": "file:../some-lib" };
        files["package.json"] = JSON.stringify(pkg);
      },
      reason: "unsupported_dependency",
    },
  ];
  for (const { name, mutate, reason } of cases) {
    const files = minimalConsumerFiles();
    mutate(files);
    const repo = makeTempRepo(files);
    const dir = mkdtempSync(join(tmpdir(), "mutend-cli-"));
    try {
      const experimentPath = join(dir, "experiment.json");
      writeFileSync(experimentPath, JSON.stringify(minimalExperiment(repo.sha)), "utf8");
      const result = runCli(["check", experimentPath, "--repo", repo.dir, "--json"]);
      assert.equal(result.status, 1, `${name}: expected exit 1, got ${result.status}: ${result.stdout}`);
      assert.equal(parseSingleJson(result.stdout).reasonCode, reason, name);
    } finally {
      repo.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("check rejects a non-git directory", () => {
  const repo = makeTempRepo(minimalConsumerFiles());
  const dir = mkdtempSync(join(tmpdir(), "mutend-cli-"));
  try {
    const experimentPath = join(dir, "experiment.json");
    writeFileSync(experimentPath, JSON.stringify(minimalExperiment(repo.sha)), "utf8");
    const result = runCli(["check", experimentPath, "--repo", dir, "--json"]);
    assert.equal(result.status, 1);
    assert.equal(parseSingleJson(result.stdout).reasonCode, "git_failed");
    assert.ok(readFileSync(experimentPath, "utf8").includes(repo.sha));
  } finally {
    repo.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
