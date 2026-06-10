import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  clickElement,
  typeInElement,
  selectOption,
  read,
} from "../executors.js";
import type { AccessibilityNode } from "@plug-ai/shared";

const NODES: AccessibilityNode[] = [
  { index: 0, role: "button", name: "Go", selectors: ["#go"] },
  { index: 1, role: "textbox", name: "Name", selectors: ["#name"] },
  { index: 2, role: "combobox", name: "Country", selectors: ["#country"] },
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

describe("selector fallback chain", () => {
  it("falls through to the next selector when the primary is broken", () => {
    // Primary "#missing" no longer matches; secondary "#go" still does.
    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Go", selectors: ["#missing", "#go"] },
    ];
    const handler = vi.fn();
    document.querySelector("#go")!.addEventListener("click", handler);

    const result = clickElement(0, nodes);
    expect(result).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("returns stale only when every selector in the chain is broken", () => {
    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Go", selectors: ["#missing", "#alsogone"] },
    ];
    const result = clickElement(0, nodes);
    expect(result).toMatchObject({ ok: false, stale: true });
  });

  it("treats an empty selectors chain as stale without throwing", () => {
    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Go", selectors: [] },
    ];
    expect(() => clickElement(0, nodes)).not.toThrow();
    const result = clickElement(0, nodes);
    expect(result).toMatchObject({ ok: false, stale: true });
  });
});

