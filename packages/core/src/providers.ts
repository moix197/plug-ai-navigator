import {
  createOpenRouter,
  type OpenRouterProvider,
} from "@openrouter/ai-sdk-provider";
import type { LanguageModel } from "ai";
import type { ProviderId } from "@plug-ai/shared";
import { getGeminiModel } from "./providers/gemini.js";
import { getOllamaModel, OLLAMA_DEFAULT_BASE_URL } from "./providers/ollama.js";

export type { ProviderId };
export { OLLAMA_DEFAULT_BASE_URL };

/** Default model: a free, tool-capable OpenRouter model. */
export const DEFAULT_MODEL_ID = "openai/gpt-oss-120b:free";

/** Default Gemini model: tool-capable, low-cost. */
export const GEMINI_DEFAULT_MODEL = "gemini-1.5-flash";

/**
 * Per-provider credential types.
 *
 * - openrouter: API key string
 * - gemini: API key string
 * - ollama: base URL string (e.g. "http://localhost:11434/v1"); no API key
 */
export type ProviderCredentials =
  | { provider: "openrouter"; apiKey: string }
  | { provider: "gemini"; apiKey: string }
  | { provider: "ollama"; baseURL: string };

/**
 * Build an OpenRouter provider bound to a user API key.
 *
 * The key is supplied per-call (never module-global) so the worker can read it
 * from storage at run time and keep it out of any shared scope.
 */
export function createOpenRouterProvider(apiKey: string): OpenRouterProvider {
  return createOpenRouter({ apiKey });
}

/**
 * Resolve a concrete `LanguageModel` for the given provider/model/credential.
 *
 * The `credential` parameter carries the provider-specific secret:
 * - openrouter / gemini: the user's API key
 * - ollama: the base URL (e.g. `http://localhost:11434/v1`); no API key needed
 *
 * OpenRouter: fully implemented.
 * Gemini: fully implemented via @ai-sdk/google.
 * Ollama: fully implemented via @ai-sdk/openai (OpenAI-compatible endpoint).
 */
export function getModel(
  providerId: ProviderId,
  modelId: string,
  credential: string,
): LanguageModel {
  if (providerId === "openrouter") {
    return createOpenRouterProvider(credential).chat(modelId);
  }
  if (providerId === "gemini") {
    return getGeminiModel(credential, modelId);
  }
  if (providerId === "ollama") {
    return getOllamaModel(credential, modelId);
  }
  // Exhaustive guard — TypeScript ensures this is unreachable.
  const _exhaustive: never = providerId;
  throw new Error(`Unsupported provider: ${_exhaustive}`);
}
