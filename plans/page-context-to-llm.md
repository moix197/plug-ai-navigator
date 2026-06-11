# Plan: Send the page outline to the LLM (stop index-probing)

**Created:** 2026-06-10
**Branch:** `fix/page-context-to-llm` (base ref: `feat/plug-ai-v0-2`)
**Status:** implementation complete (Phases 1–3); Final Verification deferred to post-merge on `feat/plug-ai-v0-2` per orchestrator

## Context

When the user issues any goal, the agent "reads" the nav element-by-element and
asks to run actions on each index — it has no idea what any element is, so it
probes (`read(0)`, `read(1)`, …) to discover the page. That is wrong: the agent
should see the page's labels (nav buttons, links, fields) up front and pick the
right element directly.

Root cause (confirmed by tracing the code):

- `engine.ts` builds the system prompt's `<page_context>` outline from
  `config.nodes` (`packages/core/src/engine.ts:165`, `:309`).
- `background.ts` passes **`nodes: []`** to the engine
  (`packages/extension/src/background.ts:106`).
- The `RUN_REQUEST` port message **never carries the serialized tree**
  (`packages/extension/src/content.ts:99`).

So `<page_context>` is always empty. The serializer already captures every
interactive element's accessible **name** (label), role, landmark, and selector
chain (`packages/dom-tools/src/serialize.ts`) — that data is computed in the
content script and thrown away instead of being sent to the model.

Two-part fix:

1. **Initial context** — send the serialized tree on `RUN_REQUEST` so the system
   prompt's `<page_context>` is populated. The model picks elements directly
   instead of probing. (Fixes the reported symptom for single-step goals.)
2. **Re-observation** — the AI SDK builds the system prompt once and loops
   internally, so after a page-mutating action the model's indices go stale.
   Attach the freshly-serialized tree to each tool result; the engine renders a
   refreshed `<page_context>` into the model-facing tool output (and strips the
   raw nodes before emitting the AG-UI event). Keeps multi-step runs oriented.

Per the orchestrator's decisions: re-observation uses the simple "full outline on
every tool result" strategy now, with a region-level **delta** ("only send what
changed") documented as a future phase. The outline is rendered **grouped by
region** (topBar / nav / main-content areas) using each node's existing
`landmark` field — more legible for the model and the natural unit for the future
delta — instead of a blunt node cap.

## Risk: medium

Touches the content↔background port protocol and the engine's prompt/tool-result
path — the core run loop. Changes are additive (new/optional message fields) and
well-covered by unit tests, but a regression here breaks every run. No new
dependencies; no credential-path changes.

## Dependencies & Risks

- **Order-sensitive:** the shared-type field must land before its
  producers/consumers compile. Phase 1 and Phase 2 each add their type field in
  the same phase as the code that uses it.
- **`vite build` does not typecheck** (esbuild). Type errors are latent — every
  phase's verification runs `tsc --noEmit` per touched package, not just the
  build. Authoritative command:
  `pnpm --filter <pkg> exec tsc -p tsconfig.json --noEmit`.
- **Pre-existing tsc error** at
  `packages/dom-tools/src/__tests__/serialize.test.ts:104-105` ('node' possibly
  undefined). NOT introduced here; the Final-Verification "zero TS errors" gate
  must account for it (fix separately or accept as known).
- **Adjacent latent bug (out of scope, flag only):** `background.ts`'s
  `RunSession.start` ignores `RUN_REQUEST.supportsTools` — the capability flag
  (C09) never reaches the engine. Phase 1 edits `start`'s signature; we will NOT
  fix `supportsTools` here to keep the change focused, but it is noted for a
  follow-up.
- **Token cost:** the outline is resent after every action. Compact (one line per
  node, grouped) but unbounded for huge pages — see the future delta phase.
- **CLAUDE.md invariants:** `packages/core` stays chrome-free; no
  core→extension import (the outline is rendered in core from raw nodes the
  content script sends); reuse the existing `formatNode`/`sanitize`/fence helpers
  rather than adding parallel rendering.

## Phases

### Phase 0: Create worktree

**This phase is always first. No exceptions.**

Create a git worktree for this plan's branch. Always confirm with the user first.

**Steps:**

- [ ] Confirm branch name (`fix/page-context-to-llm`) and base ref
      (`feat/plug-ai-v0-2`) with the user
