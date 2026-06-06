import { useState } from "preact/hooks";
import type { AgUiEvent } from "@plug-ai/shared";

/** Props the host (content script) wires up. The widget itself is logic-free. */
export interface WidgetProps {
  /** True when no API key is stored; shows the "paste key" prompt instead. */
  missingKey: boolean;
  /** Stream of AG-UI events to render in the run log. */
  events: AgUiEvent[];
  /** Called when the user submits a goal. */
  onSubmit: (goal: string) => void;
  /** Called when the user clicks the "paste key" prompt (opens options). */
  onOpenOptions: () => void;
}

/**
 * The Plug AI widget: a goal input, submit button, and a scrollable run log
 * rendering the AG-UI event stream. Pure presentation — all behavior arrives
 * via callbacks so the same component is reusable and testable.
 */
export function Widget(props: WidgetProps): preact.JSX.Element {
  const [goal, setGoal] = useState("");

  const submit = (e: Event): void => {
    e.preventDefault();
    const trimmed = goal.trim();
    if (!trimmed) return;
    props.onSubmit(trimmed);
    setGoal("");
  };

  if (props.missingKey) {
    return (
      <div style={PANEL_STYLE}>
        <p style={{ margin: 0 }}>No OpenRouter API key set.</p>
        <button type="button" style={BUTTON_STYLE} onClick={props.onOpenOptions}>
          Paste API key
        </button>
      </div>
    );
  }

  return (
    <div style={PANEL_STYLE}>
      <form onSubmit={submit} style={{ display: "flex", gap: "6px" }}>
        <input
          style={INPUT_STYLE}
          value={goal}
          placeholder="Tell Plug AI what to do…"
          onInput={(e) => setGoal((e.target as HTMLInputElement).value)}
        />
        <button type="submit" style={BUTTON_STYLE}>
          Run
        </button>
      </form>
      <ul style={LOG_STYLE}>
        {props.events.map((event, i) => (
          <li key={i} style={{ marginBottom: "2px" }}>
            {renderEvent(event)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One-line human-readable summary of an AG-UI event for the run log. */
function renderEvent(event: AgUiEvent): string {
  switch (event.type) {
    case "RUN_STARTED":
      return `▶ ${event.goal}`;
    case "TEXT_MESSAGE":
      return event.text;
    case "TOOL_CALL_PENDING":
      return `→ ${event.call.name}(${JSON.stringify(event.call.args)})`;
    case "TOOL_CALL_RESULT":
      return event.result.ok ? "✓ done" : `✗ ${event.result.error ?? "failed"}`;
    case "RUN_FINISHED":
      return "● Finished";
    case "RUN_ERROR":
      return `✗ Error: ${event.error}`;
  }
}

const PANEL_STYLE = {
  position: "fixed",
  bottom: "16px",
  right: "16px",
  width: "320px",
  padding: "12px",
  background: "#1e1e1e",
  color: "#eee",
  font: "13px/1.4 system-ui, sans-serif",
  borderRadius: "8px",
  boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
  zIndex: 2147483647,
} as const;

const INPUT_STYLE = {
  flex: "1",
  padding: "6px 8px",
  border: "1px solid #444",
  borderRadius: "4px",
  background: "#2a2a2a",
  color: "#eee",
} as const;

const BUTTON_STYLE = {
  padding: "6px 10px",
  border: "none",
  borderRadius: "4px",
  background: "#4f7cff",
  color: "#fff",
  cursor: "pointer",
} as const;

const LOG_STYLE = {
  listStyle: "none",
  margin: "10px 0 0",
  padding: "8px",
  maxHeight: "200px",
  overflowY: "auto",
  background: "#161616",
  borderRadius: "4px",
} as const;
