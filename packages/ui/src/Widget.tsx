import { useState } from "preact/hooks";
import type { AgUiEvent, RunMode, ToolCall } from "@plug-ai/shared";

/** Props the host (content script) wires up. The widget itself is logic-free. */
export interface WidgetProps {
  /** True when no API key is stored; shows the "paste key" prompt instead. */
  missingKey: boolean;
  /** Stream of AG-UI events to render in the run log. */
  events: AgUiEvent[];
  /** Current autonomy level. */
  mode: RunMode;
  /** Called when the user submits a goal. */
  onSubmit: (goal: string) => void;
  /** Called when the user clicks the "paste key" prompt (opens options). */
  onOpenOptions: () => void;
  /** Called when the user approves a gated tool call. */
  onApprove: (id: string) => void;
  /** Called when the user rejects a gated tool call. */
  onReject: (id: string) => void;
  /** Called when the user switches Manual/Auto mode. */
  onModeChange: (mode: RunMode) => void;
}

/** A tool call awaiting the user's verdict, with its destructive flag. */
interface PendingCall {
  call: ToolCall;
  destructive: boolean;
}

/**
 * The Plug AI widget: a Manual/Auto toggle, a goal input, a scrollable run log,
 * and the approval surface — action cards (Manual) or a confirm modal
 * (destructive call in Auto). Pure presentation: all behavior arrives via
 * callbacks so the same component is reusable and testable.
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

  const pending = collectPending(props.events);
  const modal = pending.find((p) => p.destructive);

  return (
    <div style={PANEL_STYLE}>
      <ModeToggle mode={props.mode} onModeChange={props.onModeChange} />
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
        {props.events.map((event, i) =>
          event.type === "TOOL_CAPABILITY_WARNING" ? (
            <li key={i} style={WARNING_CARD_STYLE}>
              {event.message}
            </li>
          ) : (
            <li key={i} style={{ marginBottom: "2px" }}>
              {renderEvent(event)}
            </li>
          ),
        )}
      </ul>
      {pending.map((p) => (
        <ActionCard
          key={p.call.id}
          pending={p}
          onApprove={props.onApprove}
          onReject={props.onReject}
        />
      ))}
      {modal && (
        <ConfirmModal
          pending={modal}
          onApprove={props.onApprove}
          onReject={props.onReject}
        />
      )}
    </div>
  );
}

/** Manual/Auto segmented toggle. */
function ModeToggle(props: {
  mode: RunMode;
  onModeChange: (mode: RunMode) => void;
}): preact.JSX.Element {
  return (
    <div role="group" aria-label="Run mode" style={TOGGLE_STYLE}>
      {(["manual", "auto"] as const).map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={props.mode === m}
          style={props.mode === m ? TOGGLE_ON_STYLE : TOGGLE_OFF_STYLE}
          onClick={() => props.onModeChange(m)}
        >
          {m === "manual" ? "Manual" : "Auto"}
        </button>
      ))}
    </div>
  );
}

/** A candidate action card with Approve/Reject (Manual-mode gate). */
function ActionCard(props: {
  pending: PendingCall;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
}): preact.JSX.Element {
  const { call } = props.pending;
  return (
    <div style={CARD_STYLE}>
      <span>{describeCall(call)}</span>
      <div style={{ display: "flex", gap: "6px", marginTop: "6px" }}>
        <button type="button" style={BUTTON_STYLE} onClick={() => props.onApprove(call.id)}>
          Approve
        </button>
        <button type="button" style={REJECT_STYLE} onClick={() => props.onReject(call.id)}>
          Reject
        </button>
      </div>
    </div>
  );
}

