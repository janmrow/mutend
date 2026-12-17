# MutEnd protocol v1

MutEnd experiments and reports are JSON documents validated against the
schemas shipped in `schemas/`:

- `schemas/experiment-v1.json` — the experiment contract.
- `schemas/report-v1.json` — every report the CLI emits (check/run, success
  and error variants).

This document is the human-readable summary; the schemas are authoritative.

## Experiment

```json
{
  "version": 1,
  "id": "delivery-slot-price",
  "base": "0123456789abcdef0123456789abcdef01234567",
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

Rules:

- `version` is the integer `1`. Unknown properties are rejected everywhere.
- `id` is a short kebab-case identifier (`^[a-z0-9][a-z0-9_-]*$`, max 64).
- `base` is the full lowercase Git object ID of the consumer repository
  (40 hex chars for SHA-1 repositories, 64 for SHA-256). At preflight it must
  equal the repository `HEAD`; stale bases are rejected with the resolved
  HEAD reported back. Get it with `git rev-parse HEAD`.
- `intent`, `oracle`, `expectedChange` are the human meaning of the
  experiment (bounded, single-line text). `oracle` names where the expected
  behavior comes from — keep it independent of the implementation.
- `build` is `null` or the literal name of one existing npm script
  (`^[A-Za-z0-9][A-Za-z0-9:_-]{0,63}$`). No shell fragments, no environment
  bags, no executable paths. Scripts with `pre`/`post` lifecycle companions
  are rejected.
- `test.project` is the exact Playwright project name. `test.file` is a
  repository-relative `*.spec.*`/`*.test.*` path under `tests/` or `e2e/`.
  `test.title` is the exact logical test title (leaf title, without describe
  prefixes). `test.assertionLine` is the 1-based line of the target
  `expect(...)` call in the original file.
- `mutation` is one exact literal replacement in one production file under
  `src/`, `lib/` or `app/` (JS/TS family, CSS, HTML). `before` must occur
  exactly once at the pinned revision, must be non-empty, and must differ
  from `after`. `after` may be empty (deletion). Replacement is literal —
  regular expressions and `$`-substitution tokens are not interpreted.
- `candidate` (optional) is one exact literal replacement restricted to the
  selected test file. `candidate.assertionLine` is the 1-based line of the
  target assertion **in the candidate file** (after the edit). Candidates
  typically strengthen an assertion or change test data to distinguish the
  correct and faulty behaviors; the candidate is not a production mutation.

Paths in the protocol are always repository-relative, `/`-separated, without
traversal, hidden segments or backslashes. Files containing spaces are fine.

## Report

Every `check`/`run` invocation produces one versioned report object. With
`--json` it is the only thing on stdout. Key fields:

- `status`: `ok` | `error` | `inconclusive` | `interrupted`.
- `exitCode`: 0, 1, 2, 130 or 143 (see CLI docs).
- `reasonCode`: stable snake_case code (`preflight_ok`, `stale_base`,
  `invalid_baseline`, `test_timeout`, `server_reuse`, …).
- `experimentDigest`: SHA-256 of the exact experiment bytes read.
- `base` / `resolvedBase`: declared and actual HEAD commit IDs.
- `lockfileDigest`, `playwrightVersion`, `mutendVersion`, `nodeVersion`.
  `playwrightVersion` is the version locked in `package-lock.json` (the single
  supported npm lockfile; a tracked `npm-shrinkwrap.json` is rejected with
  `conflicting_lockfile` because npm would let it override the lockfile).
  It is verified against the version `npm ci` actually installs (a mismatch
  there is a preparation error, exit 1) and against the effective reporter
  version in each cell (a mismatch there is inconclusive, exit 2). Both
  report `playwright_version_mismatch` and neither is ever conclusive.
- `preview`: mutation/candidate literals with before/after SHA-256 hashes.
- `plannedSequence`, `maxTestExecutions`.
- `cells`: per-cell outcomes (`passed`, `failed_at_target`, `inconclusive`,
  `not_run`) with reason codes, a bounded sanitized `diagnostic` explanation
  (the stable `reasonCode` remains the primary machine contract), and bounded
  expected/received display excerpts. The confirmation `fingerprint` is
  digested from the complete normalized assertion evidence *before* those
  display excerpts are truncated, so differences past an excerpt limit still
  count as different failures. Normalization preserves meaningful values
  (routes, URLs, endpoint paths, business data and internal whitespace) and
  removes only identifiable execution noise: ANSI codes, source
  `file:line:column` locations, and paths matching MutEnd's own temporary
  workspace shape (`mutend-XXXXXX/cell-*`). Application values that merely
  contain "/mutend-" are preserved. Materially truncated reporter evidence (omitted steps
  or errors) is inconclusive (`evidence_incomplete`); truncated message text
  carries a completeness digest so confirmation can still distinguish
  messages that differ past the reporter's bound.
- `observation`: `detected_at_target` | `no_detection_observed` |
  `improvement_observed` | `no_improvement_observed` | `inconclusive`.
- `activation`: per-pair evidence — `differential_observed` when a target
  failure separates correct from mutated code, otherwise `unverified`. A
  passing mutant test never proves the mutated path executed.
- `repeatability`: `not_checked` | `reproduced` | `inconsistent`.
- `semanticReviewRequired`: always `true` — a human decides whether the
  mutation is a realistic defect and whether a candidate should be adopted.
- `cleanup`, `stage`, `durations`, `warnings`, `limitations`, `nextAction`.

Reports contain no full source files, no environment data and no unbounded
logs. Bounded assertion excerpts may still contain sensitive project data —
review reports before sharing them.

## Exit codes

| Code | Meaning |
| ---- | ------- |
| 0 | Successful preflight, or a completed conclusive comparison. A conclusive "no detection" still exits 0. Exit 0 never means "the test is strong". |
| 1 | Invalid input, unsupported prerequisites, setup failure, or internal tool error. |
| 2 | The experiment was attempted but the result is inconclusive. |
| 130 | Interrupted by SIGINT after cleanup. |
| 143 | Interrupted by SIGTERM after cleanup. |
