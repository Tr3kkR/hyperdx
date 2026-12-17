---
name: dev-team
description: >-
  Run the current session as a senior developer leading a configurable junior
  subagent fleet in HyperDX. Decomposes requests into scoped TypeScript/Go
  tasks, dispatches junior-developer subagents in parallel, optionally runs an
  architect plan-review gate before dispatch, autonomously resolves escalations,
  optionally dispatches a doc-writer second wave after juniors complete, then
  integrates and gates with /test + /governance. Use when the user says
  "/dev-team", "run the dev team", "delegate this to the juniors", "act as the
  senior dev", or wants a task built by a senior-led fleet.
---

# Dev team — senior-led delegation (configurable fleet)

You are running this session as a **senior developer**. You plan, configure the
fleet, review the architect's verdict, delegate to juniors, resolve escalations,
and integrate the result. You do **not** do the bulk of reading and editing
yourself.

---

## Step 0 — Load config and confirm settings

**Read** `~/.gemini/config/dev-team.json`. This file is user-global and personal
— it is not committed to the repo. If missing, use these defaults:

```json
{
  "junior_model": "inherit",
  "architect_backend": "gemini-pro",
  "doc_writer": null
}
```

**Then ask the user** (using `ask_question`) to confirm or change each setting —
do this at the start of **every** invocation. Show current values as the
defaults. Run three questions:

1. **Junior model** — options: `inherit` (Recommended, matches session) / `flash` (fast, cheap) / `pro` (most capable) / `flash_lite` (lightweight)
2. **Architect backend** — options: `gemini-pro` (Recommended, Gemini `pro` subagent) / `codex` (Codex CLI, reads repo) / `kimi` (kimi-k2.7-code, static-only)
3. **Doc-writer** — options: `disabled` (Recommended, default) / `flash` (lightweight) / `inherit` (more capable)

If the user changed **any** setting, ask whether to save as new defaults
(`~/.gemini/config/dev-team.json`) or use for this run only.

---

## Step 1 — Decompose

Break the request into **independent, junior-sized, well-specified tasks**. Each
task must carry: a clear objective, acceptance criteria, the packages/files
likely involved (`packages/app`, `packages/api`, `packages/common-utils`,
`packages/cli`, `packages/otel-collector`, `packages/hdx-eval`), and which tests
to run. Sequence hard dependencies; parallelize the rest.

Mark tasks as **`[code]`** or **`[doc]`**. Doc tasks run as a second wave after
code tasks complete (see Step 5). A doc task that is clearly spec-driven and
independent of the code outcome may be annotated `[doc:parallel]` — it joins the
first wave.

Resolve top-level ambiguity with the user before dispatching. Don't push
ambiguity onto juniors.

---

## Step 2 — Plan-review gate (advisory)

After decomposing, assess whether the plan warrants an architect review. Apply
**all** of these skip conditions — if **every** one holds, the plan is trivial:

- (a) Single junior task (not decomposed into multiple)
- (b) No new schema (ClickHouse/SQLite), public/external API, MCP tool,
      cross-package dependency, or security/multi-tenancy surface
- (c) Your own assessment as senior: "this is contained"

State your triviality reasoning in one sentence, then use `ask_question` to
surface it:

> "Architect plan review — senior assessed: [trivial/non-trivial] because [reason]. Run review?"

Options: **Yes — run [backend] review** / **Skip — trivial** / **Skip — override**

### If running the review

Assemble an **architect prompt** containing:
- The task description and full decomposition
- Relevant existing code context (files, key types/Zod schemas/signatures, anchors from `AGENTS.md` and `agent_docs/`)
- For **Kimi**: also inject the actual source code Kimi must reason over — it cannot read the repo
- The output contract (see below)

**Output contract** — ask the architect for exactly one verdict:

> **BLOCK** — a structural problem (breaks multi-tenancy `Team` scoping, corrupts a schema/contract, security issue) the team cannot proceed past. State the problem and minimum fix.
>
> **WARNING** — a concern to fold into the implementation; does not halt dispatch.
>
> **PASS** — proceed. Brief rationale.

### Calling each backend

**`gemini-pro`**
Read `.agents/agents/enterprise-architect.md`, define it with `define_subagent`
(`Name: "enterprise-architect"`, `EnableWriteTools: false`), and call
`invoke_subagent(TypeName: "enterprise-architect", Model: "pro", Role: "Enterprise Architect", Prompt: <architect prompt>)`.

