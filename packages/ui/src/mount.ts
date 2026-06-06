import { render, h } from "preact";
import { signal, type Signal } from "@preact/signals";
import type { AgUiEvent, RunMode } from "@plug-ai/shared";
import { Widget } from "./Widget.js";

/** Imperative handle the content script uses to drive a mounted widget. */
export interface WidgetHandle {
  /** Append an AG-UI event to the run log. */
  pushEvent: (event: AgUiEvent) => void;
  /** Reflect whether an API key is currently stored. */
  setMissingKey: (missing: boolean) => void;
  /** Remove the widget and tear down its shadow host. */
  unmount: () => void;
}

/** Callbacks the host wires to its port/storage logic. */
export interface MountOptions {
  onSubmit: (goal: string, mode: RunMode) => void;
  onOpenOptions: () => void;
  /** User approved a gated tool call. */
  onApprove: (id: string) => void;
  /** User rejected a gated tool call. */
  onReject: (id: string) => void;
  /** User switched Manual/Auto mode; host persists it for the page session. */
  onModeChange: (mode: RunMode) => void;
  missingKey?: boolean;
  /** Initial mode, restored from the page session on re-open. */
  mode?: RunMode;
}

/**
 * Mount the widget inside a freshly created closed shadow root.
 *
 * A closed shadow root keeps the widget's DOM out of the page's reach (and the
 * page's scripts out of the widget). Returns a handle for pushing events and
 * unmounting; the API key never flows through here.
 */
export function mountWidget(options: MountOptions): WidgetHandle {
  const host = document.createElement("div");
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: "closed" });

  const events: Signal<AgUiEvent[]> = signal([]);
  const missingKey: Signal<boolean> = signal(options.missingKey ?? false);
  const mode: Signal<RunMode> = signal(options.mode ?? "manual");

  const setMode = (next: RunMode): void => {
    mode.value = next;
    options.onModeChange(next);
    renderWidget();
  };

  const renderWidget = (): void => {
    render(
      h(Widget, {
        missingKey: missingKey.value,
        events: events.value,
        mode: mode.value,
        onSubmit: (goal) => options.onSubmit(goal, mode.value),
        onOpenOptions: options.onOpenOptions,
        onApprove: options.onApprove,
        onReject: options.onReject,
        onModeChange: setMode,
      }),
      shadow,
    );
  };
  renderWidget();

  return {
    pushEvent: (event) => {
      events.value = [...events.value, event];
      renderWidget();
    },
    setMissingKey: (missing) => {
      missingKey.value = missing;
      renderWidget();
    },
    unmount: () => {
      render(null, shadow);
      host.remove();
    },
  };
}
