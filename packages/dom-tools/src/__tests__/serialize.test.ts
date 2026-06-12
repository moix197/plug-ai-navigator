import { describe, it, expect, beforeEach } from "vitest";
import {
  serializeA11yTree,
  resolveAccessibleName,
  computeRole,
  buildSelector,
  buildSelectorChain,
  resolveLandmark,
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

  it("exempts menuitem runs from run-collapse (all 7 serialized)", () => {
    document.body.innerHTML = `
      <div role="menu">
        ${Array.from(
          { length: 7 },
          (_, i) => `<div role="menuitem" id="m${i}">Item ${i}</div>`,
        ).join("")}
      </div>`;
    const nodes = serializeA11yTree();
    const menuitems = nodes.filter((n) => n.role === "menuitem");
    expect(menuitems).toHaveLength(7);
  });

  it("still collapses a run of 7 non-exempt same-role siblings at 5", () => {
    document.body.innerHTML = Array.from(
      { length: 7 },
      (_, i) => `<button id="b${i}">Btn ${i}</button>`,
    ).join("");
    const nodes = serializeA11yTree();
    expect(nodes).toHaveLength(5);
  });

  it("emits all exempt items then collapses a following non-exempt run", () => {
    const menuitems = Array.from(
      { length: 7 },
      (_, i) => `<div role="menuitem" id="m${i}">Item ${i}</div>`,
    ).join("");
    const buttons = Array.from(
      { length: 7 },
      (_, i) => `<button id="b${i}">Btn ${i}</button>`,
    ).join("");
    document.body.innerHTML = menuitems + buttons;
    const nodes = serializeA11yTree();
    // All 7 menuitems survive (exempt); the following button run collapses to 5
    // (the exempt run reset previousRole, so the non-exempt count restarts at 0).
    expect(nodes.filter((n) => n.role === "menuitem")).toHaveLength(7);
    expect(nodes.filter((n) => n.role === "button")).toHaveLength(5);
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

  it("captures aria-haspopup into hasPopup, normalizing 'true' and dropping 'false'/absent", () => {
    document.body.innerHTML = `
      <button id="menu" aria-haspopup="menu">Menu</button>
      <button id="true" aria-haspopup="true">True</button>
      <button id="listbox" aria-haspopup="listbox">Listbox</button>
      <button id="evil" aria-haspopup="evil">Evil</button>
      <button id="plain">Plain</button>
      <button id="false" aria-haspopup="false">False</button>
    `;
    const nodes = serializeA11yTree();
    const byId = (sel: string) =>
      nodes.find((n) => n.selectors.includes(sel));

    // Enum values pass through verbatim.
    expect(byId("#menu")?.hasPopup).toBe("menu");
    // The literal "true" is normalized to "popup".
    expect(byId("#true")?.hasPopup).toBe("popup");
    expect(byId("#listbox")?.hasPopup).toBe("listbox");
    // Unknown values are NOT whitelist-dropped — sanitization is core's job.
    expect(byId("#evil")?.hasPopup).toBe("evil");
    // Absent and the explicit no-popup value both yield undefined.
    expect(byId("#plain")?.hasPopup).toBeUndefined();
    expect(byId("#false")?.hasPopup).toBeUndefined();
  });

  it("emits a non-empty selectors chain per node, each matching the element", () => {
    document.body.innerHTML = `
      <button id="go" role="button" aria-label="Go now" data-testid="go-btn">Go</button>
    `;
    const [node] = serializeA11yTree();
    expect(node).toBeDefined();
    if (!node) return;
    expect(node.selectors.length).toBeGreaterThanOrEqual(2);
    for (const selector of node.selectors) {
      expect(document.querySelector(selector)).toBe(
        document.getElementById("go"),
      );
    }
  });
});

describe("resolveLandmark", () => {
  const landmarkOf = (id: string) =>
    resolveLandmark(document.getElementById(id)!);

  it("labels a named form landmark as 'form: <name>'", () => {
    document.body.innerHTML = `
      <form aria-label="Login">
        <button id="submit">Submit</button>
      </form>`;
    expect(landmarkOf("submit")).toBe("form: Login");
  });

  it("labels a bare <main> as 'main' (no accessible name)", () => {
    document.body.innerHTML = `
      <main><button id="go">Go</button></main>`;
    expect(landmarkOf("go")).toBe("main");
  });

  it("omits the landmark field for a node with no landmark ancestor", () => {
    document.body.innerHTML = `<div><button id="bare">Bare</button></div>`;
    expect(landmarkOf("bare")).toBeUndefined();
  });

  it("resolves to the innermost of nested landmarks (nav inside main)", () => {
    document.body.innerHTML = `
      <main>
        <nav aria-label="Primary">
          <a href="#" id="inner">Home</a>
        </nav>
      </main>`;
    expect(landmarkOf("inner")).toBe("nav: Primary");
  });

  it("treats an unnamed <section> as NOT a landmark, a named one as a region", () => {
    document.body.innerHTML = `
      <section><button id="unnamed">U</button></section>
      <section aria-label="Details"><button id="named">N</button></section>`;
    expect(landmarkOf("unnamed")).toBeUndefined();
    expect(landmarkOf("named")).toBe("region: Details");
  });

  it("labels a heading-ancestor anchor as 'heading: <name>'", () => {
    // A control nested inside a heading reports that heading as its landmark.
    document.body.innerHTML = `
      <h2><button id="anchor">Settings</button></h2>`;
    expect(landmarkOf("anchor")).toBe("heading: Settings");
  });

  it("has no landmark when a heading is a sibling, not an ancestor", () => {
    document.body.innerHTML = `
      <div>
        <h2>Settings</h2>
        <button id="sib">Save</button>
      </div>`;
    expect(landmarkOf("sib")).toBeUndefined();
  });

  it("gives same-named elements in different landmarks distinct labels (cache-key collision safety)", () => {
    document.body.innerHTML = `
      <nav aria-label="Primary"><a href="#" id="p">Settings</a></nav>
      <nav aria-label="Footer"><a href="#" id="f">Settings</a></nav>`;
    const primary = landmarkOf("p");
    const footer = landmarkOf("f");
    expect(primary).toBe("nav: Primary");
    expect(footer).toBe("nav: Footer");
    expect(primary).not.toBe(footer);
  });
});

describe("serializeA11yTree landmark field", () => {
  it("sets landmark on nodes inside a recognized landmark, omits it otherwise", () => {
    document.body.innerHTML = `
      <form aria-label="Login"><button id="in">In</button></form>
      <div><button id="out">Out</button></div>`;
    const nodes = serializeA11yTree();
    const byId = (sel: string) => nodes.find((n) => n.selectors.includes(sel));
    expect(byId("#in")?.landmark).toBe("form: Login");
    expect(byId("#out")?.landmark).toBeUndefined();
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

  it("falls back to title for an icon-only trigger", () => {
    document.body.innerHTML = `<button id="x" title="Open menu"></button>`;
    expect(resolveAccessibleName(document.getElementById("x")!)).toBe(
      "Open menu",
    );
  });

  it("falls back to a descendant <img alt> when nothing else names it", () => {
    document.body.innerHTML = `<button id="x"><img alt="Menu" /></button>`;
    expect(resolveAccessibleName(document.getElementById("x")!)).toBe("Menu");
  });

  it("prefers title over the descendant img-alt fallback", () => {
    document.body.innerHTML = `
      <button id="x" title="Open menu"><img alt="Menu" /></button>`;
    expect(resolveAccessibleName(document.getElementById("x")!)).toBe(
      "Open menu",
    );
  });

  it("never reaches the title/img-alt fallback for a named element", () => {
    // aria-label and placeholder both outrank title/img-alt, so a named
    // element is unaffected by the new fallbacks.
    document.body.innerHTML = `
      <button id="al" aria-label="Real" title="Title"><img alt="Alt" /></button>
      <input id="ph" placeholder="Email" title="Title" />`;
    expect(resolveAccessibleName(document.getElementById("al")!)).toBe("Real");
    expect(resolveAccessibleName(document.getElementById("ph")!)).toBe("Email");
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
