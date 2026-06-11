import { describe, it, expect, beforeEach, vi } from "vitest";
import type { RunConfig } from "@plug-ai/core";
import type { AccessibilityNode } from "@plug-ai/shared";

// ---------------------------------------------------------------------------
// chrome.storage mock (same shape as providerConfig.test.ts)
// ---------------------------------------------------------------------------
// background.ts reads chrome.storage.sync (provider_config) and registers
// listeners at module scope, so chrome.runtime/commands/action must exist.

type StorageArea = {
  data: Record<string, unknown>;
  get: (keys: string | string[] | Record<string, unknown>) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
};

function makeStorageArea(): StorageArea {
  const area: StorageArea = {
    data: {},
    get(keys) {
      if (typeof keys === "string") keys = [keys];
      if (Array.isArray(keys)) {
        const result: Record<string, unknown> = {};
        for (const k of keys) {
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
    remove(keys) {
      const ks = typeof keys === "string" ? [keys] : keys;
      for (const k of ks) delete area.data[k];
      return Promise.resolve();
    },
  };
  return area;
}

let syncStore: StorageArea;
let localStore: StorageArea;

// Capture the connection listener so we can drive a RunSession.
let connectListener: ((port: unknown) => void) | undefined;

vi.stubGlobal("chrome", {
  storage: {
    get sync() { return syncStore; },
    get local() { return localStore; },
  },
  runtime: {
    onConnect: {
      addListener: (fn: (port: unknown) => void) => {
        connectListener = fn;
      },
    },
    getManifest: vi.fn(() => ({ content_scripts: [] })),
  },
  commands: {
    onCommand: { addListener: vi.fn() },
  },
  action: {
    onClicked: { addListener: vi.fn() },
  },
});

// Spy on Engine.prototype.run BEFORE importing background so the session's
// engine instance uses the spy. The spy resolves immediately (no real run).
const runSpy = vi.fn(async (_config: RunConfig, _onEvent?: unknown) => {});
vi.mock("@plug-ai/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@plug-ai/core")>();
  return {
    ...actual,
    Engine: class {
      run = runSpy;
      approveToolCall() {}
      rejectToolCall() {}
      cancelPendingApprovals() {}
    },
  };
});

// Import AFTER the global stub + mock are in place.
await import("../background.js");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface FakePort {
  onMessage: { addListener: (fn: (msg: unknown) => void) => void };
  onDisconnect: { addListener: (fn: () => void) => void };
  postMessage: (msg: unknown) => void;
}

/** Open a session via the captured onConnect listener; return its message sink. */
function openSession(): (msg: unknown) => void {
  let handler: ((msg: unknown) => void) | undefined;
  const port: FakePort = {
    onMessage: { addListener: (fn) => { handler = fn; } },
    onDisconnect: { addListener: () => {} },
    postMessage: () => {},
  };
  connectListener?.(port);
  if (!handler) throw new Error("session did not register a message handler");
  return handler;
}

const NODES: AccessibilityNode[] = [
  { index: 0, role: "button", name: "Login", selectors: ["#login"] },
  { index: 1, role: "link", name: "Sign up", selectors: ["#signup"] },
];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("RunSession — RUN_REQUEST threads nodes into RunConfig", () => {
  beforeEach(() => {
    syncStore = makeStorageArea();
    localStore = makeStorageArea();
    Object.assign(syncStore.data, {
      provider_config: {
        providerId: "openrouter",
        perProvider: { openrouter: { apiKey: "sk-test" } },
      },
    });
    runSpy.mockClear();
  });

  it("passes the message's nodes (not []) to engine.run as config.nodes", async () => {
    const handle = openSession();

    handle({ type: "RUN_REQUEST", goal: "click Login", mode: "manual", nodes: NODES });

    // start() awaits readProviderConfig (a microtask chain) before calling run.
    await vi.waitFor(() => expect(runSpy).toHaveBeenCalledOnce());

    const config = runSpy.mock.calls[0]?.[0] as RunConfig;
    expect(config.nodes).toBe(NODES);
    expect(config.goal).toBe("click Login");
    expect(config.mode).toBe("manual");
  });
});
