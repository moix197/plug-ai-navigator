import type { AccessibilityNode, NodeState } from "@plug-ai/shared";

/**
 * Maximum number of nodes the serializer emits. Caps token cost and keeps the
 * model focused on a tractable outline even on very large pages.
 */
const MAX_NODES = 400;

/** Beyond this many consecutive same-role nodes, the rest are collapsed away. */
const SAME_ROLE_RUN_LIMIT = 5;

/**
 * Roles exempt from same-role run-collapse: a revealed menu/listbox/tablist can
 * legitimately hold many items, and dropping all but the first five would hide
 * real choices from the model. These roles are still counted into the run (so a
 * following non-exempt run restarts cleanly) — they are merely never skipped.
 */
const EXEMPT_RUN_ROLES = new Set([
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "tab",
]);

/** Tags that are interactive regardless of role. */
const INTERACTIVE_TAGS = new Set([
  "A",
  "BUTTON",
  "INPUT",
  "SELECT",
  "TEXTAREA",
  "SUMMARY",
]);

/** Explicit ARIA roles we treat as interactive. */
const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "textbox",
  "searchbox",
  "combobox",
  "slider",
  "spinbutton",
]);

/** Implicit ARIA role for a tag, used when no explicit `role` is present. */
const IMPLICIT_ROLE: Record<string, string> = {
  A: "link",
  BUTTON: "button",
  SELECT: "combobox",
  TEXTAREA: "textbox",
  SUMMARY: "button",
};

/**
 * KNOWN LIMITATION: `aria-describedby` (supplementary description, distinct from
 * the primary accessible name) and composite-widget roles (e.g. a `combobox`
 * that owns a separate `listbox` via `aria-owns`) are not fully resolved. Names
 * for those patterns may be incomplete. Tracked as a v0.2 improvement.
 */

/**
 * Walk `document.body` and produce a pruned, indexed outline of the page's
 * interactive elements for the model to act on.
 *
 * Pruning removes aria-hidden, `display:none`/`visibility:hidden`, and offscreen
 * nodes; long runs of same-role siblings are collapsed; output is capped at
 * {@link MAX_NODES}.
 */
export function serializeA11yTree(): AccessibilityNode[] {
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_ELEMENT,
  );
  const nodes: AccessibilityNode[] = [];
  let sameRoleRun = 0;
  let previousRole = "";

  for (
    let el = walker.nextNode() as Element | null;
    el !== null && nodes.length < MAX_NODES;
    el = walker.nextNode() as Element | null
  ) {
    if (!isInteractive(el) || !isVisible(el)) continue;

    const role = computeRole(el);
    sameRoleRun = role === previousRole ? sameRoleRun + 1 : 0;
    previousRole = role;
    if (!EXEMPT_RUN_ROLES.has(role) && sameRoleRun >= SAME_ROLE_RUN_LIMIT) {
      continue;
    }

    nodes.push(describeNode(el, role, nodes.length));
  }
  return nodes;
}

/** Build the serialized node for an element at a given index. */
function describeNode(
  el: Element,
  role: string,
  index: number,
): AccessibilityNode {
  const node: AccessibilityNode = {
    index,
    role,
    name: resolveAccessibleName(el),
    selectors: buildSelectorChain(el),
  };
  const value = readValue(el);
  if (value !== undefined) node.value = value;
  const state = computeState(el);
  if (state) node.state = state;
  const landmark = resolveLandmark(el);
  if (landmark !== undefined) node.landmark = landmark;
  const hasPopup = readPopup(el);
  if (hasPopup !== undefined) node.hasPopup = hasPopup;
  return node;
}

/**
 * The element's `aria-haspopup` capability, or `undefined` when it has none.
 * Absent and the explicit no-popup value `"false"` both yield `undefined`; the
 * literal `"true"` is normalized to its ARIA-equivalent `"popup"`; every other
 * value (the `menu`/`listbox`/`tree`/`grid`/`dialog` enum AND any unknown value)
 * passes through verbatim. Sanitization is deferred to the prompt renderer, so
 * this stays a dumb attribute reader.
 */
function readPopup(el: Element): string | undefined {
  const value = el.getAttribute("aria-haspopup");
  if (value === null || value === "false") return undefined;
  return value === "true" ? "popup" : value;
}

/** Whether an element is something the model can meaningfully act on. */
function isInteractive(el: Element): boolean {
  if (INTERACTIVE_TAGS.has(el.tagName)) {
    return !(el instanceof HTMLInputElement && el.type === "hidden");
  }
  const role = el.getAttribute("role");
  return role !== null && INTERACTIVE_ROLES.has(role);
}

