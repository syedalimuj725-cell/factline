export const TOPIC_IDS = ["world", "politics", "economy", "science", "climate", "technology"];

export function extractJSON(text, type = "object") {
  const clean = text.replace(/```json|```/gi, "").trim();
  const open = type === "array" ? "[" : "{";
  const close = type === "array" ? "]" : "}";
  const start = clean.indexOf(open);
  const end = clean.lastIndexOf(close);
  if (start === -1 || end < start) throw new Error("No JSON");
  return JSON.parse(clean.slice(start, end + 1));
}

// Strip the citation tags web search leaves in text; leave any other "<...>" alone.
export function stripTags(text) {
  return text.replace(/<\/?cite\b[^>]*>/gi, "");
}

export function cleanQuery(q) {
  if (typeof q !== "string") return null;
  const s = q.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim();
  return s.length >= 2 && s.length <= 200 ? s : null;
}

export function today() {
  return new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}

// Promise chain: one Claude call at a time, so parallel topic loads don't trip 429s.
export function makeQueue() {
  let chain = Promise.resolve();
  return fn => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  };
}

// Model output is untrusted: keep only the fields the client renders, in the types it expects.
const str = v => (typeof v === "string" && v.trim() && v !== "null" ? v : null);
const strs = v => (Array.isArray(v) ? v.filter(x => typeof x === "string") : []);
const objs = (v, keys) => (Array.isArray(v) ? v.filter(x => x && typeof x === "object").map(x => Object.fromEntries(keys.map(k => [k, str(x[k]) || ""]))).filter(o => Object.values(o).some(Boolean)) : []);

export function shapeStory(i) {
  if (!i || typeof i !== "object" || !str(i.headline)) return null;
  return {
    headline: i.headline,
    summary: str(i.summary) || "",
    confidence: ["HIGH", "MEDIUM", "LOW"].includes(i.confidence) ? i.confidence : "LOW",
    sources: strs(i.sources),
    timestamp: str(i.timestamp),
    developing: i.developing === true,
  };
}

export function shapeBriefing(r) {
  if (!r || typeof r !== "object" || Array.isArray(r) || !str(r.headline)) throw new Error("Briefing was empty");
  const out = {};
  for (const k of ["headline", "overview", "background", "latestDev", "biggerPicture", "perspectiveDiff", "conflicts", "updatedAt"]) out[k] = str(r[k]);
  for (const k of ["keyFacts", "primarySources", "secondarySources", "verifySources"]) out[k] = strs(r[k]);
  out.timeline = objs(r.timeline, ["date", "event"]);
  out.keyPlayers = objs(r.keyPlayers, ["name", "role", "detail"]);
  out.keyNumbers = objs(r.keyNumbers, ["value", "label"]);
  return out;
}
