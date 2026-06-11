// @vitest-environment jsdom
/**
 * Integration test: drives content.ts's runToolCall twice on the same node.
 *
 * Call 1 — learns the winning selector (#submit-btn) via onSelectorResolved.
 * Call 2 — getCachedSelector injects #submit-btn BEFORE node.selectors so
 *           document.querySelector is called with the cached selector first.
 *
 * chrome must be stubbed BEFORE importing content.ts because the module
 * registers chrome.runtime.onMessage and calls chrome.storage.sync at
 * module scope.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { serializeA11yTree } from "@plug-ai/dom-tools";

// ---------------------------------------------------------------------------
// @plug-ai/ui mock — capture the WidgetConfig handed to mountWidget so a test
// can invoke its onSubmit callback directly. Must be hoisted before content.ts
// imports mountWidget.
// ---------------------------------------------------------------------------

const mountWidgetMock = vi.fn((_config: unknown) => undefined);
vi.mock("@plug-ai/ui", () => ({
  mountWidget: (config: unknown) => mountWidgetMock(config),
}));

// ---------------------------------------------------------------------------
// chrome stub — must happen before any import that touches chrome.*
// ---------------------------------------------------------------------------

type StorageArea = {
  data: Record<string, unknown>;
  get: (keys: string | string[] | Record<string, unknown>) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

function makeStorageArea(): StorageArea {
  const area: StorageArea = {
    data: {},
    get(keys) {
      if (typeof keys === "string") {
        const result: Record<string, unknown> = {};
        if (keys in area.data) result[keys] = area.data[keys];
        return Promise.resolve(result);
      }
      if (Array.isArray(keys)) {
        const result: Record<string, unknown> = {};
        for (const k of keys as string[]) {
          if (k in area.data) result[k] = area.data[k];
        }
        return Promise.resolve(result);
      }
      return Promise.resolve({ ...area.data });
    },
    set(items) {
      Object.assign(area.data, items);
      return Promise.resolve();
    },
  };
  return area;
}

const syncStore = makeStorageArea();

// Capture the TOGGLE_WIDGET message listener registered at module scope.
let toggleListener: ((msg: { type?: string }) => void) | undefined;

vi.stubGlobal("chrome", {
  storage: {
    sync: syncStore,
  },
  runtime: {
    onMessage: {
      addListener: (fn: (msg: { type?: string }) => void) => {
        toggleListener = fn;
      },
    },
    connect: vi.fn(),
    openOptionsPage: vi.fn(),
  },
});

// Import AFTER the global stub is in place.
const { runToolCall } = await import("../content.js");

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("content.ts — selector-cache vertical slice", () => {
  beforeEach(() => {
    // Reset the sync store between tests.
    syncStore.data = {};
    // Reset the DOM.
    document.body.innerHTML = "";
  });

  it("call 2 queries the cached selector BEFORE node.selectors (querySelector spy)", async () => {
    // Render a button that serializeA11yTree will discover.
    // Give it an id so the selector chain includes #submit-btn.
    document.body.innerHTML = `<button id="submit-btn" aria-label="Submit">Submit</button>`;

    const originalQuerySelector = document.querySelector.bind(document);
    const querySelectorCalls: string[] = [];

    const spy = vi
      .spyOn(document, "querySelector")
      .mockImplementation((sel: string) => {
        querySelectorCalls.push(sel);
        return originalQuerySelector(sel);
      });

    // Build a ToolCall for click at index 0.
    const call = {
      id: "tc-1",
      name: "click" as const,
      args: { index: 0 },
    };

    // Call 1 — resolves via node.selectors, learns the winning selector.
    runToolCall(call);

    // Allow any async cache.set Promises to flush.
    await Promise.resolve();
    await Promise.resolve();

    // Grab the winning selector that was used in call 1 (the first querySelector
    // hit that returned non-null).
    const call1Queries = [...querySelectorCalls];
    const winningSelector = call1Queries.find(
      (sel) => originalQuerySelector(sel) !== null,
    );
    expect(winningSelector).toBeDefined();

    // Reset spy call log before call 2.
    querySelectorCalls.length = 0;

    // Call 2 — should inject the cached selector FIRST.
    runToolCall({ ...call, id: "tc-2" });

    // The very first querySelector call in call 2 must be the cached selector.
    expect(querySelectorCalls.length).toBeGreaterThan(0);
    expect(querySelectorCalls[0]).toBe(winningSelector);

    spy.mockRestore();
  });

  it("runToolCall returns ok:true for a click on a present node", () => {
    document.body.innerHTML = `<button id="btn" aria-label="Go">Go</button>`;

    const result = runToolCall({
      id: "tc-3",
      name: "click" as const,
      args: { index: 0 },
    });

    expect(result.ok).toBe(true);
  });

  it("runToolCall returns an error for an unknown tool name", () => {
    const result = runToolCall({
      id: "tc-4",
      name: "unknown" as unknown as "click",
      args: {},
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/unknown tool/i);
  });

  it("attaches the serialized tree as nodes on a successful click result", () => {
    document.body.innerHTML = `<button id="btn" aria-label="Go">Go</button>`;

    const result = runToolCall({
      id: "tc-5",
      name: "click" as const,
      args: { index: 0 },
    });

    expect(result.ok).toBe(true);
    expect(result.nodes).toEqual(serializeA11yTree());
  });

  it("does not attach nodes when no handler matches (unknown tool)", () => {
    const result = runToolCall({
      id: "tc-6",
      name: "unknown" as unknown as "click",
      args: {},
    });

    expect(result.ok).toBe(false);
    expect(result.nodes).toBeUndefined();
  });
});

describe("content.ts — onSubmit posts RUN_REQUEST with the serialized tree", () => {
  beforeEach(() => {
    syncStore.data = {};
    document.body.innerHTML = "";
    mountWidgetMock.mockReset();
  });

  it("includes nodes equal to the serialized a11y tree in the posted RUN_REQUEST", () => {
    // A page with a discoverable interactive element so the tree is non-empty.
    document.body.innerHTML = `<button id="login" aria-label="Login">Login</button>`;

    // Stub the port that chrome.runtime.connect returns; capture postMessage.
    const posted: unknown[] = [];
    const port = {
      postMessage: (msg: unknown) => posted.push(msg),
      disconnect: vi.fn(),
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
    };
    (chrome.runtime.connect as ReturnType<typeof vi.fn>).mockReturnValue(port);

    // Toggle the widget (mounts it) via the captured TOGGLE_WIDGET listener.
    toggleListener?.({ type: "TOGGLE_WIDGET" });

    // mountWidget received the WidgetConfig — grab its onSubmit.
    expect(mountWidgetMock).toHaveBeenCalledOnce();
    const config = mountWidgetMock.mock.calls[0]?.[0] as {
      onSubmit: (goal: string, mode: "manual" | "auto") => void;
    };

    config.onSubmit("click Login", "manual");

    const runRequest = posted.find(
      (m): m is { type: string; nodes: unknown } =>
        typeof m === "object" && m !== null && (m as { type?: string }).type === "RUN_REQUEST",
    );
    expect(runRequest).toBeDefined();
    expect(runRequest!.nodes).toEqual(serializeA11yTree());
  });
});
