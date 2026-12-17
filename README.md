# MutEnd

**Mutation testing beyond unit tests.**

MutEnd evaluates whether your automated tests would actually catch a realistic defect — not whether they merely pass. You describe one experiment: a pinned commit, one production mutation that represents a plausible mistake, one existing Playwright test, and optionally one candidate improvement to that test. MutEnd runs the comparison in isolated copies of your committed code and reports structured, reviewable evidence.

A green test suite can still miss real regressions. Consider a delivery page:

```
09:00 — 8 EUR
12:00 — 3 EUR
```

The existing test only checks that `8 EUR` appears *somewhere* on the page:

```ts
const allPrices = await page.getByTestId("slot-price").allTextContents();
expect(allPrices).toContain("8 EUR");
```

Now introduce a realistic defect — swap the prices so 09:00 shows `3 EUR` and 12:00 shows `8 EUR`. The page still shows both prices, so the test stays green while customers see the wrong price for the slot they picked. MutEnd demonstrates exactly this:

```
A  Original code / Original test  PASS
B  Mutated code  / Original test  PASS
C  Original code / Candidate test PASS
D  Mutated code  / Candidate test FAIL at target

Improvement observed

Expected  "8 EUR"
Received  "3 EUR"

Confirmation  Reproduced
```

The candidate test scopes the assertion to the 09:00 slot. MutEnd proves — on the same mutation — that the original test misses the defect and the candidate catches it. That is the whole product: reproducible evidence about one specific test and one specific regression, with infrastructure failures reported as inconclusive instead of quietly counted as detection.

MutEnd needs no AI, account, API key or hosted service. A human can design every experiment by hand; an existing coding agent can optionally use the bundled portable Agent Skill ([`skills/mutend/SKILL.md`](skills/mutend/SKILL.md)). The CLI owns execution, isolation and reporting — you own the meaning of the result.

## Supported environments

