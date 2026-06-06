import { z } from "zod";
import type { ToolName } from "@plug-ai/shared";

/**
 * Where a tool came from. Built-in tools ship with the extension; in later
 * phases SDK-registered and MCP tools join the same registry. Source drives
 * ordering when two tools collide on name.
 */
export type ToolSource = "builtin" | "sdk" | "mcp";

/** Lower number = higher priority; wins on a name collision. */
const SOURCE_PRIORITY: Record<ToolSource, number> = {
  builtin: 0,
  sdk: 1,
  mcp: 2,
};

/**
 * A callable tool the model may invoke. `schema` is the zod schema validating
 * the model-supplied arguments.
 *
 * `destructive` gates the confirm flow: when `true`, the call pauses for user
 * confirmation even in Auto mode (Manual mode gates every call regardless).
 * Built-in interaction tools (`click`, `type`, `select`, `navigate`, `read`)
 * are non-destructive. To make a custom tool require confirmation in Auto mode
 * — e.g. a "delete", "submit", or "confirm purchase" action — register it with
 * `destructive: true`. Omitting the flag (or setting it `false`) treats the
 * tool as safe to auto-execute.
 */
export interface Tool {
  name: ToolName;
  description: string;
  schema: z.ZodType;
  destructive?: boolean;
  source: ToolSource;
}

/**
 * Registry of available tools keyed by name.
 *
 * Registering the same name twice keeps the higher-priority source (builtin >
 * sdk > mcp), so a page-supplied tool can never shadow a built-in one.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  register(tool: Tool): void {
    const existing = this.tools.get(tool.name);
    if (existing && !this.outranks(tool, existing)) return;
    this.tools.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  /** All tools ordered by source priority, then name for stability. */
  list(): Tool[] {
    return [...this.tools.values()].sort(
      (a, b) =>
        SOURCE_PRIORITY[a.source] - SOURCE_PRIORITY[b.source] ||
        a.name.localeCompare(b.name),
    );
  }

  private outranks(candidate: Tool, current: Tool): boolean {
    return SOURCE_PRIORITY[candidate.source] < SOURCE_PRIORITY[current.source];
  }
}

/** Click an indexed element. */
export const clickTool: Tool = {
  name: "click",
  description:
    "Click an interactive element identified by its index in the accessibility tree.",
  schema: z.object({
    index: z.number().int().describe("Index of the element to click."),
  }),
  destructive: false,
  source: "builtin",
};

/** Type text into an indexed input or textarea. */
export const typeTool: Tool = {
  name: "type",
  description:
    "Type text into the editable element (input/textarea) at the given index.",
  schema: z.object({
    index: z.number().int().describe("Index of the element to type into."),
    text: z.string().describe("Text to type."),
  }),
  destructive: false,
  source: "builtin",
};

/** Choose an option in an indexed `<select>`. */
export const selectTool: Tool = {
  name: "select",
  description: "Select an option (by its value) in the <select> at the given index.",
  schema: z.object({
    index: z.number().int().describe("Index of the select element."),
    value: z.string().describe("The option value to select."),
  }),
  destructive: false,
  source: "builtin",
};

/** Read back an element's accessible name and value. */
export const readTool: Tool = {
  name: "read",
  description:
    "Read the accessible name and current value of the element at the given index.",
  schema: z.object({
    index: z.number().int().describe("Index of the element to read."),
  }),
  destructive: false,
  source: "builtin",
};

/** Navigate the page to a URL. */
export const navigateTool: Tool = {
  name: "navigate",
  description: "Navigate the current tab to the given URL.",
  schema: z.object({
    url: z.string().describe("Absolute or relative URL to navigate to."),
  }),
  destructive: false,
  source: "builtin",
};

/** A fresh registry pre-loaded with the built-in tools. */
export function createDefaultRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  for (const tool of [clickTool, typeTool, selectTool, readTool, navigateTool]) {
    registry.register(tool);
  }
  return registry;
}
