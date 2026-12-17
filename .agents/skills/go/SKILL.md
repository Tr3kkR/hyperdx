---
name: go
description: >-
  Review a HyperDX pull request end to end with a static-first trust gate,
  isolated dynamic testing, adversarial Gemini/Codex review, a posted verdict,
  and head-SHA-bound re-review. Use when the user says "go PR123", "go 123", or
  "/go PR123"; use `--promote SHA` only after a collaborator accepts the static
  review of an external fork.
---

# go — static-first PR review pipeline

`/go PR<n>` resolves a HyperDX PR, performs an adversarial static safety review
before executing any PR-controlled code, applies the trust policy below,
collects dynamic evidence where authorized, posts one GitHub review, and
monitors new heads. Invoking `/go` authorizes the final GitHub review;
reviewers never post directly.

## Invariants

- Never run `yarn install`, `yarn setup`, `make ci-lint`, `make ci-unit`,
  `go test`, or any PR-provided script before the static safety gate passes.
- Trust an immutable 40-char head SHA, not a branch. Any push invalidates a
  fork promotion.
- Dependabot and promoted external forks run dynamically in GitHub-hosted CI.
  Never execute untrusted fork code on the maintainer host.
- A static-only pass cannot approve an external fork. It may request changes
  for a confirmed blocker or post a COMMENT stating which SHA awaits promotion.

## Stage 0 — resolve, classify, and choose anchors

Parse `<n>` and optional `--promote <40-hex-head>`:

```bash
MAIN=$(git rev-parse --show-toplevel)
REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner)
WT="${TMPDIR:-/tmp}/hdx-wt-pr<n>"
AUDIT_DIR="${TMPDIR:-/tmp}/hdx-go-pr<n>"
```

Fetch `title,headRefOid,baseRefName,state,isCrossRepository,headRepository,author,url`.
Stop unless the PR is open. Record `HEAD` and `BASE`; re-read `headRefOid`
before every trust-changing or outward action.

Classify in order:
1. **Dependabot:** author is `dependabot[bot]`, head repo is `$REPO`, not cross-repo.
2. **Trusted collaborator:** `gh api "repos/$REPO/collaborators/$AUTHOR/permission" -q .permission`
   returns `write` or `admin`, and not cross-repo.
3. **External fork:** everything else. Start static-only. `--promote <SHA>` is
   valid only when `<SHA>` equals current `HEAD`.

Detect own PR via `gh api user -q .login` (GitHub forbids self-approval → use `COMMENT`).

Select anchors from changed files (`AGENTS.md` + matching `agent_docs/*.md`,
`packages/cli/AGENTS.md`, `packages/otel-collector/README.md`, `MCP.md`).

## Stage 1 — read-only worktree and diff

```bash
git -C "$MAIN" fetch origin "pull/<n>/head"
git -C "$MAIN" worktree add --detach "$WT" FETCH_HEAD
MB=$(git -C "$WT" merge-base "origin/$BASE" HEAD)
REVIEW_DIR="$WT/.hdx-review"
mkdir -p "$REVIEW_DIR"
echo .hdx-review >> "$(git -C "$WT" rev-parse --git-path info/exclude)"
git -C "$WT" diff "$MB"..HEAD > "$REVIEW_DIR/DIFF.patch"
```

Do not run `yarn` or `go` yet.

## Stage 2 — static safety gate

Run Phase 1 of the `adversarial-review` skill with both reviewers forbidden
from executing project code:
- Gemini subagent (`self`): static-only Phase 1.
- Codex: `run-codex-reviewer.sh --static-only --sandbox read-only --self codex --peer gemini`.

Wait for both Phase-1 files and write a preliminary synthesis to
`$REVIEW_DIR/STATIC.md`.

If a surviving CRITICAL/HIGH finding makes execution unsafe or unnecessary,
skip dynamic analysis and post `REQUEST_CHANGES`. For an unpromoted external
fork that passes statically, post a `COMMENT` with the reviewed SHA and stop
with:

```text
/go PR<n> --promote <HEAD>
```

## Stage 3 — dynamic evidence after the gate

Record every command and result in `$REVIEW_DIR/DYNAMIC.md`.

### Trusted collaborator PR

Run targeted checks in `$WT` (using HyperDX's worktree-isolated ports):
- `make ci-lint` (lint + TypeScript typecheck + OpenAPI sync + ratchet)
- `make ci-unit` (or per-package `yarn ci:unit` for changed TS packages)
- `cd packages/cli && npx tsc --noEmit` (if `packages/cli` touched)
- `cd packages/otel-collector && go vet ./... && go test -race ./...` (if `packages/otel-collector` touched)
- `make dev-int FILE=<matching-test>` (if `packages/api` integration surface touched and Docker is running)

### Dependabot or promoted fork

Inspect GitHub-hosted CI check runs for `$HEAD` (`gh pr checks <n>` /
`gh api repos/$REPO/commits/$HEAD/check-runs`). Do not execute untrusted
dependency install or test scripts locally. Report any missing CI check as a
coverage gap, not green.

## Stage 4 — cross-examination with evidence

Run Phase 2 of `adversarial-review` concurrently so both reviewers read
`STATIC.md` and `DYNAMIC.md`:
- Trusted collaborator: Gemini subagent + Codex (`--sandbox workspace-write`).
- Dependabot / promoted fork: Gemini subagent (read-only) + Codex (`--static-only --sandbox read-only`).

Synthesize Phase 2 + dynamic evidence. Any surviving CRITICAL/HIGH →
`REQUEST_CHANGES`; otherwise `APPROVE` (or `COMMENT` on own PR).

## Stage 5 — post one review

Revalidate PR is open and `headRefOid == HEAD`. Post via:
```bash
gh api "repos/$REPO/pulls/<n>/reviews" --input "$REVIEW_DIR/review.json"
```
Save the findings ledger to `$REVIEW_DIR/FINDINGS.md`.

## Stage 6 — monitor and cleanup

Before removing the worktree, copy `$REVIEW_DIR` to `$AUDIT_DIR`, then clean up:
```bash
cp -r "$REVIEW_DIR" "$AUDIT_DIR"
git -C "$MAIN" worktree remove "$WT"
git -C "$MAIN" worktree prune
```
