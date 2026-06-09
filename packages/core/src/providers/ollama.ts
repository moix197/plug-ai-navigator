import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";

/** Default base URL for a locally-running Ollama instance. */
export const OLLAMA_DEFAULT_BASE_URL = "http://localhost:11434/v1";

/**
 * Build an OpenAI-compatible provider pointed at a local Ollama endpoint.
 *
 * The API key is fixed to the string "ollama" because Ollama does not
 * authenticate via API key; the value is required by the SDK but ignored by
 * the server.
 */
export function createOllamaProvider(baseURL: string) {
  return createOpenAI({ baseURL, apiKey: "ollama" });
}

/**
 * Resolve a concrete `LanguageModel` for the given Ollama model ID.
 */
export function getOllamaModel(baseURL: string, modelId: string): LanguageModel {
  return createOllamaProvider(baseURL).chat(modelId);
}
