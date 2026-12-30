import { useState, useEffect, useRef } from "react";
import { FEED_TTL_MS, BRIEF_TTL_MS, cleanQuery, makeQueue } from "../../shared/core.js";
import { PROVIDERS, PROVIDER_LIST, fetchTopicFeed, fetchStoryBriefing } from "../../shared/providers.js";
import {
  store,
  loadKeySettings,
  saveKeySettings,
  clearKeySettings,
  loadBriefCache,
  saveBriefCache,
} from "./storage.js";

// ── Topics ────────────────────────────────────────────────────────────────────
const TOPICS = [
  { id: "world",      label: "World",      icon: "🌍" },
  { id: "politics",   label: "Politics",   icon: "🏛️" },
  { id: "economy",    label: "Economy",    icon: "📈" },
  { id: "science",    label: "Science",    icon: "🔬" },
  { id: "climate",    label: "Climate",    icon: "🌡️" },
  { id: "technology", label: "Technology", icon: "💻" },
];

const SOURCE_TIERS = { primary: "WIRE", secondary: "INTL", verify: "INDEPENDENT" }; // colors live in the theme

const BOOKMARKS_KEY  = "factline-bookmarks";
const FEED_CACHE_KEY = "factline-feed-cache";

// One provider request at a time in the browser so switching tabs doesn't trip rate limits.
const enqueue = makeQueue();

// ── Themes ────────────────────────────────────────────────────────────────────
const DARK = {
  bg:"#080808", bgHeader:"#0a0a0a", bgCard:"#0e0e0e", bgCardHover:"#111111",
  bgInput:"#0d0d0d", bgInputFocus:"#111111", bgTag:"#161616", bgHint:"#090909",
  bgPanel:"#0a0a0a", bgDeepRow:"#0d0d0d",
  border:"#1e1e1e", borderHover:"#2a2a2a", borderNav:"#1a1a1a", borderHint:"#111111",
  borderPanel:"#222222", borderDeepRow:"#181818", borderLegend:"#111111",
  accent:"#00e5a0", accentDim:"#3f9a74", accentBorder:"#1a3a2a", accentBg:"#0a2a1e", accentBgHover:"#0f3a28",
  text:"#f0f0f0", textSub:"#a3a3a3", textMeta:"#8f8f8f", textDim:"#7d7d7d",
  textFaint:"#7d7d7d", textTicker:"#8f8f8f", textNavActive:"#f0f0f0", textNavInact:"#8f8f8f",
  textSearch:"#d0d0d0", textHint:"#7d7d7d",
  badge: { HIGH:{bg:"#0a3d2e",color:"#00e5a0"}, MEDIUM:{bg:"#2d2a00",color:"#e5c200"}, LOW:{bg:"#3d0a0a",color:"#ff6a24"} },
  yellow:"#e5c200", yellowBg:"#2d2a00", purple:"#a78bfa", purpleBg:"#1a0a3a",
  tiers:{ primary:"#00e5a0", secondary:"#e5c200", verify:"#a78bfa" },
  toggleIcon:"☀", toggleLabel:"LIGHT",
};
const LIGHT = {
  bg:"#f5f1eb", bgHeader:"#ede9e3", bgCard:"#eee9e2", bgCardHover:"#e8e3db",
  bgInput:"#e8e3db", bgInputFocus:"#e2ddd5", bgTag:"#ddd8d0", bgHint:"#ece8e1",
  bgPanel:"#ede9e3", bgDeepRow:"#e8e3db",
  border:"#d8d3cb", borderHover:"#c8c3bb", borderNav:"#d4cfc8", borderHint:"#dedad3",
  borderPanel:"#ccc8c0", borderDeepRow:"#d0cbc3", borderLegend:"#dedad3",
  accent:"#136649", accentDim:"#1f6f55", accentBorder:"#a8d4c0", accentBg:"#d4ede4", accentBgHover:"#c4e2d8",
  text:"#1a1714", textSub:"#4a4540", textMeta:"#625d58", textDim:"#66615c",
  textFaint:"#66615c", textTicker:"#625d58", textNavActive:"#1a1714", textNavInact:"#625d58",
  textSearch:"#2a2520", textHint:"#66615c",
  badge: { HIGH:{bg:"#c8ead9",color:"#1a6a45"}, MEDIUM:{bg:"#f0e8c0",color:"#7a6000"}, LOW:{bg:"#f0d0c0",color:"#8a3000"} },
  yellow:"#7a5c00", yellowBg:"#f0e8c0", purple:"#6d4fc2", purpleBg:"#e6def7",
  tiers:{ primary:"#136649", secondary:"#7a5c00", verify:"#6d4fc2" },
  toggleIcon:"◑", toggleLabel:"DARK",
};

function relativeTime(ts) {
  if (!ts) return null;
  const diff  = Date.now() - new Date(ts).getTime();
  const mins  = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days  = Math.floor(diff / 86400000);
  if (mins  < 2)  return { label:"just now", fresh:true };
  if (mins  < 60) return { label:`${mins}m ago`, fresh:true };
  if (hours < 24) return { label:`${hours}h ago`, fresh:hours < 6 };
  if (days  < 7)  return { label:`${days}d ago`, fresh:false };
  return { label:new Date(ts).toLocaleDateString("en-US",{month:"short",day:"numeric"}), fresh:false };
}

function formatDateStamp(ts) {
  try {
    return new Date(ts).toLocaleDateString("en-US", { month:"short", day:"numeric", year:"numeric" });
  } catch {
    return "earlier";
  }
}

// ── Per-browser caches (feeds 30m, briefings 15m) ────────────────────────────
async function loadFeedCache() {
  try {
    if (!store) return {};
    const r = await store.get(FEED_CACHE_KEY);
    return r ? JSON.parse(r.value) : {};
  } catch { return {}; }
}
async function saveFeedCache() {
  try {
    if (!store) return;
    const toSave = {};
    for (const [k, v] of Object.entries(NEWS_CACHE)) {
      toSave[k] = { items: v.items, fetchedAt: v.fetchedAt, ttlMs: v.ttlMs || FEED_TTL_MS };
    }
    await store.set(FEED_CACHE_KEY, JSON.stringify(toSave));
  } catch {}
}

const NEWS_CACHE     = {};
const FETCHING       = new Set();
const BRIEF_CACHE    = loadBriefCache(BRIEF_TTL_MS);
const BRIEF_INFLIGHT = new Map();

// ── Cross-topic cluster detection ────────────────────────────────────────────
const STOP = new Set(["the","and","for","that","this","with","from","have","been","will","they","their","were","also","after","into","than","more","over","about","when","what","who","which","said","says","amid","even","just","last","year","first","its","can"]);

function keywords(headline) {
  return headline.toLowerCase().split(/[\s\-–,.:;!?'"]+/)
    .filter(w => w.length > 3 && !STOP.has(w) && /^[a-z]+$/.test(w));
}

function buildClusters() {
  const entries = Object.entries(NEWS_CACHE);
  const result  = {};
  for (const [tA, cA] of entries) {
    for (const itemA of (cA.items || [])) {
      const kwA = new Set(keywords(itemA.headline));
      const related = [];
      for (const [tB, cB] of entries) {
        if (tA === tB) continue;
        for (const itemB of (cB.items || [])) {
          const overlap = keywords(itemB.headline).filter(w => kwA.has(w));
          if (overlap.length >= 2) { related.push(tB); break; }
        }
      }
      if (related.length) result[itemA.headline] = [...new Set(related)];
    }
  }
  return result;
}

// ── Bookmark storage ─────────────────────────────────────────────────────────
async function storedBookmarks() {
  try {
    if (!store) return [];
    const r = await store.get(BOOKMARKS_KEY);
    return r ? JSON.parse(r.value) : [];
  } catch { return []; }
}
async function persistBookmarks(bm) {
  try {
    if (!store) return;
    await store.set(BOOKMARKS_KEY, JSON.stringify(bm));
  } catch {}
}

// ── Hooks ─────────────────────────────────────────────────────────────────────
function useIsMobile() {
  const query = "(max-width: 639px)";
  const [mobile, setMobile] = useState(() => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query).matches : false));
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(query);
    const update = () => setMobile(mq.matches);
    update();
    if (mq.addEventListener) {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    mq.addListener(update);
    return () => mq.removeListener(update);
  }, []);
  return mobile;
}

