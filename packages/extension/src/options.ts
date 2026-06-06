/**
 * Options page logic — save/load the OpenRouter API key and model to
 * `chrome.storage.local`. Thin: just binds the form to storage. Both values are
 * only ever read again by the background worker.
 */
const API_KEY_STORAGE_KEY = "openrouter_api_key";
const MODEL_STORAGE_KEY = "openrouter_model";

const keyInput = document.getElementById("api-key") as HTMLInputElement;
const modelInput = document.getElementById("model-id") as HTMLInputElement;
const form = document.getElementById("key-form") as HTMLFormElement;
const status = document.getElementById("status") as HTMLElement;

void loadSettings();

form.addEventListener("submit", (e) => {
  e.preventDefault();
  void saveSettings(keyInput.value.trim(), modelInput.value.trim());
});

async function loadSettings(): Promise<void> {
  const stored = await chrome.storage.local.get([
    API_KEY_STORAGE_KEY,
    MODEL_STORAGE_KEY,
  ]);
  const key = stored[API_KEY_STORAGE_KEY];
  const model = stored[MODEL_STORAGE_KEY];
  if (typeof key === "string") keyInput.value = key;
  if (typeof model === "string") modelInput.value = model;
}

async function saveSettings(key: string, model: string): Promise<void> {
  await chrome.storage.local.set({
    [API_KEY_STORAGE_KEY]: key,
    [MODEL_STORAGE_KEY]: model,
  });
  status.textContent = "Saved.";
}
