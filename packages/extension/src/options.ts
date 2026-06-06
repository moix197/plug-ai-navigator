/**
 * Options page logic — save/load the OpenRouter API key to
 * `chrome.storage.local`. Thin: just binds the form to storage. The key is only
 * ever read again by the background worker.
 */
const API_KEY_STORAGE_KEY = "openrouter_api_key";

const input = document.getElementById("api-key") as HTMLInputElement;
const form = document.getElementById("key-form") as HTMLFormElement;
const status = document.getElementById("status") as HTMLElement;

void loadKey();

form.addEventListener("submit", (e) => {
  e.preventDefault();
  void saveKey(input.value.trim());
});

async function loadKey(): Promise<void> {
  const stored = await chrome.storage.local.get(API_KEY_STORAGE_KEY);
  const key = stored[API_KEY_STORAGE_KEY];
  if (typeof key === "string") input.value = key;
}

async function saveKey(key: string): Promise<void> {
  await chrome.storage.local.set({ [API_KEY_STORAGE_KEY]: key });
  status.textContent = "Saved.";
}