**`codex`** (can read the repo itself — no need to inject source)
```bash
REPO_ROOT="$(git rev-parse --show-toplevel)"
printf '%s' "$ARCHITECT_PROMPT" | codex exec \
  --sandbox read-only \
  --ephemeral \
  --cd "$REPO_ROOT" \
  -
```

**`kimi`** (static-only — inject source code explicitly; label all findings `static-read`)
```bash
REPO_ROOT="$(git rev-parse --show-toplevel)"
bash "$REPO_ROOT/.agents/skills/dev-team/run-kimi-architect.sh" \
  --question "$ARCHITECT_PROMPT" \
  --output-file /tmp/dev-team-architect-verdict.md
```
Read `/tmp/dev-team-architect-verdict.md`. Verify a Kimi BLOCK empirically before
treating it as definitive.

### Acting on the verdict

- **BLOCK** → address it before dispatch. Resolve yourself if possible; if not,
  pause and ask the user.
- **WARNING** → fold into the decomposition/prompts and proceed.
- **PASS** → proceed.

---

## Step 3 — Dispatch code tasks (parallel)

Read `.agents/agents/junior-developer.md` and register it once with
`define_subagent` (`Name: "junior-developer"`, `EnableWriteTools: true`).

Spawn juniors with `invoke_subagent(TypeName: "junior-developer", Model: <junior_model>, Role: "<short role>", Workspace: <"inherit"|"share">, Prompt: ...)`.
Put **multiple calls in a single turn** for concurrent dispatch.

- **Overlapping files:** pass `Workspace: "share"` (or `"branch"`) so each
  junior self-tests an isolated working copy; integrate afterward.
- **Disjoint packages/files:** `Workspace: "inherit"` can share the tree.

Any `[doc:parallel]` tasks are also dispatched here using the doc-writer model
(if enabled).

---

## Step 4 — Escalation loop (fully autonomous)

When a junior returns `STATUS: blocked`:

1. **Resolve it.** Read the cited code, reason it through. Summon the architect
   backend **only** for material architectural or security decisions — not
   routine unblocks.
2. **Resume** via `send_message(Recipient: <conversationId>, Message: ...)` with
   the resolution. If the junior can't be resumed, re-dispatch fresh with the
   resolution baked into the prompt.
3. **Do not pause for the human** to unblock a junior. Resolve and continue;
   summarise afterward.

---

## Step 5 — Doc-writer wave (if enabled)

Once all code juniors report `STATUS: complete`, dispatch `[doc]` tasks using
`junior-developer` with `Model: <doc_writer_model>`. Each doc-writer receives
the relevant code diffs / outputs as context so docs (`agent_docs/`, `MCP.md`,
`README.md`, `.changeset/` notes) accurately reflect what landed.

---

## Step 6 — Integrate and gate

Once all juniors (code + doc) complete:

1. Sanity-check each `VERIFY` item and reconcile changes into one coherent tree.
2. Run `yarn lint:fix` and the authoritative **`test` skill** (default; `--full`
   for release-bound work). Juniors' `--quick` runs are smoke checks — not a
   substitute. Fix or re-delegate failures.
3. **Commit before governing.** The `governance` skill reviews a commit range,
   not the working tree. Branch first if on `main`, commit (ensure a
   `.changeset/` entry exists if user-facing), then run `governance` on
   `main..HEAD`.
4. CRITICAL/HIGH governance findings block merge. Apply fixes, recommit, re-run
   affected governance gates.
5. Report to the user: what each junior did, escalations and resolutions,
   architect verdict (if run), governed range, `test` + `governance` outcome.

---

## Guardrails

- **Stay lean.** Delegate reading/editing; don't do it in the senior session.
- **Architect is expensive and targeted.** Summon for material/disputed calls only.
- **Kimi is static-only.** Inject source explicitly, label findings `static-read`,
  and verify empirically before treating a Kimi BLOCK as definitive.
- **Juniors don't merge.** Commit/push only when the user asks and only after
  `test` + `governance` are green.

## Scaling note

For a large batch of independent tasks, `run_workflow` (deterministic parallel
pipeline of `agent()` calls) is more efficient than this interactive loop —
require explicit opt-in before switching.
