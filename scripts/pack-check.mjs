/**
 * Packaging verification: npm pack allowlist, tarball contents, install into
 * a directory outside the repository, and execution of the installed binary.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeExample } from "./make-example.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "mutend-pack-"));

function checked(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  }
  return result;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

try {
  const packDir = join(work, "pack");
  mkdirSync(packDir, { recursive: true });
  const pack = checked("npm", ["pack", "--pack-destination", packDir], { cwd: repoRoot });
  const tarballName = pack.stdout.trim().split("\n").filter((line) => line.endsWith(".tgz")).pop();
  assert(tarballName, `npm pack did not report a tarball:\n${pack.stdout}`);
  const tarball = join(packDir, tarballName.split(/[\\/]/).pop());

  const listing = checked("tar", ["-tzf", tarball]).stdout.split("\n").filter(Boolean);
  const required = [
    "package/dist/cli.js",
    "package/dist/engine.js",
    "package/dist/playwright/reporter.js",
    "package/dist/playwright/runner.js",
    "package/schemas/experiment-v1.json",
    "package/schemas/report-v1.json",
    "package/skills/mutend/SKILL.md",
    "package/LICENSE",
    "package/README.md",
    "package/package.json",
    "package/docs/protocol.md",
    "package/docs/execution.md",
  ];
  for (const entry of required) assert(listing.includes(entry), `tarball is missing ${entry}`);
  const forbiddenPrefixes = ["package/AGENTS.md", "package/opencode.jsonc", "package/.github/", "package/tests/", "package/scripts/", "package/docs/agent-harness.md", "package/.test-dist/", "package/examples/", "package/node_modules/"];
  for (const entry of listing) {
    assert(!forbiddenPrefixes.some((prefix) => entry.startsWith(prefix)), `tarball contains forbidden ${entry}`);
  }
  console.log(`Tarball contents OK (${listing.length} files).`);

  const toolsDir = join(work, "tools");
  checked("npm", ["install", "--prefix", toolsDir, "--ignore-scripts", "--no-audit", "--no-fund", tarball], { cwd: work });
  const installedRoot = join(toolsDir, "node_modules", "mutend");
  assert(existsSync(join(installedRoot, "dist", "playwright", "reporter.js")), "installed reporter missing");
  assert(!existsSync(join(installedRoot, "AGENTS.md")), "contributor AGENTS.md leaked into the package");
  assert(readdirSync(installedRoot).includes("schemas"), "schemas missing in installed package");

  const binary = join(toolsDir, "node_modules", ".bin", "mutend");
  const help = checked(binary, ["--help"], { cwd: toolsDir });
  assert(help.stdout.includes("mutend check"), "installed --help is incomplete");
  const version = checked(binary, ["--version"], { cwd: toolsDir });
  assert(/^mutend \d+\.\d+\.\d+/m.test(version.stdout), `bad version output: ${version.stdout}`);
  console.log("Installed binary --help/--version OK.");

  const made = makeExample(join(repoRoot, "examples/delivery-slot"), join(work, "consumer"));
  const check = spawnSync(binary, ["check", made.experimentPath, "--repo", made.consumerDir, "--json"], { encoding: "utf8", cwd: toolsDir });
  assert(check.status === 0, `installed check failed (${check.status}):\n${check.stdout}\n${check.stderr}`);
  const report = JSON.parse(check.stdout.trim());
  assert(report.status === "ok", `installed check report not ok: ${check.stdout}`);
  console.log("Installed binary preflight against an external consumer OK.");
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log("Pack check passed.");
