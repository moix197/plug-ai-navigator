# Board: plug-ai-v0-2

**Worktree:** ../plug-ai-v0-2
**Branch:** feat/plug-ai-v0-2

## Stats

- Ready: 0 · In Progress: 0 · Blocked: 9 · Done: 0 · Failed: 1

(C00 is the format-mandated worktree card; `/execute-prd` treats it as implicitly done and never lists it in Ready.)

## Ready

_(none)_

## In Progress

_(none)_

## Blocked

- [C02](cards/C02.md) — Semantic landmarks — capture + landmark-scoped recovery (deps: C01)
- [C05](cards/C05.md) — Provider-config schema + migration + OpenRouter stays green (deps: C01, C02 — serializes shared/types.ts edit)
- [C03](cards/C03.md) — Selector-cache store — API, sync backend, quota/eviction (deps: C02, C05, C07 — serializes background.ts + core/index.ts edits)
- [C04](cards/C04.md) — Cross-page selector reuse + stale eviction (deps: C03)
- [C06](cards/C06.md) — Gemini provider end-to-end (deps: C05)
- [C07](cards/C07.md) — Ollama provider end-to-end (deps: C05, C06 — C06 serializes providers.ts / core package.json edits)
- [C08](cards/C08.md) — Preact options page — provider picker, live model list, capability warning (deps: C06, C07)
- [C09](cards/C09.md) — Tool-capability warning in engine + widget (deps: C05)
- [C10](cards/C10.md) — Final Verification (deps: C01–C09)

## Done

_(none)_

## Failed

- [C01](cards/C01.md) — Fallback selector chain + shared type update (notes: see card body)
