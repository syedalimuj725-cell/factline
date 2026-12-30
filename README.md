# Factline

A news reader that asks Claude, with web search, for the most important developing stories in six topics, and writes a sourced briefing on any story you search for.

The browser never sees the API key. A small Express server holds the key and the prompts, caches every topic feed, and caps how many Claude calls it makes a day.

## Run it

Needs Node 20 or newer.

```bash
npm install
cp .env.example .env    # then put your Anthropic API key in .env
npm run dev             # app on http://localhost:5173, API on :8787
```

Production:

```bash
npm run build
npm start               # serves the built app and the API on PORT
```

## How it keeps cost down

- Each topic feed is cached on the server for `FEED_TTL_MINUTES` (default 30) and saved to `server/feed-cache.json`, so every visitor shares one fetch.
- A stale feed is served right away while one background refresh runs.
- Claude calls run one at a time, and `DAILY_CALL_CAP` (default 60) stops them for the day. After that the API answers 503 until midnight server time.
- Searches are rate limited per IP and cached for 15 minutes.
- `FEED_CRON=1` refreshes all topics on a timer. It is off by default because it spends money even when nobody is reading.

## Settings (.env)

| Name | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | Required. Never commit it. |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Model for feeds and briefings. |
| `PORT` | `8787` | Server port. |
| `ALLOWED_ORIGIN` | none (same origin only) | The one origin allowed to call the API from another site. |
| `FEED_TTL_MINUTES` | `30` | How long a topic feed stays fresh. |
| `DAILY_CALL_CAP` | `60` | Most Claude calls per day. |
| `BRIEF_DAILY_CAP` | half of `DAILY_CALL_CAP` | Most briefing calls per day, inside the daily cap. |
| `TRUST_PROXY` | `0` | Proxies in front of the server, so rate limits see the visitor's IP. |
| `FEED_CRON` | `0` | `1` to refresh every topic on a timer. |

## A note on the content

Stories, confidence labels and briefings are written by an AI model from web search results. They can be wrong or out of date. Check the named sources before you rely on anything here.

## Tests

```bash
npm test
```

## License

MIT. See [LICENSE](LICENSE).
