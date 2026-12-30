# Factline

A bring-your-own-key news reader that queries **Claude**, **OpenAI**, or **Grok** with built-in web search for developing stories across six topics, and builds sourced briefings on any story you search for.

## How BYOK works

- Open **API KEY** in the header, pick a provider (**Claude**, **OpenAI**, or **Grok**), paste your own API key, and optionally override the default model.
- **Your key never leaves your browser.** Requests go directly from the browser (`fetch`) to the chosen provider's official API endpoint. Keys are never sent to Factline's server, never placed in URLs, and never logged.
- **Session-only by default:** keys are kept in `sessionStorage` and vanish when you close the tab. Check **Remember on this device** to move the key to `localStorage`, or click **Forget key** to clear both immediately.
- **Rate-limit & cost friendly:** calls run one at a time in the browser, feeds cache in `localStorage` for 30 minutes, and briefings cache for 15 minutes.

### Supported providers

| Provider | Endpoint | Web search tool | Default model |
|---|---|---|---|
| **Claude** (Anthropic) | `https://api.anthropic.com/v1/messages` | `web_search_20260209` | `claude-sonnet-5-5` |
| **OpenAI** | `https://api.openai.com/v1/responses` | `web_search` | `gpt-5.4-mini` |
| **Grok** (xAI) | `https://api.x.ai/v1/responses` | `web_search` | `grok-4.7` |

## Run it (static / BYOK — no server key needed)

Needs Node 20 or newer.

```bash
npm install
npm run build           # outputs static site to client/dist (host anywhere, $0)
```

For local development:

```bash
npm run dev             # app on http://localhost:5173 (optional server on :8787)
```

## Optional: self-hosted Express server

The client works completely standalone in BYOK mode without the Express server. If you want to serve the built `client/dist` via Express (with security headers and CSP) or run an optional owner-key `/api/feed/:topic` and `/api/briefing` backend:

```bash
cp .env.example .env    # optional ANTHROPIC_API_KEY if using /api/*
npm run build
npm start               # serves client/dist and optional /api/* on PORT
```

### Server settings (.env, optional)

| Name | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | Only needed if you want to call `/api/*` on the server. Never commit it. |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Model for server-side feeds and briefings. |
| `PORT` | `8787` | Server port. |
| `ALLOWED_ORIGIN` | none (same origin only) | The one origin allowed to call `/api/*` from another site. |
| `FEED_TTL_MINUTES` | `30` | How long a server-cached topic feed stays fresh. |
| `DAILY_CALL_CAP` | `60` | Most server-side Claude calls per day. |
| `BRIEF_DAILY_CAP` | half of `DAILY_CALL_CAP` | Most server-side briefing calls per day, inside the daily cap. |
| `TRUST_PROXY` | `0` | Proxies in front of the server, so rate limits see the visitor's IP. |
| `FEED_CRON` | `0` | `1` to refresh every topic on a timer. |

## A note on the content

Stories, confidence labels and briefings are written by an AI model from web search results. They can be wrong or out of date. Check the named sources before you rely on anything here.

## Tests

```bash
npm test
```
