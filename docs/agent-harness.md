# Agent harness

This repository includes a small OpenCode development harness for contributors working on MutEnd itself. `opencode.jsonc` defines the project agents, models and permissions; `AGENTS.md` is the operational workflow loaded into primary and child sessions. It is contributor tooling, not part of the distributed MutEnd product.

## How it works

OpenCode V2 loads project configuration from `opencode.jsonc` and project instructions from `AGENTS.md`. The harness defines three project agents:

- `developer` is the default primary agent and the only role allowed to delegate. It has broad local edit and shell autonomy for implementation, verification and Git work, with approval-gated publication and hard-denied risky operations.
- `tester` is an independent quality engineering subagent. It can read and search the repository, run permitted test and verification commands, and edit only test files and dedicated test-support paths. Final verification on a committed candidate must be read-only.
- `reviewer` is an independent read-only senior engineering reviewer. It can inspect files, Git history and diffs, and run exact verification commands (build and test commands may write ignored artifacts but must not modify tracked files), but cannot edit files, mutate Git state or delegate.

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

- **developer**: technical lead and orchestrator. Plans the smallest coherent change, implements production code, tooling, configuration and documentation, performs developer verification, delegates independent testing and review, resolves material findings, owns Git operations and prepares publication. It may edit the harness itself when explicitly tasked with harness maintenance.
- **tester**: independent SDET. Derives expected behavior and risks from requirements and contracts, challenges assumptions, assesses regression protection, writes and tests within permitted paths, runs appropriate verification and reports evidence and defects. It does not edit production code, repository configuration, dependencies, CI or Git state, and does not delegate.
- **reviewer**: independent read-only reviewer. Reviews the complete committed change for correctness, simplicity, reliability, security, testing quality, documentation accuracy, scope and evidence, and reports `PASS` or `CHANGES REQUESTED` for a specific HEAD SHA. It does not implement fixes, change Git state or delegate.

`AGENTS.md` defines the operational workflow, delegation expectations, evidence rules and publication conventions.

## Model selection

The developer is the default primary agent with model `opencode-go/muse-ember-1.1#max`. The tester uses `opencode-go/deepseek-v4.1-flash#max`; the reviewer uses `opencode-go/glm-5.3#max`.

OpenCode V2 does not retain a `#variant` in the root `model` setting. The root model is therefore `opencode-go/muse-ember-1.1`, with `reasoningEffort: "max"` configured under `providers.opencode-go.models.muse-ember-1.1.settings`; agent-specific model references select `#max` explicitly. Check the installed OpenCode catalog before changing model identifiers or variants, and do not silently substitute a different model. If a model or variant is unavailable, update the configuration and documentation deliberately and verify the effective agents.

## Permissions and limitations

The developer is configured for convenient local autonomy: editing project files, broad shell access for ordinary development, Git inspection and topic-branch work, tests, builds, Node.js/npm commands, diagnostics and temporary work under `/tmp` are allowed without repeated prompts. Publication remains approval-gated: ordinary `git push` and `gh pr create` (as well as `npm publish`/`npm unpublish` and container login/push) use `ask`, so OpenCode's native approval dialog still applies. Once the user explicitly requests publication in the conversation, the developer proceeds through the workflow without asking the same conversational question again.

Meaningful safeguards remain:

- hard-denied by project policies: force pushes, destructive push refspecs, common pushes to `main`, PR merging, privilege escalation, Git `--output` writes and common credential-file access;
- approval-gated by the developer's permissions: publishing, global npm/Git configuration changes and recursive/destructive filesystem or Git operations such as `rm -rf`, `git restore`, `git checkout --`, `git reset --hard`, `git clean` and `git branch -D`;
- `external_directory` is `ask` by default; only `/tmp` and `/tmp/*` are allowed for the developer;
- the tester and reviewer use explicit deny-all allowlists. The tester may edit only test files and dedicated test-support paths; the reviewer is read-only. Neither can mutate Git state, install dependencies, publish or delegate. Both may use read-only web fetch/search for independent inspection;
- OpenCode's default `.env` read rule asks for approval; `.env.example` remains readable.

Permissions are guardrails, not a security sandbox. Shell commands run with the host user's authority, and the built-in shell scanner and wildcard patterns have limits: compound commands are checked segment by segment, but redirection, command substitution, dynamic evaluation, scripts, alternative interpreters and combined or unusual flag spellings are not reliably isolated. The policy patterns catch common dangerous forms rather than every possible spelling; for example, a bare `git push` does not name a branch, so protected-branch protection there relies on the approval gate and the topic-branch workflow. `ask` is an approval prompt, not a hard block; choosing **Allow always** saves a project-scoped allow rule. Never bypass a permission denial, use unrestricted auto-approval or permanently save broad approvals. Use a container, VM or separate user for untrusted code; if pushes must be impossible by accident, a pre-push hook is stronger than a policy pattern.

## Verifying the effective configuration

Useful checks with OpenCode V2:

- `opencode --version` confirms the installed version.
- `opencode models` lists available models and their provider identifiers.
- `opencode debug config` lists configuration sources; keep sensitive local output private.
- `opencode debug agents` shows the effective merged agents, models and permissions, including disabled and hidden agents.

Add `--standalone` to these debug commands when you want a private process that definitely loads the project configuration rather than a shared background service. The tester and reviewer may run `opencode --version`, `opencode models --standalone` and `opencode debug agents --standalone` as read-only diagnostics; broader OpenCode commands remain outside their allowlists.

For runtime verification, start a fresh process with project configuration enabled and confirm the default agent and resolved model. Use harmless inspection commands and, where useful, a disposable temporary repository to check delegation, restricted edits and approval behavior. Do not attempt destructive commands, secret access, publication or remote changes merely to test restrictions. Configuration inspection, actual runtime observations and behavior that could not be verified should be reported separately.

## Maintaining the harness

Keep the harness minimal. When changing roles, models, permissions or workflow, update `opencode.jsonc`, `AGENTS.md` and this document together, then verify the effective configuration with the installed OpenCode version. Prefer a small, working configuration over extra abstractions, permanent verification scripts or additional agents. The developer may maintain the harness when explicitly tasked; there are no permanent self-edit restrictions.

Do not add complexity for hypothetical future needs. If a new command or permission is needed for product work, add it when the need is concrete and keep the policy easy to understand.

## Publication

Publishing is a user-authorized action, not routine agent work:

- Prepare the PR title and description using `.github/pull_request_template.md`, including actual verification results and independent tester/reviewer conclusions.
- On explicit user request, push the feature branch and create a normal PR targeting `main` with `gh pr create`. Respect native OpenCode approval dialogs for `git push` and `gh pr create`; do not bypass denials.
- Never push to `main`, force-push, merge the PR, enable auto-merge or change remote settings. Report the PR URL and leave merging to the user.
- `gh` uses its own authentication and is not configured by this repository. Do not expose credentials in commands, logs or reports.

## Contributor harness versus the MutEnd product

This harness is only for developing MutEnd. Future users of MutEnd must be able to use the tool without OpenCode, without an LLM subscription or API keys, without adopting this workflow, without replacing their existing `AGENTS.md`, and without installing our contributor roles or skills.

The future product may ship a separately distributed, optional portable Agent Skill. That skill must remain distinct from this contributor harness. Future packaging should use explicit inclusion rules and verify that contributor-only files such as this harness configuration and contributor documentation are excluded from distributed artifacts. Packaging and the product skill are not implemented yet.
