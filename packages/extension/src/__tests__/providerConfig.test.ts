import { describe, it, expect, beforeEach, vi } from "vitest";

// ---------------------------------------------------------------------------
// chrome.storage mock
// ---------------------------------------------------------------------------
// `background.ts` calls chrome.storage.sync and chrome.storage.local.
// We simulate them with plain in-memory maps.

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

// Hoist the chrome global before any module is loaded.
// background.ts registers listeners at module scope, so chrome.runtime,
// chrome.commands, and chrome.action must exist (with no-op stubs) to avoid
// errors on import. Only chrome.storage.sync and chrome.storage.local need
// real implementations for these tests.
vi.stubGlobal("chrome", {
  storage: {
    get sync() { return syncStore; },
    get local() { return localStore; },
  },
  runtime: {
    onConnect: { addListener: vi.fn() },
    getManifest: vi.fn(() => ({ content_scripts: [] })),
  },
  commands: {
    onCommand: { addListener: vi.fn() },
  },
  action: {
    onClicked: { addListener: vi.fn() },
  },
});

// Import AFTER the global stub is in place so the module sees `chrome`.
const { readProviderConfig, migrateFromLegacyKeys } = await import("../background.js");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resetStores(
  localData: Record<string, unknown> = {},
  syncData: Record<string, unknown> = {},
) {
  syncStore = makeStorageArea();
  localStore = makeStorageArea();
  Object.assign(syncStore.data, syncData);
  Object.assign(localStore.data, localData);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("migrateFromLegacyKeys", () => {
  beforeEach(() => resetStores());

  it("migrates a valid legacy api key into sync and removes local keys", async () => {
    resetStores({ openrouter_api_key: "sk-abc", openrouter_model: "some/model" });

    await migrateFromLegacyKeys();

    expect(syncStore.data["provider_config"]).toMatchObject({
      providerId: "openrouter",
      perProvider: {
        openrouter: { apiKey: "sk-abc", modelId: "some/model" },
      },
    });
    expect(localStore.data["openrouter_api_key"]).toBeUndefined();
    expect(localStore.data["openrouter_model"]).toBeUndefined();
  });

  it("migrates without modelId when model key is absent", async () => {
    resetStores({ openrouter_api_key: "sk-abc" });

    await migrateFromLegacyKeys();

    const config = syncStore.data["provider_config"] as {
      perProvider: { openrouter: { apiKey: string; modelId?: string } };
    };
    expect(config.perProvider.openrouter.apiKey).toBe("sk-abc");
    expect(config.perProvider.openrouter.modelId).toBeUndefined();
  });

  it("does nothing when legacy keys are absent", async () => {
    resetStores();

    await migrateFromLegacyKeys();

    expect(syncStore.data["provider_config"]).toBeUndefined();
  });

  it("does not migrate when legacy api key is empty string", async () => {
    resetStores({ openrouter_api_key: "", openrouter_model: "some/model" });

    await migrateFromLegacyKeys();

    expect(syncStore.data["provider_config"]).toBeUndefined();
    // local keys are NOT deleted because no migration happened
    expect(localStore.data["openrouter_api_key"]).toBe("");
  });

  it("does not migrate when legacy api key is whitespace-only", async () => {
    resetStores({ openrouter_api_key: "   " });

    await migrateFromLegacyKeys();

    expect(syncStore.data["provider_config"]).toBeUndefined();
  });

  it("is idempotent: second call when new config already exists is a no-op", async () => {
    const existing = {
      providerId: "openrouter" as const,
      perProvider: { openrouter: { apiKey: "sk-existing", modelId: "existing/model" } },
    };
    resetStores(
      { openrouter_api_key: "sk-different" },
      { provider_config: existing },
    );

    await migrateFromLegacyKeys();

    // Existing config must not be overwritten.
    expect(syncStore.data["provider_config"]).toEqual(existing);
    // Local legacy key is still there (migration guard bailed early).
    expect(localStore.data["openrouter_api_key"]).toBe("sk-different");
  });
});

describe("readProviderConfig", () => {
  beforeEach(() => resetStores());

  it("returns undefined when no config and no legacy keys", async () => {
    resetStores();

    const config = await readProviderConfig();

    expect(config).toBeUndefined();
  });

  it("returns config after migrating legacy keys", async () => {
    resetStores({ openrouter_api_key: "sk-legacy" });

    const config = await readProviderConfig();

    expect(config).toMatchObject({
      providerId: "openrouter",
      perProvider: { openrouter: { apiKey: "sk-legacy" } },
    });
  });

  it("returns existing config directly (no migration needed)", async () => {
    const existing = {
      providerId: "openrouter" as const,
      perProvider: { openrouter: { apiKey: "sk-sync" } },
    };
    resetStores({}, { provider_config: existing });

    const config = await readProviderConfig();

    expect(config).toEqual(existing);
  });

  it("is idempotent on service-worker restart: calling twice returns same config, no data loss", async () => {
    resetStores({ openrouter_api_key: "sk-restart" });

    const first = await readProviderConfig();
    const second = await readProviderConfig();

    expect(first).toEqual(second);
    expect(first?.perProvider.openrouter?.apiKey).toBe("sk-restart");
    // Local legacy key cleaned after first call — second call does not double-delete
    expect(localStore.data["openrouter_api_key"]).toBeUndefined();
  });

  it("does not clobber existing config when legacy key is empty", async () => {
    const existing = {
      providerId: "openrouter" as const,
      perProvider: { openrouter: { apiKey: "sk-existing" } },
    };
    // Straggler empty legacy key — must not replace valid sync config.
    resetStores(
      { openrouter_api_key: "" },
      { provider_config: existing },
    );

    const config = await readProviderConfig();

    expect(config).toEqual(existing);
    expect(config?.perProvider.openrouter?.apiKey).toBe("sk-existing");
  });
});
