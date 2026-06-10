/**
 * MV3 background service worker — the ONLY place provider credentials are read.
 *
 * Provider config lives in `chrome.storage.sync` so it roams with the user's
 * Chrome profile. Legacy flat keys (`openrouter_api_key`, `openrouter_model`)
 * lived in `chrome.storage.local` and are migrated + cleaned up on first load.
 *
 * Credentials are read here, in the worker, then handed straight to the Engine.
 * They are never put on a port message or otherwise exposed to the content
 * script or page scope.
 */
import { Engine, createDefaultRegistry, SelectorCache } from "@plug-ai/core";
import type { StorageAdapter, StoredPair } from "@plug-ai/core";
import type {
  AgUiEvent,
  AccessibilityNode,
  ProviderConfig,
  RunMode,
  RunRequest,
  RunResponse,
  ToolCall,
  ToolResult,
} from "@plug-ai/shared";

/** Legacy flat storage keys — lived in chrome.storage.local (v0.1). */
const API_KEY_STORAGE_KEY = "openrouter_api_key";
const MODEL_STORAGE_KEY = "openrouter_model";

/** New unified config key — lives in chrome.storage.sync. */
const PROVIDER_CONFIG_KEY = "provider_config";

// ---------------------------------------------------------------------------
// Selector cache — chrome.storage.sync backend
// ---------------------------------------------------------------------------

/**
 * `chrome.storage.sync` adapter for `SelectorCache`. Kept as a module-local
 * const — never exported — so the cache backend stays confined to this file.
 */
const chromeSyncAdapter: StorageAdapter = {
  async read(key: string): Promise<StoredPair[]> {
    const data = await chrome.storage.sync.get(key);
    const value = data[key];
    return Array.isArray(value) ? (value as StoredPair[]) : [];
  },
  async write(key: string, entries: StoredPair[]): Promise<void> {
    await chrome.storage.sync.set({ [key]: entries });
  },
};

const selectorCache = new SelectorCache(chromeSyncAdapter);

chrome.runtime.onConnect.addListener((port) => {
  const session = new RunSession(port);
  port.onMessage.addListener((msg: RunRequest) => session.handle(msg));
  port.onDisconnect.addListener(() => session.dispose());
});

/**
 * Tell a tab's content script to toggle the widget. On tabs that were open
 * before the extension loaded the content script isn't present, so the message
 * fails; in that case inject the declared content script(s) on demand and retry
 * once. Restricted pages (chrome://, web store, new-tab) can't be injected and
 * fail quietly.
 */
async function toggleWidgetOnTab(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "TOGGLE_WIDGET" });
  } catch {
    try {
      const scripts = chrome.runtime.getManifest().content_scripts?.[0]?.js ?? [];
      if (scripts.length) {
        await chrome.scripting.executeScript({ target: { tabId }, files: scripts });
        await chrome.tabs.sendMessage(tabId, { type: "TOGGLE_WIDGET" });
      }
    } catch {
      console.warn(`Plug AI: cannot toggle widget on tab ${tabId} (restricted page?)`);
    }
  }
}

/** Relay the rebindable shortcut to the active tab's content script. */
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-widget") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id !== undefined) void toggleWidgetOnTab(tab.id);
});

/** Toolbar-icon click toggles the widget on the clicked tab. */
chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) void toggleWidgetOnTab(tab.id);
});

/**
 * Owns one content-script connection: drives an Engine run and resolves the
 * tool-result round trips the Engine awaits.
 */
class RunSession {
  private readonly pendingTools = new Map<string, (r: ToolResult) => void>();
  private readonly engine = new Engine();
  /** Nodes for the current run — used to build identity keys for caching. */
  private runNodes: AccessibilityNode[] = [];
  /** Confirmed calls awaiting their result — keyed by call id. */
  private readonly confirmedCalls = new Map<string, ToolCall>();
  /** Origin of the active tab for the current run. */
  private runOrigin = "";

  constructor(private readonly port: chrome.runtime.Port) {}

  handle(msg: RunRequest): void {
    if (msg.type === "RUN_REQUEST") void this.start(msg.goal, msg.mode);
    else if (msg.type === "TOOL_RESULT") this.resolveTool(msg.id, msg.result);
    else if (msg.type === "APPROVE_TOOL_CALL") this.engine.approveToolCall(msg.id);
    else if (msg.type === "REJECT_TOOL_CALL") this.engine.rejectToolCall(msg.id);
  }

  private async start(goal: string, mode: RunMode): Promise<void> {
    const config = await readProviderConfig();
    if (!config) {
      this.send({ type: "NO_KEY" });
      return;
    }
    const { providerId, perProvider } = config;
    const openrouter = perProvider.openrouter;
    if (providerId !== "openrouter" || !openrouter) {
      this.send({ type: "NO_KEY" });
      return;
    }
    const { apiKey, modelId } = openrouter;

    // Resolve the active tab origin for cache keying.
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const origin = tab?.url ? safeOrigin(tab.url) : "";
    this.runOrigin = origin;

    // Pre-load cached selectors for this origin so get() is synchronous.
    if (origin) await selectorCache.load(origin);

    await this.engine.run(
      {
        goal,
        mode,
        nodes: this.runNodes,
        registry: createDefaultRegistry(),
        execute: (call) => this.executeViaContent(call),
        apiKey,
        ...(modelId ? { modelId } : {}),
        getCachedSelector: origin
          ? (identity) => selectorCache.get(origin, identity)
          : undefined,
      },
      (event) => this.emit(event),
    );
  }

