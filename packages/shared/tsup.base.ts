import type { Options } from "tsup";

/**
 * Shared tsup preset for Plug AI packages.
 *
 * Defaults: dual ESM + CJS output, type declarations, sourcemaps, clean dist.
 * Packages consume it via the package barrel (`@plug-ai/shared`), spreading the
 * base and overriding per-package fields (e.g. `entry`, `format`).
 */
export const tsupBase: Options = {
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
};

/**
 * Build a package config from the shared base. Pass overrides to customize
 * entry, format, platform, etc.
 */
export function defineTsup(overrides: Options = {}): Options {
  return { ...tsupBase, ...overrides };
}
