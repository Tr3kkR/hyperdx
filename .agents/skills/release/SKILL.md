---
name: release
description: >-
  Runbook for HyperDX releases using Changesets, the automated "Release HyperDX"
  PR, AI-generated root CHANGELOG.md splicing, and .github/workflows/release.yml.
  Use when the user says "/release", asks to prepare or verify a release, or
  needs to troubleshoot the release workflow or root CHANGELOG.md.
---

# release

Runbook for preparing, monitoring, and verifying a HyperDX release.

HyperDX uses **Changesets** (`.changeset/`) and `.github/workflows/release.yml`
to version packages, generate the root `CHANGELOG.md`, and publish artifacts.

## Usage

```text
/release preflight           # verify main, changesets, CI checks, and release PR state
/release watch               # monitor an in-flight release.yml workflow run
/release verify <version>    # verify published release artifacts & CHANGELOG.md
```

---

## Pre-conditions

1. **Changesets present for user-facing changes.** Every user-facing change to
   a published package (`@hyperdx/app`, `@hyperdx/api`, `@hyperdx/common-utils`,
   `@hyperdx/cli`, `@hyperdx/otel-collector`, etc.) must have a changeset in
   `.changeset/`.
2. **Never edit root `CHANGELOG.md` in feature PRs.** Root `CHANGELOG.md` is
   generated on the `changeset-release/main` ("Release HyperDX") PR by
   `.github/workflows/release.yml` and `.github/scripts/release-notes.mjs`.
3. **CI green on `main`.** Check recent runs on `main`:
   ```bash
   gh run list --branch main --limit 10 --json workflowName,status,conclusion,headSha,url
   ```

## Phase 1 — Preflight

```bash
git fetch origin main
git status -sb
ls -la .changeset/*.md 2>/dev/null || echo "No pending changesets"
gh pr list --head changeset-release/main --state open --json number,title,url,headRefOid,mergeable
```

Verify:
- Pending changesets look accurate (proper package names and semver bumps).
- If the "Release HyperDX" PR is open, inspect its `CHANGELOG.md` diff:
  - Keep the `<!-- hyperdx-release-notes ... -->` comment marker intact.
  - Use `###` or deeper for any manual headings inside the section (`##` marks
    a release boundary and breaks future splicing).
  - Note that pushing new changesets to `main` rebuilds `changeset-release/main`
    and regenerates the changelog section.

## Phase 2 — Monitor `.github/workflows/release.yml`

```bash
RUN_ID=$(gh run list --workflow=release.yml --limit=1 --json databaseId --jq '.[0].databaseId')
gh run watch "$RUN_ID" --exit-status
```

Key jobs in `release.yml`:
- `check_changesets`: captures current `CHANGELOG.md`, runs `changesets/action`
  to rebuild `changeset-release/main` and open/update the "Release HyperDX" PR.
- `release_changelog_draft`: drafts the cross-package summary (read-only token,
  skipped if app version unchanged or changeset hash matches).
- `release_changelog_publish`: validates output (no bad headings/markers/off-site
  links), splices into `CHANGELOG.md`, pushes to `changeset-release/main`.

## Phase 3 — Troubleshoot known failure modes

Pull failing logs:
```bash
gh run view "$RUN_ID" --log-failed | tail -100
```

| Symptom | Cause | Fix |
|---|---|---|
| `release_changelog_publish` refuses to splice | Manual edit added a `##` heading or removed `<!-- hyperdx-release-notes ... -->` marker | Restore marker and demote headings to `###` on `changeset-release/main` |
| `release_changelog_publish` skipped | Newer push landed on `main` while drafting was in flight | Watch the newer `release.yml` run; re-check any manual changelog edits |
| Docker / OTel Collector build fails | `OTEL_COLLECTOR_VERSION` / `OTEL_COLLECTOR_CORE_VERSION` drift between `.env` and Dockerfiles | Sync versions in `.env`, `docker/otel-collector/Dockerfile`, and `docker/hyperdx/Dockerfile` |
| OpenAPI sync check fails | API routes changed without regenerating OpenAPI spec | Run `scripts/ci/check-openapi-sync.sh` and commit regenerated spec |

## Phase 4 — Post-merge verification

After merging the "Release HyperDX" PR:
1. Confirm `release.yml` publish jobs succeeded (`gh run list --workflow=release.yml --limit 3`).
2. Confirm GitHub Release / Docker images / npm packages match the new version.
3. Confirm `CHANGELOG.md` on `main` renders cleanly for the in-app "What's new" view.
