---
name: test
description: >-
  Run the HyperDX pre-commit/pre-push test pipeline across TypeScript packages,
  Go OTel Collector, integration tests, and Playwright E2E tests. Supports
  --quick, default, and --full modes. Use when the user says "/test" or asks to
  run the test pipeline before commit or push.
---

# test

Runbook for the HyperDX `/test` pipeline. A bash-first orchestrator that runs
layered verification gates across the monorepo (`packages/app`, `packages/api`,
`packages/common-utils`, `packages/cli`, `packages/otel-collector`,
`packages/hdx-eval`) using HyperDX's worktree-isolated ports.

## Usage

```text
/test --quick          # fast sanity check: lint + typecheck + unit tests + Go vet/test (no Docker)
/test                  # default: --quick + common-utils & API integration tests (requires Docker)
/test --full           # pre-release: default + Playwright E2E + production build check
/test --file <name>    # targeted unit/integration/E2E run matching <name>
```

Modes are layered: `--full` includes `default`, and `default` includes `--quick`.

---

## Phase 0 — Preflight

Check toolchain and (for default/`--full`) Docker availability:

```bash
node -v
yarn -v
go version 2>/dev/null || echo "WARN: go not installed (otel-collector Go checks will skip)"
```

For default / `--full`:
```bash
docker info >/dev/null 2>&1 || { echo "FAIL: Docker daemon not running"; exit 1; }
```

## Phase 1 — Lint, typecheck & static checks (blocking)

Run across all packages:

```bash
make ci-lint
```

Also typecheck `packages/cli` (no Jest suite, `tsc` only):

```bash
(cd packages/cli && npx tsc --noEmit)
```

If `packages/otel-collector` has changes (or in `--full`), run Go checks:

```bash
(cd packages/otel-collector && go vet ./...)
```

**On failure:** stop and report the failing package/rule. Do not proceed to
slower gates until lint/typecheck is clean.

## Phase 2 — Unit tests (blocking, no Docker required)

Run unit tests across TypeScript packages and Go:

```bash
make ci-unit
```

And for `packages/otel-collector`:
```bash
(cd packages/otel-collector && go test -race ./...)
```

For targeted runs during iteration:
- `packages/app`: `(cd packages/app && yarn ci:unit <path-or-pattern>)`
- `packages/api`: `(cd packages/api && yarn ci:unit <path-or-pattern>)`
- `packages/common-utils`: `(cd packages/common-utils && yarn ci:unit <path-or-pattern>)`

If `--quick` was requested, **stop here** and print the summary table.

## Phase 3 — Integration tests (default & `--full`, requires Docker)

1. `packages/common-utils` integration tests:
   ```bash
   (cd packages/common-utils && yarn ci:int)
   ```
2. `packages/api` integration tests (slot-isolated Docker Compose):
   ```bash
   make dev-int-build
   make dev-int FILE=<target-or-all>
   ```
   (For `--file <name>`, pass `FILE=<name>` to `make dev-int`.)

## Phase 4 — E2E & production build (`--full` only)

1. Build all packages:
   ```bash
   make ci-build
   ```
2. Playwright E2E suite (slot-isolated):
   ```bash
   make e2e
   # Or targeted: make dev-e2e FILE=<name>
   ```
   If Chromium is missing, run `(cd packages/app && yarn playwright install chromium)` first.

## Summary report

Always end with a compact gate table:

| Phase | Gate | Status | Notes |
|---|---|---|---|
| 1 | `make ci-lint` | PASS/FAIL | |
| 1 | `packages/cli` `tsc --noEmit` | PASS/FAIL | |
| 2 | `make ci-unit` | PASS/FAIL | |
| 2 | `packages/otel-collector` `go test -race` | PASS/FAIL/SKIP | |
| 3 | Integration tests (`common-utils` + `api`) | PASS/FAIL/SKIP | |
| 4 | `make ci-build` + `make e2e` | PASS/FAIL/SKIP | |

Never claim a gate passed if it was skipped or errored.