- [ ] Run `git worktree add ../page-context-to-llm -b fix/page-context-to-llm feat/plug-ai-v0-2`
- [ ] Verify worktree is active and on the correct branch (`git worktree list`)

---

### Phase 1: Page outline reaches the LLM up front

**Risk:** medium
**Mode:** afk
**Type:** mixed
**Success criteria:** Issuing a single-step goal (e.g. "click Login") makes the
model call `click(<index>)` for the right element **directly**, with no
`read`-probing — because the system prompt now lists every interactive element
with its label and index. Observable: the engine's system prompt contains the
page outline built from the nodes the content script sent; a run no longer emits
a chain of `read` calls to discover the nav.
**Commit message:** `fix(extension+core): send serialized a11y tree to the engine so the LLM sees the page outline`

**File changes:**
| Action | File | What changes |
|---|---|---|
| modify | `packages/shared/src/types.ts` | Add `nodes: AccessibilityNode[]` to the `RUN_REQUEST` variant of `RunRequest` (required field; doc: serialized at submit time, renders the initial page outline). |
| modify | `packages/extension/src/content.ts` | In `toggleWidget`'s `onSubmit`, add `nodes: serializeA11yTree()` to the `RUN_REQUEST` payload (`serializeA11yTree` already imported). |
| modify | `packages/extension/src/background.ts` | Thread nodes: `handle` passes `msg.nodes`; `start(goal, mode)` → `start(goal, mode, nodes: AccessibilityNode[])`; replace `nodes: []` in the `RunConfig` with `nodes ?? []` (defensive default so a malformed/legacy message can't crash the `nodes.map` in the prompt builder). Add `AccessibilityNode` to the existing `@plug-ai/shared` type import. No credential-path change. |
| modify | `packages/core/src/engine.ts` | Update `OPERATOR_RULES`: replace "Refer to an element by its index when calling a tool." with guidance that the `<page_context>` outline lists every interactive element with its index, role, and label, and the model should pick the target directly from the outline by index rather than probing elements one by one. (Outline rendering already reads `config.nodes` — no logic change.) |

**Steps:**

- [x] Add the `nodes` field to `RUN_REQUEST` in `types.ts`
- [x] Send `nodes: serializeA11yTree()` from `content.ts` `onSubmit`
- [x] Thread `nodes` through `background.ts` into `RunConfig.nodes`
- [x] Update `OPERATOR_RULES` to steer the model to the outline (no more probing)
- [x] Update docs (see Documentation)
- [x] Run typecheck + tests (see Verification)

**Tests:**

| Action | File | What it covers |
|---|---|---|
| create | `packages/extension/src/__tests__/background.test.ts` | New: stub `chrome` (reuse the `vi.stubGlobal("chrome", …)` shape from `providerConfig.test.ts`) with a valid OpenRouter `provider_config`; spy on `Engine.prototype.run`; drive `RunSession.handle({ type: "RUN_REQUEST", goal, mode, nodes })`; assert `engine.run` was called with `config.nodes === nodes` (not `[]`). |
| modify | `packages/extension/src/__tests__/content.test.ts` | New case: mock `@plug-ai/ui` `mountWidget` to capture the `onSubmit` callback and stub `chrome.runtime.connect` to capture `postMessage`; toggle the widget, invoke `onSubmit("goal","manual")`, assert the posted `RUN_REQUEST` includes `nodes` equal to the serialized tree. (If the `mountWidget` mock proves intractable, fall back to asserting the payload-builder in isolation; do not drop the coverage to manual.) |
| modify | `packages/core/src/__tests__/engine.test.ts` | Extend the existing "buildSystemPrompt outline" suite to assert the system prompt is built from `config.nodes` (outline lines present for supplied nodes; empty `<page_context>` when `nodes: []`). |
| modify | `packages/core/src/__tests__/promptHardening.test.ts` | Update the assertion that pins the old "Refer to an element by its index" operator line to the new wording; keep the `<page_context>` delimiter + sanitization assertions intact. |

**Verification:**

- [x] `pnpm --filter @plug-ai/shared exec tsc -p tsconfig.json --noEmit` → exit 0
- [x] `pnpm --filter @plug-ai/core exec tsc -p tsconfig.json --noEmit` → exit 0
- [x] `pnpm --filter @plug-ai/extension exec tsc -p tsconfig.json --noEmit` → exit 0
- [x] `pnpm -r test` passes
- [ ] Manual: load the extension, open the widget on a page with a nav, issue a
      single-step goal → the model targets the right element directly (no
      `read`-probing chain in the AG-UI stream)

**Phase review:**

- [x] All Steps and Verification checkboxes ticked in the plan file
- [ ] Reviewer handoff prompt emitted in a fenced code block as the final message of this turn
- [ ] Orchestrator cleared context (`/clear`) and pasted the handoff prompt into a fresh session
- [x] Code-reviewer agent has verified this phase
- [x] Any changes from code-reviewer reflected back into this plan file
- [x] Tests for this phase written and passing
- [x] Documentation updated
- [x] Orchestrator (user) has verified and approved this phase
- [x] Changes committed
- [x] Phase marked complete

---

### Phase 2: Outline refreshes after each action (re-observation)

**Risk:** medium
**Mode:** afk
**Type:** mixed
**Success criteria:** A multi-step goal stays oriented across page changes — after
an action mutates the page, the model receives the **fresh** outline (with current
indices) in that tool's result and plans its next action against it, instead of
reusing stale indices from the initial prompt. Observable: a tool's model-facing
return includes a refreshed `<page_context>` outline; the AG-UI `TOOL_CALL_RESULT`
event carries the outcome only (no raw `nodes`).
**Commit message:** `feat(core+extension): refresh the page outline in each tool result for multi-step re-observation`

**File changes:**
| Action | File | What changes |
|---|---|---|
| modify | `packages/shared/src/types.ts` | Add optional `nodes?: AccessibilityNode[]` to `ToolResult` (doc: post-action re-serialized tree attached by the content script; the engine strips it before emitting the AG-UI event — never reaches the widget). |
| modify | `packages/extension/src/content.ts` | In `runToolCall`, serialize once into a `const nodes`, pass to the handler, and return `{ ...handler(call, nodes), nodes }`. `TOOL_DISPATCH` handlers unchanged. |
| modify | `packages/core/src/engine.ts` | Extract `renderPageContext(nodes): string` (the `<page_context>`-fenced outline) and have `buildSystemPrompt` call it (reuse `formatNode`/`sanitize`/delimiters — no duplication). In `toAiTool`'s `execute`: after the final result, `const { nodes, ...rest } = result`; emit `agui.toolCallResult(call.id, rest)`; return `nodes ? { ...rest, pageContext: renderPageContext(nodes) } : rest`. Widen `execute`'s return type from `Promise<ToolResult>` to a model-output type that allows the optional `pageContext` string (e.g. a local `type ToolOutput = ToolResult & { pageContext?: string }`) so the field isn't silently dropped by the annotation. Keep `executeWithStaleRetry`/`dispatchAttempt` operating on the full `ToolResult` (incl. `nodes`); only the final `execute` return strips/renders. `result.stale` checks unchanged. |

**Steps:**

- [x] Add optional `nodes?` to `ToolResult`
- [x] Attach `nodes` in `content.ts` `runToolCall`
- [x] Extract `renderPageContext` and reuse it in `buildSystemPrompt`
- [x] Strip `nodes` from the emitted event + render `pageContext` into the tool return
- [x] Update docs (see Documentation)
- [x] Run typecheck + tests (see Verification)

**Tests:**

| Action | File | What it covers |
|---|---|---|
| modify | `packages/core/src/__tests__/engine.test.ts` | New cases: (a) when the executor result carries `nodes`, the value returned to the AI SDK includes a `pageContext` string containing the refreshed outline; (b) the emitted `TOOL_CALL_RESULT` event's `result` does **not** contain `nodes`; (c) stale-retry still works when intermediate results carry `nodes`. |
| modify | `packages/extension/src/__tests__/content.test.ts` | New case: `runToolCall` attaches `nodes` (the serialized tree) to the returned `ToolResult` for a successful click and for an unknown-tool error path (no `nodes` when no handler). |

**Verification:**

- [x] `pnpm --filter @plug-ai/shared exec tsc -p tsconfig.json --noEmit` → exit 0
- [x] `pnpm --filter @plug-ai/core exec tsc -p tsconfig.json --noEmit` → exit 0
- [x] `pnpm --filter @plug-ai/extension exec tsc -p tsconfig.json --noEmit` → exit 0
- [x] `pnpm -r test` passes
- [ ] Manual: run a 2+ step goal (e.g. "open Settings, then toggle Dark mode") on
      a page that changes between steps → the second action targets the correct
      (renumbered) element without a stale failure

**Phase review:**

- [x] All Steps and Verification checkboxes ticked in the plan file
- [ ] Reviewer handoff prompt emitted in a fenced code block as the final message of this turn
- [ ] Orchestrator cleared context (`/clear`) and pasted the handoff prompt into a fresh session
- [x] Code-reviewer agent has verified this phase
- [x] Any changes from code-reviewer reflected back into this plan file
- [x] Tests for this phase written and passing
- [x] Documentation updated
- [x] Orchestrator (user) has verified and approved this phase
- [x] Changes committed
- [x] Phase marked complete

---

### Phase 3: Render the outline grouped by region

**Risk:** low
**Mode:** afk
**Type:** mixed
**Success criteria:** The outline the model sees is organized by page region —
elements are grouped under their landmark header (e.g. `nav: Site navigation`,
`form: Login`, `main`), with ungrouped elements under a default group. Observable:
the rendered `<page_context>` shows region headers with their nodes beneath, and
the model can reason about "the nav" vs "the main content" as coherent blocks.
**Commit message:** `feat(core): group the page-context outline by landmark region`

**File changes:**
| Action | File | What changes |
|---|---|---|
| modify | `packages/core/src/engine.ts` | In `renderPageContext`, group nodes by their `landmark` field and emit a short header per region followed by that region's `formatNode` lines; nodes without a landmark go under a default group (e.g. `page`). Drop the now-redundant trailing `(landmark)` annotation from `formatNode` (it becomes the group header). Keep everything inside the `<page_context>` fence and keep `sanitize` on all page-supplied strings (region headers included). |

**Steps:**

- [x] Group nodes by `landmark` in `renderPageContext`; emit region headers
- [x] Remove the redundant per-line landmark annotation from `formatNode`
- [x] Ensure region headers are sanitized (no delimiter-spoofing escape)
- [x] Update docs (see Documentation)
- [x] Run typecheck + tests (see Verification)

**Tests:**

| Action | File | What it covers |
|---|---|---|
| modify | `packages/core/src/__tests__/engine.test.ts` | Update the "buildSystemPrompt outline" suite for the grouped format: nodes appear under their region header; same-named nodes in different regions are disambiguated by group; ungrouped nodes fall under the default group. |
| modify | `packages/core/src/__tests__/promptHardening.test.ts` | Confirm region headers are sanitized and the `<page_context>` fence still cannot be escaped via a malicious landmark/name. |

**Verification:**

- [x] `pnpm --filter @plug-ai/core exec tsc -p tsconfig.json --noEmit` → exit 0
- [x] `pnpm -r test` passes
- [ ] Manual: on a page with multiple landmarks (nav + form + main), the
      `<page_context>` outline shows distinct region groups

**Phase review:**

- [x] All Steps and Verification checkboxes ticked in the plan file
- [ ] Reviewer handoff prompt emitted in a fenced code block as the final message of this turn
- [ ] Orchestrator cleared context (`/clear`) and pasted the handoff prompt into a fresh session
- [x] Code-reviewer agent has verified this phase
- [x] Any changes from code-reviewer reflected back into this plan file
- [x] Tests for this phase written and passing
- [x] Documentation updated
- [x] Orchestrator (user) has verified and approved this phase
- [x] Changes committed
- [x] Phase marked complete

---

### Phase 4: Final Verification

**This phase runs after all other phases are complete.**
**Mode:** hil

**Overall success criteria:**

- A goal issued on a real page makes the agent pick the right element **directly**
  from the outline (no `read`-probing chain).
- A multi-step goal stays oriented across page changes (re-observation works).
- The `<page_context>` outline is grouped by region.
- `pnpm -r test` green; `pnpm -r build` exits 0; per-package `tsc --noEmit` clean
  except the known pre-existing `serialize.test.ts:104-105` error (fixed or
  explicitly accepted).
- CLAUDE.md invariants hold: no `chrome.*` in `packages/core`; no
  `@plug-ai/extension` import in `packages/core`/`packages/dom-tools`; READMEs
  updated.

**Steps:**

- [x] Every preceding phase's checkboxes are ticked in the plan file
- [x] Code-reviewer agent reviews the entire change end-to-end (cross-phase regressions + CLAUDE.md invariants) — done per-phase (all green); no cross-phase end-to-end pass run separately
- [x] Per-phase tests pass; per-package `tsc --noEmit` clean (modulo the known pre-existing `serialize.test.ts:104-105` error)
- [x] No CLAUDE.md invariants violated (core chrome-free; no core→extension import; READMEs updated)
- [ ] **DEFERRED to post-merge per orchestrator:** full `pnpm -r build` exit 0 + manual golden path (single-step direct targeting + multi-step re-observation + region-grouped outline) confirmed in Chrome on `feat/plug-ai-v0-2`
- [ ] Overall success criteria met (pending the deferred post-merge verification above)

## Future work (out of scope — documented, not implemented)

- **Region-level delta ("only send what changed"):** instead of resending the
  full outline after every action, diff the new serialized tree against the last
  one per region and resend only the regions that changed (a lightweight
  virtual-DOM-style diff). Unifies the orchestrator's two ideas: per-region
  framing (Phase 3 lays the groundwork) + send-only-the-delta. Requires a stable
  region/identity key and last-tree state in the engine or content script. Track
  as a follow-up after this plan lands and real token cost is measured.
- **`supportsTools` threading:** fix `background.ts` so `RUN_REQUEST.supportsTools`
  reaches the engine (separate from this plan; noted in Dependencies & Risks).
- **Pre-existing `serialize.test.ts:104-105` tsc error:** fix independently.

## Documentation

| Change | Documentation location |
|---|---|
| `RUN_REQUEST` now carries the serialized tree; system prompt outline comes from it | `packages/extension/README.md` (Key isolation / message-protocol section) + `packages/core/README.md` (Engine / system-prompt section) |
| `ToolResult` carries the post-action tree; engine refreshes the outline per tool result and strips `nodes` from the AG-UI event | `packages/core/README.md` (Engine / tool-execution section) + `packages/extension/README.md` (Selector-caching / runToolCall area) |
| New message/result fields (`RunRequest.nodes`, `ToolResult.nodes`) | `packages/shared/README.md` ("Other contracts") |
| Outline grouped by landmark region | `packages/core/README.md` (system-prompt / page-context section) |

Documentation is updated as a step within each relevant phase, not as a separate phase.

## Tests

| Phase | Logic under test | Test file |
|---|---|---|
| Phase 1 | `RUN_REQUEST.nodes` → `RunConfig.nodes` threading in `RunSession` | `packages/extension/src/__tests__/background.test.ts` (new) |
| Phase 1 | `onSubmit` posts `RUN_REQUEST` with the serialized tree | `packages/extension/src/__tests__/content.test.ts` |
| Phase 1 | System prompt outline built from `config.nodes`; updated operator rules | `packages/core/src/__tests__/engine.test.ts`, `packages/core/src/__tests__/promptHardening.test.ts` |
| Phase 2 | Tool return includes refreshed `pageContext`; `TOOL_CALL_RESULT` event strips `nodes`; stale-retry intact | `packages/core/src/__tests__/engine.test.ts` |
| Phase 2 | `runToolCall` attaches post-action `nodes` to the result | `packages/extension/src/__tests__/content.test.ts` |
| Phase 3 | Outline grouped by landmark region; sanitization of region headers | `packages/core/src/__tests__/engine.test.ts`, `packages/core/src/__tests__/promptHardening.test.ts` |

Tests are written as a step within each relevant phase, not as a separate phase.

## Human Summary

**What & why:** Right now when you ask the agent to do anything, it pokes the page
one element at a time because it never actually receives the page's contents — the
list of buttons, links and fields (with their labels) is computed in the browser
tab and then thrown away instead of being sent to the AI. This plan sends that
list to the AI so it can see the nav and page up front and click the right thing
directly.

**How the phases connect:**

- **Phase 1** sends the page outline to the AI when you submit a goal. This alone
  fixes the "it probes every nav item" complaint for simple one-step commands.
- **Phase 2** re-sends a fresh outline after each action, so multi-step tasks
  (click here → the page changes → now click there) don't get confused by stale
  positions.
- **Phase 3** organizes the outline by region (top bar, nav, main content) so the
  AI reads it more like a human would — and so a future optimization can send only
  the part of the page that changed.

**End result:** you ask for something, the agent looks at the page, and clicks the
right element — no more "reading" every nav item by index.

**Trade-offs / decisions:** we resend the whole outline after each action for now
(simplest, always correct) and leave the "only send what changed" delta as a
documented future phase. We group by region instead of capping the number of
elements, so nothing important gets hidden on big pages. One adjacent bug
(`supportsTools` not reaching the engine) and one pre-existing type error are
flagged but intentionally left out of this focused change.
