---
name: governance
description: >-
  Run the HyperDX multi-gate governance review pipeline on a commit range.
  Produces Gate 1 Change Summary, then orchestrates Gates 2-6 as parallel
  specialist subagent fan-outs (loaded from .agents/agents/) with derived
  severity bands and synthesis. Use when the user says "/governance <range>",
  "full governance", or asks to run the multi-gate review pipeline on a PR or
  commit set.
---

# governance

Runbook for the HyperDX multi-gate governance pipeline. Cuts per-run
prompt-writing overhead by pre-composing the derived-severity preamble, domain
routing matrix, and gate sequence.

## Usage

```text
/governance <commit-range>
```

Examples:
- `/governance main..HEAD` — everything on this branch not yet in `main` (default)
- `/governance origin/main..HEAD` — local commits on `main` not yet pushed
- `/governance HEAD~3..HEAD` — last three commits
- `/governance HEAD` — single commit (`HEAD~1..HEAD`)

If no range is provided, default to `main..HEAD`. If currently on `main`, ask
whether `origin/main..HEAD` is intended.

## Workflow summary

```text
Gate 1  — Change Summary (YOU write this from git diff/log)
Gate 2  — security-guardian + docs-writer                 (parallel, mandatory)
Gate 3  — domain-triggered agents                         (parallel, matrix below)
Gate 4  — happy-path + unhappy-path + consistency-auditor (parallel, mandatory)
Gate 5  — chaos-injector                                  (conditional on Gate 4)
Gate 6  — compliance-officer + sre + enterprise-readiness (parallel, mandatory)
Gate 6b — synthesis pass (workflow-orchestrator)
Gate 7  — address BLOCKING findings
Gate 8  — re-review gates whose domain the fix touched, final verdict
```

A finding **BLOCKS** when its **derived** band is `CRITICAL` or `HIGH`, or when
it hits a policy floor below. Iterate until clean.

### How to spawn each specialist agent in Gemini

Agent system prompts live in `.agents/agents/<name>.md`. For each agent needed
in a gate:
1. Read `.agents/agents/<name>.md`.
2. Register it with `define_subagent(Name: "<name>", Description: ..., SystemPrompt: ..., EnableWriteTools: false)`.
3. Launch all agents in the same gate concurrently in one turn via
   `invoke_subagent(TypeName: "<name>", Role: "<role>", Prompt: <shared preamble + Gate 1 summary + gate-specific prompt>)`.

---

## Step 0 — Size the change and pick Gate 3 domain agents

Run in parallel:
```bash
git log --oneline <range>
git diff --stat <range>
git diff --name-only <range>
```

### Gate 3 domain routing matrix

Match every changed path from `git diff --name-only <range>` against this table:

| Changed path / surface | Triggered Gate 3 agents |
|---|---|
| `packages/app/**`, `packages/api/**`, `packages/common-utils/**`, `packages/cli/**`, `packages/hdx-eval/**` (`*.ts`, `*.tsx`) | `typescript-expert`, `typescript-safety` |
| `packages/otel-collector/**` (`*.go`, `builder-config.yaml`, `go.mod`) | `otel-collector-go`, `otel-component-developer` |
| SQLite stores, migrations, ClickHouse queries/migrations, `packages/api/src/clickhouse/**`, `packages/api/src/models/**` | `storage-layer`, `performance` |
| `packages/common-utils/src/**` (query parsers, Lucene/SQL/ChartConfig, Zod schemas) | `query-dsl-engineer`, `architect` |
| Cross-package API/schema changes, `packages/api/src/routers/**`, MCP server, External API v2, OpAMP | `architect` |
| `Makefile`, `package.json`, `docker*`, `docker-compose*`, `.github/workflows/**`, `scripts/**` | `build-ci`, `release-deploy` |
| Shell scripts (`scripts/dev-env.sh`, `scripts/slots.sh`), Docker multi-arch, `packages/cli/**` | `cross-platform` |
| Test files (`__tests__/`, `playwright`, `packages/hdx-eval/**`) or major new features | `quality-engineer` |
| MCP server tools (`packages/api` MCP routes) | `mcp-uat-tester` (if live stack available) |

---

## Shared preamble — inject verbatim into EVERY Gate 2/3/4/6 prompt