/** Blocking confirm modal for a destructive call in Auto mode. */
function ConfirmModal(props: {
  pending: PendingCall;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
}): preact.JSX.Element {
  const { call } = props.pending;
  return (
    <div style={MODAL_OVERLAY_STYLE} role="dialog" aria-modal="true">
      <div style={MODAL_STYLE}>
        <p style={{ margin: "0 0 8px" }}>Confirm destructive action</p>
        <span style={{ fontSize: "12px" }}>{describeCall(call)}</span>
        <div style={{ display: "flex", gap: "6px", marginTop: "10px" }}>
          <button type="button" style={BUTTON_STYLE} onClick={() => props.onApprove(call.id)}>
            Confirm
          </button>
          <button type="button" style={REJECT_STYLE} onClick={() => props.onReject(call.id)}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Derive the tool calls still awaiting a verdict: every `TOOL_CALL_PENDING`
 * not yet resolved by a confirm, reject, or result for the same call id.
 */
function collectPending(events: AgUiEvent[]): PendingCall[] {
  const pending = new Map<string, PendingCall>();
  for (const event of events) {
    if (event.type === "TOOL_CALL_PENDING") {
      pending.set(event.call.id, {
        call: event.call,
        destructive: event.destructive,
      });
    } else if (
      event.type === "TOOL_CALL_CONFIRMED" ||
      event.type === "TOOL_CALL_REJECTED" ||
      event.type === "TOOL_CALL_RESULT"
    ) {
      pending.delete(resolvedId(event));
    }
  }
  return [...pending.values()];
}

/** The call id a confirm/reject/result event resolves. */
function resolvedId(
  event: Extract<
    AgUiEvent,
    { type: "TOOL_CALL_CONFIRMED" | "TOOL_CALL_REJECTED" | "TOOL_CALL_RESULT" }
  >,
): string {
  return event.type === "TOOL_CALL_CONFIRMED" ? event.call.id : event.id;
}

/** Human-readable one-line summary of a tool call. */
function describeCall(call: ToolCall): string {
  return `${call.name}(${JSON.stringify(call.args)})`;
}

/** One-line human-readable summary of an AG-UI event for the run log. */
function renderEvent(event: AgUiEvent): string {
  switch (event.type) {
    case "RUN_STARTED":
      return `▶ ${event.goal}`;
    case "TEXT_MESSAGE":
      return event.text;
    case "TOOL_CALL_PENDING":
      return `… awaiting approval: ${describeCall(event.call)}`;
    case "TOOL_CALL_CONFIRMED":
      return `→ ${describeCall(event.call)}`;
    case "TOOL_CALL_REJECTED":
      return "✗ rejected";
    case "TOOL_CALL_RESULT":
      return event.result.ok ? "✓ done" : `✗ ${event.result.error ?? "failed"}`;
    case "TOOL_CAPABILITY_WARNING":
      // Rendered as a distinct yellow card above; this keeps the switch total.
      return `⚠ ${event.message}`;
    case "RUN_FINISHED":
      return event.status === "cancelled" ? "● Cancelled" : "● Finished";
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

const REJECT_STYLE = {
  ...BUTTON_STYLE,
  background: "#444",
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

const TOGGLE_STYLE = {
  display: "flex",
  gap: "2px",
  marginBottom: "8px",
  padding: "2px",
  background: "#2a2a2a",
  borderRadius: "6px",
} as const;

const TOGGLE_ON_STYLE = {
  flex: "1",
  padding: "4px 8px",
  border: "none",
  borderRadius: "4px",
  background: "#4f7cff",
  color: "#fff",
  cursor: "pointer",
} as const;

const TOGGLE_OFF_STYLE = {
  ...TOGGLE_ON_STYLE,
  background: "transparent",
  color: "#aaa",
} as const;

const CARD_STYLE = {
  marginTop: "8px",
  padding: "8px",
  background: "#252525",
  border: "1px solid #4f7cff",
  borderRadius: "6px",
} as const;

const WARNING_CARD_STYLE = {
  margin: "4px 0",
  padding: "8px",
  background: "#3a2f00",
  border: "1px solid #d4a017",
  borderRadius: "6px",
  color: "#ffd966",
} as const;

const MODAL_OVERLAY_STYLE = {
  position: "fixed",
  inset: "0",
  background: "rgba(0,0,0,0.6)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 2147483647,
} as const;

const MODAL_STYLE = {
  width: "280px",
  padding: "16px",
  background: "#1e1e1e",
  border: "1px solid #c0392b",
  borderRadius: "8px",
  color: "#eee",
} as const;
