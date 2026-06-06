# @plug-ai/dom-tools

DOM-side primitives for Plug AI: a serializer that turns the live page into a
pruned, indexed accessibility outline, and executors that act on those indexed
elements. Both run in the content script.

## Serializer

```ts
import { serializeA11yTree } from "@plug-ai/dom-tools";

const nodes = serializeA11yTree(); // AccessibilityNode[]
```

`serializeA11yTree` walks `document.body` with a `TreeWalker`
(`NodeFilter.SHOW_ELEMENT`) and emits one node per **interactive** element.

**Interactive** = an interactive tag (`a`, `button`, `input`, `select`,
`textarea`, `summary`) or an explicit ARIA `role` in the interactive set
(`button`, `link`, `checkbox`, `tab`, `combobox`, …). Hidden `<input>`s are
skipped.

**Pruning** removes nodes that are:

- inside an `aria-hidden="true"` subtree,
- `display:none` or `visibility:hidden`,
- offscreen — zero-size or outside the viewport (`getBoundingClientRect`). Under
  JSDOM, where layout is unavailable, geometry pruning is skipped so fixtures
  remain testable.

**Collapsing & cap:** runs of more than 5 consecutive same-role nodes are
collapsed (only the first 5 kept); output is capped at **400 nodes**.

### Accessible name resolution

`resolveAccessibleName(el)` follows this fallback chain:

`aria-label` → `aria-labelledby` (dereferenced ids, joined) → `placeholder` →
visible text (`innerText`, else `textContent`).

> **Known limitation:** `aria-describedby` (supplementary description, distinct
> from the primary name) and composite-widget roles (e.g. a `combobox` that owns
> a separate `listbox`) are **not** fully resolved — names for those ARIA
> patterns may be incomplete. Tracked as a v0.2 improvement.

### AccessibilityNode schema

```ts
interface AccessibilityNode {
  index: number;        // stable handle the model refers to
  role: string;         // explicit role attr, else implicit role, else tag name
  name: string;         // resolved accessible name
  selector: string;     // stable CSS selector (unique id, else nth-of-type path)
  value?: string;       // current value of an input/textarea/select
  state?: {             // omitted when no flags apply
    disabled?: boolean; // native `disabled` or aria-disabled
    checked?: boolean;  // checkbox/radio or aria-checked
    expanded?: boolean; // aria-expanded
  };
}
```

`selector` prefers a unique `id` (`#id`); otherwise it builds an
`nth-of-type` path anchored at the nearest id-bearing ancestor.

Helper exports `resolveAccessibleName`, `computeRole`, and `buildSelector` are
available for testing and reuse.

## Executors

Each executor resolves an `index` to a live element via its node's `selector`
and returns a `ToolResult`.

```ts
import {
  clickElement,
  typeInElement,
  selectOption,
  read,
  navigate,
} from "@plug-ai/dom-tools";

clickElement(index, nodes);          // dispatches a bubbling MouseEvent
typeInElement(index, text, nodes);   // focus + clear + InputEvent + change
selectOption(index, value, nodes);   // <select> value set + change
read(index, nodes);                  // -> { ok, value: "name: value" }
navigate(url);                        // window.location.assign(url)
```

### Stale-index recovery

If a node's `selector` no longer matches an element (the page changed since
serialization), the executor returns:

```ts
{ ok: false, stale: true, error: "Selector … no longer matches" }
```

The `core` Engine reacts to `stale: true` by re-serializing and retrying the
**same** tool call, up to **2 retries**, then emits `RUN_ERROR`.

### ToolResult shape

```ts
interface ToolResult {
  ok: boolean;
  error?: string;
  stale?: boolean; // selector miss — Engine re-reads and retries
  value?: string;  // returned by `read`
}
```