```text
## Severity — DERIVE it, do not choose it

Every finding MUST carry four independent fields:
1. TRIGGER — concrete input, state, or configuration that produces it. Name it.
   If you cannot isolate one, write `unresolved` — do not downgrade IMPACT.
2. IMPACT — closed list. List EVERY value that applies; strongest sets base band:
   - I1 security-control failure (auth, Team multi-tenancy leak, injection, secret exposure) -> base HIGH
   - I2 data loss or corruption (SQLite/ClickHouse corruption, destructive write) -> base HIGH
   - I3 wrong result presented as correct (wrong query/metric/alert result) -> base HIGH
   - I4 harmful operator guidance (doc/error directs operator to damaging action) -> base HIGH (caps HIGH)
   - I5 unavailability (crash, hang, OOM, unbounded loop/memory, deadlock) -> base MEDIUM (HIGH if reproducible on ordinary request path or blocks security/alerting)
   - I6 capability absent or unreachable (shipped-incomplete, dead route/handler) -> base MEDIUM (HIGH if false security assurance or dormant authz code)
   - I7 required doc/changeset absent for shipped behaviour change -> base MEDIUM (HIGH if conceals breaking change, security impact, or migration)
   - I8 degraded but correct (slow ClickHouse query, unnecessary re-render, noisy log) -> base LOW
   - I9 no operational impact (style, latent defense-in-depth) -> base INFO
3. EXPOSURE — list all that apply; strongest modifier wins:
   - E1 unauthenticated, default config -> raise one band
   - E2 cross-tenant (`Team`) escape or privilege escalation -> raise one band
   - E0 unconditional (timer, background worker, boot path, migration) -> no change
   - E3 authenticated actor within own privilege -> no change
   - E4 non-default configuration -> no change
   - E5 race or rare environmental condition -> no change
   - E6 wrong outcome proven unable to occur in production -> cap at LOW
4. EPISTEMIC STATUS — `verified` (ran command/test and observed), `likely` (read code path), or `speculative` (hypothesis only).

Bands: INFO < LOW < MEDIUM < HIGH < CRITICAL.
BLOCKING = derived band is CRITICAL or HIGH.

## Policy floors (always BLOCK regardless of derived band)
- Missing `Team` multi-tenancy filter on any team-scoped SQLite or ClickHouse query
- Direct edit to root `CHANGELOG.md` in a feature PR (changes belong in `.changeset/`)
- Broken build, lint, typecheck (`make ci-lint`), or unit test (`make ci-unit`) introduced by this change
- Unparameterized SQL / ClickHouse query interpolating user input
- Missing `setBusinessContext` / team context on new team-scoped API operations (see `agent_docs/observability.md`)
- False-green test offered as closure evidence for a blocking finding

## Prose ownership
- `docs-writer` owns wording everywhere (docs, comments, UI copy, error messages).
- Domain agents own truth: report comments/docs that CONTRADICT the code.
```

---

## Gate 1 — Change Summary

Write this inline before spawning any agents:
- **Commits in scope** (sha, subject)
- **Packages & files touched**
- **Interfaces affected** (REST/External API v2, MCP tools, Zod schemas, ClickHouse/SQLite schema, OTel Collector config, CLI flags)
- **Multi-tenancy & security surface** (`Team` scoping, auth, input validation)
- **User-facing impact & changeset status** (`.changeset/` present?)
- **Prior validation performed** (`make ci-lint`, `make ci-unit`, `go test`, etc.)
- **Gate 3 agents triggered** (from the routing matrix above)

## Gate 2 — Mandatory security + docs (parallel)

Spawn `security-guardian` and `docs-writer` in one turn.
- `security-guardian`: read every modified file in full; verify `Team` scoping,
  Passport/auth middleware, sibling-handler parity, SQL/ClickHouse
  parameterization, Zod validation, and error-response information disclosure.
- `docs-writer`: verify `AGENTS.md`, `agent_docs/`, `MCP.md`, `.changeset/`
  fragment (and confirm root `CHANGELOG.md` is untouched), UI sentence case
  (`agent_docs/code_style.md`), and wording of comments/error messages.

## Gate 3 — Domain-triggered agents (parallel)

Spawn all agents matched by the Gate 3 routing matrix in one turn, passing the
Gate 1 summary and any relevant Gate 2 truth handoffs.

## Gate 4 — Correctness & consistency (parallel, mandatory)

Spawn `happy-path`, `unhappy-path`, and `consistency-auditor` in one turn.
`unhappy-path` produces a structured Risk Register for Gate 5.

## Gate 5 — Chaos injection (conditional)

Run `chaos-injector` if Gate 4's Risk Register contains any MEDIUM+ failure
modes involving ClickHouse, SQLite, OTel Collector, auth/sessions, alerting,
or external I/O. Skip with a one-line rationale for pure UI/docs changes.

## Gate 6 — Operational & compliance readiness (parallel, mandatory)

Spawn `compliance-officer`, `sre`, and `enterprise-readiness` in one turn.
`sre` checks `agent_docs/observability.md` compliance (wide events, metrics,
`setBusinessContext`, failure visibility).

## Gate 6b — Synthesis

Aggregate all findings, dedupe across agents, verify derived bands against the
four fields, and list:
- **BLOCKING** findings (CRITICAL/HIGH + policy floors)
- **SHOULD** findings (MEDIUM)
- **NICE** findings (LOW/INFO)

## Gates 7 & 8 — Remediation & targeted re-review

Fix all BLOCKING findings, commit, and re-run only the gates whose domain the
fix touched. Report the final verdict, governed range, and findings ledger.
