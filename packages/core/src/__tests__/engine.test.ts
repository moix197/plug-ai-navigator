import { describe, it, expect, vi } from "vitest";
import type { streamText } from "ai";
import { Engine } from "../engine.js";
import { ToolRegistry, createDefaultRegistry, clickTool } from "../toolRegistry.js";
import type { Tool } from "../toolRegistry.js";
import type { AgUiEvent, AccessibilityNode, ToolResult } from "@plug-ai/shared";

const NODES: AccessibilityNode[] = [
  { index: 0, role: "button", name: "Go", selectors: ["button"] },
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
 * `TOOL_CALL_CONFIRMED` event arrives — that is the "execute now" signal the
 * content script acts on. Each confirmed event dequeues the next queued result,
 * so a retry resolves only if its own confirmed event is emitted.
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
      if (event.type !== "TOOL_CALL_CONFIRMED") return;
      const resolve = pending.get(event.call.id);
      const result = queue.shift();
      if (resolve && result) {
        pending.delete(event.call.id);
        resolve(result);
      }
    },
  };
}

/** A registry whose single `click` tool is flagged destructive. */
function destructiveClickRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  const tool: Tool = { ...clickTool, destructive: true };
  registry.register(tool);
  return registry;
}

describe("Engine.run", () => {
  it("emits the AG-UI sequence for a single auto tool-call round trip", async () => {
    const events: AgUiEvent[] = [];
    const execute = vi.fn(async (): Promise<ToolResult> => ({ ok: true }));

    await new Engine().run(
      {
        goal: "click the first button",
        mode: "auto",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "test-key",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    // Auto + non-destructive: no gate, so execution fires via CONFIRMED.
    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE",
      "TOOL_CALL_CONFIRMED",
      "TOOL_CALL_RESULT",
      "RUN_FINISHED",
    ]);
    expect(execute).toHaveBeenCalledOnce();
    const finished = events.find((e) => e.type === "RUN_FINISHED");
    expect(finished).toMatchObject({ status: "completed" });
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
        mode: "auto",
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

  it("returns a refreshed pageContext to the AI SDK when the result carries nodes", async () => {
    const events: AgUiEvent[] = [];
    const seen: unknown[] = [];
    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Save", selectors: ["#save"] },
    ];
    const execute = vi.fn(
      async (): Promise<ToolResult> => ({ ok: true, nodes }),
    );

    await new Engine().run(
      {
        goal: "click then re-observe",
        mode: "auto",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText((r) => seen.push(r)),
      },
      collect(events),
    );

    // The value handed back to the model carries the refreshed outline string.
    const output = seen[0] as { ok: boolean; pageContext?: string; nodes?: unknown };
    expect(output.ok).toBe(true);
    expect(output.pageContext).toContain('[0] button "Save" selector="#save"');
    expect(output.pageContext).toContain('<page_context untrusted="true">');
    // The raw nodes never reach the model output.
    expect(output.nodes).toBeUndefined();
  });

  it("strips nodes from the emitted TOOL_CALL_RESULT event", async () => {
    const events: AgUiEvent[] = [];
    const nodes: AccessibilityNode[] = [
      { index: 0, role: "link", name: "Home", selectors: ["#home"] },
    ];
    const execute = vi.fn(
      async (): Promise<ToolResult> => ({ ok: true, nodes }),
    );

    await new Engine().run(
      {
        goal: "click",
        mode: "auto",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    const result = events.find((e) => e.type === "TOOL_CALL_RESULT");
    expect(result).toMatchObject({ id: "call-1", result: { ok: true } });
    expect((result as { result: ToolResult }).result.nodes).toBeUndefined();
  });

  it("stale-retry still works when intermediate results carry nodes", async () => {
    const events: AgUiEvent[] = [];
    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Retry", selectors: ["#retry"] },
    ];
    // Both the stale attempt and the success carry a re-serialized tree.
    const harness = contentHarness([
      { ok: false, stale: true, nodes },
      { ok: true, nodes },
    ]);
    const seen: unknown[] = [];
    const onEvent = (e: AgUiEvent) => {
      events.push(e);
      harness.onEvent(e);
    };

    await runWithDeadlockGuard(
      new Engine().run(
        {
          goal: "click the first button",
          mode: "auto",
          nodes: NODES,
          registry: createDefaultRegistry(),
          execute: harness.execute,
          apiKey: "k",
          streamTextFn: fakeStreamText((r) => seen.push(r)),
        },
        onEvent,
      ),
    );

    // One confirmed per attempt; the run completes despite nodes on each result.
    expect(events.filter((e) => e.type === "TOOL_CALL_CONFIRMED")).toHaveLength(2);
    const result = events.find((e) => e.type === "TOOL_CALL_RESULT");
    expect(result).toMatchObject({ result: { ok: true } });
    expect((result as { result: ToolResult }).result.nodes).toBeUndefined();
    // The final value returned to the model carries the refreshed outline.
    const output = seen[0] as { ok: boolean; pageContext?: string };
    expect(output.pageContext).toContain('[0] button "Retry" selector="#retry"');
  });

  it("Manual mode: emits TOOL_CALL_PENDING and blocks until approveToolCall resolves", async () => {
    const events: AgUiEvent[] = [];
    let executed = false;
    const execute = vi.fn(async (): Promise<ToolResult> => {
      executed = true;
      return { ok: true };
    });

    const engine = new Engine();
    const run = engine.run(
      {
        goal: "click",
        mode: "manual",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    // Let the stream reach the pending gate.
    await Promise.resolve();
    await Promise.resolve();

    const pending = events.find((e) => e.type === "TOOL_CALL_PENDING");
    expect(pending).toMatchObject({ call: { id: "call-1" }, destructive: false });
    // Execution is blocked while awaiting approval.
    expect(executed).toBe(false);

    engine.approveToolCall("call-1");
    await runWithDeadlockGuard(run);

    expect(executed).toBe(true);
    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE",
      "TOOL_CALL_PENDING",
      "TOOL_CALL_CONFIRMED",
      "TOOL_CALL_RESULT",
      "RUN_FINISHED",
    ]);
  });

  it("Manual mode: rejection aborts the run with RUN_FINISHED cancelled", async () => {
    const events: AgUiEvent[] = [];
    const execute = vi.fn(async (): Promise<ToolResult> => ({ ok: true }));

    const engine = new Engine();
    const run = engine.run(
      {
        goal: "click",
        mode: "manual",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    await Promise.resolve();
    await Promise.resolve();
    engine.rejectToolCall("call-1");
    await runWithDeadlockGuard(run);

    expect(execute).not.toHaveBeenCalled();
    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE",
      "TOOL_CALL_PENDING",
      "TOOL_CALL_REJECTED",
      "RUN_FINISHED",
    ]);
    const finished = events.find((e) => e.type === "RUN_FINISHED");
    expect(finished).toMatchObject({ status: "cancelled" });
  });

  it("cancelPendingApprovals settles an awaiting run deterministically and clears pendingApprovals", async () => {
    const events: AgUiEvent[] = [];
    const execute = vi.fn(async (): Promise<ToolResult> => ({ ok: true }));

    const engine = new Engine();
    const run = engine.run(
      {
        goal: "click",
        mode: "manual",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    // Let the stream reach the pending gate, then simulate a mid-approval
    // disconnect (as background's dispose does).
    await Promise.resolve();
    await Promise.resolve();
    expect(events.some((e) => e.type === "TOOL_CALL_PENDING")).toBe(true);

    engine.cancelPendingApprovals();
    // The run settles (resolves) instead of hanging; the guard rejects on deadlock.
    await runWithDeadlockGuard(run);

    // Cancelled via the same path as an explicit rejection; tool never ran.
    expect(execute).not.toHaveBeenCalled();
    const finished = events.find((e) => e.type === "RUN_FINISHED");
    expect(finished).toMatchObject({ status: "cancelled" });

    // pendingApprovals is cleared: a late verdict for the same id is a no-op
    // (it has no resolver to fire and emits no further events).
    const countBefore = events.length;
    engine.approveToolCall("call-1");
    await Promise.resolve();
    expect(events.length).toBe(countBefore);
  });

  it("Auto mode + destructive tool: gate fires and blocks until approval", async () => {
    const events: AgUiEvent[] = [];
    let executed = false;
    const execute = vi.fn(async (): Promise<ToolResult> => {
      executed = true;
      return { ok: true };
    });

    const engine = new Engine();
    const run = engine.run(
      {
        goal: "delete it",
        mode: "auto",
        nodes: NODES,
        registry: destructiveClickRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    await Promise.resolve();
    await Promise.resolve();

    const pending = events.find((e) => e.type === "TOOL_CALL_PENDING");
    expect(pending).toMatchObject({ destructive: true });
    expect(executed).toBe(false);

    engine.approveToolCall("call-1");
    await runWithDeadlockGuard(run);
    expect(executed).toBe(true);
  });

  it("Auto mode + destructive tool: rejection aborts cleanly", async () => {
    const events: AgUiEvent[] = [];
    const execute = vi.fn(async (): Promise<ToolResult> => ({ ok: true }));

    const engine = new Engine();
    const run = engine.run(
      {
        goal: "delete it",
        mode: "auto",
        nodes: NODES,
        registry: destructiveClickRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    await Promise.resolve();
    await Promise.resolve();
    engine.rejectToolCall("call-1");
    await runWithDeadlockGuard(run);

    expect(execute).not.toHaveBeenCalled();
    const finished = events.find((e) => e.type === "RUN_FINISHED");
    expect(finished).toMatchObject({ status: "cancelled" });
  });

  it("Auto mode + non-destructive tool: no gate, executes immediately", async () => {
    const events: AgUiEvent[] = [];
    const execute = vi.fn(async (): Promise<ToolResult> => ({ ok: true }));

    await new Engine().run(
      {
        goal: "click",
        mode: "auto",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute,
        apiKey: "k",
        streamTextFn: fakeStreamText(),
      },
      collect(events),
    );

    expect(events.some((e) => e.type === "TOOL_CALL_PENDING")).toBe(false);
    expect(execute).toHaveBeenCalledOnce();
  });

  it("re-dispatches a stale call through the content round trip, then succeeds", async () => {
    const events: AgUiEvent[] = [];
    // The harness resolves a result only when its OWN confirmed event is
    // emitted, so the retry succeeds iff the engine re-emits TOOL_CALL_CONFIRMED.
    const harness = contentHarness([{ ok: false, stale: true }, { ok: true }]);
    const onEvent = (e: AgUiEvent) => {
      events.push(e);
      harness.onEvent(e);
    };

    await runWithDeadlockGuard(
      new Engine().run(
        {
          goal: "click the first button",
          mode: "auto",
          nodes: NODES,
          registry: createDefaultRegistry(),
          execute: harness.execute,
          apiKey: "k",
          streamTextFn: fakeStreamText(),
        },
        onEvent,
      ),
    );

    // One confirmed event per attempt (initial stale + one retry).
    expect(events.filter((e) => e.type === "TOOL_CALL_CONFIRMED")).toHaveLength(2);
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
          mode: "auto",
          nodes: NODES,
          registry: createDefaultRegistry(),
          execute: harness.execute,
          apiKey: "k",
          streamTextFn: fakeStreamText(),
        },
        onEvent,
      ),
    );

    // initial attempt + 2 retries = 3 confirmed round trips, then abort.
    expect(events.filter((e) => e.type === "TOOL_CALL_CONFIRMED")).toHaveLength(3);
    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE",
      "TOOL_CALL_CONFIRMED",
      "TOOL_CALL_CONFIRMED",
      "TOOL_CALL_CONFIRMED",
      "RUN_ERROR",
    ]);
    const err = events.find((e) => e.type === "RUN_ERROR");
    expect(err).toMatchObject({ error: expect.stringContaining("stale") });
  });

  it("supportsTools:false short-circuits with TOOL_CAPABILITY_WARNING + RUN_FINISHED(cancelled), no LLM call", async () => {
    const events: AgUiEvent[] = [];
    const streamTextFn = vi.fn(fakeStreamText()) as unknown as typeof streamText;

    await new Engine().run(
      {
        goal: "click",
        mode: "auto",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute: async () => ({ ok: true }),
        apiKey: "k",
        supportsTools: false,
        streamTextFn,
      },
      collect(events),
    );

    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TOOL_CAPABILITY_WARNING",
      "RUN_FINISHED",
    ]);
    const finished = events.find((e) => e.type === "RUN_FINISHED");
    expect(finished).toMatchObject({ status: "cancelled" });
    // The model is never called.
    expect(streamTextFn).not.toHaveBeenCalled();
  });

  it("provider error matching 'tool not supported' → TOOL_CAPABILITY_WARNING + RUN_ERROR", async () => {
    const events: AgUiEvent[] = [];
    const erroring = (() => ({
      fullStream: (async function* () {
        yield {
          type: "error",
          error: new Error("This model does not support tool use"),
        } as never;
      })(),
    })) as unknown as typeof streamText;

    await new Engine().run(
      {
        goal: "go",
        mode: "auto",
        nodes: NODES,
        registry: createDefaultRegistry(),
        execute: async () => ({ ok: true }),
        apiKey: "k",
        streamTextFn: erroring,
      },
      collect(events),
    );

    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TOOL_CAPABILITY_WARNING",
      "RUN_ERROR",
    ]);
    const err = events.find((e) => e.type === "RUN_ERROR");
    expect(err).toMatchObject({ error: "This model does not support tool use" });
  });

  it("tool error thrown during the FIRST tool step → warning + RUN_ERROR, stream drains, no pending promise", async () => {
    const events: AgUiEvent[] = [];
    // streamText whose first tool step throws a tool-related error, mirroring a
    // model that accepts the prompt but rejects tool invocation. The generator
    // returns after the throw, so the stream drains to completion.
    const throwingOnFirstTool = ((opts: Parameters<typeof streamText>[0]) => {
      const tools = (opts as unknown as { tools: { click: { execute: Function } } })
        .tools;
      async function* gen() {
        yield { type: "text-delta", id: "1", text: "Clicking" } as never;
        await tools.click.execute({ index: 0 }, { toolCallId: "call-1" });
      }
      return { fullStream: gen() } as unknown as ReturnType<typeof streamText>;
    }) as typeof streamText;

    await runWithDeadlockGuard(
      new Engine().run(
        {
          goal: "click",
          mode: "auto",
          nodes: NODES,
          registry: createDefaultRegistry(),
          // The first (and only) tool execution rejects with a tool error.
          execute: async () => {
            throw new Error("Function calling is not supported by this tool");
          },
          apiKey: "k",
          streamTextFn: throwingOnFirstTool,
        },
        collect(events),
      ),
    );

    // Both events emitted, run halted gracefully (no hang — guard would reject).
    expect(events.map((e) => e.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE",
      "TOOL_CALL_CONFIRMED",
      "TOOL_CAPABILITY_WARNING",
      "RUN_ERROR",
    ]);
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
        mode: "auto",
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

/** Capture the `system` prompt the Engine hands to `streamText`. */
function captureSystemPrompt(nodes: AccessibilityNode[]): Promise<string> {
  return new Promise((resolve) => {
    const capturing = ((opts: Parameters<typeof streamText>[0]) => {
      resolve(typeof opts.system === "string" ? opts.system : "");
      return { fullStream: (async function* () {})() } as unknown as ReturnType<
        typeof streamText
      >;
    }) as typeof streamText;

    void new Engine().run(
      {
        goal: "go",
        mode: "auto",
        nodes,
        registry: createDefaultRegistry(),
        execute: async () => ({ ok: true }),
        apiKey: "k",
        streamTextFn: capturing,
      },
      () => {},
    );
  });
}

describe("buildSystemPrompt outline", () => {
  it("renders only the primary selector (selectors[0]) of each node", async () => {
    const nodes: AccessibilityNode[] = [
      {
        index: 0,
        role: "button",
        name: "Submit",
        // Primary is the unique id; the rest of the chain is fallback-only.
        selectors: ["#submit", '[role="button"][aria-label="Submit"]', "button:nth-of-type(1)"],
      },
    ];
    const prompt = await captureSystemPrompt(nodes);

    expect(prompt).toContain('[0] button "Submit" selector="#submit"');
    // The fallback chain is never exposed to the model.
    expect(prompt).not.toContain('[role="button"][aria-label="Submit"]');
    expect(prompt).not.toContain("nth-of-type");
  });

  it("groups nodes under their landmark region header, ungrouped under the default", async () => {
    const nodes: AccessibilityNode[] = [
      {
        index: 0,
        role: "button",
        name: "Submit",
        selectors: ["#submit"],
        landmark: "form: Login",
      },
      { index: 1, role: "button", name: "Cancel", selectors: ["#cancel"] },
    ];
    const prompt = await captureSystemPrompt(nodes);

    // The region header is emitted, then the node beneath it — no per-line
    // landmark annotation (the header replaces it).
    expect(prompt).toContain("form: Login\n[0] button \"Submit\" selector=\"#submit\"");
    expect(prompt).not.toContain('selector="#submit" (form: Login)');
    // A node without a landmark falls under the default `page` group.
    expect(prompt).toContain('page\n[1] button "Cancel" selector="#cancel"');
  });

  it("disambiguates same-named nodes in different regions by their group", async () => {
    const nodes: AccessibilityNode[] = [
      {
        index: 0,
        role: "link",
        name: "Home",
        selectors: ["#nav-home"],
        landmark: "nav: Site navigation",
      },
      {
        index: 1,
        role: "link",
        name: "Home",
        selectors: ["#main-home"],
        landmark: "main",
      },
    ];
    const prompt = await captureSystemPrompt(nodes);

    // Each "Home" sits under its own region header.
    expect(prompt).toContain(
      'nav: Site navigation\n[0] link "Home" selector="#nav-home"',
    );
    expect(prompt).toContain('main\n[1] link "Home" selector="#main-home"');
  });

  it("builds the outline from config.nodes (one line per supplied node)", async () => {
    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Login", selectors: ["#login"] },
      { index: 1, role: "link", name: "Sign up", selectors: ["#signup"] },
    ];
    const prompt = await captureSystemPrompt(nodes);

    expect(prompt).toContain('[0] button "Login" selector="#login"');
    expect(prompt).toContain('[1] link "Sign up" selector="#signup"');
  });

  it("renders an empty <page_context> when nodes is empty", async () => {
    const prompt = await captureSystemPrompt([]);

    const open = '<page_context untrusted="true">';
    const close = "</page_context>";
    const block = prompt.slice(
      prompt.indexOf(open) + open.length,
      prompt.indexOf(close),
    );
    // No outline lines — the fenced block holds only whitespace.
    expect(block.trim()).toBe("");
  });
});

/**
 * Negative assertions ("no marker" / "no opens=") must scope here, not to the
 * whole prompt: the OPERATOR_RULES preamble contains the literal example
 * `opens=<value> [collapsed]`, so a whole-prompt `not.toContain` would be
 * unreliable (it can never be absent regardless of the rendered outline).
 */
function outlineBlock(prompt: string): string {
  const open = '<page_context untrusted="true">';
  const close = "</page_context>";
  return prompt.slice(prompt.indexOf(open) + open.length, prompt.indexOf(close));
}

describe("buildSystemPrompt disclosure markers", () => {
  it("renders opens=<value> and [collapsed] together for a closed popup trigger", async () => {
    const nodes: AccessibilityNode[] = [
      {
        index: 0,
        role: "button",
        name: "Menu",
        selectors: ["#m"],
        hasPopup: "menu",
        state: { expanded: false },
      },
    ];
    const prompt = await captureSystemPrompt(nodes);

    expect(prompt).toContain('[0] button "Menu" selector="#m" opens=menu [collapsed]');
  });

  it("renders [expanded] when an open popup trigger is expanded", async () => {
    const nodes: AccessibilityNode[] = [
      {
        index: 0,
        role: "button",
        name: "Menu",
        selectors: ["#m"],
        hasPopup: "menu",
        state: { expanded: true },
      },
    ];
    const block = outlineBlock(await captureSystemPrompt(nodes));

    expect(block).toContain("opens=menu [expanded]");
    expect(block).not.toContain("[collapsed]");
  });

  it("renders opens=<value> with no marker when the trigger has no aria-expanded", async () => {
    const nodes: AccessibilityNode[] = [
      { index: 0, role: "button", name: "Menu", selectors: ["#m"], hasPopup: "menu" },
    ];
    const block = outlineBlock(await captureSystemPrompt(nodes));

    expect(block).toContain("opens=menu");
    expect(block).not.toContain("[collapsed]");
    expect(block).not.toContain("[expanded]");
  });

  it("renders [collapsed] alone for an aria-expanded node with no popup", async () => {
    const nodes: AccessibilityNode[] = [
      {
        index: 0,
        role: "button",
        name: "Section",
        selectors: ["#s"],
        state: { expanded: false },
      },
    ];
    const block = outlineBlock(await captureSystemPrompt(nodes));

    expect(block).toContain("[collapsed]");
    expect(block).not.toContain("opens=");
  });

  it("steers the model to click closed disclosure triggers to surface their items", async () => {
    const prompt = await captureSystemPrompt([
      { index: 0, role: "button", name: "Menu", selectors: ["#m"] },
    ]);

    expect(prompt).toContain("opens=<value> [collapsed]");
    expect(prompt.toLowerCase()).toContain("click the trigger");
  });
});
