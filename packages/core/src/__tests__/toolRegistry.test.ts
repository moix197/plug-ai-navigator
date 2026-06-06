import { describe, it, expect } from "vitest";
import { z } from "zod";
import { ToolRegistry, clickTool, createDefaultRegistry, type Tool } from "../toolRegistry.js";

const makeTool = (over: Partial<Tool> = {}): Tool => ({
  name: "click",
  description: "d",
  schema: z.object({}),
  source: "builtin",
  ...over,
});

describe("ToolRegistry", () => {
  it("registers and gets a tool by name", () => {
    const registry = new ToolRegistry();
    registry.register(clickTool);
    expect(registry.get("click")).toBe(clickTool);
    expect(registry.get("missing")).toBeUndefined();
  });

  it("de-duplicates by name, keeping the higher-priority source", () => {
    const registry = new ToolRegistry();
    const sdk = makeTool({ source: "sdk", description: "sdk" });
    const builtin = makeTool({ source: "builtin", description: "builtin" });
    registry.register(sdk);
    registry.register(builtin);
    expect(registry.get("click")?.description).toBe("builtin");
    expect(registry.list()).toHaveLength(1);
  });

  it("does not let a lower-priority source overwrite a higher one", () => {
    const registry = new ToolRegistry();
    registry.register(makeTool({ source: "builtin", description: "builtin" }));
    registry.register(makeTool({ source: "mcp", description: "mcp" }));
    expect(registry.get("click")?.description).toBe("builtin");
  });

  it("lists tools ordered by source priority then name", () => {
    const registry = new ToolRegistry();
    registry.register(makeTool({ name: "type", source: "mcp" }));
    registry.register(makeTool({ name: "click", source: "builtin" }));
    expect(registry.list().map((t) => t.name)).toEqual(["click", "type"]);
  });

  it("createDefaultRegistry includes the click tool", () => {
    expect(createDefaultRegistry().get("click")).toBe(clickTool);
  });
});
