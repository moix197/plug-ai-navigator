import type { AccessibilityNode, ToolResult } from "@plug-ai/shared";

/**
 * Resolve a node index to its live DOM element, or return a typed failure.
 * Centralizes the index → selector → element lookup every executor needs.
 */
function resolveElement(
  index: number,
  nodes: AccessibilityNode[],
): { element: Element } | { error: string } {
  const node = nodes.find((n) => n.index === index);
  if (!node) return { error: `No node with index ${index}` };
  const element = document.querySelector(node.selector);
  if (!element) return { error: `No element matches selector ${node.selector}` };
  return { element };
}

/** Click the element at `index`, dispatching a real bubbling MouseEvent. */
export function clickElement(
  index: number,
  nodes: AccessibilityNode[],
): ToolResult {
  const resolved = resolveElement(index, nodes);
  if ("error" in resolved) return { ok: false, error: resolved.error };
  resolved.element.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  return { ok: true };
}

/**
 * Type `text` into the element at `index`: focus, set value, dispatch the
 * native `input` and `change` events frameworks listen for.
 */
export function typeInElement(
  index: number,
  text: string,
  nodes: AccessibilityNode[],
): ToolResult {
  const resolved = resolveElement(index, nodes);
  if ("error" in resolved) return { ok: false, error: resolved.error };
  const element = resolved.element;
  if (
    !(element instanceof HTMLInputElement) &&
    !(element instanceof HTMLTextAreaElement)
  ) {
    return { ok: false, error: `Element ${index} is not editable` };
  }
  element.focus();
  element.value = text;
  element.dispatchEvent(new InputEvent("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true };
}
