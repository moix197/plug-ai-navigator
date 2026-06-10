/**
 * Selector-cache store: persists the winning CSS selector for each element
 * identity (origin + landmark + role + accessible name) across navigations.
 *
 * The store is transport-agnostic. Persistence is delegated to a pluggable
 * `StorageAdapter`; this module has zero `chrome.*` imports.
 *
 * Per-origin cap: 200 entries. On cap hit the oldest entry (lowest `ts`) is
 * evicted. Wire format is an array of `{ id, sel, ts }` objects per origin key
 * — compact and JSON-serialisable, staying well under the 8 KB sync limit.
 */

/** Maximum entries kept per origin. */
const PER_ORIGIN_CAP = 200;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** One cached entry: winning selector + timestamp for LRU eviction. */
export interface CacheEntry {
  sel: string;
  ts: number;
}

/** Public API surface of the cache store. */
export interface SelectorCacheStore {
  /** Return the cached selector for an element identity, or `undefined`. */
  get(origin: string, identity: string): string | undefined;
  /** Record the winning selector for an element identity. */
  set(origin: string, identity: string, selector: string): Promise<void>;
  /** Remove a specific cached entry (e.g. after a stale failure). */
  evict(origin: string, identity: string): Promise<void>;
}

/**
 * Async storage backend. The background worker supplies a `ChromeSyncAdapter`;
 * tests supply an in-memory stub.
 */
export interface StorageAdapter {
  /** Return all stored pairs for one origin key, or an empty array. */
  read(key: string): Promise<StoredPair[]>;
  /** Overwrite all stored pairs for one origin key. */
  write(key: string, entries: StoredPair[]): Promise<void>;
}

// ---------------------------------------------------------------------------
// Wire format
// ---------------------------------------------------------------------------

/**
 * On-disk representation: each entry includes the identity key so the full
 * map can be reconstructed from a flat array without a separate index.
 */
export interface StoredPair {
  /** Element identity: `${landmark ?? ""}::${role}::${name}`. */
  id: string;
  /** Winning CSS selector. */
  sel: string;
  /** Unix ms timestamp — used for LRU eviction ordering. */
  ts: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build the storage key for an origin.
 * Prefixed to avoid colliding with other keys in `chrome.storage.sync`.
 */
function storageKey(origin: string): string {
  return `sel_cache::${origin}`;
}

/**
 * Validate that a value from the adapter is a well-formed `StoredPair[]`.
 * Returns the clean array or `undefined` if the blob is corrupt or oversized.
 */
function validatePairs(raw: unknown): StoredPair[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  if (raw.length > PER_ORIGIN_CAP * 2) return undefined;
  const result: StoredPair[] = [];
  for (const item of raw) {
    if (
      item === null ||
      typeof item !== "object" ||
      typeof (item as Record<string, unknown>).id !== "string" ||
      typeof (item as Record<string, unknown>).sel !== "string" ||
      typeof (item as Record<string, unknown>).ts !== "number"
    ) {
      return undefined;
    }
    result.push(item as StoredPair);
  }
  return result;
}

// ---------------------------------------------------------------------------
// SelectorCache
// ---------------------------------------------------------------------------

/**
 * In-memory LRU selector cache backed by a pluggable `StorageAdapter`.
 *
 * Reads are served from the in-memory map (populated via `load` at run start).
 * Writes update the map and persist async; a quota-exceeded or other write
 * failure is swallowed — the run is never broken by a cache error.
 */
export class SelectorCache implements SelectorCacheStore {
  /** In-memory map: origin → (identity → entry). */
  private readonly mem = new Map<string, Map<string, CacheEntry>>();

  constructor(private readonly adapter: StorageAdapter) {}

  get(origin: string, identity: string): string | undefined {
    return this.mem.get(origin)?.get(identity)?.sel;
  }

  async set(origin: string, identity: string, selector: string): Promise<void> {
    const map = this.ensureMap(origin);
    map.set(identity, { sel: selector, ts: Date.now() });
    evictOldestIfOverCap(map);
    await this.persist(origin, map);
  }

  async evict(origin: string, identity: string): Promise<void> {
    const map = this.mem.get(origin);
    if (!map) return;
    map.delete(identity);
    await this.persist(origin, map);
  }

  /**
   * Load persisted entries for an origin into memory. Call once at run start
   * before the first `get` for that origin.
   *
   * On corrupt / oversized data the map starts empty and self-heals on next write.
   */
  async load(origin: string): Promise<void> {
    const key = storageKey(origin);
    let raw: unknown;
    try {
      raw = await this.adapter.read(key);
    } catch {
      raw = [];
    }
    const pairs = validatePairs(raw);
    if (pairs === undefined) {
      // Corrupt blob — start empty; heals on next write.
      this.mem.set(origin, new Map());
      return;
    }
    const map = new Map<string, CacheEntry>();
    for (const { id, sel, ts } of pairs) {
      map.set(id, { sel, ts });
    }
    this.mem.set(origin, map);
  }

  private ensureMap(origin: string): Map<string, CacheEntry> {
    let map = this.mem.get(origin);
    if (!map) {
      map = new Map();
      this.mem.set(origin, map);
    }
    return map;
  }

  /**
   * Write the current map to the adapter. Swallows all errors so a
   * quota-exceeded failure never propagates into the caller.
   */
  private async persist(origin: string, map: Map<string, CacheEntry>): Promise<void> {
    const key = storageKey(origin);
    const pairs = mapToPairs(map);
    try {
      await this.adapter.write(key, pairs);
    } catch {
      // Fail-soft: quota exceeded or other write error — do not throw.
    }
  }
}

// ---------------------------------------------------------------------------
// LRU eviction
// ---------------------------------------------------------------------------

/** Remove the oldest entry when the map exceeds the per-origin cap. */
function evictOldestIfOverCap(map: Map<string, CacheEntry>): void {
  if (map.size <= PER_ORIGIN_CAP) return;
  let oldestKey: string | undefined;
  let oldestTs = Infinity;
  for (const [k, v] of map) {
    if (v.ts < oldestTs) {
      oldestTs = v.ts;
      oldestKey = k;
    }
  }
  if (oldestKey !== undefined) map.delete(oldestKey);
}

function mapToPairs(map: Map<string, CacheEntry>): StoredPair[] {
  const pairs: StoredPair[] = [];
  for (const [id, { sel, ts }] of map) {
    pairs.push({ id, sel, ts });
  }
  return pairs;
}
