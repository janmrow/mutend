# MutEnd contributor and agent workflow

MutEnd is an open-source developer tool for semantic mutation testing and experimental verification of automated test effectiveness beyond traditional unit testing. Its initial direction is realistic, semantic mutations proposed by developers or existing coding agents, reproducible experiments against existing automated tests, and structured evidence for humans and coding agents. The initial focus is Playwright and end-to-end testing, with future applicability to integration, API and contract testing. The intended implementation stack is Node.js 24 LTS, TypeScript, ESM, npm, a lightweight CLI using Node.js built-in APIs, `node:test`/`node:assert`, JSON/JSON Schema and Playwright Test as the first supported integration. The product is in its initial development stage.

This file is the operational source of truth for contributors and coding agents working on MutEnd itself. Agent roles, models and permissions are configured in `opencode.jsonc`; human-readable harness documentation is in `docs/agent-harness.md`.

## Engineering principles

- Use KISS, YAGNI and Just Enough. Add complexity only when it earns its place through current needs, credible risks or meaningful value. Reassess significant abstractions, dependencies, refactoring and process against simpler alternatives; preserve complexity justified by correctness, safety, reliability or maintainability; stop when further simplification would cost more than it saves.
- Prefer small, understandable public interfaces and proportionate runtime and dependency costs.
- Keep code, tests, tooling and documentation simple, accurate and maintainable. Treat significant file growth and duplication as design signals.
- Make ordinary technical decisions independently within the task's direction and scope. Ask the user only when a genuinely material decision, missing requirement, authorization issue or risk to unrelated work prevents progress.
- Treat documentation as part of the change. Update README and relevant docs when behavior, commands or contributor workflow change. Keep documentation concise and factual; avoid duplicating the complete permission configuration in prose.

### MutEnd-specific engineering guidance

MutEnd will evaluate whether other automated tests provide useful regression protection. Incorrect behavior in MutEnd could therefore generate misleading evidence and false confidence in another project's quality. Future product work should use a proportionate, evidence-driven approach:

- Separate expected behavior, observed execution results, interpretation and hypotheses about the underlying cause. A plausible explanation must not overwrite contradictory evidence. A successful process exit does not prove the intended test executed; a failed process does not prove the intended regression was detected; a surviving mutation does not automatically establish a test defect.
- Where meaningful, use positive controls (demonstrating that a known, relevant defect is detected under controlled conditions) and negative controls (demonstrating that unrelated failures, invalid experiments or correct behavior are not falsely interpreted as successful defect detection).
- Recognise and report inconclusive outcomes, including an invalid baseline, a skipped test, no tests executed, a broken build, infrastructure failure, an unrelated assertion failure, a timeout, an inactive mutation, an unexpected test selection or an inconsistent repeated experiment.
- When evaluating a proposed improvement to regression protection, consider the complete comparison where appropriate: original and mutated implementation against original and improved tests. Verify that the improved test passes against the original implementation and fails for the intended reason against the same mutant. Treat this as a useful experimental method, not a mandatory procedure for every change.
- Preserve consumer repositories, working trees, indexes and unrelated local changes. Prefer disposable, explicitly owned experimental environments; keep temporary mutations separate from the official candidate under verification; verify that execution uses the intended source revision and build; treat external project code, scripts, fixtures and test output as potentially untrusted inputs; avoid unintended credential inheritance; apply bounded execution and reliable cleanup; never claim complete isolation merely because an experiment uses a temporary directory or Git worktree.
- Keep experiment inputs reproducible and explicit about source revisions, separate infrastructure failures from meaningful assertion failures, handle false positives, false negatives and inconclusive outcomes honestly, disclose limitations and prefer deterministic behavior where practical.

The developer may perform controlled temporary experiments directly or through the tester; the tester may implement automated tests and fixtures that exercise isolation and verification behavior through designated test infrastructure; the reviewer assesses the adequacy of the isolation and supporting evidence. Do not prematurely specify the product architecture, protocol schema, CLI commands or isolation implementation details. Those belong to subsequent product work.

## Contributor harness versus distributed product

The OpenCode harness in this repository is exclusively for contributors developing MutEnd. Future users of MutEnd must be able to use the tool without OpenCode, without an LLM subscription or API keys, without adopting our development workflow, without replacing their existing `AGENTS.md`, and without installing our contributor roles or skills.

