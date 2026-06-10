import { h } from "preact";
import { useState, useEffect, useCallback } from "preact/hooks";
import type { ProviderId, ProviderConfig } from "@plug-ai/shared";
import { ProviderPicker } from "./ProviderPicker.js";
import { CredentialFields } from "./CredentialFields.js";
import { ModelPicker, type FetchState } from "./ModelPicker.js";
import { fetchModels } from "./modelFetch.js";

/** Storage key matching the background worker's PROVIDER_CONFIG_KEY. */
const PROVIDER_CONFIG_KEY = "provider_config";

/**
 * Root options page component. Reads/writes ProviderConfig via
 * chrome.storage.sync using the same key the background worker reads.
 */
export function OptionsApp(): preact.JSX.Element {
  // Provider selection
  const [providerId, setProviderId] = useState<ProviderId>("openrouter");

  // Per-provider credential state (preserved across provider switches)
  const [openrouterKey, setOpenrouterKey] = useState("");
  const [geminiKey, setGeminiKey] = useState("");
  const [ollamaBaseURL, setOllamaBaseURL] = useState("http://localhost:11434");

  // Per-provider model id state
  const [openrouterModel, setOpenrouterModel] = useState("");
  const [geminiModel, setGeminiModel] = useState("");
  const [ollamaModel, setOllamaModel] = useState("");

  // Model list fetch state
  const [fetchState, setFetchState] = useState<FetchState>({ status: "idle" });

  // Save status feedback
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "error">("idle");

  // Load existing config on mount.
  useEffect(() => {
    void (async () => {
      const stored = await chrome.storage.sync.get(PROVIDER_CONFIG_KEY);
      const config = stored[PROVIDER_CONFIG_KEY] as ProviderConfig | undefined;
      if (!config) return;
      setProviderId(config.providerId);
      if (config.perProvider.openrouter) {
        setOpenrouterKey(config.perProvider.openrouter.apiKey);
        setOpenrouterModel(config.perProvider.openrouter.modelId ?? "");
      }
      if (config.perProvider.gemini) {
        setGeminiKey(config.perProvider.gemini.apiKey);
        setGeminiModel(config.perProvider.gemini.modelId ?? "");
      }
      if (config.perProvider.ollama) {
        setOllamaBaseURL(config.perProvider.ollama.baseURL);
        setOllamaModel(config.perProvider.ollama.modelId ?? "");
      }
    })();
  }, []);

  // Trigger model fetch whenever provider or credentials change.
  const triggerFetch = useCallback(
    (provider: ProviderId, apiKey: string, baseURL: string): void => {
      setFetchState({ status: "loading" });
      fetchModels(provider, { apiKey, baseURL })
        .then((models) => setFetchState({ status: "ok", models }))
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          setFetchState({ status: "error", message, isOllama: provider === "ollama" });
        });
    },
    [],
  );

  // Re-fetch when provider changes; reset model selection.
  const handleProviderChange = (p: ProviderId): void => {
    setProviderId(p);
    setFetchState({ status: "idle" });
    // Kick off a fetch with whatever credentials are already set for this provider.
    const apiKey = p === "openrouter" ? openrouterKey : p === "gemini" ? geminiKey : "";
    const baseURL = p === "ollama" ? ollamaBaseURL : "";
    triggerFetch(p, apiKey, baseURL);
  };

  // API key change for current provider: re-fetch models.
  const handleApiKeyChange = (value: string): void => {
    if (providerId === "openrouter") {
      setOpenrouterKey(value);
      triggerFetch(providerId, value, "");
    } else if (providerId === "gemini") {
      setGeminiKey(value);
      triggerFetch(providerId, value, "");
    }
  };

  // Base URL change for Ollama: re-fetch models.
  const handleBaseURLChange = (value: string): void => {
    setOllamaBaseURL(value);
    triggerFetch(providerId, "", value);
  };

  const currentModelId =
    providerId === "openrouter"
      ? openrouterModel
      : providerId === "gemini"
        ? geminiModel
        : ollamaModel;

  const handleModelChange = (modelId: string): void => {
    if (providerId === "openrouter") setOpenrouterModel(modelId);
    else if (providerId === "gemini") setGeminiModel(modelId);
    else setOllamaModel(modelId);
  };

  const handleSave = async (e: Event): Promise<void> => {
    e.preventDefault();
    const perProvider: ProviderConfig["perProvider"] = {};
    if (openrouterKey) {
      perProvider.openrouter = {
        apiKey: openrouterKey,
        ...(openrouterModel ? { modelId: openrouterModel } : {}),
      };
    }
    if (geminiKey) {
      perProvider.gemini = {
        apiKey: geminiKey,
        ...(geminiModel ? { modelId: geminiModel } : {}),
      };
    }
    if (ollamaBaseURL) {
      perProvider.ollama = {
        baseURL: ollamaBaseURL,
        ...(ollamaModel ? { modelId: ollamaModel } : {}),
      };
    }
    const config: ProviderConfig = {
      providerId,
      perProvider,
    };
    try {
      await chrome.storage.sync.set({ [PROVIDER_CONFIG_KEY]: config });
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2000);
    } catch {
      setSaveStatus("error");
    }
  };

  return (
    <div style={PAGE_STYLE}>
      <h1 style={HEADING_STYLE}>Plug AI — Options</h1>
      <form onSubmit={(e) => void handleSave(e)}>
        <ProviderPicker value={providerId} onChange={handleProviderChange} />
        <CredentialFields
          provider={providerId}
          apiKey={providerId === "gemini" ? geminiKey : openrouterKey}
          baseURL={ollamaBaseURL}
          onApiKeyChange={handleApiKeyChange}
          onBaseURLChange={handleBaseURLChange}
        />
        <ModelPicker
          provider={providerId}
          modelId={currentModelId}
          fetchState={fetchState}
          onModelChange={handleModelChange}
        />
        <div style={SAVE_ROW_STYLE}>
          <button type="submit" style={BUTTON_STYLE}>
            Save
          </button>
          {saveStatus === "saved" && <span style={SUCCESS_STYLE}>Saved.</span>}
          {saveStatus === "error" && (
            <span style={ERROR_INLINE_STYLE}>Could not save. Try again.</span>
          )}
        </div>
      </form>
    </div>
  );
}

const PAGE_STYLE = {
  font: "14px/1.5 system-ui, sans-serif",
  maxWidth: "480px",
  margin: "40px auto",
  padding: "0 16px",
} as const;

const HEADING_STYLE = {
  marginBottom: "24px",
} as const;

const SAVE_ROW_STYLE = {
  display: "flex",
  alignItems: "center",
  gap: "12px",
} as const;

const BUTTON_STYLE = {
  padding: "8px 16px",
  background: "#4f7cff",
  color: "#fff",
  border: "none",
  borderRadius: "4px",
  cursor: "pointer",
} as const;

const SUCCESS_STYLE = {
  color: "#217a3c",
  fontWeight: "600",
} as const;

const ERROR_INLINE_STYLE = {
  color: "#c0392b",
} as const;
