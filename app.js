// Offline encrypted PWA client. Contains no personal data or domain terms.
const ITERATIONS = 600000;
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"]; // internal weekday keys
const WD_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const view = document.getElementById("view");
const tabs = document.getElementById("tabs");
const toastEl = document.getElementById("toast");

let data = null;
let extra = null; // optional second file, built on the laptop only
let lang = localStorage.getItem("glow:lang") === '"en"' ? "en" : "de";
const LOC = () => (lang === "en" ? "en-US" : "de-DE");
document.documentElement.lang = lang;
// Shown before anything is decrypted.
const T0 = {
  de: { pw: "Passwort", title: "Anmelden", sub: "Lokal entschlüsselt, offline verfügbar", open: "Öffnen",
        busy: "Entsperre …", wrong: "Passwort falsch oder keine Daten geladen.", again: "Bitte Passwort neu eingeben.",
        light: "Hell", dark: "Dunkel" },
  en: { pw: "Password", title: "Sign in", sub: "Decrypted locally, works offline", open: "Open",
        busy: "Unlocking …", wrong: "Wrong password or no data loaded.", again: "Please enter your password again.",
        light: "Light", dark: "Dark" },
}[lang];
let selectedIso = null;
let periodMode = null; // "am" | "pm"
let planTab = "routine";
let healthTab = "protocol";
let toastTimer = null;

const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      // Storage full or blocked: say so once instead of losing ticks silently.
      if (!store.failed && data?.ui?.history?.saveError) toast(data.ui.history.saveError);
      store.failed = true;
    }
  },
  del(k) {
    try {
      localStorage.removeItem(k);
    } catch {}
  },
};

const iso = (d) => d.toLocaleDateString("sv-SE");
const todayIso = () => iso(new Date());
function fromIso(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function shift(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "disabled" && v === true) n.disabled = true;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c != null && c !== false) n.append(c);
  }
  return n;
}

function svg(pathData, viewBox = "0 0 24 24", strokeWidth = 1.9) {
  const ns = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(ns, "svg");
  s.setAttribute("viewBox", viewBox);
  s.setAttribute("fill", "none");
  s.setAttribute("stroke", "currentColor");
  s.setAttribute("stroke-width", String(strokeWidth));
  s.setAttribute("stroke-linecap", "round");
  s.setAttribute("stroke-linejoin", "round");
  s.setAttribute("aria-hidden", "true");
  for (const d of Array.isArray(pathData) ? pathData : [pathData]) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", d);
    s.append(p);
  }
  return s;
}

const ICONS = {
  sun: [
    "M12 3v2", "M12 19v2", "M4.93 4.93l1.41 1.41", "M17.66 17.66l1.41 1.41",
    "M3 12h2", "M19 12h2", "M4.93 19.07l1.41-1.41", "M17.66 6.34l1.41-1.41",
    "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  ],
  moon: ["M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"],
  drop: ["M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0Z"],
  pulse: ["M3 12h4l3-7 4 14 3-7h4"],
  grid: [
    "M4 4h6v6H4Z", "M14 4h6v6h-6Z", "M4 14h6v6H4Z", "M14 14h6v6h-6Z",
  ],
  check: ["M5 12.5l4.2 4.2L19 7"],
  chev: ["M6 9l6 6 6-6"],
  link: ["M14 5h5v5", "M10 14L19 5", "M19 14v5H5V5h5"],
};

function toast(msg) {
  clearTimeout(toastTimer);
  toastEl.textContent = msg;
  toastEl.hidden = false;
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 2200);
}

// ---------- Theme ----------
function getTheme() {
  const t = store.get("glow:theme", "system");
  return t === "light" || t === "dark" ? t : "system";
}

function isDarkEffective(mode = getTheme()) {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

function applyTheme(mode) {
  store.set("glow:theme", mode);
  const root = document.documentElement;
  if (mode === "light" || mode === "dark") root.setAttribute("data-theme", mode);
  else root.removeAttribute("data-theme");
  const meta = document.getElementById("meta-theme");
  if (meta) meta.setAttribute("content", isDarkEffective(mode) ? "#11100F" : "#F5F2EC");
}

function toggleThemeQuick() {
  applyTheme(isDarkEffective() ? "light" : "dark");
  route(true);
}

// ---------- Crypto ----------
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(pw, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    true,
    ["decrypt"]
  );
}

async function decrypt(pw, file = "data.bin") {
  const res = await fetch(file);
  if (!res.ok) throw new Error("fetch");
  const buf = new Uint8Array(await res.arrayBuffer());
  const salt = buf.slice(0, 16);
  const iv = buf.slice(16, 28);
  const body = buf.slice(28);
  // Derived keys cached per salt, so unlocking stays fast.
  const keys = store.get("glow:keys", {});
  let key;
  if (keys[b64(salt)]) {
    key = await crypto.subtle.importKey("raw", unb64(keys[b64(salt)]), "AES-GCM", false, ["decrypt"]);
  } else {
    key = await deriveKey(pw, salt);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
    const keep = Object.entries(keys).slice(-3);
    store.set("glow:keys", Object.fromEntries([...keep, [b64(salt), b64(raw)]]));
  }
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, body);
  return JSON.parse(new TextDecoder().decode(plain));
}

async function loadAll(pw) {
  data = await decrypt(pw);
  if (lang === "en") applyEnglish();
  const both = await decrypt(pw, "extra.bin").catch(() => null);
  const fresh = both?.de ? both[lang] || both.de : both;
  // The file only carries the last weeks; the phone keeps everything it has seen.
  const keyName = lang === "en" ? "glow:extra:en" : "glow:extra";
  const kept = store.get(keyName, { auto: {}, notes: {} });
  if (fresh) {
    const next = { ...fresh, auto: { ...kept.auto, ...fresh.auto }, notes: { ...kept.notes, ...fresh.notes } };
    store.set(keyName, next);
    extra = next;
  } else {
    // Offline or not loadable: fall back to the last copy instead of dropping everything.
    extra = Object.keys(kept.auto || {}).length || kept.cards ? kept : null;
  }
}

// ---------- Language ----------
// Keys that drive logic (weekdays, phases, tones) stay untouched.
const KEEP = new Set(["id", "url", "bis", "ab", "tage", "tone", "nur", "plan", "abend_plan", "phasen_wirkstoff", "stufen", "samstag", "sync", "en"]);

function merge(a, b) {
  if (Array.isArray(b) || typeof b !== "object" || b === null) return b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = merge(a?.[k], v);
  return out;
}

// Translate a display string; composed strings fall back to word replacements.
function tr(s) {
  if (lang !== "en" || typeof s !== "string") return s;
  const t = data.i18n || {};
  if (t[s]) return t[s];
  let out = s;
  for (const [de, en] of Object.entries(t._words || {}).sort((x, y) => y[0].length - x[0].length)) out = out.split(de).join(en);
  return out;
}

function applyEnglish() {
  data.de = JSON.parse(JSON.stringify(data)); // the weekly note to the brain stays German
  data.ui = merge(data.ui, data.ui_en || {});
  const walk = (n) => {
    if (Array.isArray(n)) return n.map(walk);
    if (n && typeof n === "object") {
      for (const [k, v] of Object.entries(n)) if (!KEEP.has(k)) n[k] = walk(v);
      return n;
    }
    return typeof n === "string" && data.i18n?.[n] ? data.i18n[n] : n;
  };
  for (const k of ["glow", "health", "garderobe", "heute"]) data[k] = walk(data[k]);
  for (const c of data.heute.checks) Object.assign(c, c.en || {});
}

const dayName = (wd) => (lang === "en" ? WD_EN[WD.indexOf(wd)] || wd : wd);


function showUnlock(msg) {
  tabs.hidden = true;
  const input = el("input", {
    class: "unlock-input",
    type: "password",
    autocomplete: "current-password",
    placeholder: T0.pw,
  });
  const err = el("p", { class: "muted small", style: "text-align:center" }, msg || "");
  const form = el(
    "form",
    {
      class: "unlock-wrap",
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = T0.busy;
        try {
          store.del("glow:keys");
          const pw = input.value.trim();
          await loadAll(pw);
          store.set("glow:pw", pw);
          input.blur();
          start();
        } catch {
          err.textContent = T0.wrong;
        }
      },
    },
    el(
      "div",
      { class: "unlock-card" },
      el(
        "div",
        { class: "unlock-head" },
        el("div", { class: "unlock-mark" }, el("span", { class: "unlock-dot" })),
        el("h1", {}, T0.title),
        el("p", { class: "muted small" }, T0.sub)
      ),
      input,
      el("button", { class: "btn-primary", type: "submit" }, T0.open),
      err
    )
  );
  view.replaceChildren(form);
  input.focus();
}

// ---------- State helpers ----------
// A phase starts on its date, or later: only after 14 days without an "irritated" entry.
function phaseStarts(h) {
  const skin = store.get("glow:skin", {});
  const irritated = Object.keys(skin).filter((k) => skin[k] === "gereizt").sort();
  const starts = [null];
  for (let i = 1; i < h.phasen.length; i++) {
    let planned = iso(shift(fromIso(h.phasen[i - 1].bis), 1));
    const original = planned;
    // A phase moved back keeps its length: the next one moves with it.
    if (i > 1) {
      const length = (fromIso(planned) - fromIso(iso(shift(fromIso(h.phasen[i - 2].bis), 1)))) / 864e5;
      const earliest = iso(shift(fromIso(starts[i - 1].start), Math.round(length)));
      if (earliest > planned) planned = earliest;
    }
    let start = planned;
    let why = starts[i - 1]?.why || null;
    for (let n = 0; n < 20; n++) {
      const from = iso(shift(fromIso(start), -14));
      const g = irritated.filter((k) => k >= from && k < start).pop();
      if (!g) break;
      why = g;
      start = iso(shift(fromIso(g), 15));
    }
    starts.push({ start, why: start > original ? why : null });
  }
  return starts;
}