function useCountdown(targetTime) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    if (!targetTime) { setLabel(""); return; }
    const tick = () => {
      const s = Math.max(0, Math.round((targetTime - Date.now()) / 1000));
      setLabel(`${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [targetTime]);
  return label;
}

// Modal behavior: move focus in on open, Escape closes, Tab wraps inside, focus returns to opener.
function useDialog(onClose) {
  const ref = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement;
    ref.current?.focus();
    const onKey = e => {
      if (e.key === "Escape") return close.current();
      if (e.key !== "Tab" || !ref.current) return;
      const f = ref.current.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), [tabindex]:not([tabindex="-1"])');
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); opener?.focus?.(); };
  }, []);
  return ref;
}

// ── Sub-components ────────────────────────────────────────────────────────────
function ConfidenceBadge({ level, T }) {
  const s = T.badge[level] || T.badge.LOW;
  const labels = { HIGH:"VERIFIED", MEDIUM:"REPORTED", LOW:"UNCONFIRMED" };
  return (
    <span style={{ background:s.bg, color:s.color, fontSize:"9px", fontFamily:"'Courier New',monospace", fontWeight:700, letterSpacing:"0.15em", padding:"2px 7px", borderRadius:"2px", border:`1px solid ${s.color}44`, whiteSpace:"nowrap" }}>
      {labels[level]||level}
    </span>
  );
}

function SectionLabel({ children, T }) {
  return <p style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textDim, letterSpacing:"0.14em", marginBottom:"10px", fontWeight:700 }}>{children}</p>;
}

function SourceGroup({ label, sources, T }) {
  const key = SOURCE_TIERS[label] ? label : "verify";
  if (!sources?.length) return null;
  return (
    <div style={{ display:"flex", alignItems:"center", gap:"8px", flexWrap:"wrap" }}>
      <span style={{ fontSize:"9px", fontFamily:"'Courier New',monospace", color:T.tiers[key], letterSpacing:"0.12em", fontWeight:700, flexShrink:0 }}>{SOURCE_TIERS[key]}</span>
      {sources.map((s,i) => (
        <span key={i} style={{ fontSize:"10px", color:T.textMeta, fontFamily:"'Courier New',monospace", background:T.bgTag, padding:"2px 8px", borderRadius:"2px" }}>{s.toUpperCase()}</span>
      ))}
    </div>
  );
}

// ── SettingsPanel (BYOK provider picker, key, optional model, remember/forget) ─
function SettingsPanel({ settings, promptMsg, onSave, onForget, onClose, T, isMobile }) {
  const [vis, setVis] = useState(false);
  const [provider, setProvider] = useState(settings.provider || "claude");
  const [apiKey, setApiKey] = useState(settings.apiKey || "");
  const [models, setModels] = useState(() => ({ ...(settings.models || {}) }));
  const [remember, setRemember] = useState(Boolean(settings.remember));

  useEffect(() => { const t = setTimeout(() => setVis(true), 20); return () => clearTimeout(t); }, []);
  const dialogRef = useDialog(onClose);
  const activeMeta = PROVIDERS[provider] || PROVIDERS.claude;
  const w = isMobile ? "100vw" : "440px";

  function handleSubmit(e) {
    e.preventDefault();
    onSave({ provider, apiKey: apiKey.trim(), models, remember });
  }

  function handleForget() {
    setApiKey("");
    setRemember(false);
    onForget();
  }

  return (
    <div
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position:"fixed", inset:0, zIndex:220, background:"rgba(0,0,0,0.55)", opacity:vis?1:0, transition:"opacity 0.25s" }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        style={{ outline:"none", position:"absolute", right:0, top:0, bottom:0, width:w, maxWidth:"100vw", background:T.bgPanel, borderLeft:`1px solid ${T.borderNav}`, display:"flex", flexDirection:"column", transform:vis?"translateX(0)":"translateX(60px)", transition:"transform 0.3s cubic-bezier(0.16,1,0.3,1)" }}
      >
        <div style={{ padding:"18px 20px", borderBottom:`1px solid ${T.borderNav}`, display:"flex", justifyContent:"space-between", alignItems:"center", flexShrink:0 }}>
          <div>
            <span id="settings-title" style={{ fontSize:"11px", fontFamily:"'Courier New',monospace", color:T.accent, letterSpacing:"0.18em", fontWeight:700 }}>API KEY SETTINGS</span>
            <p style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textDim, marginTop:"3px", letterSpacing:"0.05em" }}>Bring your own key · direct browser calls</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{ color:T.textDim, fontSize:"20px", lineHeight:1, minWidth:"44px", minHeight:"44px", display:"inline-flex", alignItems:"center", justifyContent:"center", transition:"color 0.15s" }}
            onMouseEnter={e => e.currentTarget.style.color=T.text}
            onMouseLeave={e => e.currentTarget.style.color=T.textDim}
          >×</button>
        </div>

        <form onSubmit={handleSubmit} style={{ flex:1, overflowY:"auto", padding:"18px 20px 28px", display:"flex", flexDirection:"column", gap:"18px" }}>
          {promptMsg && (
            <div style={{ padding:"10px 12px", background:T.accentBg, border:`1px solid ${T.accentBorder}`, borderRadius:"3px" }}>
              <p style={{ margin:0, fontSize:"11px", fontFamily:"'Courier New',monospace", color:T.accent, lineHeight:1.5 }}>{promptMsg}</p>
            </div>
          )}

          {/* Provider picker */}
          <div>
            <SectionLabel T={T}>PROVIDER</SectionLabel>
            <div role="group" aria-label="AI provider" style={{ display:"grid", gridTemplateColumns:"repeat(3, minmax(0, 1fr))", gap:"8px" }}>
              {PROVIDER_LIST.map(p => {
                const selected = provider === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => { setProvider(p.id); setApiKey(p.id === settings.provider ? settings.apiKey || "" : ""); }} // never send one provider's key to another
                    style={{
                      minHeight:"48px",
                      padding:"8px 6px",
                      borderRadius:"3px",
                      border:`1px solid ${selected ? T.accent : T.border}`,
                      background:selected ? T.accentBg : T.bgCard,
                      color:selected ? T.accent : T.text,
                      fontFamily:"'Courier New',monospace",
                      fontSize:"11px",
                      fontWeight:700,
                      letterSpacing:"0.08em",
                      display:"flex",
                      flexDirection:"column",
                      alignItems:"center",
                      justifyContent:"center",
                      gap:"3px",
                      transition:"all 0.15s",
                    }}
                  >
                    <span>{p.label.toUpperCase()}</span>
                    {p.needsProxy ? (
                      <span style={{ fontSize:"8px", color:T.yellow, letterSpacing:"0.06em" }}>NEEDS PROXY</span>
                    ) : (
                      <span style={{ fontSize:"9px", color:selected ? T.accent : T.textMeta, fontWeight:400 }}>{p.vendor}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* API key input */}
          <div>
            <label htmlFor="byok-key" style={{ display:"block", fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textDim, letterSpacing:"0.14em", marginBottom:"8px", fontWeight:700 }}>
              {activeMeta.label.toUpperCase()} API KEY
            </label>
            <input
              id="byok-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              placeholder={activeMeta.keyPlaceholder}
              style={{
                width:"100%",
                minHeight:"44px",
                padding:"10px 12px",
                borderRadius:"3px",
                border:`1px solid ${T.border}`,
                background:T.bgInput,
                color:T.textSearch,
                fontFamily:"'Courier New',monospace",
                fontSize:"12px",
              }}
            />
          </div>

          {/* Optional model override */}
          <div>
            <label htmlFor="byok-model" style={{ display:"block", fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textDim, letterSpacing:"0.14em", marginBottom:"8px", fontWeight:700 }}>
              MODEL (OPTIONAL)
            </label>
            <input
              id="byok-model"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={models[provider] || ""}
              onChange={e => setModels(prev => ({ ...prev, [provider]: e.target.value }))}
              placeholder={`Default: ${activeMeta.defaultModel}`}
              style={{
                width:"100%",
                minHeight:"44px",
                padding:"10px 12px",
                borderRadius:"3px",
                border:`1px solid ${T.border}`,
                background:T.bgInput,
                color:T.textSearch,
                fontFamily:"'Courier New',monospace",
                fontSize:"12px",
              }}
            />
          </div>

          {/* Remember checkbox */}
          <label style={{ display:"flex", alignItems:"flex-start", gap:"10px", cursor:"pointer", fontSize:"12px", color:T.textSub, lineHeight:1.45 }}>
            <input
              type="checkbox"
              checked={remember}
              onChange={e => setRemember(e.target.checked)}
              style={{ width:"18px", height:"18px", marginTop:"2px", accentColor:T.accent, flexShrink:0 }}
            />
            <span>Remember key on this device (moves key from sessionStorage to localStorage).</span>
          </label>

          {/* Actions */}
          <div style={{ display:"flex", gap:"10px", flexWrap:"wrap" }}>
            <button
              type="submit"
              style={{
                flex:1,
                minHeight:"44px",
                padding:"10px 14px",
                borderRadius:"3px",
                border:`1px solid ${T.accentBorder}`,
                background:T.accentBg,
                color:T.accent,
                fontFamily:"'Courier New',monospace",
                fontSize:"11px",
                fontWeight:700,
                letterSpacing:"0.12em",
                transition:"background 0.15s",
              }}
              onMouseEnter={e => e.currentTarget.style.background=T.accentBgHover}
              onMouseLeave={e => e.currentTarget.style.background=T.accentBg}
            >
              SAVE SETTINGS
            </button>
            <button
              type="button"
              onClick={handleForget}
              style={{
                minHeight:"44px",
                padding:"10px 14px",
                borderRadius:"3px",
                border:`1px solid ${T.border}`,
                background:"transparent",
                color:T.textMeta,
                fontFamily:"'Courier New',monospace",
                fontSize:"11px",
                fontWeight:700,
                letterSpacing:"0.1em",
                transition:"all 0.15s",
              }}
              onMouseEnter={e => { e.currentTarget.style.borderColor=T.badge.LOW.color; e.currentTarget.style.color=T.badge.LOW.color; }}
              onMouseLeave={e => { e.currentTarget.style.borderColor=T.border; e.currentTarget.style.color=T.textMeta; }}
            >
              FORGET KEY
            </button>
          </div>

          {/* Privacy note */}
          <div style={{ padding:"12px 14px", background:T.bgCard, border:`1px solid ${T.border}`, borderRadius:"3px", fontSize:"11px", fontFamily:"'Georgia',serif", color:T.textSub, lineHeight:1.6 }}>
            Your key stays in this browser and goes straight to <span style={{ fontFamily:"'Courier New',monospace", color:T.text }}>{activeMeta.endpoint.replace("https://", "")}</span>. It is never sent to Factline&apos;s server.
          </div>
        </form>
      </div>
    </div>
  );
}

// ── NewsCard ──────────────────────────────────────────────────────────────────
function NewsCard({ item, index, onDetails, T, isLatest, isBookmarked, onBookmark, clusterTopics, isMobile }) {
  const [visible, setVisible] = useState(false);
  const [hov, setHov] = useState(false);
  useEffect(() => { const t = setTimeout(() => setVisible(true), index * 100); return () => clearTimeout(t); }, [index]);
  const barColor = item.confidence==="HIGH" ? T.badge.HIGH.color : item.confidence==="MEDIUM" ? T.badge.MEDIUM.color : T.badge.LOW.color;
  const time = relativeTime(item.timestamp);
  const pad = isMobile ? "14px 16px" : "20px 24px";

  return (
    <div
      onMouseEnter={() => setHov(true)} onMouseLeave={() => setHov(false)}
      style={{ opacity:visible?1:0, transform:visible?"translateY(0)":"translateY(12px)", transition:"opacity 0.4s cubic-bezier(0.16,1,0.3,1),transform 0.4s,background 0.2s,border-color 0.2s", background:hov?T.bgCardHover:T.bgCard, border:`1px solid ${hov?T.borderHover:T.border}`, borderRadius:"4px", padding:pad, position:"relative", overflow:"hidden" }}
    >
      <div style={{ position:"absolute", left:0, top:0, bottom:0, width:"3px", background:barColor }} />

      {/* Top row */}
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", marginBottom:"8px", gap:"8px" }}>
        <div style={{ display:"flex", alignItems:"flex-start", gap:"6px", flex:1, flexWrap:"wrap" }}>
          {isLatest && <span style={{ fontSize:"9px", fontFamily:"'Courier New',monospace", fontWeight:700, letterSpacing:"0.15em", color:T.accent, background:T.accentBg, border:`1px solid ${T.accentBorder}`, padding:"3px 7px", borderRadius:"2px", whiteSpace:"nowrap", flexShrink:0, animation:"pulse 2s ease-in-out infinite" }}>LATEST</span>}
          {item.developing && <span style={{ fontSize:"9px", fontFamily:"'Courier New',monospace", fontWeight:700, letterSpacing:"0.15em", color:T.yellow, background:T.yellowBg, border:`1px solid ${T.yellow}44`, padding:"3px 7px", borderRadius:"2px", whiteSpace:"nowrap", flexShrink:0, animation:"pulse 2s ease-in-out infinite" }}>DEVELOPING</span>}
          {clusterTopics?.length > 0 && (
            <span style={{ fontSize:"9px", fontFamily:"'Courier New',monospace", color:T.purple, background:T.purpleBg, border:`1px solid ${T.purple}44`, padding:"3px 7px", borderRadius:"2px", whiteSpace:"nowrap", flexShrink:0, letterSpacing:"0.1em" }}>
              ⬡ {clusterTopics.map(t => TOPICS.find(x=>x.id===t)?.label||t).join(" · ")}
            </span>
          )}
        </div>
        <div style={{ display:"flex", alignItems:"center", gap:"8px", flexShrink:0 }}>
          <ConfidenceBadge level={item.confidence} T={T} />
          <button
            onClick={e => { e.stopPropagation(); onBookmark(item); }}
            title={isBookmarked ? "Remove bookmark" : "Save story"}
            aria-label={isBookmarked ? "Remove bookmark" : "Save story"}
            aria-pressed={isBookmarked}
            style={{ fontSize:"14px", lineHeight:1, padding:"2px 4px", color:isBookmarked?T.yellow:T.textDim, background:"transparent", border:"none", cursor:"pointer", transition:"color 0.15s", flexShrink:0 }}
            onMouseEnter={e => e.currentTarget.style.color=T.yellow}
            onMouseLeave={e => e.currentTarget.style.color=isBookmarked?T.yellow:T.textDim}
          >{isBookmarked ? "★" : "☆"}</button>
        </div>
      </div>

      <h3 style={{ margin:"0 0 8px", fontSize:isMobile?"14px":"15px", lineHeight:1.4, fontFamily:"'Georgia',serif", fontWeight:700, color:T.text }}>{item.headline}</h3>
      <p style={{ margin:"0 0 12px", fontSize:"13px", lineHeight:1.7, color:T.textSub, fontFamily:"'Georgia',serif" }}>{item.summary}</p>

      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", flexWrap:"wrap", gap:"8px" }}>
        <div style={{ display:"flex", gap:"6px", flexWrap:"wrap", alignItems:"center" }}>
          {(item.sources||[]).map((s,i) => <span key={i} style={{ fontSize:"10px", color:T.textMeta, fontFamily:"'Courier New',monospace", background:T.bgTag, padding:"2px 8px", borderRadius:"2px" }}>{s.toUpperCase()}</span>)}
          {time && (
            <span style={{ fontSize:"10px", color:T.textDim, fontFamily:"'Courier New',monospace", display:"flex", alignItems:"center", gap:"5px" }}>
              <span style={{ width:"5px", height:"5px", borderRadius:"50%", background:time.fresh?T.accent:T.textDim, display:"inline-block", opacity:time.fresh?1:0.4, animation:time.fresh?"pulse 2s ease-in-out infinite":"none" }} />
              {time.label}
            </span>
          )}
        </div>
        <button
          onClick={() => onDetails(item.headline)}
          style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", letterSpacing:"0.1em", color:T.accentDim, padding:"4px 10px", borderRadius:"2px", border:`1px solid ${T.accentBorder}`, background:"transparent", transition:"all 0.15s", whiteSpace:"nowrap" }}
          onMouseEnter={e => { e.currentTarget.style.color=T.accent; e.currentTarget.style.background=T.accentBg; }}
          onMouseLeave={e => { e.currentTarget.style.color=T.accentDim; e.currentTarget.style.background="transparent"; }}
        >READ MORE →</button>
      </div>
    </div>
  );
}

// ── BookmarksPanel ────────────────────────────────────────────────────────────
function BookmarksPanel({ bookmarks, onRemove, onClearAll, onDetails, onClose, T, isMobile }) {
  const [vis, setVis] = useState(false);
  useEffect(() => { const t = setTimeout(() => setVis(true), 20); return () => clearTimeout(t); }, []);
  const w = isMobile ? "100vw" : "400px";
  const dialogRef = useDialog(onClose);

  return (
    <div
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position:"fixed", inset:0, zIndex:200, background:"rgba(0,0,0,0.55)", opacity:vis?1:0, transition:"opacity 0.25s" }}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="bm-title" tabIndex={-1} style={{ outline:"none", position:"absolute", right:0, top:0, bottom:0, width:w, maxWidth:"100vw", background:T.bgPanel, borderLeft:`1px solid ${T.borderNav}`, display:"flex", flexDirection:"column", transform:vis?"translateX(0)":"translateX(60px)", transition:"transform 0.3s cubic-bezier(0.16,1,0.3,1)" }}>
        <div style={{ padding:"18px 20px", borderBottom:`1px solid ${T.borderNav}`, display:"flex", justifyContent:"space-between", alignItems:"center", flexShrink:0 }}>
          <div>
            <div style={{ display:"flex", alignItems:"center", gap:"8px" }}>
              <span id="bm-title" style={{ fontSize:"11px", fontFamily:"'Courier New',monospace", color:T.yellow, letterSpacing:"0.18em", fontWeight:700 }}>★ SAVED STORIES</span>
              {bookmarks.length > 0 && <span style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textMeta, background:T.bgTag, padding:"1px 7px", borderRadius:"2px" }}>{bookmarks.length}</span>}
            </div>
            <p style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textDim, marginTop:"3px", letterSpacing:"0.06em" }}>Stories flagged for follow-up</p>
          </div>
          <button onClick={onClose} aria-label="Close" style={{ color:T.textDim, fontSize:"20px", lineHeight:1, padding:"4px 8px", transition:"color 0.15s" }}
            onMouseEnter={e => e.currentTarget.style.color=T.text}
            onMouseLeave={e => e.currentTarget.style.color=T.textDim}>×</button>
        </div>

        <div style={{ flex:1, overflowY:"auto", padding:"12px 16px", display:"flex", flexDirection:"column", gap:"8px" }}>
          {bookmarks.length === 0 && (
            <div style={{ padding:"40px 0", textAlign:"center" }}>
              <div style={{ fontSize:"28px", marginBottom:"12px" }}>☆</div>
              <p style={{ fontSize:"11px", fontFamily:"'Courier New',monospace", color:T.textDim, letterSpacing:"0.1em" }}>NO SAVED STORIES YET</p>
              <p style={{ fontSize:"10px", color:T.textFaint, fontFamily:"'Courier New',monospace", marginTop:"6px" }}>Press ☆ on any card to save it here</p>
            </div>
          )}
          {bookmarks.map((item, i) => {
            const time = relativeTime(item.timestamp);
            return (
              <div key={i} style={{ background:T.bgCard, border:`1px solid ${T.border}`, borderLeft:`3px solid ${T.yellow}`, borderRadius:"4px", padding:"12px 14px" }}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:"8px", marginBottom:"6px" }}>
                  <div style={{ display:"flex", gap:"6px", alignItems:"center", flexWrap:"wrap" }}>
                    {item.topic && <span style={{ fontSize:"9px", fontFamily:"'Courier New',monospace", color:T.textMeta, background:T.bgTag, padding:"1px 6px", borderRadius:"2px" }}>{(TOPICS.find(t=>t.id===item.topic)?.label||item.topic).toUpperCase()}</span>}
                    <ConfidenceBadge level={item.confidence} T={T} />
                  </div>
                  <button onClick={() => onRemove(item.headline)} aria-label="Remove bookmark" style={{ color:T.textDim, fontSize:"13px", padding:"0 2px", transition:"color 0.15s" }}
                    onMouseEnter={e => e.currentTarget.style.color=T.badge.LOW.color}
                    onMouseLeave={e => e.currentTarget.style.color=T.textDim}>×</button>
                </div>
                <p style={{ margin:"0 0 6px", fontSize:"13px", fontFamily:"'Georgia',serif", fontWeight:700, color:T.text, lineHeight:1.4 }}>{item.headline}</p>
                <p style={{ margin:"0 0 8px", fontSize:"12px", fontFamily:"'Georgia',serif", color:T.textSub, lineHeight:1.5 }}>{item.summary}</p>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                  {time && <span style={{ fontSize:"10px", color:T.textDim, fontFamily:"'Courier New',monospace" }}>{time.label}</span>}
                  <button
                    onClick={() => { onDetails(item.headline); onClose(); }}
                    style={{ fontSize:"9px", fontFamily:"'Courier New',monospace", letterSpacing:"0.1em", color:T.accentDim, padding:"3px 8px", borderRadius:"2px", border:`1px solid ${T.accentBorder}`, background:"transparent", transition:"all 0.15s" }}
                    onMouseEnter={e => { e.currentTarget.style.color=T.accent; e.currentTarget.style.background=T.accentBg; }}
                    onMouseLeave={e => { e.currentTarget.style.color=T.accentDim; e.currentTarget.style.background="transparent"; }}
                  >BRIEFING →</button>
                </div>
              </div>
            );
          })}
        </div>

        {bookmarks.length > 0 && (
          <div style={{ padding:"12px 16px", borderTop:`1px solid ${T.borderNav}`, flexShrink:0 }}>
            <button
              onClick={onClearAll}
              style={{ width:"100%", padding:"9px", fontSize:"10px", fontFamily:"'Courier New',monospace", letterSpacing:"0.12em", color:T.textDim, border:`1px solid ${T.border}`, borderRadius:"3px", background:"transparent", transition:"all 0.15s" }}
              onMouseEnter={e => { e.currentTarget.style.borderColor=T.badge.LOW.color; e.currentTarget.style.color=T.badge.LOW.color; }}
              onMouseLeave={e => { e.currentTarget.style.borderColor=T.border; e.currentTarget.style.color=T.textDim; }}
            >CLEAR ALL</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── DetailPanel ───────────────────────────────────────────────────────────────
function DetailPanel({ result, query, loading, error, onClose, onOpenSettings, T, isMobile }) {
  const [vis, setVis] = useState(false);
  useEffect(() => { const t = setTimeout(() => setVis(true), 20); return () => clearTimeout(t); }, []);
  const maxH = isMobile ? "100vh" : "90vh";
  const pad  = isMobile ? "18px 16px 48px" : "28px 28px 48px";
  const dialogRef = useDialog(onClose);

  return (
    <div
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position:"fixed", inset:0, zIndex:100, background:"rgba(0,0,0,0.55)", display:"flex", alignItems:"flex-end", justifyContent:"center", opacity:vis?1:0, transition:"opacity 0.25s" }}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="detail-title" tabIndex={-1} style={{ outline:"none", width:"100%", maxWidth:"820px", maxHeight:maxH, overflowY:"auto", background:T.bgPanel, borderTop:`1px solid ${T.borderPanel}`, borderLeft:`1px solid ${T.border}`, borderRight:`1px solid ${T.border}`, borderRadius:"6px 6px 0 0", transform:vis?"translateY(0)":"translateY(40px)", transition:"transform 0.35s cubic-bezier(0.16,1,0.3,1)" }}>
        <div style={{ padding:"16px 20px", borderBottom:`1px solid ${T.borderNav}`, display:"flex", justifyContent:"space-between", alignItems:"center", position:"sticky", top:0, background:T.bgPanel, zIndex:10 }}>
          <span id="detail-title" style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.accent, letterSpacing:"0.2em", fontWeight:700 }}>IN-DEPTH BRIEFING</span>
          <button onClick={onClose} aria-label="Close" style={{ color:T.textDim, fontSize:"20px", lineHeight:1, padding:"2px 8px", transition:"color 0.15s" }}
            onMouseEnter={e => e.currentTarget.style.color=T.text}
            onMouseLeave={e => e.currentTarget.style.color=T.textDim}>×</button>
        </div>
        <div style={{ padding:pad }}>
          <p style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textDim, letterSpacing:"0.12em", marginBottom:"8px" }}>STORY</p>
          <h2 style={{ fontSize:isMobile?"17px":"20px", fontFamily:"'Georgia',serif", fontWeight:700, color:T.text, lineHeight:1.35, marginBottom:"28px" }}>{query}</h2>
          {loading && (
            <div style={{ padding:"40px 0 60px" }}>
              {["Searching wire services...","Checking international outlets...","Assembling briefing..."].map((msg,i) => (
                <div key={i} style={{ fontSize:"11px", fontFamily:"'Courier New',monospace", color:T.textFaint, letterSpacing:"0.15em", marginBottom:"10px", animation:`pulse 1.8s ease-in-out ${i*0.4}s infinite` }}>{msg}</div>
              ))}
            </div>
          )}
          {error && !loading && (
            <div style={{ padding:"20px", background:T.badge.LOW.bg, border:`1px solid ${T.badge.LOW.color}44`, borderRadius:"4px" }}>
              <p style={{ color:T.badge.LOW.color, fontFamily:"'Courier New',monospace", fontSize:"12px", margin:0 }}>{error}</p>
              <button
                type="button"
                onClick={() => { onClose(); onOpenSettings(); }}
                style={{ marginTop:"12px", padding:"8px 14px", border:`1px solid ${T.badge.LOW.color}66`, borderRadius:"2px", color:T.badge.LOW.color, fontSize:"10px", fontFamily:"'Courier New',monospace", letterSpacing:"0.1em", background:"transparent" }}
              >OPEN API SETTINGS</button>
            </div>
          )}
          {result && !loading && (
            <div style={{ display:"flex", flexDirection:"column", gap:"24px" }}>
              <div><SectionLabel T={T}>OVERVIEW</SectionLabel><p style={{ fontSize:"14px", fontFamily:"'Georgia',serif", color:T.textSub, lineHeight:1.8, margin:0 }}>{result.overview}</p></div>
              {result.keyNumbers?.length > 0 && (
                <div>
                  <SectionLabel T={T}>KEY NUMBERS</SectionLabel>
                  <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit,minmax(100px,1fr))", gap:"8px" }}>
                    {result.keyNumbers.map((n,i) => (
                      <div key={i} style={{ background:T.bgDeepRow, border:`1px solid ${T.borderDeepRow}`, borderRadius:"3px", padding:"12px 14px" }}>
                        <div style={{ fontSize:"20px", fontFamily:"'Georgia',serif", fontWeight:700, color:T.accent, marginBottom:"4px" }}>{n.value}</div>
                        <div style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textMeta, letterSpacing:"0.06em" }}>{n.label}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {result.background && <div><SectionLabel T={T}>BACKGROUND</SectionLabel><p style={{ fontSize:"13px", fontFamily:"'Georgia',serif", color:T.textSub, lineHeight:1.75, margin:0, paddingLeft:"14px", borderLeft:`2px solid ${T.border}` }}>{result.background}</p></div>}
              {result.keyFacts?.length > 0 && (
                <div>
                  <SectionLabel T={T}>KEY FACTS</SectionLabel>
                  <div style={{ display:"flex", flexDirection:"column", gap:"8px" }}>
                    {result.keyFacts.map((f,i) => (
                      <div key={i} style={{ display:"flex", gap:"10px", alignItems:"flex-start" }}>
                        <span style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.accent, minWidth:"14px", paddingTop:"3px", flexShrink:0 }}>→</span>
                        <p style={{ margin:0, fontSize:"13px", fontFamily:"'Georgia',serif", color:T.textSub, lineHeight:1.55 }}>{f}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {result.timeline?.length > 0 && (
                <div>
                  <SectionLabel T={T}>TIMELINE</SectionLabel>
                  <div style={{ display:"flex", flexDirection:"column" }}>
                    {result.timeline.map((t,i) => (
                      <div key={i} style={{ display:"flex", gap:"14px", alignItems:"flex-start" }}>
                        <div style={{ display:"flex", flexDirection:"column", alignItems:"center", flexShrink:0 }}>
                          <div style={{ width:"7px", height:"7px", borderRadius:"50%", background:T.accent, marginTop:"4px" }} />
                          {i < result.timeline.length-1 && <div style={{ width:"1px", flex:1, background:T.border, minHeight:"22px" }} />}
                        </div>
                        <div style={{ paddingBottom:i<result.timeline.length-1?"16px":"0", flex:1 }}>
                          <span style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.accent, letterSpacing:"0.08em", fontWeight:700, display:"block", marginBottom:"3px" }}>{t.date}</span>
                          <p style={{ margin:0, fontSize:"13px", fontFamily:"'Georgia',serif", color:T.textSub, lineHeight:1.55 }}>{t.event}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {result.keyPlayers?.length > 0 && (
                <div>
                  <SectionLabel T={T}>KEY PLAYERS</SectionLabel>
                  <div style={{ display:"flex", flexDirection:"column", gap:"8px" }}>
                    {result.keyPlayers.map((p,i) => (
                      <div key={i} style={{ display:"flex", gap:"12px", alignItems:"flex-start", padding:"10px 14px", background:T.bgDeepRow, border:`1px solid ${T.borderDeepRow}`, borderRadius:"3px" }}>
                        <div style={{ flexShrink:0 }}>
                          <div style={{ fontSize:"12px", fontFamily:"'Georgia',serif", fontWeight:700, color:T.text, marginBottom:"2px" }}>{p.name}</div>
                          <div style={{ fontSize:"9px", fontFamily:"'Courier New',monospace", color:T.accent, letterSpacing:"0.1em" }}>{(p.role||"").toUpperCase()}</div>
                        </div>
                        <div style={{ width:"1px", background:T.border, alignSelf:"stretch", flexShrink:0 }} />
                        <p style={{ margin:0, fontSize:"12px", fontFamily:"'Georgia',serif", color:T.textMeta, lineHeight:1.5, flex:1 }}>{p.detail}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {result.latestDev && <div><SectionLabel T={T}>LATEST DEVELOPMENTS</SectionLabel><p style={{ fontSize:"13px", fontFamily:"'Georgia',serif", color:T.textSub, lineHeight:1.75, margin:0 }}>{result.latestDev}</p></div>}
              {result.biggerPicture && (
                <div style={{ padding:"16px 18px", background:T.bgDeepRow, border:`1px solid ${T.border}`, borderLeft:`3px solid ${T.accent}`, borderRadius:"3px" }}>
                  <SectionLabel T={T}>BIGGER PICTURE</SectionLabel>
                  <p style={{ fontSize:"13px", fontFamily:"'Georgia',serif", color:T.textSub, lineHeight:1.75, margin:0 }}>{result.biggerPicture}</p>
                </div>
              )}
              {result.perspectiveDiff && result.perspectiveDiff !== "null" && (
                <div style={{ padding:"16px 18px", background:T.bgDeepRow, border:`1px solid ${T.border}`, borderLeft:`3px solid ${T.purple}`, borderRadius:"3px" }}>
                  <SectionLabel T={T}>WESTERN VS. NON-WESTERN FRAMING</SectionLabel>
                  <p style={{ fontSize:"13px", fontFamily:"'Georgia',serif", color:T.textSub, lineHeight:1.75, margin:0 }}>{result.perspectiveDiff}</p>
                </div>
              )}
              {result.conflicts && result.conflicts !== "null" && (
                <div style={{ padding:"12px 16px", background:T.bgDeepRow, border:`1px solid ${T.yellow}33`, borderLeft:`3px solid ${T.yellow}66`, borderRadius:"3px" }}>
                  <SectionLabel T={T}>SOURCE CONFLICTS</SectionLabel>
                  <p style={{ margin:0, fontSize:"12px", fontFamily:"'Georgia',serif", color:T.textMeta, lineHeight:1.55 }}>{result.conflicts}</p>
                </div>
              )}
              <div style={{ paddingTop:"8px", borderTop:`1px solid ${T.border}`, display:"flex", flexDirection:"column", gap:"8px" }}>
                <SectionLabel T={T}>SOURCES USED</SectionLabel>
                <SourceGroup label="primary"   sources={result.primarySources}   T={T} />
                <SourceGroup label="secondary" sources={result.secondarySources} T={T} />
                <SourceGroup label="verify"    sources={result.verifySources}    T={T} />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Ticker ────────────────────────────────────────────────────────────────────
function Ticker({ items, T }) {
  if (!items.length) return null;
  const text = items.map(i => i.headline).join("  ///  ");
  return (
    <div className="ticker" aria-hidden="true" style={{ background:T.bgHeader, borderBottom:`1px solid ${T.borderNav}`, overflow:"hidden", whiteSpace:"nowrap", padding:"7px 0" }}>
      <div style={{ display:"inline-block", animation:"ticker 45s linear infinite", fontFamily:"'Courier New',monospace", fontSize:"11px", color:T.textTicker, letterSpacing:"0.05em" }}>
        {text}&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;{text}
      </div>
    </div>
  );
}

// ── App ───────────────────────────────────────────────────────────────────────
export default function App() {
  const isMobile   = useIsMobile();
  const [light, setLight] = useState(false);
  const T = light ? LIGHT : DARK;

  const [byok, setByok] = useState(() => loadKeySettings());
  const byokRef = useRef(byok);
  byokRef.current = byok;
  const hasKey = Boolean(byok.apiKey && byok.apiKey.trim());
  const activeProviderMeta = PROVIDERS[byok.provider] || PROVIDERS.claude;

  const [settingsOpen,   setSettingsOpen]   = useState(false);
  const [settingsPrompt, setSettingsPrompt] = useState("");

  const [activeTopic,    setActiveTopic]   = useState("world");
  const [newsItems,      setNewsItems]     = useState([]);
  const [newsLoading,    setNewsLoading]   = useState(false);
  const [newsError,      setNewsError]     = useState(null);
  const [lastUpdated,    setLastUpdated]   = useState(null);
  const [nextRefreshAt,  setNextRefreshAt] = useState(null);
  const [clusters,       setClusters]      = useState({});
  const [topicStatus,    setTopicStatus]   = useState({});
  const [cacheLoaded,    setCacheLoaded]   = useState(false);

  const [bookmarks,      setBookmarks]     = useState([]);
  const [bookmarksOpen,  setBookmarksOpen] = useState(false);

  const [panel,         setPanel]         = useState({ open:false, query:"", result:null, loading:false, error:null });
  const [searchQuery,   setSearchQuery]   = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const searchRef = useRef(null);

  const nextRefreshLabel = useCountdown(hasKey ? (nextRefreshAt || 0) : 0);

  const activeTopicRef = useRef(activeTopic);
  activeTopicRef.current = activeTopic;

  function activeConfig() {
    const cur = byokRef.current;
    return {
      provider: cur.provider || "claude",
      apiKey: (cur.apiKey || "").trim(),
      model: (cur.models && cur.models[cur.provider]) || "",
    };
  }

  function openSettings(msg = "") {
    setSettingsPrompt(msg);
    setSettingsOpen(true);
  }

  // ── Startup: restore local cache & bookmarks, then load active topic if key is set ─
  useEffect(() => {
    async function startup() {
      const bm = await storedBookmarks();
      setBookmarks(bm);

      const stored = await loadFeedCache();
      const now    = Date.now();
      if (Object.keys(stored).length > 0) {
        for (const [topic, data] of Object.entries(stored)) {
          if (Array.isArray(data?.items)) NEWS_CACHE[topic] = data;
        }
        const t = activeTopicRef.current;
        if (NEWS_CACHE[t]) {
          setNewsItems(NEWS_CACHE[t].items);
          setLastUpdated(new Date(NEWS_CACHE[t].fetchedAt));
          setNextRefreshAt(NEWS_CACHE[t].fetchedAt + (NEWS_CACHE[t].ttlMs || FEED_TTL_MS));
        }
        setClusters(buildClusters());
      }
      setCacheLoaded(true);

      const t = activeTopicRef.current;
      const cached = NEWS_CACHE[t];
      if (!byokRef.current.apiKey) return;
      if (!cached || now - cached.fetchedAt > (cached.ttlMs || FEED_TTL_MS)) {
        await loadNews(t, true, !!cached);
      }
    }
    startup();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Settings actions ────────────────────────────────────────────────────────
  function handleSaveSettings(next) {
    saveKeySettings(next);
    setByok(next);
    byokRef.current = next;
    setSettingsOpen(false);
    setSettingsPrompt("");
    setNewsError(null);
    if (next.apiKey) {
      const t = activeTopicRef.current;
      const cached = NEWS_CACHE[t];
      const stale = !cached || Date.now() - cached.fetchedAt > (cached.ttlMs || FEED_TTL_MS);
      if (stale) loadNews(t, true, !!cached);
    }
  }

  function handleForgetKey() {
    clearKeySettings();
    setByok(prev => {
      const next = { ...prev, apiKey: "", remember: false };
      byokRef.current = next;
      return next;
    });
    setNewsError(null);
  }

  // ── Toggle bookmark ─────────────────────────────────────────────────────────
  function toggleBookmark(item) {
    setBookmarks(prev => {
      const exists = prev.some(b => b.headline === item.headline);
      const next   = exists
        ? prev.filter(b => b.headline !== item.headline)
        : [...prev, { ...item, topic: activeTopic, savedAt: new Date().toISOString() }];
      persistBookmarks(next);
      return next;
    });
  }

  function clearBookmarks() {
    setBookmarks([]);
    persistBookmarks([]);
  }

  function removeBookmark(headline) {
    setBookmarks(prev => {
      const next = prev.filter(b => b.headline !== headline);
      persistBookmarks(next);
      return next;
    });
  }

  // ── Fetch news directly from chosen provider (queued, cached 30m per browser) ─
  async function loadNews(topic, force = false, background = false) {
    const cfg = activeConfig();
    if (!force && NEWS_CACHE[topic]) {
      if (topic === activeTopicRef.current) {
        setNewsItems(NEWS_CACHE[topic].items);
        setLastUpdated(new Date(NEWS_CACHE[topic].fetchedAt));
        setNextRefreshAt(NEWS_CACHE[topic].fetchedAt + (NEWS_CACHE[topic].ttlMs || FEED_TTL_MS));
      }
      return;
    }
    if (!cfg.apiKey) {
      if (!background) openSettings("Add an API key to fetch live stories.");
      return;
    }
    if (FETCHING.has(topic)) {
      if (!background && topic === activeTopicRef.current) setNewsLoading(true);
      return;
    }
    FETCHING.add(topic);
    setTopicStatus(s => ({ ...s, [topic]: "loading" }));
    if (!background && topic === activeTopicRef.current) {
      setNewsLoading(true);
      setNewsError(null);
    }
    try {
      const { items, fetchedAt } = await enqueue(() => fetchTopicFeed(cfg, topic));
      NEWS_CACHE[topic] = { items, fetchedAt, ttlMs: FEED_TTL_MS };
      saveFeedCache();
      setClusters(buildClusters());
      setTopicStatus(s => ({ ...s, [topic]: "ready" }));
      if (topic === activeTopicRef.current) {
        setNewsItems(items);
        setLastUpdated(new Date(fetchedAt));
        setNextRefreshAt(fetchedAt + FEED_TTL_MS);
        setNewsLoading(false);
        setNewsError(null);
      }
    } catch (e) {
      setTopicStatus(s => ({ ...s, [topic]: "error" }));
      if (topic === activeTopicRef.current) {
        setNewsLoading(false);
        if (!background || !NEWS_CACHE[topic]) setNewsError(e.message || "Could not load news. Please retry.");
      }
    } finally {
      FETCHING.delete(topic);
    }
  }

  // Auto-refresh active topic when stale (only when tab visible and a key is set)
  useEffect(() => {
    const id = setInterval(() => {
      const t = activeTopicRef.current;
      const cached = NEWS_CACHE[t];
      if (document.visibilityState !== "visible" || !byokRef.current.apiKey) return;
      if (!cached || Date.now() - cached.fetchedAt > (cached.ttlMs || FEED_TTL_MS)) {
        loadNews(t, true, !!cached);
      }
    }, 60_000);
    return () => clearInterval(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Topic switch — show browser cache immediately; fetch if key is set and missing/stale
  useEffect(() => {
    if (!cacheLoaded) return;
    setNewsError(null);
    setNewsLoading(false);
    if (NEWS_CACHE[activeTopic]) {
      setNewsItems(NEWS_CACHE[activeTopic].items);
      setLastUpdated(new Date(NEWS_CACHE[activeTopic].fetchedAt));
      setNextRefreshAt(NEWS_CACHE[activeTopic].fetchedAt + (NEWS_CACHE[activeTopic].ttlMs || FEED_TTL_MS));
      const elapsed = Date.now() - NEWS_CACHE[activeTopic].fetchedAt;
      if (byokRef.current.apiKey && elapsed > (NEWS_CACHE[activeTopic].ttlMs || FEED_TTL_MS)) {
        loadNews(activeTopic, true, true);
      }
    } else {
      setNewsItems([]);
      setNextRefreshAt(null);
      if (byokRef.current.apiKey) loadNews(activeTopic, false, false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTopic, cacheLoaded]);

  // Detail panel — browser-direct briefing with 15m per-browser cache + AbortController
  const detailReqRef = useRef(0);
  const detailAbortRef = useRef(null);
  const detailKeyRef = useRef(null);

  function closeDetails() {
    detailReqRef.current++;
    if (detailAbortRef.current) {
      detailAbortRef.current.abort();
      detailAbortRef.current = null;
    }
    if (detailKeyRef.current) {
      BRIEF_INFLIGHT.delete(detailKeyRef.current);
      detailKeyRef.current = null;
    }
    setPanel(prev => ({ ...prev, open:false, loading:false }));
  }

  async function openDetails(rawQuery) {
    const query = cleanQuery(rawQuery);
    if (!query) return;

    const key = query.toLowerCase();
    const hit = BRIEF_CACHE[key];
    if (hit && Date.now() - hit.at < BRIEF_TTL_MS) {
      setPanel({ open:true, query, result:hit.result, loading:false, error:null });
      setSearchQuery("");
      return;
    }

    const cfg = activeConfig();
    if (!cfg.apiKey) {
      openSettings("Add an API key to generate a sourced briefing.");
      return;
    }

    const req = ++detailReqRef.current;
    if (detailAbortRef.current) detailAbortRef.current.abort();
    if (detailKeyRef.current) BRIEF_INFLIGHT.delete(detailKeyRef.current);
    const ac = new AbortController();
    detailAbortRef.current = ac;
    detailKeyRef.current = key;

    setPanel({ open:true, query, result:null, loading:true, error:null });
    setSearchQuery("");

    try {
      let p = BRIEF_INFLIGHT.get(key);
      if (!p) {
        p = enqueue(() => fetchStoryBriefing(cfg, query, { signal: ac.signal }))
          .then(result => {
            BRIEF_CACHE[key] = { result, at: Date.now() };
            saveBriefCache(BRIEF_CACHE);
            return result;
          })
          .finally(() => BRIEF_INFLIGHT.delete(key));
        BRIEF_INFLIGHT.set(key, p);
      }
      const result = await p;
      if (req === detailReqRef.current) setPanel(prev => ({ ...prev, result, loading:false }));
    } catch (e) {
      if (req === detailReqRef.current) {
        setPanel(prev => ({ ...prev, loading:false, error:e.message || "Could not load briefing." }));
      }
    }
  }

  function refreshTopic() {
    if (!byokRef.current.apiKey) {
      openSettings("Add an API key to refresh stories.");
      return;
    }
    setNewsError(null);
    loadNews(activeTopic, true);
  }

  const todayStart = new Date(); todayStart.setHours(0,0,0,0);
  const currentNews = [...newsItems].sort((a,b) => {
    const now=Date.now(), fiveH=5*3600000;
    const aT=new Date(a.timestamp||0).getTime(), bT=new Date(b.timestamp||0).getTime();
    const aFresh=now-aT<fiveH, bFresh=now-bT<fiveH;
    const aToday=aT>=todayStart.getTime(), bToday=bT>=todayStart.getTime();
    if(aFresh&&!bFresh) return -1; if(!aFresh&&bFresh) return 1;
    if(aToday&&!bToday) return -1; if(!aToday&&bToday) return 1;
    return bT-aT;
  });
  const allHeadlines = Object.values(NEWS_CACHE).flatMap(c => c.items || []);
  const activeMeta   = TOPICS.find(t => t.id === activeTopic);
  const activeCached = NEWS_CACHE[activeTopic];

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div style={{ minHeight:"100vh", background:T.bg, color:T.text, fontFamily:"sans-serif", transition:"background 0.35s,color 0.35s" }}>
      <style>{`
        @keyframes ticker { from{transform:translateX(0)} to{transform:translateX(-50%)} }
        @keyframes pulse  { 0%,100%{opacity:1} 50%{opacity:0.3} }
        @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } .ticker { display: none; } }
        *{box-sizing:border-box;margin:0;padding:0}
        ::-webkit-scrollbar{width:4px}
        ::-webkit-scrollbar-thumb{background:#88888844;border-radius:2px}
        button{cursor:pointer;border:none;background:none}
        input{outline:none}
        :focus-visible{outline:2px solid ${T.accent};outline-offset:2px}
        a{text-decoration:none}
      `}</style>

      {/* ── Header ── */}
      <header style={{ padding:isMobile?"12px 16px":"16px 32px", borderBottom:`1px solid ${T.borderNav}`, background:T.bgHeader, display:"flex", flexDirection:isMobile?"column":"row", gap:isMobile?"10px":"16px", alignItems:isMobile?"stretch":"center" }}>

        {/* Top row on mobile: logo + controls */}
        <div style={{ display:"flex", alignItems:"center", gap:"8px", flexWrap:"wrap" }}>
          <span style={{ fontSize:"11px", fontFamily:"'Courier New',monospace", color:T.accent, letterSpacing:"0.2em", fontWeight:700 }}>FACTLINE</span>
          <span style={{ width:"6px", height:"6px", borderRadius:"50%", background:T.accent, display:"inline-block", animation:"pulse 2s ease-in-out infinite" }} />
          <span style={{ fontSize:"10px", color:T.textFaint, fontFamily:"'Courier New',monospace", letterSpacing:"0.1em" }}>NO SPIN</span>

          {isMobile && (
            <div style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:"6px" }}>
              <button
                onClick={() => openSettings()}
                aria-label={hasKey ? `API key settings (${activeProviderMeta.label})` : "Add API key"}
                style={{ display:"flex", alignItems:"center", gap:"5px", padding:"6px 10px", borderRadius:"3px", border:`1px solid ${hasKey ? T.accentBorder : T.accent}`, background:hasKey ? T.accentBg : "transparent", color:T.accent, fontSize:"10px", fontFamily:"'Courier New',monospace", letterSpacing:"0.08em", fontWeight:700, transition:"all 0.2s" }}
              >
                <span>{hasKey ? activeProviderMeta.label.toUpperCase() : "ADD KEY"}</span>
              </button>
              <button
                onClick={() => setBookmarksOpen(true)}
                aria-label={`Saved stories (${bookmarks.length})`}
                style={{ display:"flex", alignItems:"center", gap:"4px", padding:"6px 9px", borderRadius:"3px", border:`1px solid ${bookmarks.length?T.yellow:T.border}`, background:bookmarks.length?T.yellowBg:"transparent", color:bookmarks.length?T.yellow:T.textMeta, fontSize:"10px", fontFamily:"'Courier New',monospace", letterSpacing:"0.1em", fontWeight:700, transition:"all 0.2s" }}
              >★{bookmarks.length > 0 ? ` ${bookmarks.length}` : ""}</button>
              <button
                onClick={() => setLight(l => !l)}
                aria-label="Toggle light and dark theme"
                style={{ padding:"6px 9px", borderRadius:"3px", border:`1px solid ${T.border}`, background:T.bgCard, color:T.textMeta, fontSize:"13px", transition:"all 0.2s" }}
              >{T.toggleIcon}</button>
            </div>
          )}
        </div>

        {/* Search bar */}
        <div style={{ flex:1, display:"flex", alignItems:"center", gap:"0", border:`1px solid ${searchFocused?T.accentBorder:T.border}`, borderRadius:"3px", background:searchFocused?T.bgInputFocus:T.bgInput, transition:"all 0.2s", maxWidth:isMobile?"100%":"420px" }}>
          <span style={{ padding:"0 10px", fontSize:"12px", color:T.textDim, flexShrink:0 }}>⌕</span>
          <input
            ref={searchRef}
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            onKeyDown={e => e.key==="Enter" && searchQuery.trim() && openDetails(searchQuery.trim())}
            placeholder="Search any story..."
            aria-label="Search any story"
            maxLength={200}
            style={{ flex:1, minWidth:0, background:"transparent", border:"none", padding:"10px 0", fontSize:"12px", color:T.textSearch, fontFamily:"'Courier New',monospace", letterSpacing:"0.03em" }}
          />
          <button
            onClick={() => searchQuery.trim() && openDetails(searchQuery.trim())}
            aria-label="Search"
            style={{ padding:"9px 16px", fontSize:"10px", fontFamily:"'Courier New',monospace", letterSpacing:"0.15em", fontWeight:700, color:T.accent, background:T.accentBg, borderLeft:`1px solid ${T.accentBorder}`, whiteSpace:"nowrap", transition:"all 0.15s" }}
            onMouseEnter={e => e.currentTarget.style.background=T.accentBgHover}
            onMouseLeave={e => e.currentTarget.style.background=T.accentBg}
          >GO</button>
        </div>

        {/* Desktop: right controls */}
        {!isMobile && (
          <div style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:"10px", flexShrink:0 }}>
            <span style={{ fontSize:"10px", color:T.textFaint, fontFamily:"'Courier New',monospace" }}>
              {lastUpdated ? `UPDATED ${lastUpdated.toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})}` : "BYOK"}
            </span>

            <button
              onClick={() => openSettings()}
              aria-label={hasKey ? `API key settings (${activeProviderMeta.label})` : "Add API key"}
              style={{ display:"flex", alignItems:"center", gap:"7px", padding:"6px 12px", borderRadius:"3px", border:`1px solid ${hasKey ? T.accentBorder : T.accent}`, background:hasKey ? T.accentBg : T.bgCard, color:T.accent, fontSize:"10px", fontFamily:"'Courier New',monospace", letterSpacing:"0.12em", fontWeight:700, transition:"all 0.2s" }}
              onMouseEnter={e => { e.currentTarget.style.background=T.accentBgHover; }}
              onMouseLeave={e => { e.currentTarget.style.background=hasKey ? T.accentBg : T.bgCard; }}
            >
              <span>{hasKey ? "●" : "+"}</span>
              <span>{hasKey ? activeProviderMeta.label.toUpperCase() : "ADD KEY"}</span>
            </button>

            <button
              onClick={() => setBookmarksOpen(true)}
              aria-label={`Saved stories (${bookmarks.length})`}
              style={{ display:"flex", alignItems:"center", gap:"7px", padding:"6px 12px", borderRadius:"3px", border:`1px solid ${bookmarks.length?T.yellow:T.border}`, background:bookmarks.length?T.yellowBg:T.bgCard, color:bookmarks.length?T.yellow:T.textMeta, fontSize:"10px", fontFamily:"'Courier New',monospace", letterSpacing:"0.12em", fontWeight:700, transition:"all 0.2s" }}
              onMouseEnter={e => { e.currentTarget.style.borderColor=T.yellow; e.currentTarget.style.color=T.yellow; }}
              onMouseLeave={e => { e.currentTarget.style.borderColor=bookmarks.length?T.yellow:T.border; e.currentTarget.style.color=bookmarks.length?T.yellow:T.textMeta; }}
            >
              <span>★</span>
              <span>SAVED{bookmarks.length > 0 ? ` · ${bookmarks.length}` : ""}</span>
            </button>

            <button
              onClick={() => setLight(l => !l)}
              aria-label="Toggle light and dark theme"
              style={{ display:"flex", alignItems:"center", gap:"7px", padding:"6px 12px", borderRadius:"3px", border:`1px solid ${T.border}`, background:T.bgCard, color:T.textMeta, fontSize:"10px", fontFamily:"'Courier New',monospace", letterSpacing:"0.12em", fontWeight:700, transition:"all 0.2s" }}
              onMouseEnter={e => { e.currentTarget.style.borderColor=T.accent; e.currentTarget.style.color=T.accent; }}
              onMouseLeave={e => { e.currentTarget.style.borderColor=T.border; e.currentTarget.style.color=T.textMeta; }}
            >
              <span style={{ fontSize:"13px", lineHeight:1 }}>{T.toggleIcon}</span>
              <span>{T.toggleLabel}</span>
            </button>
          </div>
        )}
      </header>

      {allHeadlines.length > 0 && !isMobile && <Ticker items={allHeadlines} T={T} />}

      {/* ── Nav ── */}
      <nav style={{ display:"flex", borderBottom:`1px solid ${T.borderNav}`, padding:isMobile?"0 8px":"0 32px", overflowX:"auto", background:T.bgHeader, WebkitOverflowScrolling:"touch" }}>
        {TOPICS.map(t => (
          <button key={t.id} onClick={() => setActiveTopic(t.id)} aria-label={t.label} aria-current={activeTopic===t.id ? "page" : undefined}
            style={{ padding:isMobile?"11px 10px":"13px 16px", fontSize:isMobile?"10px":"11px", letterSpacing:isMobile?"0.05em":"0.12em", fontFamily:"'Courier New',monospace", fontWeight:700, color:activeTopic===t.id?T.textNavActive:T.textNavInact, borderBottom:activeTopic===t.id?`2px solid ${T.accent}`:"2px solid transparent", transition:"all 0.2s", whiteSpace:"nowrap", flexShrink:0, display:"flex", alignItems:"center", gap:"5px" }}>
            {isMobile ? t.icon : `${t.icon} ${t.label.toUpperCase()}`}
            {topicStatus[t.id] === "loading" && (
              <span style={{ width:"5px", height:"5px", borderRadius:"50%", background:T.accent, display:"inline-block", animation:"pulse 1s ease-in-out infinite", flexShrink:0 }} />
            )}
            {topicStatus[t.id] === "ready" && NEWS_CACHE[t.id] && activeTopic !== t.id && (
              <span style={{ width:"5px", height:"5px", borderRadius:"50%", background:T.accent, display:"inline-block", opacity:0.4, flexShrink:0 }} />
            )}
          </button>
        ))}
        <button onClick={refreshTopic} aria-label="Refresh stories"
          style={{ marginLeft:"auto", padding:isMobile?"11px 10px":"13px 16px", fontSize:"10px", letterSpacing:"0.1em", fontFamily:"'Courier New',monospace", color:T.textFaint, transition:"color 0.2s", flexShrink:0 }}
          onMouseEnter={e => e.currentTarget.style.color=T.accent}
          onMouseLeave={e => e.currentTarget.style.color=T.textFaint}>
          ↻
        </button>
      </nav>

      {/* Hint bar */}
      {!isMobile && (
        <div style={{ background:T.bgHint, borderBottom:`1px solid ${T.borderHint}`, padding:"7px 32px", display:"flex", justifyContent:"space-between", alignItems:"center" }}>
          <span style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textHint, letterSpacing:"0.08em" }}>
            READ MORE → for in-depth briefing · ★ to save stories · ⬡ cross-topic stories flagged · bring your own key
          </span>
          {hasKey && nextRefreshAt && (
            <span style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textFaint, letterSpacing:"0.06em", flexShrink:0, marginLeft:"16px" }}>
              <span style={{ color:T.accent }}>●</span> next refresh {nextRefreshLabel}
            </span>
          )}
        </div>
      )}

      {/* ── Main ── */}
      <main style={{ maxWidth:"760px", margin:"0 auto", padding:isMobile?"16px 12px 60px":"28px 24px 60px" }}>

        {/* Section header */}
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:isMobile?"flex-start":"center", marginBottom:"20px", gap:"8px" }}>
          <div>
            <h2 style={{ fontSize:isMobile?"18px":"22px", fontFamily:"'Georgia',serif", fontWeight:700, color:T.text, letterSpacing:"-0.02em" }}>
              {activeMeta?.icon} {activeMeta?.label} News
            </h2>
            <p style={{ fontSize:"10px", color:T.textDim, fontFamily:"'Courier New',monospace", marginTop:"3px", display:"flex", alignItems:"center", gap:"6px", flexWrap:"wrap" }}>
              {isMobile ? "Wire-first · developing first" : "Wire-first · cross-referenced · developing stories first"}
              {topicStatus[activeTopic] === "loading" && NEWS_CACHE[activeTopic] && (
                <span style={{ fontSize:"9px", color:T.accent, fontFamily:"'Courier New',monospace", letterSpacing:"0.1em", animation:"pulse 1.5s ease-in-out infinite" }}>· REFRESHING</span>
              )}
            </p>
          </div>
          {!isMobile && (
            <div style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textFaint, textAlign:"right", flexShrink:0 }}>
              {new Date().toLocaleDateString("en-US",{weekday:"long",year:"numeric",month:"long",day:"numeric"}).toUpperCase()}
            </div>
          )}
        </div>

        {/* Dated banner when showing cached local stories without an active key */}
        {!hasKey && !newsLoading && currentNews.length > 0 && activeCached?.fetchedAt && (
          <div style={{ marginBottom:"14px", padding:"12px 16px", background:T.bgCard, border:`1px solid ${T.accentBorder}`, borderRadius:"4px", display:"flex", justifyContent:"space-between", alignItems:"center", gap:"12px", flexWrap:"wrap" }}>
            <span style={{ fontSize:"11px", fontFamily:"'Courier New',monospace", color:T.textSub }}>
              Cached from {formatDateStamp(activeCached.fetchedAt)}. Add your own key for today&apos;s news.
            </span>
            <button
              type="button"
              onClick={() => openSettings()}
              style={{ minHeight:"36px", padding:"6px 12px", border:`1px solid ${T.accentBorder}`, borderRadius:"3px", background:T.accentBg, color:T.accent, fontSize:"10px", fontFamily:"'Courier New',monospace", fontWeight:700, letterSpacing:"0.1em" }}
            >ADD KEY</button>
          </div>
        )}

        {/* Empty state before a key is entered */}
        {!hasKey && !newsLoading && !newsError && currentNews.length === 0 && (
          <div style={{ background:T.bgCard, border:`1px solid ${T.border}`, borderRadius:"4px", padding:isMobile?"24px 18px":"36px 28px" }}>
            <p style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.accent, letterSpacing:"0.16em", fontWeight:700, marginBottom:"10px" }}>BRING YOUR OWN API KEY</p>
            <h3 style={{ fontSize:isMobile?"18px":"21px", fontFamily:"'Georgia',serif", fontWeight:700, color:T.text, lineHeight:1.35, marginBottom:"10px" }}>
              Add an API key to load live {activeMeta?.label.toLowerCase()} news
            </h3>
            <p style={{ fontSize:"13.5px", fontFamily:"'Georgia',serif", color:T.textSub, lineHeight:1.7, maxWidth:"56ch", marginBottom:"18px" }}>
              Choose Claude, OpenAI, or Grok in Settings. Requests go straight from your browser to the provider with web search enabled. Your key stays in sessionStorage by default and is never sent to Factline&apos;s server.
            </p>
            <button
              type="button"
              onClick={() => openSettings()}
              style={{ minHeight:"44px", padding:"10px 18px", borderRadius:"3px", border:`1px solid ${T.accentBorder}`, background:T.accentBg, color:T.accent, fontFamily:"'Courier New',monospace", fontSize:"11px", fontWeight:700, letterSpacing:"0.12em", transition:"background 0.15s" }}
              onMouseEnter={e => e.currentTarget.style.background=T.accentBgHover}
              onMouseLeave={e => e.currentTarget.style.background=T.accentBg}
            >OPEN API SETTINGS →</button>
          </div>
        )}

        {newsLoading && (
          <div style={{ textAlign:"center", padding:"60px 0" }}>
            <div style={{ fontSize:"11px", fontFamily:"'Courier New',monospace", color:T.textDim, letterSpacing:"0.2em", animation:"pulse 1.5s ease-in-out infinite" }}>
              SEARCHING WITH {activeProviderMeta.label.toUpperCase()}...
            </div>
            <div style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textFaint, marginTop:"10px", letterSpacing:"0.1em" }}>AP · REUTERS · AFP · AL JAZEERA · BBC · GUARDIAN · FT</div>
          </div>
        )}

        {newsError && !newsLoading && (
          <div style={{ background:T.badge.LOW.bg, border:`1px solid ${T.badge.LOW.color}44`, borderRadius:"4px", padding:"20px", textAlign:"center" }}>
            <p style={{ color:T.badge.LOW.color, fontSize:"12px", fontFamily:"'Courier New',monospace" }}>{newsError}</p>
            <div style={{ marginTop:"12px", display:"flex", justifyContent:"center", gap:"10px", flexWrap:"wrap" }}>
              <button onClick={refreshTopic} style={{ minHeight:"40px", padding:"8px 18px", border:`1px solid ${T.badge.LOW.color}66`, borderRadius:"2px", color:T.badge.LOW.color, fontSize:"11px", fontFamily:"'Courier New',monospace", letterSpacing:"0.1em", background:"transparent" }}>RETRY</button>
              <button onClick={() => openSettings()} style={{ minHeight:"40px", padding:"8px 18px", border:`1px solid ${T.badge.LOW.color}66`, borderRadius:"2px", color:T.badge.LOW.color, fontSize:"11px", fontFamily:"'Courier New',monospace", letterSpacing:"0.1em", background:"transparent" }}>SETTINGS</button>
            </div>
          </div>
        )}

        {!newsLoading && !newsError && currentNews.length > 0 && (
          <div style={{ display:"flex", flexDirection:"column", gap:"10px" }}>
            {currentNews.map((item,i) => {
              const isLatest     = i===0 && item.timestamp && new Date(item.timestamp).getTime()>=todayStart.getTime();
              const isBookmarked = bookmarks.some(b => b.headline === item.headline);
              const clusterTopics = clusters[item.headline] || [];
              return (
                <NewsCard
                  key={item.headline || i} item={item} index={i}
                  onDetails={openDetails} T={T}
                  isLatest={isLatest}
                  isBookmarked={isBookmarked}
                  onBookmark={toggleBookmark}
                  clusterTopics={clusterTopics}
                  isMobile={isMobile}
                />
              );
            })}
          </div>
        )}

        {!newsLoading && currentNews.length > 0 && (
          <div style={{ marginTop:"32px", padding:"12px 16px", border:`1px solid ${T.borderLegend}`, borderRadius:"4px", display:"flex", gap:"16px", flexWrap:"wrap", alignItems:"center" }}>
            <span style={{ fontSize:"10px", color:T.textFaint, fontFamily:"'Courier New',monospace", letterSpacing:"0.1em" }}>KEY:</span>
            {[["HIGH","Multiple sources"],["MEDIUM","Single outlet"],["LOW","Unconfirmed"]].map(([level,desc]) => (
              <div key={level} style={{ display:"flex", alignItems:"center", gap:"6px" }}>
                <ConfidenceBadge level={level} T={T} />
                <span style={{ fontSize:"10px", color:T.textFaint, fontFamily:"'Courier New',monospace" }}>{desc}</span>
              </div>
            ))}
            <div style={{ display:"flex", alignItems:"center", gap:"6px" }}>
              <span style={{ fontSize:"9px", fontFamily:"'Courier New',monospace", color:T.purple, background:T.purpleBg, border:`1px solid ${T.purple}44`, padding:"2px 6px", borderRadius:"2px" }}>⬡</span>
              <span style={{ fontSize:"10px", color:T.textFaint, fontFamily:"'Courier New',monospace" }}>Cross-topic</span>
            </div>
          </div>
        )}

        {/* Mobile: next refresh */}
        {isMobile && hasKey && nextRefreshAt && (
          <div style={{ marginTop:"20px", textAlign:"center" }}>
            <span style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textFaint }}>
              <span style={{ color:T.accent }}>●</span> next refresh {nextRefreshLabel}
            </span>
          </div>
        )}
      </main>

      {/* Panels */}
      {settingsOpen && (
        <SettingsPanel
          settings={byok}
          promptMsg={settingsPrompt}
          onSave={handleSaveSettings}
          onForget={handleForgetKey}
          onClose={() => { setSettingsOpen(false); setSettingsPrompt(""); }}
          T={T}
          isMobile={isMobile}
        />
      )}

      {bookmarksOpen && (
        <BookmarksPanel
          bookmarks={bookmarks}
          onRemove={removeBookmark}
          onClearAll={clearBookmarks}
          onDetails={openDetails}
          onClose={() => setBookmarksOpen(false)}
          T={T}
          isMobile={isMobile}
        />
      )}

      {panel.open && (
        <DetailPanel
          result={panel.result} query={panel.query}
          loading={panel.loading} error={panel.error}
          onClose={closeDetails}
          onOpenSettings={() => openSettings()}
          T={T}
          isMobile={isMobile}
        />
      )}
    </div>
  );
}
