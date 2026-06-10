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

## Options page — API key

Open the extension's **Options** page (`chrome://extensions` → Plug AI →
"Details" → "Extension options"), paste your
[OpenRouter](https://openrouter.ai) API key, and click **Save**. The key is
stored in `chrome.storage.local` under `openrouter_api_key`.

## Using it

1. Navigate to any page with an interactive element.
2. Press **Alt+Shift+P** to toggle the widget (the shortcut is registered as a
   rebindable command under `chrome://extensions/shortcuts`).
3. Type a command (e.g. "click the first button") and hit **Run**.
4. The widget streams the run log as the agent thinks, calls a tool, and
   reports the result.

> Phase 2 uses a hardcoded 3-node accessibility stub, so the demo targets
> generic `button` / `a` / `input` selectors. Real serialization lands in
> Phase 3.

## Selector cache (chrome.storage.sync)

The extension automatically learns winning CSS selectors and persists them in
`chrome.storage.sync` so they roam across devices and survive browser restarts.

### What is cached

For each successful tool action, the background worker stores:

```
key:   sel_cache::<origin>          (e.g. sel_cache::https://example.com)
value: [{ id, sel, ts }, ...]       (array of up to 200 entries per origin)
```

- **id** — element identity: `${landmark ?? ""}::${role}::${name}`
- **sel** — the winning CSS selector that resolved the element
- **ts** — Unix ms timestamp used for LRU eviction ordering

### Quota policy

- **Per-origin cap:** 200 entries (~10 KB). Inserting entry 201 silently evicts
  the oldest (lowest `ts`). At 10 active origins that is ~100 KB — the global
  `chrome.storage.sync` limit. If you regularly use more than 10 sites, consider
  reducing the cap (tracked for v0.3 review).
- **Fail-soft:** a quota write failure is swallowed; the run is never broken.
- **Stale eviction:** when a cached selector fails (C04), the entry is evicted
  and the next run re-learns the correct selector.

### Where it lives

`chrome.storage.sync` read/write is confined to `background.ts`. The content
script never accesses the cache directly. The `SelectorCache` class in
`@plug-ai/core` is transport-agnostic; the `chrome.*` calls are in the
`ChromeSyncAdapter` local constant in `background.ts`.

## Key isolation (security)

The OpenRouter key is read **only** in the background service worker
(`src/background.ts`), straight from `chrome.storage.local`, and handed to the
`Engine`. It is never placed on a port message, so the content script and page
scope never see it. The architecture:

```
content.ts  ──RUN_REQUEST/TOOL_RESULT──▶  background.ts  ──HTTPS──▶  OpenRouter
   (DOM)     ◀──AG-UI events/NO_KEY────   (reads key here)
```

`content.ts` executes tool calls against the DOM and relays results; it never
requests or receives the key. Verified at build time: the content bundle
contains zero references to `openrouter_api_key`.
