// Browser-only persistence for caches, bookmarks, and BYOK settings.
// API keys live in sessionStorage by default; opt-in "remember" moves them to localStorage.
// Private mode or full storage simply means no persistence.

const KEY_STORAGE = "factline-byok-key";
const PREFS_STORAGE = "factline-byok-prefs";
const BRIEF_CACHE_KEY = "factline-brief-cache";

export const store = {
  get(k) { try { const v = localStorage.getItem(k); return v == null ? null : { value: v }; } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

export function loadKeySettings() {
  let provider = "claude";
  let models = {};
  let remember = false;
  let apiKey = "";

  try {
    const rawPrefs = localStorage.getItem(PREFS_STORAGE);
    if (rawPrefs) {
      const p = JSON.parse(rawPrefs);
      if (p && ["claude", "openai", "grok"].includes(p.provider)) provider = p.provider;
      if (p && p.models && typeof p.models === "object") models = p.models;
      if (p && p.remember === true) remember = true;
    }
  } catch {}

  try {
    const sessionKey = sessionStorage.getItem(KEY_STORAGE);
    const localKey = localStorage.getItem(KEY_STORAGE);
    if (remember && localKey) {
      apiKey = localKey;
    } else if (sessionKey) {
      apiKey = sessionKey;
      remember = false;
    } else if (localKey) {
      apiKey = localKey;
      remember = true;
    }
  } catch {}

  return { provider, models, apiKey, remember };
}

export function saveKeySettings({ provider, models, apiKey, remember }) {
  const cleanKey = (apiKey || "").trim();
  const cleanProvider = ["claude", "openai", "grok"].includes(provider) ? provider : "claude";
  const cleanModels = models && typeof models === "object" ? models : {};
  const keepLocal = Boolean(remember) && Boolean(cleanKey);

  try {
    localStorage.setItem(PREFS_STORAGE, JSON.stringify({ provider: cleanProvider, models: cleanModels, remember: keepLocal }));
  } catch {}

  try {
    if (!cleanKey) {
      sessionStorage.removeItem(KEY_STORAGE);
      localStorage.removeItem(KEY_STORAGE);
    } else if (keepLocal) {
      localStorage.setItem(KEY_STORAGE, cleanKey);
      sessionStorage.removeItem(KEY_STORAGE);
    } else {
      sessionStorage.setItem(KEY_STORAGE, cleanKey);
      localStorage.removeItem(KEY_STORAGE);
    }
  } catch {}
}

export function clearKeySettings() {
  try { sessionStorage.removeItem(KEY_STORAGE); } catch {}
  try { localStorage.removeItem(KEY_STORAGE); } catch {}
  try {
    const raw = localStorage.getItem(PREFS_STORAGE);
    if (raw) {
      const p = JSON.parse(raw);
      localStorage.setItem(PREFS_STORAGE, JSON.stringify({ ...p, remember: false }));
    }
  } catch {}
}

export function loadBriefCache(ttlMs) {
  try {
    const raw = localStorage.getItem(BRIEF_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const now = Date.now();
    const fresh = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && v.result && typeof v.at === "number" && now - v.at < ttlMs) fresh[k] = v;
    }
    return fresh;
  } catch {
    return {};
  }
}

export function saveBriefCache(mapObj) {
  try {
    const entries = Object.entries(mapObj).slice(-40);
    localStorage.setItem(BRIEF_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}
