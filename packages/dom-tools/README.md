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
  selectors: string[];  // ordered fallback chain of CSS selectors, best first
  value?: string;       // current value of an input/textarea/select
  state?: {             // omitted when no flags apply
    disabled?: boolean; // native `disabled` or aria-disabled
    checked?: boolean;  // checkbox/radio or aria-checked
    expanded?: boolean; // aria-expanded
  };
  landmark?: string;    // nearest landmark/region ancestor label (see below)
}
```

### Semantic landmark

`landmark` names the **innermost** landmark/region ancestor of the node as a
short, human-readable string — e.g. `"main"`, `"nav: Site navigation"`,
`"form: Login"`, `"heading: Settings"`. It is omitted when the node has no
landmark ancestor.

`resolveLandmark(el)` walks ancestors (stopping at `<body>`) and returns the
first match. Landmark candidates are:

1. an explicit landmark `role` (`main`, `navigation`, `banner`, `contentinfo`,
   `complementary`, `search`, `form`, `region`),
2. the implicit-landmark tags `<main>`, `<nav>`, `<header>`, `<footer>`,
   `<aside>`, `<form>`,
3. a `<section>` / `<article>` **only when it carries an accessible name** (per
   ARIA, an unnamed section is not a region),
4. an `<h1>`–`<h6>` heading used as a section anchor.

The label is a compact prefix (`nav` / `header` / `footer` / `aside` / `main` /
`form` / `search` / `region` / `heading`) plus the landmark's accessible name
when present. Two same-named controls in **different** landmarks therefore get
**distinct** landmark strings — this keeps the per-site selector cache key
(`landmark::role::name`) collision-safe.

Two consumers use it: the `core` Engine renders it as a disambiguation hint in
the outline (`[3] button "Submit" (form: Login)`), and the executor uses it for
last-resort landmark-scoped recovery (see below). `resolveLandmark` is exported
for reuse.

### Fallback selector chain

`selectors` is an **ordered fallback chain** of CSS selectors that all point at
the same element, best first. `buildSelectorChain(el)` produces, in priority
order and keeping only those that currently resolve uniquely back to `el`:

1. a unique `#id`,
2. a `[role="X"][aria-label="Y"]` attribute combo,
3. a stable `data-*` fingerprint (`data-testid` / `data-test` / `data-qa` /
   `data-cy`),
4. the structural `nth-of-type` path (`buildSelector`, anchored at the nearest
   id-bearing ancestor).

The chain always contains at least the structural path, and ≥2 candidates for
an element with a unique `id`. Id and class candidates are escaped via
`CSS.escape` (with a JSDOM fallback); attribute values are escaped for their
double-quoted context. The executor tries each entry in order, so a single
broken selector no longer kills the run — the node is stale only when **every**
candidate fails.

Helper exports `resolveAccessibleName`, `computeRole`, `buildSelector`, and
`buildSelectorChain` are available for testing and reuse.

## Executors

Each executor resolves an `index` to a live element by trying its node's
`selectors` chain in order (first match wins) and returns a `ToolResult`.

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

If **every** selector in a node's `selectors` chain fails to match (the page
changed since serialization, or the chain is empty), the executor returns:

```ts
{ ok: false, stale: true, error: "No selector in [ … ] still matches" }
```

As long as any one candidate in the chain still resolves, the call succeeds —
a single broken primary selector falls through to the next candidate.

**Landmark-scoped recovery.** When every selector in the chain is stale and the
node carries a `landmark`, the executor makes one last attempt before declaring
the node stale: it locates the live landmark element matching the node's
`landmark` label, then searches that subtree for a descendant whose computed
role **and** accessible name match the serialized node. If found, the call
succeeds against that element; otherwise the node is reported stale. This both
recovers from selector churn within a stable region and disambiguates
same-named controls across different landmarks.

Landmark labels are **not** guaranteed unique (e.g. two `<form aria-label="Login">`).
When more than one live landmark element shares the node's `landmark` label,
recovery **aborts** and reports the node stale rather than guess a region — a
wrong click is worse than a stale report. Recovery proceeds only when the label
resolves to exactly one landmark element.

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
