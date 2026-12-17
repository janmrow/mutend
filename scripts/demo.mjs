/**
 * Quick-start demo: packs MutEnd, installs the tarball into a disposable
 * tools directory, generates a disposable delivery-slot consumer, and runs
 * the installed `mutend` binary with --confirm.
 * Usage: npm run demo [-- --keep]
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeExample } from "./make-example.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const keep = process.argv.includes("--keep");
const work = mkdtempSync(join(tmpdir(), "mutend-demo-"));

function checked(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  }
  return result;
}

let exitCode = 1;
try {
  const packDir = join(work, "pack");
  mkdirSync(packDir, { recursive: true });
  const pack = checked("npm", ["pack", "--pack-destination", packDir], { cwd: repoRoot });
  const tarballName = pack.stdout.trim().split("\n").filter((line) => line.endsWith(".tgz")).pop();
  if (!tarballName) throw new Error(`npm pack did not report a tarball:\n${pack.stdout}`);
  const tarball = join(packDir, tarballName.split(/[\\/]/).pop());

  const toolsDir = join(work, "tools");
  checked("npm", ["install", "--prefix", toolsDir, "--ignore-scripts", "--no-audit", "--no-fund", tarball], { cwd: work });
  const binary = join(toolsDir, "node_modules", ".bin", "mutend");

  const made = makeExample(join(repoRoot, "examples/delivery-slot"), join(work, "consumer"));
  console.log(`Installed MutEnd from ${tarballName}`);
  console.log(`Consumer repository: ${made.consumerDir}`);
  console.log(`Experiment file:     ${made.experimentPath}\n`);

  const run = spawnSync(binary, ["run", made.experimentPath, "--repo", made.consumerDir, "--confirm"], {
    stdio: "inherit",
    cwd: work,
  });
  exitCode = run.status ?? 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  exitCode = 1;
} finally {
  if (keep) {
    console.log(`\nKept demo files in ${work}`);
  } else {
    rmSync(work, { recursive: true, force: true });
  }
}
process.exit(exitCode);
