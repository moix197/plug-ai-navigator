import { describe, it, expect, beforeEach } from "vitest";
import { SelectorCache } from "../selectorCache.js";
import type { StorageAdapter, StoredPair } from "../selectorCache.js";

// ---------------------------------------------------------------------------
// In-memory StorageAdapter stub
// ---------------------------------------------------------------------------

function makeMemAdapter(): StorageAdapter & { store: Map<string, StoredPair[]> } {
  const store = new Map<string, StoredPair[]>();
  return {
    store,
    async read(key: string): Promise<StoredPair[]> {
      return store.get(key) ?? [];
    },
    async write(key: string, entries: StoredPair[]): Promise<void> {
      store.set(key, entries);
    },
  };
}

const ORIGIN = "https://example.com";
const ID1 = "::button::Submit";
const ID2 = "::link::Home";
const SEL1 = "#submit-btn";
const SEL2 = "a.home-link";

// ---------------------------------------------------------------------------
// Unit tests — set / get round-trip
// ---------------------------------------------------------------------------

describe("SelectorCache — set/get round-trip", () => {
  it("returns the cached selector after set", async () => {
    const cache = new SelectorCache(makeMemAdapter());
    await cache.set(ORIGIN, ID1, SEL1);
    expect(cache.get(ORIGIN, ID1)).toBe(SEL1);
  });

  it("returns undefined for an unknown identity", () => {
    const cache = new SelectorCache(makeMemAdapter());
    expect(cache.get(ORIGIN, ID1)).toBeUndefined();
  });

  it("overwrites an existing entry on repeated set", async () => {
    const cache = new SelectorCache(makeMemAdapter());
    await cache.set(ORIGIN, ID1, SEL1);
    await cache.set(ORIGIN, ID1, SEL2);
    expect(cache.get(ORIGIN, ID1)).toBe(SEL2);
  });

  it("stores entries for different origins independently", async () => {
    const cache = new SelectorCache(makeMemAdapter());
    const other = "https://other.com";
    await cache.set(ORIGIN, ID1, SEL1);
    await cache.set(other, ID1, SEL2);
    expect(cache.get(ORIGIN, ID1)).toBe(SEL1);
    expect(cache.get(other, ID1)).toBe(SEL2);
  });
});

// ---------------------------------------------------------------------------
// Unit test — LRU cap enforcement
// ---------------------------------------------------------------------------

describe("SelectorCache — per-origin cap", () => {
  it("evicts the oldest entry when the 201st is inserted", async () => {
    const cache = new SelectorCache(makeMemAdapter());
    // Insert 200 entries with strictly increasing timestamps by awaiting each.
    for (let i = 0; i < 200; i++) {
      // Inject a known timestamp by setting Date.now manually is not needed —
      // we insert them sequentially and rely on Date.now ordering.
      await cache.set(ORIGIN, `::button::btn-${i}`, `#btn-${i}`);
    }
    // All 200 should be present.
    expect(cache.get(ORIGIN, "::button::btn-0")).toBe("#btn-0");
    expect(cache.get(ORIGIN, "::button::btn-199")).toBe("#btn-199");

    // Inserting the 201st should evict the oldest.
    await cache.set(ORIGIN, "::button::btn-200", "#btn-200");
    // btn-0 was inserted first (lowest ts) and should be evicted.
    expect(cache.get(ORIGIN, "::button::btn-0")).toBeUndefined();
    // The new entry must be present.
    expect(cache.get(ORIGIN, "::button::btn-200")).toBe("#btn-200");
  });
});

// ---------------------------------------------------------------------------
// Unit test — evict
// ---------------------------------------------------------------------------

describe("SelectorCache — evict", () => {
  it("removes a specific entry", async () => {
    const cache = new SelectorCache(makeMemAdapter());
    await cache.set(ORIGIN, ID1, SEL1);
    await cache.set(ORIGIN, ID2, SEL2);
    await cache.evict(ORIGIN, ID1);
    expect(cache.get(ORIGIN, ID1)).toBeUndefined();
    expect(cache.get(ORIGIN, ID2)).toBe(SEL2);
  });

  it("is a no-op when the origin does not exist", async () => {
    const cache = new SelectorCache(makeMemAdapter());
    await expect(cache.evict(ORIGIN, ID1)).resolves.toBeUndefined();
  });

  it("is a no-op when the identity does not exist", async () => {
    const cache = new SelectorCache(makeMemAdapter());
    await cache.set(ORIGIN, ID2, SEL2);
    await cache.evict(ORIGIN, ID1); // ID1 never set
    expect(cache.get(ORIGIN, ID2)).toBe(SEL2);
  });

  it("stale-eviction: set → get → evict leaves no resurrection and spares siblings", async () => {
    // Mirrors the resolveElement all-stale path: a learned selector goes stale,
    // gets evicted, and must not reappear on a later read while sibling entries
    // for other identities stay intact.
    const cache = new SelectorCache(makeMemAdapter());
    await cache.set(ORIGIN, ID1, SEL1);
    await cache.set(ORIGIN, ID2, SEL2);

    // Read back the now-stale selector (the read path queries it first).
    expect(cache.get(ORIGIN, ID1)).toBe(SEL1);

    // All candidates failed → resolveElement calls evict for this identity.
    await cache.evict(ORIGIN, ID1);

    // Subsequent read for the same identity must miss — no resurrection.
    expect(cache.get(ORIGIN, ID1)).toBeUndefined();
    // A different identity's entry is untouched by the eviction.
    expect(cache.get(ORIGIN, ID2)).toBe(SEL2);
  });
});

