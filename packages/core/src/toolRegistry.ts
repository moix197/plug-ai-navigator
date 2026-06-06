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
 * the model-supplied arguments; `destructive` gates the confirm flow (Phase 4).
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

/** The single built-in tool wired up this phase: click an indexed element. */
export const clickTool: Tool = {
  name: "click",
  description:
    "Click an interactive element identified by its index in the accessibility tree.",
  schema: z.object({
    index: z.number().int().describe("Index of the element to click."),
  }),
  source: "builtin",
};

/** A fresh registry pre-loaded with the built-in tools. */
export function createDefaultRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(clickTool);
  return registry;
}
