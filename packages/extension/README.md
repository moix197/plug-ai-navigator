# @plug-ai/extension

The MV3 Chrome extension — the only app in the workspace. Built with Vite +
[`@crxjs/vite-plugin`](https://crxjs.dev). It composes `@plug-ai/core`,
`@plug-ai/dom-tools`, and `@plug-ai/ui` into the end-to-end agent.

## Build & load

```sh
pnpm --filter @plug-ai/extension build   # outputs packages/extension/dist/
```

Then in Chrome:

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `packages/extension/dist/`.

## Options page — provider config

Open the extension's **Options** page (`chrome://extensions` → Plug AI →
"Details" → "Extension options") to configure your AI provider.

### Provider picker

Choose one of three providers:

| Provider | Credential required | Notes |
|---|---|---|
| **OpenRouter** | API key (`sk-or-...`) | Free models available; [get a key](https://openrouter.ai/keys) |
| **Gemini** | API key (`AIza...`) | Google AI Studio; [get a key](https://aistudio.google.com/app/apikey) |
| **Ollama** | Base URL (default `http://localhost:11434`) | Local inference; see CORS note below |

Switching providers preserves credentials already entered for the other
providers so you can switch back without re-entering them.

### Model list

After entering credentials the model dropdown fetches the live model list
from the provider's API:

- **OpenRouter** — `GET https://openrouter.ai/api/v1/models`
- **Gemini** — `GET https://generativelanguage.googleapis.com/v1beta/models?key=...`
- **Ollama** — `GET {baseURL}/api/tags`

If the fetch fails, or if it succeeds but returns zero models, the dropdown
is replaced by a free-text input so you can type a model id manually.

Models that do not declare tool-calling support show a warning badge:
> "This model may not support tool calling — runs may fail."

### Ollama CORS setup

Ollama's HTTP server blocks cross-origin requests by default. The extension
origin (`chrome-extension://<id>`) must be explicitly allowed:

```sh
OLLAMA_ORIGINS=chrome-extension://* ollama serve
```

Or set `OLLAMA_ORIGINS=chrome-extension://*` as a persistent environment
variable before starting the Ollama service. The options page displays this
instruction whenever the Ollama base URL field is shown.

### Save

Clicking **Save** writes the `ProviderConfig` object to `chrome.storage.sync`
under the key `provider_config`. The background service worker reads the same
key on each run. Credentials never leave the background worker — they are
never placed on port messages.

## Using it

1. Navigate to any page with an interactive element.
2. Press **Alt+Shift+P** to toggle the widget (the shortcut is registered as a
   rebindable command under `chrome://extensions/shortcuts`).
3. Type a command (e.g. "click the first button") and hit **Run**.
4. The widget streams the run log as the agent thinks, calls a tool, and
   reports the result.

## Selector caching

Winning CSS selectors learned from successful tool actions (click, type, select) are persisted in `chrome.storage.sync` so they can be reused on the next tool call to the same element — typically avoiding the full selector-chain scan.

**How it works:**

1. `content.ts` instantiates an inline `ChromeSyncAdapter` (a `const`, not exported) that wraps `chrome.storage.sync.get/set`.
2. A single `SelectorCache` instance is created with that adapter. On module load, `cache.load(location.origin)` is called fire-and-forget — a miss until sync loads is acceptable.
3. For each call to `clickElement`, `typeInElement`, or `selectOption`, the cache callbacks are wired:
   - `getCachedSelector(identity)` — injects the cached selector **before** `node.selectors` so `resolveElement` tries it first.
   - `onSelectorResolved(identity, sel)` — called on success; `cache.set` is called fire-and-forget (non-blocking).
   - `evictCachedSelector(identity)` — wired for C04 stale-eviction behavior; not yet consumed.
4. The element identity key is `${node.landmark ?? ""}::${node.role}::${node.name}` combined with `location.origin` as the origin key.

Cross-navigation reuse and stale eviction are implemented in C04. Within a single page load, a selector learned from one successful action is reused by the next action on the same node.

### Post-action re-observation (`runToolCall` attaches `nodes`)

`runToolCall` serializes the accessibility tree **once** per call: the handler
resolves the call against that tree, and the same tree rides back on the
`ToolResult` as `nodes` (`{ ...handler(call, nodes), nodes }`). The engine renders
those nodes into a refreshed `<page_context>` outline for the model and strips
them before emitting the AG-UI `TOOL_CALL_RESULT` event — so the widget sees the
outcome only. The unknown-tool error path returns no handler and therefore no
`nodes`.

## Key isolation (security)

Provider credentials are read **only** in the background service worker
(`src/background.ts`), straight from `chrome.storage.sync`, and handed to the
`Engine`. They are never placed on a port message, so the content script and
page scope never see them. The architecture:

```
content.ts  ──RUN_REQUEST/TOOL_RESULT──▶  background.ts  ──HTTPS──▶  Provider API
   (DOM)     ◀──AG-UI events/NO_KEY────   (reads config here)
```

`content.ts` executes tool calls against the DOM and relays results; it never
requests or receives credentials. Verified at build time: the content bundle
contains zero references to any API key or `provider_config`.

### Page outline on `RUN_REQUEST`

When the user submits a goal, `content.ts` serializes the page's accessibility
tree (`serializeA11yTree()`) and attaches it as `nodes` on the `RUN_REQUEST`
port message. The background worker threads those `nodes` straight into
`RunConfig.nodes` (defaulting to `[]` if absent), and the engine renders them as
the initial `<page_context>` outline in its system prompt. This is why the model
can target the right element by index directly instead of probing the page one
element at a time.