The future MutEnd product may include a separately distributed, optional portable Agent Skill. That product skill must remain distinct from this contributor harness. Future packaging must use explicit inclusion rules and verify that contributor-only configuration is excluded from distributed artifacts.

## Roles

| Agent | Responsibility |
| --- | --- |
| **developer** | Primary developer, technical lead and orchestrator. Understands requirements, plans the smallest coherent implementation, makes ordinary technical decisions, owns production code, tooling, configuration, dependencies, documentation, verification coordination and Git operations, delegates independent testing and review, evaluates findings critically, resolves defects, may run controlled temporary experiments, maintains the harness when explicitly tasked, and prepares or publishes changes when authorized. |
| **tester** | Independent quality engineer and SDET. Derives expected behavior from requirements and source contracts, identifies risks and failure modes, challenges assumptions, designs realistic counterexamples, assesses regression protection, writes and improves tests and fixtures within permitted test paths, runs the trusted repository test command, investigates failures and reports evidence and defects. Covers CLI behavior, exit codes, stdio, JSON output, invalid input, filesystem and temporary-directory behavior, isolated Git repositories, consumer preservation, subprocesses, timeouts, cleanup, mutation isolation, experiment validity, packaging, installed CLI behavior and real test runner integration. Test authoring is separate from final read-only verification. |
| **reviewer** | Independent read-only senior engineer whose primary responsibility is inspection: requirements, source code, complete committed diffs against the established base, architecture, tests and assertions, fixtures, configuration, documentation, execution evidence, failure diagnostics, packaging and trust boundaries. Does not implement fixes, execute project-defined scripts, mutate Git state or delegate. When a concern requires execution, specifies the concrete concern, smallest useful reproduction, expected discriminating result and evidence required; the developer arranges the experiment directly or through the tester and provides the evidence, which the reviewer evaluates independently. Reports blocking findings separately from suggestions and concludes `PASS` or `CHANGES REQUESTED` for the reviewed HEAD. |

Do not add additional roles without a concrete need. The developer owns the change and remains accountable for its final technical decisions.

## Delegation

Only the developer may delegate, and only to `tester` and `reviewer`. Subagents cannot delegate further, modify Git state, publish or bypass their configured permissions.

When delegating a significant task:

- Provide the original requirements or a faithful reference, relevant constraints, fixed base and candidate SHA, task-specific inputs, permitted paths and known limitations.
- Include a short operational reminder to work from the repository root, prefer native read/glob/grep tools, use only permitted commands, and respect the role's scope.
- Do not prime the tester or reviewer with the developer's conclusions, expected verdict, coverage assumptions or prior approval claims. Never withhold known findings, evidence, constraints or risks. They must form independent views even when implementation, tests and documentation are internally consistent.
- Keep delegations concise and self-contained. Preserve relevant evidence, exact failures and unresolved uncertainty without copying large raw logs between agents. Early tester involvement and incremental commits are allowed; use judgment rather than adding approval gates between steps.
- Keep responsibilities complementary: the developer owns implementation and technical decisions, the tester owns experimental verification and regression protection, and the reviewer owns independent critical assessment. The developer should not routinely repeat the tester's complete verification work, and the reviewer should not routinely repeat execution already completed by the developer or tester. When the reviewer needs execution to assess a concern, specify the smallest discriminating experiment and evaluate the resulting evidence independently; do not require a separate execution round merely to repeat completed checks.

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
5. Perform developer verification proportionate to the change. Prefer targeted verification when it addresses the specific uncertainty; repeat full-suite checks only when justified by risk, meaningful changes or evidence gaps. Do not routinely repeat the complete verification work owned by the tester.
6. Obtain independent tester verification and a fresh independent reviewer assessment on the committed candidate. For substantial work, early tester involvement is encouraged.
7. Resolve material findings, commit fixes and repeat affected verification and review proportionately. A fresh reviewer assesses the complete delivered candidate; material changes after verification trigger re-verification of affected evidence. Keep the working tree clean and tie evidence to the actual HEAD SHA.
8. Prepare the final report and PR description. Push the branch and create the PR only when the user explicitly requests publication; for an existing PR, update its description rather than creating a new PR.

Do not create numbered milestones as the default way to describe product work; use descriptive, outcome-oriented scopes.

## Testing and independent verification

A passing test suite is useful evidence, but it does not by itself establish correctness or that tests protect the intended behavior.

The tester owns experimental verification and regression protection. It should:

