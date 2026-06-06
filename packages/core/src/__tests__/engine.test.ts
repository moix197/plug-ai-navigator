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

/**
 * Race a run promise against a bounded number of drained microtask turns. The
 * harness resolves every round trip synchronously within a microtask, so a
 * correct run settles within a few turns. A broken (deadlocking) run never
 * settles its retry promise; this rejects instead of hanging the test process.
 */
async function runWithDeadlockGuard(
  run: Promise<void>,
  maxTurns = 100,
): Promise<void> {
  let settled = false;
  void run.then(() => {
    settled = true;
  });
  for (let turn = 0; turn < maxTurns; turn++) {
    if (settled) return run;
    await Promise.resolve();
  }
  throw new Error("run did not settle: stale-retry round trip deadlocked");
}

/**
 * Fake content harness mirroring the extension's real round trip: `execute`
 * registers a pending resolver keyed by `call.id` (like the background's
 * `pendingTools`) and returns an unresolved promise. It resolves ONLY when a
 * `TOOL_CALL_PENDING` event arrives — that is the signal that drives the
 * content script to run + re-serialize. Each pending event dequeues the next
 * queued result, so a retry resolves only if its own pending event is emitted.
 *
 * A finite `steps` budget guards the broken (deadlocking) wiring: if the engine
 * retries without re-emitting the pending event, the queued result is never
 * delivered and the run promise never settles. Tests await it against a step
 * limit so a deadlock surfaces as an unresolved promise rather than a hang.
 */
function contentHarness(results: ToolResult[]) {
  const pending = new Map<string, (r: ToolResult) => void>();
  const queue = [...results];
  return {
    execute: (call: { id: string }): Promise<ToolResult> =>
      new Promise<ToolResult>((resolve) => {
        pending.set(call.id, resolve);
      }),
    onEvent: (event: AgUiEvent): void => {
      if (event.type !== "TOOL_CALL_PENDING") return;
      const resolve = pending.get(event.call.id);
      const result = queue.shift();
      if (resolve && result) {
        pending.delete(event.call.id);
        resolve(result);
      }
    },
  };
}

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

  it("re-dispatches a stale call through the content round trip, then succeeds", async () => {
    const events: AgUiEvent[] = [];
    // The harness resolves a result only when its OWN pending event is emitted,
    // so the retry succeeds iff the engine re-emits TOOL_CALL_PENDING for it.
    const harness = contentHarness([
      { ok: false, stale: true },
      { ok: true },
    ]);
    const onEvent = (e: AgUiEvent) => {
      events.push(e);
      harness.onEvent(e);
    };

    await runWithDeadlockGuard(
      new Engine().run(
        {
          goal: "click the first button",
          nodes: NODES,
          registry: createDefaultRegistry(),
          execute: harness.execute,
          apiKey: "k",
          streamTextFn: fakeStreamText(),
        },
        onEvent,
      ),
    );

    // One pending event per attempt (initial stale + one retry).
    expect(events.filter((e) => e.type === "TOOL_CALL_PENDING")).toHaveLength(2);
    expect(events.map((e) => e.type)).toContain("RUN_FINISHED");
    const result = events.find((e) => e.type === "TOOL_CALL_RESULT");
    expect(result).toMatchObject({ result: { ok: true } });
  });

  it("emits RUN_ERROR after the stale-retry cap (3 stale round trips)", async () => {
    const events: AgUiEvent[] = [];
    const harness = contentHarness([
      { ok: false, stale: true },
      { ok: false, stale: true },
      { ok: false, stale: true },
    ]);
    const onEvent = (e: AgUiEvent) => {
      events.push(e);
      harness.onEvent(e);
    };

    await runWithDeadlockGuard(
      new Engine().run(
        {
          goal: "click the first button",
          nodes: NODES,
          registry: createDefaultRegistry(),
          execute: harness.execute,
          apiKey: "k",
          streamTextFn: fakeStreamText(),
        },
        onEvent,
      ),
    );

    // initial attempt + 2 retries = 3 pending round trips, then abort.
    expect(events.filter((e) => e.type === "TOOL_CALL_PENDING")).toHaveLength(3);
    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE",
      "TOOL_CALL_PENDING",
      "TOOL_CALL_PENDING",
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
