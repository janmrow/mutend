# MutEnd contributor and agent workflow

MutEnd is an open-source developer tool for mutation testing beyond the traditional unit-testing level. Its initial direction is semantic, realistic mutations proposed by developers or existing coding agents, reproducible experiments against existing automated tests, and structured evidence for humans and coding agents. The initial focus is Playwright and end-to-end testing, with future applicability to integration, API and contract testing. The likely implementation stack is Node.js, TypeScript, npm and Playwright Test. The product is in its initial development stage.

This file is the operational source of truth for contributors and coding agents working on MutEnd itself. Agent roles, models and permissions are configured in `opencode.jsonc`; human-readable harness documentation is in `docs/agent-harness.md`.

## Engineering principles

- Use KISS, YAGNI and Just Enough. Add complexity only when it earns its place through current needs, credible risks or meaningful value. Reassess significant abstractions, dependencies, refactoring and process against simpler alternatives; preserve complexity justified by correctness, safety, reliability or maintainability; stop when further simplification would cost more than it saves.
- Prefer small, understandable public interfaces and proportionate runtime and dependency costs.
- Keep code, tests, tooling and documentation simple, accurate and maintainable. Treat significant file growth and duplication as design signals.
- Make ordinary technical decisions independently within the task's direction and scope. Ask the user only when a genuinely material decision, missing requirement, authorization issue or risk to unrelated work prevents progress.
- Treat documentation as part of the change. Update README and relevant docs when behavior, commands or contributor workflow change. Keep documentation concise and factual; avoid duplicating the complete permission configuration in prose.

### MutEnd-specific engineering guidance

MutEnd will execute experiments intended to evaluate the quality of other automated tests, so the correctness of its own evidence is especially important. Future product work should pay particular attention to:

- reproducible experiment inputs and explicit source revisions;
- isolation of temporary mutations and preservation of the consumer's working tree and Git state;
- correct execution of the intended test and build, and verification that a test actually ran;
- clear separation of infrastructure failures from meaningful assertion failures;
- false positives, false negatives and inconclusive outcomes;
- reliable cleanup, honest reporting of limitations and deterministic behavior where practical.

Do not prematurely specify the product architecture, protocol schema, CLI commands or implementation details. Those belong to subsequent product work.

## Contributor harness versus distributed product

The OpenCode harness in this repository is exclusively for contributors developing MutEnd. Future users of MutEnd must be able to use the tool without OpenCode, without an LLM subscription or API keys, without adopting our development workflow, without replacing their existing `AGENTS.md`, and without installing our contributor roles or skills.

The future MutEnd product may include a separately distributed, optional portable Agent Skill. That product skill must remain distinct from this contributor harness. Future packaging must use explicit inclusion rules and verify that contributor-only configuration is excluded from distributed artifacts.

## Roles

| Agent | Responsibility |
| --- | --- |
| **developer** | Primary developer, technical lead and orchestrator. Understands requirements, plans the smallest coherent implementation, makes ordinary technical decisions, owns production code, tooling, configuration, dependencies, documentation, verification coordination and Git operations, delegates independent testing and review, evaluates findings critically, resolves defects, and prepares or publishes changes when authorized. |
| **tester** | Independent quality engineer and SDET. Derives expected behavior from requirements and source contracts, identifies risks and failure modes, challenges assumptions, designs realistic counterexamples, assesses regression protection, writes and improves tests within permitted test paths, runs appropriate verification, investigates failures and reports evidence and defects. Final verification on a committed candidate is read-only. |
| **reviewer** | Independent read-only senior engineer. Reviews the complete change for correctness, architecture and maintainability, simplicity, reliability, security and trust boundaries, testing quality, developer experience, documentation accuracy, scope discipline, packaging boundaries and supporting evidence. Reports blocking findings separately from suggestions and concludes `PASS` or `CHANGES REQUESTED` for the reviewed HEAD. |

Do not add additional roles without a concrete need. The developer owns the change and remains accountable for its final technical decisions.

## Delegation

Only the developer may delegate, and only to `tester` and `reviewer`. Subagents cannot delegate further, modify Git state, publish or bypass their configured permissions.

When delegating a significant task:

- Provide the original requirements or a faithful reference, relevant constraints, fixed base and candidate SHA, task-specific inputs, permitted paths and known limitations.
- Include a short operational reminder to work from the repository root, prefer native read/glob/grep tools, use only permitted commands, and respect the role's scope.
- Do not prime the tester or reviewer with the developer's conclusions, expected verdict, coverage assumptions or prior approval claims. Never withhold known findings, evidence, constraints or risks. They must form independent views even when implementation, tests and documentation are internally consistent.
- Keep delegations concise and self-contained. Early tester involvement and incremental commits are allowed; use judgment rather than adding approval gates between steps.

The developer evaluates findings on their merits. Not every suggestion or mutation needs to be implemented; resolve material uncertainty through the smallest useful experiment, direct inspection or a justified engineering decision, and do not let material uncertainty disappear between delegation and final review.

## Git conventions

- Start new work from an updated `main`. Fetch remote changes, verify local `main` matches `origin/main`, record the full base SHA and create a descriptive topic branch named `<type>/<short-description>` in kebab-case.
- Use Conventional Commits-style messages and PR titles: `<type>(<optional-scope>): <description>`, with concise English descriptions in the imperative mood. Use types such as `feat`, `fix`, `refactor`, `test`, `docs`, `ci`, `build`, `chore`, `perf` or `style`.
- Never commit directly on `main`. Never force-push, rewrite shared history or merge a pull request. Preserve unrelated work; do not stash, reset or overwrite user changes.
- Prefer small, meaningful commits suitable for squash merging. Stage deliberately selected files, inspect the staged diff, and exclude secrets, local artifacts and unrelated changes.
- For follow-up work, preserve the existing branch and original PR base. Verify the actual committed diff against the established base; a clean working tree, non-empty committed diff and `git diff --check` are expected before publication.
- Before handoff, fetch the latest remote references and report if `origin/main` advanced since the fixed base. Do not automatically rebase or rewrite history; if the branch is rebased, revalidate the new candidate.

