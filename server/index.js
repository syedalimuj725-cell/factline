import express from "express";
import { rateLimit } from "express-rate-limit";
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { FEED_PROMPT, DETAIL_PROMPT } from "./prompts.js";
import { TOPIC_IDS, extractJSON, stripTags, cleanQuery, today, makeQueue, shapeStory, shapeBriefing } from "./lib.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8787;
const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "";
const num = (v, d) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : d); // "0" stays 0, negatives become 0
const FEED_TTL_MS = Math.max(1, num(process.env.FEED_TTL_MINUTES, 30)) * 60_000;
const BRIEF_TTL_MS = 15 * 60_000;
const DAILY_CAP = num(process.env.DAILY_CALL_CAP, 60);
const BRIEF_DAILY_CAP = num(process.env.BRIEF_DAILY_CAP, Math.floor(DAILY_CAP / 2)); // briefings can't drain the feeds
const CACHE_FILE = path.join(here, "feed-cache.json");

if (!process.env.ANTHROPIC_API_KEY) console.warn("ANTHROPIC_API_KEY is not set: cached feeds still serve, new calls will fail.");

const client = new Anthropic({ maxRetries: 3 }); // reads ANTHROPIC_API_KEY; retries 429 and 5xx with backoff
const enqueue = makeQueue();

// ── Daily spend guard ────────────────────────────────────────────────────────
let capDay = new Date().toDateString();
let callsToday = 0;
let briefsToday = 0;
// Counts every API request (a pause_turn continuation is another paid call). shortcut: resets on restart, persist it if abuse shows up.
function takeCall(kind) {
  const d = new Date().toDateString();
  if (d !== capDay) { capDay = d; callsToday = 0; briefsToday = 0; }
  if (callsToday >= DAILY_CAP || (kind === "brief" && briefsToday >= BRIEF_DAILY_CAP)) return false;
  callsToday++;
  if (kind === "brief") briefsToday++;
  return true;
}

class CapError extends Error {}
class NoKeyError extends Error {}

// ── One Claude call with server-owned prompt, model and tools ───────────────
async function askClaude(system, userMsg, maxTokens, kind) {
  if (!process.env.ANTHROPIC_API_KEY) throw new NoKeyError("No API key");
  return enqueue(async () => {
    const messages = [{ role: "user", content: userMsg }];
    for (let turn = 0; turn < 4; turn++) {
      if (!takeCall(kind)) throw new CapError("Daily call cap reached");
      const msg = await client.messages.create({
        model: MODEL,
        max_tokens: maxTokens,
        system,
        tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 3 }],
        output_config: { effort: "low" },
        messages,
      });
      if (msg.stop_reason === "pause_turn") {
        messages.push({ role: "assistant", content: msg.content });
        continue;
      }
      if (msg.stop_reason === "refusal") throw new Error("Model declined this request");
      if (msg.stop_reason === "max_tokens") throw new Error("Answer was cut off");
      // Only the final turn holds the answer; earlier turns are search narration that can contain stray brackets.
      return stripTags(msg.content.filter(b => b.type === "text").map(b => b.text).join(""));
    }
    throw new Error("Search took too many turns");
  });
}

// ── Feed cache: memory + JSON file, stale-while-revalidate ──────────────────
const feeds = {}; // topic -> { items, fetchedAt }
const inflight = new Map(); // topic -> Promise

try {
  if (existsSync(CACHE_FILE)) {
    const saved = JSON.parse(readFileSync(CACHE_FILE, "utf8"));
    for (const id of TOPIC_IDS) if (Array.isArray(saved[id]?.items)) feeds[id] = saved[id];
  }
} catch (e) { console.warn("Feed cache unreadable, starting empty:", e.message); }

function saveFeeds() {
  try {
    const tmp = CACHE_FILE + ".tmp";
    writeFileSync(tmp, JSON.stringify(feeds));
    renameSync(tmp, CACHE_FILE); // atomic swap, so a crash never leaves half a file
  } catch (e) { console.warn("Could not save feed cache:", e.message); }
}

