import type { AccessibilityNode } from "@plug-ai/shared";

/**
 * Phase 2 micro-stub: returns a fixed handful of accessibility nodes instead of
 * walking the real DOM. Proves the end-to-end pipeline before Phase 3 replaces
 * this with a real `TreeWalker`-based serializer.
 *
 * The selectors target generic elements present on most pages so the click
 * executor can resolve at least one during manual verification.
 */
export function serializeA11yTree(): AccessibilityNode[] {
  return [
    { index: 0, role: "button", name: "First button", selector: "button" },
    { index: 1, role: "link", name: "First link", selector: "a" },
    { index: 2, role: "textbox", name: "First input", selector: "input" },
  ];
}
