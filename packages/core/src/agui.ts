import type { AgUiEvent, ToolCall, ToolResult } from "@plug-ai/shared";

/**
 * Helper constructors for AG-UI events.
 *
 * Centralizing construction keeps the Engine free of inline object literals and
 * gives every emitter one obvious place to produce a well-typed event.
 */
export const agui = {
  runStarted: (goal: string): AgUiEvent => ({ type: "RUN_STARTED", goal }),
  textMessage: (text: string): AgUiEvent => ({ type: "TEXT_MESSAGE", text }),
  toolCallPending: (call: ToolCall): AgUiEvent => ({
    type: "TOOL_CALL_PENDING",
    call,
  }),
  toolCallResult: (id: string, result: ToolResult): AgUiEvent => ({
    type: "TOOL_CALL_RESULT",
    id,
    result,
  }),
  runFinished: (): AgUiEvent => ({ type: "RUN_FINISHED" }),
  runError: (error: string): AgUiEvent => ({ type: "RUN_ERROR", error }),
};

export type { AgUiEvent };
