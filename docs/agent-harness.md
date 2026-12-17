# Agent harness

This repository includes a small OpenCode development harness for contributors working on MutEnd itself. `opencode.jsonc` defines the project agents, models and permissions; `AGENTS.md` is the operational workflow loaded into primary and child sessions. It is contributor tooling, not part of the distributed MutEnd product.

## How it works

OpenCode V2 loads project configuration from `opencode.jsonc` and project instructions from `AGENTS.md`. The harness defines three project agents:

- `developer` is the default primary agent and the only role allowed to delegate. It has broad local edit and shell autonomy for implementation, verification and Git work, with approval-gated publication and remote-state changes and hard-denied risky operations.
- `tester` is an independent quality engineering subagent for CLI and software-quality testing. It can read and search the repository, author and improve tests and fixtures in permitted test paths, and run the trusted repository test command `npm test`. It cannot edit production code, configuration, dependencies or CI, mutate Git state, delegate or publish. Final verification on a committed candidate must be read-only.
- `reviewer` is an independent read-only, inspection-oriented senior engineering reviewer. It can inspect requirements, source code, the complete committed diff against the established base, architecture, tests and assertions, fixtures, configuration, documentation, execution evidence, failure diagnostics, packaging and trust boundaries, and run safe Git inspection and read-only diagnostics. It cannot edit files, execute project-defined npm scripts, mutate Git state or delegate. When a concern requires execution, it specifies the concrete concern, the smallest useful reproduction, the expected discriminating result and the evidence required; the developer arranges that experiment directly or through the tester and supplies the result, which the reviewer evaluates independently. A separate execution round is not required merely to repeat checks already completed.

Built-in `build`, `plan`, `general` and `explore` agents are disabled so the project roles are explicit. Hidden internal OpenCode session helpers remain available. Project policies restrict model providers to `opencode-go`.

## Starting a development session

1. Ensure you have OpenCode V2 installed and are authenticated for OpenCode Go access.
2. Start OpenCode from the repository root with project configuration enabled. If your environment sets `OPENCODE_DISABLE_PROJECT_CONFIG=1`, unset it for that process.
3. Confirm the new session uses `developer` as the primary agent and the configured models are available.
4. Give the developer the task requirements, constraints and any fixed references. The developer owns ordinary implementation decisions and delegates testing and review as needed.

Configuration changes are watched live, but a session stores its selected agent and model. Changing `default_agent` affects new sessions only. After changing roles or permissions, start a fresh session and verify the effective configuration rather than assuming an existing session reloaded it.

## OpenCode Go access

The project models are served through OpenCode Go:

- `opencode-go/muse-ember-1.1` with reasoning effort `max` for the developer;
- `opencode-go/deepseek-v4.1-flash` with reasoning effort `max` for the tester;
- `opencode-go/glm-5.3` with reasoning effort `max` for the reviewer.

OpenCode Go access is provided by your OpenCode account or credentials; no project secrets are stored in this repository. Policies deny all other providers for this project.

## Agent responsibilities

- **developer**: technical lead and orchestrator. Plans the smallest coherent change, implements production code, tooling, configuration and documentation, performs proportionate developer verification, delegates independent testing and review, resolves material findings, owns Git operations, may run controlled temporary experiments and prepares publication. It may edit the harness itself when explicitly tasked with harness maintenance.
- **tester**: independent SDET focused on MutEnd's future CLI and quality-engineering needs. Derives expected behavior and risks from requirements and contracts, challenges assumptions, assesses regression protection, writes and improves tests and fixtures within permitted paths, runs the trusted repository test command and reports evidence and defects. It is suited to testing CLI arguments, exit codes, stdout/stderr, machine-readable JSON, invalid inputs, filesystem and temporary-directory behavior, isolated Git repositories, consumer preservation, subprocesses, timeouts and cleanup, mutation isolation, experiment validity, packaging, installed CLI behavior and integration with real test runners. It does not edit production code, repository configuration, dependencies or CI and does not mutate Git state or delegate. Test authoring and final verification are separate activities; final verification of a committed candidate is read-only.
- **reviewer**: independent read-only reviewer. Reviews the complete committed change against the original requirements, established base and relevant contracts for correctness, architecture, simplicity, reliability, security, testing quality, documentation accuracy, isolation, scope and evidence, and reports `PASS` or `CHANGES REQUESTED` for a specific HEAD SHA. It does not implement fixes, execute project-defined scripts, change Git state or delegate.

