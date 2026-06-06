/**
 * MV3 background service worker — the ONLY place the API key is read.
 *
 * The key lives in `chrome.storage.local` and is read here, in the worker, then
 * handed straight to the Engine. It is never put on a port message or otherwise
 * exposed to the content script or page scope.
 */
import { Engine, createDefaultRegistry } from "@plug-ai/core";
import type {
  AgUiEvent,
  RunMode,
  RunRequest,
  RunResponse,
  ToolCall,
  ToolResult,
} from "@plug-ai/shared";

const API_KEY_STORAGE_KEY = "openrouter_api_key";
const MODEL_STORAGE_KEY = "openrouter_model";

chrome.runtime.onConnect.addListener((port) => {
  const session = new RunSession(port);
  port.onMessage.addListener((msg: RunRequest) => session.handle(msg));
  port.onDisconnect.addListener(() => session.dispose());
});

/**
 * Tell a tab's content script to toggle the widget. On tabs that were open
 * before the extension loaded the content script isn't present, so the message
 * fails; in that case inject the declared content script(s) on demand and retry
 * once. Restricted pages (chrome://, web store, new-tab) can't be injected and
 * fail quietly.
 */
async function toggleWidgetOnTab(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "TOGGLE_WIDGET" });
  } catch {
    try {
      const scripts = chrome.runtime.getManifest().content_scripts?.[0]?.js ?? [];
      if (scripts.length) {
        await chrome.scripting.executeScript({ target: { tabId }, files: scripts });
        await chrome.tabs.sendMessage(tabId, { type: "TOGGLE_WIDGET" });
      }
    } catch {
      console.warn(`Plug AI: cannot toggle widget on tab ${tabId} (restricted page?)`);
    }
  }
}

/** Relay the rebindable shortcut to the active tab's content script. */
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-widget") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id !== undefined) void toggleWidgetOnTab(tab.id);
});

/** Toolbar-icon click toggles the widget on the clicked tab. */
chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) void toggleWidgetOnTab(tab.id);
});

/**
 * Owns one content-script connection: drives an Engine run and resolves the
 * tool-result round trips the Engine awaits.
 */
class RunSession {
  private readonly pendingTools = new Map<string, (r: ToolResult) => void>();
  private readonly engine = new Engine();

  constructor(private readonly port: chrome.runtime.Port) {}

  handle(msg: RunRequest): void {
    if (msg.type === "RUN_REQUEST") void this.start(msg.goal, msg.mode);
    else if (msg.type === "TOOL_RESULT") this.resolveTool(msg.id, msg.result);
    else if (msg.type === "APPROVE_TOOL_CALL") this.engine.approveToolCall(msg.id);
    else if (msg.type === "REJECT_TOOL_CALL") this.engine.rejectToolCall(msg.id);
  }

  private async start(goal: string, mode: RunMode): Promise<void> {
    const apiKey = await readApiKey();
    if (!apiKey) {
      this.send({ type: "NO_KEY" });
      return;
    }
    const modelId = await readModelId();
    await this.engine.run(
      {
        goal,
        mode,
        nodes: [],
        registry: createDefaultRegistry(),
        execute: (call) => this.executeViaContent(call),
        apiKey,
        ...(modelId ? { modelId } : {}),
      },
      (event) => this.emit(event),
    );
  }

  /** Forward the engine's tool call to the content script and await its result. */
  private executeViaContent(call: ToolCall): Promise<ToolResult> {
    return new Promise((resolve) => {
      this.pendingTools.set(call.id, resolve);
    });
  }

  private resolveTool(id: string, result: ToolResult): void {
    this.pendingTools.get(id)?.(result);
    this.pendingTools.delete(id);
  }

  /**
   * Content script disconnected — drop any pending tool round-trips and settle
   * any approval the Engine is awaiting, so a mid-approval run doesn't hang.
   */
  dispose(): void {
    this.pendingTools.clear();
    this.engine.cancelPendingApprovals();
  }

  private emit(event: AgUiEvent): void {
    this.send({ type: "EVENT", event });
  }

  private send(message: RunResponse): void {
    this.port.postMessage(message);
  }
}

/** Read the stored OpenRouter key. Worker-only; never leaves this scope. */
async function readApiKey(): Promise<string | undefined> {
  const stored = await chrome.storage.local.get(API_KEY_STORAGE_KEY);
  const key = stored[API_KEY_STORAGE_KEY];
  return typeof key === "string" && key.length > 0 ? key : undefined;
}

/**
 * Read the user's chosen OpenRouter model. Worker-only. Returns undefined when
 * unset so the Engine falls back to its free default (`DEFAULT_MODEL_ID`).
 */
async function readModelId(): Promise<string | undefined> {
  const stored = await chrome.storage.local.get(MODEL_STORAGE_KEY);
  const model = stored[MODEL_STORAGE_KEY];
  return typeof model === "string" && model.length > 0 ? model : undefined;
}
