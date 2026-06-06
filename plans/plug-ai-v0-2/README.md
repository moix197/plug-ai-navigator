# Plan: Plug AI v0.2 — Reliability, Learning, Multi-Provider

**Created:** 2026-06-06
**Branch:** feat/plug-ai-v0-2
**Status:** not started

## Context

v0.1 shipped the "wow demo": a Chrome MV3 extension that serializes the page's accessibility tree, calls a free OpenRouter model in the background worker, and streams actions back to a shadow-DOM widget. The core loop works. v0.2 closes three gaps that limit real-world reliability:

- **Pillar A — Richer page-context capture.** Each `AccessibilityNode` carries only one CSS selector today; if that selector goes stale the run dies. The fix is a *fallback selector chain* (ordered: unique id → aria-role+name → text match → nth-of-type path) and a *semantic landmark* field (the nearest `<main>`, `<nav>`, `<form>`, `<header>`, `<section aria-label>`, or heading scope containing the node). The executor tries selectors in order; landmark scoping is a last-resort recovery and a disambiguation hint for the model.
- **Pillar B — Per-site durable selector cache.** When a selector chain succeeds, persist the winning selector keyed by `origin + landmark-scoped element identity (role + accessible name within its landmark)`. On the next run on the same origin, inject the cached selector as the first candidate. On failure, evict it. Backend: `chrome.storage.sync` with per-origin caps and LRU eviction. Store API is an abstracted module so the backend can swap to `local` later.
- **Pillar C — Multi-provider picker.** Replace the two flat storage keys (`openrouter_api_key`, `openrouter_model`) with one provider-config object. Add Gemini (`@ai-sdk/google`) and Ollama (OpenAI-compatible endpoint at `localhost:11434/v1`). Rebuild the options page in Preact (reusing `@plug-ai/ui` setup) with a provider dropdown, conditional credential fields, and an async model dropdown with live fetch + capability warnings. OpenRouter keeps working end-to-end throughout.

Pillars A and B are sequentially dependent (B keys on A's landmark identity). Pillar C is logically parallel to A/B; the only coupling is one-card-deep serialization edges where cards share a source file (notably `shared/src/types.ts`, edited by C01/C02/C05/C09). Internal to Pillar C: C05 → C06 → C07 are ordered (shared `providers.ts` / `core/package.json`).

## Hot files (natural serialization points)

Several cards touch the same shared files. Where the shared file is **code**, the cards are explicitly serialized via `depends_on` (so two in-flight cards never edit the same source): `packages/shared/src/types.ts` (C01 → C02 → C05, with C09 after C05 — all `AccessibilityNode` / shared-type mutators chained); `packages/core/src/providers.ts` + `core/package.json` (C05 → C06 → C07); `packages/core/src/index.ts` (C05 → C06 → C07 → C03, since C03/C06/C07 all add exports); `packages/extension/src/background.ts` (C05 → C03 → C04). Where the shared file is a **README** (`packages/core/README.md`, touched by C03/C05/C06/C07/C09; `packages/dom-tools/README.md`; `packages/shared/README.md`), no extra edges are added: per the plan-issues spec these are *natural serialization points*, and `/execute-prd` already refuses to co-dispatch cards whose `touches` overlap (Ready-set condition 3), so the README writers run one-at-a-time automatically. Expect reduced parallelism on these, not a conflict.

## Scope

**In scope:**
- Fallback selector chain + landmark field on `AccessibilityNode` (shared type change)
- `resolveElement` trying selectors in order; landmark-scoped recovery as last resort
- `serializeA11yTree` capturing landmark scope per node
- `buildSystemPrompt` updated to render the new node shape
- Selector-cache store: new module (likely `packages/core/src/selectorCache.ts` or a new `@plug-ai/selector-cache` package), `chrome.storage.sync` backend, per-origin cap (≤200 entries), LRU eviction, quota-safe compaction
- Provider-config schema (`{ providerId, perProvider: { apiKey|baseURL, modelId } }`), `chrome.storage.sync` migration from legacy flat keys on first load
- `getModel` dispatch for OpenRouter / Gemini / Ollama; `@ai-sdk/google` and an OpenAI-compatible Ollama adapter
- Live model-list fetch per provider; free-text fallback on fetch failure
- Tool-capability warning when chosen model lacks tool support
- Options page rebuilt in Preact: provider dropdown → conditional credential inputs → async model dropdown + capability warning

**Explicitly out of scope (deferred):**
- YOLO toggle → v0.25
- Workflow-recipe replay, export/import → v0.4
- Viewport bounding boxes, screenshots → later
- AG-UI polish, MCP client → v0.4
- `registerAction` SDK → v0.3

## CLAUDE.md invariants

- `pnpm` only; no npm/yarn
- Selector-cache store must not import `chrome.*` from core or dom-tools — store interface lives in `@plug-ai/core` or a new package; `chrome.storage` calls live in `packages/extension/`
- No circular deps: `shared` ← `core` ← `dom-tools` ← `extension`; new cache package (if extracted) sits between `core` and `extension`
- Entry points thin: `background.ts` wires things; logic in services/helpers
- Keys never leave the background worker. The selector cache stores NO credentials (only `{ sel, ts }` per entry); `chrome.storage.sync` cache read/write happens exclusively in `background.ts`. The content script never reads/writes the cache or keys directly — it communicates via the existing port; cache hints are injected into `resolveElement` by the background worker, not fetched from the content script
- Reuse `buildSelector` / `resolveElement` — extend, don't duplicate
- Small focused functions (<30 lines)
- READMEs updated alongside code changes per card

## How to execute

**Option A — `/execute-prd plug-ai-v0-2` (recommended).**
The orchestrator `cd`s into the plan worktree and runs `/execute-prd plug-ai-v0-2`. The skill computes the Ready set, dispatches up to 3 parallel `afk` subagents, fires `code-reviewer` on each commit, and stops at the final `mode: hil` card for orchestrator sign-off.

**Option B — manual parallel sessions.**
Open N sessions in the plan worktree. Each reads BOARD.md, picks a Ready card, follows the session-pickup protocol in `.claude/skills/plan-issues/SKILL.md`. C01 is the sole level-0 card. The shared-type edits are chained C01 → C02 → C05, so once C01 lands C02 runs; once C02 lands C05 unblocks. From C05 the provider track (C06 → C07) and C09 fan out, while the cache track (C03 → C04) is ordered after C07 to serialize `core/index.ts` / `background.ts`.

## Documentation

| Change | Documentation location |
|---|---|
| `AccessibilityNode` shape (selectors[], landmark) | `packages/shared/README.md`, `packages/dom-tools/README.md` |
| `resolveElement` fallback chain + landmark recovery | `packages/dom-tools/README.md` |
| Selector-cache store API, quota policy, eviction | `packages/core/README.md` (or new package README) |
| Provider-config schema, migration, provider list | `packages/core/README.md` |
| Options page Preact rebuild, model picker, warnings | `packages/extension/README.md` |