function refreshFeed(topic) {
  if (inflight.has(topic)) return inflight.get(topic);
  const p = (async () => {
    const text = await askClaude(FEED_PROMPT, `Today is ${today()}. Find developing and important stories about: ${topic}.`, 4000, "feed");
    const raw = extractJSON(text, "array");
    const items = Array.isArray(raw) ? raw.map(shapeStory).filter(Boolean) : [];
    if (!items.length) throw new Error("Feed had no stories");
    feeds[topic] = { items: items.slice(0, 5), fetchedAt: Date.now() };
    saveFeeds();
    return feeds[topic];
  })().finally(() => inflight.delete(topic));
  inflight.set(topic, p);
  return p;
}

// ── Briefing cache: 15 minutes per normalized query ─────────────────────────
const briefs = new Map(); // key -> { result, at }
const briefInflight = new Map();

function getBriefing(query) {
  const key = query.toLowerCase();
  const hit = briefs.get(key);
  if (hit && Date.now() - hit.at < BRIEF_TTL_MS) return Promise.resolve(hit.result);
  if (briefInflight.has(key)) return briefInflight.get(key);
  const p = (async () => {
    const text = await askClaude(DETAIL_PROMPT, `Full briefing on this news topic: <topic>${query}</topic>. Today is ${today()}.`, 6000, "brief");
    const result = shapeBriefing(extractJSON(text, "object"));
    if (briefs.size >= 200) briefs.delete(briefs.keys().next().value);
    briefs.set(key, { result, at: Date.now() });
    return result;
  })().finally(() => briefInflight.delete(key));
  briefInflight.set(key, p);
  return p;
}

// ── HTTP ─────────────────────────────────────────────────────────────────────
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", num(process.env.TRUST_PROXY, 0)); // hops in front (1 behind one proxy), so rate limits see the real client IP
app.use(express.json({ limit: "4kb" }));

app.use((req, res, next) => {
  res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://api.anthropic.com https://api.openai.com https://api.x.ai; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
  const origin = req.get("origin");
  if (origin && ALLOWED_ORIGIN && origin === ALLOWED_ORIGIN) {
    res.set({ "Access-Control-Allow-Origin": origin, "Vary": "Origin", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "GET, POST" });
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

const feedLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many requests" } });
const briefLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many briefings. Try again in a few minutes." } });

function sendError(res, e, fallback) {
  if (e instanceof NoKeyError) return res.status(503).json({ error: "This server has no API key set yet." });
  if (e instanceof CapError) return res.status(503).json({ error: "Daily limit reached. Cached stories still show." });
  console.error(fallback, e?.message || e);
  res.status(502).json({ error: fallback });
}

app.get("/api/feed/:topic", feedLimiter, async (req, res) => {
  const topic = req.params.topic;
  if (!TOPIC_IDS.includes(topic)) return res.status(400).json({ error: "Unknown topic" });
  const cached = feeds[topic];
  if (cached) {
    const stale = Date.now() - cached.fetchedAt > FEED_TTL_MS;
    if (stale) refreshFeed(topic).catch(e => console.error(`refresh ${topic}:`, e.message));
    return res.json({ ...cached, refreshing: stale, ttlMs: FEED_TTL_MS });
  }
  try {
    const fresh = await refreshFeed(topic);
    res.json({ ...fresh, refreshing: false, ttlMs: FEED_TTL_MS });
  } catch (e) { sendError(res, e, "Could not load news. Please retry."); }
});

app.post("/api/briefing", briefLimiter, async (req, res) => {
  const query = cleanQuery(req.body?.query);
  if (!query) return res.status(400).json({ error: "Search for 2 to 200 characters." });
  try {
    res.json({ result: await getBriefing(query) });
  } catch (e) { sendError(res, e, "Could not load briefing."); }
});

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

if (process.env.NODE_ENV === "production") {
  const dist = path.join(here, "..", "client", "dist");
  app.use(express.static(dist, { index: false, maxAge: "1h" }));
  app.get("*splat", (req, res) => res.sendFile(path.join(dist, "index.html"), { headers: { "Cache-Control": "no-cache" } }));
}

if (process.env.FEED_CRON === "1") {
  // Off by default: six topics every TTL window is real money.
  setInterval(() => TOPIC_IDS.forEach(t => refreshFeed(t).catch(e => console.error(`cron ${t}:`, e.message))), FEED_TTL_MS);
}

app.listen(PORT, () => console.log(`Factline API on http://localhost:${PORT} (model ${MODEL}, TTL ${FEED_TTL_MS / 60_000} min, cap ${DAILY_CAP}/day)`));
