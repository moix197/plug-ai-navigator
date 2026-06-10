import { h } from "preact";
import { useState } from "preact/hooks";
import type { ProviderId } from "@plug-ai/shared";
import type { ModelInfo } from "./modelFetch.js";

type FetchState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; models: ModelInfo[] }
  | { status: "error"; message: string; isOllama: boolean };

interface ModelPickerProps {
  provider: ProviderId;
  modelId: string;
  fetchState: FetchState;
  onModelChange: (modelId: string) => void;
}

/**
 * Async model dropdown. Shows a loading state while fetching, an error notice
 * with free-text fallback on failure, and a capability warning badge when the
 * selected model does not declare tool support.
 *
 * If the fetch succeeds but returns zero models the component falls back to
 * the free-text input so the user can still type a model id.
 */
export function ModelPicker({
  provider,
  modelId,
  fetchState,
  onModelChange,
}: ModelPickerProps): preact.JSX.Element {
  const [freeText, setFreeText] = useState(modelId);

  const handleFreeText = (v: string): void => {
    setFreeText(v);
    onModelChange(v);
  };

  const handleSelect = (e: Event): void => {
    onModelChange((e.target as HTMLSelectElement).value);
  };

  if (fetchState.status === "loading") {
    return (
      <div style={FIELD_STYLE}>
        <label style={LABEL_STYLE}>Model</label>
        <div style={LOADING_STYLE} aria-live="polite" aria-busy="true">
          Loading models…
        </div>
      </div>
    );
  }

  if (fetchState.status === "error") {
    const errorMsg = fetchState.isOllama
      ? `Cannot reach Ollama. Make sure Ollama is running and started with OLLAMA_ORIGINS=chrome-extension://* so the extension can connect. (${fetchState.message})`
      : `Could not load model list: ${fetchState.message}`;
    return (
      <div style={FIELD_STYLE}>
        <label htmlFor="model-free-text" style={LABEL_STYLE}>
          Model
        </label>
        <p role="alert" style={ERROR_STYLE}>
          {errorMsg}
        </p>
        <input
          id="model-free-text"
          type="text"
          value={freeText}
          placeholder="Type a model id…"
          style={INPUT_STYLE}
          onInput={(e) => handleFreeText((e.target as HTMLInputElement).value)}
          aria-describedby="model-free-text-hint"
        />
        <p id="model-free-text-hint" style={HINT_STYLE}>
          Enter the model id manually.
        </p>
      </div>
    );
  }

  const models = fetchState.status === "ok" ? fetchState.models : [];

  // Empty model list or idle — fall back to free-text.
  if (fetchState.status === "idle" || models.length === 0) {
    return (
      <div style={FIELD_STYLE}>
        <label htmlFor="model-free-text" style={LABEL_STYLE}>
          Model
        </label>
        {fetchState.status === "ok" && models.length === 0 && (
          <p style={HINT_STYLE}>No models found. Enter a model id manually.</p>
        )}
        <input
          id="model-free-text"
          type="text"
          value={freeText}
          placeholder={placeholderForProvider(provider)}
          style={INPUT_STYLE}
          onInput={(e) => handleFreeText((e.target as HTMLInputElement).value)}
        />
      </div>
    );
  }

  // Fetch ok, non-empty list.
  const selected = models.find((m) => m.id === modelId);
  const toolWarning =
    selected !== undefined && !selected.supportsTools
      ? "This model may not support tool calling — runs may fail."
      : null;

  return (
    <div style={FIELD_STYLE}>
      <label htmlFor="model-select" style={LABEL_STYLE}>
        Model
      </label>
      <select
        id="model-select"
        value={modelId}
        style={SELECT_STYLE}
        onChange={handleSelect}
      >
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label ?? m.id}
          </option>
        ))}
      </select>
      {toolWarning && (
        <p role="alert" style={WARNING_STYLE}>
          {toolWarning}
        </p>
      )}
    </div>
  );
}

function placeholderForProvider(provider: ProviderId): string {
  switch (provider) {
    case "openrouter":
      return "openai/gpt-oss-120b:free";
    case "gemini":
      return "gemini-2.0-flash";
    case "ollama":
      return "llama3.2";
  }
}

export type { FetchState };

const FIELD_STYLE = { marginBottom: "16px" } as const;

const LABEL_STYLE = {
  display: "block",
  marginBottom: "4px",
  fontWeight: "600",
} as const;

const INPUT_STYLE = {
  width: "100%",
  padding: "8px",
  boxSizing: "border-box",
  borderRadius: "4px",
  border: "1px solid #ccc",
} as const;

const SELECT_STYLE = {
  width: "100%",
  padding: "8px",
  boxSizing: "border-box",
  borderRadius: "4px",
  border: "1px solid #ccc",
} as const;

const LOADING_STYLE = {
  padding: "8px",
  color: "#666",
  fontStyle: "italic",
} as const;

const ERROR_STYLE = {
  margin: "0 0 8px",
  padding: "8px",
  background: "#fff3cd",
  border: "1px solid #ffc107",
  borderRadius: "4px",
  fontSize: "12px",
  color: "#664d03",
} as const;

const WARNING_STYLE = {
  margin: "6px 0 0",
  padding: "6px 8px",
  background: "#fff3cd",
  border: "1px solid #ffc107",
  borderRadius: "4px",
  fontSize: "12px",
  color: "#664d03",
} as const;

const HINT_STYLE = {
  margin: "4px 0 0",
  fontSize: "12px",
  color: "#666",
} as const;
