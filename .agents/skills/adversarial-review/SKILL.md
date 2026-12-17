---
name: adversarial-review
description: >-
  Run an adversarial two-phase code review of a HyperDX change with TWO
  independent reviewers — Gemini and Codex — who review alone, then
  cross-examine each other's findings, then Gemini synthesizes a single weighted
  verdict. Use when the user says "/adversarial-review", "adversarial review",
  "review this with Codex", "two-reviewer review", "cross-examine this PR", or
  wants a second independent model to grade a change before merge.
---

# adversarial-review

Two independent reviewers grade the same change against a shared set of HyperDX
anchor documents, then cross-examine each other before anything is reported.
Reviewer A is **Gemini** (run as an isolated `self` subagent so its Phase-1
context can't see the peer). Reviewer B is **Codex** (the `codex` CLI, run via
`codex exec`). You — the orchestrator — set up the run, enforce the barrier
between phases, and synthesize the two Phase-2 reports into one verdict.

Read-and-report only — no GitHub posting, no push, no file edits.

## Bundled files (in this skill dir)

- `review-prompt.md` — the verbatim two-phase reviewer prompt with `{{TOKENS}}`
  placeholders. **Do not paraphrase it** — both reviewers must receive the
  identical body so "BLOCK" means the same thing.
- `run-codex-reviewer.sh` — renders the prompt and runs `codex exec` with the
  right sandbox/cwd/writable flags. `--help` documents every flag.

## Usage

```text
/adversarial-review <target>
```

`<target>` is one of:
- a **PR number** — `/adversarial-review 1220` (resolve head SHA + base via `gh`)
- a **commit range** — `/adversarial-review main..HEAD` or `87b3795..53c94cf`
- **`working`** — review the uncommitted working tree (staged + unstaged + untracked)
- empty — default to `main..HEAD`; if on `main`, ask whether `origin/main..HEAD` is meant

## Prerequisites

- `codex` on PATH and authenticated (`codex login status`). If not, tell the
  operator to run `codex login` themselves and stop.
- `gh` authenticated if `<target>` is a PR number.
- `node_modules` installed (`yarn setup`) if Codex's empiricism (lint/typecheck/unit
  tests) needs to run under `workspace-write` without network.

---

## Step 0 — Resolve the run (orchestrator, inline)

1. **TARGET.** Resolve repo path, head SHA, and diff range. For a PR:
   `gh pr view <n> --json headRefOid,baseRefName,title` → diff range
   `<merge-base>..<head>`.
2. **ANCHORS.** Authoritative ground truth severity is graded against. Pick from
   changed files:
   - Always include `AGENTS.md`
   - `packages/app/**` → `agent_docs/code_style.md`, `agent_docs/tech_stack.md`, `agent_docs/page_layout.md`
   - `packages/api/**` → `agent_docs/architecture.md`, `agent_docs/observability.md`, `MCP.md` (if MCP touched)
   - `packages/common-utils/**` → `agent_docs/architecture.md`, `agent_docs/code_style.md`
   - `packages/cli/**` → `packages/cli/AGENTS.md`
   - `packages/otel-collector/**` → `packages/otel-collector/README.md`
   - `packages/hdx-eval/**` → `agent_docs/evals.md`
   If the anchor set isn't obvious, ask the operator. Format as a markdown bullet list.
3. **REVIEW_DIR.** Shared scratch dir outside the repo, e.g.
   `/tmp/hdx-advrev-<short-slug>`. `mkdir -p` it.
4. Write a one-paragraph scope note to `REVIEW_DIR/TARGET.md`.

State the resolved TARGET, ANCHORS, and REVIEW_DIR before launching.

## Step 1 — Phase 1: independent review (parallel, then barrier)

Launch **both reviewers concurrently** in one turn:

- **Gemini side** — `invoke_subagent(TypeName: "self", Role: "Gemini Phase-1 Reviewer", Prompt: ...)`.
  Render `review-prompt.md` with `SELF=gemini`, `PEER=codex`, `PHASE=1`, and the
  resolved TARGET / REPO / REVIEW_DIR / ANCHORS. Tell it to write
  `REVIEW_DIR/gemini.phase1.md` and return a one-paragraph summary + VERDICT.
- **Codex side** — `run_command` (with `WaitMsBeforeAsync: 500`, `BypassSandbox: true` since Codex needs network/API access):
  ```bash
  bash .agents/skills/adversarial-review/run-codex-reviewer.sh \
    --phase 1 --review-dir "$REVIEW_DIR" --repo "$REPO" \
    --target "$TARGET" --anchors "$ANCHORS_MARKDOWN" \
    --self codex --peer gemini
  ```

**BARRIER.** Do not start Phase 2 until **both** `REVIEW_DIR/gemini.phase1.md`
and `REVIEW_DIR/codex.phase1.md` exist and are non-empty. If Codex's phase file
is missing, read `REVIEW_DIR/codex.phase1.summary.md` and surface the failure
rather than proceeding with a one-sided review.

## Step 2 — Phase 2: cross-examination (parallel, then barrier)

Re-invoke **both** reviewers **fresh** (new subagent + new `codex exec`) in one
turn:

- **Gemini side** — new `invoke_subagent(TypeName: "self", Role: "Gemini Phase-2 Cross-Examiner", ...)`
  with `SELF=gemini`, `PEER=codex`, `PHASE=2`.
- **Codex side** — `run-codex-reviewer.sh ... --phase 2 --self codex --peer gemini`.

**BARRIER.** Wait for both `*.phase2.md` files.

## Step 3 — Synthesis (orchestrator, inline)

Read `gemini.phase2.md` and `codex.phase2.md`. Apply this weighting:

1. **Dedupe.** Collapse `agrees-with-mine` / `confirmed-independently` into
   single findings. Independent agreement ranks top.
2. **Weight by provenance.** `compiled` / `test-run` outranks `static-read`.
3. **Weight by anchor.** `contract` (cites an ANCHOR section) outranks `judgment`.
4. **Adjudicate disagreements.** Inspect the cited code/anchor yourself and rule.
   Don't average; decide.
5. **Surface coverage gaps.** Cross the two FILES/COVERAGE lists and report any
   axis or file neither reviewer went deep on.
6. **Flag unresolved.** Report anything `not-verified` by both as an open question.

Write the final report to `REVIEW_DIR/SYNTHESIS.md` and present:
- **Verdict:** `BLOCK` (any surviving CRITICAL/HIGH) or `PASS`, one sentence.
- **Consolidated findings** (ranked, severity, provenance, anchor-or-judgment, minimal fix).
- **Adjudicated disagreements** with deciding evidence.
- **Coverage gaps & open questions.**
- **What each reviewer ran** (lint/typecheck/tests/Go builds).

## Guardrails

- **Read-and-report only.** No GitHub comments, pushes, or source edits.
- **Identical prompt body.** Only SELF/PEER/PHASE differ between reviewers.
- **Independence is load-bearing.** Gemini reviewer is always a subagent, never
  the orchestrator.
- **One-sided is not a review.** If Codex fails, report it plainly and offer a
  single-reviewer fallback.
