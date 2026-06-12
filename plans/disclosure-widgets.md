# Plan: Make disclosure widgets discoverable to the LLM agent

**Created:** 2026-06-11
**Branch:** `fix/disclosure-widgets` (base ref: `feat/plug-ai-v0-2`)
**Status:** not started

## Context

The page serializer produces a flat, stateless snapshot of the accessibility
tree. It captures `aria-expanded` but never `aria-haspopup`, so a menu button
that opens a dropdown/popover/account-menu/combobox renders as a plain
`[N] button "Menu"` with no signal that clicking it reveals anything. Items
inside a closed dropdown are hidden in the DOM and therefore pruned by the
visibility filter, so they never appear in the initial outline. The net effect:
always-visible navigation (anchors) works, but anything behind a disclosure is
both invisible and un-hinted — the model has no reason to click the trigger, so
it never discovers the contents.

The Phase-2 re-observation work is already merged: every tool result
re-serializes the page. So once the trigger is clicked and the popup opens, the
items become visible and surface automatically. The missing piece is purely the
*hint*: mark the trigger in the outline (`opens=<value>` plus an explicit
`[collapsed]`/`[expanded]` marker) so the model knows to click it.

This plan also lands three adjacent fixes that block the same end-to-end flow:
revealed menus with more than five items are truncated by the same-role-run
collapse; icon-only triggers (hamburger menus) serialize with `name=""`; and a
pre-existing `tsc` error in the dom-tools test suite blocks a clean Final
Verification.

Out of scope (deferred): resolving `aria-controls`/`aria-owns` to live indices
(needs executor-side lookup). See Future Work.

## Risk: medium

Type and prompt-surface changes across three packages (`shared`, `dom-tools`,
`core`) that all feed the system prompt. The prompt is the prompt-injection
boundary, so every new page-supplied string must pass through `sanitize()`. The
`@plug-ai/shared` build-before-consume ordering is the main footgun. No runtime
data-loss or destructive operations; logic is additive and well-covered by the
existing jsdom + system-prompt test harnesses.

## Dependencies & Risks

- **`@plug-ai/shared` is consumed via its gitignored `dist/*.d.ts`, not source.**
  Any phase that edits `packages/shared/src/types.ts` MUST run
  `pnpm --filter @plug-ai/shared build` BEFORE any downstream `tsc --noEmit` or
  test in `dom-tools`/`core`, or the new `hasPopup` field will not exist for
  consumers and typechecks will pass/fail misleadingly. This applies to Phase 1
  only. Note the core test files themselves consume the rebuilt `dist`:
  `engine.test.ts` and `promptHardening.test.ts` both
  `import type { AccessibilityNode } from "@plug-ai/shared"` and build node
  literals that gain a `hasPopup` property — so the shared rebuild must precede
  the core `tsc --noEmit` AND the core `test` run, not just dom-tools. Phase 2
  touches no shared type and needs no rebuild (its only test file imports from
  `../serialize.js`).
- **`vite build` does NOT typecheck.** Every phase's verification must run the
  per-package `pnpm --filter <pkg> exec tsc -p tsconfig.json --noEmit`, not just
  a build.
- **Prompt-injection boundary.** The new `hasPopup` value is page-supplied (an
  attribute string). Even though it is an enum in practice, it MUST pass through
  the existing `sanitize()` when rendered into the outline — defense in depth.
- **Do not weaken Phase-1 steering.** The new disclosure-steering line in
  `OPERATOR_RULES` is an ADDITION. The existing "pick by index, do not probe"
  rule (rule 4) is pinned by `promptHardening.test.ts` — do not remove or
  reword it.
- **`packages/core` and `packages/dom-tools` stay chrome-free.** No
  `@plug-ai/extension` import may be introduced.
- **Order-sensitive:** Phase 1 establishes the `hasPopup` field and rendering;
  Phase 2 builds on the same serializer file. Run them in order.
- **Pre-existing `tsc` error** at `serialize.test.ts:104` (a
  `noUncheckedIndexedAccess` null-check on a destructured
  `const [node] = serializeA11yTree()` — confirmed in source: line 103 destructures,
  line 104 accesses `node.selectors`) is fixed inside Phase 1, clearing the
  "modulo known error" caveat for Final Verification. **Why it stays in Phase 1
  (not its own micro-step):** Phase 1 already modifies this exact file to add
  `hasPopup` capture cases, and dom-tools `tsc --noEmit` is a Phase-1 verification
  gate — leaving the error would make that gate fail and mask any real regression
  in the new cases. The fix is two lines, co-located with the new tests, and has
  no independent user-facing surface, so a standalone phase would be a horizontal
  sliver. It rides along with the serializer test changes it sits beside.

