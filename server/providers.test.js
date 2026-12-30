import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROVIDERS,
  callClaude,
  callOpenAI,
  callGrok,
  fetchTopicFeed,
  fetchStoryBriefing,
  extractAnthropicText,
  extractResponsesText,
} from "../shared/providers.js";

function mockResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

test("Claude adapter handles pause_turn, sends browser header, and strips cite tags", async () => {
  const calls = [];
  const fixtures = [
    {
      stop_reason: "pause_turn",
      content: [
        { type: "text", text: "Searching [wire services] now..." },
        { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "world news" } },
        { type: "web_search_tool_result", tool_use_id: "srv_1", content: [] },
      ],
    },
    {
      stop_reason: "end_turn",
      content: [
        {
          type: "text",
          text: '[{"headline":"<cite index=\\"1\\">Summit reaches deal</cite>","summary":"Envoys signed a framework.","confidence":"HIGH","sources":["AP","Reuters"],"timestamp":"2026-12-30T10:00:00Z","developing":true}]',
        },
      ],
    },
  ];

  const fakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return mockResponse(200, fixtures[calls.length - 1]);
  };

  const text = await callClaude({
    apiKey: "test-key-placeholder",
    system: "sys",
    userMsg: "world",
    maxTokens: 4000,
    fetchFn: fakeFetch,
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, PROVIDERS.claude.endpoint);
  assert.equal(calls[0].headers["x-api-key"], "test-key-placeholder");
  assert.equal(calls[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(calls[0].headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.equal(calls[0].body.model, "claude-sonnet-5-5");
  assert.deepEqual(calls[0].body.tools, [{ type: "web_search_20260209", name: "web_search", max_uses: 3 }]);
  assert.equal(calls[1].body.messages.length, 2);
  assert.equal(calls[1].body.messages[1].role, "assistant");
  assert.ok(!text.includes("Searching [wire services]"));
  assert.ok(!text.includes("<cite"));
  assert.equal(JSON.parse(text)[0].headline, "Summit reaches deal");
});

test("OpenAI Responses adapter calls /v1/responses with web_search and extracts output_text", async () => {
  const calls = [];
  const fixture = {
    id: "resp_test_1",
    status: "completed",
    output: [
      { type: "web_search_call", id: "ws_1", status: "completed" },
      {
        type: "message",
        role: "assistant",
        content: [
          {
            type: "output_text",
            text: '{"headline":"Central bank holds rates","overview":"Officials kept rates steady.","keyFacts":["Held at 4.25%"],"primarySources":["Reuters"]}',
          },
        ],
      },
    ],
  };

  const fakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return mockResponse(200, fixture);
  };

  const briefing = await fetchStoryBriefing(
    { provider: "openai", apiKey: "test-openai-placeholder" },
    "Central bank rates",
    { fetchFn: fakeFetch }
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.openai.com/v1/responses");
  assert.equal(calls[0].headers.authorization, "Bearer test-openai-placeholder");
  assert.deepEqual(calls[0].body.tools, [{ type: "web_search" }]);
  assert.equal(briefing.headline, "Central bank holds rates");
  assert.deepEqual(briefing.keyFacts, ["Held at 4.25%"]);
  assert.deepEqual(briefing.primarySources, ["Reuters"]);
});

test("Grok Responses adapter calls api.x.ai/v1/responses with web_search only and extracts output_text", async () => {
  const calls = [];
  const fixture = {
    id: "resp_xai_1",
    status: "completed",
    output: [
      { type: "web_search_call", id: "ws_x1", status: "completed" },
      {
        type: "message",
        role: "assistant",
        content: [
          {
            type: "output_text",
            text: '[{"headline":"Grid storage hits record","summary":"New capacity came online in Q4.","confidence":"MEDIUM","sources":["FT"],"timestamp":"2026-12-30T08:00:00Z","developing":false}]',
          },
        ],
      },
    ],
  };

  const fakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return mockResponse(200, fixture);
  };

  const feed = await fetchTopicFeed(
    { provider: "grok", apiKey: "test-grok-placeholder", model: "grok-4.7" },
    "climate",
    { fetchFn: fakeFetch }
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.x.ai/v1/responses");
  assert.equal(calls[0].headers.authorization, "Bearer test-grok-placeholder");
  assert.deepEqual(calls[0].body.tools, [{ type: "web_search" }]);
  assert.equal("search_parameters" in calls[0].body, false);
  assert.equal("live_search" in calls[0].body, false);
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items[0].headline, "Grid storage hits record");
});

test("extract helpers handle fallback shapes cleanly", () => {
  assert.equal(extractAnthropicText({ content: [{ type: "text", text: "<cite>Hello</cite>" }] }), "Hello");
  assert.equal(extractResponsesText({ output: [], output_text: "Fallback text" }), "Fallback text");
});

test("provider errors explain 401, billing, rate limit and CORS in plain words without leaking keys", async () => {
  const secret = "sk-never-leak-this-value";

  await assert.rejects(
    callClaude({
      apiKey: secret,
      system: "s",
      userMsg: "u",
      maxTokens: 100,
      fetchFn: async () => mockResponse(401, { error: { message: "invalid x-api-key" } }),
    }),
    err => /Claude rejected this API key \(401\)/.test(err.message) && !err.message.includes(secret)
  );

  await assert.rejects(
    callOpenAI({
      apiKey: secret,
      system: "s",
      userMsg: "u",
      maxTokens: 100,
      fetchFn: async () => mockResponse(429, { error: { message: "You exceeded your current quota, check billing." } }),
    }),
    err => /OpenAI has no credit or hit its billing limit/.test(err.message) && !err.message.includes(secret)
  );

  await assert.rejects(
    callOpenAI({
      apiKey: secret,
      system: "s",
      userMsg: "u",
      maxTokens: 100,
      fetchFn: async () => mockResponse(429, { error: { message: "Rate limit reached for requests" } }),
    }),
    err => /OpenAI rate limit reached/.test(err.message)
  );

  await assert.rejects(
    callGrok({
      apiKey: secret,
      system: "s",
      userMsg: "u",
      maxTokens: 100,
      fetchFn: async () => {
        throw new TypeError("Failed to fetch");
      },
    }),
    err => /Grok blocked the browser request \(CORS or network error\)/.test(err.message) && !err.message.includes(secret)
  );
});