- Linux with Node.js 24+ (on Windows, use WSL2). Other platforms are rejected before any consumer code runs.
- A trusted single-package npm project at its Git root, with tracked `package.json` and `package-lock.json`, `@playwright/test` installed through the lockfile, and one `playwright.config.*` at the root.
- Chromium (or your project's browser) installed for the locked Playwright version — MutEnd never downloads browsers. Install it in the consumer project, e.g. `npx playwright install chromium`.

Workspaces, `file:`/tarball/Git dependencies, project `.npmrc`, submodules, tracked symlinks and non-loopback application servers are rejected with an explanation. Full details: [`docs/execution.md`](docs/execution.md).

## Quick start

Build the package and install it into a separate tools directory (the consumer project is never modified):

```bash
git clone https://github.com/janmrow/mutend.git
cd mutend
npm ci
npm run build
mkdir -p /tmp/mutend-dist
npm pack --pack-destination /tmp/mutend-dist

mkdir -p /tmp/mutend-tools
npm install --prefix /tmp/mutend-tools --ignore-scripts /tmp/mutend-dist/mutend-0.1.0.tgz
/tmp/mutend-tools/node_modules/.bin/mutend --version
```

Run the built-in demonstration. It packs MutEnd, installs that tarball, generates a disposable delivery-slot consumer repository, and runs the installed binary against it with confirmation:

```bash
npm run demo
```

You need Chromium for Playwright 1.66.0 (`npx playwright install chromium` in any project using it, or from the MutEnd checkout: `npx playwright install chromium`). Add `--keep` (`npm run demo -- --keep`) to inspect the generated consumer and experiment afterwards.

To recreate the example consumer yourself — including a real experiment pinned to its actual commit:

```bash
node scripts/make-example.mjs examples/delivery-slot /tmp/delivery-slot-demo
/tmp/mutend-tools/node_modules/.bin/mutend check /tmp/delivery-slot-demo-experiment.json --repo /tmp/delivery-slot-demo
/tmp/mutend-tools/node_modules/.bin/mutend run /tmp/delivery-slot-demo-experiment.json --repo /tmp/delivery-slot-demo --confirm
```

A second example, [`examples/masked-guard`](examples/masked-guard), uses the Playwright `request` fixture against a tiny HTTP service: the original test data (`gust=10`) is masked by an earlier validation guard, while improved data (`gust=45`) isolates the missing plausibility check. Same protocol, same runner, same A/B/C/D comparison.

## Using MutEnd on your own project

1. **Commit your work and pin the revision.** Experiments always run against one committed snapshot, never your dirty working tree:

   ```bash
   git rev-parse HEAD   # paste the full SHA into "base"
   ```

2. **Pick the behavior and the test.** Find the existing Playwright test that should protect the behavior, and note the exact 1-based line of its target `expect(...)` (`assertionLine`). Select one Playwright project name that runs independently.

3. **Write one experiment JSON** ([full contract](docs/protocol.md)):

   ```json
   {
     "version": 1,
     "id": "delivery-slot-price",
     "base": "<full SHA from git rev-parse HEAD>",
     "intent": "The 09:00 delivery slot costs 8 EUR.",
     "oracle": "The fixed delivery tariff in the example specification.",
     "expectedChange": "The 09:00 slot incorrectly displays 3 EUR while 8 EUR remains visible in another slot.",
     "build": null,
     "test": {
       "project": "chromium",
       "file": "e2e/slots.spec.ts",
       "title": "shows the price of the 09:00 slot",
       "assertionLine": 7
     },
     "mutation": {
       "file": "src/slots.js",
       "before": "const prices = [8, 3];",
       "after": "const prices = [3, 8];"
     },
     "candidate": {
       "before": "expect(allPrices).toContain(\"8 EUR\");",
       "after": "expect(firstSlotPrice).toBe(\"8 EUR\");",
       "assertionLine": 7
     }
   }
   ```

   The mutation is one exact literal replacement (unique at the pinned commit) in a production file under `src/`, `lib/` or `app/`. The optional candidate edits only the selected test file: a stronger assertion, or test data that distinguishes correct from faulty behavior. `build` is `null` or the name of one existing npm script your project needs before tests (for example `"build": "build:app"`).

4. **Preflight, then run:**

   ```bash
   mutend check experiment.json --repo .
   mutend run experiment.json --repo .           # two cells without a candidate
   mutend run experiment.json --repo . --confirm # independent repeat + comparison
   mutend run experiment.json --repo . --json    # machine-readable report
   ```

   `check` validates everything structural — schema, pinned revision, paths, literal edits, prerequisites — without executing consumer code, installing anything, or needing the network. The experiment file may live outside the repository; it is resolved relative to your current directory, while paths inside it are relative to the repository root.

## Interpreting results

| Cells | Observation | Meaning |
| ----- | ----------- | ------- |
| A pass, B fail at target | `detected_at_target` | The existing test already catches this defect. |
| A pass, B pass (no candidate) | `no_detection_observed` | The existing test missed this one mutation. |
| A/B pass, C pass, D fail at target | `improvement_observed` | The candidate distinguishes correct from mutated code for this defect. |
| A/B pass, C pass, D pass | `no_improvement_observed` | The candidate also misses this mutation. |
| Anything ambiguous | `inconclusive` (+ reason code) | Broken baseline/build, infrastructure failure, wrong selection, skipped test, missing target assertion, timeout… The report says which stage failed and what to do next. |

Subtleties worth remembering:

- A surviving mutation does not automatically mean "bad test": the mutated path may not be exercised, the mutation may be equivalent, or the expectation may be wrong. The report marks activation evidence as `unverified` unless a target failure differentially separates the two implementations.
- Exit code `0` means "the comparison completed conclusively" — including a conclusive *no detection*. It never means "your tests are strong".
- `--confirm` repeats the full applicable sequence in fresh environments and compares outcomes, failure locations and assertion fingerprints. `reproduced` means two identical runs agreed; it does not prove flake-freedom.
- Semantic review is always required: MutEnd cannot prove a mutation is a realistic defect, that your oracle is right, or that a candidate should become a permanent test. Adopting a candidate is a separate, ordinary code change.

Exit codes: `0` preflight ok / conclusive comparison · `1` invalid input, unsupported setup or tool error · `2` inconclusive · `130`/`143` interrupted by SIGINT/SIGTERM after cleanup.

With `--json`, stdout is exactly one report object matching [`schemas/report-v1.json`](schemas/report-v1.json) — also for errors. Excerpt of a real `check` report:

```json
{
  "version": 1,
  "command": "check",
  "id": "delivery-slot-price",
  "status": "ok",
  "exitCode": 0,
  "reasonCode": "preflight_ok",
  "base": "84f30a256866…",
  "playwrightVersion": "1.66.0",
  "maxTestExecutions": 4,
  "plannedSequence": ["prepare pinned snapshot", "…", "D mutated code / candidate test"]
}
```

## How MutEnd protects your repository

Consumer preservation is a hard requirement, not a courtesy:

- The repository is read through `git ls-tree`/`git cat-file` only — no checkout, no worktrees, no index writes. Your working tree, staged changes, untracked and ignored files, branches and history are untouched. Uncommitted changes are excluded from experiments (and the report says so).
- Nothing is installed into, or written to, your project: no `node_modules` changes, no hidden MutEnd directory, no modifications to your `AGENTS.md`, agent configuration or skills. Dependencies are installed with `npm ci --ignore-scripts` inside a private temporary copy; each cell runs in its own fresh copy with its own home/temp/server.
- If you have an application already listening on the configured port, MutEnd fails the cell as inconclusive instead of testing your running server.
- Temporary copies are not a sandbox: MutEnd executes your project's own build/test/server code. Use it only on trusted local projects with reviewed experiment plans — never on untrusted pull requests or production-connected applications.

Details and bounds (timeouts, sizes): [`docs/execution.md`](docs/execution.md). Protocol reference: [`docs/protocol.md`](docs/protocol.md).

## Optional Agent Skill

[`skills/mutend/SKILL.md`](skills/mutend/SKILL.md) teaches an existing coding agent the methodology: pick a behavioral risk, build an oracle, design one realistic mutation with distinguishing data, construct and run the experiment, interpret alternatives, then verify a candidate against the *same* mutation. It is a plain Markdown file — copy it wherever your agent loads skills from, or read it in-session. MutEnd does not register it automatically, configure any provider, or touch your agent instructions.

## Troubleshooting

- **`stale_base`** — the experiment's `base` no longer matches `HEAD`. Update it with `git rev-parse HEAD` (MutEnd never rebases a plan silently) or check out the pinned commit.
- **Browser not found / `evidence_missing`** — install the browser for your locked Playwright version (`npx playwright install chromium`); MutEnd reuses `~/.cache/ms-playwright` when `PLAYWRIGHT_BROWSERS_PATH` is unset.
- **`playwright_not_locked` / `unsupported_project`** — commit `package-lock.json` containing `@playwright/test`, and exactly one root `playwright.config.*`.
- **`conflicting_lockfile`** — the project also tracks `npm-shrinkwrap.json`, which npm would prefer over `package-lock.json`. Remove it; the lockfile is the single supported source of pinned versions.
- **`playwright_version_mismatch`** — the installed or effective Playwright runner version differs from the locked one. Reinstall from the committed lockfile and rerun; MutEnd never reports a conclusive result on contradictory version evidence.
- **`server_reuse` / `server_conflict`** — remove `reuseExistingServer: true` from your config (MutEnd sets `CI=1`) and stop anything already listening on the application's port.
- **`unsupported_dependency` / `unsupported_workspace`** — the MVP supports single-package projects with ordinary registry dependencies; see `docs/execution.md`.
- **Inconclusive with a reason code** — read `message` and `nextAction` in the report; they name the failing stage (baseline, build, selection, timeout…) instead of blaming your test.

## Status and scope

MutEnd v0.1.0 is the first usable release. Scope is deliberately narrow:

- one experiment = one pinned commit, one production mutation, one existing Playwright test in one named project, optionally one candidate test edit, optionally one confirmation repeat;
- Playwright Test only (browser and `request`-fixture tests); no automatic mutation generation, no LLM calls, no scores, no dashboards, no other runners yet.

## Contributing

Development uses Node.js 24, TypeScript and `node:test`. The useful commands:

| Command | Purpose |
| ------- | ------- |
| `npm run typecheck` | Strict TypeScript check |
| `npm run lint` | ESLint |
| `npm run build` | Compile `src/` to `dist/` |
| `npm test` | Fast unit/integration tests (no browser, no network) |
| `npm run test:pack` | Tarball contents + installed-binary verification |
| `npm run test:acceptance` | Real-browser scenarios (needs Chromium) |
| `npm run demo` | Packaged quick-start demonstration |
| `npm run check` | All of the above, in order |

This repository also contains an OpenCode contributor harness for developing MutEnd itself ([`docs/agent-harness.md`](docs/agent-harness.md), operational rules in [`AGENTS.md`](AGENTS.md)). It is contributor tooling only: end users do not need OpenCode, and the harness is excluded from the published package.

## License

Apache-2.0. See [`LICENSE`](LICENSE).
