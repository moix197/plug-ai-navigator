import type { AccessibilityNode, ToolResult } from "@plug-ai/shared";
import {
  computeRole,
  landmarkLabel,
  resolveAccessibleName,
} from "./serialize.js";

/**
 * Optional callbacks for integrating a selector cache into `resolveElement`.
 * Keeping these here (not in `chrome.*` territory) allows the content script to
 * drive the cache without any chrome imports leaking into dom-tools.
 */
export interface ResolveCallbacks {
  /**
   * Read-injection: if provided, `resolveElement` queries the returned selector
   * **before** `node.selectors`. Return `undefined` to skip.
   */
  getCachedSelector?(identity: string): string | undefined;
  /**
   * Write hook: invoked after a successful resolution with the winning
   * selector so the caller can persist it to a cache.
   */
  onSelectorResolved?(identity: string, winningSelector: string): void;
  /**
   * Eviction hook: wired here for C04 consumption; not consumed in C03.
   * Called when all selectors are stale so the caller can evict the cache entry.
   */
  evictCachedSelector?(identity: string): void;
}

/**
 * Resolve a node index to its live DOM element.
 *
 * Distinguishes two failure modes: an unknown index (a model mistake) versus a
 * selector that no longer matches (the page changed since serialization). When
 * every selector in the chain is stale, a last-resort landmark-scoped query is
 * attempted (find the node's landmark element, then match role + accessible
 * name within it) before the node is finally reported as `stale` so the Engine
 * can re-serialize and retry.
 *
 * Optional `callbacks` let the content script inject a selector cache without
 * coupling dom-tools to `chrome.*`.
 */
function resolveElement(
  index: number,
  nodes: AccessibilityNode[],
  callbacks?: ResolveCallbacks,
): { element: Element; winningSelector: string } | ToolResult {
  const node = nodes.find((n) => n.index === index);
  if (!node) return { ok: false, error: `No node with index ${index}` };

  // Build the identity key used for cache lookups (same formula as content.ts).
  const identity = `${node.landmark ?? ""}::${node.role}::${node.name}`;

  // Try the cached selector first, if a read-injection callback is provided.
  // Track whether a cached selector was actually present so we only evict on
  // the all-stale terminal path when there is something to evict.
  const cachedSel = callbacks?.getCachedSelector?.(identity);
  const hadCachedSelector = cachedSel !== undefined;
  if (cachedSel) {
    const el = document.querySelector(cachedSel);
    if (el) {
      callbacks?.onSelectorResolved?.(identity, cachedSel);
      return { element: el, winningSelector: cachedSel };
    }
  }

  // Fall through to the node's selector chain.
  const result = resolveSelectorsWithWinner(node.selectors);
  if (result) {
    callbacks?.onSelectorResolved?.(identity, result.winningSelector);
    return { element: result.element, winningSelector: result.winningSelector };
  }

  // Last resort: landmark-scoped recovery.
  const recovered = recoverInLandmark(node);
  if (recovered) {
    // No winningSelector for landmark recovery — we don't have a CSS selector.
    // Use the first original selector as a fallback label (won't cache well, but
    // won't break the caller either).
    return { element: recovered, winningSelector: node.selectors[0] ?? "" };
  }

  // Every candidate failed — the cached selector (if any) and the whole
  // node.selectors chain and landmark recovery. Evict the cache entry exactly
  // once, and only when a cached selector was actually present, so stale data
  // does not persist across navigations.
  if (hadCachedSelector) callbacks?.evictCachedSelector?.(identity);
  return {
    ok: false,
    stale: true,
    error: `No selector in [${node.selectors.join(", ")}] still matches`,
  };
}

/**
 * Last-resort recovery when every selector in the chain is stale: locate the
 * node's landmark element in the live DOM, then find a descendant whose role +
 * accessible name match the serialized node. Returns null when the node has no
 * landmark or no descendant matches — the caller then reports the node stale.
 */
function recoverInLandmark(node: AccessibilityNode): Element | null {
  if (!node.landmark) return null;
  const scope = findLandmarkElement(node.landmark);
  if (!scope) return null;
  for (const candidate of scope.querySelectorAll("*")) {
    if (
      computeRole(candidate) === node.role &&
      resolveAccessibleName(candidate) === node.name
    ) {
      return candidate;
    }
  }
  return null;
}

