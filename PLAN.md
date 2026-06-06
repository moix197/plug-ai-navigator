# Plug AI — a model-agnostic, free-first harness to drive any web app with AI

## Context

**The idea:** a "Chromecast for non-smart websites." A plug-and-play layer you drop onto any
site (or run as a browser extension) so users can type natural language ("create a project",
"filter this table to last month", "go to billing") and have an AI perform the actions they'd
otherwise do by hand in the frontend.

**The ethos (locked with the user):** be **provider-agnostic and free-first**, like OpenCode —
a thin *harness*, not a service. It works out of the box on **free/cheap models**, and if a user
brings a key to any subscription (OpenRouter credits, ChatGPT/OpenAI, Anthropic, Gemini, local
Ollama), it leverages those too. **We host nothing** — we own only the client-side utility layer.

**Why now / the white space** (research):
- **Developer-wired copilots** ([CopilotKit](https://www.copilotkit.ai/)/AG-UI, [Command AI](https://www.command.ai/), Sierra, Decagon) act, but only on actions the host dev manually registers — high effort.
- **User-side browser agents** ([browser-use](https://github.com/browser-use/browser-use), computer-use) act on any site but the *end user* installs them.
- **Paste-and-go script widgets** are **RAG chat only** — they answer, they can't *do*.
- Nobody owns **"a free, model-agnostic, paste-and-go (or extension) agent that drives the host's own frontend."** DOM-driving is commoditized; the moat is **reliability, safety, and the free/agnostic distribution**.

**One hard technical wall:** a cross-origin **iframe is sandboxed by the [same-origin policy](https://developer.mozilla.org/en-US/docs/Web/Security/Same-origin_policy)** — it can render a chat bubble and `postMessage`, but cannot read or click the host page. The embeds that *can* act are a **first-party `<script>` tag** (runs in host origin → full DOM) and a **browser-extension content script** (DOM access on any site). We use both; the iframe is at most an optional UI surface.

## Decisions locked with the user

1. **Provider-agnostic engine, free by default.** Default gateway = **OpenRouter** (one free key → free *and* paid models); optional native providers (Ollama local/private, Gemini, OpenAI/ChatGPT, Anthropic) via BYO key behind the same interface.
2. **Build on the Vercel AI SDK** (`ai` + `@ai-sdk/*`) — free, open-source, the same stack OpenCode uses; normalizes tool-calling + streaming across providers so the agent loop is written once. Not a Vercel service, no extra cost, calls providers directly. **[models.dev](https://github.com/anomalyco/models.dev)** drives a live model picker (filter by `tool_call` support + price).
3. **Autonomy is a user-settable mode**, not fixed: **Manual** (step-confirm) ↔ **Auto** (full multi-step, no per-step approval) — because approving every step = doing it by hand. **Safety floor:** destructive/irreversible actions still confirm even in Auto, unless the user opts into a "YOLO" toggle. **Capability-aware default:** weak free models default to Manual/constrained single-step; strong models can run Auto.
4. **Hybrid action model**, one planner ranking **registered > backend(MCP) > DOM**.
5. **No first-party hosted services.** All LLM calls run in the **extension background service worker** (host permissions bypass page CORS → providers callable directly, no proxy). DOM-mode "site context" is a **local cache on the user's machine**. Registered actions / MCP tools are hosted by the customer.
6. **Two shells, one engine:** a **browser extension** (out-of-the-box, any site) and an **embeddable SDK** (`<script>`/npm, adds `registerAction`).

## Architecture

**Model layer (agnostic):** Vercel AI SDK `LanguageModelV2` interface. Provider registry maps a `providerID/modelID` string to an `@ai-sdk/*` package + auth. Default = `@openrouter/ai-sdk-provider`; also `@ai-sdk/google` (Gemini), `@ai-sdk/openai`, `@ai-sdk/anthropic`, and an Ollama community provider. The picker is populated from **models.dev**, filtered to `tool_call == true`, showing price/context live. **Biggest gotcha:** tool-calling/streaming *capability* drift across providers (Ollama especially) — gate model selection on the `tool_call` flag and prefer OpenRouter's feature-aware free router.

**Monorepo (pnpm workspaces, tsup/esbuild):**

```
packages/
  core/       planner loop, autonomy modes, Tool registry + ranking, provider registry (AI SDK),
              SiteContextStore interface, AG-UI event types, models.dev catalog client
  dom-tools/  accessibility-tree serializer, element indexer, action executors, recipe cache (no chrome.*)
  ui/         shadow-DOM chat widget (Preact + @preact/signals), AG-UI renderer, confirm modal, mode/model picker
  sdk/        npm + <script> entry, registerAction API, IndexedDB store, (later) MCP client
  extension/  Manifest V3: background service worker (all LLM calls) + content script + options page, chrome.storage
  shared/     tsconfig / eslint / tsup presets, shared types
```

`core` + `dom-tools` are platform-agnostic. Each shell injects a `ModelProvider`, `SiteContextStore`, and `ToolSource[]` into the same `Engine`.

**Unified tool abstraction** — DOM, registered, and MCP tools all implement one `Tool` interface (`source`, `destructive?`); the registry de-dupes by name with priority `registered(30) > mcp(20) > dom(10)`.

**Planner loop (`Engine.run`)** — uses the AI SDK's `streamText({ model, tools, messages })` tool-call cycle:
- **Auto mode:** loop tool calls until done; execute non-destructive immediately; destructive → confirm (unless YOLO).
- **Manual / constrained mode (weak models):** extract a *candidate action menu* from the DOM, ask the model to pick the single next action, present it, await confirm, execute, repeat. Keeps weak models on rails.
- Streams **AG-UI events** to the UI (`RUN_STARTED`, `TEXT_MESSAGE`, `THINKING`, `TOOL_CALL_PENDING/CONFIRMED/REJECTED`, `TOOL_CALL_RESULT`, `STATE_PATCH`, `RUN_FINISHED/ERROR`).

**DOM-driven mode:** serialize the **accessibility tree** (role/name/value/state), not raw DOM — smaller, stabler. Index each actionable node `[12]`; the `index→{selector,role}` map stays in JS, never sent to the model. Downsample to ~400 nodes (prune aria-hidden/offscreen, collapse repeated rows). Executors (`click`/`type`/`select`/`navigate`/`read`) resolve index→live element, scroll into view, dispatch real native events; stale index → `isError` so the planner re-reads. **Confirm gate on every destructive op** (and every step in Manual mode).

**Local site-context store** (`chrome.storage.local` for extension, IndexedDB via `idb` for SDK, shared export JSON): per-origin learned map of stable `selectors`, route `ariaHash` digests, and successful **recipes** (intent→steps). On a matching repeat visit, offer a `replay_recipe` tool first → fewer tokens, higher reliability — and lets weaker/cheaper models succeed on previously-learned tasks.

**`registerAction` SDK surface** (AG-UI-shaped, the reliable path):

```ts
const plug = PlugAI.init({ provider: 'openrouter', apiKey: userKey /* or 'ollama' */, mode: 'auto' });
plug.registerAction({
  name: 'create_project',
  description: 'Create a new project in the workspace',
  parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  handler: async ({ name }) => { const p = await api.projects.create({ name }); router.push(`/p/${p.id}`); return `Created ${p.id}`; },
});
plug.mount();
```

`<script>` build exposes the same surface on `window.PlugAI`. Registered actions become `source:'registered'` tools the planner prefers.

**Key-safety per shell:** extension keeps keys in the background worker → safe, no proxy. For the **injected SDK**, calling a provider from the page would expose the key in DevTools — so the SDK requires **per-end-user keys** or a **thin customer-hosted proxy** (the customer's server, consistent with "we host nothing"). Documented, not solved by us.

## Tech choices (bundle-aware)

- **Provider layer:** Vercel AI SDK (`ai`) + `@ai-sdk/*` providers — free, tree-shakeable; fine in a service worker. Catalog via models.dev JSON.
- **UI:** Preact (~4KB) + `@preact/signals` in a **closed Shadow DOM** with constructable stylesheets — full isolation, tiny.
- **Bundler:** tsup (esbuild) for libs (ESM + IIFE); extension via Vite + `@crxjs/vite-plugin` (MV3).
- **MV3:** all LLM `fetch` in the **background service worker** (relaxed CSP + host permissions); content script only reads/serializes/executes DOM and renders the widget in a closed shadow root, over `chrome.runtime` ports.
- **Free/local providers:** OpenRouter (default), Ollama localhost (`OLLAMA_ORIGINS=chrome-extension://*`), Gemini free tier — all callable from the worker without a proxy.

## MVP milestones

- **v0.1 — the "wow" demo (extension only).** Content script serializes the a11y tree → worker calls a free **OpenRouter** model (BYO free key, ~30s onboarding) with DOM tools → shadow-DOM widget streams the run with a **mode toggle (Manual/Auto)** and a **confirm modal before writes**. In-memory store stub; no registered actions/MCP/recipes yet. *"Open any site, paste a free key, type a command, watch it act."*
- **v0.2 — learning + agnostic picker.** Richer page-context capture (fallback selector chain + semantic landmarks); auto-learned durable **selector cache** on `chrome.storage.sync` keyed by origin + landmark-scoped identity (no workflow replay yet); proper provider/model picker with live per-provider model fetch; add Ollama + Gemini providers. *Deferred to later: workflow-recipe replay + export/import (v0.4); viewport boxes/screenshots (later).*
- **v0.25 — autonomy polish.** "YOLO" toggle: opt-in setting that lets Auto mode skip the destructive-action confirm gate (split out of v0.2 to keep the three v0.2 pillars focused).
- **v0.3 — SDK.** `registerAction`, IndexedDB store, `<script>`/npm build; planner prefers registered actions; document per-user-key / customer-proxy patterns.
- **v0.4 — standards parity.** MCP client to a customer-hosted endpoint, export/import context JSON, AG-UI polish.

## Critical files to create

- `packages/core/src/engine.ts` — planner loop, autonomy modes (Auto / Manual-constrained), confirm gate
- `packages/core/src/providers.ts` — AI SDK provider registry + models.dev catalog client
- `packages/core/src/toolRegistry.ts`, `packages/core/src/agui.ts` — ranking/de-dupe + event types
- `packages/core/src/siteContextStore.ts` — store interface + SiteContext schema (selectors, ariaHash, recipes)
- `packages/dom-tools/src/serialize.ts`, `packages/dom-tools/src/executors.ts` — a11y-tree→indexed outline + action exec + recipe cache
- `packages/ui/src/Widget.tsx` — Preact shadow-DOM chat + mode/model picker + confirm modal
- `packages/sdk/src/index.ts`, `packages/sdk/src/stores/indexedDbStore.ts` — `registerAction`, `<script>` entry, store
- `packages/extension/src/background.ts`, `packages/extension/src/content.ts`, `manifest.json` — provider calls + DOM bridge + MV3 wiring

## Top risks → mitigation

1. **Free/small models are weak at multi-step tool-use** → tier autonomy by capability (Manual/constrained for weak, Auto for strong); recipe cache lets cheap models replay learned tasks; gate picker on models.dev `tool_call`.
2. **DOM reliability** → a11y-tree + role/name resolution + post-action verify + recipe cache; prefer registered/MCP tools; cap retries at 2.
3. **Prompt injection from page content** → treat page text as untrusted *data* in a delimited block; operator rules in the system prompt; confirm gate means injected "click delete" can't auto-fire.
4. **API-key handling** → extension keeps keys in the worker; SDK requires per-user keys or a customer proxy (never a shared key in injected page context).
5. **Destructive-action safety** → confirm on every `destructive` op even in Auto, unless the user explicitly enables YOLO; irreversible ops blocked until approval.
6. **Provider drift (tool-calling/streaming)** → lean on the AI SDK's normalization + OpenRouter's feature-aware routing; integration-test the loop per provider.

## Verification (per milestone)

- **v0.1:** load the unpacked MV3 extension in Chrome; paste a free OpenRouter key; on 3–4 unrelated sites (a SaaS dashboard, a settings page, a data table) run commands in **both Manual and Auto** modes. Confirm: a11y serialization is sane; a free tool-capable model emits valid tool calls; Auto runs multi-step without per-step approval but still **blocks a destructive command** ("delete X") until confirm; page-injected instructions are ignored.
- **v0.2+:** re-run commands on a second visit and assert a recipe replays with fewer tokens (log token counts); unit-test the serializer (DOM fixture→outline) and store (put/get/export round-trip); verify the models.dev picker hides non-tool models.
- **v0.3:** in a tiny demo app, `registerAction` a `create_project` handler; confirm the planner calls it (not DOM mode) and respects the mode setting.
- Throughout: a provider-matrix integration test running the tool-use loop against OpenRouter (free model), Gemini, and Ollama with BYO keys from env.

## Open questions for later (not blocking v0.1)

- Monetization (the harness is free/OSS? paid extension tier? per-seat SDK license? optional hosted proxy/key-management as the paid product?).
- Whether to ever offer an *optional* thin hosted proxy for teams that don't want keys client-side.
- Name/branding (folder is `plug-ai`).
