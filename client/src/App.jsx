import { useState, useEffect, useRef } from "react";
import { store } from "./storage.js";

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

const AUTO_REFRESH_MS = 5 * 60 * 1000;
const BOOKMARKS_KEY   = "factline-bookmarks";
const FEED_CACHE_KEY  = "factline-feed-cache";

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

// ── API: the server owns prompts, model, key and cost limits ────────────────
async function apiJSON(res) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Server ${res.status}`);
  return data;
}
async function fetchFeed(topic) {
  return apiJSON(await fetch(`/api/feed/${encodeURIComponent(topic)}`));
}
async function fetchBriefing(query) {
  const data = await apiJSON(await fetch("/api/briefing", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  }));
  return data.result;
}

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

// ── Feed cache persistence ───────────────────────────────────────────────────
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
      toSave[k] = { items: v.items, fetchedAt: v.fetchedAt, ttlMs: v.ttlMs };
    }
    await store.set(FEED_CACHE_KEY, JSON.stringify(toSave));
  } catch {}
}

// ── Module-level cache (must be declared before buildClusters) ───────────────
const NEWS_CACHE = {};
const FETCHING   = new Set();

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
  } catch(e) { return []; }
}
async function persistBookmarks(bm) {
  try {
    if (!store) return;
    await store.set(BOOKMARKS_KEY, JSON.stringify(bm));
  } catch(e) {}
}

// ── Hooks ─────────────────────────────────────────────────────────────────────
function useWindowWidth() {
  const [w, setW] = useState(1024);
  useEffect(() => {
    const update = () => setW(window.innerWidth);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return w;
}

function useCountdown(targetTime) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    if (!targetTime) return;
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
          {/* Cross-topic cluster badge */}
          {clusterTopics?.length > 0 && (
            <span style={{ fontSize:"9px", fontFamily:"'Courier New',monospace", color:T.purple, background:T.purpleBg, border:`1px solid ${T.purple}44`, padding:"3px 7px", borderRadius:"2px", whiteSpace:"nowrap", flexShrink:0, letterSpacing:"0.1em" }}>
              ⬡ {clusterTopics.map(t => TOPICS.find(x=>x.id===t)?.label||t).join(" · ")}
            </span>
          )}
        </div>
        <div style={{ display:"flex", alignItems:"center", gap:"8px", flexShrink:0 }}>
          <ConfidenceBadge level={item.confidence} T={T} />
          {/* Bookmark button */}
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

// Modal behavior: move focus in on open, Escape closes, focus returns to the opener.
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
      // Keep Tab inside the open dialog.
      const f = ref.current.querySelectorAll('button, a[href], input, [tabindex]:not([tabindex="-1"])');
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
        {/* Header */}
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

        {/* List */}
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
function DetailPanel({ result, query, loading, error, onClose, T, isMobile }) {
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
              <p style={{ color:T.badge.LOW.color, fontFamily:"'Courier New',monospace", fontSize:"12px" }}>{error}</p>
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
  const width      = useWindowWidth();
  const isMobile   = width < 640;
  const [light, setLight] = useState(false);
  const T = light ? LIGHT : DARK;

  const [activeTopic,    setActiveTopic]   = useState("world");
  const [newsItems,      setNewsItems]     = useState([]);
  const [newsLoading,    setNewsLoading]   = useState(true); // true until cache/fetch resolves
  const [newsError,      setNewsError]     = useState(null);
  const [lastUpdated,    setLastUpdated]   = useState(null);
  const [nextRefreshAt,  setNextRefreshAt] = useState(null);
  const [clusters,       setClusters]      = useState({});
  const [topicStatus,    setTopicStatus]   = useState({}); // per-topic: 'loading'|'ready'|'stale'
  const [cacheLoaded,    setCacheLoaded]   = useState(false);

  const [bookmarks,      setBookmarks]     = useState([]);
  const [bookmarksOpen,  setBookmarksOpen] = useState(false);

  const [panel,         setPanel]         = useState({ open:false, query:"", result:null, loading:false, error:null });
  const [searchQuery,   setSearchQuery]   = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const searchRef = useRef(null);

  const nextRefreshLabel = useCountdown(nextRefreshAt || 0);

  // ── Startup: restore from storage then prefetch all topics ─────────────────
  useEffect(() => {
    async function startup() {
      // Load bookmarks
      const bm = await storedBookmarks();
      setBookmarks(bm);

      // Restore last feed cache from storage → instant display
      const stored = await loadFeedCache();
      const now    = Date.now();
      if (Object.keys(stored).length > 0) {
        for (const [topic, data] of Object.entries(stored)) {
          NEWS_CACHE[topic] = data;
        }
        // Show active topic immediately from cache
        if (NEWS_CACHE[activeTopicRef.current]) {
          setNewsItems(NEWS_CACHE[activeTopicRef.current].items);
          setNextRefreshAt(NEWS_CACHE[activeTopicRef.current].fetchedAt + (NEWS_CACHE[activeTopicRef.current].ttlMs || AUTO_REFRESH_MS));
        }
        setClusters(buildClusters());
      }
      // If we have cached content for active topic, stop showing spinner immediately
      if (NEWS_CACHE[activeTopicRef.current]) {
        setNewsLoading(false);
      }
      setCacheLoaded(true);

      // Only the active topic loads now; others load when opened, so a visit costs one call, not six.
      const t = activeTopicRef.current;
      const cached = NEWS_CACHE[t];
      if (!cached || now - cached.fetchedAt > (cached.ttlMs || AUTO_REFRESH_MS)) await loadNews(t, true, !!cached);
    }
    startup();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  // ── Fetch news ──────────────────────────────────────────────────────────────
  // background=true: silent fetch, no spinner, updates view only if topic is active
  async function loadNews(topic, force = false, background = false) {
    if (!force && NEWS_CACHE[topic]) {
      if (topic === activeTopicRef.current) {
        setNewsItems(NEWS_CACHE[topic].items);
        setNextRefreshAt(NEWS_CACHE[topic].fetchedAt + (NEWS_CACHE[topic].ttlMs || AUTO_REFRESH_MS));
      }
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
      const { items, fetchedAt, ttlMs } = await fetchFeed(topic);
      NEWS_CACHE[topic] = { items, fetchedAt, ttlMs };
      saveFeedCache();
      setClusters(buildClusters());
      setTopicStatus(s => ({ ...s, [topic]: "ready" }));
      // Only update the visible feed if this is the active topic
      if (topic === activeTopicRef.current) {
        setNewsItems(items);
        setLastUpdated(new Date(fetchedAt));
        setNextRefreshAt(fetchedAt + (ttlMs || AUTO_REFRESH_MS));
        setNewsLoading(false); // always stop spinner when active topic finishes
        setNewsError(null);
      }
    } catch(e) {
      setTopicStatus(s => ({ ...s, [topic]: "error" }));
      if (topic === activeTopicRef.current) {
        setNewsLoading(false);
        if (!background || !NEWS_CACHE[topic]) setNewsError(e.message || "Could not load news. Please retry.");
      }
    } finally {
      FETCHING.delete(topic);
    }
  }

  const activeTopicRef = useRef(activeTopic);
  activeTopicRef.current = activeTopic;

  // Auto-refresh — background refresh keeps cache warm across all topics
  useEffect(() => {
    const id = setInterval(() => {
      // Ask the server for the active topic only; it refreshes its own cache
      if (document.visibilityState === "visible") loadNews(activeTopicRef.current, true, true);
    }, AUTO_REFRESH_MS);
    return () => clearInterval(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Topic switch — show cache immediately, refresh stale in background
  useEffect(() => {
    if (!cacheLoaded) return; // let startup effect handle initial load
    setNewsError(null);
    if (NEWS_CACHE[activeTopic]) {
      // Show cached data instantly
      setNewsItems(NEWS_CACHE[activeTopic].items);
      setNextRefreshAt(NEWS_CACHE[activeTopic].fetchedAt + (NEWS_CACHE[activeTopic].ttlMs || AUTO_REFRESH_MS));
      const elapsed = Date.now() - NEWS_CACHE[activeTopic].fetchedAt;
      if (elapsed > (NEWS_CACHE[activeTopic].ttlMs || AUTO_REFRESH_MS)) {
        // Stale: refresh silently in background, user still sees old data
        loadNews(activeTopic, true, /* background= */ true);
      }
    } else {
      // Nothing cached — show spinner and fetch
      setNewsItems([]);
      loadNews(activeTopic, false, false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTopic, cacheLoaded]);

  // Detail panel
  const detailReqRef = useRef(0);
  async function openDetails(query) {
    const req = ++detailReqRef.current;
    setPanel({ open:true, query, result:null, loading:true, error:null });
    setSearchQuery("");
    try {
      const result = await fetchBriefing(query);
      if (req === detailReqRef.current) setPanel(prev => ({ ...prev, result, loading:false }));
    } catch(e) {
      if (req === detailReqRef.current) setPanel(prev => ({ ...prev, loading:false, error:`Could not load briefing: ${e.message}` }));
    }
  }

  function refreshTopic() {
    // Cached stories stay on screen while the refresh runs, so a failed refresh never leaves a blank feed.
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
        <div style={{ display:"flex", alignItems:"center", gap:"10px" }}>
          <span style={{ fontSize:"11px", fontFamily:"'Courier New',monospace", color:T.accent, letterSpacing:"0.2em", fontWeight:700 }}>FACTLINE</span>
          <span style={{ width:"6px", height:"6px", borderRadius:"50%", background:T.accent, display:"inline-block", animation:"pulse 2s ease-in-out infinite" }} />
          <span style={{ fontSize:"10px", color:T.textFaint, fontFamily:"'Courier New',monospace", letterSpacing:"0.1em" }}>NO SPIN</span>

          {/* Mobile: controls in same row */}
          {isMobile && (
            <div style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:"8px" }}>
              {/* Bookmark button mobile */}
              <button
                onClick={() => setBookmarksOpen(true)}
                aria-label={`Saved stories (${bookmarks.length})`}
                style={{ display:"flex", alignItems:"center", gap:"5px", padding:"5px 10px", borderRadius:"3px", border:`1px solid ${bookmarks.length?T.yellow:T.border}`, background:bookmarks.length?T.yellowBg:"transparent", color:bookmarks.length?T.yellow:T.textMeta, fontSize:"10px", fontFamily:"'Courier New',monospace", letterSpacing:"0.1em", fontWeight:700, transition:"all 0.2s" }}
              >★{bookmarks.length > 0 ? ` ${bookmarks.length}` : ""}</button>
              <button
                onClick={() => setLight(l => !l)}
                aria-label="Toggle light and dark theme"
                style={{ padding:"5px 10px", borderRadius:"3px", border:`1px solid ${T.border}`, background:T.bgCard, color:T.textMeta, fontSize:"13px", transition:"all 0.2s" }}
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
            style={{ flex:1, background:"transparent", border:"none", padding:"10px 0", fontSize:"12px", color:T.textSearch, fontFamily:"'Courier New',monospace", letterSpacing:"0.03em" }}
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
              {lastUpdated ? `UPDATED ${lastUpdated.toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})}` : "LIVE"}
            </span>

            {/* Bookmarks button */}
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
            {/* Loading dot per topic */}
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
            READ MORE → for in-depth briefing · ★ to save stories · ⬡ cross-topic stories flagged · auto-refreshes
          </span>
          {nextRefreshAt && (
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
            <p style={{ fontSize:"10px", color:T.textDim, fontFamily:"'Courier New',monospace", marginTop:"3px", display:"flex", alignItems:"center", gap:"6px" }}>
              {isMobile ? "AI-verified · developing first" : "AI-verified · wire-first · cross-referenced · developing stories first"}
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

        {newsLoading && (
          <div style={{ textAlign:"center", padding:"60px 0" }}>
            <div style={{ fontSize:"11px", fontFamily:"'Courier New',monospace", color:T.textDim, letterSpacing:"0.2em", animation:"pulse 1.5s ease-in-out infinite" }}>SEARCHING FOR DEVELOPING STORIES...</div>
            <div style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textFaint, marginTop:"10px", letterSpacing:"0.1em" }}>AP · REUTERS · AFP · AL JAZEERA · BBC · GUARDIAN · FT</div>
          </div>
        )}

        {newsError && !newsLoading && (
          <div style={{ background:T.badge.LOW.bg, border:`1px solid ${T.badge.LOW.color}44`, borderRadius:"4px", padding:"20px", textAlign:"center" }}>
            <p style={{ color:T.badge.LOW.color, fontSize:"12px", fontFamily:"'Courier New',monospace" }}>{newsError}</p>
            <button onClick={refreshTopic} style={{ marginTop:"12px", padding:"8px 20px", border:`1px solid ${T.badge.LOW.color}66`, borderRadius:"2px", color:T.badge.LOW.color, fontSize:"11px", fontFamily:"'Courier New',monospace", letterSpacing:"0.1em", background:"transparent" }}>RETRY</button>
          </div>
        )}

        {!newsLoading && !newsError && (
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
        {isMobile && nextRefreshAt && (
          <div style={{ marginTop:"20px", textAlign:"center" }}>
            <span style={{ fontSize:"10px", fontFamily:"'Courier New',monospace", color:T.textFaint }}>
              <span style={{ color:T.accent }}>●</span> next refresh {nextRefreshLabel}
            </span>
          </div>
        )}
      </main>

      {/* Panels */}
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
          onClose={() => { detailReqRef.current++; setPanel(prev => ({ ...prev, open:false, loading:false })); }}
          T={T}
          isMobile={isMobile}
        />
      )}
    </div>
  );
}