## Phases

### Phase 0: Create worktree

**This phase is always first. No exceptions.**

Create a git worktree for this plan's branch. Always confirm worktree creation
with the user before running.

**Steps:**

- [ ] Confirm branch name (`fix/disclosure-widgets`) and base ref
      (`feat/plug-ai-v0-2`) with the user
- [ ] Run `git worktree add ../disclosure-widgets -b fix/disclosure-widgets feat/plug-ai-v0-2`
- [ ] Verify worktree is active and on the correct branch (`git worktree list`)

---

### Phase 1: Dropdown triggers are marked in the outline

**Risk:** medium
**Mode:** afk
**Type:** typescript
**Success criteria:** Given a goal whose target lives behind a closed dropdown,
the model sees the trigger rendered as e.g.
`[3] button "Menu" selector="#m" opens=menu [collapsed]`, clicks it, and the
already-merged Phase-2 re-observation reveals the menu items so the goal
completes. A trigger with `aria-haspopup="true"` renders `opens=popup`; enum
values (`menu`/`listbox`/`tree`/`grid`/`dialog`) render `opens=<value>`
verbatim.

**Rendering rules (precise, both tokens independent):**

- `opens=<value>` appears **iff** `n.hasPopup` is set (serializer emits it only
  when `aria-haspopup` is present and not `"false"` — see edge cases below). It
  is rendered through `sanitize()`.
- `[collapsed]`/`[expanded]` appears **iff** `n.state?.expanded !== undefined`
  (i.e. the element carries an `aria-expanded` attribute), independent of
  whether a popup exists. `false` → `[collapsed]`, `true` → `[expanded]`. This
  replaces the current bare `if (n.state?.expanded) push("expanded")` at
  `engine.ts:379`, which emits nothing for `expanded="false"`.
- The four combinations are therefore all valid and each must have a test:
  popup + expanded attr (`opens=menu [collapsed]`); popup, no expanded attr
  (`opens=menu`, no marker — e.g. `aria-haspopup` with no `aria-expanded`);
  expanded attr, no popup (`[collapsed]`/`[expanded]` alone — e.g. a tree/accordion
  toggle); neither.

**Edge cases (serializer, Phase-1 `describeNode`):**

- `aria-haspopup` absent → `hasPopup` undefined → no `opens=`.
- `aria-haspopup="false"` → treated as NO popup; serializer leaves `hasPopup`
  undefined → no `opens=`. (Per ARIA, `"false"` is the explicit no-popup value.)
- `aria-haspopup="true"` → `hasPopup = "popup"` → `opens=popup`.
- `aria-haspopup="menu|listbox|tree|grid|dialog"` → verbatim → `opens=<value>`.
- **Unknown/invalid value** (e.g. `aria-haspopup="evil"`): **render verbatim**,
  relying on `formatNode`'s `sanitize()` to strip angle brackets. Decision: do
  NOT whitelist-drop, because (a) it keeps the serializer dumb and the security
  boundary in one place (`sanitize()` in `formatNode`), matching how every other
  page-supplied token (`role`, `name`, `value`) is handled, and (b) a forward-compat
  ARIA value we don't yet know stays useful rather than silently dropped. The
  only normalization the serializer does is the `"true"` → `"popup"` alias and
  the `"false"` → drop.
**Commit message:** `fix(dom-tools+core): mark disclosure triggers with opens=<value> and collapsed/expanded in outline`

**File changes:**
| Action | File | What changes |
|---|---|---|
| modify | `packages/shared/src/types.ts` | Add top-level optional `hasPopup?: string` to `AccessibilityNode` (mirrors `value`/`landmark` placement, with JSDoc). NOT in `NodeState`. |
| modify | `packages/dom-tools/src/serialize.ts` | In `describeNode`, read `aria-haspopup`; when present and not `"false"`, set `node.hasPopup` to the attribute value (mapping the literal `"true"` to `"popup"`, enum values verbatim). `computeState` unchanged. |
| modify | `packages/core/src/engine.ts` | In `formatNode`: render `opens=<value>` from `n.hasPopup` (sanitized); replace the bare `expanded` word with `[expanded]`/`[collapsed]` driven by `n.state?.expanded`. Add disclosure-steering line to `OPERATOR_RULES` after rule 4. |
| modify | `packages/shared/README.md` | Document `hasPopup` under the node-contract / "Other contracts" section. |
| modify | `packages/core/README.md` | Document the new outline syntax (`opens=<value>`, `[collapsed]`/`[expanded]`) in the system-prompt section. |
| modify | `packages/dom-tools/src/__tests__/serialize.test.ts` | Fix the pre-existing `tsc` null-check at line ~104 (`const [node] = ...` then `node.selectors`); add `hasPopup` capture cases. |

