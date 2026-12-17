# MutEnd execution model

This document describes how MutEnd isolates experiments, what is supported,
and where the safety boundaries are.

## Isolation

- The consumer repository is used **read-only**. MutEnd reads the pinned
  commit with `git ls-tree` and `git cat-file --batch` (length-framed,
  binary-safe). It never runs checkout, worktree or index-writing commands,
  so the working tree, index, staged changes, untracked/ignored files and
  Git history are preserved byte-for-byte.
- Uncommitted consumer changes are always excluded; only the pinned commit
  is executed.
- The committed tree is materialized into a private `mutend-*` temporary
  directory outside the consumer repository (mode `0700`), owned by the
  invocation and removed afterwards. Symlinks, gitlinks/submodules and
  escaping paths in the committed tree are rejected. Executable bits are
  preserved.
- Dependencies are installed **once per invocation** into the preparation
  copy with `npm ci --include=dev --ignore-scripts --no-audit --no-fund`,
  using an empty userconfig and a private (or explicitly chosen) npm cache.
  No install hooks run; no browsers are downloaded automatically.
- Every experiment cell gets a **fresh physical copy** of the prepared
  project. Copying uses `verbatimSymlinks`, preserving npm's relative
  `node_modules/.bin` links so ordinary local binaries resolve inside their
  own cell rather than escaping into the shared preparation directory;
  a `.bin` entry that resolves outside the cell makes the cell
  inconclusive (`dependency_isolation_failed`). Edits are applied,
  tracked-file integrity is verified (bytes, modes, no symlink
  substitution), the optional declared build runs per cell, integrity is
  verified again, then the selected Playwright test runs. Nothing is
  shared or reused across cells except the read-only preparation template.
- All child processes run with an explicit minimal environment (no inherited
  credentials, `NODE_OPTIONS`, Git/npm overrides or Playwright overrides),
  independent `HOME`/`TMPDIR` per cell, `CI=1`, one worker, zero retries, no
  snapshot updates, no traces. `PLAYWRIGHT_BROWSERS_PATH` is resolved from
  the operator's existing browser cache when available.
- Processes are supervised as process groups with bounded output capture
  (draining continues past the bound), timeouts per stage, and
  TERM→KILL escalation. SIGINT/SIGTERM terminate owned processes, clean up,
  and exit 130/143.

Temporary copies are **not** a security sandbox. MutEnd is intended for
trusted local projects and reviewed experiment plans; consumer build,
web-server and test code is trusted executable input.

## Supported consumer projects

- Linux (Node.js 24+). On Windows use WSL2. Other platforms fail before any
  consumer code runs.
- A trusted single-package npm project at the Git root with tracked
  `package.json` and `package-lock.json`.
- `@playwright/test` installed through the lockfile (the consumer's locked
  runner executes the test; MutEnd never installs its own runner into the
  consumer).
- Exactly one `playwright.config.{ts,js,mjs,cjs,mts,cts}` at the root.
- One independently selectable project (`--project`, `--no-deps` is passed,
  so project dependency graphs are not executed).
- Self-contained tests or a controlled local application (`webServer`, if
  any, must use a loopback URL, and `reuseExistingServer: true` is rejected
  fail-closed — MutEnd sets `CI=1`, so the Playwright default is a fresh
  server; a busy port fails the cell as inconclusive instead of silently
  testing an unrelated application). `webServer` must be a single top-level
  object or declared per project: Playwright 1.66 does not expose top-level
  `webServer` arrays in reporter evidence, so MutEnd detects them by
  comparing config-file occurrences with visible servers and fails closed
  (`unsupported_server_config`). Port-only `webServer` entries (no `url`)
  are likewise unsupported because loopback binding cannot be verified.
- Ordinary registry dependencies only.

Unsupported (rejected at preflight when detectable): npm workspaces,
`file:`/`link:`/`workspace:`/tarball/Git dependencies (including
`owner/repo` shorthand and `git+ssh:`/`ssh://`/`gitlab:`/`bitbucket:` specs,
also in optional/peer dependencies), project `.npmrc`, submodules, tracked
symlinks, a tracked `npm-shrinkwrap.json` next to `package-lock.json`
(`conflicting_lockfile` — npm would give the shrinkwrap precedence over the
lockfile MutEnd reports from), build scripts with `pre`/`post` lifecycle
companions, non-root or multiple Playwright configs, non-loopback
`webServer` URLs. After `npm ci`, the installed `@playwright/test` version
must equal the locked version (a mismatch is a preparation error, exit 1;
this is defense-in-depth — with a valid lockfile it should never trigger,
and exercising it would require a fake registry, so it is covered by code
inspection rather than an automated scenario). The effective reporter
version per cell must also equal the locked version, otherwise the cell
is inconclusive (`playwright_version_mismatch`, exit 2).

Not rejected, but with explicit consequences: install hooks are simply not
executed (`--ignore-scripts`) — if a project requires them, its build/tests
will fail and MutEnd reports inconclusive rather than running them. Git LFS
pointer files are treated as ordinary committed content and are never
fetched; a project that needs LFS content at build/test time will fail
inconclusively. The word `webServer` in config comments also counts toward
the occurrence heuristic above, so keep prose mentions out of the config.
Known limitation: the heuristic sees literal (optionally quoted) `webServer:`
keys in the root config file; a top-level array produced by computed keys or
imported/spread from another config file is not visible through Playwright's
public reporter API and cannot be detected this way — use a single-object or
per-project `webServer` declaration.

## Playwright runner