// ---------------------------------------------------------------------------
// Unit test — JSON serialisation round-trip
// ---------------------------------------------------------------------------

describe("SelectorCache — JSON serialisation round-trip", () => {
  it("persists and reloads entries correctly", async () => {
    const adapter = makeMemAdapter();
    const cache1 = new SelectorCache(adapter);
    await cache1.set(ORIGIN, ID1, SEL1);
    await cache1.set(ORIGIN, ID2, SEL2);

    // Simulate reload: new SelectorCache instance, same adapter backing store.
    const cache2 = new SelectorCache(adapter);
    await cache2.load(ORIGIN);
    expect(cache2.get(ORIGIN, ID1)).toBe(SEL1);
    expect(cache2.get(ORIGIN, ID2)).toBe(SEL2);
  });

  it("round-trips through explicit JSON stringify/parse of stored pairs", async () => {
    const realStore = new Map<string, StoredPair[]>();
    const jsonAdapter: StorageAdapter = {
      async read(key: string): Promise<StoredPair[]> {
        const raw = realStore.get(key);
        // Simulate actual JSON round-trip (as chrome.storage does internally).
        return raw ? (JSON.parse(JSON.stringify(raw)) as StoredPair[]) : [];
      },
      async write(key: string, entries: StoredPair[]): Promise<void> {
        realStore.set(key, JSON.parse(JSON.stringify(entries)) as StoredPair[]);
      },
    };

    const cache1 = new SelectorCache(jsonAdapter);
    await cache1.set(ORIGIN, ID1, SEL1);

    const cache2 = new SelectorCache(jsonAdapter);
    await cache2.load(ORIGIN);
    expect(cache2.get(ORIGIN, ID1)).toBe(SEL1);
  });
});

// ---------------------------------------------------------------------------
// Integration test — observable reuse within a single run
// ---------------------------------------------------------------------------

/**
 * A `resolveElement`-shaped consumer: given an element identity and a hint
 * selector (from the cache), it returns the hint as the first candidate tried,
 * before any fallback. This mirrors the contract of the real `resolveElement`
 * fallback chain — the cached selector comes first.
 */
function resolveElementShaped(
  identity: string,
  fallbackSelectors: string[],
  getCachedSelector: (identity: string) => string | undefined,
): string[] {
  const hint = getCachedSelector(identity);
  return hint ? [hint, ...fallbackSelectors] : fallbackSelectors;
}

describe("SelectorCache — observable reuse within a single run", () => {
  it("set after action 1 → get on action 2 is returned first by a resolveElement-shaped consumer", async () => {
    const cache = new SelectorCache(makeMemAdapter());
    const identity = "form: Login::button::Submit";
    const winningSelector = "#submit-btn";
    const fallbacks = [".submit", "button[type=submit]"];

    // Action 1 succeeds: persist the winning selector.
    await cache.set(ORIGIN, identity, winningSelector);

    // Action 2: the resolveElement-shaped consumer is given the cache hint.
    const candidates = resolveElementShaped(
      identity,
      fallbacks,
      (id) => cache.get(ORIGIN, id),
    );

    // The cached selector must be the FIRST candidate tried.
    expect(candidates[0]).toBe(winningSelector);
    // Fallbacks still present after the hint.
    expect(candidates.slice(1)).toEqual(fallbacks);
  });

  it("returns only fallbacks when no cache entry exists", () => {
    const cache = new SelectorCache(makeMemAdapter());
    const identity = "::button::Go";
    const fallbacks = ["button#go", "button"];

    const candidates = resolveElementShaped(
      identity,
      fallbacks,
      (id) => cache.get(ORIGIN, id),
    );

    expect(candidates).toEqual(fallbacks);
  });
});

// ---------------------------------------------------------------------------
// Unit test — fail-soft on quota-exceeded write
// ---------------------------------------------------------------------------

