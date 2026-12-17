/**
 * Real acceptance scenarios against the built CLI (dist/cli.js).
 * Requires: npm run build done, Playwright Chromium installed for the
 * locked @playwright/test version. Set MUTEND_ACCEPT_ONLY=<substring> to run
 * a subset. Exits non-zero when any scenario fails.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { makeExample } from "./make-example.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(repoRoot, "dist", "cli.js");
const work = mkdtempSync(join(tmpdir(), "mutend-accept-"));
const npmCache = join(work, "npm-cache");
const ajv = new Ajv2020({ strict: true });
const validateReport = ajv.compile(JSON.parse(readFileSync(join(repoRoot, "schemas/report-v1.json"), "utf8")));

let failures = 0;
const only = process.env["MUTEND_ACCEPT_ONLY"] ?? "";

function runMutend(args, options = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: options.cwd ?? work,
    env: { ...process.env, MUTEND_NPM_CACHE_DIR: npmCache },
    timeout: options.timeout ?? 900_000,
  });
  let report = null;
  if (args.includes("--json")) {
    try {
      report = JSON.parse(result.stdout.trim());
    } catch {
      report = null;
    }
  }
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", report };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertReport(result, expected) {
  assert(result.report !== null, `stdout was not a single JSON object:\n${result.stdout}\n${result.stderr}`);
  assert(validateReport(result.report), `report violates report-v1 schema: ${JSON.stringify(validateReport.errors)}`);
  assert(result.status === expected.exit, `exit ${result.status} !== ${expected.exit} (report: ${result.report.reasonCode}/${result.report.observation})`);
  assert(result.report.exitCode === expected.exit, `report.exitCode mismatch`);
  if (expected.observation) assert(result.report.observation === expected.observation, `observation ${result.report.observation} !== ${expected.observation}`);
  if (expected.reason) assert(result.report.reasonCode === expected.reason, `reasonCode ${result.report.reasonCode} !== ${expected.reason}`);
  if (expected.cells) {
    const actual = result.report.cells.filter((c) => c.outcome !== "not_run").map((c) => `${c.cell}:${c.outcome}`);
    assert(JSON.stringify(actual) === JSON.stringify(expected.cells), `cells ${JSON.stringify(actual)} !== ${JSON.stringify(expected.cells)}`);
  }
  return result.report;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeExperiment(dir, name, experiment) {
  const path = join(dir, `${name}.json`);
  writeFileSync(path, `${JSON.stringify(experiment, null, 2)}\n`, "utf8");
  return path;
}

function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function deliveryVariant(name, { mutate, experimentMutate } = {}) {
  const dir = join(work, name);
  const made = makeExample(join(repoRoot, "examples/delivery-slot"), dir, {
    mutate,
    experimentMutate: (experiment) => experimentMutate?.(experiment),
  });
  return { ...made, experimentPath: made.experimentPath };
}

const scenarios = [];
function scenario(name, fn) {
  scenarios.push({ name, fn });
}

scenario("delivery-slot A/B/C/D with confirmation", () => {
  const made = deliveryVariant("delivery");
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--confirm", "--json"]);
  const report = assertReport(result, {
    exit: 0,
    observation: "improvement_observed",
    cells: ["A:passed", "B:passed", "C:passed", "D:failed_at_target"],
  });
  assert(report.repeatability === "reproduced", `repeatability=${report.repeatability}`);
  assert(report.cells[3].expected?.includes("8 EUR"), "D expected excerpt missing");
});

scenario("masked-guard HTTP A/B/C/D with confirmation", () => {
  const made = makeExample(join(repoRoot, "examples/masked-guard"), join(work, "guard"));
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--confirm", "--json"]);
  assertReport(result, {
    exit: 0,
    observation: "improvement_observed",
    cells: ["A:passed", "B:passed", "C:passed", "D:failed_at_target"],
  });
});

scenario("two-cell workflow without candidate: no detection observed", () => {
  const made = deliveryVariant("two-cell", {
    experimentMutate: (exp) => { delete exp.candidate; },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  assertReport(result, { exit: 0, observation: "no_detection_observed", cells: ["A:passed", "B:passed"] });
});

scenario("already-strong test detects the mutation (two-cell)", () => {
  const made = deliveryVariant("strong", {
    mutate: (dir) => {
      const file = join(dir, "e2e/slots.spec.ts");
      writeFileSync(file, readFileSync(file, "utf8").replace('expect(allPrices).toContain("8 EUR");', 'expect(firstSlotPrice).toBe("8 EUR");'), "utf8");
    },
    experimentMutate: (exp) => { delete exp.candidate; },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  assertReport(result, { exit: 0, observation: "detected_at_target", cells: ["A:passed", "B:failed_at_target"] });
});

scenario("caught expect followed by a different same-line error is inconclusive", () => {
  const made = deliveryVariant("catch-rethrow", {
    mutate: (dir) => {
      const file = join(dir, "e2e/slots.spec.ts");
      const text = readFileSync(file, "utf8").replace(
        'expect(allPrices).toContain("8 EUR");',
        'try { expect(firstSlotPrice).toBe("8 EUR"); } catch { throw new Error("unrelated transport error"); }',
      );
      assert(text.includes("unrelated transport error"), "catch-rethrow mutation did not apply");
      writeFileSync(file, text, "utf8");
    },
    experimentMutate: (exp) => { delete exp.candidate; },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  const report = assertReport(result, {
    exit: 2,
    observation: "inconclusive",
    reason: "ambiguous_failure",
    cells: ["A:passed", "B:inconclusive"],
  });
  assert(report.cells[1].diagnostic?.includes("does not correspond"), `missing attribution diagnostic: ${report.cells[1].diagnostic}`);
});

scenario("multiple same-line expects are ambiguous and inconclusive", () => {
  const made = deliveryVariant("same-line-multi", {
    mutate: (dir) => {
      const file = join(dir, "e2e/slots.spec.ts");
      const text = readFileSync(file, "utf8").replace(
        'expect(allPrices).toContain("8 EUR");',
        'expect(true).toBe(true); if (firstSlotPrice !== "8 EUR") expect(firstSlotPrice).toBe("8 EUR");',
      );
      assert(text.includes("firstSlotPrice !=="), "same-line mutation did not apply");
      writeFileSync(file, text, "utf8");
    },
    experimentMutate: (exp) => { delete exp.candidate; },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  const report = assertReport(result, {
    exit: 2,
    observation: "inconclusive",
    reason: "ambiguous_failure",
    cells: ["A:passed", "B:inconclusive"],
  });
  assert(report.cells[1].diagnostic?.includes("Multiple distinct expect"), `missing ambiguity diagnostic: ${report.cells[1].diagnostic}`);
});

scenario("different same-line expect executed after mutation is inconclusive", () => {
  const made = deliveryVariant("cross-cell-column", {
    mutate: (dir) => {
      const file = join(dir, "e2e/slots.spec.ts");
      const text = readFileSync(file, "utf8").replace(
        'expect(allPrices).toContain("8 EUR");',
        'firstSlotPrice === "8 EUR" ? expect(firstSlotPrice).toBe("8 EUR") : expect(firstSlotPrice).toBe("3 EUR");',
      );
      assert(text.includes("firstSlotPrice ==="), "cross-cell mutation did not apply");
      writeFileSync(file, text, "utf8");
    },
    experimentMutate: (exp) => { delete exp.candidate; },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  const report = assertReport(result, {
    exit: 2,
    observation: "inconclusive",
    reason: "ambiguous_failure",
    cells: ["A:passed", "B:passed"],
  });
  assert(report.message.includes("different expect at column"), `missing cross-cell diagnostic: ${report.message}`);
});

scenario("npm binaries resolve inside their own experiment cell", () => {
  const made = deliveryVariant("bin-in-cell", {
    mutate: (dir) => {
      writeFileSync(join(dir, "e2e/slots.spec.ts"), [
        'import { test, expect } from "@playwright/test";',
        'import { realpathSync } from "node:fs";',
        'import { join, sep } from "node:path";',
        "",
        'test("shows the price of the 09:00 slot", async () => {',
        '  const bin = join(process.cwd(), "node_modules", ".bin", "playwright");',
        "  const resolved = realpathSync(bin);",
        "  const cell = realpathSync(process.cwd());",
        "  expect(resolved.startsWith(cell + sep)).toBe(true);",
        "});",
        "",
      ].join("\n"), "utf8");
    },
    experimentMutate: (exp) => { delete exp.candidate; },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  assertReport(result, { exit: 0, observation: "no_detection_observed", cells: ["A:passed", "B:passed"] });
});

scenario("skipped selected test is inconclusive (not a pass)", () => {
  const made = deliveryVariant("skipped", {
    mutate: (dir) => {
      const file = join(dir, "e2e/slots.spec.ts");
      writeFileSync(file, readFileSync(file, "utf8").replace('test("shows', 'test.skip("shows'), "utf8");
    },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  assertReport(result, { exit: 2, observation: "inconclusive", reason: "expected_status_not_passed", cells: ["A:inconclusive"] });
});

scenario("unrelated assertion failure is inconclusive, never detection", () => {
  const made = deliveryVariant("unrelated", {
    mutate: (dir) => {
      const file = join(dir, "e2e/slots.spec.ts");
      const text = readFileSync(file, "utf8").replace(
        '  expect(allPrices).toContain("8 EUR");',
        '  expect(allPrices).toHaveLength(99);\n  expect(allPrices).toContain("8 EUR");',
      );
      writeFileSync(file, text, "utf8");
    },
    experimentMutate: (exp) => {
      // The inserted failing expect shifted the target assertion down by one line.
      exp.test.assertionLine += 1;
      delete exp.candidate;
    },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  assertReport(result, { exit: 2, observation: "inconclusive", reason: "unrelated_failure", cells: ["A:inconclusive"] });
});

scenario("missing test selection is inconclusive", () => {
  const made = deliveryVariant("missing-title", { experimentMutate: (exp) => { exp.test.title = "no such test"; } });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  assertReport(result, { exit: 2, observation: "inconclusive", reason: "missing_test", cells: ["A:inconclusive"] });
});

scenario("timed-out test is inconclusive", () => {
  const made = deliveryVariant("timeout", {
    mutate: (dir) => {
      const spec = join(dir, "e2e/slots.spec.ts");
      let text = readFileSync(spec, "utf8").replace(
        'await page.goto("/index.html");',
        'await page.goto("/index.html");\n  await page.waitForTimeout(10000);',
      );
      writeFileSync(spec, text, "utf8");
      const config = join(dir, "playwright.config.ts");
      text = readFileSync(config, "utf8").replace("timeout: 30_000", "timeout: 2_000");
      writeFileSync(config, text, "utf8");
    },
    experimentMutate: (exp) => { exp.test.assertionLine += 1; },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  assertReport(result, { exit: 2, observation: "inconclusive", reason: "test_timeout", cells: ["A:inconclusive"] });
});

scenario("broken mutated build is inconclusive", () => {
  const made = deliveryVariant("broken-build", {
    mutate: (dir) => {
      const pkg = readJson(join(dir, "package.json"));
      pkg.scripts["build:app"] = "node --check src/slots.js";
      writeFileSync(join(dir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    },
    experimentMutate: (exp) => {
      exp.build = "build:app";
      exp.mutation.after = "const prices = [3, 8;";
    },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  assertReport(result, { exit: 2, observation: "inconclusive", reason: "build_failed", cells: ["A:passed", "B:inconclusive"] });
});

scenario("candidate failing on correct code is inconclusive", () => {
  const made = deliveryVariant("bad-candidate", {
    experimentMutate: (exp) => { exp.candidate.after = 'expect(firstSlotPrice).toBe("3 EUR");'; },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  assertReport(result, { exit: 2, observation: "inconclusive", reason: "candidate_baseline_failed", cells: ["A:passed", "B:passed", "C:failed_at_target"] });
});

scenario("valid candidate that still misses the mutant: no improvement", () => {
  const made = deliveryVariant("weak-candidate", {
    experimentMutate: (exp) => { exp.candidate.after = 'expect(allPrices).toContain("3 EUR");'; },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  assertReport(result, { exit: 0, observation: "no_improvement_observed" });
});

scenario("consumer repository preservation (dirty, staged, untracked, foreign agents)", async () => {
  const made = deliveryVariant("preserve");
  const dir = made.consumerDir;
  writeFileSync(join(dir, "AGENTS.md"), "foreign sentinel instructions\n", "utf8");
  writeFileSync(join(dir, "opencode.jsonc"), "{ \"sentinel\": true }\n", "utf8");
  mkdirSync(join(dir, ".opencode/skills/sentinel"), { recursive: true });
  writeFileSync(join(dir, ".opencode/skills/sentinel/SKILL.md"), "sentinel skill\n", "utf8");
  appendFileSync(join(dir, ".git/info/exclude"), "ignored-sentinel.txt\n", "utf8");
  writeFileSync(join(dir, "ignored-sentinel.txt"), "ignored\n", "utf8");
  writeFileSync(join(dir, "untracked.txt"), "untracked\n", "utf8");
  writeFileSync(join(dir, "index.html"), `${readFileSync(join(dir, "index.html"), "utf8")}<!-- dirty tracked -->\n`, "utf8");
  writeFileSync(join(dir, "src/slots.js"), `${readFileSync(join(dir, "src/slots.js"), "utf8")}// dirty staged below\n`, "utf8");
  git(dir, ["add", "src/slots.js"]);

  const manifest = (root) => {
    const entries = [];
    const walk = (current, prefix) => {
      for (const name of readdirSync(current).sort()) {
        const full = join(current, name);
        const rel = prefix ? `${prefix}/${name}` : name;
        const st = statSync(full);
        if (st.isDirectory()) { if (rel !== ".git") walk(full, rel); }
        else entries.push(`${rel}:${createHash("sha256").update(readFileSync(full)).digest("hex")}:${st.mode & 0o111 ? "x" : "-"}`);
      }
    };
    walk(root, "");
    return {
      files: entries,
      head: git(root, ["rev-parse", "HEAD"]),
      status: git(root, ["status", "--porcelain"]),
      staged: git(root, ["diff", "--cached"]),
      indexDigest: createHash("sha256").update(readFileSync(join(root, ".git/index"))).digest("hex"),
      worktrees: git(root, ["worktree", "list", "--porcelain"]),
    };
  };

  const before = manifest(dir);
  const ok = runMutend(["run", made.experimentPath, "--repo", dir, "--json"]);
  assertReport(ok, { exit: 0, observation: "improvement_observed" });
  const afterSuccess = manifest(dir);
  assert(JSON.stringify(afterSuccess) === JSON.stringify(before), "consumer changed after successful run");

  const failingExperiment = readJson(made.experimentPath);
  failingExperiment.test.title = "no such test";
  const failingPath = writeExperiment(work, "preserve-failing", failingExperiment);
  const failing = runMutend(["run", failingPath, "--repo", dir, "--json"]);
  assertReport(failing, { exit: 2 });
  const afterFailure = manifest(dir);
  assert(JSON.stringify(afterFailure) === JSON.stringify(before), "consumer changed after inconclusive run");
});

scenario("busy application port fails closed as inconclusive", async () => {
  const made = deliveryVariant("port-busy", { experimentMutate: (exp) => { delete exp.candidate; } });
  const server = spawn(process.execPath, ["server.mjs"], { cwd: made.consumerDir, detached: true, stdio: "ignore" });
  try {
    await new Promise((resolvePromise, reject) => {
      const deadline = Date.now() + 15_000;
      const poll = () => {
        const socket = spawn("node", ["-e", "require('net').connect(4173,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"]);
        socket.on("close", (code) => {
          if (code === 0) resolvePromise();
          else if (Date.now() > deadline) reject(new Error("decoy server did not start"));
          else setTimeout(poll, 250);
        });
      };
      poll();
    });
    const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
    const report = assertReport(result, { exit: 2, observation: "inconclusive" });
    assert(
      ["server_conflict", "evidence_missing", "global_error", "missing_test", "infrastructure_failure"].includes(report.reasonCode),
      `unexpected reasonCode ${report.reasonCode}`,
    );
  } finally {
    try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); }
    for (let attempt = 0; attempt < 20 && !(await portIsFree(4173)); attempt += 1) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
    if (!(await portIsFree(4173))) {
      try { process.kill(-server.pid, "SIGKILL"); } catch { server.kill("SIGKILL"); }
    }
  }
});

scenario("top-level webServer array fails closed as inconclusive", () => {
  const made = deliveryVariant("ws-array", {
    mutate: (dir) => {
      const config = join(dir, "playwright.config.ts");
      const text = readFileSync(config, "utf8").replace(
        "  webServer: {\n    command: \"node server.mjs\",\n    url: \"http://127.0.0.1:4173/\",\n    reuseExistingServer: false,\n    stdout: \"ignore\",\n    stderr: \"ignore\",\n  },",
        "  webServer: [{ command: \"node server.mjs\", url: \"http://127.0.0.1:4173/\", reuseExistingServer: true, stdout: \"ignore\", stderr: \"ignore\" }],",
      );
      assert(text.includes("webServer: [{") , "config mutation did not apply");
      writeFileSync(config, text, "utf8");
    },
  });
  const result = runMutend(["run", made.experimentPath, "--repo", made.consumerDir, "--json"]);
  const report = assertReport(result, { exit: 2, observation: "inconclusive" });
  assert(
    ["unsupported_server_config", "server_reuse"].includes(report.reasonCode),
    `unexpected reasonCode ${report.reasonCode}`,
  );
});

async function portIsFree(port) {
  return new Promise((resolvePromise) => {
    const socket = spawn("node", ["-e", `require('net').connect(${port},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))`]);
    socket.on("close", (code) => resolvePromise(code !== 0));
  });
}

scenario("SIGINT and SIGTERM interrupt with cleanup and exit 130/143", async () => {
  assert(await portIsFree(4173), "port 4173 is occupied before the signal scenario; stop the leftover server first");
  const made = deliveryVariant("sigint");
  for (const [signal, expectedCode] of [["SIGINT", 130], ["SIGTERM", 143]]) {
    const tmpBefore = readdirSync(tmpdir()).filter((name) => name.startsWith("mutend-") && !name.startsWith("mutend-accept-")).sort();
    const child = spawn(process.execPath, [CLI, "run", made.experimentPath, "--repo", made.consumerDir, "--json"], {
      cwd: work,
      env: { ...process.env, MUTEND_NPM_CACHE_DIR: npmCache },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    // Interrupt only once the cell's application server is actually up, so
    // webServer cleanup (not just preparation abort) is exercised.
    const deadline = Date.now() + 120_000;
    while (await portIsFree(4173)) {
      if (Date.now() > deadline) throw new Error("cell application server never started on 4173");
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
    }
    const closed = new Promise((resolvePromise) => child.on("close", (code) => resolvePromise(code)));
    child.kill(signal);
    const code = await closed;
    assert(code === expectedCode, `expected exit ${expectedCode} after ${signal}, got ${code}`);
    const report = JSON.parse(stdout.trim());
    assert(validateReport(report), `interrupted report violates schema: ${JSON.stringify(validateReport.errors)}`);
    assert(report.status === "interrupted" && report.exitCode === expectedCode, `unexpected interrupted report: ${JSON.stringify(report).slice(0, 300)}`);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
    const tmpAfter = readdirSync(tmpdir()).filter((name) => name.startsWith("mutend-") && !name.startsWith("mutend-accept-")).sort();
    assert(JSON.stringify(tmpAfter) === JSON.stringify(tmpBefore), `leftover mutend temp dirs after ${signal}: before=${tmpBefore} after=${tmpAfter}`);
    assert(await portIsFree(4173), `application server on 4173 survived ${signal} (orphaned webServer)`);
  }
});

async function main() {
  console.log(`Acceptance workdir: ${work}`);
  for (const { name, fn } of scenarios) {
    if (only && !name.includes(only)) continue;
    const started = Date.now();
    try {
      await fn();
      console.log(`[PASS] ${name} (${Math.round((Date.now() - started) / 1000)}s)`);
    } catch (error) {
      failures += 1;
      console.log(`[FAIL] ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  rmSync(work, { recursive: true, force: true });
  if (failures > 0) {
    console.log(`${failures} acceptance scenario(s) FAILED`);
    process.exit(1);
  }
  console.log("All acceptance scenarios passed.");
}

await main();
