import { streamText, stepCountIs, tool, type ToolSet } from "ai";
import type { z } from "zod";
import type {
  AccessibilityNode,
  AgUiEvent,
  ToolCall,
  ToolName,
  ToolResult,
} from "@plug-ai/shared";
import { agui } from "./agui.js";
import { getModel, DEFAULT_MODEL_ID, type ProviderId } from "./providers.js";
import type { Tool, ToolRegistry } from "./toolRegistry.js";

/** Async delegate that runs a tool call against the live DOM (content-side). */
export type ToolExecutor = (call: ToolCall) => Promise<ToolResult>;

/** Sink for AG-UI events produced during a run. */
export type EventSink = (event: AgUiEvent) => void;

/** Everything a single run needs. Transport-agnostic and unit-testable. */
export interface RunConfig {
  goal: string;
  nodes: AccessibilityNode[];
  registry: ToolRegistry;
  execute: ToolExecutor;
  apiKey: string;
  providerId?: ProviderId;
  modelId?: string;
  /** Injected for tests; defaults to the real AI SDK `streamText`. */
  streamTextFn?: typeof streamText;
  maxSteps?: number;
}

/** Cap on tool-use turns; a safety net against runaway loops. */
const DEFAULT_MAX_STEPS = 8;

/** How many extra times a stale tool call is re-attempted after re-serializing. */
const MAX_STALE_RETRIES = 2;

/**
 * Thrown when a tool call keeps resolving to a stale element past the retry cap.
 * Surfaces through the stream drain so `run` emits a clean RUN_ERROR.
 */
class StaleRetryError extends Error {
  constructor(toolName: string) {
    super(`Tool "${toolName}" failed: element kept going stale after retries`);
    this.name = "StaleRetryError";
  }
}

/**
 * Drives one natural-language goal to completion via an AI SDK `streamText`
 * tool-use loop, emitting AG-UI events for every step.
 *
 * The Engine owns no transport: it receives the API key + an `execute` delegate
 * and pushes events to `onEvent`. The background worker wires those to a port;
 * tests wire them to spies.
 */
export class Engine {
  async run(config: RunConfig, onEvent: EventSink): Promise<void> {
    onEvent(agui.runStarted(config.goal));
    try {
      const result = this.startStream(config, onEvent);
      await this.drainStream(result.fullStream, onEvent);
      onEvent(agui.runFinished());
    } catch (error) {
      onEvent(agui.runError(toMessage(error)));
    }
  }

  private startStream(
    config: RunConfig,
    onEvent: EventSink,
  ): ReturnType<typeof streamText> {
    const run = config.streamTextFn ?? streamText;
    return run({
      model: getModel(
        config.providerId ?? "openrouter",
        config.modelId ?? DEFAULT_MODEL_ID,
        config.apiKey,
      ),
      system: buildSystemPrompt(config.nodes),
      prompt: config.goal,
      tools: buildToolSet(config.registry, config.execute, onEvent),
      stopWhen: stepCountIs(config.maxSteps ?? DEFAULT_MAX_STEPS),
    });
  }

  /** Translate the AI SDK stream into AG-UI events. */
  private async drainStream(
    fullStream: ReturnType<typeof streamText>["fullStream"],
    onEvent: EventSink,
  ): Promise<void> {
    for await (const part of fullStream) {
      if (part.type === "text-delta" && part.text) {
        onEvent(agui.textMessage(part.text));
      } else if (part.type === "error") {
        throw part.error;
      }
    }
  }
}

/** Build the AI SDK `ToolSet` from the registry, wiring each to the delegate. */
function buildToolSet(
  registry: ToolRegistry,
  execute: ToolExecutor,
  onEvent: EventSink,
): ToolSet {
  const set: ToolSet = {};
  for (const def of registry.list()) {
    set[def.name] = toAiTool(def, execute, onEvent);
  }
  return set;
}

/** Adapt one registry `Tool` into an AI SDK tool that runs via the delegate. */
function toAiTool(
  def: Tool,
  execute: ToolExecutor,
  onEvent: EventSink,
): ToolSet[string] {
  return tool({
    description: def.description,
    inputSchema: def.schema as z.ZodType<Record<string, unknown>>,
    execute: async (args, { toolCallId }): Promise<ToolResult> => {
      const call: ToolCall = {
        id: toolCallId,
        name: def.name as ToolName,
        args,
      };
      const result = await executeWithStaleRetry(call, execute, onEvent);
      onEvent(agui.toolCallResult(call.id, result));
      return result;
    },
  });
}

/**
 * Run a tool call, re-attempting on a stale-index result. Each attempt — the
 * first and every retry — re-dispatches a full execution: it registers the
 * result promise via {@link dispatchAttempt}'s `execute`, then emits
 * `TOOL_CALL_PENDING` so the content side re-serializes the page and resolves
 * against the current DOM. Past {@link MAX_STALE_RETRIES} a
 * {@link StaleRetryError} aborts the run.
 */
async function executeWithStaleRetry(
  call: ToolCall,
  execute: ToolExecutor,
  onEvent: EventSink,
): Promise<ToolResult> {
  let result = await dispatchAttempt(call, execute, onEvent);
  for (let attempt = 0; result.stale && attempt < MAX_STALE_RETRIES; attempt++) {
    result = await dispatchAttempt(call, execute, onEvent);
  }
  if (result.stale) throw new StaleRetryError(call.name);
  return result;
}

/**
 * One execution attempt. The resolver must be registered before the pending
 * event fires, so the content side's `TOOL_RESULT` can't race ahead of an
 * unregistered resolver: we call `execute` (which registers the pending
 * resolver) first, then emit `TOOL_CALL_PENDING`, then await the promise.
 */
function dispatchAttempt(
  call: ToolCall,
  execute: ToolExecutor,
  onEvent: EventSink,
): Promise<ToolResult> {
  const pending = execute(call);
  onEvent(agui.toolCallPending(call));
  return pending;
}

/** System prompt embedding the (untrusted) page outline as plain data. */
function buildSystemPrompt(nodes: AccessibilityNode[]): string {
  const outline = nodes.map(formatNode).join("\n");
  return [
    "You are a web automation agent. Use the provided tools to accomplish the user's goal on the current page.",
    "The page's interactive elements are listed below; refer to an element by its index.",
    "Page elements:",
    outline,
  ].join("\n");
}

/** One outline line: index, role, name, and any value/state annotations. */
function formatNode(n: AccessibilityNode): string {
  const parts = [`[${n.index}] ${n.role} "${n.name}"`];
  if (n.value) parts.push(`value="${n.value}"`);
  if (n.state?.disabled) parts.push("disabled");
  if (n.state?.checked) parts.push("checked");
  if (n.state?.expanded) parts.push("expanded");
  return parts.join(" ");
}

/** Narrow an unknown thrown value to a message string. */
function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
