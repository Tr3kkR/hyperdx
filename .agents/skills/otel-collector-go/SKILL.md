---
name: otel-collector-go
description: >-
  Run Go static analysis, race-detected unit tests, and OCB build verification
  for HyperDX's custom OpenTelemetry Collector in packages/otel-collector. Use
  after any .go, go.mod, builder-config.yaml, or collector Dockerfile change.
---

# otel-collector-go

Runbook for verifying Go code and OCB (OpenTelemetry Collector Builder)
configuration in `packages/otel-collector`.

Reference: `packages/otel-collector/README.md`.

## Commands

From the repo root:

```bash
cd packages/otel-collector
go vet ./...
go test -race -v ./...
```

If `go.mod` or `go.sum` changed:
```bash
cd packages/otel-collector
go mod tidy
git diff --exit-code go.mod go.sum
```

## Version sync check

Collector versions are controlled by `OTEL_COLLECTOR_VERSION` and
`OTEL_COLLECTOR_CORE_VERSION`. Verify they stay in sync across:
- Root `.env`
- `docker/otel-collector/Dockerfile` (`ARG` fallback defaults)
- `docker/hyperdx/Dockerfile` (`ARG` fallback defaults)
- `packages/otel-collector/builder-config.yaml` (`__OTEL_COLLECTOR_VERSION__` /
  `__OTEL_COLLECTOR_CORE_VERSION__` placeholders)

## Docker build verification (when `builder-config.yaml` or Dockerfiles change)

```bash
docker build -f docker/otel-collector/Dockerfile --target dev .
```

## Checklist for Go changes in `packages/otel-collector`

1. `go vet ./...` passes with zero warnings.
2. `go test -race ./...` passes with zero races or goroutine leaks.
3. `cmd/migrate/main.go` ClickHouse migrations preserve TLS support and are
   idempotent.
4. Any new custom receiver/processor/exporter is documented in
   `packages/otel-collector/README.md` and declared in `builder-config.yaml`.
5. Context cancellation (`ctx.Done()`) is respected in all loops and network I/O.