/**
 * Whether an element is rendered and on-screen. aria-hidden, `display:none`,
 * `visibility:hidden`, and zero-size/off-viewport boxes are all pruned.
 */
function isVisible(el: Element): boolean {
  if (el.closest("[aria-hidden='true']") !== null) return false;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  return isOnScreen(el);
}

/**
 * True when the element has a non-zero box inside the viewport. Guarded for
 * JSDOM, where layout is unavailable and every rect is zero — there we cannot
 * distinguish on/offscreen, so we do not prune on geometry.
 */
function isOnScreen(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return !hasLayout();
  if (rect.bottom <= 0 || rect.right <= 0) return false;
  return rect.top < window.innerHeight && rect.left < window.innerWidth;
}

/** Whether the environment computes real layout (false under JSDOM). */
function hasLayout(): boolean {
  return document.body.getBoundingClientRect().height > 0;
}

/**
 * Accessible name via the fallback chain: `aria-label` → `aria-labelledby`
 * (dereferenced ids) → `placeholder` → `title` → descendant `<img alt>` →
 * visible text.
 *
 * The `title` and descendant-`<img alt>` fallbacks recover icon-only triggers
 * (e.g. a hamburger button) that would otherwise serialize with `name=""`.
 * Branches are ordered so the descendant query runs only for an otherwise
 * unnamed element — the common named case never pays for it.
 */
export function resolveAccessibleName(el: Element): string {
  const ariaLabel = el.getAttribute("aria-label");
  if (ariaLabel) return ariaLabel.trim();

  const labelledBy = resolveLabelledBy(el);
  if (labelledBy) return labelledBy;

  const placeholder = el.getAttribute("placeholder");
  if (placeholder) return placeholder.trim();

  const title = el.getAttribute("title");
  if (title?.trim()) return title.trim();

  const imgAlt = descendantImgAlt(el);
  if (imgAlt) return imgAlt;

  return visibleText(el);
}

/** Trimmed `alt` of the first descendant `<img alt>`, or empty when none. */
function descendantImgAlt(el: Element): string {
  return el.querySelector("img[alt]")?.getAttribute("alt")?.trim() ?? "";
}

/** Dereference `aria-labelledby` ids and join their text. */
function resolveLabelledBy(el: Element): string {
  const ids = el.getAttribute("aria-labelledby");
  if (!ids) return "";
  return ids
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
    .filter(Boolean)
    .join(" ");
}

/** Visible text of an element, preferring `innerText` when available. */
function visibleText(el: Element): string {
  const text =
    el instanceof HTMLElement && typeof el.innerText === "string"
      ? el.innerText
      : (el.textContent ?? "");
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Explicit `role` values that mark an element as a landmark/region. A node's
 * `landmark` field names the nearest ancestor matching one of these (or an
 * implicit-landmark tag, or a named section/article, or a heading anchor).
 */
const LANDMARK_ROLES = new Set([
  "main",
  "navigation",
  "banner",
  "contentinfo",
  "complementary",
  "search",
  "form",
  "region",
]);

/** Implicit landmark role for a tag, mirroring the HTML-AAM mapping. */
const IMPLICIT_LANDMARK_ROLE: Record<string, string> = {
  MAIN: "main",
  NAV: "navigation",
  HEADER: "banner",
  FOOTER: "contentinfo",
  ASIDE: "complementary",
  FORM: "form",
};

/** Heading tags used as section anchors when no enclosing landmark applies. */
const HEADING_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);

/**
 * Short human-readable label for the nearest landmark/region ancestor of `el`,
 * or `undefined` when none applies. Walks ancestors (stopping at `<body>`) and
 * returns the INNERMOST match, so a node inside `<nav>` within `<main>` reports
 * the `<nav>`.
 *
 * Recognized landmarks: an explicit landmark `role`; the implicit-landmark tags
 * `<main>`/`<nav>`/`<header>`/`<footer>`/`<aside>`/`<form>`; a `<section>` or
 * `<article>` that carries an accessible name (per ARIA, an unnamed section is
 * not a region); and `<h1>`–`<h6>` headings used as section anchors.
 *
 * @example
 * // button inside <form aria-label="Login">  -> "form: Login"
 * // button inside <main>                      -> "main"
 * // link inside <nav aria-label="Footer">     -> "nav: Footer"
 * // heading <h2>Settings</h2> as nearest anchor -> "heading: Settings"
 */
export function resolveLandmark(el: Element): string | undefined {
  for (
    let current = el.parentElement;
    current !== null && current !== document.body;
    current = current.parentElement
  ) {
    const label = landmarkLabel(current);
    if (label !== undefined) return label;
  }
  return undefined;
}

