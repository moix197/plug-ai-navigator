/**
 * Per-provider model-list fetchers. Each returns normalized ModelInfo[].
 * On fetch failure the caller receives a rejected promise and must show the
 * free-text fallback in the UI.
 */

import type { ProviderId } from "@plug-ai/shared";

export interface ModelInfo {
  id: string;
  supportsTools: boolean;
  label?: string;
}

/** Credential bags passed in from OptionsApp signals. */
export interface FetchCredentials {
  apiKey?: string;
  baseURL?: string;
}

/**
 * Fetch the model list for the given provider.
 * Throws (rejects) on network failure or non-OK HTTP status so the caller
 * can detect failure and show the free-text fallback.
 */
export async function fetchModels(
  provider: ProviderId,
  credentials: FetchCredentials,
): Promise<ModelInfo[]> {
  switch (provider) {
    case "openrouter":
      return fetchOpenRouterModels(credentials.apiKey ?? "");
    case "gemini":
      return fetchGeminiModels(credentials.apiKey ?? "");
    case "ollama":
      return fetchOllamaModels(credentials.baseURL ?? "http://localhost:11434");
  }
}

// ---------------------------------------------------------------------------
// Per-provider fetchers
// ---------------------------------------------------------------------------

interface OpenRouterModel {
  id: string;
  name?: string;
  supported_parameters?: string[];
}

async function fetchOpenRouterModels(apiKey: string): Promise<ModelInfo[]> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

  const res = await fetch("https://openrouter.ai/api/v1/models", { headers });
  if (!res.ok) throw new Error(`OpenRouter models: HTTP ${res.status}`);

  const json = (await res.json()) as { data?: OpenRouterModel[] };
  const models = json.data ?? [];
  return normalizeOpenRouterModels(models);
}

export function normalizeOpenRouterModels(models: OpenRouterModel[]): ModelInfo[] {
  return models.map((m) => ({
    id: m.id,
    ...(m.name ? { label: m.name } : {}),
    supportsTools:
      Array.isArray(m.supported_parameters) &&
      m.supported_parameters.includes("tools"),
  }));
}

interface GeminiModel {
  name: string;
  displayName?: string;
  supportedGenerationMethods?: string[];
}

async function fetchGeminiModels(apiKey: string): Promise<ModelInfo[]> {
  if (!apiKey) return [];
  const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Gemini models: HTTP ${res.status}`);

  const json = (await res.json()) as { models?: GeminiModel[] };
  const models = json.models ?? [];
  return normalizeGeminiModels(models);
}

export function normalizeGeminiModels(models: GeminiModel[]): ModelInfo[] {
  return models.map((m) => {
    // Strip "models/" prefix to get a bare id usable as modelId.
    const id = m.name.startsWith("models/") ? m.name.slice("models/".length) : m.name;
    const methods = m.supportedGenerationMethods ?? [];
    // Gemini models that support function calling declare "generateContent";
    // treat as tool-capable when any function-call-compatible method present.
    const supportsTools =
      methods.includes("generateContent") && !id.includes("embedding");
    return {
      id,
      ...(m.displayName ? { label: m.displayName } : {}),
      supportsTools,
    };
  });
}

interface OllamaTag {
  name: string;
}

async function fetchOllamaModels(baseURL: string): Promise<ModelInfo[]> {
  const url = `${baseURL.replace(/\/$/, "")}/api/tags`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Ollama tags: HTTP ${res.status}`);

  const json = (await res.json()) as { models?: OllamaTag[] };
  const models = json.models ?? [];
  return normalizeOllamaModels(models);
}

export function normalizeOllamaModels(models: OllamaTag[]): ModelInfo[] {
  return models.map((m) => ({
    id: m.name,
    // Ollama does not expose a tool-support flag per model; assume capable
    // for models with "tool" in the name, otherwise unknown → warn.
    supportsTools: m.name.toLowerCase().includes("tool"),
  }));
}