**Steps:**

- [ ] Add `hasPopup?: string` to `AccessibilityNode` in `packages/shared/src/types.ts`
      with JSDoc explaining it is the static `aria-haspopup` capability (orthogonal
      to the ephemeral `state.expanded`), placed alongside `value`/`landmark`.
- [ ] Build shared so downstream sees the new field:
      `pnpm --filter @plug-ai/shared build`.
- [ ] In `serialize.ts` `describeNode`: after the `state`/`landmark` block, read
      `el.getAttribute("aria-haspopup")`. If `null` OR `=== "false"`, leave
      `node.hasPopup` unset (no popup). Otherwise set it: map the literal
      `"true"` → `"popup"`; pass every other value (enum AND unknown) through
      verbatim — sanitization happens later in `formatNode`, not here. Keep this
      as a small named helper (e.g. `readPopup(el): string | undefined`) for
      readability and unit isolation. Do NOT touch `computeState`.
- [ ] In `engine.ts` `formatNode`: when `n.hasPopup` is set, push
      `opens=${sanitize(n.hasPopup)}`. Replace the current
      `if (n.state?.expanded) parts.push("expanded")` (engine.ts:379) with:
      `if (n.state?.expanded !== undefined) parts.push(n.state.expanded ? "[expanded]" : "[collapsed]")`.
      The two tokens are independent (see Rendering rules): a popup with no
      `aria-expanded` gets `opens=<value>` and NO marker; an `aria-expanded`
      node with no popup gets the marker and NO `opens=`. Order the new tokens
      after the existing `disabled`/`checked` pushes.
- [ ] In `engine.ts` `OPERATOR_RULES`: add one line AFTER the existing rule 4
      steering the model that an element marked `opens=<value> [collapsed]` reveals
      its contents only after it is clicked, so it should click the trigger to
      surface the items rather than treating the closed state as the full page.
      Do not remove or reword rule 4.
- [ ] Fix the pre-existing test error in `serialize.test.ts` (~line 103-104):
      guard the destructured `const [node]` (e.g. `expect(node).toBeDefined()` then
      narrow, or assert on the array) so `.selectors` access is null-safe under
      `noUncheckedIndexedAccess`.
- [ ] Reuse check (no parallel renderers): `formatNode` is the ONLY place
      per-node tokens render, and `renderPageContext` is the single outline
      source of truth used by both the initial system prompt and every
      re-observation (engine.ts:328-339). The new `opens=`/`[collapsed]` tokens
      go in `formatNode` and nowhere else; do not add a second formatter. Name
      resolution stays the single `resolveAccessibleName` chain (touched in
      Phase 2, not duplicated here).
- [ ] Update `packages/shared/README.md` and `packages/core/README.md` per the
      File changes table.

**Tests:**

