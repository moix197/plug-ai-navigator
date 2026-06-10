import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  normalizeOpenRouterModels,
  normalizeGeminiModels,
  normalizeOllamaModels,
  fetchModels,
} from "../options/modelFetch.js";

// ---------------------------------------------------------------------------
// normalizeOpenRouterModels
// ---------------------------------------------------------------------------

describe("normalizeOpenRouterModels", () => {
  it("marks model as tool-capable when 'tools' in supported_parameters", () => {
    const result = normalizeOpenRouterModels([
      { id: "openai/gpt-4o", name: "GPT-4o", supported_parameters: ["tools", "temperature"] },
    ]);
    expect(result).toEqual([
      { id: "openai/gpt-4o", label: "GPT-4o", supportsTools: true },
    ]);
  });

  it("marks model as not tool-capable when 'tools' absent", () => {
    const result = normalizeOpenRouterModels([
      { id: "mistral/mistral-7b", name: "Mistral 7B", supported_parameters: ["temperature"] },
    ]);
    expect(result[0]?.supportsTools).toBe(false);
  });

  it("marks model as not tool-capable when supported_parameters is missing", () => {
    const result = normalizeOpenRouterModels([{ id: "some/model" }]);
    expect(result[0]?.supportsTools).toBe(false);
  });

  it("returns empty array for empty input", () => {
    expect(normalizeOpenRouterModels([])).toEqual([]);
  });

  it("preserves id and uses name as label", () => {
    const result = normalizeOpenRouterModels([{ id: "x/y", name: "X Y Model" }]);
    expect(result[0]?.id).toBe("x/y");
    expect(result[0]?.label).toBe("X Y Model");
  });

  it("handles multiple models", () => {
    const result = normalizeOpenRouterModels([
      { id: "a/b", supported_parameters: ["tools"] },
      { id: "c/d", supported_parameters: [] },
    ]);
    expect(result).toHaveLength(2);
    expect(result[0]?.supportsTools).toBe(true);
    expect(result[1]?.supportsTools).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// normalizeGeminiModels
// ---------------------------------------------------------------------------

describe("normalizeGeminiModels", () => {
  it("strips 'models/' prefix from name", () => {
    const result = normalizeGeminiModels([
      { name: "models/gemini-2.0-flash", displayName: "Gemini 2.0 Flash", supportedGenerationMethods: ["generateContent"] },
    ]);
    expect(result[0]?.id).toBe("gemini-2.0-flash");
  });

  it("marks as tool-capable when generateContent is present and not an embedding model", () => {
    const result = normalizeGeminiModels([
      { name: "models/gemini-2.0-flash", supportedGenerationMethods: ["generateContent"] },
    ]);
    expect(result[0]?.supportsTools).toBe(true);
  });

  it("marks embedding model as not tool-capable", () => {
    const result = normalizeGeminiModels([
      { name: "models/text-embedding-004", supportedGenerationMethods: ["generateContent"] },
    ]);
    expect(result[0]?.supportsTools).toBe(false);
  });

  it("marks as not tool-capable when generateContent absent", () => {
    const result = normalizeGeminiModels([
      { name: "models/gemini-1.0-pro-vision", supportedGenerationMethods: ["countTokens"] },
    ]);
    expect(result[0]?.supportsTools).toBe(false);
  });

  it("returns empty array for empty input", () => {
    expect(normalizeGeminiModels([])).toEqual([]);
  });

  it("uses displayName as label when present", () => {
    const result = normalizeGeminiModels([
      { name: "models/gemini-2.0-flash", displayName: "Gemini 2.0 Flash" },
    ]);
    expect(result[0]?.label).toBe("Gemini 2.0 Flash");
  });
});

// ---------------------------------------------------------------------------
// normalizeOllamaModels
// ---------------------------------------------------------------------------

describe("normalizeOllamaModels", () => {
  it("uses name as both id and label basis", () => {
    const result = normalizeOllamaModels([{ name: "llama3.2" }]);
    expect(result[0]?.id).toBe("llama3.2");
  });

  it("marks model with 'tool' in name as tool-capable", () => {
    const result = normalizeOllamaModels([{ name: "llama3.1-tools" }]);
    expect(result[0]?.supportsTools).toBe(true);
  });

  it("marks model without 'tool' in name as not tool-capable (unknown → warn)", () => {
    const result = normalizeOllamaModels([{ name: "llama3.2" }]);
    expect(result[0]?.supportsTools).toBe(false);
  });

  it("returns empty array for empty input", () => {
    expect(normalizeOllamaModels([])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// fetchModels — integration (fetch mocked)
// ---------------------------------------------------------------------------

describe("fetchModels", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns [] when OpenRouter responds with empty data array", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [] }),
      }),
    );
    const result = await fetchModels("openrouter", { apiKey: "sk-test" });
    expect(result).toEqual([]);
  });

  it("throws when OpenRouter returns non-ok HTTP status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 401 }),
    );
    await expect(fetchModels("openrouter", { apiKey: "bad" })).rejects.toThrow(
      /OpenRouter models: HTTP 401/,
    );
  });

  it("propagates rejected fetch so caller detects failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("Network error")),
    );
    await expect(
      fetchModels("openrouter", { apiKey: "sk-test" }),
    ).rejects.toThrow("Network error");
  });

  it("returns [] when Gemini responds with empty models array", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ models: [] }),
      }),
    );
    const result = await fetchModels("gemini", { apiKey: "AIza-test" });
    expect(result).toEqual([]);
  });

  it("returns [] (no fetch) when Gemini apiKey is empty", async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);
    const result = await fetchModels("gemini", { apiKey: "" });
    expect(result).toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("returns [] when Ollama responds with empty models array", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ models: [] }),
      }),
    );
    const result = await fetchModels("ollama", { baseURL: "http://localhost:11434" });
    expect(result).toEqual([]);
  });

  it("throws when Ollama fetch rejects (server down / CORS blocked)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    );
    await expect(
      fetchModels("ollama", { baseURL: "http://localhost:11434" }),
    ).rejects.toThrow("Failed to fetch");
  });

  it("normalizes OpenRouter response correctly", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            { id: "openai/gpt-4o", name: "GPT-4o", supported_parameters: ["tools"] },
          ],
        }),
      }),
    );
    const result = await fetchModels("openrouter", { apiKey: "sk-test" });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: "openai/gpt-4o", supportsTools: true });
  });
});