describe("landmark-scoped recovery", () => {
  it("recovers via landmark + role + name when every selector is stale", () => {
    document.body.innerHTML = `
      <form aria-label="Login">
        <button id="submit">Submit</button>
      </form>`;
    // Selectors point at a stale id; landmark + role + name still locate it.
    const nodes: AccessibilityNode[] = [
      {
        index: 0,
        role: "button",
        name: "Submit",
        selectors: ["#stale"],
        landmark: "form: Login",
      },
    ];
    const handler = vi.fn();
    document.querySelector("#submit")!.addEventListener("click", handler);

    const result = clickElement(0, nodes);
    expect(result).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("disambiguates same-named elements by their landmark", () => {
    document.body.innerHTML = `
      <nav aria-label="Primary"><a href="#" id="p">Settings</a></nav>
      <nav aria-label="Footer"><a href="#" id="f">Settings</a></nav>`;
    const nodes: AccessibilityNode[] = [
      {
        index: 0,
        role: "link",
        name: "Settings",
        selectors: ["#gone"],
        landmark: "nav: Footer",
      },
    ];
    const onFooter = vi.fn();
    const onPrimary = vi.fn();
    document.querySelector("#f")!.addEventListener("click", onFooter);
    document.querySelector("#p")!.addEventListener("click", onPrimary);

    expect(clickElement(0, nodes)).toEqual({ ok: true });
    expect(onFooter).toHaveBeenCalledOnce();
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it("returns stale when landmark recovery also fails (no match in landmark)", () => {
    document.body.innerHTML = `<main><button id="other">Other</button></main>`;
    const nodes: AccessibilityNode[] = [
      {
        index: 0,
        role: "button",
        name: "Missing",
        selectors: ["#gone"],
        landmark: "main",
      },
    ];
    expect(clickElement(0, nodes)).toMatchObject({ ok: false, stale: true });
  });

  it("aborts (stale, no click) when the landmark label is ambiguous", () => {
    // Two distinct landmarks share the label "form: Login"; recovery must not
    // guess which one — it aborts and reports stale rather than risk a wrong click.
    document.body.innerHTML = `
      <form aria-label="Login"><button id="a">Submit</button></form>
      <form aria-label="Login"><button id="b">Submit</button></form>`;
    const nodes: AccessibilityNode[] = [
      {
        index: 0,
        role: "button",
        name: "Submit",
        selectors: ["#gone"],
        landmark: "form: Login",
      },
    ];
    const onA = vi.fn();
    const onB = vi.fn();
    document.querySelector("#a")!.addEventListener("click", onA);
    document.querySelector("#b")!.addEventListener("click", onB);

    expect(clickElement(0, nodes)).toMatchObject({ ok: false, stale: true });
    expect(onA).not.toHaveBeenCalled();
    expect(onB).not.toHaveBeenCalled();
  });

  it("returns stale when the node has no landmark and selectors are dead", () => {
    document.body.innerHTML = "";
    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Go", selectors: ["#gone"] },
    ];
    expect(clickElement(0, nodes)).toMatchObject({ ok: false, stale: true });
  });
});

describe("cached-selector read path", () => {
  it("queries the cached selector first and returns without touching node.selectors", () => {
    // Cached selector points at #go; node.selectors[0] (#name) would resolve a
    // different element, so if the cache were ignored the wrong element wins.
    const getCachedSelector = vi.fn().mockReturnValue("#go");
    const onSelectorResolved = vi.fn();
    const querySpy = vi.spyOn(document, "querySelector");

    const handler = vi.fn();
    document.querySelector("#go")!.addEventListener("click", handler);
    querySpy.mockClear();

    // node.selectors deliberately point elsewhere to prove they were not used.
    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Go", selectors: ["#name"] },
    ];

    const result = clickElement(0, nodes, {
      getCachedSelector,
      onSelectorResolved,
    });

    expect(result).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledOnce();
    // Cached selector fired the resolution callback with the cached value.
    expect(onSelectorResolved).toHaveBeenCalledExactlyOnceWith("::button::Go", "#go");
    // Only the cached selector was queried — node.selectors[0] never reached.
    expect(querySpy).toHaveBeenCalledExactlyOnceWith("#go");

    querySpy.mockRestore();
  });

  it("falls through to node.selectors transparently when the cached selector is stale", () => {
    // Cached selector is dead; node.selectors[0] still resolves. The miss is
    // invisible to the caller — the action still succeeds.
    const getCachedSelector = vi.fn().mockReturnValue("#stale");
    const onSelectorResolved = vi.fn();
    const evictCachedSelector = vi.fn();

    const handler = vi.fn();
    document.querySelector("#go")!.addEventListener("click", handler);

    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Go", selectors: ["#go"] },
    ];

    const result = clickElement(0, nodes, {
      getCachedSelector,
      onSelectorResolved,
      evictCachedSelector,
    });

    expect(result).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledOnce();
    // The winning node selector — not the stale cached one — is reported.
    expect(onSelectorResolved).toHaveBeenCalledExactlyOnceWith("::button::Go", "#go");
    // A transparent miss must NOT evict — the entry is replaced via the write hook.
    expect(evictCachedSelector).not.toHaveBeenCalled();
  });

  it("evicts exactly once when the cached selector and every node selector are stale", () => {
    document.body.innerHTML = "";
    const getCachedSelector = vi.fn().mockReturnValue("#stale-cached");
    const evictCachedSelector = vi.fn();

    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Go", selectors: ["#gone", "#also-gone"] },
    ];

    const result = clickElement(0, nodes, {
      getCachedSelector,
      evictCachedSelector,
    });

    expect(result).toMatchObject({ ok: false, stale: true });
    // Evicted once for the node identity — not once per failed candidate.
    expect(evictCachedSelector).toHaveBeenCalledExactlyOnceWith("::button::Go");
  });

  it("does not evict on the all-stale path when no cached selector was present", () => {
    document.body.innerHTML = "";
    const getCachedSelector = vi.fn().mockReturnValue(undefined);
    const evictCachedSelector = vi.fn();

    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Go", selectors: ["#gone"] },
    ];

    const result = clickElement(0, nodes, {
      getCachedSelector,
      evictCachedSelector,
    });

    expect(result).toMatchObject({ ok: false, stale: true });
    expect(evictCachedSelector).not.toHaveBeenCalled();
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
      { index: 0, role: "textbox", name: "Name", selectors: ["#name"], value: "Ada" },
    ];
    expect(read(0, withValue)).toEqual({ ok: true, value: "Name: Ada" });
  });

  it("flags stale when the selector no longer matches", () => {
    document.body.innerHTML = "";
    expect(read(0, NODES)).toMatchObject({ ok: false, stale: true });
  });
});
