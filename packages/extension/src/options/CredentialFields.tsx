import { h } from "preact";
import type { ProviderId } from "@plug-ai/shared";

interface CredentialFieldsProps {
  provider: ProviderId;
  apiKey: string;
  baseURL: string;
  onApiKeyChange: (value: string) => void;
  onBaseURLChange: (value: string) => void;
}

/**
 * Conditional credential inputs: API key for OpenRouter/Gemini, base URL for
 * Ollama (with a CORS setup note).
 */
export function CredentialFields({
  provider,
  apiKey,
  baseURL,
  onApiKeyChange,
  onBaseURLChange,
}: CredentialFieldsProps): preact.JSX.Element {
  if (provider === "ollama") {
    return (
      <div style={FIELD_STYLE}>
        <label htmlFor="ollama-base-url" style={LABEL_STYLE}>
          Ollama base URL
        </label>
        <input
          id="ollama-base-url"
          type="url"
          value={baseURL}
          placeholder="http://localhost:11434"
          autocomplete="off"
          style={INPUT_STYLE}
          onInput={(e) => onBaseURLChange((e.target as HTMLInputElement).value)}
          aria-describedby="ollama-cors-hint"
        />
        <p id="ollama-cors-hint" style={HINT_STYLE}>
          Ollama must allow the extension to connect. Start Ollama with{" "}
          <code>OLLAMA_ORIGINS=chrome-extension://*</code> (or set that
          environment variable before starting the server) so the browser
          extension can reach the local API.
        </p>
      </div>
    );
  }

  const isGemini = provider === "gemini";
  const labelText = isGemini ? "Gemini API key" : "OpenRouter API key";
  const placeholder = isGemini ? "AIza..." : "sk-or-...";
  const hintId = isGemini ? "gemini-key-hint" : "openrouter-key-hint";
  const hintText = isGemini
    ? "Your Google AI Studio API key. Free tier available."
    : "Your OpenRouter key. Free models still require authentication.";
  const hintLink = isGemini
    ? { href: "https://aistudio.google.com/app/apikey", text: "Get a Gemini key" }
    : { href: "https://openrouter.ai/keys", text: "Get a free OpenRouter key" };

  return (
    <div style={FIELD_STYLE}>
      <label htmlFor="api-key-input" style={LABEL_STYLE}>
        {labelText}
      </label>
      <input
        id="api-key-input"
        type="password"
        value={apiKey}
        placeholder={placeholder}
        autocomplete="off"
        style={INPUT_STYLE}
        onInput={(e) => onApiKeyChange((e.target as HTMLInputElement).value)}
        aria-describedby={hintId}
      />
      <p id={hintId} style={HINT_STYLE}>
        {hintText}{" "}
        <a href={hintLink.href} target="_blank" rel="noopener" style={{ color: "inherit" }}>
          {hintLink.text}
        </a>
        .
      </p>
    </div>
  );
}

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

const HINT_STYLE = {
  margin: "4px 0 0",
  fontSize: "12px",
  color: "#666",
} as const;