/**
 * Landmark label for a single element if it is itself a landmark, else
 * `undefined`. Unlike {@link resolveLandmark} (which walks ancestors), this
 * classifies the element passed in — used to locate the live landmark element
 * for landmark-scoped selector recovery.
 */
export function landmarkLabel(el: Element): string | undefined {
  const role = explicitLandmarkRole(el) ?? implicitLandmarkRole(el);
  if (role) return formatLandmark(role, landmarkName(el));
  if (HEADING_TAGS.has(el.tagName)) {
    // A heading's name is its visible text — its sole purpose is to label.
    const name = resolveAccessibleName(el);
    return name ? `heading: ${name}` : undefined;
  }
  return undefined;
}

/**
 * Accessible name of a landmark container, limited to the explicit naming
 * attributes (`aria-label` → `aria-labelledby`). Unlike
 * {@link resolveAccessibleName}, it never folds in descendant text: per ARIA a
 * region/landmark is named only by an explicit label, and inheriting child text
 * would mislabel a bare `<main>` by the text of the controls inside it.
 */
function landmarkName(el: Element): string {
  const ariaLabel = el.getAttribute("aria-label");
  if (ariaLabel) return ariaLabel.trim();
  return resolveLabelledBy(el);
}

/** Explicit landmark role from the `role` attribute, when recognized. */
function explicitLandmarkRole(el: Element): string | undefined {
  const role = el.getAttribute("role");
  return role && LANDMARK_ROLES.has(role) ? role : undefined;
}

/**
 * Implicit landmark role for `el`'s tag. `<section>`/`<article>` only count as
 * landmarks (role `region`) when they carry an explicit accessible name.
 */
function implicitLandmarkRole(el: Element): string | undefined {
  const mapped = IMPLICIT_LANDMARK_ROLE[el.tagName];
  if (mapped) return mapped;
  if ((el.tagName === "SECTION" || el.tagName === "ARTICLE") && landmarkName(el)) {
    return "region";
  }
  return undefined;
}

/**
 * Compact landmark string: the short tag-style prefix for the role plus the
 * accessible name when present (`"form: Login"`), else the bare prefix
 * (`"main"`). Distinct names in distinct landmarks yield distinct strings, which
 * keeps the C03 cache key (`landmark::role::name`) collision-safe.
 */
function formatLandmark(role: string, name: string): string {
  const prefix = LANDMARK_PREFIX[role] ?? role;
  return name ? `${prefix}: ${name}` : prefix;
}

/** Short, human-friendly prefix per landmark role for the outline annotation. */
const LANDMARK_PREFIX: Record<string, string> = {
  navigation: "nav",
  banner: "header",
  contentinfo: "footer",
  complementary: "aside",
};

/** Explicit `role` attribute, else the tag's implicit role, else the tag name. */
export function computeRole(el: Element): string {
  const explicit = el.getAttribute("role");
  if (explicit) return explicit;
  if (el instanceof HTMLInputElement) return inputRole(el);
  return IMPLICIT_ROLE[el.tagName] ?? el.tagName.toLowerCase();
}

/** Map an `<input>` type to its ARIA role. */
function inputRole(el: HTMLInputElement): string {
  switch (el.type) {
    case "checkbox":
      return "checkbox";
    case "radio":
      return "radio";
    case "button":
    case "submit":
    case "reset":
      return "button";
    case "search":
      return "searchbox";
    default:
      return "textbox";
  }
}

/** Current value of a form control, or undefined for non-value elements. */
function readValue(el: Element): string | undefined {
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    return el.value;
  }
  return undefined;
}

/** Interaction-relevant state flags, or undefined when none apply. */
function computeState(el: Element): NodeState | undefined {
  const state: NodeState = {};
  if (isDisabled(el)) state.disabled = true;
  const checked = isChecked(el);
  if (checked !== undefined) state.checked = checked;
  const expanded = el.getAttribute("aria-expanded");
  if (expanded !== null) state.expanded = expanded === "true";
  return Object.keys(state).length > 0 ? state : undefined;
}

/** Disabled via the native property or `aria-disabled`. */
function isDisabled(el: Element): boolean {
  if ("disabled" in el && (el as { disabled: boolean }).disabled) return true;
  return el.getAttribute("aria-disabled") === "true";
}

/** Checked state for checkbox/radio elements, else undefined. */
function isChecked(el: Element): boolean | undefined {
  if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
    return el.checked;
  }
  const ariaChecked = el.getAttribute("aria-checked");
  if (ariaChecked !== null) return ariaChecked === "true";
  return undefined;
}

