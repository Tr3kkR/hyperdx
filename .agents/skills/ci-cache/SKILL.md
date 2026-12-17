---
name: ci-cache
description: >-
  Canonical caching patterns for HyperDX GitHub Actions workflows. Enforces
  split actions/cache/restore + actions/cache/save (never deprecated
  save-always: true) for Yarn 4, Node, Nx, Go/OCB, Playwright, and Docker
  layers. Use when adding or modifying cache steps under .github/workflows/.
---

# ci-cache

Canonical caching patterns for HyperDX CI workflows under `.github/workflows/`.

## Hard rule: never use `save-always: true`

`save-always: true` on `actions/cache@` is deprecated by the `actions/cache`
maintainers ("does not work as intended and will be removed"). Always use the
split **`actions/cache/restore` + paired `actions/cache/save`** pattern instead.

## Split restore + save pattern (ephemeral GHA runners)

```yaml
- name: Restore <cache-name>
  id: cache-<cache-name>
  uses: actions/cache/restore@v4
  with:
    path: <path>
    key: ${{ runner.os }}-<cache-name>-${{ hashFiles('<lockfile-or-inputs>') }}
    restore-keys: |
      ${{ runner.os }}-<cache-name>-

# ... build / install / test steps ...

- name: Save <cache-name>
  if: always() && steps.cache-<cache-name>.outputs.cache-hit != 'true'
  uses: actions/cache/save@v4
  with:
    path: <path>
    key: ${{ steps.cache-<cache-name>.outputs.cache-primary-key }}
```

### Additive vs coherent-artifact caches

- **Additive caches** (Yarn `.yarn/cache`, Go module cache `~/go/pkg/mod`, Go
  build cache `~/.cache/go-build`, Nx cache `.nx/cache`): safe to save with
  `if: always()` because partial progress still helps subsequent runs.
- **Coherent-artifact caches** (compiled `dist/` outputs, Playwright browser
  installs): only save on `if: success() && steps.<id>.outputs.cache-hit != 'true'`
  so a half-written or broken build is never cached.

## HyperDX-specific cache keys

| Target | Paths | Lockfile / Key inputs |
|---|---|---|
| Yarn 4 / Node | `.yarn/cache`, `node_modules` | `yarn.lock`, `.yarnrc.yml` |
| Nx | `.nx/cache` | `${{ github.sha }}` (fallback `${{ runner.os }}-nx-`) |
| Go (`packages/otel-collector`) | `~/go/pkg/mod`, `~/.cache/go-build` | `packages/otel-collector/go.sum`, `packages/otel-collector/builder-config.yaml` |
| Playwright | `~/.cache/ms-playwright` | `yarn.lock` |
| Docker Buildx | GHA cache (`type=gha`) | scoped per image (`scope=otel-collector`, `scope=hyperdx`) |

## Checklist when reviewing `.github/workflows/` cache edits

1. No `save-always:` key anywhere.
2. Primary key includes `${{ runner.os }}` and a content hash of the real
   dependency manifest.
3. Coherent-artifact caches gate save on `success()`, not `always()`.
4. Save step skips upload on exact primary-key hit (`cache-hit != 'true'`).
5. Fork PRs do not write to base-branch cache scopes.