- MutEnd invokes the consumer's locked runner
  (`node_modules/@playwright/test/cli.js`) with an explicit argument array:
  one project, one spec file, one `-g` filter built from the regex-escaped
  literal title, `--workers=1 --retries=0 --repeat-each=1 --forbid-only
  --update-snapshots=none --trace=off --no-deps`, and MutEnd's packaged
  reporter (`dist/playwright/reporter.js`).
- Evidence comes **only** from the structured reporter (public Reporter
  API), written fresh per attempt to a private path with a random attempt
  ID. Human-readable runner output is never the source of truth.
- A cell is a *valid pass* only with exactly one executed test, one attempt,
  expected and actual status `passed`, successful runner termination (exit
  `0`), and a recorded successful `expect` step at the declared file/line. A
  conditional early return that skips the assertion cannot pass.
- A cell is a *target failure* (detection evidence) only with exactly one
  failed `expect` at the declared line, a matching single test error at that
  location, correct identity, and no competing hook/fixture/global/timeout
  failures. Attribution additionally requires the recorded test error to
  correspond to the failed expect: same file/line **and column**, and the
  same message (real Playwright evidence repeats the expect failure in
  both places). A caught assertion followed by a different throw on the
  same line is therefore inconclusive, as is a line on which several
  distinct `expect` assertions execute (columns differ) — the declared line
  alone cannot identify which assertion is the target in v1; keeping the
  target on its own line (or repeating the *same* assertion, e.g. in a
  loop) avoids this limitation. The same identity check applies across
  each pair: the baseline cell (A/C) and its counterpart (B/D) must execute
  the target expect at the same column, otherwise the pair is inconclusive
  (with that pair's activation `unverified`) even if each cell alone saw
  only one expect on that line. Expect evidence without a recorded column
  likewise cannot be attributed. Process
  termination is contractual:
  detection requires the normal Playwright failure exit code `1` with
  runner status `failed`; a null exit code, signal termination, spawn
  error, timeout, abort or any other exit code never demonstrates
  detection. Playwright's own assertion timeouts (e.g. `expect(locator)`
  polling to expiry) surface as a failed expect step and count; test-level
  timeouts (`timedOut`), worker/hook failures, skipped tests, retries and
  ambiguous multi-error failures are inconclusive. Soft-assertion failures
  with multiple errors are treated as ambiguous in v1.
- The reporter bounds recorded steps (500), errors (20) and message text
  (1500 chars). Hitting the step/error bounds makes the evidence
  *incomplete*: omitted steps or errors could change attribution, so the
  cell is inconclusive (`evidence_incomplete`). Truncated message text is
  flagged and carries a SHA-256 digest of the complete
  *fingerprint-normalized* message, which the confirmation fingerprint
  incorporates — display truncation alone never makes different failures
  look identical, and equivalent failures in different cell directories
  still digest identically. Display excerpts
  (expected/received) are truncated separately and never feed attribution.
- The reporter records the effective `webServer` configuration; server reuse
  or non-loopback URLs make the cell inconclusive.

## Experiment sequence and decisions

| Cell | Production | Test |
| ---- | ---------- | ---- |
| A | original | original |
| B | mutated | original |
| C | original | candidate |
| D | mutated | candidate |

A must validly pass, otherwise the experiment is inconclusive. B failing at
the target stops the sequence with `detected_at_target`. B passing without a
candidate is `no_detection_observed`. With a candidate, C must pass; D
failing at the candidate target is `improvement_observed`, D passing is
`no_improvement_observed`. Anything ambiguous is `inconclusive` with a
stable reason code.

`--confirm` repeats the applicable sequence once with fresh cell
environments and processes, then compares observations, cell outcomes,
failure locations and normalized assertion fingerprints (which preserve
routes, URLs and other meaningful values; see `docs/protocol.md`). It runs
only when the first comparison is conclusive: an inconclusive first run is
already the answer, so `repeatability` stays `not_checked` and no second
sequence executes (the maximum test executions in the report still shows
the theoretical bound). Disagreement is `inconclusive`
(`inconsistent_confirmation`) with a concise explanation naming the cell
and the differing outcome or bounded expected/received values. Two
matching runs establish repeatability for this experiment, not
flake-freedom in general. Every cell also carries a bounded, sanitized
`diagnostic` in the JSON report (shown under inconclusive cells in text
output) so build failures, missing target assertions, wrong selections,
server problems and source drift are actionable without re-running;
`reasonCode` remains the stable machine contract.

Interpretation stays observational: a file hash proves changed bytes only;
activation of the original weak test often remains `unverified` even after a
successful four-cell experiment. Semantic review is always required.

## Bounds

| Bound | Default |
| ----- | ------- |
| Experiment file | 256 KiB |
| Edited file (before/after) | 2 MiB |
| Snapshot per-file / total / file count | 128 MiB / 1 GiB / 100 000 |
| Reporter result | 4 MiB |
| Captured child output per stream | 2 MiB retained (draining continues) |
| Git reads | 60 s |
| Dependency preparation (`npm ci`) | 600 s |
| Declared build (per cell) | 300 s |
| Playwright test (per cell) | 180 s |
| Kill grace (TERM→KILL) | 5 s |

Operators may override durations with `MUTEND_PREPARE_TIMEOUT_MS`,
`MUTEND_BUILD_TIMEOUT_MS`, `MUTEND_TEST_TIMEOUT_MS` and the npm cache with
`MUTEND_NPM_CACHE_DIR` (all clamped to documented ranges).

## Browsers

MutEnd never downloads browsers. Install the Chromium build required by your
locked Playwright version in the consumer project, e.g.
`npx playwright install chromium`, before running experiments. When
`PLAYWRIGHT_BROWSERS_PATH` is unset, MutEnd reuses the default
`~/.cache/ms-playwright` cache if it exists.
