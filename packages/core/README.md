# @plug-ai/core

The AI engine: drives a natural-language goal to completion via an
[AI SDK](https://sdk.vercel.ai) `streamText` tool-use loop and emits
[AG-UI](https://github.com/ag-ui-protocol) events for the UI to render.

The engine is **transport-agnostic**: it takes an API key and an `execute`
delegate, and pushes events to an `onEvent` callback. The extension wires those
to a `chrome.runtime` port; tests wire them to spies.

## Engine

```ts
import { Engine, createDefaultRegistry } from "@plug-ai/core";

await new Engine().run(
  {
    goal: "click the first button",
    nodes,                       // AccessibilityNode[] (the page outline)
    registry: createDefaultRegistry(),
    execute: (call) => runToolAgainstDom(call), // Promise<ToolResult>
    apiKey,                      // OpenRouter key — supplied per run
    // optional: providerId, modelId, maxSteps, streamTextFn (test injection)
  },
  (event) => render(event),      // AG-UI EventSink
);
```

`run` emits this AG-UI sequence:

`RUN_STARTED` → (`TEXT_MESSAGE` | `TOOL_CALL_PENDING` → `TOOL_CALL_RESULT`)\* →
`RUN_FINISHED`, or `RUN_ERROR` on failure.

Tool execution is **not** performed by the engine. Each tool's `execute` emits
`TOOL_CALL_PENDING`, calls the caller-supplied `execute` delegate, then emits
`TOOL_CALL_RESULT`. This lets the DOM-touching work happen in the content
script while the engine runs in the background worker.

## Providers

OpenRouter only in v0.1 (the free default).

```ts
import { getModel, createOpenRouterProvider, DEFAULT_MODEL_ID } from "@plug-ai/core";

const model = getModel("openrouter", DEFAULT_MODEL_ID, apiKey);
```

The key is passed per call and never held module-global.

## Tool interface & registry

```ts
import { ToolRegistry, clickTool, type Tool } from "@plug-ai/core";

interface Tool {
  name: ToolName;          // "click" | "type"
  description: string;
  schema: z.ZodType;       // validates model-supplied args
  destructive?: boolean;   // gates the confirm flow (Phase 4)
  source: "builtin" | "sdk" | "mcp";
}
```

`ToolRegistry` de-duplicates by `name`, keeping the higher-priority source
(`builtin` > `sdk` > `mcp`) so a page-supplied tool can never shadow a built-in
one. `list()` returns tools ordered by source priority then name.
`createDefaultRegistry()` pre-loads the built-in `click` tool.