/**
 * Find the live landmark element whose own landmark label is `landmark`.
 *
 * Landmark labels are NOT unique — two distinct landmarks can share a label
 * (e.g. two `<form aria-label="Login">`). When more than one matches we refuse
 * to guess and return null, so recovery aborts and the node is reported stale:
 * a wrong click is worse than a stale report. Recovery proceeds only when the
 * label resolves to exactly one landmark element.
 */
function findLandmarkElement(landmark: string): Element | null {
  let match: Element | null = null;
  for (const candidate of document.body.querySelectorAll("*")) {
    if (landmarkLabel(candidate) !== landmark) continue;
    if (match !== null) return null;
    match = candidate;
  }
  return match;
}

/**
 * Resolve the first selector in the fallback chain that still matches an
 * element. Returns null when the chain is empty or every selector is stale.
 * Used by `read` which does not need the winning selector.
 */
function resolveSelectors(selectors: string[]): Element | null {
  for (const selector of selectors) {
    const element = document.querySelector(selector);
    if (element) return element;
  }
  return null;
}

/**
 * Like `resolveSelectors` but also returns the winning selector string.
 * Used by `resolveElement` so callers can learn which selector matched.
 */
function resolveSelectorsWithWinner(
  selectors: string[],
): { element: Element; winningSelector: string } | null {
  for (const selector of selectors) {
    const element = document.querySelector(selector);
    if (element) return { element, winningSelector: selector };
  }
  return null;
}

/** Click the element at `index`, dispatching a real bubbling MouseEvent. */
export function clickElement(
  index: number,
  nodes: AccessibilityNode[],
  callbacks?: ResolveCallbacks,
): ToolResult {
  const resolved = resolveElement(index, nodes, callbacks);
  if ("ok" in resolved) return resolved;
  resolved.element.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  return { ok: true };
}

/**
 * Type `text` into the element at `index`: focus, clear, set value, then
 * dispatch the native `input` and `change` events frameworks listen for.
 */
export function typeInElement(
  index: number,
  text: string,
  nodes: AccessibilityNode[],
  callbacks?: ResolveCallbacks,
): ToolResult {
  const resolved = resolveElement(index, nodes, callbacks);
  if ("ok" in resolved) return resolved;
  const element = resolved.element;
  if (
    !(element instanceof HTMLInputElement) &&
    !(element instanceof HTMLTextAreaElement)
  ) {
    return { ok: false, error: `Element ${index} is not editable` };
  }
  element.focus();
  element.value = "";
  element.value = text;
  element.dispatchEvent(new InputEvent("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true };
}

/** Set a `<select>`'s value at `index` and dispatch `change`. */
export function selectOption(
  index: number,
  value: string,
  nodes: AccessibilityNode[],
  callbacks?: ResolveCallbacks,
): ToolResult {
  const resolved = resolveElement(index, nodes, callbacks);
  if ("ok" in resolved) return resolved;
  const element = resolved.element;
  if (!(element instanceof HTMLSelectElement)) {
    return { ok: false, error: `Element ${index} is not a select` };
  }
  const match = [...element.options].some((o) => o.value === value);
  if (!match) {
    return { ok: false, error: `No option with value "${value}"` };
  }
  element.value = value;
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true };
}

/** Read the accessible name (and value, when present) of the node at `index`. */
export function read(index: number, nodes: AccessibilityNode[]): ToolResult {
  const node = nodes.find((n) => n.index === index);
  if (!node) return { ok: false, error: `No node with index ${index}` };
  if (!resolveSelectors(node.selectors)) {
    return {
      ok: false,
      stale: true,
      error: `No selector in [${node.selectors.join(", ")}] still matches`,
    };
  }
  return { ok: true, value: node.value ? `${node.name}: ${node.value}` : node.name };
}

/** Navigate the page to `url` via `window.location.assign`. */
export function navigate(url: string): ToolResult {
  window.location.assign(url);
  return { ok: true };
}
