import { defineConfig } from "vite";
import { crx } from "@crxjs/vite-plugin";
import manifest from "./manifest.json" with { type: "json" };

export default defineConfig({
  esbuild: {
    // Use the Preact JSX runtime for all .tsx files.
    jsxImportSource: "preact",
    jsx: "automatic",
  },
  plugins: [crx({ manifest })],
});