`AGENTS.md` defines the operational workflow, delegation expectations, evidence rules and publication conventions.

## Model selection

The developer is the default primary agent with model `opencode-go/muse-ember-1.1#max`. The tester uses `opencode-go/deepseek-v4.1-flash#max`; the reviewer uses `opencode-go/glm-5.3#max`.

OpenCode V2 does not retain a `#variant` in the root `model` setting. The root model is therefore `opencode-go/muse-ember-1.1`, with `reasoningEffort: "max"` configured under `providers.opencode-go.models.muse-ember-1.1.settings`; agent-specific model references select `#max` explicitly. Check the installed OpenCode catalog before changing model identifiers or variants, and do not silently substitute a different model. If a model or variant is unavailable, update the configuration and documentation deliberately and verify the effective agents.

## Permissions and limitations

The developer is configured for convenient local autonomy: editing project files, broad shell access for ordinary development, Git inspection and topic-branch work, tests, builds, Node.js/npm commands, diagnostics and temporary work under `/tmp` are allowed without repeated prompts. Publication, credential changes and GitHub remote-state changes remain approval-gated: `git push` (including Git global-option forms such as `git -C ... push`), GitHub CLI operations other than common read-only inspection (and `gh api` commands using an explicit method, input or field flag), `npm publish`/`npm unpublish`, `npm login`/`npm logout`/`npm adduser`, common npm registry/credential commands (owner/access/dist-tag/deprecate/token), and container login and pushes (including `docker image push` and `docker buildx ... --push`) use `ask`, so OpenCode's native approval dialog still applies. Common read-only `gh` inspection in its ordinary post-subcommand form such as `pr`/`issue`/`repo`/`release`/`run`/`workflow` views and lists, `search`, `status` and ordinary `gh api` reads remains allowed; mutations such as `gh pr edit`, `close`, `comment` or `review`, issue changes, release uploads, repository edits, secret changes, workflow runs and credential-related `gh auth` operations (with token-display flags hard-denied) are approval-gated. Once the user explicitly requests publication in the conversation, the developer proceeds through the workflow without asking the same conversational question again.

Meaningful safeguards remain:

- hard-denied by project policies: force pushes, destructive push refspecs and common pushes to `main` (including Git global-option forms), PR merging via CLI or REST, repository/release deletion and `gh api` DELETE methods, privilege escalation, Git `--output` writes, `git credential` subcommands, `gh auth token` and token-showing `gh auth status` flags, and common credential-file reads or edits, including `.npmrc`;
- approval-gated by the developer's permissions: publication, credential and remote-state changes, global npm installations (including `npm link` and `--location=global` forms) and configuration changes, global/system Git configuration, and recursive or destructive filesystem and Git operations such as common `rm` flag combinations, `git reset --hard`, `git clean`, `git stash drop`/`clear`, destructive `git branch`/`git restore`/`git switch` forms and `git checkout` (except `git checkout -b` branch creation);
- `external_directory` is `ask` by default; only `/tmp` and `/tmp/*` are allowed for the developer;
- the tester and reviewer use explicit deny-all allowlists. The tester may edit only test files and fixtures under `test/`, `tests/`, `*.test.*` and `*.spec.*`, and run the exact repository test command `npm test`. The reviewer has no edit tool and no project-defined npm script execution. Neither can mutate Git state, install dependencies, publish or delegate. Both may use read-only web fetch/search, routine version/OpenCode diagnostics and safe read-only Git inspection;
- OpenCode's default `.env` read rule asks for approval; `.env.example` remains readable.

Additional tester permissions for new package scripts or test directories should be added when those exist rather than pre-allowing speculative commands; raw test-runner flags are avoided because options such as snapshot updates can modify sources. The tester's test-path edits and `npm test` access are enforced by configuration; the requirement that final verification does not modify tracked files or test expectations is a workflow instruction, because the configuration permits test authoring and test execution generally. The reviewer has no edit tool and cannot execute project-defined npm scripts by configuration; however shell redirection and the other shell-scanner limits below mean filesystem read-only behavior is a guardrail and workflow expectation, not a configuration-enforced boundary. `npm test` and test-support code can still run trusted repository code that writes files or spawns subprocesses, so final verification depends on disciplined instructions and evidence, not on the permission rules alone.

