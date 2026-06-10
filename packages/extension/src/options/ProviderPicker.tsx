import { h } from "preact";
import type { ProviderId } from "@plug-ai/shared";

interface ProviderPickerProps {
  value: ProviderId;
  onChange: (provider: ProviderId) => void;
}

const PROVIDER_LABELS: Record<ProviderId, string> = {
  openrouter: "OpenRouter",
  gemini: "Gemini",
  ollama: "Ollama (local)",
};

const PROVIDERS: ProviderId[] = ["openrouter", "gemini", "ollama"];

export function ProviderPicker({ value, onChange }: ProviderPickerProps): preact.JSX.Element {
  return (
    <div style={FIELD_STYLE}>
      <label htmlFor="provider-select" style={LABEL_STYLE}>
        Provider
      </label>
      <select
        id="provider-select"
        value={value}
        style={SELECT_STYLE}
        onChange={(e) => onChange((e.target as HTMLSelectElement).value as ProviderId)}
      >
        {PROVIDERS.map((p) => (
          <option key={p} value={p}>
            {PROVIDER_LABELS[p]}
          </option>
        ))}
      </select>
    </div>
  );
}

const FIELD_STYLE = { marginBottom: "16px" } as const;

const LABEL_STYLE = {
  display: "block",
  marginBottom: "4px",
  fontWeight: "600",
} as const;

const SELECT_STYLE = {
  width: "100%",
  padding: "8px",
  boxSizing: "border-box",
  borderRadius: "4px",
  border: "1px solid #ccc",
} as const;
