import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  clickElement,
  typeInElement,
  selectOption,
  read,
} from "../executors.js";
import type { AccessibilityNode } from "@plug-ai/shared";

const NODES: AccessibilityNode[] = [
  { index: 0, role: "button", name: "Go", selector: "#go" },
  { index: 1, role: "textbox", name: "Name", selector: "#name" },
  { index: 2, role: "combobox", name: "Country", selector: "#country" },
];

beforeEach(() => {
  document.body.innerHTML = `
    <button id="go">Go</button>
    <input id="name" />
    <select id="country">
      <option value="us">US</option>
      <option value="ca">CA</option>
    </select>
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

  it("returns stale when the selector no longer matches", () => {
    document.body.innerHTML = "";
    const result = clickElement(0, NODES);
    expect(result).toMatchObject({ ok: false, stale: true });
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

describe("selectOption", () => {
  it("sets the value and dispatches change", () => {
    const select = document.querySelector("#country") as HTMLSelectElement;
    const onChange = vi.fn();
    select.addEventListener("change", onChange);

    const result = selectOption(2, "ca", NODES);
    expect(result).toEqual({ ok: true });
    expect(select.value).toBe("ca");
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("returns ok:false for an unknown option value", () => {
    const result = selectOption(2, "zz", NODES);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("zz");
  });

  it("returns ok:false when the element is not a select", () => {
    const result = selectOption(0, "us", NODES);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("not a select");
  });
});

describe("read", () => {
  it("returns the accessible name, with value when present", () => {
    const withValue: AccessibilityNode[] = [
      { index: 0, role: "textbox", name: "Name", selector: "#name", value: "Ada" },
    ];
    expect(read(0, withValue)).toEqual({ ok: true, value: "Name: Ada" });
  });

  it("flags stale when the selector no longer matches", () => {
    document.body.innerHTML = "";
    expect(read(0, NODES)).toMatchObject({ ok: false, stale: true });
  });
});
