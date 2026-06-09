import { describe, it, expect, vi } from "vitest";
import { getModel, DEFAULT_MODEL_ID } from "../providers.js";

// Stub the OpenRouter SDK so the test has no network dependency.
vi.mock("@openrouter/ai-sdk-provider", () => ({
  createOpenRouter: vi.fn(() => ({
    chat: vi.fn((modelId: string) => ({ _provider: "openrouter", modelId })),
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

  it('throws "not yet implemented" for gemini', () => {
    expect(() => getModel("gemini", "gemini-pro", "key")).toThrow(
      "not yet implemented",
    );
  });

  it('throws "not yet implemented" for ollama', () => {
    expect(() => getModel("ollama", "llama3", "http://localhost:11434")).toThrow(
      "not yet implemented",
    );
  });
});