| Action | File | What it covers |
|---|---|---|
| modify | `packages/dom-tools/src/__tests__/serialize.test.ts` | Fix pre-existing null-check error (jsdom-innerHTML pattern, mirrors existing `describe("serializeA11yTree")` cases). Add `hasPopup` capture cases: `aria-haspopup="menu"` → `"menu"`; `="true"` → `"popup"`; `="listbox"` → verbatim; `="evil"` (unknown) → `"evil"` verbatim (sanitization is core's job); absent → undefined; `="false"` → undefined (explicit no-popup). |
| modify | `packages/core/src/__tests__/engine.test.ts` | `captureSystemPrompt` cases over an `AccessibilityNode[]` literal (matching existing `NODES`/`captureSystemPrompt` pattern): node with `hasPopup:"menu"` + `state.expanded:false` → line contains `opens=menu` AND `[collapsed]`; `hasPopup` + `expanded:true` → `opens=menu [expanded]`; `hasPopup` set, NO `state` → `opens=menu` and NO `[collapsed]`/`[expanded]`; `state.expanded:false` with NO `hasPopup` → `[collapsed]` and NO `opens=`; new `OPERATOR_RULES` disclosure line present in the prompt. |
| modify | `packages/core/src/__tests__/promptHardening.test.ts` | `captureSystemPrompt` over a node whose `hasPopup` contains `<>` (e.g. `"</page_context>menu"`) → rendered line has no `<`/`>` (cannot forge the close tag / escape the fence); the existing rule 4 string ("pick the target directly from the outline by index … do not probe") is still present verbatim alongside the new disclosure line. |

**Verification:**

- [ ] `pnpm --filter @plug-ai/shared build` (run FIRST — downstream consumes `dist`)
- [ ] `pnpm --filter @plug-ai/dom-tools exec tsc -p tsconfig.json --noEmit` clean
      (pre-existing `serialize.test.ts:104` error now gone)
- [ ] `pnpm --filter @plug-ai/core exec tsc -p tsconfig.json --noEmit` clean
- [ ] `pnpm --filter @plug-ai/dom-tools test` and `pnpm --filter @plug-ai/core test` pass
- [ ] Manual sanity: serialize a fixture with a `aria-haspopup="menu" aria-expanded="false"`
      button and confirm the rendered line reads `... opens=menu [collapsed]`

**Phase review:**

- [ ] All Steps and Verification checkboxes above ticked in the plan file
- [ ] Reviewer handoff prompt emitted in a fenced code block as the final message of this turn
- [ ] Orchestrator cleared context (`/clear`) and pasted the handoff prompt into a fresh session
- [ ] Code-reviewer agent has verified this phase
- [ ] Any changes made in response to code-reviewer suggestions reflected back into this plan file
- [ ] Tests for this phase written and passing
- [ ] Documentation updated (shared + core READMEs)
- [ ] Orchestrator (user) has verified and approved this phase
- [ ] Changes committed: `fix(dom-tools+core): mark disclosure triggers with opens=<value> and collapsed/expanded in outline`
- [ ] Phase marked complete

---

### Phase 2: Big and icon-only menus work

**Risk:** low
**Mode:** afk
**Type:** typescript
**Success criteria:** When a revealed menu has more than five items, the model
sees ALL of them (no run-collapse truncation of `menuitem`/`menuitemcheckbox`/
`menuitemradio`/`option`/`tab`). An icon-only trigger (e.g. a hamburger button
with a `title` or a descendant `<img alt>` but no text/aria-label) serializes
with a real `name` instead of `""`.

**Commit message:** `fix(dom-tools): exempt menu/option/tab roles from run-collapse and add title/img-alt name fallback`

**File changes:**
| Action | File | What changes |
|---|---|---|
| modify | `packages/dom-tools/src/serialize.ts` | In the `serializeA11yTree` collapse loop (~lines 71-84), exempt `menuitem`/`menuitemcheckbox`/`menuitemradio`/`option`/`tab` roles from `SAME_ROLE_RUN_LIMIT` skipping. In `resolveAccessibleName` (~line 160), insert a `title` → descendant `<img alt>` fallback AFTER `placeholder`, before `visibleText`. |
| modify | `packages/dom-tools/README.md` | Document the name fallback chain addition and the run-collapse role exemption. |

**Steps:**

- [ ] In `serializeA11yTree`, define an exempt-role set (`menuitem`,
      `menuitemcheckbox`, `menuitemradio`, `option`, `tab`). The current loop
      (serialize.ts:78-82) updates `sameRoleRun`/`previousRole` BEFORE the
      `continue`, so bookkeeping already advances for skipped nodes — preserve
      that. ONLY relax the skip itself: change
      `if (sameRoleRun >= SAME_ROLE_RUN_LIMIT) continue;` to also require the
      role is non-exempt (`if (!EXEMPT_RUN_ROLES.has(role) && sameRoleRun >= SAME_ROLE_RUN_LIMIT) continue;`).
      Exempt roles are still counted into `sameRoleRun` and still reset it for
      the next role — they are merely emitted rather than dropped. Consequence
      to verify by test: a run of exempt items followed by a fresh run of >5
      non-exempt siblings still collapses the non-exempt run correctly (the
      exempt run resets `previousRole`, so the non-exempt count restarts at 0).
- [ ] In `resolveAccessibleName` (serialize.ts:152-163), insert the new fallbacks
      AFTER the `placeholder` branch and immediately BEFORE the final
      `return visibleText(el)` — i.e. last-but-one in the chain
      (`aria-label` → `aria-labelledby` → `placeholder` → **title → descendant
      `<img alt>`** → visibleText). Order matters for performance: the
      `el.querySelector("img[alt]")` only runs when every earlier branch returned
      empty (an unnamed element), so named elements — the common case — never pay
      the descendant query. Add: `title` attribute (trimmed, if non-empty), then
      `el.querySelector("img[alt]")`'s trimmed `alt` (if non-empty). Keep each as
      a small named helper if it aids readability; do not duplicate
      name-resolution logic — this is the sole accessible-name resolver and the
      only place the chain is defined.
- [ ] Update `packages/dom-tools/README.md` per the File changes table.

**Tests:**

| Action | File | What it covers |
|---|---|---|
| modify | `packages/dom-tools/src/__tests__/serialize.test.ts` | (jsdom-innerHTML pattern.) Run-collapse: a `role="menu"` with 7 `role="menuitem"` children → all 7 serialized (exempt, no collapse). A run of 7 generic same-role non-exempt siblings (e.g. 7 `<button>`) → still collapsed at 5 (regression guard). **Mixed run:** 7 exempt `menuitem`s immediately followed by 7 `<button>`s → all 7 menuitems present AND the buttons collapse at 5 (proves exempt emission does not corrupt the non-exempt count). Name fallback: icon button with only `title="Open menu"` → `name === "Open menu"`; icon button with only a descendant `<img alt="Menu">` → `name === "Menu"`; `title` takes precedence over the img-alt fallback; a button with a real aria-label/text never reaches the title/img-alt fallback (named elements unaffected). |

**Verification:**

- [ ] No `@plug-ai/shared` rebuild needed: Phase 2 touches no shared types, and
      `serialize.test.ts` imports only from `../serialize.js` (not `@plug-ai/shared`).
      The build-before-consume ordering is a Phase-1-only concern.
- [ ] `pnpm --filter @plug-ai/dom-tools exec tsc -p tsconfig.json --noEmit` clean
- [ ] `pnpm --filter @plug-ai/dom-tools test` passes
- [ ] Manual sanity: serialize a fixture menu with >5 items and confirm none are dropped

**Phase review:**

- [ ] All Steps and Verification checkboxes above ticked in the plan file
- [ ] Reviewer handoff prompt emitted in a fenced code block as the final message of this turn
- [ ] Orchestrator cleared context (`/clear`) and pasted the handoff prompt into a fresh session
- [ ] Code-reviewer agent has verified this phase
- [ ] Any changes made in response to code-reviewer suggestions reflected back into this plan file
- [ ] Tests for this phase written and passing
- [ ] Documentation updated (dom-tools README)
- [ ] Orchestrator (user) has verified and approved this phase
- [ ] Changes committed: `fix(dom-tools): exempt menu/option/tab roles from run-collapse and add title/img-alt name fallback`
- [ ] Phase marked complete

---

### Phase 3: Final Verification

**This phase runs after all other phases are complete.**
**Mode:** hil

**Overall success criteria:**

- A QA goal whose target lives behind a closed dropdown completes: the model
  sees the trigger marked `opens=<value> [collapsed]`, clicks it, and the
  re-observation reveals the items.
- A menu with more than five items shows all of them.
- An icon-only hamburger trigger shows a real label, not `""`.
- All per-package `tsc --noEmit` checks are clean (the previously-known
  `serialize.test.ts` error is fixed).

**Steps:**

- [ ] Every preceding phase's Steps/Verification/Phase review checkboxes are ticked in the plan file
- [ ] Reviewer handoff prompt emitted in a fenced code block (scoped to end-to-end review)
- [ ] Orchestrator cleared context (`/clear`) and pasted the handoff prompt into a fresh session
- [ ] Code-reviewer agent reviews the entire change end-to-end
- [ ] Any changes made in response to the final code-reviewer review reflected back into this plan file
- [ ] `pnpm --filter @plug-ai/shared build` then full per-package `tsc --noEmit` (shared, dom-tools, core) all clean
- [ ] All tests pass (`pnpm --filter @plug-ai/dom-tools test`, `pnpm --filter @plug-ai/core test`)
- [ ] No CLAUDE.md invariants violated (core/dom-tools stay chrome-free; helpers reused, no parallel renderers)
- [ ] Manual golden path in Chrome: (a) dropdown discovery — goal behind a closed menu completes; (b) long menu — >5 items all visible; (c) icon trigger — hamburger shows a real label
- [ ] Overall success criteria met
- [ ] All phase checkboxes above are ticked

## Documentation

| Change | Documentation location |
| ------ | ---------------------- |
| New `hasPopup?` field on `AccessibilityNode` | `packages/shared/README.md` ("Other contracts" / node-contract section) |
| Outline syntax: `opens=<value>` + `[collapsed]`/`[expanded]` | `packages/core/README.md` (system-prompt section) |
| Accessible-name `title` → descendant `<img alt>` fallback | `packages/dom-tools/README.md` |
| Run-collapse exemption for menu/option/tab roles | `packages/dom-tools/README.md` |

Documentation is added as a step within each relevant phase, not as a separate phase.

## Tests

| Phase | Logic under test | Test file |
| ----- | ---------------- | --------- |
| Phase 1 | `aria-haspopup` capture → `hasPopup` (`true`→`popup`, enum verbatim, unknown verbatim, absent/`false`→undefined) | `packages/dom-tools/src/__tests__/serialize.test.ts` |
| Phase 1 | `formatNode` renders `opens=<value>` and `[collapsed]`/`[expanded]` independently (all 4 combos); new OPERATOR_RULES line present | `packages/core/src/__tests__/engine.test.ts` |
| Phase 1 | Malicious `hasPopup` (`<>` stripped, cannot escape fence); rule 4 ("pick by index, do not probe") still intact | `packages/core/src/__tests__/promptHardening.test.ts` |
| Phase 1 | Pre-existing null-check `tsc` fix (regression-guarded by typecheck) | `packages/dom-tools/src/__tests__/serialize.test.ts` |
| Phase 2 | Menu/option/tab roles exempt from run-collapse; non-exempt run still collapses at 5; mixed exempt-then-non-exempt run | `packages/dom-tools/src/__tests__/serialize.test.ts` |
| Phase 2 | `title` and descendant `<img alt>` name fallback + precedence; named element never reaches fallback | `packages/dom-tools/src/__tests__/serialize.test.ts` |

Tests are written as a step within each relevant phase, not as a separate phase.

## Future Work

- **Resolve `aria-controls` / `aria-owns` to a live index.** This plan only
  captures `aria-haspopup` presence/value. Linking a trigger to the element it
  controls (so the outline can say "this opens element [12]") needs
  executor-side DOM lookup at serialization time and is out of scope here.
  Deferred to a future plan.
- **`supportsTools` threading** is a separate, unrelated concern — not part of
  this plan.

## Human Summary

**What & why:** Today the AI agent can see and use navigation links because
they are always on the page, but it is blind to anything hidden behind a button
that opens a dropdown, popover, account menu, combobox, or accordion. The page
snapshot we hand the model never tells it that a given button *opens something*,
and the items inside a closed menu aren't in the snapshot at all. So the model
has no reason to click the trigger and never finds the contents. We fix this by
marking those triggers in the outline (e.g. `opens=menu [collapsed]`). Because a
separate, already-shipped feature re-snapshots the page after every action, once
the model clicks the trigger the items appear automatically — we just had to give
it the nudge to click.

**How the phases connect:**

- **Phase 0** sets up an isolated git worktree.
- **Phase 1** is the core fix and a full vertical slice: a new `hasPopup` field
  flows from the serializer into the system prompt, the prompt renders
  `opens=<value>` and a clear `[collapsed]`/`[expanded]` marker, and a new
  instruction tells the model to click these triggers. We also fix a small
  pre-existing type error in the test suite while we're in that file. After this
  phase, a goal behind a dropdown actually completes.
- **Phase 2** removes two remaining blockers: long menus were being truncated
  after five items, and icon-only buttons (hamburger menus) showed up with no
  name. After this phase, big menus show every item and icon triggers get a real
  label.
- **Phase 3** is hands-on final verification in a real Chrome session across all
  three scenarios, plus clean type/test runs.

**End result:** the agent reliably discovers and operates dropdowns, account
menus, comboboxes, and similar disclosure widgets — closing the gap between
always-visible nav and everything hidden behind a click.

**Trade-offs / decisions made during planning:**

- `hasPopup` is a top-level field on the node, not part of `NodeState`, because
  the *capability* to open a popup is static and independent of whether it is
  currently expanded.
- We render `aria-haspopup="true"` as `opens=popup` and keep enum values
  (`menu`/`listbox`/`tree`/`grid`/`dialog`) verbatim — faithful to the source.
- We deliberately do NOT resolve `aria-controls`/`aria-owns` to indices yet; it
  needs executor-side lookup and is deferred.
- Every new page-supplied string still passes through the existing `sanitize()`,
  preserving the prompt-injection boundary.