- Derive expected behavior from the original requirements and source contracts before accepting existing coverage as adequate.
- Identify important risks, boundary conditions, state transitions, negative scenarios and plausible failure modes; challenge assumptions and design realistic counterexamples.
- Assess regression protection, including existing tests relied upon and protection removed, consolidated or moved during refactoring.
- Improve existing regression protection rather than indiscriminately adding tests; write and improve tests and fixtures only in permitted test paths.
- Run the trusted repository test command, investigate failures and possible false positives, and verify that a test fails for the intended reason rather than an unrelated error or broken fixture.
- Distinguish observed facts from hypotheses and report flaky behavior, blockers and tooling limitations honestly.
- During final verification on a committed candidate, do not edit files or test expectations, stage or commit, or alter Git state. Test authoring and final verification are separate activities: the configuration permits test-path edits and the repository test command generally, while the read-only final-verification requirement is enforced by workflow instructions rather than by a separate phase-specific permission. Prefer controlled execution through trusted repository test commands and dedicated test-support code; do not expect arbitrary Node evaluation, unrestricted shell access, Git mutation or unrestricted external-directory access.

For meaningful uncertainty about important behavior, use the smallest useful experiment, counterexample or reversible local mutation. Temporary mutations are developer-owned local experiments: isolate them from other work and official verification, restore the exact committed candidate, and never commit them. The developer may perform controlled temporary experiments and the tester may implement automated tests that exercise such behavior through designated test infrastructure; the reviewer assesses the adequacy of the isolation and evidence. No mutation quota, framework or permanent CI stage is required.

The reviewer owns independent critical assessment. It should independently inspect the complete committed diff against the original requirements, established base and relevant contracts, not merely endorse the plan or existing tests. Look for correctness issues, unnecessary complexity, weak or tautological tests, correlated implementation and test assumptions, misleading documentation, scope creep, inadequate isolation and evidence gaps. Do not routinely repeat execution already performed by the developer or tester. When a concern requires execution, specify the concrete concern, the smallest useful reproduction, the expected discriminating result and the evidence required; the developer arranges the experiment directly or with the tester and supplies the result. Report findings with severity, file/line, impact and suggested fix; distinguish demonstrated requirement violations and credible risks from ambiguity, optional improvements and speculation. Conclude `PASS` if no blocking findings remain, otherwise `CHANGES REQUESTED`, and identify the reviewed HEAD SHA.

### Verification evidence

- Evidence must identify the commit and configuration that produced it. Distinguish checks run on the current HEAD, checks reused from an earlier candidate, and checks that could not be performed.
- Expensive checks may be reused when the verified SHA, relevant inputs and environment remain applicable; prefer targeted verification when it adequately resolves a specific uncertainty, and justify full-suite repetition by risk, meaningful changes or evidence gaps. Never claim a reused check was executed on a later SHA: record its original verified SHA, the final HEAD and why reuse is justified.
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

- Push a feature branch, create a PR or update an existing PR only when the user explicitly requests publication in the current session. Publication, credential changes and remote-state changes are approval-gated: `git push` (including Git global-option forms), GitHub CLI operations other than common read-only inspection, `npm publish`/`npm unpublish`, `npm login`/`npm logout` and container login/push still require native approval. Destructive remote operations such as PR merging, repository or release deletion (including `gh api` DELETE methods) are hard-denied for agents. Do not push to `main`, force-push, merge, enable auto-merge or change remote settings.
- Prepare or update the PR title and description using `.github/pull_request_template.md`. Include the purpose, key decisions, changes, verification actually performed, independent tester and reviewer conclusions with SHAs, remaining limitations and any product or packaging boundary implications.
- Once the user explicitly requests publication, carry out the push and PR creation or update workflow without repeated conversational approval rounds. For an existing PR, preserve the branch and original base, update the description with approval-gated `gh pr edit` after successful verification, and never create a duplicate PR. Ensure the description reflects the actual final implementation, verification evidence and final HEAD SHA, and remove obsolete claims. Respect native OpenCode approval dialogs; never bypass a permission denial, use unrestricted auto-approval or permanently save broad approvals.
- Report the PR URL, verify the remote branch SHA and PR metadata, and leave merging to the user.

## Final reporting

Report status, branch, fixed base SHA and final HEAD SHA, commits created, files added or changed, checks actually run on the final HEAD, reused evidence with its original SHA and justification, checks that could not be performed, tester and reviewer conclusions with verified SHAs, remaining risks or limitations, and the PR URL or prepared PR title and description. If blocked, state the exact blocker and next required action.
