# Plug AI

Model-agnostic, free-first browser-extension harness. Type a natural-language
command and an AI agent performs the action on any web page — no developer
integration required. Everything runs client-side; the API key never leaves the
extension's background service worker.

> Status: v0.1 MVP scaffold. See [`plans/plug-ai-v0-1-mvp.md`](plans/plug-ai-v0-1-mvp.md).

## Package map

This is a [pnpm](https://pnpm.io) workspace (`packages/*`). Dependencies flow in
one direction — `extension` is the only app; everything else is a library.

| Package | Name | Responsibility | Depends on |
|---|---|---|---|
| `packages/shared` | `@plug-ai/shared` | Shared TS base config, tsup preset, cross-package types | — |
| `packages/core` | `@plug-ai/core` | AI engine, OpenRouter provider, tool registry, AG-UI events | `shared`, `ai`, `@openrouter/ai-sdk-provider` |
| `packages/dom-tools` | `@plug-ai/dom-tools` | a11y-tree serialization + DOM executors | `shared` |
| `packages/ui` | `@plug-ai/ui` | Preact shadow-DOM widget (ESM + IIFE bundle) | `shared`, `preact`, `@preact/signals` |
| `packages/extension` | `@plug-ai/extension` | MV3 Chrome extension (Vite + crxjs) | `core`, `dom-tools`, `ui` |

Internal deps use `workspace:*`. Each package exposes a `dist/` barrel; depend on
the published surface, not internal files.

## Prerequisites

- Node.js >= 20
- pnpm (pinned via `packageManager` in the root `package.json` — run with
  `corepack pnpm ...` or enable corepack: `corepack enable pnpm`)

## Commands

Run from the repo root:

```sh
pnpm install        # install all workspace deps + link internal packages
pnpm build          # build every package (pnpm -r build)
pnpm test           # run every package's tests (pnpm -r test)
pnpm lint           # type-check every package (pnpm -r lint)
```

Per-package, e.g. build just the extension:

```sh
pnpm --filter @plug-ai/extension build
```

The extension build outputs `packages/extension/dist/` (including a generated
`manifest.json`). Load that folder as an unpacked extension in Chrome via
`chrome://extensions` → "Load unpacked".
