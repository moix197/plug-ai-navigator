import { describe, it, expect, beforeEach } from "vitest";
import {
  serializeA11yTree,
  resolveAccessibleName,
  computeRole,
  buildSelector,
  buildSelectorChain,
} from "../serialize.js";

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("serializeA11yTree", () => {
  it("returns only interactive nodes and prunes aria-hidden ones", () => {
    document.body.innerHTML = `
      <button id="b1">One</button>
      <a href="#" id="l1">Link</a>
      <input id="i1" type="text" />
      <select id="s1"><option value="x">X</option></select>
      <button id="b2">Two</button>
      <a href="#" id="l2">Link2</a>
      <input id="i2" type="search" />
      <div role="button" id="r1">RoleBtn</div>
      <button id="b3">Three</button>
      <input id="i3" type="checkbox" />
      <div aria-hidden="true">
        <button id="h1">Hidden1</button>
        <a href="#" id="h2">Hidden2</a>
        <input id="h3" />
        <button id="h4">Hidden4</button>
        <button id="h5">Hidden5</button>
      </div>
      <span>not interactive</span>
    `;

    const nodes = serializeA11yTree();

    expect(nodes).toHaveLength(10);
    expect(nodes.every((n) => !n.name.startsWith("Hidden"))).toBe(true);
    // indexes are sequential and stable
    expect(nodes.map((n) => n.index)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
  });

  it("prunes display:none and visibility:hidden elements", () => {
    document.body.innerHTML = `
      <button id="shown">Shown</button>
      <button id="gone" style="display:none">Gone</button>
      <button id="invisible" style="visibility:hidden">Invisible</button>
    `;
    const names = serializeA11yTree().map((n) => n.name);
    expect(names).toEqual(["Shown"]);
  });

  it("collapses same-role runs beyond the first five", () => {
    document.body.innerHTML = Array.from(
      { length: 12 },
      (_, i) => `<button id="b${i}">Btn ${i}</button>`,
    ).join("");
    const nodes = serializeA11yTree();
    expect(nodes).toHaveLength(5);
  });

  it("caps output at 400 nodes", () => {
    const buttons = Array.from(
      { length: 500 },
      // alternate roles so the same-role collapse does not interfere
      (_, i) =>
        i % 2 === 0
          ? `<button id="b${i}">B${i}</button>`
          : `<a href="#" id="a${i}">A${i}</a>`,
    ).join("");
    document.body.innerHTML = buttons;
    const nodes = serializeA11yTree();
    expect(nodes.length).toBeLessThanOrEqual(400);
    expect(nodes.length).toBe(400);
  });

  it("records value and state on form controls", () => {
    document.body.innerHTML = `
      <input id="name" type="text" value="Ada" />
      <input id="agree" type="checkbox" checked />
      <button id="menu" aria-expanded="true">Menu</button>
      <button id="off" disabled>Off</button>
    `;
    const nodes = serializeA11yTree();
    const byId = (sel: string) =>
      nodes.find((n) => n.selectors.includes(sel));

    expect(byId("#name")?.value).toBe("Ada");
    expect(byId("#agree")?.state?.checked).toBe(true);
    expect(byId("#menu")?.state?.expanded).toBe(true);
    expect(byId("#off")?.state?.disabled).toBe(true);
  });

  it("emits a non-empty selectors chain per node, each matching the element", () => {
    document.body.innerHTML = `
      <button id="go" role="button" aria-label="Go now" data-testid="go-btn">Go</button>
    `;
    const [node] = serializeA11yTree();
    expect(node.selectors.length).toBeGreaterThanOrEqual(2);
    for (const selector of node.selectors) {
      expect(document.querySelector(selector)).toBe(
        document.getElementById("go"),
      );
    }
  });
});

describe("resolveAccessibleName", () => {
  it("prefers aria-label", () => {
    document.body.innerHTML = `<button aria-label="Close" id="x">×</button>`;
    expect(resolveAccessibleName(document.getElementById("x")!)).toBe("Close");
  });

  it("dereferences aria-labelledby", () => {
    document.body.innerHTML = `
      <span id="lbl">Save changes</span>
      <button aria-labelledby="lbl" id="x">×</button>`;
    expect(resolveAccessibleName(document.getElementById("x")!)).toBe(
      "Save changes",
    );
  });

  it("falls back to placeholder then text", () => {
    document.body.innerHTML = `<input id="p" placeholder="Email" />`;
    expect(resolveAccessibleName(document.getElementById("p")!)).toBe("Email");
    document.body.innerHTML = `<button id="t">Click me</button>`;
    expect(resolveAccessibleName(document.getElementById("t")!)).toBe(
      "Click me",
    );
  });
});

describe("computeRole", () => {
  it("uses an explicit role attribute", () => {
    document.body.innerHTML = `<div role="tab" id="x">Tab</div>`;
    expect(computeRole(document.getElementById("x")!)).toBe("tab");
  });

  it("derives implicit roles for tags and input types", () => {
    document.body.innerHTML = `
      <a href="#" id="a">L</a>
      <input id="cb" type="checkbox" />
      <input id="tx" type="text" />`;
    expect(computeRole(document.getElementById("a")!)).toBe("link");
    expect(computeRole(document.getElementById("cb")!)).toBe("checkbox");
    expect(computeRole(document.getElementById("tx")!)).toBe("textbox");
  });
});

describe("buildSelector", () => {
  it("prefers a unique id", () => {
    document.body.innerHTML = `<button id="unique">Go</button>`;
    expect(buildSelector(document.getElementById("unique")!)).toBe("#unique");
  });

  it("builds an nth-of-type path when no id is available", () => {
    document.body.innerHTML = `
      <div id="wrap">
        <button>A</button>
        <button>B</button>
      </div>`;
    const second = document.querySelectorAll("#wrap button")[1]!;
    const selector = buildSelector(second);
    expect(selector).toContain("#wrap");
    expect(selector).toContain("button:nth-of-type(2)");
    expect(document.querySelector(selector)).toBe(second);
  });
});

describe("buildSelectorChain", () => {
  it("returns >=2 candidates for an element with an id, all matching it", () => {
    document.body.innerHTML = `
      <button id="submit" role="button" aria-label="Submit">Submit</button>
    `;
    const el = document.getElementById("submit")!;
    const chain = buildSelectorChain(el);

    expect(chain.length).toBeGreaterThanOrEqual(2);
    // The unique id is the best (first) candidate.
    expect(chain[0]).toBe("#submit");
    // The role+name attribute combo is part of the chain.
    expect(chain).toContain('[role="button"][aria-label="Submit"]');
    for (const selector of chain) {
      expect(document.querySelector(selector)).toBe(el);
    }
  });

  it("returns >=1 candidate (the nth-of-type path) for an element without an id", () => {
    document.body.innerHTML = `
      <div id="wrap">
        <button>A</button>
        <button>B</button>
      </div>`;
    const second = document.querySelectorAll("#wrap button")[1]!;
    const chain = buildSelectorChain(second);

    expect(chain.length).toBeGreaterThanOrEqual(1);
    expect(chain.some((s) => s.includes("nth-of-type(2)"))).toBe(true);
    for (const selector of chain) {
      expect(document.querySelector(selector)).toBe(second);
    }
  });

  it("includes a data-* fingerprint candidate when present", () => {
    document.body.innerHTML = `
      <button data-testid="checkout">Pay</button>
    `;
    const el = document.querySelector("[data-testid='checkout']")!;
    const chain = buildSelectorChain(el);
    expect(chain).toContain('[data-testid="checkout"]');
  });

  it("escapes id candidates via CSS.escape (no quoting regression)", () => {
    document.body.innerHTML = `<button id="a.b">X</button>`;
    const el = document.getElementById("a.b")!;
    const chain = buildSelectorChain(el);
    // The dot in the id is escaped so the selector resolves back to the element.
    expect(chain[0]).toBe("#a\\.b");
    expect(document.querySelector(chain[0]!)).toBe(el);
  });
});