// Irritated during a running phase: one step back until 14 days have passed without it.
function phaseInfo(h, dIso) {
  const starts = phaseStarts(h);
  let idx = 0;
  h.phasen.forEach((p, i) => {
    if (i && dIso >= starts[i].start) idx = i;
  });
  if (idx) {
    const skin = store.get("glow:skin", {});
    const from = iso(shift(fromIso(dIso), -14));
    const g = Object.keys(skin).filter((k) => skin[k] === "gereizt" && k >= starts[idx].start && k >= from && k <= dIso).sort().pop();
    if (g) return { idx, phase: h.phasen[idx - 1], back: { until: iso(shift(fromIso(g), 15)), why: g } };
  }
  return { idx, phase: h.phasen[idx], back: null };
}

function phaseFor(h, dIso) {
  return phaseInfo(h, dIso).phase;
}

// Irritated skin rests the evening active until three calm days are logged (a week at most).
function skinRest(dIso) {
  const skin = store.get("glow:skin", {});
  const d = fromIso(dIso);
  for (let i = 0; i <= 7; i++) {
    if (skin[iso(shift(d, -i))] !== "gereizt") continue;
    if (i === 0) return "today";
    let calm = 0;
    for (let j = i - 1; j >= 0; j--) if (skin[iso(shift(d, -j))] === "ruhig") calm++;
    return calm < 3 ? "since" : null;
  }
  return null;
}

// Waxing or laser on that day: a hint to skip the evening active (never changes the plan).
function treatmentOn(dIso) {
  const src = (data.de || data).glow.termine;
  for (let i = 0; i < src.length; i++) {
    if (!/wax|laser|ipl/i.test(src[i].was)) continue;
    const m = /(\d{1,2})\.(\d{1,2})\.(\d{4})?/.exec(src[i].next || "");
    if (m && `${m[3] || dIso.slice(0, 4)}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` === dIso) return data.glow.termine[i].was;
  }
  return null;
}

// Evening of a day after the skin rule: irritated skin rests the active.
function nightFor(h, d) {
  const u = data.ui.today;
  const night = eveningSummary(h, d);
  const rest = skinRest(iso(d));
  if (rest) Object.assign(night, { label: u.skinIrritatedLabel, caution: rest === "today" ? u.skinIrritated : u.skinRestUntil, isRest: true });
  return night;
}

// A day with own entries after four or more silent days starts the history anew.
function restartDay(tIso) {
  const own = store.get("glow:checks", {});
  const days = Object.keys(own).filter((k) => k <= tIso && Object.values(own[k]).some(Boolean)).sort();
  for (let i = days.length - 1; i > 0; i--) {
    if (Math.round((fromIso(days[i]) - fromIso(days[i - 1])) / 864e5) > 4) return days[i];
  }
  return null;
}

function eveningSummary(h, d) {
  const dIso = iso(d);
  const wd = WD[d.getDay()];
  const phase = phaseFor(h, dIso);
  let s = h.abend_plan[wd] || "";
  const active = h.phasen_wirkstoff;
  if (!phase.tage.includes(wd)) s = s.replace(active, "").replace(/^\s*\+\s*/, "");
  if (!phase.maske) s = s.replace(/\s*\+?\s*Maske/i, "");
  s = s.replace(/\s*\+\s*$/, "").trim();
  if (!s) return { label: data.ui.today.rest, caution: phase.hinweis || data.ui.today.cautionRest, isRest: true };
  const label = tr(s[0].toUpperCase() + s.slice(1));
  let caution = phase.hinweis || "";
  if (/lotion/i.test(s)) caution = data.ui.today.cautionLotion;
  else if (/maske/i.test(s)) caution = data.ui.today.cautionMask;
  else if (/pause/i.test(s)) caution = data.ui.today.cautionRest;
  return { label, caution, isRest: /pause/i.test(s) };
}

// Own taps win; otherwise pre-filled values from the second file count.
function allChecks() {
  const own = store.get("glow:checks", {});
  const merged = { ...own };
  for (const [dIso, items] of Object.entries(extra?.auto || {})) {
    merged[dIso] = { ...merged[dIso] };
    for (const [id, a] of Object.entries(items)) if (!(id in merged[dIso])) merged[dIso][id] = a.done;
  }
  return merged;
}

function autoNote(dIso, id) {
  const own = store.get("glow:checks", {})[dIso] || {};
  return id in own ? null : extra?.auto?.[dIso]?.[id]?.note;
}

function getChecks(dIso) {
  return allChecks()[dIso] || {};
}

function setCheck(dIso, id, val) {
  const all = store.get("glow:checks", {});
  all[dIso] = { ...(all[dIso] || {}), [id]: val };
  store.set("glow:checks", all);
}

function getStepState(dIso, period) {
  const all = store.get("glow:steps", {});
  return all[dIso]?.[period] || {};
}

function setStepState(dIso, period, stepId, val) {
  const all = store.get("glow:steps", {});
  all[dIso] = all[dIso] || {};
  all[dIso][period] = { ...(all[dIso][period] || {}), [stepId]: val };
  store.set("glow:steps", all);
}

function getSkin(dIso) {
  return store.get("glow:skin", {})[dIso] || null;
}

function setSkin(dIso, val) {
  const all = store.get("glow:skin", {});
  if (val) all[dIso] = val;
  else delete all[dIso];
  store.set("glow:skin", all);
}

function getTodo(id, fallback = false) {
  const all = store.get("glow:todo", {});
  return id in all ? !!all[id] : fallback;
}

function setTodo(id, val) {
  const all = store.get("glow:todo", {});
  all[id] = !!val;
  store.set("glow:todo", all);
}

// Habit schedule helpers: "pro_woche" = weekly target on any day, "nur" = fixed weekdays.
function scheduledOn(c, d) {
  return !c.pro_woche && (!c.nur || c.nur.includes(WD[d.getDay()]));
}

