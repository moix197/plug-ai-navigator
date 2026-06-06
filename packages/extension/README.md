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
