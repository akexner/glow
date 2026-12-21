// Glow-up PWA: decrypts data.bin (AES-GCM, PBKDF2 key) and renders it. No personal data in this file.
const ITERATIONS = 600000;
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const view = document.getElementById("view");
const tabs = document.getElementById("tabs");
let data = null;
let dayOffset = 0;

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) n.append(c);
  return n;
}

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(pw, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
}

async function decrypt(pw) {
  const buf = new Uint8Array(await (await fetch("data.bin", { cache: "no-store" })).arrayBuffer());
  const salt = buf.slice(0, 16), iv = buf.slice(16, 28), body = buf.slice(28);
  // Cache the derived key per salt, so a launch does not re-run PBKDF2.
  const cached = store.get("glow:key", null);
  let key;
  if (cached && cached.salt === b64(salt)) {
    key = await crypto.subtle.importKey("raw", unb64(cached.key), "AES-GCM", false, ["decrypt"]);
  } else {
    key = await deriveKey(pw, salt);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
    store.set("glow:key", { salt: b64(salt), key: b64(raw) });
  }
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, body);
  return JSON.parse(new TextDecoder().decode(plain));
}

function showUnlock(msg) {
  tabs.hidden = true;
  const input = el("input", { type: "password", autocomplete: "current-password", placeholder: "Passwort" });
  const err = el("p", { class: "muted small" }, msg || "");
  const form = el("form", { class: "unlock", onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = "Entsperre …";
    try {
      localStorage.removeItem("glow:key");
      data = await decrypt(input.value.trim());
      store.set("glow:pw", input.value.trim());
      start();
    } catch { err.textContent = "Passwort falsch oder keine Daten geladen."; }
  } }, el("h1", {}, "Glow-up"), input, el("button", { class: "primary", type: "submit" }, "Öffnen"), err);
  view.replaceChildren(form);
  input.focus();
}

// ---------- Today ----------
const iso = (d) => d.toLocaleDateString("sv-SE");
function shift(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }

function evening(h, d) {
  const wd = WD[d.getDay()];
  const phase = h.phasen.find((p) => !p.bis || iso(d) <= p.bis);
  let s = h.abend_plan[wd] || "–";
  if (!phase.tage.includes(wd)) s = s.replace(h.phasen_wirkstoff, "").replace(/^\s*\+\s*/, "");
  if (!phase.maske) s = s.replace(/\s*\+?\s*Maske/, "");
  s = s.trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "Nur pflegen";
}

function checksFor(h, d) {
  return h.checks.filter((c) => !c.nur || c.nur.includes(WD[d.getDay()]));
}

function renderToday() {
  const h = data.heute;
  const today = new Date();
  const d = shift(today, dayOffset);
  const key = iso(d);
  const all = store.get("glow:checks", {});
  const done = all[key] || {};

  const title = dayOffset === 0 ? "Heute" : dayOffset === -1 ? "Gestern" : d.toLocaleDateString("de-DE", { weekday: "long" });
  const header = el("div", {},
    el("div", { class: "day" },
      el("h1", {}, title),
      el("div", { class: "nav" },
        el("button", { "aria-label": "Tag zurück", onclick: () => { dayOffset--; renderToday(); } }, "‹"),
        dayOffset < 0 ? el("button", { "aria-label": "Tag vor", onclick: () => { dayOffset++; renderToday(); } }, "›") : null)),
    el("p", { class: "muted" }, d.toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" })));

  const morning = [el("h2", {}, "Morgens"), el("p", {}, h.morgens)];
  const night = [el("h2", {}, "Abends"), el("p", { class: "big" }, evening(h, d)),
    el("p", { class: "muted small" }, h.abend_grund)];
  const routine = today.getHours() < 12 || dayOffset !== 0 ? [...morning, ...night] : [...night, ...morning];

  const list = el("ul", { class: "checks" }, checksFor(h, d).map((c) => {
    const input = el("input", { type: "checkbox", onchange: (e) => {
      const a = store.get("glow:checks", {});
      a[key] = { ...(a[key] || {}), [c.id]: e.target.checked };
      store.set("glow:checks", a);
      renderWeek();
    } });
    input.checked = !!done[c.id];
    return el("li", {}, el("label", {}, input, el("span", { class: "box" }), el("span", {}, c.label)));
  }));

  const week = el("ul", { class: "week" });
  function renderWeek() {
    const a = store.get("glow:checks", {});
    const monday = shift(d, -((d.getDay() + 6) % 7));
    const days = [...Array(7)].map((_, i) => shift(monday, i));
    week.replaceChildren(...h.checks.map((c) => {
      const target = c.nur ? c.nur.length : 7;
      const n = days.filter((x) => a[iso(x)]?.[c.id]).length;
      return el("li", {}, el("span", {}, c.label), el("span", {}, `${n} von ${target}`));
    }));
  }
  renderWeek();

  const dates = el("ul", { class: "dates" }, h.termine.map((t) =>
    el("li", {}, el("strong", {}, t.was), " ", el("span", { class: "muted" }, t.next))));

  view.replaceChildren(header, ...routine,
    el("p", { class: "muted small" }, "Minimalversion zählt als geschafft: " + h.minimal),
    el("h2", {}, "Abhaken"), list,
    el("h2", {}, "Diese Woche"), week,
    el("h2", {}, "Behandlungen"), dates,
    el("p", { class: "stand muted" }, "Stand " + data.stand));
}

// ---------- Pages and routing ----------
function renderPage(id) {
  const page = data.pages.find((p) => p.id === id);
  const article = el("article");
  article.innerHTML = page.html;
  view.replaceChildren(article);
}

function route() {
  const id = location.hash.slice(1) || "heute";
  const known = id === "heute" || data.pages.some((p) => p.id === id);
  const current = known ? id : "heute";
  for (const a of tabs.children) a.toggleAttribute("aria-current", a.dataset.id === current);
  tabs.querySelector("[aria-current]")?.setAttribute("aria-current", "page");
  if (current === "heute") renderToday(); else renderPage(current);
  window.scrollTo(0, 0);
}

function start() {
  tabs.replaceChildren(...[{ id: "heute", label: "Heute" }, ...data.pages].map((p) => {
    const a = el("a", { href: "#" + p.id }, p.label);
    a.dataset.id = p.id;
    return a;
  }));
  tabs.hidden = false;
  route();
}

window.addEventListener("hashchange", () => data && route());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && data && (location.hash || "#heute") === "#heute") renderToday();
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");

(async () => {
  const pw = store.get("glow:pw", null);
  if (!pw) return showUnlock();
  try { data = await decrypt(pw); start(); }
  catch { showUnlock("Bitte Passwort neu eingeben."); }
})();
