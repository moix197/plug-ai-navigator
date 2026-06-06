import {
  createOpenRouter,
  type OpenRouterProvider,
} from "@openrouter/ai-sdk-provider";
import type { LanguageModel } from "ai";

/** Provider ids supported in v0.1. OpenRouter only — the free default. */
export type ProviderId = "openrouter";

/** Default model: a free, tool-capable OpenRouter model. */
export const DEFAULT_MODEL_ID = "openai/gpt-oss-120b:free";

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
 * Resolve a concrete `LanguageModel` for the given provider/model/key.
 * v0.1 only knows OpenRouter; unknown providers fail loudly.
 */
export function getModel(
  providerId: ProviderId,
  modelId: string,
  apiKey: string,
): LanguageModel {
  if (providerId !== "openrouter") {
    throw new Error(`Unsupported provider: ${providerId}`);
  }
  return createOpenRouterProvider(apiKey).chat(modelId);
}
