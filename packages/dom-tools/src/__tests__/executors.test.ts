import { describe, it, expect, beforeEach, vi } from "vitest";
import { clickElement, typeInElement } from "../executors.js";
import type { AccessibilityNode } from "@plug-ai/shared";

const NODES: AccessibilityNode[] = [
  { index: 0, role: "button", name: "Go", selector: "#go" },
  { index: 1, role: "textbox", name: "Name", selector: "#name" },
];

beforeEach(() => {
  document.body.innerHTML = `
    <button id="go">Go</button>
    <input id="name" />
  `;
});

describe("clickElement", () => {
  it("dispatches a click on the resolved element", () => {
    const handler = vi.fn();
    document.querySelector("#go")!.addEventListener("click", handler);
    const result = clickElement(0, NODES);
    expect(result).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("returns ok:false with an error for an unknown index", () => {
    const result = clickElement(99, NODES);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("99");
  });

  it("returns ok:false when the selector matches nothing", () => {
    document.body.innerHTML = "";
    const result = clickElement(0, NODES);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("#go");
  });
});

describe("typeInElement", () => {
  it("sets the value and dispatches input + change", () => {
    const input = document.querySelector("#name") as HTMLInputElement;
    const onInput = vi.fn();
    const onChange = vi.fn();
    input.addEventListener("input", onInput);
    input.addEventListener("change", onChange);

    const result = typeInElement(1, "hello", NODES);
    expect(result).toEqual({ ok: true });
    expect(input.value).toBe("hello");
    expect(onInput).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("returns ok:false for a non-editable element", () => {
    const result = typeInElement(0, "x", NODES);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("not editable");
  });
});