// Staged goal time (e.g. bedtime moving earlier step by step); after midnight counts as late.
// "0:30" -> "12:30 am" in English, unchanged in German.
function clock(hhmm) {
  if (lang !== "en") return hhmm;
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

// "21.12.2026, 17:05" -> localized.
function standText(s) {
  const m = /^(\d{2})\.(\d{2})\.(\d{4}), (\d{1,2}:\d{2})$/.exec(s || "");
  return m && lang === "en" ? `${m[2]}/${m[1]}/${m[3]}, ${clock(m[4])}` : s;
}

// "12.11.2026" -> "11/12/2026" in English.
const dateText = (s) => (lang === "en" ? s.replace(/\b(\d{2})\.(\d{2})\.(\d{4})\b/g, "$2/$1/$3") : s);

function bedTarget(c, d) {
  const mins = (t) => {
    const [h, m] = t.split(":").map(Number);
    return (h < 12 ? h + 24 : h) * 60 + m;
  };
  let t = "23:00";
  for (const st of c.stufen || []) if (iso(d) >= st.ab) t = st.zeit;
  if (c.samstag && d.getDay() === 6 && mins(c.samstag) > mins(t)) t = c.samstag;
  return t;
}

function weekTarget(c) {
  return c.pro_woche || (c.nur ? c.nur.length : 7);
}

function weekDaysOf(d) {
  const monday = shift(d, -((d.getDay() + 6) % 7));
  return [...Array(7)].map((_, i) => shift(monday, i));
}

function weekCount(c, d, all = allChecks()) {
  return weekDaysOf(d).filter((x) => all[iso(x)]?.[c.id]).length;
}

// ---------- Rewards ----------
// 1 point per tick; +2 for coming back right after a miss (comebacks matter more than streaks).
function isComeback(c, d, all, own = null) {
  if (!all[iso(d)]?.[c.id]) return false;
  if (c.pro_woche) {
    const gap = Math.ceil(7 / c.pro_woche) + 1;
    const start = iso(shift(d, -gap));
    if ([...Array(gap)].some((_, i) => all[iso(shift(d, -(i + 1)))]?.[c.id])) return false;
    return Object.keys(all).some((k) => k < start && all[k]?.[c.id]); // returned, not just started
  }
  let p = shift(d, -1);
  for (let i = 0; i < 7 && !scheduledOn(c, p); i++) p = shift(p, -1);
  // A real miss: measured as missed, or the app was used that day without this tick.
  const prev = all[iso(p)] || {};
  const ownPrev = (own || store.get("glow:checks", {}))[iso(p)] || {};
  const measured = extra?.auto?.[iso(p)]?.[c.id]?.done === false;
  return !prev[c.id] && (measured || Object.values(ownPrev).some(Boolean));
}

function points(all = allChecks(), days = null) {
  const own = store.get("glow:checks", {});
  let n = 0;
  for (const [k, rec] of Object.entries(all)) {
    if (days && !days.includes(k)) continue;
    for (const c of data.heute.checks) if (rec[c.id]) n += 1 + (isComeback(c, fromIso(k), all, own) ? 2 : 0);
  }
  return n;
}

const euro = (v, loc = LOC()) => v.toLocaleString(loc, { style: "currency", currency: "EUR" });
// Shown reward: money in the local currency (USD in English) or, without saving, plain points.
const rewardMode = () => store.get("glow:reward", "save");
function money(v) {
  const u = data.ui.today;
  if (rewardMode() === "points") {
    const n = Math.round(v / (data.heute.topf?.rate || 1));
    return n === 1 ? u.pointUnit : u.pointsUnit.replace("{n}", n.toLocaleString(LOC()));
  }
  return v.toLocaleString(LOC(), { style: "currency", currency: lang === "en" ? "USD" : "EUR" });
}

// Badges: ticks per habit reaching 5, 10, 25 ... (from the habits page).
function badges(all = allChecks()) {
  const steps = data.heute.abzeichen || [];
  const u = data.ui.history;
  const earned = [];
  let next = null;
  for (const c of data.heute.checks) {
    const n = Object.values(all).filter((rec) => rec[c.id]).length;
    for (const b of steps) {
      const label = u.badgeLabel.replace("{n}", b).replace("{label}", c.label);
      if (n >= b) earned.push(label);
      else if (!next || b - n < next.rest) next = { label, rest: b - n };
    }
  }
  return { earned, next };
}

function cheer(c, dIso) {
  const u = data.ui.today;
  const all = allChecks();
  const rate = data.heute.topf?.rate || 0;
  const back = isComeback(c, fromIso(dIso), all);
  const msg = back ? u.comeback : u.cheers[Math.floor(Math.random() * u.cheers.length)];
  const before = badges({ ...all, [dIso]: { ...all[dIso], [c.id]: false } }).earned;
  const fresh = badges(all).earned.find((b) => !before.includes(b));
  toast(fresh ? u.badgeNew.replace("{b}", fresh) : msg.replace("{e}", money((back ? 3 : 1) * rate)));
}

// Free days: a fixed number per week, nothing to earn; each covers one missed day.
const FREE_DAYS = 2;
function jokers(d = new Date()) {
  const all = allChecks();
  const used = store.get("glow:jokers", []).filter((x) => !all[x.day]?.[x.id]);
  const week = weekDaysOf(d).map(iso);
  return { used, left: FREE_DAYS - new Set(used.filter((x) => week.includes(x.day)).map((x) => x.day)).size };
}

// Returns true if a free day covers this miss (uses one the first time it is needed).
function jokerCovers(dayIso, id) {
  const j = jokers(fromIso(dayIso));
  if (j.used.some((x) => x.day === dayIso && x.id === id)) return true;
  if (j.left < 1 && !j.used.some((x) => x.day === dayIso)) return false;
  store.set("glow:jokers", [...j.used, { day: dayIso, id }]);
  return true;
}

function jokerCard() {
  const u = data.ui.today;
  const left = Math.max(0, jokers().left);
  return el(
    "section",
    { class: "card-pad" },
    el("div", { class: "reward-head" }, el("h2", {}, u.jokerTitle), el("span", { class: "reward-sum" }, u.jokerHave.replace("{n}", left).replace("{t}", FREE_DAYS))),
    el("p", { class: "small muted" }, u.jokerHow)
  );
}

// Wish pot: points turn into money set aside; the next wish shows how close it is (goal gradient).
function potCard() {
  const u = data.ui.today;
  const pot = data.heute.topf;
  if (!pot?.rate) return null;
  if (rewardMode() === "points") return jokerCard();
  const all = allChecks();
  const week = weekDaysOf(new Date()).map(iso);
  const spent = store.get("glow:spent", []);
  const balance = points(all) * pot.rate - spent.reduce((a, x) => a + x.euro, 0);
  const next = (pot.wuensche || []).find((w) => !spent.some((x) => x.text === w.text));
  const head = el("div", { class: "reward-head" }, el("h2", {}, u.potTitle), el("span", { class: "reward-sum" }, money(balance)));
  const weekText = rewardMode() === "points" ? u.potWeekPoints : u.potWeek;
  const weekLine = el("p", { class: "small muted" }, weekText.replace("{e}", money(points(all, week) * pot.rate)));
  if (!next) return el("section", { class: "card-pad" }, head, weekLine, el("p", { class: "small muted" }, u.potNoWish));
  const ready = balance >= next.euro;
  const pct = Math.max(0, Math.min(100, Math.round((balance / next.euro) * 100)));
  return el(
    "section",
    { class: "card-pad" },
    head,
    el("p", { class: ready ? "small tone-ok" : "small muted" }, ready ? u.potReady : u.potNext.replace("{e}", money(next.euro - balance))),
    el("p", { class: "reward-text" }, `${next.text} (${money(next.euro)})`),
    el("div", { class: "progress-track" }, el("div", { class: "progress-fill", style: `width:${pct}%` })),
    weekLine,
    ready
      ? el(
          "button",
          {
            type: "button",
            class: "btn-primary",
            onclick: () => {
              store.set("glow:spent", [...spent, { euro: next.euro, text: next.text, date: todayIso() }]);
              renderToday();
            },
          },
          u.potBought
        )
      : null
  );
}

function checkRow({ title, sub, warn, ok, done, disabled, onToggle }) {
  return el(
    "li",
    {},
    el(
      "button",
      {
        type: "button",
        class: `row-btn${done ? " done" : ""}`,
        disabled: !!disabled,
        "aria-pressed": done ? "true" : "false",
        onclick: onToggle,
      },
      el("span", { class: "check-circle" }, svg(ICONS.check, "0 0 24 24", 2.6)),
      el("span", { class: "row-text" }, el("span", { class: "row-title" }, title), sub ? el("span", { class: warn ? "row-sub warn" : ok ? "row-sub ok" : "row-sub" }, sub) : null)
    )
  );
}

function segmentedControl(options, activeId, cls, onSelect) {
  return el(
    "div",
    { class: `seg ${cls}` },
    options.map((o) =>
      el(
        "button",
        {
          type: "button",
          class: o.id === activeId ? "on" : "",
          "aria-pressed": o.id === activeId ? "true" : "false",
          onclick: () => onSelect(o.id),
        },
        o.icon ? svg(ICONS[o.icon], "0 0 24 24", 1.9) : null,
        o.label
      )
    )
  );
}

function kvList(rows) {
  return el(
    "ul",
    { class: "kv-list" },
    rows.map((r) => el("li", { class: "kv-item" }, el("span", { class: "kv-label" }, r.title), el("span", { class: "kv-value" }, r.text)))
  );
}

// folded: reference cards collapse so the tab shows what to do first.
function extraCards(place, show = () => true, folded = false) {
  return (extra?.cards || [])
    .filter((c) => c.place === place && show(c))
    .map((c) =>
      folded ? makeFold(c.title, "", "", [kvList(c.rows)]) : el("section", { class: "card-pad" }, el("h2", {}, c.title), kvList(c.rows))
    );
}

function todoCard(title, items) {
  if (!items || !items.length) return null;
  return el(
    "section",
    { class: "section-stack" },
    el("div", { class: "section-head" }, el("h2", {}, title)),
    el(
      "div",
      { class: "card" },
      el(
        "ul",
        { class: "rows" },
        items.map((it) => {
          const done = getTodo(it.id, it.defaultDone);
          return checkRow({
            title: it.label || it.text,
            sub: it.label ? it.text : it.sub || "",
            done,
            onToggle: () => {
              setTodo(it.id, !done);
              route(true);
            },
          });
        })
      )
    )
  );
}

function themeButton() {
  const dark = isDarkEffective();
  return el(
    "button",
    {
      type: "button",
      class: "icon-btn",
      "aria-label": dark ? T0.light : T0.dark,
      onclick: toggleThemeQuick,
    },
    svg(dark ? ICONS.sun : ICONS.moon)
  );
}

// ---------- Fresh start ----------
// On a landmark (Monday, 1st of a month) or after a break, habits that went quiet get a clean
// restart: "Today" or "Pause" (fresh-start effect).
// Pausing skips a habit for today only; it is asked about again from tomorrow on.
const pausedMap = () => {
  const p = store.get("glow:paused", {});
  return Array.isArray(p) ? {} : p;
};
const pausedIds = (dayIso = todayIso()) => Object.keys(pausedMap()).filter((id) => pausedMap()[id] === dayIso);

function quietHabits(d) {
  const tIso = iso(d);
  const own = store.get("glow:checks", {});
  const lastUse = Object.keys(own).filter((k) => k < tIso && Object.values(own[k]).some(Boolean)).sort().pop();
  const afterBreak = lastUse && (d - fromIso(lastUse)) / 864e5 >= 4;
  const pausedBefore = Object.values(pausedMap()).some((day) => day < tIso);
  if (!(d.getDay() === 1 || d.getDate() === 1 || afterBreak || pausedBefore)) return [];
  const all = allChecks();
  const skip = [...pausedIds(tIso), ...(store.get("glow:fresh", {})[tIso] || [])];
  return data.heute.checks
    .filter((c) => c.id !== "morgen" && c.id !== "abend" && !skip.includes(c.id))
    .filter((c) => ![...Array(8)].some((_, i) => all[iso(shift(d, -i))]?.[c.id]))
    .map((c) => ({ c, last: Object.keys(all).filter((k) => k < tIso && all[k]?.[c.id]).sort().pop() }))
    .filter((x) => x.last); // went quiet, not never started
}

function freshCard(d) {
  const u = data.ui.today;
  const list = quietHabits(d);
  if (!list.length) return null;
  const tIso = iso(d);
  const later = (id) => {
    const all = store.get("glow:fresh", {});
    store.set("glow:fresh", { [tIso]: [...(all[tIso] || []), id] });
    renderToday();
  };
  return el(
    "section",
    { class: "card-pad" },
    el("h2", {}, u.freshTitle),
    el("p", { class: "small muted" }, u.freshSub),
    el(
      "ul",
      { class: "kv-list" },
      list.map(({ c, last }) =>
        el(
          "li",
          { class: "kv-item fresh-item" },
          el("span", { class: "kv-label" }, c.label),
          el("span", { class: "kv-value" }, u.freshLast.replace("{d}", fromIso(last).toLocaleDateString(LOC(), { day: "2-digit", month: "2-digit" }))),
          el(
            "div",
            { class: "btn-row" },
            el("button", { type: "button", class: "btn-accent", onclick: () => later(c.id) }, u.freshGo),
            el(
              "button",
              {
                type: "button",
                class: "btn-soft",
                onclick: () => {
                  store.set("glow:paused", { ...pausedMap(), [c.id]: tIso });
                  renderToday();
                },
              },
              u.freshPause
            )
          )
        )
      )
    )
  );
}

// ---------- View: Today ----------
function renderToday() {
  const u = data.ui.today;
  const h = data.heute;
  const tIso = todayIso();
  if (!selectedIso) selectedIso = tIso;
  if (!periodMode) periodMode = new Date().getHours() < 14 ? "am" : "pm";

  const d = fromIso(selectedIso);
  const isFuture = selectedIso > tIso;
  const isToday = selectedIso === tIso;
  const yIso = iso(shift(new Date(), -1));

  const title = isToday
    ? u.titleToday
    : selectedIso === yIso
      ? u.titleYesterday
      : d.toLocaleDateString(LOC(), { weekday: "long" });
  const dateNote = extra?.notes?.[selectedIso];
  const dateLabel =
    d.toLocaleDateString(LOC(), { weekday: "long", day: "numeric", month: "long" }) + (dateNote ? ", " + dateNote : "");

  // Active routine card
  // "Haut heute" steers the evening: irritated skin pauses the active, blemishes get a reminder.
  const night = nightFor(h, d);
  const skinToday = isFuture ? null : getSkin(selectedIso);
  const treated = treatmentOn(selectedIso);
  if (treated && !night.isRest) night.caution = [u.afterTreatment.replace("{x}", treated), night.caution].filter(Boolean).join(". ");
  if (!skinRest(selectedIso) && skinToday === "unrein") night.caution = [u.skinBlemish, night.caution].filter(Boolean).join(". ");

  const header = el(
    "header",
    { class: "head" },
    el(
      "div",
      { class: "head-text" },
      el("h1", {}, title),
      el("p", { class: "muted small" }, dateLabel),
      el("p", { class: "small tonight" }, (isToday ? u.tonight : u.thatEvening).replace("{x}", night.label))
    ),
    el(
      "div",
      { class: "head-actions" },
      !isToday
        ? el(
            "button",
            {
              type: "button",
              class: "jump-btn",
              onclick: () => {
                selectedIso = tIso;
                renderToday();
              },
            },
            u.backToday
          )
        : null,
      themeButton()
    )
  );

  // 7-day strip (Mon-Sun week of the selected day); swipe for other weeks, like a calendar.
  const monday = shift(d, -((d.getDay() + 6) % 7));
  const checksAll = allChecks();
  let touchX = null;
  const strip = el(
    "div",
    {
      class: "week-strip",
      ontouchstart: (e) => (touchX = e.touches[0].clientX),
      ontouchend: (e) => {
        const dx = e.changedTouches[0].clientX - (touchX ?? e.changedTouches[0].clientX);
        if (Math.abs(dx) < 50) return;
        const next = iso(shift(d, dx < 0 ? 7 : -7));
        selectedIso = next > tIso ? tIso : next; // no further than this week
        renderToday();
      },
    },
    [...Array(7)].map((_, i) => {
      const wdDate = shift(monday, i);
      const wdIso = iso(wdDate);
      const dayDone = checksAll[wdIso] && Object.values(checksAll[wdIso]).some(Boolean);
      const cls = [
        "day-btn",
        wdIso === selectedIso ? "is-selected" : "",
        wdIso === tIso ? "is-today" : "",
        wdIso > tIso ? "is-future" : "",
        dayDone ? "has-log" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return el(
        "button",
        {
          type: "button",
          class: cls,
          "aria-pressed": wdIso === selectedIso ? "true" : "false",
          onclick: () => {
            selectedIso = wdIso;
            renderToday();
          },
        },
        el("span", { class: "wd" }, dayName(WD[wdDate.getDay()])),
        el("span", { class: "dn" }, String(wdDate.getDate())),
        el("span", { class: "dot" })
      );
    })
  );

  // AM / PM segmented control
  const ampm = segmentedControl(
    [
      { id: "am", label: u.morning, icon: "sun" },
      { id: "pm", label: u.evening, icon: "moon" },
    ],
    periodMode,
    "seg-2",
    (id) => {
      periodMode = id;
      renderToday();
    }
  );

  // The minimal version is chosen per day and per routine (morning or evening), never for both.
  const minimalAll = store.get("glow:minimal", {});
  const minimalMode = !!minimalAll[selectedIso]?.[periodMode];
  let steps = periodMode === "am"
    ? (minimalMode ? h.minimal_am : h.morgens_steps)
    : (minimalMode ? h.minimal_pm : h.abend_steps);

  steps = steps
    .filter((s) => !(s.slot === "active" && night.isRest))
    .map((s) => (s.slot === "active" ? { ...s, name: night.label, note: s.note } : s));

  const stepState = getStepState(selectedIso, periodMode);
  const doneCount = steps.filter((s) => !!stepState[s.id]).length;
  const pct = steps.length ? Math.round((doneCount / steps.length) * 100) : 0;
  const requiredDone = steps.length > 0 && steps.every((s) => s.optional || !!stepState[s.id]);
  const habitKey = periodMode === "am" ? "morgen" : "abend";
  const routineStatus = isFuture
    ? u.futureHint
    : requiredDone
      ? u.done
      : minimalMode
        ? u.minimalActive
        : u.stepsOf.replace("{n}", String(doneCount)).replace("{t}", String(steps.length));

  const routineCard = el(
    "section",
    { class: "card" },
    el(
      "div",
      { class: "routine-top" },
      el("h2", { class: requiredDone ? "tone-ok" : "" }, routineStatus),
      el(
        "button",
        {
          type: "button",
          class: `toggle-btn${minimalMode ? " on" : ""}`,
          "aria-pressed": minimalMode ? "true" : "false",
          onclick: () => {
            store.set("glow:minimal", { ...minimalAll, [selectedIso]: { ...minimalAll[selectedIso], [periodMode]: !minimalMode } });
            // The routine counts as done when the steps of the chosen version are ticked.
            const st = getStepState(selectedIso, periodMode);
            const list = (periodMode === "am" ? (minimalMode ? h.morgens_steps : h.minimal_am) : minimalMode ? h.abend_steps : h.minimal_pm).filter(
              (x) => !(x.slot === "active" && night.isRest)
            );
            if (Object.values(st).some(Boolean)) setCheck(selectedIso, habitKey, list.every((x) => x.optional || !!st[x.id]));
            renderToday();
          },
        },
        u.minimal
      )
    ),
    el("div", { class: "progress-track" }, el("div", { class: "progress-fill", style: `width:${isFuture ? 0 : pct}%` })),
    periodMode === "pm" && !minimalMode
      ? el(
          "div",
          { class: night.isRest ? "inset" : "inset-accent" },
          el("span", { class: "inset-title" }, night.label),
          night.caution ? el("span", { class: "small ink2" }, night.caution) : null
        )
      : null,
    el(
      "ul",
      { class: "rows" },
      steps.map((s) => {
        const checked = !isFuture && !!stepState[s.id];
        return checkRow({
          title: s.name,
          sub: s.note,
          done: checked,
          disabled: isFuture,
          onToggle: () => {
            const next = !checked;
            setStepState(selectedIso, periodMode, s.id, next);
            const updated = getStepState(selectedIso, periodMode);
            const allReq = steps.every((x) => x.optional || !!updated[x.id]);
            const wasDone = !!getChecks(selectedIso)[habitKey];
            setCheck(selectedIso, habitKey, allReq);
            if (allReq && !wasDone) cheer({ id: habitKey }, selectedIso);
            renderToday();
          },
        });
      })
    )
  );

  // Daily habits card (scheduled vs bonus)
  const dayChecks = getChecks(selectedIso);
  const allChecksNow = allChecks();
  const coreHabits = h.checks.filter((c) => c.id !== "morgen" && c.id !== "abend" && !pausedIds(selectedIso).includes(c.id));
  // A weekly goal stays scheduled until it is reached; after that it is a bonus.
  const weeklyOpen = (c) => weekCount(c, d, allChecksNow) - (dayChecks[c.id] ? 1 : 0) < c.pro_woche;
  const isScheduled = (c) => (c.pro_woche ? weeklyOpen(c) : scheduledOn(c, d));
  const scheduled = coreHabits.filter(isScheduled);
  const bonus = coreHabits.filter((c) => !isScheduled(c));
  // Never miss twice: flag yesterday's misses, but only if the app was used yesterday.
  const yesterday = shift(d, -1);
  const yChecks = allChecksNow[iso(yesterday)] || {};
  // Only own taps show the app was used; pre-filled values do not.
  const usedYesterday = Object.values(store.get("glow:checks", {})[iso(yesterday)] || {}).some(Boolean);
  const missedYesterday = (c) =>
    !isFuture && usedYesterday && !c.pro_woche && scheduledOn(c, yesterday) && !yChecks[c.id] && !dayChecks[c.id];
  const subFor = (c) => {
    if (missedYesterday(c)) {
      if (jokerCovers(iso(yesterday), c.id)) return { text: u.jokerUsed, ok: true }; // shown only, never sent to the brain
      return { text: u.missedYesterday, warn: true };
    }
    const note = autoNote(selectedIso, c.id);
    if (note) return { text: note };
    const own = extra?.subs?.[c.id];
    if (c.pro_woche) {
      const plan = c.plan?.length ? u.weekPlan.replace("{plan}", c.plan.map(dayName).join(", ")) : "";
      const progress = u.weekProgress.replace("{n}", weekCount(c, d, allChecksNow)).replace("{t}", c.pro_woche);
      return { text: progress + plan + (own ? ", " + own : "") };
    }
    if (c.stufen) return { text: u.bedTarget.replace("{zeit}", clock(bedTarget(c, d))) + c.sub };
    return { text: own || c.sub };
  };

  const habitList = (list) =>
    el(
      "ul",
      { class: "rows" },
      list.map((c) => {
        const done = !isFuture && !!dayChecks[c.id];
        const sub = subFor(c);
        return checkRow({
          title: c.label,
          sub: sub.text,
          warn: sub.warn,
          ok: sub.ok,
          done,
          disabled: isFuture,
          onToggle: () => {
            setCheck(selectedIso, c.id, !done);
            if (!done) cheer(c, selectedIso);
            renderToday();
          },
        });
      })
    );

  const checksSection = el(
    "section",
    { class: "section-stack" },
    el("div", { class: "section-head" }, el("h2", {}, u.checksTitle)),
    el("div", { class: "card" }, habitList(scheduled)),
    bonus.length
      ? el(
          "div",
          { class: "card" },
          el("div", { class: "routine-top" }, el("span", { class: "small muted" }, u.bonusTitle)),
          habitList(bonus)
        )
      : null
  );

  // 1-tap skin check-in
  const skinVal = isFuture ? null : getSkin(selectedIso);
  const skinSection = el(
    "section",
    { class: "section-stack" },
    el("div", { class: "section-head" }, el("h2", {}, u.skinTitle)),
    el(
      "div",
      { class: `seg seg-${u.skinOptions.length}` },
      u.skinOptions.map((o) =>
        el(
          "button",
          {
            type: "button",
            class: o.id === skinVal ? "on" : "",
            disabled: isFuture,
            "aria-pressed": o.id === skinVal ? "true" : "false",
            onclick: () => {
              setSkin(selectedIso, o.id === skinVal ? null : o.id);
              renderToday();
            },
          },
          o.label
        )
      )
    )
  );

  // Extra cards for a habit not yet ticked that day (e.g. what to lift), planned or not.
  const todayCards = !isToday ? [] : extraCards("today", (c) => !c.when || !dayChecks[c.when]);

  const reward = isToday ? potCard() : null;
  const fresh = isToday ? freshCard(d) : null;

  const backup = isToday ? backupCard() : null;

  view.replaceChildren(header, strip, ...[fresh].filter(Boolean), ampm, routineCard, checksSection, ...[reward].filter(Boolean), ...todayCards, skinSection, ...[backup].filter(Boolean));
}

// ---------- View: Glow-up (Plan / Regal & Termine / Garderobe) ----------
function renderPlan() {
  const u = data.ui.plan;
  const g = data.glow;
  const w = data.garderobe;
  const h = data.heute;
  const tIso = todayIso();
  const todayWd = WD[new Date().getDay()];
  const info = phaseInfo(h, tIso);
  const curPhase = info.phase;

  const header = el(
    "header",
    { class: "head" },
    el("div", { class: "head-text" }, el("h1", {}, u.title)),
    el("div", { class: "head-actions" }, themeButton())
  );

  const seg = segmentedControl(u.segments, planTab, "seg-3", (id) => {
    planTab = id;
    renderPlan();
  });

  const nodes = [header, seg];

  if (planTab === "routine") {
    const order = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
    const weekCard = el(
      "section",
      { class: "section-stack" },
      el("div", { class: "section-head" }, el("h2", {}, u.weekTitle)),
      el(
        "div",
        { class: "card" },
        order.map((wd) => {
          const full = g.abend_plan[wd] || "";
          const activeNow = curPhase.tage.includes(wd);
          let shown = full;
          if (!activeNow) shown = shown.replace(g.phasen_wirkstoff, "").replace(/^\s*\+\s*/, "");
          if (!curPhase.maske) shown = shown.replace(/\s*\+?\s*Maske/i, "");
          shown = shown.trim() || data.ui.today.rest;
          const note = shown !== full ? full : "";
          return el(
            "div",
            { class: `plan-row${wd === todayWd ? " is-today" : ""}` },
            el("span", { class: "plan-day" }, dayName(wd)),
            el("span", { class: "plan-val" }, tr(shown)),
            note ? el("span", { class: "plan-note" }, tr(note)) : null
          );
        })
      )
    );

    const phaseCard = el(
      "section",
      { class: "section-stack" },
      el("div", { class: "section-head" }, el("h2", {}, u.phaseTitle)),
      el(
        "div",
        { class: "card" },
        g.phasen_text.map((p, idx) => {
          // A text line covers every phase that starts on or after its date ("Ab 28.12.2026").
          const srcText = (data.de || data).glow.phasen_text;
          const textDate = (k) => {
            const m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(srcText[k].label);
            return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
          };
          const textOf = (i) => {
            const planned = i ? iso(shift(fromIso(h.phasen[i - 1].bis), 1)) : "";
            let best = 0;
            srcText.forEach((_, k) => {
              if (k && textDate(k) && textDate(k) <= planned) best = k;
            });
            return best;
          };
          const starts = phaseStarts(h);
          const isCurrent = textOf(info.back ? info.idx - 1 : info.idx) === idx;
          const back = info.back && textOf(info.idx) === idx ? info.back : null;
          const movedAt = starts.findIndex((st, i) => i && st.why && st.why !== back?.why && textOf(i) === idx);
          const moved = starts[movedAt];
          // The line's own start moved, or a later step inside the same line.
          const shiftText = movedAt > 0 && textOf(movedAt - 1) === idx ? u.phaseShiftNext : u.phaseShift;
          const day = (k) => fromIso(k).toLocaleDateString(LOC(), { day: "2-digit", month: "2-digit" });
          return el(
            "div",
            { class: `phase-block${isCurrent ? " is-current" : ""}` },
            el(
              "div",
              { class: "phase-top" },
              el("span", { class: "kv-label phase-name" }, p.label),
              isCurrent ? el("span", { class: "phase-state" }, u.phaseActive) : null
            ),
            el("span", { class: "kv-value" }, p.text),
            moved?.why ? el("span", { class: "small ink2" }, shiftText.replace("{d}", day(moved.start)).replace("{g}", day(moved.why))) : null,
            back ? el("span", { class: "small ink2" }, u.phaseBack.replace("{d}", day(back.until)).replace("{g}", day(back.why))) : null
          );
        })
      )
    );

    const rulesCard = el(
      "section",
      { class: "card-pad" },
      el("h2", {}, u.pickingTitle),
      el("p", { class: "small ink2" }, g.gegen_druecken),
      g.abend_regeln.length
        ? el(
            "ul",
            { class: "simple-list" },
            g.abend_regeln.map((r) => el("li", {}, r))
          )
        : null,
      g.fortschritt ? el("h3", {}, u.photoTitle) : null,
      g.fortschritt ? el("p", { class: "small ink2" }, g.fortschritt) : null
    );

    const roadmapFold = el(
      "details",
      { class: "fold" },
      el(
        "summary",
        {},
        el("span", {}, u.roadmapTitle),
        svg(ICONS.chev, "0 0 24 24", 2).cloneNode(true)
      ),
      el(
        "div",
        { class: "fold-body" },
        el(
          "ul",
          { class: "kv-list" },
          g.roadmap.map((r) =>
            el("li", { class: "kv-item" }, el("span", { class: "kv-label" }, r.label), el("span", { class: "kv-value" }, r.text))
          )
        )
      )
    );
    roadmapFold.querySelector("svg").classList.add("fold-chevron");

    nodes.push(weekCard, phaseCard, rulesCard, roadmapFold);
  } else if (planTab === "shelf") {
    const buy = todoCard(u.buyTitle, g.kaufen);
    if (buy) nodes.push(buy);

    const sortedTerms = [...g.termine].sort(
      (a, b) => Number(getTodo(a.id, false)) - Number(getTodo(b.id, false))
    );
    const termsSection = el(
      "section",
      { class: "section-stack" },
      el("div", { class: "section-head" }, el("h2", {}, u.datesTitle)),
      el(
        "div",
        { class: "card" },
        el(
          "ul",
          { class: "rows" },
          sortedTerms.map((t) => {
            const done = getTodo(t.id, false);
            const meta = [t.next, t.rhythmus ? u.rhythmPrefix + t.rhythmus : "", t.letzter ? u.lastPrefix + dateText(t.letzter) : ""]
              .filter(Boolean)
              .join(", ");
            return checkRow({
              title: t.was,
              sub: meta,
              done,
              onToggle: () => {
                setTodo(t.id, !done);
                renderPlan();
              },
            });
          })
        )
      )
    );
    nodes.push(termsSection, visitCard());

    const shelfSection = el(
      "section",
      { class: "section-stack" },
      el("div", { class: "section-head" }, el("h2", {}, u.shelfTitle)),
      el(
        "div",
        { class: "card-pad shelf" },
        g.produkte.map((grp) => {
          // "Name (note)" becomes a name with a quiet second line; retired products go last.
          const items = grp.eintraege.map((e) => {
            const m = /^(.*?)\s*\((.*)\)$/.exec(e);
            const note = m ? m[2].replace(/^→\s*/, "") : "";
            return { name: m ? m[1] : e, note, retired: /aussortiert|retired/i.test(note) };
          });
          items.sort((a, b) => a.retired - b.retired);
          return el(
            "div",
            { class: "shelf-group" },
            el("h3", { class: "shelf-title" }, grp.gruppe),
            el(
              "ul",
              { class: "shelf-list" },
              items.map((it) =>
                el(
                  "li",
                  { class: "shelf-item" + (it.retired ? " is-retired" : "") },
                  el("span", { class: "shelf-name" }, it.name),
                  it.note ? el("span", { class: "shelf-note" }, it.note) : null
                )
              )
            )
          );
        })
      )
    );
    nodes.push(shelfSection);
  } else {
    nodes.push(
      el("section", { class: "card-pad" }, el("h2", {}, u.wardrobeGoal), el("p", { class: "small ink2" }, w.ziel))
    );
    const shop = todoCard(u.wardrobeShop, w.einkauf);
    if (shop) nodes.push(shop);

    if (w.outfits.length) {
      nodes.push(
        el(
          "section",
          { class: "card-pad" },
          el("h2", {}, u.wardrobeOutfits),
          el(
            "ul",
            { class: "kv-list" },
            w.outfits.map((o) =>
              el("li", { class: "kv-item" }, el("span", { class: "kv-label" }, o.anlass), el("span", { class: "kv-value" }, o.outfit))
            )
          )
        )
      );
    }

    if (w.inventar.length) {
      nodes.push(
        el(
          "section",
          { class: "card-pad" },
          el("h2", {}, u.wardrobeInventory),
          el("ul", { class: "simple-list" }, w.inventar.map((row) => el("li", {}, row.filter(Boolean).join(", "))))
        )
      );
    }

    nodes.push(
      el(
        "section",
        { class: "card-pad" },
        el("h2", {}, u.wardrobePresence),
        el(
          "ul",
          { class: "kv-list" },
          w.auftreten.map((a) =>
            el("li", { class: "kv-item" }, el("span", { class: "kv-label" }, a.label), el("span", { class: "kv-value" }, a.text))
          )
        )
      )
    );

    const filledStyle = w.leitplanken.filter((l) => l.value && !l.value.startsWith("–"));
    nodes.push(
      el(
        "section",
        { class: "card-pad" },
        el("h2", {}, u.wardrobeRules),
        el("ul", { class: "simple-list" }, w.regeln.map((r) => el("li", {}, r))),
        filledStyle.length ? el("h3", {}, u.wardrobeStyle) : null,
        filledStyle.length
          ? el(
              "ul",
              { class: "kv-list" },
              filledStyle.map((l) =>
                el("li", { class: "kv-item" }, el("span", { class: "kv-label" }, l.label), el("span", { class: "kv-value" }, l.value))
              )
            )
          : null
      )
    );

    const steps = todoCard(u.wardrobeSteps, w.schritte);
    if (steps) nodes.push(steps);
  }

  view.replaceChildren(...nodes);
}

// ---------- View: Health ----------
function makeFold(title, sub, toneClass, bodyNodes) {
  const chev = svg(ICONS.chev, "0 0 24 24", 2);
  chev.classList.add("fold-chevron");
  return el(
    "details",
    { class: "fold" },
    el(
      "summary",
      {},
      el(
        "span",
        { class: "fold-sum-text" },
        el("span", {}, title),
        sub ? el("span", { class: `small ${toneClass || "muted"}` }, sub) : null
      ),
      chev
    ),
    el("div", { class: "fold-body" }, bodyNodes)
  );
}

function renderHealth() {
  const u = data.ui.health;
  const x = data.health;

  const header = el(
    "header",
    { class: "head" },
    el("div", { class: "head-text" }, el("h1", {}, u.title)),
    el("div", { class: "head-actions" }, themeButton())
  );

  const seg = segmentedControl(u.segments, healthTab, "seg-3", (id) => {
    healthTab = id;
    renderHealth();
  });

  const nodes = [header, seg];

  if (healthTab === "protocol") {
    const steps = todoCard(u.stepsTitle, x.schritte);
    if (steps) nodes.push(steps);
    // The levers already are daily checks on "Heute"; here they are background.
    nodes.push(
      makeFold(u.protocolTitle, "", "", [kvList(x.protokoll.map((p) => ({ title: p.label, text: p.text })))]),
      makeFold(u.hierarchyTitle, "", "", [el("ul", { class: "simple-list" }, x.hierarchie.map((line) => el("li", {}, line)))])
    );
    nodes.push(...extraCards("protocol", undefined, true));
  } else if (healthTab === "lab") {
    nodes.push(...extraCards("lab"));
    const lab = todoCard(u.labTitle, x.labor);
    if (lab) nodes.push(lab);
    if (x.blut_hinweis) nodes.push(el("p", { class: "tiny muted", style: "padding:0 6px" }, x.blut_hinweis));

    nodes.push(
      makeFold(u.tagsTitle, "", "", [
        el(
          "div",
          { class: "tag-grid" },
          x.tracker_tags.map((t) =>
            el("div", { class: "tag-row" }, el("span", { class: "tag-name" }, t.tag), el("span", { class: "tag-desc" }, t.desc))
          )
        ),
        x.vo2_hinweis
          ? el("div", { class: "inset" }, el("span", { class: "kv-label" }, u.vo2Title), el("span", { class: "small ink2" }, x.vo2_hinweis))
          : null,
      ]),
      makeFold(u.measureTitle, "", "", [
        el(
          "ul",
          { class: "kv-list" },
          x.mess_system.map((m) =>
            el(
              "li",
              { class: "kv-item" },
              el("span", { class: "kv-label" }, m.bereich),
              el("span", { class: "kv-value" }, m.messgroesse),
              el("span", { class: "tiny muted" }, [m.werkzeug, m.rhythmus, m.ziel].filter(Boolean).join(", "))
            )
          )
        ),
      ])
    );
  } else {
    nodes.push(el("div", { class: "section-head" }, el("h2", {}, u.evidenceTitle)));
    for (const ev of x.evidenz) {
      const toneCls = ev.tone === "ok" ? "tone-ok" : ev.tone === "warn" ? "tone-warn" : "tone-neutral";
      const body = [
        el("p", { class: "small ink2" }, ev.text),
        ev.links.length
          ? el(
              "div",
              { class: "link-list" },
              ev.links.map((l) =>
                el("a", { class: "ext-link", href: l.url, target: "_blank", rel: "noopener" }, l.label, svg(ICONS.link, "0 0 24 24", 1.8))
              )
            )
          : null,
      ];
      nodes.push(makeFold(ev.thema, ev.urteil, toneCls, body));
    }

    if (x.trend_radar.length) {
      nodes.push(
        makeFold(u.trendsTitle, "", "", [
          el("ul", { class: "simple-list" }, x.trend_radar.map((t) => el("li", {}, t))),
        ])
      );
    }

    const q = x.quellen;
    if (q.listen.length || q.accounts.length || q.studien.length) {
      const qBody = [];
      if (q.listen.length) {
        qBody.push(el("h3", {}, u.listsLabel));
        qBody.push(
          el(
            "div",
            { class: "link-list" },
            q.listen.map((l) => el("a", { class: "ext-link", href: l.url, target: "_blank", rel: "noopener" }, l.label))
          )
        );
      }
      if (q.accounts.length) {
        qBody.push(el("h3", {}, u.accountsLabel));
        qBody.push(
          el(
            "div",
            { class: "link-list" },
            q.accounts.map((l) => el("a", { class: "ext-link", href: l.url, target: "_blank", rel: "noopener" }, l.label))
          )
        );
      }
      if (q.studien.length) {
        qBody.push(el("h3", {}, u.studiesLabel));
        qBody.push(
          el(
            "ul",
            { class: "kv-list" },
            q.studien.map((st) =>
              el(
                "li",
                { class: "kv-item" },
                st.label ? el("span", { class: "kv-label" }, st.label) : null,
                el(
                  "div",
                  { class: "link-list" },
                  st.links.map((l) => el("a", { class: "ext-link", href: l.url, target: "_blank", rel: "noopener" }, l.label))
                )
              )
            )
          )
        );
      }
      nodes.push(makeFold(u.sourcesTitle, "", "", qBody));
    }
  }

  view.replaceChildren(...nodes);
}

// ---------- View: History (Verlauf) ----------
function buildWeekMarkdown() {
  const de = data.de || data;
  const u = de.ui.history;
  const h = de.heute;
  const checksAll = allChecks();
  const allSkin = store.get("glow:skin", {});
  const todayDate = new Date();
  const monday = shift(todayDate, -((todayDate.getDay() + 6) % 7));
  const days = [...Array(7)].map((_, i) => shift(monday, i));
  const startLabel = monday.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
  const endLabel = days[6].toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });

  const lines = [`## ${u.exportHeading} (${startLabel} bis ${endLabel})`];
  for (const c of h.checks) {
    const target = weekTarget(c);
    const n = days.filter((d) => checksAll[iso(d)]?.[c.id]).length;
    lines.push(`- ${c.label}: ${n}/${target}`);
  }
  const skinCounts = {};
  for (const d of days) {
    const v = allSkin[iso(d)];
    if (v) skinCounts[v] = (skinCounts[v] || 0) + 1;
  }
  const skinParts = de.ui.today.skinOptions
    .filter((o) => skinCounts[o.id])
    .map((o) => `${o.label} ${skinCounts[o.id]}×`);
  if (skinParts.length) lines.push(`- ${u.skinRowLabel}: ${skinParts.join(", ")}`);
  const rate = h.topf?.rate || 0;
  if (rate) lines.push(`- ${u.exportPot}: ${euro(points(checksAll, days.map(iso)) * rate, "de-DE")}`);
  return lines.join("\n");
}

