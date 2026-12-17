---
name: mutend
description: Design and verify a reproducible MutEnd mutation experiment for Playwright tests. Use when asked whether an existing test would detect a realistic defect, when proving a proposed test improvement actually catches a specific regression with the same mutation, or when interpreting a surviving mutant. Produces one literal production mutation, one pinned-commit experiment JSON, and an evidence-based interpretation; MutEnd CLI owns execution.
---

# MutEnd — proving a test catches a realistic defect

MutEnd answers one narrow question: *would this selected Playwright test detect this specific realistic defect — and does a proposed test improvement change that result under the same mutation?* The CLI owns reproducible execution, isolation and evidence. You own domain understanding, mutation design and final interpretation.

## Workflow

1. **Read the requirement and the relevant diff.** State the intended behavior in one sentence, independent of the implementation.
2. **Pick one material behavioral risk.** Small and specific beats broad.
3. **Locate existing tests first.** Assume nothing about coverage; find the test that should protect this behavior.
4. **Establish an oracle independent of implementation details** (spec, README, contract, manual calculation). Never derive "expected" from the code under test.
5. **Design one realistic production defect**: a plausible mistake a developer could actually make. Keep it to a single literal replacement in one production file.
6. **Choose distinguishing data.** Ask: which input makes correct and faulty behavior differ observably? Weak data that masks the defect is the most common reason a mutant survives.
7. **Identify the existing assertion** that should fire. Note its exact 1-based line (`assertionLine`) at the pinned revision. Keep the target `expect` as the only distinct expect on that line — several expects sharing one line cannot be attributed unambiguously in v1 and are reported inconclusive.
8. **Construct the experiment** (protocol below) and pin `base` to the full current HEAD: `git rev-parse HEAD`.
9. **Preflight first**: `mutend check experiment.json --repo .` Fix every preflight error before running.
10. **Run the smallest useful comparison**: `mutend run experiment.json --repo .` (add `--confirm` when the result will support a decision).
11. **Interpret evidence and alternatives before concluding** (see below).
12. **Propose the smallest meaningful test improvement** — a stronger assertion or more distinguishing data. Keep the test title and requirement unchanged.
13. **Replay the same production mutation** against the candidate (that is exactly what cells C/D do).
14. **Review the actual failure reason**: expected vs received at the declared line, not just exit codes.
15. **Report scope and limits**: one test, one mutation, one revision. Recommend adopting the candidate only after semantic review; permanent test edits are a separate, authorized change — never edit the consumer checkout as part of running an experiment.

## Experiment protocol (v1)

```json
{
  "version": 1,
  "id": "kebab-case-name",
  "base": "<full lowercase commit SHA of the consumer HEAD>",
  "intent": "The behavior that must hold, in one sentence.",
  "oracle": "Where the expected behavior comes from (spec/doc/contract).",
  "expectedChange": "What the mutation observably breaks.",
  "build": null,
  "test": {
    "project": "<playwright project name>",
    "file": "e2e/example.spec.ts",
    "title": "<exact logical test title>",
    "assertionLine": 7
  },
  "mutation": { "file": "src/example.ts", "before": "<exact literal text>", "after": "<replacement>" },
  "candidate": { "before": "<exact literal in the test file>", "after": "<replacement>", "assertionLine": 7 }
}
```

- `candidate` is optional. It edits only the selected test file — typically a stronger assertion *or* more distinguishing input data. It is never a second production mutation.
- `build` is `null` or the literal name of one existing npm script (no shell fragments).
- Mutation target: one existing UTF-8 production file under `src/`, `lib/` or `app/`. Test target: an existing `*.spec.*`/`*.test.*` file under `tests/` or `e2e/`.
- `before` must occur **exactly once** in the pinned file. Use the smallest unique literal; include surrounding context when needed.

## Reading results

Cells: **A** original/original · **B** mutated/original · **C** original/candidate · **D** mutated/candidate.

- `detected_at_target` — the original test already catches this defect.
- `no_detection_observed` — the original test passed on the mutant. This is an observation about one test and one mutation, not a suite-wide gap.
- `improvement_observed` — candidate passes on correct code (C) and fails at its assertion on the mutant (D).
- `no_improvement_observed` — candidate also passes on the mutant.
- `inconclusive` — the experiment itself is invalid (broken baseline/build, infra failure, wrong selection, missing target assertion, timeout…). Never reinterpret infrastructure failures as detection.

An undetected mutation may mean: weak assertion · poor distinguishing data · the path was never exercised · mocking bypassed the behavior · an equivalent/irrelevant mutation · an incorrect expectation · an unstable environment · an invalid experiment. Check these before claiming a test defect.

Always distinguish **production mutations**, **test-input changes** and **response-fixture modifications**. Changing only a stubbed API response does not demonstrate a production defect; the mutation must alter production behavior that the selected test actually exercises.

## Mutation ideas catalog

Swapped associations (prices↔slots, sender↔recipient) · wrong temporal windows · stale state shown as current · removed validation guards · boundary/equality regressions (`>` vs `>=`) · missing data presented as valid · incorrect fallbacks · false success after an error · incorrect precedence · wrong ordering/selection · wrong unit/value mapping · masked conditions (weak test data hiding a missing check).

## Boundaries

- Do not invent conclusions or overwrite CLI results; quote reason codes and cell outcomes.
- Do not claim suite-wide coverage gaps, application correctness, or a mutation score from one experiment.
- Do not require a quota of mutants. One well-chosen defect, replayed identically, is the method.
- Respect the host project's permissions for editing, execution and publication. MutEnd experiments never modify the consumer checkout; adopting a candidate is a separate authorized change.
- Two identical runs (`--confirm` reproduced) do not prove flake-freedom.

## Manual use

Install the skill wherever your agent loads skills from, or read this file directly in a session. No registration, provider configuration or install scripts are involved. A typical session:

```bash
mutend check experiment.json --repo .
mutend run experiment.json --repo . --confirm
mutend run experiment.json --repo . --json   # machine-readable report
```
