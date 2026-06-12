/**
 * Cross-package contracts for Plug AI.
 *
 * These types are the public surface shared by every package: the a11y node
 * shape produced by `dom-tools`, the AG-UI event stream emitted by the `core`
 * Engine, and the port message shapes exchanged between the extension's content
 * script and background service worker.
 */

/**
 * A single interactive node in the serialized accessibility tree.
 *
 * `index` is the stable handle the model uses to refer to an element; the
 * executor resolves it back to a DOM element by trying each entry of
 * `selectors` in order — an ordered fallback chain of CSS selectors for the
 * same element. The first that still matches wins; only when all fail is the
 * node treated as stale.
 */
export interface AccessibilityNode {
  index: number;
  role: string;
  name: string;
  /**
   * Ordered fallback chain of CSS selectors for this element, best first.
   * Resolution tries each in turn; the node is stale only if none match.
   */
  selectors: string[];
  /** Current value of a form control (input/textarea/select), when present. */
  value?: string;
  /**
   * The element's static `aria-haspopup` capability — that clicking it reveals a
   * popup (menu/listbox/tree/grid/dialog). The literal `"true"` is normalized to
   * `"popup"`; enum and unknown values pass through verbatim. Distinct from and
   * orthogonal to the ephemeral {@link NodeState.expanded}: `hasPopup` is *what
   * the trigger opens*, `state.expanded` is *whether it is currently open*.
   * Omitted when the element has no `aria-haspopup` (or it is `"false"`).
   */
  hasPopup?: string;
  /** ARIA/native state flags relevant to interaction. Omitted when all false. */
  state?: NodeState;
  /**
   * Short human-readable label for the nearest landmark/region ancestor, e.g.
   * `"main"`, `"nav: Site navigation"`, `"form: Login"`, `"heading: Settings"`.
   * Two uses: model disambiguation between same-named elements, and last-resort
   * landmark-scoped selector recovery. Omitted when the node has no landmark
   * ancestor.
   */
  landmark?: string;
}

/** Interaction-relevant state flags for a node. */
export interface NodeState {
  disabled?: boolean;
  checked?: boolean;
  expanded?: boolean;
}

/** Names of the tools the model may call. */
export type ToolName = "click" | "type" | "select" | "navigate" | "read";

/**
 * Autonomy level for a run.
 *
 * `manual` gates every tool call behind user approval; `auto` executes
 * non-destructive calls immediately but still gates `destructive` ones.
 */
export type RunMode = "manual" | "auto";

/** A tool call requested by the model. */
export interface ToolCall {
  /** Stable id assigned by the model/provider for this call. */
  id: string;
  name: ToolName;
  /** Validated arguments for the named tool. */
  args: Record<string, unknown>;
}

/** Outcome of executing a tool against the live DOM. */
export interface ToolResult {
  ok: boolean;
  error?: string;
  /**
   * Set when the resolved selector no longer matches an element — the page
   * changed since serialization. The Engine re-serializes and retries.
   */
  stale?: boolean;
  /** Returned by `read`: the accessible name/value of the target node. */
  value?: string;
  /**
   * Post-action re-serialized accessibility tree, attached by the content
   * script so the engine can render a refreshed `<page_context>` outline into
   * the model-facing tool output. The engine strips this before emitting the
   * AG-UI `TOOL_CALL_RESULT` event — it never reaches the widget.
   */
  nodes?: AccessibilityNode[];
}

/**
 * AG-UI event stream. The Engine emits these via its `onEvent` callback; the
 * background worker forwards them over the port and the widget renders them.
 */
export type AgUiEvent =
  | { type: "RUN_STARTED"; goal: string }
  | { type: "TEXT_MESSAGE"; text: string }
  | { type: "TOOL_CALL_PENDING"; call: ToolCall; destructive: boolean }
  | { type: "TOOL_CALL_CONFIRMED"; call: ToolCall }
  | { type: "TOOL_CALL_REJECTED"; id: string }
  | { type: "TOOL_CALL_RESULT"; id: string; result: ToolResult }
  /**
   * The chosen model cannot do tool calling. Emitted before the run halts —
   * either short-circuited up front (provider config flagged it incapable) or
   * after the provider rejected a tool-use turn. The widget renders it as a
   * warning pointing the user at the Options page.
   */
  | { type: "TOOL_CAPABILITY_WARNING"; message: string }
  | { type: "RUN_FINISHED"; status?: "completed" | "cancelled" }
  | { type: "RUN_ERROR"; error: string };

/** The set of AI providers Plug AI can dispatch to. */
export type ProviderId = "openrouter" | "gemini" | "ollama";

/**
 * Per-provider credential/config bags.
 * Only the active provider's entry needs to be populated, but the others are
 * preserved so the user can switch providers without re-entering keys.
 */
export interface ProviderConfig {
  /** Which provider to use for the next run. */
  providerId: ProviderId;
  perProvider: {
    openrouter?: {
      apiKey: string;
      modelId?: string;
    };
    gemini?: {
      apiKey: string;
      modelId?: string;
    };
    ollama?: {
      baseURL: string;
      modelId?: string;
    };
  };
}

/** Discriminator for messages sent content-script → background over the port. */
export type RunRequest =
  | {
      type: "RUN_REQUEST";
      goal: string;
      mode: RunMode;
      /**
       * The page's serialized accessibility tree, captured at submit time. The
       * engine renders it as the initial `<page_context>` outline so the model
       * sees every interactive element (label + index) up front instead of
       * probing element-by-element.
       */
      nodes: AccessibilityNode[];
      /**
       * Whether the chosen model supports tool calling, when known. The
       * background worker resolves it from `ModelInfo`; absent means "assume
       * capable" (e.g. a free-text model id).
       */
      supportsTools?: boolean;
    }
  | { type: "TOOL_RESULT"; id: string; result: ToolResult }
  | { type: "APPROVE_TOOL_CALL"; id: string }
  | { type: "REJECT_TOOL_CALL"; id: string };

/** Messages sent background → content-script over the port. */
export type RunResponse =
  | { type: "EVENT"; event: AgUiEvent }
  | { type: "NO_KEY" };