  /** Forward the engine's tool call to the content script and await its result. */
  private executeViaContent(call: ToolCall): Promise<ToolResult> {
    return new Promise((resolve) => {
      this.pendingTools.set(call.id, resolve);
    });
  }

  private resolveTool(id: string, result: ToolResult): void {
    this.pendingTools.get(id)?.(result);
    this.pendingTools.delete(id);
  }

  /**
   * Content script disconnected — drop any pending tool round-trips and settle
   * any approval the Engine is awaiting, so a mid-approval run doesn't hang.
   */
  dispose(): void {
    this.pendingTools.clear();
    this.confirmedCalls.clear();
    this.engine.cancelPendingApprovals();
  }

  private emit(event: AgUiEvent): void {
    // Track confirmed calls so we can look them up when the result arrives.
    if (event.type === "TOOL_CALL_CONFIRMED") {
      this.confirmedCalls.set(event.call.id, event.call);
    }
    // On a successful tool result, cache the winning selector for this identity.
    if (event.type === "TOOL_CALL_RESULT" && event.result.ok) {
      void this.cacheWinningSelector(event.id);
    }
    this.send({ type: "EVENT", event });
  }

  /**
   * Derive the element identity from the confirmed call's node info and store
   * the selector hint in the cache. Fails silently — cache misses on bad data.
   */
  private async cacheWinningSelector(callId: string): Promise<void> {
    const origin = this.runOrigin;
    if (!origin) return;
    const call = this.confirmedCalls.get(callId);
    this.confirmedCalls.delete(callId);
    if (!call) return;
    const index = typeof call.args.index === "number" ? call.args.index : undefined;
    if (index === undefined) return;
    const node = this.runNodes[index];
    if (!node) return;
    const identity = buildIdentity(node.landmark, node.role, node.name);
    const selector = node.selectors[0];
    if (!selector) return;
    await selectorCache.set(origin, identity, selector);
  }

  private send(message: RunResponse): void {
    this.port.postMessage(message);
  }
}

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

/**
 * Build the element identity key used as the cache lookup key.
 * Format: `${landmark ?? ""}::${role}::${name}`
 */
function buildIdentity(landmark: string | undefined, role: string, name: string): string {
  return `${landmark ?? ""}::${role}::${name}`;
}

/** Extract the origin from a URL string; returns "" on parse failure. */
function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/**
 * Read the provider config from `chrome.storage.sync`.
 *
 * On first call after a v0.1 → v0.2 upgrade the new config key will be absent;
 * `migrateFromLegacyKeys` handles the one-time lift of the old local keys into
 * the new sync object. Subsequent calls find the new key already present and
 * return it directly (idempotent).
 *
 * Worker-only; credentials never leave this module.
 */
export async function readProviderConfig(): Promise<ProviderConfig | undefined> {
  await migrateFromLegacyKeys();
  const stored = await chrome.storage.sync.get(PROVIDER_CONFIG_KEY);
  const config = stored[PROVIDER_CONFIG_KEY] as ProviderConfig | undefined;
  return config;
}

/**
 * One-time migration from the v0.1 flat local keys to the v0.2 sync config.
 *
 * Rules:
 * - If the new config key already exists in sync → no-op (idempotent on restart).
 * - If legacy `openrouter_api_key` is absent or empty/whitespace → no-op;
 *   existing new config (if any) is preserved untouched.
 * - If a valid (non-empty) legacy key is found → write a new ProviderConfig to
 *   sync and delete BOTH legacy keys from local.
 *
 * Note on storage locations: old keys lived in `chrome.storage.local`; the new
 * config lives in `chrome.storage.sync` so it roams across devices.
 */
export async function migrateFromLegacyKeys(): Promise<void> {
  // Guard: if new config already present, nothing to do.
  const syncData = await chrome.storage.sync.get(PROVIDER_CONFIG_KEY);
  if (syncData[PROVIDER_CONFIG_KEY] !== undefined) {
    return;
  }

  // Read legacy keys from local storage.
  const localData = await chrome.storage.local.get([
    API_KEY_STORAGE_KEY,
    MODEL_STORAGE_KEY,
  ]);
  const rawKey = localData[API_KEY_STORAGE_KEY];
  const rawModel = localData[MODEL_STORAGE_KEY];

  const apiKey = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!apiKey) {
    // No valid legacy key — nothing to migrate; do not touch sync or local.
    return;
  }

  const modelId =
    typeof rawModel === "string" && rawModel.trim().length > 0
      ? rawModel.trim()
      : undefined;

  const config: ProviderConfig = {
    providerId: "openrouter",
    perProvider: {
      openrouter: {
        apiKey,
        ...(modelId !== undefined ? { modelId } : {}),
      },
    },
  };

  // Write new config to sync, then clean up old keys from local.
  await chrome.storage.sync.set({ [PROVIDER_CONFIG_KEY]: config });
  await chrome.storage.local.remove([API_KEY_STORAGE_KEY, MODEL_STORAGE_KEY]);
}