// ---------- Send weekly status to the brain (GitHub contents API) ----------
// Every checkable item in the payload has a stable id like "buy-1a2b3c4d".
function checkableItems(node, out = {}) {
  if (Array.isArray(node)) node.forEach((n) => checkableItems(n, out));
  else if (node && typeof node === "object") {
    if (typeof node.id === "string" && /^[a-z]+-[0-9a-f]{8}$/.test(node.id)) {
      const name = node.label && node.text ? `${node.label}: ${node.text}` : node.text || node.was || node.label;
      if (name) out[node.id] = { name, defaultDone: !!node.defaultDone };
    }
    Object.values(node).forEach((v) => checkableItems(v, out));
  }
  return out;
}

function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const year = t.getUTCFullYear();
  const week = Math.ceil(((t - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return { year, week: String(week).padStart(2, "0") };
}

function brainNote() {
  const u = (data.de || data).ui.history;
  const items = checkableItems(data.de || data);
  const todo = store.get("glow:todo", {});
  const done = Object.entries(todo)
    .filter(([id, v]) => v && items[id] && !items[id].defaultDone)
    .map(([id]) => `- [x] ${items[id].name}`);
  const parts = ["---", "typ: notiz", "quelle: glow-app", "---", buildWeekMarkdown()];
  if (done.length) parts.push("", `## ${u.doneTitle}`, ...done);
  return parts.join("\n") + "\n";
}

async function sendToBrain() {
  const u = data.ui.history;
  let token = store.get("glow:ghtoken", null);
  if (!token) {
    token = (window.prompt(u.tokenPrompt) || "").trim();
    if (!token) return;
  }
  const { year, week } = isoWeek(new Date());
  const path = `${u.sync.folder}/app-wochenstand-${year}-kw${week}.md`;
  const api = `https://api.github.com/repos/${u.sync.repo}/contents/${path}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  try {
    toast(u.sending);
    const existing = await fetch(api, { headers, cache: "no-store" });
    if (existing.status === 401) throw new Error("auth");
    const sha = existing.ok ? (await existing.json()).sha : undefined;
    const res = await fetch(api, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        message: `inbox: app-wochenstand kw${week}`,
        content: b64(new TextEncoder().encode(brainNote())),
        ...(sha ? { sha } : {}),
      }),
    });
    if (res.status === 401 || res.status === 403 || res.status === 404) throw new Error("auth");
    if (!res.ok) throw new Error("http");
    store.set("glow:ghtoken", token);
    toast(u.sent);
  } catch (e) {
    if (e.message === "auth") {
      store.del("glow:ghtoken");
      toast(u.tokenError);
    } else toast(navigator.onLine ? u.sendError : u.sendOffline);
  }
}

function downloadBackup() {
  const dump = {
    version: 1,
    exportedAt: new Date().toISOString(),
    checks: store.get("glow:checks", {}),
    steps: store.get("glow:steps", {}),
    skin: store.get("glow:skin", {}),
    todo: store.get("glow:todo", {}),
    jokers: store.get("glow:jokers", []),
    spent: store.get("glow:spent", []),
    paused: pausedMap(),
    minimal: store.get("glow:minimal", {}),
    reward: rewardMode(),
    theme: getTheme(),
  };
  const blob = new Blob([JSON.stringify(dump, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: `backup-${todayIso()}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  store.set("glow:lastBackup", todayIso());
}

// A quiet reminder once the last backup is over a week old (the phone may clear web storage).
function backupCard() {
  const u = data.ui.history;
  const last = store.get("glow:lastBackup", null);
  const since = last || Object.keys(store.get("glow:checks", {})).sort()[0];
  if (!since || (fromIso(todayIso()) - fromIso(since)) / 864e5 < 7) return null;
  const day = last && fromIso(last).toLocaleDateString(LOC(), { day: "2-digit", month: "2-digit" });
  return el(
    "section",
    { class: "card-pad" },
    el("h2", {}, u.backupTitle),
    el("p", { class: "small muted" }, last ? u.backupOld.replace("{d}", day) : u.backupNone),
    el(
      "button",
      {
        type: "button",
        class: "btn-soft",
        onclick: () => {
          downloadBackup();
          renderToday();
        },
      },
      u.downloadBackup
    )
  );
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = el("textarea", { style: "position:fixed;opacity:0" }, text);
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast(okMsg);
}

// One page to show at the dermatologist: what was used how often, and how the skin reacted.
function visitCard() {
  const u = data.ui.plan;
  const h = data.heute;
  const days = [...Array(28)].map((_, i) => shift(new Date(), -i)); // newest first
  const steps = store.get("glow:steps", {});
  const skin = store.get("glow:skin", {});
  const checks = allChecks();
  const day = (k) => fromIso(k).toLocaleDateString(LOC(), { day: "2-digit", month: "2-digit" });
  const activeIds = h.abend_steps.filter((s) => s.slot === "active").map((s) => s.id);
  const used = {};
  for (const d of days) {
    const k = iso(d);
    if (!activeIds.some((id) => steps[k]?.pm?.[id])) continue;
    const night = eveningSummary(h, d);
    if (!night.isRest) (used[night.label] = used[night.label] || []).push(k);
  }
  const count = (id) => days.filter((d) => checks[iso(d)]?.[id]).length;
  const skinParts = data.ui.today.skinOptions
    .map((o) => {
      const ks = days.map(iso).filter((k) => skin[k] === o.id).reverse();
      if (!ks.length) return null;
      return `${o.label} ${ks.length}×` + (o.id === "gereizt" ? ` (${ks.map(day).join(", ")})` : "");
    })
    .filter(Boolean);
  const rows = [
    { title: u.visitPhase, text: phaseFor(h, todayIso()).label },
    ...Object.entries(used).map(([label, ks]) => ({ title: label, text: u.visitUsed.replace("{n}", ks.length).replace("{d}", day(ks[0])) })),
    { title: u.visitRoutine, text: u.visitRoutineText.replace("{a}", count("morgen")).replace("{p}", count("abend")) },
    { title: u.visitSkin, text: skinParts.join(", ") || u.visitNone },
  ];
  const text = [`${u.visitTitle} (${u.visitSub})`, ...rows.map((r) => `- ${r.title}: ${r.text}`)].join("\n");
  return el(
    "section",
    { class: "section-stack" },
    el("div", { class: "section-head" }, el("h2", {}, u.visitTitle)),
    el(
      "div",
      { class: "card-pad" },
      el("p", { class: "small muted" }, u.visitSub),
      kvList(rows),
      el("button", { type: "button", class: "btn-soft", onclick: () => copyText(text, u.visitCopied) }, u.visitCopy)
    )
  );
}

function renderHistory() {
  const u = data.ui.history;
  const h = data.heute;
  const tIso = todayIso();
  const todayDate = new Date();
  const monday = shift(todayDate, -((todayDate.getDay() + 6) % 7));
  const weekDays = [...Array(7)].map((_, i) => shift(monday, i));
  const last14 = [...Array(14)].map((_, i) => shift(todayDate, i - 13));
  const checksAll = allChecks();
  const ownChecks = store.get("glow:checks", {});
  const allSkin = store.get("glow:skin", {});

  // After a break the history counts from the restart; earlier days stay visible but faded.
  const restart = [restartDay(tIso)].find((r) => r && r > iso(last14[0])) || null;
  let weekHits = 0;
  let weekTargets = 0;
  let loggedDays = 0;
  for (const d of weekDays) {
    const k = iso(d);
    if (k > tIso || (restart && k < restart)) continue;
    const rec = checksAll[k] || {};
    // Only own entries count as logged; pre-filled values do not.
    if (Object.values(ownChecks[k] || {}).some(Boolean) || allSkin[k]) loggedDays++;
    for (const c of h.checks) {
      if (scheduledOn(c, d)) {
        weekTargets++;
        if (rec[c.id]) weekHits++;
      }
    }
  }
  // Weekly goals count once per week, capped at their target.
  for (const c of h.checks.filter((x) => x.pro_woche)) {
    weekTargets += c.pro_woche;
    weekHits += Math.min(c.pro_woche, weekCount(c, todayDate, checksAll));
  }
  const elapsedDays = weekDays.filter((d) => iso(d) <= tIso && !(restart && iso(d) < restart)).length;

  const header = el(
    "header",
    { class: "head" },
    el("div", { class: "head-text" }, el("h1", {}, u.title)),
    el("div", { class: "head-actions" }, themeButton())
  );

  const kpis = el(
    "div",
    { class: "kpi-row" },
    el(
      "div",
      { class: "kpi-box" },
      el("span", { class: "kpi-num" }, `${weekHits}/${weekTargets}`),
      el("span", { class: "small muted" }, u.weekTitle)
    ),
    el(
      "div",
      { class: "kpi-box" },
      el("span", { class: "kpi-num" }, `${loggedDays}/${elapsedDays}`),
      el("span", { class: "small muted" }, u.daysLogged.replace("{n}", String(loggedDays)).replace("{t}", String(elapsedDays)))
    )
  );

  const matrixCard = el(
    "section",
    { class: "section-stack" },
    el("div", { class: "section-head" }, el("h2", {}, u.matrixTitle)),
    el(
      "div",
      { class: "card-pad" },
      h.checks.map((c) => {
        let hits = 0;
        let targets = 0;
        const cells = last14.map((d) => {
          const k = iso(d);
          const scheduled = c.pro_woche || scheduledOn(c, d);
          const done = !!checksAll[k]?.[c.id];
          const before = !!restart && k < restart;
          if (scheduledOn(c, d) && !before) {
            targets++;
            if (done) hits++;
          }
          const cls = [
            "m-cell",
            done ? "is-done" : scheduled ? "" : "is-off",
            before ? "is-before" : "",
            k === tIso ? "is-today" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return el("div", { class: cls });
        });
        if (c.pro_woche) {
          // Two weeks shown: target is twice the weekly goal.
          const counted = last14.filter((d) => !(restart && iso(d) < restart));
          targets = Math.ceil(counted.length / 7) * c.pro_woche;
          hits = Math.min(targets, counted.filter((d) => checksAll[iso(d)]?.[c.id]).length);
        }
        return el(
          "div",
          { class: "matrix-item" },
          el("div", { class: "matrix-head" }, el("span", { class: "small" }, c.label), el("span", { class: "matrix-pct" }, u.ofPlanned.replace("{n}", hits).replace("{t}", targets))),
          el("div", { class: "matrix-cells" }, cells)
        );
      }),
      restart
        ? el("p", { class: "small muted" }, u.restartNote.replace("{d}", fromIso(restart).toLocaleDateString(LOC(), { day: "2-digit", month: "2-digit" })))
        : null
    )
  );

  // Active of each evening above the skin of the next day, so a trigger becomes visible.
  const skinWord = (v) => data.ui.today.skinOptions.find((o) => o.id === v)?.label || v;
  const pairs = last14
    .filter((d) => allSkin[iso(shift(d, 1))])
    .reverse()
    .map((d) => {
      const next = allSkin[iso(shift(d, 1))];
      return el(
        "li",
        { class: "pair-item" },
        el("span", { class: "pair-day" }, d.toLocaleDateString(LOC(), { weekday: "short", day: "2-digit", month: "2-digit" })),
        el(
          "span",
          { class: "pair-text" },
          el("span", { class: "pair-active" }, nightFor(h, d).label + (checksAll[iso(d)]?.abend ? "" : ", " + u.notTicked)),
          el("span", { class: "pair-skin" + (next === "gereizt" ? " is-strong" : "") }, u.skinNext.replace("{x}", skinWord(next)))
        )
      );
    });
  const pairCard = el(
    "section",
    { class: "section-stack" },
    el("div", { class: "section-head" }, el("h2", {}, u.pairTitle)),
    el("div", { class: "card-pad" }, pairs.length ? el("ul", { class: "pair-list" }, pairs) : el("p", { class: "small muted" }, u.pairEmpty))
  );

  const fileInput = el("input", {
    type: "file",
    accept: "application/json",
    hidden: true,
    onchange: async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (parsed.checks) store.set("glow:checks", parsed.checks);
        if (parsed.steps) store.set("glow:steps", parsed.steps);
        if (parsed.skin) store.set("glow:skin", parsed.skin);
        if (parsed.todo) store.set("glow:todo", parsed.todo);
        if (parsed.jokers) store.set("glow:jokers", parsed.jokers);
        if (parsed.spent) store.set("glow:spent", parsed.spent);
        if (parsed.paused) store.set("glow:paused", parsed.paused);
        if (parsed.minimal) store.set("glow:minimal", parsed.minimal);
        if (parsed.reward) store.set("glow:reward", parsed.reward);
        if (parsed.theme) applyTheme(parsed.theme);
        toast(u.imported);
        renderHistory();
      } catch {
        toast(u.importError);
      }
    },
  });

  const exportCard = el(
    "section",
    { class: "section-stack" },
    el("div", { class: "section-head" }, el("h2", {}, u.exportTitle)),
    el(
      "div",
      { class: "card" },
      el("button", { type: "button", class: "btn-accent", onclick: sendToBrain }, u.sendWeek),
      el(
        "button",
        {
          type: "button",
          class: "btn-soft",
          onclick: () => copyText(buildWeekMarkdown(), u.copied),
        },
        u.copyWeek
      ),
      el(
        "div",
        { class: "btn-row" },
        el("button", { type: "button", class: "btn-soft", onclick: downloadBackup }, u.downloadBackup),
        el("button", { type: "button", class: "btn-soft", onclick: () => fileInput.click() }, u.importBackup)
      ),
      fileInput
    )
  );

  const themeCard = el(
    "section",
    { class: "section-stack" },
    el("div", { class: "section-head" }, el("h2", {}, u.appearanceTitle)),
    el(
      "div",
      { class: "card" },
      segmentedControl(u.themeOptions, getTheme(), "seg-3 seg-on-card", (mode) => {
        applyTheme(mode);
        renderHistory();
      })
    ),
    el("div", { class: "section-head" }, el("h2", {}, u.languageTitle)),
    el(
      "div",
      { class: "card" },
      segmentedControl(
        [
          { id: "de", label: "Deutsch" },
          { id: "en", label: "English (US)" },
        ],
        lang,
        "seg-2 seg-on-card",
        (id) => {
          if (id === lang) return;
          store.set("glow:lang", id);
          location.reload();
        }
      )
    ),
    data.heute.topf?.rate ? el("div", { class: "section-head" }, el("h2", {}, u.rewardTitle)) : null,
    data.heute.topf?.rate
      ? el(
          "div",
          { class: "card" },
          segmentedControl(u.rewardOptions, rewardMode(), "seg-2 seg-on-card", (id) => {
            store.set("glow:reward", id);
            renderHistory();
          })
        )
      : null
  );

  const footer = el(
    "div",
    { class: "stand-row" },
    el("span", { class: "tiny muted" }, u.standPrefix + standText(data.stand)),
    el(
      "button",
      {
        type: "button",
        class: "link-btn",
        onclick: () => {
          store.del("glow:pw");
          store.del("glow:keys");
          store.del("glow:ghtoken");
          data = null;
          extra = null;
          showUnlock();
        },
      },
      u.lockButton
    )
  );

  const bd = badges(checksAll);
  const badgeCard = (data.heute.abzeichen || []).length
    ? el(
        "section",
        { class: "section-stack" },
        el("div", { class: "section-head" }, el("h2", {}, u.badgesTitle)),
        el(
          "div",
          { class: "card-pad" },
          bd.earned.length
            ? el("div", { class: "badge-list" }, bd.earned.map((b) => el("span", { class: "badge-chip" }, b)))
            : el("p", { class: "small muted" }, u.badgesNone),
          bd.next ? el("p", { class: "small muted" }, u.badgeNext.replace("{b}", bd.next.label).replace("{r}", bd.next.rest)) : null
        )
      )
    : null;

  view.replaceChildren(header, kpis, matrixCard, pairCard, ...[badgeCard].filter(Boolean), exportCard, themeCard, footer);
}

// ---------- Routing & startup ----------
function route(keepScroll = false) {
  const hash = location.hash.slice(1) || "today";
  const current = ["today", "plan", "health", "history"].includes(hash) ? hash : "today";
  for (const a of tabs.children) {
    if (a.dataset.id === current) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  const y = window.scrollY;
  if (current === "today") renderToday();
  else if (current === "plan") renderPlan();
  else if (current === "health") renderHealth();
  else renderHistory();
  window.scrollTo(0, keepScroll ? y : 0);
}

function start() {
  document.title = data.ui.brand;
  tabs.replaceChildren(
    ...data.ui.tabs.map((t) => {
      const a = el("a", { href: "#" + t.id }, svg(ICONS[t.icon]), el("span", {}, t.label));
      a.dataset.id = t.id;
      return a;
    })
  );
  tabs.hidden = false;
  navigator.storage?.persist?.(); // ask the browser not to clear the ticks
  route();
  healViewport();
}

// iOS home-screen apps: after the keyboard closes the viewport can stay
// shrunk and the fixed dock floats mid-screen; a forced reflow resets it.
function healViewport() {
  setTimeout(() => {
    const y = window.scrollY;
    document.body.style.display = "none";
    void document.body.offsetHeight;
    document.body.style.display = "";
    window.scrollTo(0, y);
  }, 350);
}
document.addEventListener("focusout", (e) => {
  if (e.target.matches?.("input, textarea")) healViewport();
});

window.addEventListener("hashchange", () => data && route());
let hiddenAt = Date.now();
let lastDay = todayIso();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return void (hiddenAt = Date.now());
  healViewport();
  if (!data) return;
  // A new day or a long break: back to today and to the fitting half of the day.
  const onToday = (location.hash || "#today") === "#today";
  if (lastDay !== todayIso() || Date.now() - hiddenAt > 30 * 60 * 1000) {
    lastDay = todayIso();
    selectedIso = lastDay;
    periodMode = null;
    route(!onToday);
  } else if (onToday) renderToday();
});

if (window.matchMedia) {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (getTheme() === "system") applyTheme("system");
  });
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");

(async () => {
  const pw = store.get("glow:pw", null);
  if (!pw) return showUnlock();
  try {
    await loadAll(pw);
    start();
  } catch {
    showUnlock(T0.again);
  }
})();
