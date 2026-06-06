import { defineConfig } from "tsup";
import { defineTsup } from "@plug-ai/shared/tsup.base";

/**
 * The widget is injected into a page's shadow DOM by the content script, so it
 * also ships an IIFE bundle with Preact bundled in (no external module loader
 * available at injection time). ESM + CJS are kept for consumption by the
 * extension's own build.
 */
export default defineConfig(
  defineTsup({
    entry: ["src/index.tsx"],
    format: ["esm", "cjs", "iife"],
    globalName: "PlugAiUi",
    esbuildOptions(options) {
      options.jsx = "automatic";
      options.jsxImportSource = "preact";
    },
  }),
);
