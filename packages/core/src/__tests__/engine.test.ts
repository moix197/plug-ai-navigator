import { describe, it, expect, vi } from "vitest";
import type { streamText } from "ai";
import { Engine } from "../engine.js";
import { createDefaultRegistry } from "../toolRegistry.js";
import type { AgUiEvent, AccessibilityNode, ToolResult } from "@plug-ai/shared";

const NODES: AccessibilityNode[] = [
  { index: 0, role: "button", name: "Go", selector: "button" },
];

/**
 * Fake `streamText`: invokes the click tool's `execute` (as the real SDK would)
 * to drive the tool round trip, then yields a tiny text + finish fullStream.
 */
function fakeStreamText(toolResultSpy?: (r: unknown) => void): typeof streamText {
  return ((opts: Parameters<typeof streamText>[0]) => {
    const tools = (opts as unknown as { tools: { click: { execute: Function } } })
      .tools;
    async function* gen() {
      yield { type: "text-delta", id: "1", text: "Clicking" } as never;
      const result = await tools.click.execute(
        { index: 0 },
        { toolCallId: "call-1" },
      );
      toolResultSpy?.(result);
    }
    return { fullStream: gen() } as unknown as ReturnType<typeof streamText>;
  }) as typeof streamText;
}

const collect = (events: AgUiEvent[]) => (e: AgUiEvent) => events.push(e);

describe("Engine.run", () => {
  it("emits the AG-UI sequence for a single tool-call round trip", async () => {
    const events: AgUiEvent[] = [];
    const execute = vi.fn(
      async (): Promise<ToolResult> => ({ ok: true }),
    );

    await new Engine().run(
      {
        goal: "click the first button",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "test-key",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE",
      "TOOL_CALL_PENDING",
      "TOOL_CALL_RESULT",
      "RUN_FINISHED",
    ]);
    expect(execute).toHaveBeenCalledOnce();
    const pending = events.find((e) => e.type === "TOOL_CALL_PENDING");
    expect(pending).toMatchObject({
      call: { name: "click", args: { index: 0 }, id: "call-1" },
    });
  });

  it("forwards the executor result back to the model", async () => {
    const events: AgUiEvent[] = [];
    const seen: unknown[] = [];
    const execute = vi.fn(
      async (): Promise<ToolResult> => ({ ok: false, error: "boom" }),
    );

    await new Engine().run(
      {
        goal: "go",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText((r) => seen.push(r)),
      },
      collect(events),
    );

    expect(seen).toEqual([{ ok: false, error: "boom" }]);
    const result = events.find((e) => e.type === "TOOL_CALL_RESULT");
    expect(result).toMatchObject({ id: "call-1", result: { ok: false } });
  });

  it("retries a stale tool call after re-serializing, then succeeds", async () => {
    const events: AgUiEvent[] = [];
    const execute = vi
      .fn<() => Promise<ToolResult>>()
      .mockResolvedValueOnce({ ok: false, stale: true })
      .mockResolvedValueOnce({ ok: true });

    await new Engine().run(
      {
        goal: "click the first button",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    // delegate re-invoked once (the page is re-serialized on each call)
    expect(execute).toHaveBeenCalledTimes(2);
    expect(events.map((e) => e.type)).toContain("RUN_FINISHED");
    const result = events.find((e) => e.type === "TOOL_CALL_RESULT");
    expect(result).toMatchObject({ result: { ok: true } });
  });

  it("emits RUN_ERROR after the stale-retry cap (3 stale results)", async () => {
    const events: AgUiEvent[] = [];
    const execute = vi.fn(
      async (): Promise<ToolResult> => ({ ok: false, stale: true }),
    );

    await new Engine().run(
      {
        goal: "click the first button",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    // initial attempt + 2 retries = 3 calls, then abort
    expect(execute).toHaveBeenCalledTimes(3);
    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE",
      "TOOL_CALL_PENDING",
      "RUN_ERROR",
    ]);
    const err = events.find((e) => e.type === "RUN_ERROR");
    expect(err).toMatchObject({ error: expect.stringContaining("stale") });
  });

  it("emits RUN_ERROR when the stream errors", async () => {
    const events: AgUiEvent[] = [];
    const erroring = (() => ({
      fullStream: (async function* () {
        yield { type: "error", error: new Error("stream failed") } as never;
      })(),
    })) as unknown as typeof streamText;

    await new Engine().run(
      {
        goal: "go",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute: async () => ({ ok: true }),
        apiKey: "k",
        streamTextFn: erroring,
      },
      collect(events),
    );

    expect(events.map((e) => e.type)).toEqual(["RUN_STARTED", "RUN_ERROR"]);
    const err = events.find((e) => e.type === "RUN_ERROR");
    expect(err).toMatchObject({ error: "stream failed" });
  });
});