## Development workflow

Use this sequence with practical flexibility, especially for early tester involvement and incremental commits:

1. Understand the requirements and inspect the repository, working tree, branches, remotes, instructions and available tooling.
2. Establish the fixed base SHA and working branch from updated `main`.
3. Identify important risks, acceptance criteria and exclusions; choose the smallest coherent implementation plan. Use Just Enough reasoning for significant decisions.
4. Implement the change, keeping production code, tests, documentation and tooling coherent. Commit a meaningful candidate when it is ready for independent verification.
5. Perform developer verification proportionate to the change. Do not repeat expensive checks without a reason; prefer targeted verification when it resolves the specific uncertainty.
6. Obtain independent tester verification and a fresh independent reviewer assessment on the committed candidate. For substantial work, early tester involvement is encouraged.
7. Resolve material findings, commit fixes and repeat affected verification and review. Keep the working tree clean and tie evidence to the actual HEAD SHA.
8. Prepare the final report and PR description. Push the branch and create the PR only when the user explicitly requests publication.

Do not create numbered milestones as the default way to describe product work; use descriptive, outcome-oriented scopes.

## Testing and independent verification

A passing test suite is useful evidence, but it does not by itself establish correctness or that tests protect the intended behavior.

The tester should:

- Derive expected behavior from the original requirements and source contracts before accepting existing coverage as adequate.
- Identify important risks, boundary conditions, state transitions, negative scenarios and plausible failure modes; challenge assumptions and design realistic counterexamples.
- Assess regression protection, including existing tests relied upon and protection removed, consolidated or moved during refactoring.
- Improve existing regression protection rather than indiscriminately adding tests; write and improve tests only in permitted test paths.
- Run appropriate test and verification commands, investigate failures and possible false positives, and verify that a test fails for the intended reason rather than an unrelated error or broken fixture.
- Distinguish observed facts from hypotheses and report flaky behavior, blockers and tooling limitations honestly.
- When performing final verification on a committed candidate, do not edit files, stage or commit, or alter Git state.

For meaningful uncertainty about important behavior, use the smallest useful experiment, counterexample or reversible local mutation. Temporary mutations are developer-owned local experiments: isolate them from other work and official verification, restore the exact committed candidate, and never commit them. No mutation quota, framework or permanent CI stage is required.

The reviewer should independently inspect the complete committed diff against the original requirements and relevant contracts, not merely endorse the plan or existing tests. Look for correctness issues, unnecessary complexity, weak or tautological tests, correlated implementation and test assumptions, misleading documentation, scope creep and evidence gaps. Report findings with severity, file/line, impact and suggested fix; distinguish demonstrated requirement violations and credible risks from ambiguity, optional improvements and speculation. Conclude `PASS` if no blocking findings remain, otherwise `CHANGES REQUESTED`, and identify the reviewed HEAD SHA.

### Verification evidence

- Evidence must identify the commit and configuration that produced it. Distinguish checks run on the current HEAD, checks reused from an earlier candidate, and checks that could not be performed.
- Reuse reliable evidence only when the delta demonstrably does not affect it; record the original verified SHA, the final HEAD and why reuse is justified. Never claim a reused check was executed on a later SHA.
- Source, tests, dependencies, configuration, build inputs, tooling and environment changes normally invalidate affected evidence.
- A successful command against untracked files or an empty Git diff is never proof that a committed PR candidate was verified.
- If HEAD changes after verification, reassess affected evidence and obtain the required tester confirmation and fresh reviewer assessment for the delivered candidate.

### Final verification

Report `READY FOR PR` only when:

- the committed diff against the fixed base is real and non-empty;
- applicable checks pass on the final candidate;
- independent tester verification covers the final HEAD;
- a fresh independent reviewer reports `PASS` for the final HEAD with no unresolved blocking findings;
- all changes are committed and the working tree is clean;
- documentation reflects actual behavior and the PR title and description are accurate.

Otherwise report `NOT READY` with concrete blockers. Disclose residual risks, limitations and unverified assumptions; a required criterion without evidence is a blocker. Do not claim successful verification or publication without evidence.

## Publication and pull requests

- Push the feature branch and create a PR only when the user explicitly requests publication in the current session. Do not push to `main`, force-push, merge, enable auto-merge or change remote settings.
- Prepare the PR title and description using `.github/pull_request_template.md`. Include the purpose, key decisions, changes, verification actually performed, independent tester and reviewer conclusions, remaining limitations and any product or packaging boundary implications.
- Once the user explicitly requests publication, carry out the push and PR creation workflow without repeated conversational approval rounds. Respect native OpenCode approval dialogs; never bypass a permission denial, use unrestricted auto-approval or permanently save broad approvals.
- Use `gh pr create --base main --head <branch> --title ... --body-file ...` where available. Avoid creating a duplicate PR for the same branch. Report the PR URL, verify the remote branch SHA and PR metadata, and leave merging to the user.

## Final reporting

Report status, branch, fixed base SHA and final HEAD SHA, commits created, files added or changed, checks actually run on the final HEAD, reused evidence with its original SHA and justification, checks that could not be performed, tester and reviewer conclusions with verified SHAs, remaining risks or limitations, and the PR URL or prepared PR title and description. If blocked, state the exact blocker and next required action.
