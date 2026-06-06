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
| `state?`    | `NodeState` | Interaction-relevant ARIA/native state flags (`disabled`/`checked`/`expanded`); omitted when all false. |

### `selectors` — fallback chain

`selectors` is an **ordered** list of CSS selectors that all point at the same
element, best first. The executor tries each in turn and uses the first that
still matches; the node is treated as stale only when **every** candidate fails
(including an empty chain). This means a single broken selector no longer kills
a run. The chain is built by `buildSelectorChain` in `@plug-ai/dom-tools` (see
that package's README for the candidate priority order).

## Other contracts

- `NodeState` — interaction-relevant state flags for a node.
- `ToolName`, `ToolCall`, `ToolResult` — the tool surface the model drives.
- `RunMode` — autonomy level for a run (`manual` | `auto`).
- `AgUiEvent` — the AG-UI event stream the Engine emits via `onEvent`.
- `RunRequest` / `RunResponse` — port message shapes (content ↔ background).
