import {
  createOpenRouter,
  type OpenRouterProvider,
} from "@openrouter/ai-sdk-provider";
import type { LanguageModel } from "ai";
import type { ProviderId } from "@plug-ai/shared";

export type { ProviderId };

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
 *
 * OpenRouter: fully implemented.
 * Gemini / Ollama: stubs — throw "not yet implemented" until C06/C07 land.
 */
export function getModel(
  providerId: ProviderId,
  modelId: string,
  apiKey: string,
): LanguageModel {
  if (providerId === "openrouter") {
    return createOpenRouterProvider(apiKey).chat(modelId);
  }
  if (providerId === "gemini") {
    throw new Error("not yet implemented");
  }
  if (providerId === "ollama") {
    throw new Error("not yet implemented");
  }
  // Exhaustive guard — TypeScript ensures this is unreachable.
  const _exhaustive: never = providerId;
  throw new Error(`Unsupported provider: ${_exhaustive}`);
}
