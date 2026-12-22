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
let minimalMode = false;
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
    } catch {}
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
  route();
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
    kept.auto = { ...kept.auto, ...fresh.auto };
    kept.notes = { ...kept.notes, ...fresh.notes };
    store.set(keyName, kept);
  }
  extra = fresh ? { ...fresh, auto: kept.auto, notes: kept.notes } : null;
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
function phaseFor(h, dIso) {
  return h.phasen.find((p) => !p.bis || dIso <= p.bis) || h.phasen[h.phasen.length - 1];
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
  if (/lotion/i.test(label)) caution = data.ui.today.cautionLotion;
  else if (/maske/i.test(label)) caution = data.ui.today.cautionMask;
  else if (/pause/i.test(label)) caution = data.ui.today.cautionRest;
  return { label, caution, isRest: /pause/i.test(label) };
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
  return prev[c.id] === false || (Object.values(ownPrev).some(Boolean) && !prev[c.id]);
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

// Points only: every n points earn a joker that covers one missed day (like a streak freeze).
function jokers() {
  const every = data.heute.topf?.joker || 0;
  const pts = points();
  const used = store.get("glow:jokers", []);
  return { every, pts, used, left: every ? Math.floor(pts / every) - used.length : 0 };
}

// Returns true if a joker covers this miss (uses one the first time it is needed).
function jokerCovers(dayIso, id) {
  if (rewardMode() !== "points") return false;
  const j = jokers();
  if (j.used.some((x) => x.day === dayIso && x.id === id)) return true;
  if (j.left < 1) return false;
  store.set("glow:jokers", [...j.used, { day: dayIso, id }]);
  return true;
}

function jokerCard() {
  const u = data.ui.today;
  const j = jokers();
  if (!j.every) return null;
  const rest = j.every - (j.pts % j.every);
  const pct = Math.round(((j.pts % j.every) / j.every) * 100);
  return el(
    "section",
    { class: "card-pad" },
    el("div", { class: "reward-head" }, el("h2", {}, u.jokerTitle), el("span", { class: "reward-sum" }, u.jokerHave.replace("{n}", Math.max(0, j.left)))),
    el("p", { class: "small muted" }, u.jokerNext.replace("{p}", money(rest * data.heute.topf.rate))),
    el("div", { class: "progress-track" }, el("div", { class: "progress-fill", style: `width:${pct}%` })),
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

  const header = el(
    "header",
    { class: "head" },
    el(
      "div",
      { class: "head-text" },
      el("h1", {}, title),
      el("p", { class: "muted small" }, dateLabel)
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

  // Active routine card
  const night = eveningSummary(h, d);
  // "Haut heute" steers the evening: irritated skin pauses the active, blemishes get a reminder.
  const skinToday = isFuture ? null : getSkin(selectedIso);
  if (skinToday === "gereizt") Object.assign(night, { label: u.skinIrritatedLabel, caution: u.skinIrritated, isRest: true });
  else if (skinToday === "unrein") night.caution = [u.skinBlemish, night.caution].filter(Boolean).join(". ");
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
    : minimalMode
      ? u.minimalActive
      : requiredDone
        ? u.done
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
            minimalMode = !minimalMode;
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
      { class: "seg seg-3" },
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

  view.replaceChildren(header, strip, ...[fresh].filter(Boolean), ampm, routineCard, checksSection, ...[reward].filter(Boolean), ...todayCards, skinSection);
}

// ---------- View: Glow-up (Plan / Regal & Termine / Garderobe) ----------
function renderPlan() {
  const u = data.ui.plan;
  const g = data.glow;
  const w = data.garderobe;
  const h = data.heute;
  const tIso = todayIso();
  const todayWd = WD[new Date().getDay()];
  const curPhase = phaseFor(h, tIso);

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
          const ph = g.phasen[idx];
          const isCurrent = ph && ph.bis === curPhase.bis;
          return el(
            "div",
            { class: `phase-block${isCurrent ? " is-current" : ""}` },
            el(
              "div",
              { class: "phase-top" },
              el("span", { class: "kv-label phase-name" }, p.label),
              isCurrent ? el("span", { class: "phase-state" }, u.phaseActive) : null
            ),
            el("span", { class: "kv-value" }, p.text)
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
            const meta = [t.next, t.rhythmus ? u.rhythmPrefix + t.rhythmus : "", t.letzter ? u.lastPrefix + t.letzter : ""]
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
    nodes.push(termsSection);

    const shelfSection = el(
      "section",
      { class: "section-stack" },
      el("div", { class: "section-head" }, el("h2", {}, u.shelfTitle)),
      el(
        "div",
        { class: "card-pad" },
        el(
          "ul",
          { class: "kv-list" },
          g.produkte.map((grp) =>
            el(
              "li",
              { class: "kv-item" },
              el("span", { class: "kv-label" }, grp.gruppe),
              el("span", { class: "kv-value" }, grp.eintraege.join(", "))
            )
          )
        )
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
    theme: getTheme(),
  };
  const blob = new Blob([JSON.stringify(dump, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: `backup-${todayIso()}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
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
  const allSkin = store.get("glow:skin", {});

  let weekHits = 0;
  let weekTargets = 0;
  let loggedDays = 0;
  for (const d of weekDays) {
    const k = iso(d);
    if (k > tIso) continue;
    const rec = checksAll[k] || {};
    if (Object.values(rec).some(Boolean) || allSkin[k]) loggedDays++;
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
  const weekPct = weekTargets ? Math.round((weekHits / weekTargets) * 100) : 0;
  const elapsedDays = Math.min(7, ((todayDate.getDay() + 6) % 7) + 1);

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
      el("span", { class: "kpi-num" }, `${weekPct} %`),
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
          if (scheduledOn(c, d)) {
            targets++;
            if (done) hits++;
          }
          const cls = [
            "m-cell",
            done ? "is-done" : scheduled ? "" : "is-off",
            k === tIso ? "is-today" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return el("div", { class: cls });
        });
        if (c.pro_woche) {
          // Two weeks shown: target is twice the weekly goal.
          targets = 2 * c.pro_woche;
          hits = Math.min(targets, last14.filter((d) => checksAll[iso(d)]?.[c.id]).length);
        }
        const pct = targets ? Math.round((hits / targets) * 100) : 0;
        return el(
          "div",
          { class: "matrix-item" },
          el("div", { class: "matrix-head" }, el("span", { class: "small" }, c.label), el("span", { class: "matrix-pct" }, `${pct} %`)),
          el("div", { class: "matrix-cells" }, cells)
        );
      }),
      el(
        "div",
        { class: "matrix-item", style: "margin-top:4px" },
        el(
          "div",
          { class: "matrix-head" },
          el("span", { class: "small" }, u.skinRowLabel),
          el(
            "span",
            { class: "tiny skin-legend" },
            data.ui.today.skinOptions.map((o) =>
              el("span", { class: o.id === "ruhig" ? "tone-ok" : o.id === "unrein" ? "tone-warn" : "" , style: o.id === "gereizt" ? "color:var(--accent);font-weight:600" : "" }, o.label)
            )
          )
        ),
        el(
          "div",
          { class: "matrix-cells" },
          last14.map((d) => {
            const k = iso(d);
            const v = allSkin[k];
            const cls = [
              "m-cell",
              v ? `is-${v}` : "",
              k === tIso ? "is-today" : "",
            ]
              .filter(Boolean)
              .join(" ");
            return el("div", { class: cls });
          })
        )
      )
    )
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
          onclick: async () => {
            const text = buildWeekMarkdown();
            try {
              await navigator.clipboard.writeText(text);
              toast(u.copied);
            } catch {
              const ta = el("textarea", { style: "position:fixed;opacity:0" }, text);
              document.body.append(ta);
              ta.select();
              document.execCommand("copy");
              ta.remove();
              toast(u.copied);
            }
          },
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

  view.replaceChildren(header, kpis, matrixCard, ...[badgeCard].filter(Boolean), exportCard, themeCard, footer);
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
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") healViewport();
  if (document.visibilityState === "visible" && data && (location.hash || "#today") === "#today") {
    selectedIso = todayIso();
    renderToday();
  }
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