Permissions are guardrails, not a security sandbox. Shell commands run with the host user's authority, and the built-in shell scanner and wildcard patterns have limits: compound commands are checked segment by segment, but shell wrappers and indirection such as `command` or `env`, aliases, functions, redirection, command substitution, dynamic evaluation, scripts, alternative interpreters and combined or unusual flag spellings are not reliably isolated. The policy patterns catch common dangerous forms rather than every possible spelling; for example, a bare `git push` does not name a branch, so protected-branch protection there relies on the approval gate and the topic-branch workflow. Some approval patterns cover common variants such as Git global options (`-C`, `--git-dir`) and reordered flags, but not every permutation; read-only `gh` allow rules match ordinary command forms, so flags placed before the subcommand may still require approval. `ask` is an approval prompt, not a hard block; choosing **Allow always** saves a project-scoped allow rule. Never bypass a permission denial, use unrestricted auto-approval or permanently save broad approvals. Use a container, VM or separate user for untrusted code; temporary directories and Git worktrees do not by themselves provide complete isolation, and if pushes must be impossible by accident, a pre-push hook is stronger than a policy pattern.

## Verifying the effective configuration

Useful checks with OpenCode V2:

- `opencode --version` confirms the installed version.
- `opencode models` lists available models and their provider identifiers.
- `opencode debug config` lists configuration sources; keep sensitive local output private.
- `opencode debug agents` shows the effective merged agents, models and permissions, including disabled and hidden agents.

Add `--standalone` to these debug commands when you want a private process that definitely loads the project configuration rather than a shared background service. The tester and reviewer may run `opencode --version`, `opencode models --standalone` and `opencode debug agents --standalone` as read-only diagnostics; broader OpenCode commands remain outside their allowlists.

For runtime verification, start a fresh process with project configuration enabled and confirm the default agent and resolved model. Use harmless inspection commands and, where useful, a disposable temporary repository with a minimal `package.json` and harmless scripts to check delegation, restricted edits, approval behavior and that the reviewer cannot execute project-defined build or test scripts while the tester can edit a permitted test path and run `npm test`. Do not attempt destructive commands, secret access, publication or remote changes merely to test restrictions. Configuration inspection, actual runtime observations and behavior that could not be verified should be reported separately.

## Maintaining the harness

Keep the harness minimal. When changing roles, models, permissions or workflow, update `opencode.jsonc`, `AGENTS.md` and this document together, then verify the effective configuration with the installed OpenCode version. Prefer a small, working configuration over extra abstractions, permanent verification scripts or additional agents. The developer may maintain the harness when explicitly tasked; there are no permanent self-edit restrictions.

Do not add complexity or speculative permission exceptions for hypothetical future needs. If a new command or permission is needed for product work, add it when the need is concrete and keep the policy easy to understand.

## Publication

Publishing is a user-authorized action, not routine agent work:

- Prepare or update the PR title and description using `.github/pull_request_template.md`, including actual verification results, independent tester/reviewer conclusions and the final HEAD SHA.
- On explicit user request, push the feature branch and create a normal PR targeting `main` with approval-gated `gh pr create`. To update an existing PR, preserve the branch and original base and update its description with approval-gated `gh pr edit` rather than creating a duplicate PR. Respect native OpenCode approval dialogs; do not bypass denials.
- Never push to `main`, force-push, merge the PR, enable auto-merge or change remote settings. Destructive remote operations such as `gh pr merge`, `gh repo delete`, `gh release delete` and `gh api` DELETE methods are hard-denied for agents. Report the PR URL and leave merging to the user.
- `gh` uses its own authentication and is not configured by this repository. Do not expose credentials in commands, logs or reports.

## Contributor harness versus the MutEnd product

This harness is only for developing MutEnd. Future users of MutEnd must be able to use the tool without OpenCode, without an LLM subscription or API keys, without adopting this workflow, without replacing their existing `AGENTS.md`, and without installing our contributor roles or skills.

The future product may ship a separately distributed, optional portable Agent Skill. That skill must remain distinct from this contributor harness. Future packaging should use explicit inclusion rules and verify that contributor-only files such as this harness configuration and contributor documentation are excluded from distributed artifacts. Packaging and the product skill are not implemented yet.
