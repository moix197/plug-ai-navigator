# @plug-ai/ui

The Plug AI widget: a Preact component mounted into a **closed shadow root** on
the host page. It renders a goal input, a submit button, and a scrollable run
log of AG-UI events — and a "paste key" prompt when no API key is stored.

The widget is pure presentation. All behavior arrives via callbacks; it never
touches the network, storage, or the API key.

## Mount API

```ts
import { mountWidget } from "@plug-ai/ui";

const handle = mountWidget({
  onSubmit: (goal) => sendGoalToWorker(goal),
  onOpenOptions: () => chrome.runtime.openOptionsPage(),
  missingKey: false, // optional initial state
});

handle.pushEvent(event);       // append an AG-UI event to the run log
handle.setMissingKey(true);    // show the "paste key" prompt
handle.unmount();              // tear down the widget + its shadow host
```

`mountWidget` creates a host `<div>`, attaches a **closed** shadow root, and
renders `<Widget>` inside it. A closed root keeps the widget's DOM out of the
page's reach and the page's scripts out of the widget. It returns a
`WidgetHandle` for imperatively pushing events and unmounting.

## Event rendering

AG-UI events pushed via `pushEvent` render as one-line entries in the run log,
with one exception: a `TOOL_CAPABILITY_WARNING` event renders as a distinct
**yellow warning card** carrying its `message` — by default
`"This model does not support tool calling. Choose a tool-capable model in Options."`
This surfaces when the chosen model can't do tool calling (the engine emits it
before halting), pointing the user at the Options page to pick a tool-capable
model.

## Shadow-DOM approach

- Host element appended to `document.documentElement`.
- `attachShadow({ mode: "closed" })` — the page cannot query the widget's
  internals via `element.shadowRoot`.
- Styles are inline on the rendered elements, so no global CSS leaks in or out.
- The package also ships an **IIFE** bundle (`dist/index.global.js`, global
  `PlugAiUi`) with Preact bundled in, for direct injection where no module
  loader is available.
