import { describe, it, expect, vi } from "vitest";
import { getModel, DEFAULT_MODEL_ID, GEMINI_DEFAULT_MODEL } from "../providers.js";

// Stub the OpenRouter SDK so the test has no network dependency.
vi.mock("@openrouter/ai-sdk-provider", () => ({
  createOpenRouter: vi.fn(() => ({
    chat: vi.fn((modelId: string) => ({ _provider: "openrouter", modelId, doStream: vi.fn() })),
  })),
}));

// Stub @ai-sdk/google so the test has no network dependency.
vi.mock("@ai-sdk/google", () => ({
  createGoogleGenerativeAI: vi.fn(() => ({
    chat: vi.fn((modelId: string) => ({ _provider: "gemini", modelId, doStream: vi.fn() })),
  })),
}));

describe("getModel", () => {
  it('resolves an openrouter model without throwing', () => {
    const model = getModel("openrouter", DEFAULT_MODEL_ID, "test-api-key");
    expect(model).toBeDefined();
  });

  it('returns an object keyed on the requested modelId for openrouter', () => {
    const model = getModel("openrouter", "some/model:free", "key") as {
      modelId: string;
    };
    expect(model.modelId).toBe("some/model:free");
  });

  it('resolves a gemini model without throwing', () => {
    const model = getModel("gemini", GEMINI_DEFAULT_MODEL, "test-gemini-key");
    expect(model).toBeDefined();
  });

  it('returns a LanguageModel duck-type (has doStream) for gemini', () => {
    const model = getModel("gemini", GEMINI_DEFAULT_MODEL, "k") as {
      doStream: unknown;
    };
    expect(typeof model.doStream).toBe("function");
  });

  it('returns an object keyed on the requested modelId for gemini', () => {
    const model = getModel("gemini", "gemini-1.5-pro", "key") as {
      modelId: string;
    };
    expect(model.modelId).toBe("gemini-1.5-pro");
  });

  it('throws "not yet implemented" for ollama', () => {
    expect(() => getModel("ollama", "llama3", "http://localhost:11434")).toThrow(
      "not yet implemented",
    );
  });
});
