---
name: subagent-roster
description: >-
  Index and loader for HyperDX's 25 specialist subagent definitions in
  .agents/agents/. Use when you want to invoke a specialist reviewer or worker
  (e.g., security-guardian, typescript-expert, typescript-safety,
  otel-collector-go, storage-layer, query-dsl-engineer, architect,
  enterprise-architect, junior-developer, sre, quality-engineer, etc.) via
  define_subagent and invoke_subagent.
---

# subagent-roster

HyperDX ships 25 specialist agent definitions under `.agents/agents/`. Because
Gemini registers custom subagents dynamically per session, load any specialist
on demand in two steps:

1. Read `.agents/agents/<name>.md`.
2. Call `define_subagent` with:
   - `Name`: `<name>`
   - `Description`: from the file's YAML frontmatter
   - `SystemPrompt`: the markdown body of `.agents/agents/<name>.md`
   - `EnableWriteTools`: `true` only for `junior-developer`, `build-ci`,
     `typescript-expert`, `otel-collector-go`, `otel-component-developer`,
     `cross-platform` when editing is requested; `false` for all reviewers
3. Call `invoke_subagent(TypeName: "<name>", Role: "<role>", Prompt: ...)`.

## Roster

### Execution & orchestration
- `junior-developer` — Scoped TypeScript/Go implementation + targeted tests
- `workflow-orchestrator` — Conducts the 8-gate governance pipeline
- `enterprise-architect` — Pro-tier read-only adversarial architecture validator

### Architecture & language specialists
- `architect` — Monorepo boundaries (`app`, `api`, `common-utils`, `cli`, `otel-collector`, `hdx-eval`), API/schema compatibility
- `typescript-expert` — Strict TypeScript, React/Next.js/Mantine, Node.js 22+/Express, Zod, TanStack Query, Jotai, Ink CLI
- `typescript-safety` — Runtime/type safety, Zod boundary validation, SQL/ClickHouse parameterization, async/resource lifecycles, shell safety
- `otel-collector-go` — Go expert for `packages/otel-collector` (OCB, receivers/processors/exporters, `go test -race`, `go vet`)
- `otel-component-developer` — Custom OTel Collector Go components and HyperDX MCP tool authoring
- `storage-layer` — SQLite metadata stores, ClickHouse telemetry queries, migrations, `Team` multi-tenancy
- `query-dsl-engineer` — Lucene/SQL/ChartConfig query parsing & validation in `packages/common-utils`

### Review, quality & reliability gates
- `security-guardian` — Mandatory Gate 2 security & multi-tenancy deep-dive
- `docs-writer` — Mandatory Gate 2 docs, `.changeset/`, UI copy & comment wording
- `happy-path` — Normal-condition correctness & logic completeness
- `unhappy-path` — Failure-mode interrogation & Risk Register
- `consistency-auditor` — Cross-package contract & schema consistency
- `chaos-injector` — Controlled failure scenarios from unhappy-path risks
- `quality-engineer` — Jest unit/int tests, Playwright E2E, `hdx-eval`, regression nets
- `mcp-uat-tester` — Live MCP server UAT & `hdx-eval` verification
- `performance` — ClickHouse query perf, SQLite contention, React rendering, OTel throughput
- `sre` — Observability (`agent_docs/observability.md`), Docker/deployment reliability, recovery
- `build-ci` — Yarn 4, Makefile, Docker Compose, GitHub Actions, OCB builds
- `cross-platform` — macOS/Linux/Docker portability, arm64/amd64, `hdx` CLI TUI
- `release-deploy` — Changesets, `release.yml`, root `CHANGELOG.md`, Docker/package publishing
- `compliance-officer` — SOC 2 control alignment, auditability, multi-tenant evidence
- `enterprise-readiness` — Customer assurance, deployment experience, operational readiness
