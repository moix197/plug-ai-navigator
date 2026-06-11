/**
 * Content script — thin bridge between the widget and the background worker.
 *
 * It mounts the widget, relays goals to the worker over a keepalive port,
 * renders the AG-UI event stream, and executes tool calls against the DOM. The
 * API key is never requested or received here.
 *
 * Selector caching: winning selectors learned from successful tool actions are
 * persisted in `chrome.storage.sync` via the inline `ChromeSyncAdapter` and
 * reused on subsequent tool calls to the same element within the same page.
 */
import { mountWidget, type WidgetHandle } from "@plug-ai/ui";
import {
  serializeA11yTree,
  clickElement,
  typeInElement,
  selectOption,
  read,
  navigate,
} from "@plug-ai/dom-tools";
import { SelectorCache } from "@plug-ai/core";
import type { StorageAdapter, StoredPair } from "@plug-ai/core";
import type {
  AccessibilityNode,
  RunMode,
  RunRequest,
  RunResponse,
  ToolCall,
  ToolName,
  ToolResult,
} from "@plug-ai/shared";

// ---------------------------------------------------------------------------
// ChromeSyncAdapter — inline, not exported (content-script only concern)
// ---------------------------------------------------------------------------

/**
 * StorageAdapter implementation over `chrome.storage.sync`.
 * Stored per-origin so one origin's blob stays within the 8 KB per-item limit.
 */
const chromeSyncAdapter: StorageAdapter = {
  async read(key: string): Promise<StoredPair[]> {
    const result = await chrome.storage.sync.get(key);
    const raw: unknown = result[key];
    if (!Array.isArray(raw)) return [];
    return raw as StoredPair[];
  },
  async write(key: string, entries: StoredPair[]): Promise<void> {
    await chrome.storage.sync.set({ [key]: entries });
  },
};

// ---------------------------------------------------------------------------
// SelectorCache singleton for this content-script context
// ---------------------------------------------------------------------------

const cache = new SelectorCache(chromeSyncAdapter);

// Fire-and-forget hydration for the current origin — a miss until sync loads
// is acceptable; caching is a best-effort optimisation, not a correctness dependency.
void cache.load(location.origin);

// ---------------------------------------------------------------------------
// Widget state
// ---------------------------------------------------------------------------

let widget: WidgetHandle | undefined;
let port: chrome.runtime.Port | undefined;
/** Remembered for the page session so re-opening the widget keeps the mode. */
let lastMode: RunMode = "manual";
/**
 * Tool-calling capability of the chosen model, when the background worker has
 * resolved it. `undefined` means "unknown — assume capable"; the run forwards
 * it on `RUN_REQUEST` so the engine can warn + halt up front for `false`.
 */
let supportsTools: boolean | undefined;

/** Background relays the rebindable command (chrome://extensions/shortcuts). */
chrome.runtime.onMessage.addListener((msg: { type?: string }) => {
  if (msg.type === "TOGGLE_WIDGET") toggleWidget();
});

function toggleWidget(): void {
  if (widget) {
    widget.unmount();
    widget = undefined;
    port?.disconnect();
    port = undefined;
    return;
  }
  port = chrome.runtime.connect({ name: "plug-ai" });
  const runPort = port;
  widget = mountWidget({
    mode: lastMode,
    onSubmit: (goal, mode) =>
      // `supportsTools` is resolved by the background worker from the chosen
      // model's `ModelInfo`; the content script forwards it when present and
      // otherwise omits it (background assumes capable).
      sendRequest(runPort, {
        type: "RUN_REQUEST",
        goal,
        mode,
        nodes: serializeA11yTree(),
        ...(supportsTools !== undefined ? { supportsTools } : {}),
      }),
    onOpenOptions: () => chrome.runtime.openOptionsPage(),
    onApprove: (id) => sendRequest(runPort, { type: "APPROVE_TOOL_CALL", id }),
    onReject: (id) => sendRequest(runPort, { type: "REJECT_TOOL_CALL", id }),
    onModeChange: (mode) => {
      lastMode = mode;
    },
  });
  runPort.onMessage.addListener((msg: RunResponse) =>
    handleResponse(runPort, msg),
  );
  runPort.onDisconnect.addListener(() => {
    widget?.pushEvent({ type: "RUN_ERROR", error: "Connection lost" });
  });
}

function handleResponse(port: chrome.runtime.Port, msg: RunResponse): void {
  if (msg.type === "NO_KEY") {
    widget?.setMissingKey(true);
    return;
  }
  widget?.pushEvent(msg.event);
  // The Engine signals "execute now" via TOOL_CALL_CONFIRMED (after any gate);
  // TOOL_CALL_PENDING only shows the approval card and never touches the DOM.
  if (msg.event.type === "TOOL_CALL_CONFIRMED") {
    const result = runToolCall(msg.event.call);
    sendRequest(port, { type: "TOOL_RESULT", id: msg.event.call.id, result });
  }
}

/**
 * Dispatch a tool call to its DOM executor. The tree is re-serialized on every
 * call so retried (stale) calls resolve against the current page.
 *
 * For write-capable tools (click, type, select), cache callbacks are wired so:
 * - `getCachedSelector`: injects the learned selector before node.selectors
 * - `onSelectorResolved`: persists the winning selector on success (write path)
 * - `evictCachedSelector`: wired for C04; evicts a stale cache entry
 */
export function runToolCall(call: ToolCall): ToolResult {
  const handler = TOOL_DISPATCH[call.name];
  if (!handler) return { ok: false, error: `Unknown tool ${call.name}` };
  // Serialize once: the handler resolves the call against this tree, and the
  // same tree rides back on the result so the engine can refresh the outline.
  const nodes = serializeA11yTree();
  return { ...handler(call, nodes), nodes };
}

const TOOL_DISPATCH: Record<
  ToolName,
  (call: ToolCall, nodes: AccessibilityNode[]) => ToolResult
> = {
  click: (call, nodes) => {
    const origin = location.origin;
    return clickElement(call.args.index as number, nodes, {
      getCachedSelector: (id) => cache.get(origin, id),
      onSelectorResolved: (id, sel) => { void cache.set(origin, id, sel); },
      evictCachedSelector: (id) => { void cache.evict(origin, id); },
    });
  },
  type: (call, nodes) => {
    const origin = location.origin;
    return typeInElement(call.args.index as number, call.args.text as string, nodes, {
      getCachedSelector: (id) => cache.get(origin, id),
      onSelectorResolved: (id, sel) => { void cache.set(origin, id, sel); },
      evictCachedSelector: (id) => { void cache.evict(origin, id); },
    });
  },
  select: (call, nodes) => {
    const origin = location.origin;
    return selectOption(call.args.index as number, call.args.value as string, nodes, {
      getCachedSelector: (id) => cache.get(origin, id),
      onSelectorResolved: (id, sel) => { void cache.set(origin, id, sel); },
      evictCachedSelector: (id) => { void cache.evict(origin, id); },
    });
  },
  read: (call, nodes) => read(call.args.index as number, nodes),
  navigate: (call) => navigate(call.args.url as string),
};

function sendRequest(port: chrome.runtime.Port, msg: RunRequest): void {
  port.postMessage(msg);
}
