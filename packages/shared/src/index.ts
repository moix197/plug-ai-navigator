/**
 * Package-relative specifier for the shared strict TS base config.
 *
 * Packages extend it in their own `tsconfig.json` via the package export:
 *   { "extends": "@plug-ai/shared/tsconfig.base.json" }
 *
 * Exposed as a constant so tooling can reference the same specifier.
 */
export const tsconfigBaseSpecifier = "@plug-ai/shared/tsconfig.base.json";

export { tsupBase, defineTsup } from "../tsup.base.js";

export type {
  AccessibilityNode,
  NodeState,
  ToolName,
  RunMode,
  ToolCall,
  ToolResult,
  AgUiEvent,
  RunRequest,
  RunResponse,
  ProviderId,
  ProviderConfig,
} from "./types.js";
