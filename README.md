# MutEnd

Mutation testing beyond unit tests.

MutEnd is an open-source developer tool for evaluating the quality of automated tests above the traditional unit-testing level. Traditional mutation testing works mainly on small code units; higher-level end-to-end, integration, API and contract tests protect broader behavior but are expensive to assess with generic, mechanical mutations.

MutEnd explores a different approach: realistic, semantic mutations proposed by developers or existing coding agents, executed as reproducible experiments against existing automated tests. The goal is to verify whether proposed test improvements actually increase regression detection, and to produce structured evidence useful to both humans and coding agents.

The initial focus is Playwright and end-to-end testing, with future applicability to integration, API and contract testing. The likely implementation stack is Node.js, TypeScript, npm and Playwright Test.

## Planned direction

- Semantic, realistic mutations proposed by developers or existing coding agents.
- Reproducible experiments against existing automated tests, with explicit source revisions and isolation of temporary mutations.
- Verification that test improvements increase regression detection rather than merely adding test count.
- Structured evidence for humans and coding agents, separating assertion failures from infrastructure failures and reporting inconclusive outcomes honestly.
- An optional, portable Agent Skill, a machine-readable experiment protocol and a lightweight CLI responsible for execution, isolation and evidence collection.

MutEnd is intended to remain independent of model providers, coding agents and development harnesses. These are product directions, not a committed specification; protocol, CLI and implementation details will be designed in subsequent work.

## Status

MutEnd is in its initial development stage. There is no installable package, CLI or usable mutation-testing functionality yet. The repository currently contains the project license and contributor setup; product implementation will follow.

## Contributing

Development uses an OpenCode contributor harness defined in `opencode.jsonc` and documented in [docs/agent-harness.md](docs/agent-harness.md). The operational workflow for contributors and agents is in [AGENTS.md](AGENTS.md).

The contributor harness is only for developing MutEnd itself. Future users of MutEnd will not need OpenCode, an LLM subscription or API keys, and will not need to adopt our contributor workflow or replace their own `AGENTS.md`.

## License

MutEnd is licensed under the Apache License 2.0. See [LICENSE](LICENSE).