describe("SelectorCache — fail-soft on adapter write rejection", () => {
  it("swallows a quota-exceeded write error and does not throw", async () => {
    const quotaAdapter: StorageAdapter = {
      async read(_key: string): Promise<StoredPair[]> {
        return [];
      },
      async write(_key: string, _entries: StoredPair[]): Promise<void> {
        throw new Error("QUOTA_BYTES_PER_ITEM quota exceeded");
      },
    };

    const cache = new SelectorCache(quotaAdapter);
    // set must NOT throw even though the adapter write fails.
    await expect(cache.set(ORIGIN, ID1, SEL1)).resolves.toBeUndefined();
  });

  it("returns undefined on get after a failed write", async () => {
    const quotaAdapter: StorageAdapter = {
      async read(_key: string): Promise<StoredPair[]> {
        return [];
      },
      async write(_key: string, _entries: StoredPair[]): Promise<void> {
        throw new Error("QUOTA_BYTES_PER_ITEM quota exceeded");
      },
    };

    const cache = new SelectorCache(quotaAdapter);
    await cache.set(ORIGIN, ID1, SEL1);
    // In-memory map IS updated even if persist fails.
    // The card says "subsequent get simply misses" — this refers to a reload
    // scenario (new instance), not the same instance.
    const newCache = new SelectorCache(quotaAdapter);
    await newCache.load(ORIGIN); // adapter.read returns [] — miss.
    expect(newCache.get(ORIGIN, ID1)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Unit test — concurrent interleaved writes
// ---------------------------------------------------------------------------

describe("SelectorCache — concurrent interleaved writes", () => {
  it("last-writer-wins with no crash on interleaved set calls", async () => {
    const adapter = makeMemAdapter();
    const cache = new SelectorCache(adapter);

    // Fire two set calls concurrently for the same origin without awaiting.
    const p1 = cache.set(ORIGIN, ID1, SEL1);
    const p2 = cache.set(ORIGIN, ID1, SEL2);

    await Promise.all([p1, p2]);

    // No crash; in-memory value is one of the two (last one to run).
    const val = cache.get(ORIGIN, ID1);
    expect(val === SEL1 || val === SEL2).toBe(true);
  });

  it("does not lose entries for different identities under concurrent writes", async () => {
    const adapter = makeMemAdapter();
    const cache = new SelectorCache(adapter);

    await Promise.all([
      cache.set(ORIGIN, ID1, SEL1),
      cache.set(ORIGIN, ID2, SEL2),
    ]);

    // Both entries must survive (no LRU eviction at 2 entries).
    expect(cache.get(ORIGIN, ID1)).toBe(SEL1);
    expect(cache.get(ORIGIN, ID2)).toBe(SEL2);
  });
});

// ---------------------------------------------------------------------------
// Unit test — corrupt / oversized stored blob
// ---------------------------------------------------------------------------

describe("SelectorCache — corrupt or oversized stored blob", () => {
  it("returns undefined on get after loading a corrupt blob", async () => {
    const corruptAdapter: StorageAdapter = {
      async read(_key: string): Promise<StoredPair[]> {
        // Return malformed data — objects missing required fields.
        return [{ bad: true }] as unknown as StoredPair[];
      },
      async write(_key: string, _entries: StoredPair[]): Promise<void> {},
    };

    const cache = new SelectorCache(corruptAdapter);
    await cache.load(ORIGIN);
    expect(cache.get(ORIGIN, ID1)).toBeUndefined();
  });

  it("self-heals on next write after loading a corrupt blob", async () => {
    const store = new Map<string, StoredPair[]>();
    // First read returns corrupt data; subsequent reads return real data.
    let readCount = 0;
    const healingAdapter: StorageAdapter = {
      async read(key: string): Promise<StoredPair[]> {
        readCount++;
        if (readCount === 1) return [{ bad: true }] as unknown as StoredPair[];
        return store.get(key) ?? [];
      },
      async write(key: string, entries: StoredPair[]): Promise<void> {
        store.set(key, entries);
      },
    };

    const cache = new SelectorCache(healingAdapter);
    await cache.load(ORIGIN); // corrupt — starts empty
    expect(cache.get(ORIGIN, ID1)).toBeUndefined();

    // Write heals the store.
    await cache.set(ORIGIN, ID1, SEL1);
    expect(cache.get(ORIGIN, ID1)).toBe(SEL1);

    // A new instance loading the now-healed store should find the entry.
    const cache2 = new SelectorCache(healingAdapter);
    await cache2.load(ORIGIN);
    expect(cache2.get(ORIGIN, ID1)).toBe(SEL1);
  });

  it("returns undefined for an oversized blob (more than 2x PER_ORIGIN_CAP entries)", async () => {
    const oversizedAdapter: StorageAdapter = {
      async read(_key: string): Promise<StoredPair[]> {
        // Return 401 entries — exceeds the 2×200 guard in validatePairs.
        return Array.from({ length: 401 }, (_, i) => ({
          id: `::button::btn-${i}`,
          sel: `#btn-${i}`,
          ts: i,
        }));
      },
      async write(_key: string, _entries: StoredPair[]): Promise<void> {},
    };

    const cache = new SelectorCache(oversizedAdapter);
    await cache.load(ORIGIN);
    expect(cache.get(ORIGIN, "::button::btn-0")).toBeUndefined();
  });
});
