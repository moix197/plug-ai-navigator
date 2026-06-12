# @plug-ai/shared

Cross-package contracts for Plug AI: the a11y node shape produced by
`dom-tools`, the AG-UI event stream emitted by the `core` Engine, and the port
message shapes exchanged between the extension's content script and background
service worker. These types are the public surface every other package depends
on.

## AccessibilityNode

A single interactive node in the serialized accessibility tree. `index` is the
stable handle the model uses to refer to an element; the executor resolves it
back to a DOM element by trying each entry of `selectors` in order.

| Field       | Type        | Notes                                                                                    |
| ----------- | ----------- | ---------------------------------------------------------------------------------------- |
| `index`     | `number`    | Stable handle the model refers to.                                                       |
| `role`      | `string`    | Explicit `role` attribute, else implicit role, else tag name.                            |
| `name`      | `string`    | Resolved accessible name.                                                                |
| `selectors` | `string[]`  | Ordered fallback chain of CSS selectors for the same element, best first (see below).    |
| `value?`    | `string`    | Current value of a form control (input/textarea/select), when present.                   |
| `hasPopup?` | `string`    | Static `aria-haspopup` capability (`"popup"`/`menu`/`listbox`/`tree`/`grid`/`dialog`); omitted when absent or `"false"`. See below. |
| `state?`    | `NodeState` | Interaction-relevant ARIA/native state flags (`disabled`/`checked`/`expanded`); omitted when all false. |
| `landmark?` | `string`    | Short label for the nearest landmark/region ancestor (`"main"`, `"form: Login"`, `"nav: Footer"`, `"heading: Settings"`); omitted when none. See below. |

### `selectors` — fallback chain

`selectors` is an **ordered** list of CSS selectors that all point at the same
element, best first. The executor tries each in turn and uses the first that
still matches; the node is treated as stale only when **every** candidate fails
(including an empty chain). This means a single broken selector no longer kills
a run. The chain is built by `buildSelectorChain` in `@plug-ai/dom-tools` (see
that package's README for the candidate priority order).

### `landmark` — semantic region

`landmark` names the **innermost** landmark/region ancestor of the node as a
short string (`"main"`, `"form: Login"`, `"nav: Footer"`, `"heading: Settings"`),
omitted when the node has no landmark ancestor. It serves two purposes:
disambiguating same-named controls in different regions for the model, and a
last-resort landmark-scoped selector recovery in the executor. Crucially, two
same-named controls in different landmarks get distinct strings, keeping the
per-site selector-cache key (`landmark::role::name`) collision-safe. Computed by
`resolveLandmark` in `@plug-ai/dom-tools` (see that package's README for the
recognized landmark set).

### `hasPopup` — disclosure capability

`hasPopup` carries the element's static `aria-haspopup` capability: *what a
trigger opens*, not *whether it is currently open*. It is orthogonal to
`state.expanded` (the ephemeral open/closed state) and lives at the top level for
that reason. The serializer normalizes the literal `"true"` to `"popup"` and
drops the explicit no-popup value `"false"` (and the absent attribute) to
`undefined`; the `menu`/`listbox`/`tree`/`grid`/`dialog` enum and any unknown
value pass through verbatim. `core` renders it as `opens=<value>` in the outline
(sanitized), pairing with the `[collapsed]`/`[expanded]` marker so the model
knows a closed trigger hides items it must click to reveal. Computed by
`readPopup` in `@plug-ai/dom-tools`.

## Other contracts

- `NodeState` — interaction-relevant state flags for a node.
- `ToolName`, `ToolCall`, `ToolResult` — the tool surface the model drives.
- `RunMode` — autonomy level for a run (`manual` | `auto`).
- `AgUiEvent` — the AG-UI event stream the Engine emits via `onEvent`.
- `RunRequest` / `RunResponse` — port message shapes (content ↔ background).
  `RunRequest`'s `RUN_REQUEST` variant carries `nodes: AccessibilityNode[]` —
  the serialized accessibility tree captured at submit time, which the engine
  renders as the initial `<page_context>` outline so the model sees the page up
  front instead of probing element-by-element.