/**
 * Ordered fallback chain of CSS selectors for `el`, best first. The executor
 * tries each in turn so a single broken selector no longer kills a run.
 *
 * Candidates, in priority order:
 *  1. unique `#id`,
 *  2. `[role="X"][aria-label="Y"]` attribute combo (only when it uniquely
 *     resolves back to `el`),
 *  3. a stable `data-*` fingerprint (e.g. `[data-testid="X"]`, unique match),
 *  4. the structural `nth-of-type` path from {@link buildSelector}.
 *
 * Only candidates that currently match `el` are kept; duplicates are removed.
 * Always returns at least the structural path, so the chain is never empty for
 * an element in the document.
 */
export function buildSelectorChain(el: Element): string[] {
  const candidates = [
    idCandidate(el),
    roleNameCandidate(el),
    dataAttrCandidate(el),
    buildSelector(el),
  ];
  const chain: string[] = [];
  for (const candidate of candidates) {
    if (candidate && !chain.includes(candidate) && matchesUniquely(candidate, el)) {
      chain.push(candidate);
    }
  }
  return chain;
}

/** Unique-`#id` candidate, or undefined when the id is absent or ambiguous. */
function idCandidate(el: Element): string | undefined {
  if (el.id && isUniqueId(el.id)) return `#${escapeId(el.id)}`;
  return undefined;
}

/**
 * `[role="X"][aria-label="Y"]` candidate built from the element's explicit
 * `role` and its accessible name. Only meaningful when both are present; the
 * caller verifies it still resolves to `el`.
 */
function roleNameCandidate(el: Element): string | undefined {
  const role = el.getAttribute("role");
  if (!role) return undefined;
  const name = resolveAccessibleName(el);
  if (!name) return undefined;
  return `[role="${cssAttrValue(role)}"][aria-label="${cssAttrValue(name)}"]`;
}

/**
 * `data-*` fingerprint candidate (e.g. `[data-testid="checkout"]`), preferring
 * the well-known test hooks. These attributes are deliberately stable across
 * markup changes, so they outlive the structural path.
 */
function dataAttrCandidate(el: Element): string | undefined {
  for (const attr of STABLE_DATA_ATTRS) {
    const value = el.getAttribute(attr);
    if (value) return `[${attr}="${cssAttrValue(value)}"]`;
  }
  return undefined;
}

/** `data-*` attributes treated as stable identity hooks, most specific first. */
const STABLE_DATA_ATTRS = ["data-testid", "data-test", "data-qa", "data-cy"];

/** Whether `selector` resolves to exactly `el` and nothing else. */
function matchesUniquely(selector: string, el: Element): boolean {
  try {
    const matches = document.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === el;
  } catch {
    return false;
  }
}

/**
 * Escape a string for use inside a double-quoted CSS attribute value. Only the
 * quote and backslash need escaping here — unlike an identifier (see
 * {@link escapeId}), spaces and other chars are legal inside the quotes, so
 * `CSS.escape` (an identifier escaper) would over-escape and break the match.
 */
function cssAttrValue(value: string): string {
  return value.replace(/(["\\])/g, "\\$1");
}

/**
 * Stable CSS selector: prefer a unique `id`, otherwise an `nth-of-type` path
 * from the nearest id-anchored ancestor (or the document root).
 */
export function buildSelector(el: Element): string {
  if (el.id && isUniqueId(el.id)) return `#${escapeId(el.id)}`;

  const parts: string[] = [];
  for (
    let current: Element | null = el;
    current !== null && current !== document.documentElement;
    current = current.parentElement
  ) {
    if (current.id && isUniqueId(current.id)) {
      parts.unshift(`#${escapeId(current.id)}`);
      break;
    }
    parts.unshift(nthOfTypeSegment(current));
  }
  return parts.join(" > ");
}

/** Whether an id resolves to exactly one element (safe to use as a selector). */
function isUniqueId(id: string): boolean {
  return document.querySelectorAll(`#${escapeId(id)}`).length === 1;
}

/**
 * Escape an id for use in a CSS selector. Prefers the native `CSS.escape`;
 * falls back to a minimal escaper where it is unavailable (e.g. JSDOM).
 */
function escapeId(id: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(id);
  }
  return id.replace(/([^\w-])/g, "\\$1");
}

/** `tag:nth-of-type(n)` segment positioning an element among same-tag siblings. */
function nthOfTypeSegment(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const parent = el.parentElement;
  if (!parent) return tag;
  const sameTag = [...parent.children].filter((c) => c.tagName === el.tagName);
  if (sameTag.length === 1) return tag;
  return `${tag}:nth-of-type(${sameTag.indexOf(el) + 1})`;
}
