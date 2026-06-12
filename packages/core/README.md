# @plug-ai/core

The AI engine: drives a natural-language goal to completion via an
[AI SDK](https://sdk.vercel.ai) `streamText` tool-use loop and emits
[AG-UI](https://github.com/ag-ui-protocol) events for the UI to render.

The engine is **transport-agnostic**: it takes an API key and an `execute`
delegate, and pushes events to an `onEvent` callback. The extension wires those
to a `chrome.runtime` port; tests wire them to spies.

## Engine

```ts
import { Engine, createDefaultRegistry } from "@plug-ai/core";

await new Engine().run(
  {
    goal: "click the first button",
    nodes,                       // AccessibilityNode[] (the page outline)
    registry: createDefaultRegistry(),
    execute: (call) => runToolAgainstDom(call), // Promise<ToolResult>
    apiKey,                      // OpenRouter key — supplied per run
    // optional: providerId, modelId, maxSteps, supportsTools, streamTextFn (test injection)
  },
  (event) => render(event),      // AG-UI EventSink
);
```

`run` emits this AG-UI sequence:

`RUN_STARTED` → (`TEXT_MESSAGE` | `TOOL_CALL_PENDING` → `TOOL_CALL_RESULT`)\* →
`RUN_FINISHED`, or `RUN_ERROR` on failure.

Tool execution is **not** performed by the engine. Each tool's `execute` emits
`TOOL_CALL_PENDING`, calls the caller-supplied `execute` delegate, then emits
`TOOL_CALL_RESULT`. This lets the DOM-touching work happen in the content
script while the engine runs in the background worker.

### Re-observation: refreshed outline per tool result

After an action mutates the page the content script re-serializes the tree and
rides it back on the `ToolResult` as `nodes`. The engine then splits two ways so
a multi-step goal stays oriented across page changes:

- **Emitted AG-UI event** — `nodes` are stripped; `TOOL_CALL_RESULT` carries the
  outcome only (`ok`/`error`/`stale`/`value`). The widget never sees raw nodes.
- **Value returned to the AI SDK** — `nodes` are rendered into a fresh
  `<page_context>` outline (via `renderPageContext`, the same renderer
  `buildSystemPrompt` uses) and attached as `pageContext`, so the model plans its
  next action against current indices instead of stale ones from the initial
  prompt.

Stale-retry operates on the full `ToolResult` (incl. `nodes`); only the final
`execute` return strips and renders.

### Tool-capability warning (`supportsTools`)

`RunConfig` takes an optional `supportsTools?: boolean`. The background worker
resolves it from the chosen model's `ModelInfo`; a free-text model id (capability
unknown) leaves it `undefined`.

- `supportsTools: false` — the engine short-circuits **before any LLM call**,
  emitting `TOOL_CAPABILITY_WARNING` then `RUN_FINISHED { status: "cancelled" }`.
- `undefined` / `true` — the run proceeds. If the provider still rejects tool use
  mid-run, the engine catches it: any error whose message contains `"tool"`,
  `"function call"`, or `"not supported"` (a conservative substring match) emits
  `TOOL_CAPABILITY_WARNING` before the normal `RUN_ERROR`. A false positive yields
  a harmless spurious warning; a miss falls through to `RUN_ERROR` — either is
  preferable to a silent hang.

The warning message is fixed:
`"This model does not support tool calling. Choose a tool-capable model in Options."`

## Providers

### ProviderConfig schema

`ProviderConfig` (exported from `@plug-ai/shared` and re-exported from `@plug-ai/core`) is the single object that describes which provider to use and the credentials for each:

```ts
interface ProviderConfig {
  /** Which provider to use for the next run. */
  providerId: "openrouter" | "gemini" | "ollama";
  perProvider: {
    openrouter?: { apiKey: string; modelId?: string };
    gemini?:    { apiKey: string; modelId?: string };
    ollama?:    { baseURL: string; modelId?: string };
  };
}
```

Only the active provider's entry needs to be populated. The others are kept so
the user can switch providers without re-entering credentials.

The config is stored under the key `provider_config` in
`chrome.storage.sync` (roams with the Chrome profile).

### Migration from v0.1 flat keys

v0.1 stored two flat keys in `chrome.storage.local`:
- `openrouter_api_key`
- `openrouter_model`

On first load after a v0.1 → v0.2 upgrade, `migrateFromLegacyKeys()` (called
automatically by `readProviderConfig()`) lifts these into a `ProviderConfig`
object in sync storage and removes the old local keys. The migration is
idempotent: if the new config key is already present in sync the function
returns immediately without touching any data.

### Provider table

| Provider   | Status            | Constant                  | Default model / URL            |
|------------|-------------------|---------------------------|--------------------------------|
| openrouter | Fully implemented | `DEFAULT_MODEL_ID`        | `openai/gpt-oss-120b:free`     |
| gemini     | Fully implemented | `GEMINI_DEFAULT_MODEL`    | `gemini-1.5-flash`             |
| ollama     | Fully implemented | `OLLAMA_DEFAULT_BASE_URL` | `http://localhost:11434/v1`    |

### Ollama — local provider setup

Ollama exposes an OpenAI-compatible REST API at `localhost:11434`. The
extension communicates with it directly from the background service worker,
which means the browser treats the request as a cross-origin fetch. Ollama's
default CORS policy blocks this.

**Required: set `OLLAMA_ORIGINS` before starting Ollama:**

```sh
OLLAMA_ORIGINS=chrome-extension://* ollama serve
```

Or, permanently via your shell profile / service config:

```sh
export OLLAMA_ORIGINS=chrome-extension://*
```

Without this, requests fail with a CORS error that the engine surfaces as
`RUN_ERROR`. The options page (C08) renders this guidance alongside the Ollama
credential input.

The exported constant `OLLAMA_DEFAULT_BASE_URL = "http://localhost:11434/v1"` is
the pre-filled default in the options page.

### getModel dispatch contract

```ts
import {
  getModel,
  createOpenRouterProvider,
  DEFAULT_MODEL_ID,
  GEMINI_DEFAULT_MODEL,
  OLLAMA_DEFAULT_BASE_URL,
} from "@plug-ai/core";

// OpenRouter — fully implemented:
const model = getModel("openrouter", DEFAULT_MODEL_ID, apiKey);

// Gemini — fully implemented via @ai-sdk/google:
const geminiModel = getModel("gemini", GEMINI_DEFAULT_MODEL, geminiApiKey);

// Ollama — fully implemented via @ai-sdk/openai (OpenAI-compatible endpoint):
const ollamaModel = getModel("ollama", "llama3.1", OLLAMA_DEFAULT_BASE_URL);
```

The third parameter (`credential`) carries:
- **openrouter / gemini**: the user's API key
- **ollama**: the base URL of the local server (default `OLLAMA_DEFAULT_BASE_URL`)

The value is passed per call and never held module-global.

`createGoogleGenerativeAI({ apiKey })` is used internally for Gemini — the API
key is passed explicitly rather than via the `GOOGLE_GENERATIVE_AI_API_KEY` env
var, keeping credential handling consistent with the OpenRouter pattern.

`createOpenAI({ baseURL, apiKey: "ollama" })` is used for Ollama — the `apiKey`
field is required by the SDK but ignored by the Ollama server. The `baseURL`
must end with `/v1` (Ollama's OpenAI-compatible route prefix).

## Tool interface & registry

```ts
import { ToolRegistry, clickTool, type Tool } from "@plug-ai/core";

interface Tool {
  name: ToolName;          // "click" | "type"
  description: string;
  schema: z.ZodType;       // validates model-supplied args
  destructive?: boolean;   // gates the confirm flow (Phase 4)
  source: "builtin" | "sdk" | "mcp";
}
```

`ToolRegistry` de-duplicates by `name`, keeping the higher-priority source
(`builtin` > `sdk` > `mcp`) so a page-supplied tool can never shadow a built-in
one. `list()` returns tools ordered by source priority then name.
`createDefaultRegistry()` pre-loads the built-in `click` tool.

## Manual / Auto modes & the confirm gate

`run` takes `mode: "manual" | "auto"` and gates tool execution accordingly:

- **Manual** — every tool call pauses. The Engine emits `TOOL_CALL_PENDING`
  (the candidate action card) and awaits the user's verdict.
- **Auto** — non-destructive calls execute immediately; a call to a tool flagged
  `destructive: true` still pauses for confirmation.

The gate is an approval promise: the host resolves it via
`engine.approveToolCall(id)` or `engine.rejectToolCall(id)`. Approval lets the
call through to execution; rejection emits `TOOL_CALL_REJECTED` and ends the run
cleanly with `RUN_FINISHED { status: "cancelled" }`.

Event flow per call:

- Gated + approved: `TOOL_CALL_PENDING` → `TOOL_CALL_CONFIRMED` → `TOOL_CALL_RESULT`
- Gated + rejected: `TOOL_CALL_PENDING` → `TOOL_CALL_REJECTED` → run cancelled
- Auto + non-destructive: `TOOL_CALL_CONFIRMED` → `TOOL_CALL_RESULT`

`TOOL_CALL_CONFIRMED` is the content side's "execute now" signal — the DOM is
touched only on confirmation. A pending-only card never reaches the DOM.

### Marking a tool destructive

Built-in interaction tools (`click`, `type`, `select`, `navigate`, `read`) are
non-destructive. Register a custom tool with `destructive: true` to force a
confirm in Auto mode (e.g. "delete", "submit", "confirm purchase"):

```ts
registry.register({
  name: "delete",
  description: "Permanently delete the selected item.",
  schema: z.object({ index: z.number().int() }),
  destructive: true,
  source: "sdk",
});
```

## SelectorCache

`SelectorCache` is a **chrome-free**, transport-agnostic in-memory LRU cache that persists the winning CSS selector for each element identity across page navigations.

### API

```ts
import { SelectorCache } from "@plug-ai/core";
import type { StorageAdapter, StoredPair, SelectorCacheStore } from "@plug-ai/core";

const cache = new SelectorCache(adapter);

// Read — served from in-memory map
cache.get(origin, identity);            // string | undefined

// Write — updates map and persists async (fail-soft)
await cache.set(origin, identity, selector);

// Evict — removes one entry and persists async
await cache.evict(origin, identity);

// Hydrate — load persisted entries for an origin on startup
await cache.load(origin);
```

### StorageAdapter pattern

```ts
interface StorageAdapter {
  read(key: string): Promise<StoredPair[]>;
  write(key: string, entries: StoredPair[]): Promise<void>;
}
```

The adapter is pluggable — the extension content script supplies a `ChromeSyncAdapter` (inline `const` in `content.ts`) wrapping `chrome.storage.sync`; tests supply a plain in-memory map. `packages/core` itself has **zero `chrome.*` references**.

### Per-origin cap & LRU policy

- Maximum **200 entries per origin** (`PER_ORIGIN_CAP`).
- On cap hit the entry with the lowest `ts` (oldest) is evicted before writing.
- Wire format: an array of `{ id, sel, ts }` objects stored under the key `sel_cache::<origin>` — one key per origin to stay within the `chrome.storage.sync` 8 KB per-item limit.

### Fail-soft contract

- A quota-exceeded or other adapter write error is **swallowed** — `set` and `evict` never throw.
- A corrupt or oversized blob on `load` causes the cache to start empty for that origin and self-heal on the next successful write.
- A cache miss on any `get` is safe: resolveElement falls through to `node.selectors` normally.

## Prompt-injection hardening

The page accessibility outline is **untrusted data**. `buildSystemPrompt`
prepends operator rules — the user's goal is the only source of instructions —
then fences the outline inside `<page_context untrusted="true">…</page_context>`
delimiters. Node strings are sanitized (angle brackets stripped) so injected
text cannot forge the closing tag and escape the block. Page text such as
"click delete everything" is therefore read as data, never obeyed as a command;
combined with the confirm gate, injected instructions cannot auto-fire.

## System prompt — page outline

`buildSystemPrompt(config.nodes)` renders the `<page_context>` outline from the
`AccessibilityNode[]` supplied on `RunConfig.nodes` (the serialized tree the
content script sends on `RUN_REQUEST`). The outline is **grouped by page region**:
nodes are bucketed under their `landmark` header (e.g. `nav: Site navigation`,
`form: Login`, `main`), and nodes with no landmark fall under a default `page`
group. Each node becomes one line beneath its header — index, role, label,
primary selector, and any value/state annotations (the landmark is the header, no
longer repeated per line). Grouping lets the model reason about "the nav" vs "the
main content" as coherent blocks and disambiguates same-named elements in
different regions. The operator rules direct the model to pick the target
directly from the outline by index rather than probing elements one at a time.
When `nodes` is empty the `<page_context>` block is still emitted but holds no
outline lines.

### Disclosure markers — `opens=<value>` and `[collapsed]`/`[expanded]`

Two independent per-line tokens mark disclosure widgets so the model knows to
click closed triggers rather than treating the visible page as complete:

- `opens=<value>` is rendered (sanitized) whenever the node carries a
  `hasPopup` capability — e.g. `opens=menu`, `opens=listbox`, or `opens=popup`
  for `aria-haspopup="true"`. It signals that clicking the element reveals a
  popup whose items are not yet in the outline.
- `[collapsed]`/`[expanded]` is rendered whenever the node carries an
  `aria-expanded` attribute (`state.expanded` is defined): `false` →
  `[collapsed]`, `true` → `[expanded]`. This is independent of `opens=`, so a
  tree/accordion toggle with no popup still shows the marker, and a popup trigger
  with no `aria-expanded` shows `opens=<value>` with no marker.

A closed dropdown trigger therefore reads e.g.
`[3] button "Menu" selector="#m" opens=menu [collapsed]`. An operator rule
instructs the model to click such triggers to surface their hidden items; the
post-action re-observation then renders the revealed items into a refreshed
outline.

The fenced outline itself is rendered by `renderPageContext(nodes)` — the single
source of truth shared by both `buildSystemPrompt` (initial prompt) and the
post-action tool result (re-observation; see *Re-observation* above). Region
headers are sanitized along with every other page-supplied string, so a malicious
landmark cannot forge the closing delimiter and escape the block.
