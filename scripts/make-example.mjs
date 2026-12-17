/**
 * Create a disposable Git consumer from an example template.
 * Usage: node scripts/make-example.mjs <templateDir> <outDir> [--no-experiment]
 * Writes <outDir>-experiment.json next to the consumer unless --no-experiment.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function run(command, args, cwd, label) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.status !== 0) {
    throw new Error(`${label} failed:\n${result.stderr || result.stdout || result.error?.message || ""}`);
  }
  return (result.stdout ?? "").trim();
}

function firstExpectLine(text) {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => line.includes("expect("));
  if (index === -1) throw new Error("No expect( line found in template test file.");
  return index + 1;
}

export function makeExample(templateDir, outDir, options = {}) {
  const template = resolve(templateDir);
  const out = resolve(outDir);
  cpSync(template, out, {
    recursive: true,
    filter: (src) => !src.endsWith("experiment.example.json") && !src.includes(`${join("node_modules")}`),
  });

  if (typeof options.mutate === "function") options.mutate(out);

  run("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], out, "npm install --package-lock-only");

  run("git", ["init", "-b", "main"], out, "git init");
  run("git", ["add", "-A"], out, "git add");
  run(
    "git",
    ["-c", "user.name=MutEnd Demo", "-c", "user.email=demo@mutend.invalid", "commit", "-q", "-m", options.message ?? "chore: example consumer"],
    out,
    "git commit",
  );
  const sha = run("git", ["rev-parse", "HEAD"], out, "git rev-parse");

  if (options.mutateAfterCommit === "function") options.mutateAfterCommit(out);

  let experimentPath = null;
  if (options.experiment !== false) {
    const raw = readFileSync(join(template, "experiment.example.json"), "utf8");
    const experiment = JSON.parse(raw.replaceAll("{{BASE_SHA}}", sha));
    const testText = readFileSync(join(out, experiment.test.file), "utf8");
    experiment.test.assertionLine = firstExpectLine(testText);
    if (experiment.candidate) {
      const count = testText.split(experiment.candidate.before).length - 1;
      if (count === 1) {
        // Literal replacement without $-substitution surprises.
        const at = testText.indexOf(experiment.candidate.before);
        const candidateText = testText.slice(0, at) + experiment.candidate.after + testText.slice(at + experiment.candidate.before.length);
        experiment.candidate.assertionLine = firstExpectLine(candidateText);
      }
      // count !== 1: leave the template values; preflight will report it, or
      // the caller's experimentMutate adjusts/removes the candidate.
    }
    if (typeof options.experimentMutate === "function") options.experimentMutate(experiment, sha);
    experimentPath = join(dirname(out), `${basename(out)}-experiment.json`);
    writeFileSync(experimentPath, `${JSON.stringify(experiment, null, 2)}\n`, "utf8");
  }
  return { consumerDir: out, experimentPath, sha };
}

const invokedAsScript = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedAsScript) {
  const [, , templateDir, outDir, ...rest] = process.argv;
  if (!templateDir || !outDir) {
    console.error("Usage: node scripts/make-example.mjs <templateDir> <outDir> [--no-experiment]");
    process.exit(2);
  }
  if (existsSync(outDir)) {
    console.error(`Output directory already exists: ${outDir}`);
    process.exit(2);
  }
  const result = makeExample(templateDir, outDir, { experiment: !rest.includes("--no-experiment") });
  console.log(`Consumer:   ${result.consumerDir}`);
  console.log(`Commit:     ${result.sha}`);
  if (result.experimentPath) console.log(`Experiment: ${result.experimentPath}`);
  void fileURLToPath(import.meta.url);
}
