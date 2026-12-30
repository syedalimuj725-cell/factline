// Browser-direct BYOK provider adapters (plain fetch, zero SDKs).
// Keys are passed only in request headers, never in URLs and never logged.
import { FEED_PROMPT, DETAIL_PROMPT, extractJSON, stripTags, shapeStory, shapeBriefing, today } from "./core.js";

export const PROVIDERS = {
  claude: {
    id: "claude",
    label: "Claude",
    vendor: "Anthropic",
    defaultModel: "claude-sonnet-5-5",
    keyPlaceholder: "sk-ant-...",
    endpoint: "https://api.anthropic.com/v1/messages",
    needsProxy: false,
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    vendor: "OpenAI",
    defaultModel: "gpt-5.4-mini",
    keyPlaceholder: "sk-...",
    endpoint: "https://api.openai.com/v1/responses",
    needsProxy: false,
  },
  grok: {
    id: "grok",
    label: "Grok",
    vendor: "xAI",
    defaultModel: "grok-4.7",
    keyPlaceholder: "xai-...",
    endpoint: "https://api.x.ai/v1/responses",
    needsProxy: false,
  },
};

export const PROVIDER_LIST = [PROVIDERS.claude, PROVIDERS.openai, PROVIDERS.grok];

// Extract final answer text from an Anthropic Messages API response.
export function extractAnthropicText(msg) {
  const blocks = Array.isArray(msg?.content) ? msg.content : [];
  const raw = blocks.filter(b => b && b.type === "text" && typeof b.text === "string").map(b => b.text).join("");
  return stripTags(raw);
}

// Extract final answer text from an OpenAI / xAI Responses API response.
// Text sits in output[] -> message -> content[] -> output_text.
export function extractResponsesText(resp) {
  const output = Array.isArray(resp?.output) ? resp.output : [];
  const parts = [];
  for (const item of output) {
    if (!item || item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part && part.type === "output_text" && typeof part.text === "string") {
        parts.push(part.text);
      }
    }
  }
  if (parts.length) return stripTags(parts.join(""));
  if (typeof resp?.output_text === "string" && resp.output_text.trim()) return stripTags(resp.output_text);
  return "";
}

function readErrorMessage(body) {
  if (!body || typeof body !== "object") return "";
  if (typeof body.error === "string") return body.error;
  if (typeof body.error?.message === "string") return body.error.message;
  if (typeof body.message === "string") return body.message;
  return "";
}

export function formatProviderError(providerId, status, body, err) {
  const meta = PROVIDERS[providerId] || { label: providerId };
  const name = meta.label;

  if (err && err.name === "AbortError") return "Request cancelled.";
  if (!status) {
    // Browser fetch rejects with TypeError when CORS blocks the preflight or network fails.
    return `${name} blocked the browser request (CORS or network error). Try another provider or check your connection.`;
  }

  const msg = readErrorMessage(body);
  const lower = msg.toLowerCase();

  if (status === 401 || status === 403) {
    return `${name} rejected this API key (${status}). Check your key in Settings.`;
  }
  if (status === 402 || /credit|billing|balance|quota|insufficient|payment|fund/.test(lower)) {
    return `${name} has no credit or hit its billing limit. Check your ${meta.vendor || name} billing balance.`;
  }
  if (status === 429) {
    return `${name} rate limit reached. Wait a moment and try again.`;
  }
  if (status >= 500) {
    return `${name} is temporarily unavailable (${status}). Please try again shortly.`;
  }
  if (msg) {
    const brief = msg.length > 140 ? `${msg.slice(0, 137)}...` : msg;
    return `${name} error (${status}): ${brief}`;
  }
  return `${name} request failed (${status}).`;
}

async function postJSON(providerId, url, headers, body, fetchFn, signal) {
  let res;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    throw new Error(formatProviderError(providerId, 0, null, err));
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(formatProviderError(providerId, res.status, data, null));
  }
  return data;
}

