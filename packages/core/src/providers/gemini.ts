import {
  createGoogleGenerativeAI,
  type GoogleGenerativeAIProvider,
} from "@ai-sdk/google";
import type { LanguageModel } from "ai";

/**
 * Build a Google Generative AI provider bound to a user API key.
 *
 * The key is supplied per-call (never module-global) so the worker can read it
 * from storage at run time and keep it out of any shared scope.
 */
export function createGeminiProvider(apiKey: string): GoogleGenerativeAIProvider {
  return createGoogleGenerativeAI({ apiKey });
}

/**
 * Resolve a concrete `LanguageModel` for the given Gemini model ID.
 */
export function getGeminiModel(apiKey: string, modelId: string): LanguageModel {
  return createGeminiProvider(apiKey).chat(modelId);
}