// 1. Claude (Anthropic Messages API, web_search_20260209, pause_turn loop up to 4 turns)
export async function callClaude({ apiKey, model, system, userMsg, maxTokens, fetchFn = fetch, signal }) {
  const chosenModel = (model || "").trim() || PROVIDERS.claude.defaultModel;
  const messages = [{ role: "user", content: userMsg }];
  const headers = {
    "content-type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    "anthropic-dangerous-direct-browser-access": "true",
  };

  for (let turn = 0; turn < 4; turn++) {
    const msg = await postJSON(
      "claude",
      PROVIDERS.claude.endpoint,
      headers,
      {
        model: chosenModel,
        max_tokens: maxTokens,
        system,
        tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 3 }],
        output_config: { effort: "low" },
        messages,
      },
      fetchFn,
      signal
    );

    if (msg?.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: msg.content });
      continue;
    }
    if (msg?.stop_reason === "refusal") throw new Error("Claude declined this request.");
    if (msg?.stop_reason === "max_tokens") throw new Error("Claude answer was cut off. Try again.");
    return extractAnthropicText(msg);
  }
  throw new Error("Claude search took too many turns.");
}

// 2. OpenAI (Responses API with built-in web_search)
export async function callOpenAI({ apiKey, model, system, userMsg, maxTokens, fetchFn = fetch, signal }) {
  const chosenModel = (model || "").trim() || PROVIDERS.openai.defaultModel;
  const resp = await postJSON(
    "openai",
    PROVIDERS.openai.endpoint,
    {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    {
      model: chosenModel,
      instructions: system,
      input: userMsg,
      max_output_tokens: maxTokens,
      tools: [{ type: "web_search" }],
    },
    fetchFn,
    signal
  );

  if (resp?.status === "incomplete" && resp?.incomplete_details?.reason === "max_output_tokens") {
    throw new Error("OpenAI answer was cut off. Try again.");
  }
  const refusal = (Array.isArray(resp?.output) ? resp.output : [])
    .flatMap(o => (Array.isArray(o?.content) ? o.content : []))
    .find(c => c?.type === "refusal");
  if (refusal) throw new Error("OpenAI declined this request.");

  return extractResponsesText(resp);
}

// 3. Grok (xAI Responses API with built-in web_search — never legacy search_parameters/live_search)
export async function callGrok({ apiKey, model, system, userMsg, maxTokens, fetchFn = fetch, signal }) {
  const chosenModel = (model || "").trim() || PROVIDERS.grok.defaultModel;
  const resp = await postJSON(
    "grok",
    PROVIDERS.grok.endpoint,
    {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    {
      model: chosenModel,
      instructions: system,
      input: userMsg,
      max_output_tokens: maxTokens,
      tools: [{ type: "web_search" }],
    },
    fetchFn,
    signal
  );

  if (resp?.status === "incomplete" && resp?.incomplete_details?.reason === "max_output_tokens") {
    throw new Error("Grok answer was cut off. Try again.");
  }
  const refusal = (Array.isArray(resp?.output) ? resp.output : [])
    .flatMap(o => (Array.isArray(o?.content) ? o.content : []))
    .find(c => c?.type === "refusal");
  if (refusal) throw new Error("Grok declined this request.");

  return extractResponsesText(resp);
}

export async function callProvider(opts) {
  const { provider, apiKey } = opts || {};
  if (!apiKey || !String(apiKey).trim()) throw new Error("Add an API key in Settings first.");
  if (provider === "claude") return callClaude(opts);
  if (provider === "openai") return callOpenAI(opts);
  if (provider === "grok") return callGrok(opts);
  throw new Error(`Unknown provider: ${provider}`);
}

export async function fetchTopicFeed(config, topic, opts = {}) {
  const text = await callProvider({
    ...config,
    system: FEED_PROMPT,
    userMsg: `Today is ${today()}. Find developing and important stories about: ${topic}.`,
    maxTokens: 4000,
    fetchFn: opts.fetchFn,
    signal: opts.signal,
  });
  const raw = extractJSON(text, "array");
  const items = Array.isArray(raw) ? raw.map(shapeStory).filter(Boolean) : [];
  if (!items.length) throw new Error("Feed returned no usable stories. Please retry.");
  return { items: items.slice(0, 5), fetchedAt: Date.now() };
}

export async function fetchStoryBriefing(config, query, opts = {}) {
  const text = await callProvider({
    ...config,
    system: DETAIL_PROMPT,
    userMsg: `Full briefing on this news topic: <topic>${query}</topic>. Today is ${today()}.`,
    maxTokens: 6000,
    fetchFn: opts.fetchFn,
    signal: opts.signal,
  });
  return shapeBriefing(extractJSON(text, "object"));
}
