/**
 * HUSH — the page. No framework, no build step: one module the server hands out.
 *
 * Three phases, in order: a splash (once per tab), a gate (sign in with the
 * wallet ENS names as a flat's owner, or look around as a guest), and the app,
 * whose sections are hash routes so the browser's back button and a pasted
 * link both work.
 *
 * Everything shown comes from two places only: the building's public HCS topic
 * (replayed by the daemon into /api/deal*) and ENS (/api/flats). Everything
 * here that *asks* for something goes through `api()`, which carries the
 * session the owner opened with their own wallet. No key ever reaches this file.
 *
 * Text that came off the topic is set with textContent, never innerHTML: the
 * topic has no submit key, so anybody can put anything in a `reason`.
 */

/* ════════════════════════════ helpers ════════════════════════════ */
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const h = (tag, cls, ...kids) => {
  const n = el(tag, cls);
  for (const k of kids.flat()) if (k != null && k !== false) n.append(typeof k === "string" || typeof k === "number" ? document.createTextNode(String(k)) : k);
  return n;
};
const link = (href, text, cls) => { const a = el("a", cls ?? null, text); a.href = href; a.target = "_blank"; a.rel = "noreferrer"; return a; };
const money = (n) => (Number(n ?? 0) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
const flat = (n) => String(n ?? "").split(".")[0];
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : String(a ?? ""));
const hhmm = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? "?" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }); };
const day = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? "" : d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }); };
const ago = (iso) => {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return "";
  if (s < 60) return `${Math.max(0, s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const tzName = (() => { try { return new Intl.DateTimeFormat([], { timeZoneName: "short" }).formatToParts(new Date()).find((x) => x.type === "timeZoneName")?.value ?? ""; } catch { return ""; } })();
const paidAs = (p) => (p.chain === "sepolia" ? `${money(p.amount)} hUSDC → ${p.token}` : `${money(p.amount)} hUSDC`);
const place = (c) => (c === "sepolia" ? "Sepolia" : c === "hedera" ? "Hedera" : String(c));
const hashscan = (kind, id) => `https://hashscan.io/testnet/${kind}/${id}`;
const etherscan = (kind, id) => `https://sepolia.etherscan.io/${kind}/${id}`;
const ensApp = (name) => `https://sepolia.app.ens.domains/${name}`;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const humanise = (t) => String(t ?? "").replace(/\b\d{7,}\b/g, (n) => `${money(Number(n))} hUSDC`);
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");
const payLink = (p) => (p.chain === "sepolia" ? link(etherscan("tx", p.tx), `${short(p.tx)} ↗`, "mono") : link(hashscan("schedule", p.tx), `${p.tx} ↗`, "mono"));

/** A stable two-colour gradient per address, so a wallet is recognisable at a glance. */
const avatar = (addr) => {
  let x = 0;
  for (const c of String(addr).toLowerCase()) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  const a = x % 360, b = (a + 70 + (x % 90)) % 360;
  const i = el("span", "ava");
  i.style.background = `linear-gradient(135deg, hsl(${a} 80% 62%), hsl(${b} 75% 45%))`;
  return i;
};

function toast(text, kind = "", ms = 4200) {
  const t = h("div", `toast ${kind}`, el("span", "ic", kind === "good" ? "✓" : kind === "bad" ? "!" : "•"), el("span", null, text));
  $("toasts").append(t);
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 320); }, ms);
}

/** Count a number up to its value, once, the first time it is shown. */
const lastShown = new Map();
function countUp(node, to, fmt = (v) => String(Math.round(v)), key) {
  if (calm || !Number.isFinite(to)) { node.textContent = fmt(to); return; }
  const from = key ? (lastShown.get(key) ?? 0) : 0;
  if (key) lastShown.set(key, to);
  if (from === to) { node.textContent = fmt(to); return; }
  const t0 = performance.now(), dur = 900;
  const tick = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    node.textContent = fmt(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/* ════════════════════════════ state ══════════════════════════════ */
const S = {
  ctx: { building: null, topicId: null, live: false, preview: false },
  flats: [],
  deals: [],            // [{dealId, host, status, messages}]
  details: new Map(),   // dealId → /api/deal payload
  dealId: null,         // the night every section is about
  session: null,        // {token, flat, address}
  pending: [],
  view: "overview",
  guest: false,
};

async function getJson(path) {
  const res = await fetch(path, { headers: S.session ? { authorization: `Bearer ${S.session.token}` } : {} });
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  return res.json();
}
/** Every write goes through here, so the session header is never forgotten. */
async function api(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(S.session ? { authorization: `Bearer ${S.session.token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? `${path} failed (${res.status})`);
  return out;
}

/* ════════════════════════ deriving a night ═══════════════════════ */
/**
 * One place that turns a deal's raw messages into what every section needs,
 * so the overview, the board, the vault and the receipt never disagree.
 */
function summarise(d) {
  if (!d?.deal) return null;
  const ms = d.messages ?? [];
  const by = (t) => ms.filter((m) => m.type === t);
  const deal = d.deal;
  const host = deal.host;
  const request = by("REQUEST")[0];
  const escrowed = by("ESCROWED")[0];
  const violation = by("VIOLATION")[0];
  const settled = by("SETTLED")[0];
  const accepts = by("ACCEPT");
  const agreed = new Map();
  for (const a of accepts) {
    const n = a.from === host ? a.to : a.from;
    if (n) agreed.set(n, a.body?.price ?? 0);
  }
  const payouts = settled?.body?.payouts ?? [];
  const stage = settled ? 6 : (d.readings?.length || violation) ? 5 : escrowed ? 4 : agreed.size ? 3 : by("QUOTE").length || by("DECLINE").length ? 2 : request ? 1 : 0;
  return {
    id: deal.deal_id, host, kind: deal.kind, start: deal.start, end: deal.end_ts, maxDb: deal.max_db, status: deal.status,
    request, escrowed, violation, settled, payouts, agreed, stage,
    budget: request?.body?.budget ?? null,
    quotes: by("QUOTE"), counters: by("COUNTER"), declines: by("DECLINE"), readings: d.readings ?? [],
    guardrails: by("GUARDRAIL"), messages: ms,
    escrowTotal: escrowed ? (escrowed.body?.amount ?? 0) + (escrowed.body?.bond ?? 0) : 0,
    paidTotal: payouts.reduce((s, p) => s + (p.amount ?? 0), 0),
    ts: request?.ts ?? ms[0]?.ts ?? deal.start,
  };
}
const STAGES = ["requested", "priced", "agreed", "escrowed", "measured", "settled"];
function pipeline(s) {
  const box = el("div", "pipeline");
  STAGES.forEach((name, i) => {
    const n = i + 1;
    let cls = "st";
    if (s && s.stage >= n) cls += " done";
    if (s && name === "measured" && s.violation) cls = "st bad";
    if (s && s.stage === n - 1 && s.status !== "settled") cls += " now";
    box.append(el("div", cls, name === "measured" && s?.violation ? "breached" : name));
  });
  return box;
}

/* ═════════════════════════ splash & gate ═════════════════════════ */
function phase(p) { document.body.dataset["phase"] = p; }

function setSteps(n, ok) {
  $("signsteps").hidden = false;
  for (const s of $("signsteps").children) {
    const k = Number(s.dataset["s"]);
    s.className = k < n || (ok && k === n) ? "ok" : k === n ? "on" : "";
  }
}
const gateSay = (text, kind) => { $("gatesaid").textContent = text; $("gatesaid").className = `said${kind ? ` ${kind}` : ""}`; };

/**
 * Prove you own a flat, with ENS as the authority. The wallet signs a sentence,
 * not a transaction; the server recovers the address and checks it against the
 * flat's own `hush.owner` record on Sepolia.
 */
async function connect(fromApp) {
  const say = fromApp ? (t, k) => toast(t, k) : gateSay;
  if (!S.ctx.live) { say("This deployment runs no agents, so there is nothing to sign in to. Explore as a guest.", "bad"); return; }
  const eth = window.ethereum;
  if (!eth) { say("No wallet in this browser. MetaMask (or any EIP-1193 wallet) works — it only signs a message.", "bad"); return; }
  const btn = $("connect");
  btn.classList.add("busy");
  try {
    setSteps(1);
    gateSay("Waiting for your wallet…");
    const [address] = await eth.request({ method: "eth_requestAccounts" });
    setSteps(2);
    gateSay(`Looking up which flat ENS says ${short(address)} owns…`);
    // Re-read ENS now, not at page load: a `pnpm claim` made a minute ago must count.
    S.flats = await getJson("/api/flats").catch(() => S.flats);
    let mine = S.flats.filter((f) => f.owner && f.owner.toLowerCase() === address.toLowerCase());
    if (!mine.length && S.ctx.preview) {
      // Preview has no chain: lend this wallet a sample flat so sign-in can be tried.
      const { flat: lent } = await api("/api/preview/claim", { address });
      S.flats = await getJson("/api/flats");
      mine = S.flats.filter((f) => f.name === lent);
      toast(`Preview: ${lent} is lent to this wallet. On the live app, ENS decides.`);
    }
    if (!mine.length) {
      setSteps(2);
      say(`ENS says no flat in ${S.ctx.building} is owned by ${short(address)}. Its owner must run: pnpm claim <flat> ${address} — then wait a minute and connect again.`, "bad");
      return;
    }
    const target = mine.find((f) => f.hosted) ?? mine[0];
    const { nonce, message } = await api("/api/nonce", { flat: target.name, address });
    setSteps(3);
    gateSay("Sign the sentence in your wallet — no gas, no transaction.");
    const signature = await eth.request({ method: "personal_sign", params: [message, address] });
    setSteps(4);
    const s = await api("/api/signin", { nonce, signature });
    S.session = { token: s.token, flat: s.flat, address: s.address };
    try { sessionStorage.setItem("hush.session", JSON.stringify(S.session)); } catch { /* private mode */ }
    setSteps(4, true);
    gateSay(`Signed in as Flat ${flat(s.flat)}.`, "good");
    S.guest = false;
    renderWho();
    setTimeout(() => enterApp(fromApp ? S.view : "overview"), fromApp ? 0 : 450);
    toast(`ENS confirms ${short(s.address)} owns ${s.flat}.`, "good");
  } catch (e) {
    say(e?.code === 4001 ? "Signature cancelled — nothing was signed." : String(e?.message ?? e), "bad");
  } finally {
    btn.classList.remove("busy");
  }
}

async function signOut() {
  try { await api("/api/signout"); } catch { /* the session dies in an hour anyway */ }
  S.session = null;
  try { sessionStorage.removeItem("hush.session"); sessionStorage.removeItem("hush.guest"); } catch { /* */ }
  renderWho();
  $("signsteps").hidden = true;
  gateSay("");
  phase("gate");
}

function enterApp(view) {
  phase("app");
  route(view ?? (location.hash.slice(2) || "overview"));
  renderAll();
}

/* ════════════════════════════ router ═════════════════════════════ */
const TITLES = {
  overview: ["Overview", "Everything the building's agents agreed, held and paid"],
  ask: ["Ask for a night", "Your agent asks, prices come back, it haggles inside your budget"],
  night: ["Live night", "The night replayed from its signed messages"],
  building: ["Flats · ENS", "Every flat's agent, discovered and read from ENS"],
  escrow: ["Escrow · Hedera", "Threshold escrow and the payout that schedules itself"],
  payouts: ["Payouts · Uniswap", "Paid in the coin your ENS record asks for"],
  meter: ["Noise meter", "Signed 30-second windows from neighbours' phones"],
  log: ["Proof log", "Every message on the building's public topic"],
  tracks: ["Prize tracks", "What each sponsor does here, and the transaction that proves it"],
};
function route(view) {
  if (!TITLES[view]) view = "overview";
  S.view = view;
  if (location.hash !== `#/${view}`) history.replaceState(null, "", `#/${view}`);
  for (const v of document.querySelectorAll(".view")) v.classList.toggle("on", v.dataset["view"] === view);
  for (const a of document.querySelectorAll(".nav a")) a.classList.toggle("on", a.dataset["view"] === view);
  $("viewtitle").textContent = TITLES[view][0];
  $("viewsub").textContent = TITLES[view][1];
  document.body.classList.remove("navopen");
  if (view !== "night") player.pause();
  render(view);
  window.scrollTo({ top: 0, behavior: calm ? "auto" : "smooth" });
}
addEventListener("hashchange", () => { if (document.body.dataset["phase"] === "app") route(location.hash.slice(2)); });

function render(view) {
  try {
    ({ overview: renderOverview, ask: renderAsk, night: renderNight, building: renderBuilding, escrow: renderEscrow,
       payouts: renderPayouts, meter: renderMeter, log: renderLog, tracks: renderTracks })[view]?.();
  } catch (err) { console.error(err); }
}
function renderAll() { renderChrome(); render(S.view); }

/* ════════════════════════════ chrome ═════════════════════════════ */
function renderChrome() {
  const live = S.ctx.preview ? "preview" : S.ctx.live ? "live" : "off";
  const label = S.ctx.preview ? "preview data" : S.ctx.live ? "agents live" : "read-only";
  for (const id of ["sidelive", "gatelive"]) { $(id).className = `chip ${live}`; $(id).lastElementChild.textContent = label; }
  $("sidebuilding").textContent = S.ctx.building ?? "";
  $("gatebuilding").textContent = S.ctx.building ?? "";
  if (S.ctx.topicId) { $("sidetopic").textContent = `HCS topic ${S.ctx.topicId} ↗`; $("sidetopic").href = hashscan("topic", S.ctx.topicId); }
  $("previewbanner").hidden = !S.ctx.preview;
  renderWho();
  renderPicker();
  const mine = S.pending.length;
  $("pendbadge").hidden = !mine;
  $("pendbadge").textContent = String(mine);
}

function renderWho() {
  const box = $("who");
  box.replaceChildren();
  if (S.session) {
    const acct = h("div", "acct", avatar(S.session.address), h("span", null, el("b", null, `Flat ${flat(S.session.flat)}`), " ", el("span", "mono", short(S.session.address))));
    const out = el("button", "out", "sign out");
    out.addEventListener("click", () => { void signOut(); });
    acct.append(out);
    box.append(acct);
  } else {
    const b = el("button", "btn primary", "Connect wallet");
    b.addEventListener("click", () => phase("gate"));
    box.append(b);
  }
}

function renderPicker() {
  const pick = $("pick");
  const want = S.deals.map((d) => d.dealId).join(",") + "|" + S.dealId;
  if (pick.dataset["k"] === want) return;
  pick.dataset["k"] = want;
  pick.replaceChildren(...(S.deals.length ? S.deals.map((x, i) => {
    const s = summarise(S.details.get(x.dealId));
    const when = s ? `${day(s.start)} ${hhmm(s.start)}` : "";
    const o = el("option", null, `${i === 0 ? "● " : ""}Flat ${flat(x.host)} · ${when} · ${x.status}`);
    o.value = x.dealId;
    return o;
  }) : [el("option", null, "no nights yet")]));
  if (S.dealId) pick.value = S.dealId;
}
$("pick").addEventListener("change", () => { void selectDeal($("pick").value); });

/* ════════════════════════════ data ═══════════════════════════════ */
async function refreshDeals() {
  const list = await getJson("/api/deals");
  const changed = new Set();
  for (const x of list) {
    const old = S.deals.find((o) => o.dealId === x.dealId);
    if (!old || old.messages !== x.messages || old.status !== x.status || !S.details.has(x.dealId)) changed.add(x.dealId);
  }
  S.deals = list;
  // Details for every night (capped): the overview and the track pages
  // aggregate across all of them, not just the one on screen.
  await Promise.all([...changed].slice(0, 40).map(async (id) => S.details.set(id, await getJson(`/api/deal?id=${encodeURIComponent(id)}`))));
  if (!S.dealId || !S.deals.some((d) => d.dealId === S.dealId)) S.dealId = S.deals[0]?.dealId ?? null;
  return changed;
}

async function selectDeal(id) {
  if (!id) return;
  S.dealId = id;
  if (!S.details.has(id)) S.details.set(id, await getJson(`/api/deal?id=${encodeURIComponent(id)}`));
  theatreDeal = null;
  renderAll();
}
const current = () => summarise(S.details.get(S.dealId));
const allNights = () => S.deals.map((d) => summarise(S.details.get(d.dealId))).filter(Boolean);
const flatByName = (name) => S.flats.find((f) => f.name === name);

/* ═══════════════════════════ OVERVIEW ════════════════════════════ */
function kpi(label, value, color, sub, fmt) {
  const v = el("div", "v");
  const k = h("div", "kpi", h("div", "k", el("i"), label), v, sub ? el("div", "d", sub) : null);
  k.style.setProperty("--c", color);
  countUp(v, value, fmt, `kpi:${label}`);
  return k;
}
function renderOverview() {
  const nights = allNights();
  const hr = new Date().getHours();
  $("hellotag").textContent = hr < 5 ? "Late night" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
  $("hellotitle").textContent = S.session ? `Flat ${flat(S.session.flat)}, your building tonight.` : "Your building, tonight.";
  $("hellosub").textContent = `${S.flats.length || "Five"} agents on one public log in ${S.ctx.building ?? "the building"}. Here is everything they have agreed, held and paid.`;

  const escrowed = nights.reduce((s, n) => s + n.escrowTotal, 0);
  const paid = nights.reduce((s, n) => s + n.paidTotal, 0);
  const broken = nights.filter((n) => n.violation).length;
  const kept = nights.filter((n) => n.settled && !n.violation).length;
  const msgs = nights.reduce((s, n) => s + n.messages.length, 0);
  const swaps = nights.flatMap((n) => n.payouts).filter((p) => p.chain === "sepolia").length;
  const m = (v) => money(v * 1e6);
  $("kpis").replaceChildren(
    kpi("Nights negotiated", nights.length, "var(--window)", `${nights.filter((n) => !n.settled).length} still open`),
    kpi("Held in escrow", escrowed / 1e6, "var(--hedera)", "hUSDC, prices + bond", m),
    kpi("Paid out", paid / 1e6, "var(--money)", "hUSDC, nobody online", m),
    kpi("Kept · broken", kept, "var(--quiet)", `${broken} night${broken === 1 ? "" : "s"} paid a penalty`, (v) => `${Math.round(v)} · ${broken}`),
    kpi("Uniswap swaps", swaps, "var(--uni)", "payouts in the coin asked for"),
    kpi("Signed messages", msgs, "var(--ens)", "checked against ENS keys"),
  );

  const s = current();
  const box = $("ovdeal");
  box.replaceChildren();
  if (!s) box.append(h("div", "empty", el("b", null, "The building is quiet."), "Ask for a night and watch the agents answer."));
  else {
    box.append(h("div", "ovdeal-h", el("b", null, `${cap(s.kind)} at Flat ${flat(s.host)}`), el("span", "muted small", `${day(s.start)} · ${hhmm(s.start)}–${hhmm(s.end)} ${tzName} · ≤ ${s.maxDb} dB`)));
    box.append(pipeline(s));
    const rows = el("div", "board");
    rows.append(...boardRows(s).slice(0, 4));
    box.append(rows);
    if (s.settled) {
      const note = el("p", "muted small", s.violation
        ? `Broken: the host's ${money(s.escrowed?.body?.bond)} hUSDC bond went to the neighbours it kept awake.`
        : `Kept: ${money(s.paidTotal)} hUSDC paid out by a schedule that fired with nobody online.`);
      box.append(note);
    }
  }

  const feed = $("ovfeed");
  const recent = nights.flatMap((n) => n.messages.map((msg) => ({ msg, n }))).sort((a, b) => Date.parse(b.msg.ts) - Date.parse(a.msg.ts)).slice(0, 14);
  const seen = new Set([...feed.children].map((li) => li.dataset["k"]));
  feed.replaceChildren(...(recent.length ? recent.map(({ msg }) => {
    const li = h("li", null, el("span", "ic", ICON[msg.type] ?? "•"), h("span", null, el("b", null, `Flat ${flat(msg.from)} `), el("span", "muted", describe(msg))), el("span", "t", ago(msg.ts)));
    li.dataset["k"] = `${msg.seq}`;
    if (seen.size && !seen.has(li.dataset["k"])) li.classList.add("new");
    return li;
  }) : [h("li", null, el("span", "muted", "Nothing on the topic yet."))]));

  const topic = S.ctx.topicId;
  const ensFlats = S.flats.length;
  $("ovtracks").replaceChildren(
    trackMini("Hedera", "var(--hedera)", `${nights.filter((n) => n.escrowed).length}`, "escrows, each with a self-executing schedule", "#/escrow", topic ? `topic ${topic}` : ""),
    trackMini("ENS", "var(--ens)", `${ensFlats}`, `flats discovered under ${S.ctx.building ?? "the building"}`, "#/building", `${S.flats.filter((f) => f.owner).length} claimed by an owner wallet`),
    trackMini("Uniswap v4", "var(--uni)", `${swaps}`, "payout legs swapped to the token ENS asked for", "#/payouts", `${S.flats.filter((f) => f.profile?.payout?.chain === "sepolia").length} flats paid on Sepolia`),
  );
}
function trackMini(name, color, stat, text, href, foot) {
  const c = h("a", "card trackmini", h("div", "tm-h", el("span", "dot"), el("h4", null, name)), el("div", "stat", stat), el("p", null, text), foot ? el("p", "mono small", foot) : null);
  c.href = href;
  c.style.textDecoration = "none";
  c.style.color = "inherit";
  c.querySelector(".dot").style.setProperty("--c", color);
  return c;
}

/* ═════════════════════════════ ASK ═══════════════════════════════ */
let kind = "party";
const DB_WORDS = { 55: "background music", 60: "conversation", 65: "conversation and music", 70: "lively", 75: "a real party", 80: "loud", 85: "a loud one", 90: "very loud", 95: "concert" };
function rangeFill(input) { const p = ((input.value - input.min) / (input.max - input.min)) * 100; input.style.setProperty("--p", `${p}%`); }

function windowOf(date, from, until) {
  const start = new Date(`${date}T${from}`);
  const end = new Date(`${date}T${until}`);
  if (end <= start) end.setDate(end.getDate() + 1);
  // "tonight at 01:15" means the 01:15 a few hours away, not the one already gone.
  if (start.getTime() < Date.now()) { start.setDate(start.getDate() + 1); end.setDate(end.getDate() + 1); }
  return { start, end };
}
const niceWindow = (w) => `${w.start.toLocaleDateString(undefined, { weekday: "short" })} ${hhmm(w.start)} → ${hhmm(w.end)}`;

/** Minutes of [start,end) inside a flat's published quiet window, in this browser's clock. */
function quietMinutes(profile, w) {
  const q = profile?.quiet;
  if (!q) return 0;
  let mins = 0;
  for (let t = w.start.getTime(); t < w.end.getTime(); t += 5 * 60_000) {
    const d = new Date(t);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const [a, b] = String(weekend ? q.weekend : q.weekday).split("-");
    const toM = (s) => { const [hh, mm] = s.split(":").map(Number); return hh * 60 + mm; };
    const m = d.getHours() * 60 + d.getMinutes(), lo = toM(a), hi = toM(b);
    if (lo <= hi ? m >= lo && m < hi : m >= lo || m < hi) mins += 5;
  }
  return mins;
}

function renderEstimate() {
  const box = $("estimate");
  const me = $("f-flat").value;
  const date = $("f-date").value, from = $("f-from").value, until = $("f-until").value;
  if (!date || !from || !until) { box.replaceChildren(el("span", null, "Pick a date and a window.")); return; }
  const w = windowOf(date, from, until);
  const others = S.flats.filter((f) => f.name !== me && f.profile);
  let floor = 0, affected = 0, dnd = 0;
  for (const f of others) {
    const mins = quietMinutes(f.profile, w);
    if (mins > 0) { affected += 1; floor += (mins / 60) * (f.profile.floor ?? 0); }
    if ((f.profile.dnd ?? []).includes(localDate(w.start))) dnd += 1;
  }
  const budget = Number($("f-budget").value) * 1e6;
  box.replaceChildren(...[
    h("div", "row", el("span", null, "Window"), el("b", null, `${niceWindow(w)} ${tzName}`)),
    h("div", "row", el("span", null, "Neighbours inside their quiet hours"), el("b", null, `${affected} of ${others.length}`)),
    h("div", "row", el("span", null, "Their published floors add up to at least"), el("b", null, `${money(floor)} hUSDC`)),
    h("div", "row", el("span", null, "Held in escrow if all agree (+50% bond)"), el("b", null, `≈ ${money(Math.min(floor, budget) * 1.5)} hUSDC`)),
    dnd ? el("div", "said bad", `${dnd} flat${dnd > 1 ? "s have" : " has"} this date marked do-not-disturb in ENS — expect a refusal or a steep price.`) : null,
    floor > budget ? el("div", "said bad", "Your budget is below their floors: your agent will counter, but they will not go under a floor.") : null,
  ].filter(Boolean));
}

function renderAsk() {
  const form = $("organise");
  const ok = !!S.session && S.ctx.live;
  form.dataset["locked"] = ok ? "0" : "1";
  const lock = $("lockmsg");
  lock.replaceChildren();
  if (!S.ctx.live) lock.append(el("span", null, "This deployment runs no agents. You can watch every night, but nothing here can ask for one."));
  else if (!S.session) {
    const b = el("button", "btn primary", "Connect wallet");
    b.type = "button";
    b.addEventListener("click", () => { void connect(true); });
    lock.append(el("span", null, "Only a flat's owner can ask. Connect the wallet its ENS record names."), b);
  }
  const sel = $("f-flat");
  const opts = S.flats.filter((f) => f.hosted);
  const key = opts.map((f) => f.name).join(",") + (S.session?.flat ?? "");
  if (sel.dataset["k"] !== key) {
    sel.dataset["k"] = key;
    sel.replaceChildren(...opts.map((f) => {
      const mine = S.session && f.name === S.session.flat;
      const o = el("option", null, `Flat ${f.label}${mine ? " — you" : f.owner ? "" : " — unclaimed"}`);
      o.value = f.name;
      o.disabled = !!S.session && !mine;
      return o;
    }));
    if (S.session) sel.value = S.session.flat;
  }
  if (!$("f-date").value) $("f-date").value = localDate(new Date());
  rangeFill($("f-db")); rangeFill($("f-budget"));
  renderEstimate();
  renderBoard();
}

function boardRows(s) {
  const names = new Set(S.flats.map((f) => f.name));
  for (const m of s.messages) { if (m.from) names.add(m.from); if (m.to) names.add(m.to); }
  names.delete(s.host);
  const rows = [];
  const hostRow = h("div", "nrow host", el("div", "flatno", flat(s.host)),
    h("div", null, el("b", null, `Flat ${flat(s.host)} · host`), el("div", "why", s.request ? `${cap(s.kind)} ${hhmm(s.start)}–${hhmm(s.end)}, ≤ ${s.maxDb} dB${s.budget ? `, budget ${money(s.budget)} hUSDC` : ""}` : "")),
    el("span", `status ${s.escrowed ? "ok" : "wait"}`, s.escrowed ? "funded" : "asking"));
  rows.push(hostRow);
  for (const n of [...names].sort()) {
    const ms = s.messages.filter((m) => (m.from === n && m.to === s.host) || (m.from === s.host && m.to === n) || (m.from === n && (m.type === "QUOTE" || m.type === "DECLINE")));
    if (!ms.length && !s.request) continue;
    const rounds = el("div", "rounds");
    let reason = "";
    for (const m of ms) {
      if (m.type === "QUOTE") { rounds.append(el("span", "rd q", `quote ${money(m.body?.price)}`)); reason = m.body?.reason ?? reason; }
      if (m.type === "COUNTER") rounds.append(el("span", "rd c", `counter ${money(m.body?.price)}`));
      if (m.type === "ACCEPT") rounds.append(el("span", "rd a", `${m.from === s.host ? "host" : "flat"} accepts ${money(m.body?.price)}`));
      if (m.type === "DECLINE") { rounds.append(el("span", "rd x", "declines")); reason = m.body?.reason ?? reason; }
    }
    const price = s.agreed.get(n);
    const declined = ms.some((m) => m.type === "DECLINE");
    const status = price != null ? el("span", "status ok", `${money(price)} hUSDC`) : declined ? el("span", "status free", "out") : ms.length ? el("span", "status wait", "haggling") : el("span", "status", "thinking…");
    rows.push(h("div", "nrow", el("div", "flatno", flat(n)), h("div", null, el("b", null, `Flat ${flat(n)}`), reason ? el("div", "why", `“${reason}”`) : null, rounds.childElementCount ? rounds : null), status));
  }
  return rows;
}

function renderBoard() {
  const mineFirst = S.session ? allNights().find((n) => n.host === S.session.flat && !n.settled) : null;
  const s = mineFirst ?? current();
  $("boardsub").textContent = s ? `${s.id} · ${s.status}` : "";
  $("pipeline").replaceWith(Object.assign(pipeline(s), { id: "pipeline" }));
  const board = $("board");
  board.replaceChildren(...(s ? boardRows(s) : [h("div", "empty", el("b", null, "No night yet."), "When you ask, every neighbour's answer appears here as it lands on the topic.")]));
  const bb = $("budgetbar");
  bb.replaceChildren();
  if (s) {
    const prices = [...s.agreed.values()].reduce((a, b) => a + b, 0);
    const bond = s.escrowed?.body?.bond ?? Math.round(prices / 2);
    const budget = s.budget ?? Math.max(prices + bond, 1);
    const scale = Math.max(budget, prices + bond);
    const track = h("div", "meterbar", el("i", "p"), el("i", "b"));
    track.children[0].style.width = `${(prices / scale) * 100}%`;
    track.children[1].style.width = `${(bond / scale) * 100}%`;
    bb.append(h("div", "bb-h", h("span", null, "Agreed ", el("b", null, `${money(prices)}`), " + bond ", el("b", null, money(bond))), h("span", null, "budget ", el("b", null, s.budget ? `${money(s.budget)} hUSDC` : "—"))), track);
  }
}

for (const b of $("f-kind").children) b.addEventListener("click", () => {
  kind = b.dataset["v"];
  for (const o of $("f-kind").children) o.setAttribute("aria-pressed", String(o === b));
});
$("f-db").addEventListener("input", () => { rangeFill($("f-db")); $("f-dbout").textContent = `${$("f-db").value} dB · ${DB_WORDS[$("f-db").value] ?? ""}`; renderEstimate(); });
$("f-budget").addEventListener("input", () => { rangeFill($("f-budget")); $("f-budgetout").textContent = `${$("f-budget").value} hUSDC`; renderEstimate(); });
for (const id of ["f-date", "f-from", "f-until", "f-flat"]) $(id).addEventListener("change", renderEstimate);

const askSay = (t, k) => { $("said").textContent = t; $("said").className = `said${k ? ` ${k}` : ""}`; };
$("organise").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!S.session) { askSay("Connect the wallet that owns your flat first.", "bad"); return; }
  const date = $("f-date").value, from = $("f-from").value, until = $("f-until").value;
  if (!date || !from || !until) { askSay("Pick a date and a window.", "bad"); return; }
  const w = windowOf(date, from, until);
  const budget = Math.round(Number($("f-budget").value || 0) * 1e6);
  const btn = $("ask");
  btn.classList.add("busy");
  try {
    askSay(`Asking the building about ${niceWindow(w)}…`);
    const { dealId } = await api("/api/request", { flat: S.session.flat, start: w.start.toISOString(), end: w.end.toISOString(), maxDb: Number($("f-db").value), kind, ...(budget > 0 ? { budget } : {}) });
    askSay(`Asked for ${niceWindow(w)}. The agents are answering — watch the board.`, "good");
    toast(`Request ${dealId} is on the building's topic.`, "good");
    await refreshDeals();
    await selectDeal(dealId);
  } catch (e) { askSay(String(e?.message ?? e), "bad"); }
  finally { btn.classList.remove("busy"); }
});

/* ═══════════════════════ approvals (real holds) ═══════════════════ */
let held = null;
function askOwner(detail, live) {
  held = live ?? null;
  $("approvereal").hidden = !live;
  $("approvetext").textContent = live
    ? `${detail} Approving releases exactly the commitment your agent already prepared — nothing recomputed.`
    : `${detail}. A person decides this one, not the agent.`;
  $("approve").classList.add("on");
  $("approve").setAttribute("aria-hidden", "false");
  $("scrim").classList.add("on");
  $("approveyes").focus();
}
function closeApprove() {
  $("approve").classList.remove("on");
  $("approve").setAttribute("aria-hidden", "true");
  held = null;
  if (!$("card").classList.contains("on")) $("scrim").classList.remove("on");
}
async function decideHold(verb) {
  const deal = held;
  closeApprove();
  if (!deal) { verb === "approve" ? player.resume() : player.pause(); return; }
  try {
    await api(`/api/${verb}`, { dealId: deal });
    S.pending = S.pending.filter((p) => p.dealId !== deal);
    toast(verb === "approve" ? "Approved. Your agent is committing the night." : "Declined. Nothing was escrowed and no money moved.", "good");
    renderChrome();
  } catch (e) { toast(String(e?.message ?? e), "bad"); }
}
$("approveyes").addEventListener("click", () => { void decideHold("approve"); });
$("approveno").addEventListener("click", () => { void decideHold("decline"); });
let dismissedHold = null;
async function checkHolds() {
  if (!S.session) { S.pending = []; return; }
  try {
    S.pending = (await getJson("/api/pending")).filter((p) => p.flat === S.session.flat);
    renderChrome();
    const first = S.pending[0];
    if (first && held !== first.dealId && dismissedHold !== first.dealId && !$("approve").classList.contains("on")) {
      askOwner(`${humanise(first.detail)} on ${first.dealId}.`, first.dealId);
      dismissedHold = first.dealId;
    }
  } catch { /* the log is still readable without this */ }
}

/* ═════════════════════════ NIGHT · theatre ════════════════════════ */
let speed = 1;
let theatreDeal = null;
const wins = new Map();
function drawStars() {
  const box = $("stars");
  if (box.childElementCount) return;
  for (let i = 0; i < 30; i += 1) {
    const s = el("div", "star");
    s.style.left = `${Math.random() * 100}%`;
    s.style.top = `${Math.random() * 42}%`;
    s.style.animationDelay = `${Math.random() * 3}s`;
    box.append(s);
  }
}
function drawBuilding(flats, host) {
  const key = flats.join(",") + "|" + host;
  if ($("facade").dataset["key"] === key) return;
  $("facade").dataset["key"] = key;
  wins.clear();
  const floors = [...new Set(flats.map((f) => flat(f)[0]))].sort().reverse();
  $("facade").replaceChildren(...floors.map((lvl) => {
    const row = el("div", "floor");
    for (const slot of ["1", "2"]) {
      const name = flats.find((f) => flat(f)[0] === lvl && flat(f).endsWith(slot));
      if (!name) row.append(el("div", "win empty"));
      else {
        const w = el("button", `win${name === host ? " host" : ""}`);
        w.append(el("span", "no", flat(name)), el("span", "ens", name));
        w.addEventListener("click", () => openFlat(name));
        w.setAttribute("aria-label", `Flat ${flat(name)}, ${name}`);
        wins.set(name, w);
        row.append(w);
      }
      if (slot === "1") row.append(el("div", "shaft"));
    }
    return row;
  }));
}
const centre = (node) => { const s = $("scene").getBoundingClientRect(), r = node.getBoundingClientRect(); return { x: r.left - s.left + r.width / 2, y: r.top - s.top + r.height / 2 }; };
function rings(name, loud) {
  const w = wins.get(name);
  if (!w || calm) return;
  const c = centre(w);
  for (let i = 0; i < 3; i += 1) {
    const r = el("div", "ripple");
    const size = 90 + loud * 1.6;
    Object.assign(r.style, { width: `${size}px`, height: `${size}px`, left: `${c.x - size / 2}px`, top: `${c.y - size / 2}px` });
    $("scene").append(r);
    r.animate([{ transform: "scale(0.55)", opacity: 0.55 }, { transform: "scale(1.7)", opacity: 0 }], { duration: 1800, delay: i * 420, easing: "cubic-bezier(.22,1,.36,1)" })
      .finished.then(() => r.remove()).catch(() => r.remove());
  }
}
function bubble(name, text, kindCls) {
  const w = wins.get(name);
  if (!w || $("scene").clientWidth < 720) return;
  const c = centre(w);
  const b = h("div", `bubble ${kindCls ?? ""}`, el("b", null, `Flat ${flat(name)}`), el("span", null, text));
  $("scene").append(b);
  const right = flat(name).endsWith("2");
  const scene = $("scene").getBoundingClientRect(), tower = $("facade").getBoundingClientRect();
  const gutter = right ? scene.right - tower.right : tower.left - scene.left;
  b.style.maxWidth = `${Math.max(120, gutter - 28)}px`;
  b.dataset["side"] = right ? "r" : "l";
  if (right) b.style.left = `${tower.right - scene.left + 14}px`; else b.style.right = `${scene.right - tower.left + 14}px`;
  const sky = $("scene").clientHeight;
  const high = Math.max(8, Math.min(c.y - 26, sky - b.offsetHeight - 12));
  const fit = () => {
    const taken = [...$("scene").querySelectorAll(".bubble")].filter((o) => o !== b && o.dataset["side"] === b.dataset["side"])
      .map((o) => { const r = o.getBoundingClientRect(); return { top: r.top - scene.top, bottom: r.bottom - scene.top }; }).sort((x, y) => x.top - y.top);
    for (let top = high; top + b.offsetHeight + 12 <= sky;) {
      const hit = taken.find((t) => top < t.bottom + 8 && top + b.offsetHeight + 8 > t.top);
      if (!hit) return top;
      top = hit.bottom + 8;
    }
    return null;
  };
  let top = fit();
  while (top === null) {
    const oldest = $("scene").querySelector(`.bubble[data-side="${b.dataset["side"]}"]`);
    if (!oldest || oldest === b) { top = high; break; }
    oldest.remove();
    top = fit();
  }
  b.style.top = `${top}px`;
  b.animate([{ opacity: 0, transform: "scale(0.9) translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: calm ? 1 : 260, easing: "cubic-bezier(.22,1,.36,1)", fill: "both" });
  setTimeout(() => { b.animate([{ opacity: 1 }, { opacity: 0 }], { duration: calm ? 1 : 220, fill: "both" }).finished.then(() => b.remove()).catch(() => b.remove()); }, 3600 / speed);
}
function floatPaid(w, text) {
  const s2 = $("scene").getBoundingClientRect(), r = w.getBoundingClientRect();
  const tag = el("div", "paid", text);
  $("scene").append(tag);
  tag.style.left = `${r.left - s2.left + r.width / 2}px`;
  tag.style.top = `${r.top - s2.top - 20}px`;
  tag.style.transform = "translateX(-50%)";
  tag.animate([{ opacity: 0, transform: "translateX(-50%) translateY(8px)" }, { opacity: 1, transform: "translateX(-50%) translateY(-2px)", offset: 0.25 }, { opacity: 1, transform: "translateX(-50%) translateY(-8px)", offset: 0.8 }, { opacity: 0, transform: "translateX(-50%) translateY(-18px)" }],
    { duration: calm ? 1200 : 3200 / speed, easing: "cubic-bezier(.22,1,.36,1)" }).finished.then(() => tag.remove()).catch(() => tag.remove());
}
function coins(fromNode, toNode, n, penalty) {
  if (calm) return;
  const a = centre(fromNode), z = centre(toNode);
  for (let i = 0; i < n; i += 1) {
    const c = el("div", `coin${penalty ? " penalty" : ""}`);
    c.style.left = `${a.x}px`; c.style.top = `${a.y}px`;
    $("scene").append(c);
    const lift = -60 - Math.random() * 40;
    c.animate([{ transform: "translate(0,0) scale(1)", opacity: 1 }, { transform: `translate(${(z.x - a.x) * 0.5}px, ${(z.y - a.y) * 0.4 + lift}px) scale(1.1)`, opacity: 1, offset: 0.55 }, { transform: `translate(${z.x - a.x}px, ${z.y - a.y}px) scale(0.6)`, opacity: 0 }],
      { duration: 900 / speed, delay: i * (90 / speed), easing: "cubic-bezier(.22,1,.36,1)" }).finished.then(() => c.remove()).catch(() => c.remove());
  }
}
function lightUp(host) { for (const [name, w] of wins) { w.classList.toggle("lit", name === host); w.classList.remove("asleep", "hit", "loud"); } }
function runMeter(peak, limit, neighbours) {
  let v = 8;
  const step = () => {
    v = Math.min(peak, v + 9 + Math.random() * 6);
    $("db").textContent = String(Math.round(v));
    $("mercury").style.height = `${Math.min(100, v)}%`;
    for (const n of neighbours) if (v > limit) wins.get(n)?.classList.add("loud");
    if (v < peak) setTimeout(step, 320 / speed);
  };
  step();
}

function buildBeats(d) {
  const ms = d.messages;
  const deal = d.deal ?? {};
  const host = deal.host ?? "";
  const readings = d.readings ?? [];
  const by = (t) => ms.filter((m) => m.type === t);
  const request = by("REQUEST")[0], escrowed = by("ESCROWED")[0], violation = by("VIOLATION")[0], settled = by("SETTLED")[0];
  const flats = [...new Set([host, ...by("QUOTE").map((m) => m.from), ...by("DECLINE").map((m) => m.from), ...(settled?.body?.payouts ?? []).map((p) => p.to)])].filter(Boolean);
  const beats = [];
  if (request) {
    const b = request.body ?? {};
    beats.push({ ic: "🎉", msg: request, story: `Flat ${flat(host)} wants a ${b.kind} until ${hhmm(b.end)}`, caption: `Flat ${flat(host)} wants to be loud until ${hhmm(b.end)}. It asks the whole building at once.`, hold: 2600, run: () => { lightUp(host); rings(host, b.maxDb ?? 85); } });
  }
  for (const m of ms) {
    const b = m.body ?? {};
    if (m.type === "QUOTE") beats.push({ ic: b.price ? "💬" : "😴", msg: m, story: `Flat ${flat(m.from)} ${b.price ? `asks ${money(b.price)} hUSDC` : "asks nothing"} — ${b.reason ?? ""}`, caption: b.price ? `Flat ${flat(m.from)} prices its own night at ${money(b.price)} hUSDC.` : `Flat ${flat(m.from)} is awake anyway, and asks for nothing.`, hold: 1900, run: () => { wins.get(m.from)?.classList.add(b.price ? "lit" : "asleep"); bubble(m.from, b.price ? `${money(b.price)} hUSDC — ${b.reason ?? ""}` : (b.reason ?? "Go ahead"), b.price ? "ask" : "deal"); } });
    if (m.type === "DECLINE") beats.push({ ic: "🙅", msg: m, story: `Flat ${flat(m.from)} declines — ${b.reason ?? ""}`, caption: `Flat ${flat(m.from)} sits this one out: ${b.reason ?? ""}.`, hold: 1500, run: () => { wins.get(m.from)?.classList.add("asleep"); bubble(m.from, b.reason ?? "Not for me", "no"); } });
    if (m.type === "GUARDRAIL" && b.decision === "deny") beats.push({ ic: "⛔", msg: m, story: `The host's own guardrail refuses: ${humanise(b.detail)}`, caption: "The host's agent is over budget, so its own guardrail stops it spending.", hold: 2400, run: () => bubble(host, "Over budget — I'll counter", "no") });
    if (m.type === "COUNTER") beats.push({ ic: "🤝", msg: m, story: `Flat ${flat(host)} offers Flat ${flat(m.to)} ${money(b.price)} hUSDC instead`, caption: `It counters Flat ${flat(m.to)} at ${money(b.price)} hUSDC.`, hold: 2200, run: () => bubble(host, `${flat(m.to)}: ${money(b.price)} hUSDC?`, "ask") });
    if (m.type === "GUARDRAIL" && b.rule === "neighbour.counter-floor") beats.push({ ic: "✅", msg: m, story: `Flat ${flat(m.from)} checks the offer against its own floor: ${b.decision}`, caption: `Flat ${flat(m.from)} checks the offer against the floor in its own ENS record.`, hold: 2200, run: () => { bubble(m.from, "That clears my floor", "deal"); wins.get(m.from)?.classList.add("hit"); } });
    if (m.type === "ACCEPT") { const other = m.from === host ? m.to : m.from; beats.push({ ic: "🤝", msg: m, story: `Agreed with Flat ${flat(other)} at ${money(b.price)} hUSDC`, caption: `Agreed with Flat ${flat(other)}.`, hold: 1100, run: () => { wins.get(other)?.classList.add("hit"); bubble(other, "Deal", "deal"); } }); }
    if (m.type === "GUARDRAIL" && b.decision === "needs-human") beats.push({ ic: "🙋", msg: m, story: `Above the owner's cap, so a human decides: ${humanise(b.detail)}`, caption: "The total is above the owner's cap. The agent stops and asks.", hold: 3200, pause: true, run: () => askOwner(humanise(b.detail)) });
  }
  if (escrowed) {
    const b = escrowed.body ?? {};
    beats.push({ ic: "🔒", msg: escrowed, story: `${money(b.amount)} hUSDC plus a ${money(b.bond)} hUSDC bond locked in escrow`, caption: `${money(b.amount + b.bond)} hUSDC goes into escrow before the music starts — the bond is the host's stake.`, hold: 3000, run: () => { const w = wins.get(host); if (w) coins(w, $("vault"), 7); setTimeout(() => { $("vault").classList.add("full"); $("vaultsum").textContent = `${money(b.amount + b.bond)} hUSDC`; }, calm ? 0 : 700 / speed); } });
  }
  if (readings.length) {
    const peak = Math.max(...readings.map((r) => r.max_db));
    beats.push({ ic: "🔊", msg: by("READING")[0], story: `${readings.length} signed readings from the neighbours' meters`, caption: "The party runs. Every meter signs what it hears, 30 seconds at a time.", hold: 3400, run: () => { $("meter").classList.add("on"); const limit = deal.max_db ?? 85; $("limit").style.bottom = `${Math.min(100, limit)}%`; runMeter(peak, limit, flats.filter((f) => f !== host)); } });
  }
  if (violation) beats.push({ ic: "⚠️", msg: violation, story: "Too loud for three windows in a row — the deal is broken", caption: "Still too loud. The bond is forfeited and the pending payout is torn up and rewritten.", hold: 3200, run: () => { $("mercury").classList.add("over"); for (const [n, w] of wins) if (n !== host) w.classList.add("loud"); } });
  if (settled) {
    const pays = settled.body?.payouts ?? [];
    beats.push({ ic: "💸", msg: settled, story: `Paid out with nobody online: ${pays.map((p) => `${flat(p.to)} ${paidAs(p)}`).join(", ")}`, caption: "Nobody is online. The schedule fires anyway, and everyone is paid.", hold: 4200, run: () => {
      for (const w of wins.values()) w.classList.remove("loud");
      $("meter").classList.remove("on");
      for (const p of pays) { const w = wins.get(p.to); if (!w || !p.amount) continue; coins($("vault"), w, 5, !!violation); setTimeout(() => { w.classList.add("hit"); floatPaid(w, `+${paidAs(p)}`); }, calm ? 0 : 800 / speed); }
      $("vault").classList.remove("full"); $("vaultsum").textContent = "0";
      setTimeout(() => showReceipt(d), 900 / speed);
    } });
  }
  return beats;
}

function drawStory(beats) {
  $("beats").replaceChildren(...beats.map((b, i) => {
    const li = el("li", "beat");
    li.dataset["i"] = String(i);
    li.append(h("div", "bsaid", el("span", "ic", b.ic), el("span", null, b.story)));
    if (b.msg) {
      const chip = el("button", "proof", `proof · seq ${b.msg.seq}`);
      const box = el("div", "proofbox");
      box.hidden = true;
      box.textContent = JSON.stringify(b.msg.body, null, 1);
      if (S.ctx.topicId) { box.append(document.createTextNode("\n")); box.append(link(hashscan("topic", S.ctx.topicId), `topic ${S.ctx.topicId} on HashScan ↗`)); }
      chip.addEventListener("click", () => { box.hidden = !box.hidden; });
      li.append(chip, box);
    }
    return li;
  }));
}

const player = {
  beats: [], i: -1, timer: null, playing: false,
  load(beats) { this.stop(); this.beats = beats; this.i = -1; this.bar(); },
  bar() { $("scrubfill").style.width = `${this.beats.length ? ((this.i + 1) / this.beats.length) * 100 : 0}%`; },
  stop() { clearTimeout(this.timer); this.timer = null; this.playing = false; $("play").textContent = "▶ Play the night"; },
  pause() { clearTimeout(this.timer); this.timer = null; if (this.playing) $("play").textContent = "▶ Resume"; this.playing = false; },
  resume() { if (!this.playing) { this.playing = true; $("play").textContent = "⏸ Pause"; this.tick(); } },
  toggle() { this.playing ? this.pause() : this.i >= this.beats.length - 1 ? this.restart() : this.resume(); },
  restart() { this.stop(); this.i = -1; resetScene(); this.resume(); },
  tick() {
    if (!this.playing) return;
    if (this.i >= this.beats.length - 1) { this.stop(); $("play").textContent = "↻ Play again"; return; }
    this.step(1);
    const b = this.beats[this.i];
    if (b?.pause) { this.pause(); return; }
    this.timer = setTimeout(() => this.tick(), (b?.hold ?? 2000) / speed);
  },
  step(by) {
    closeApprove();
    const next = Math.min(this.beats.length - 1, Math.max(0, this.i + by));
    if (by < 0 && next < this.i) { this.i = next; replayTo(next); this.bar(); return; }
    this.i = next;
    const b = this.beats[this.i];
    if (!b) return;
    $("caption").replaceChildren(el("span", null, b.caption));
    $("caption").firstChild?.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: calm ? 1 : 300, easing: "cubic-bezier(.22,1,.36,1)" });
    markBeats(this.i, true);
    this.bar();
    try { b.run?.(); } catch (err) { console.error(err); }
  },
};
function markBeats(n, scroll) {
  for (const li of $("beats").children) {
    const idx = Number(li.dataset["i"]);
    li.classList.toggle("seen", idx <= n);
    li.classList.toggle("now", idx === n);
    if (scroll && idx === n) { const list = $("beats"); list.scrollTo({ top: li.offsetTop - list.offsetTop - 24, behavior: calm ? "auto" : "smooth" }); }
  }
}
function resetScene() {
  for (const w of wins.values()) w.classList.remove("lit", "asleep", "hit", "loud");
  $("vault").classList.remove("full"); $("vaultsum").textContent = "0";
  $("meter").classList.remove("on"); $("mercury").classList.remove("over"); $("mercury").style.height = "0%"; $("db").textContent = "—";
  $("receipt").hidden = true;
  for (const b of $("scene").querySelectorAll(".bubble, .coin, .ripple, .paid")) b.remove();
  closeApprove();
}
function replayTo(n) {
  resetScene();
  for (let k = 0; k <= n; k += 1) { try { player.beats[k]?.run?.(); } catch { /* */ } }
  $("caption").replaceChildren(el("span", null, player.beats[n]?.caption ?? ""));
  markBeats(n, false);
}
$("play").addEventListener("click", () => player.toggle());
$("next").addEventListener("click", () => { player.pause(); player.step(1); });
$("back").addEventListener("click", () => { player.pause(); player.step(-1); });
$("restart").addEventListener("click", () => player.restart());
$("speed").addEventListener("click", () => { speed = speed === 1 ? 2 : 1; $("speed").textContent = `${speed}×`; $("speed").setAttribute("aria-pressed", String(speed === 2)); });
addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeDrawer(); closeApprove(); document.body.classList.remove("navopen"); return; }
  if (S.view !== "night" || document.body.dataset["phase"] !== "app") return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.key === " ") { e.preventDefault(); player.toggle(); }
  if (e.key === "ArrowRight") { player.pause(); player.step(1); }
  if (e.key === "ArrowLeft") { player.pause(); player.step(-1); }
});

function renderNight() {
  drawStars();
  $("sign").textContent = S.ctx.building ?? "";
  const d = S.details.get(S.dealId);
  if (!d?.deal) { $("caption").replaceChildren(el("span", null, S.ctx.live ? "The building is quiet. Ask for a night and watch the agents answer." : "The building is quiet tonight.")); return; }
  const sig = `${d.deal.deal_id}:${d.messages.length}`;
  if (theatreDeal === sig) return;
  const follow = theatreDeal?.startsWith(`${d.deal.deal_id}:`);
  const at = follow ? player.i : -1;
  theatreDeal = sig;
  const host = d.deal.host;
  const names = [...new Set([host, ...S.flats.map((f) => f.name), ...d.messages.flatMap((m) => [m.from, m.to])])].filter((x) => x && x.endsWith(S.ctx.building ?? ""));
  drawBuilding(names, host);
  const beats = buildBeats(d);
  drawStory(beats);
  $("storysub").textContent = `${beats.length} beats from ${d.messages.length} signed messages. Open a proof to see the message behind a line.`;
  player.load(beats);
  if (at >= 0 && at < beats.length) { player.i = at; replayTo(at); player.bar(); } else resetScene();
  const b0 = d.messages.find((m) => m.type === "REQUEST")?.body ?? {};
  $("terms").replaceChildren();
  if (b0.start) $("terms").append(el("div", null, `${day(b0.start)} ${hhmm(b0.start)}–${hhmm(b0.end)} ${tzName} · up to ${b0.maxDb} dB`), h("div", null, "asked by ", el("b", null, `Flat ${flat(host)}`)));
  const settled = d.deal.status === "settled";
  $("flag").className = `flag ${settled ? "replay" : "live"}`;
  $("flagtext").textContent = settled ? "replaying a settled night from the log" : `live — ${d.deal.status}`;
  if (at < 0) $("caption").replaceChildren(el("span", null, settled ? "Press play to watch the night happen." : "A deal is happening now."));
  if (!settled && !player.playing) player.resume();
}

function showReceipt(d) {
  const s = summarise(d);
  if (!s?.settled) return;
  const r = $("receipt");
  r.replaceChildren(el("h2", null, `${cap(s.kind)} at Flat ${flat(s.host)} — settled`));
  const rail = el("div", "rail");
  for (const [t, c] of [["requested", "done"], ["agreed", "done"], ["escrowed", "done"], [s.violation ? "ran over" : "kept", s.violation ? "bad" : "done"], ["settled", "done"]]) rail.append(el("span", `stop ${c}`, t));
  r.append(rail, payoutTable(s.payouts));
  const swap = s.payouts.find((p) => p.chain === "sepolia");
  if (swap) r.append(el("p", "muted small", `Flat ${flat(swap.to)} asked in its ENS record to be paid in ${swap.token}, so its ${money(swap.amount)} hUSDC was swapped on Uniswap v4 and sent as ${swap.token} on Sepolia.`));
  if (s.violation) r.append(h("div", "penaltybox", el("b", null, "Penalty applied. "), `The night broke its terms, so the host's ${money(s.escrowed?.body?.bond)} hUSDC bond went to the flats it kept awake instead of back to the host.`));
  const reps = h("div", "reps", el("span", null, `${s.messages.length} signed messages`), el("span", null, `${d.dropped?.length ?? 0} rejected on this topic`));
  if (S.ctx.topicId) reps.append(link(hashscan("topic", S.ctx.topicId), "the whole log on HashScan ↗"));
  if (s.escrowed) reps.append(link(hashscan("account", s.escrowed.body.escrowAccount), `escrow ${s.escrowed.body.escrowAccount} ↗`));
  r.append(reps);
  r.hidden = false;
  r.animate([{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }], { duration: calm ? 1 : 500, easing: "cubic-bezier(.22,1,.36,1)" });
}
function payoutTable(payouts) {
  const t = el("table", "tbl");
  t.append(h("thead", null, h("tr", null, ...["Flat", "Paid", "Chain", "Proof"].map((x) => el("th", null, x)))));
  const tb = el("tbody");
  for (const p of payouts) tb.append(h("tr", null, el("td", null, `Flat ${flat(p.to)}`), el("td", "num", paidAs(p)), el("td", null, place(p.chain)), h("td", null, payLink(p))));
  t.append(tb);
  return h("div", "tablewrap", t);
}

/* ═════════════════════════ BUILDING · ENS ════════════════════════ */
function rec(k, v, href) { return h("div", "rec", el("span", "rk", k), href ? link(href, v, "rv") : el("span", "rv", v)); }
function quietBar(profile) {
  const q = profile?.quiet?.weekday;
  const box = el("div", "clock");
  box.append(h("div", "lbl", el("span", null, `quiet ${q ?? "—"}`), el("span", null, "00 · 06 · 12 · 18 · 24")));
  const bar = el("div", "bar24");
  if (q) {
    const [a, b] = q.split("-").map((s) => { const [hh, mm] = s.split(":").map(Number); return (hh * 60 + mm) / 1440 * 100; });
    const seg = (l, r) => { const i = el("i"); i.style.left = `${l}%`; i.style.width = `${r - l}%`; bar.append(i); };
    if (a <= b) seg(a, b); else { seg(a, 100); seg(0, b); }
  }
  const now = new Date(), nowEm = el("em");
  nowEm.style.left = `${(now.getHours() * 60 + now.getMinutes()) / 1440 * 100}%`;
  nowEm.title = "now";
  bar.append(nowEm);
  box.append(bar);
  return box;
}
function renderBuilding() {
  $("ensname").textContent = S.ctx.building ?? "—";
  $("ensbuilding").replaceChildren(
    rec("name", S.ctx.building ?? "—", S.ctx.building ? ensApp(S.ctx.building) : null),
    rec("hush.topic", S.ctx.topicId ?? "—", S.ctx.topicId ? hashscan("topic", S.ctx.topicId) : null),
    rec("hush.flats", S.flats.map((f) => f.label).join(",") || "—"),
    rec("resolution", "ENSv2 · Sepolia · wildcard records"),
  );
  const grid = $("flatgrid");
  if (!S.flats.length) { grid.replaceChildren(h("div", "card empty", el("b", null, "No flats loaded."), S.ctx.live ? "ENS has not answered yet." : "A read-only deployment does not read ENS.")); return; }
  grid.replaceChildren(...S.flats.map((f, i) => {
    const p = f.profile ?? {};
    const mine = S.session?.flat === f.name;
    const tags = el("div", "tags");
    if (mine) tags.append(el("span", "tag you", "you"));
    tags.append(el("span", `tag ${f.owner ? "claimed" : ""}`, f.owner ? "owner set" : "unclaimed"));
    if (p.payout?.chain === "sepolia") tags.append(el("span", "tag uni", `paid in ${p.payout.token}`));
    const rep = p.rep ?? { deals: 0, kept: 0, violations: 0 };
    const pct = rep.deals ? (rep.kept / rep.deals) * 100 : 0;
    const repTrack = h("span", "meterbar", el("i"));
    repTrack.firstChild.style.width = `${pct}%`;
    const card = h("button", `flatcard${mine ? " mine" : ""}`,
      h("div", "fc-h", el("span", "fc-no", f.label), h("div", null, el("div", "fc-name", f.name), el("div", "fc-name", `agent ${short(p.agent)}`)), tags),
      quietBar(p),
      h("div", "fc-stats",
        h("div", null, el("small", null, "floor / hr"), el("b", null, p.floor != null ? money(p.floor) : "—")),
        h("div", null, el("small", null, "ceiling"), el("b", null, p.ceiling != null ? money(p.ceiling) : "—")),
        h("div", null, el("small", null, "dnd dates"), el("b", null, String((p.dnd ?? []).length)))),
      h("div", "rep", el("span", null, `rep ${rep.kept}/${rep.deals} kept`), repTrack, el("span", null, rep.violations ? `${rep.violations} broken` : "clean")));
    card.style.animation = `rise 0.5s ${i * 0.06}s var(--spring) both`;
    card.addEventListener("click", () => openFlat(f.name));
    return card;
  }));
}

/* ─── the flat drawer (shared by the building and the theatre) ─── */
function openFlat(name) {
  const f = flatByName(name);
  const p = f?.profile ?? {};
  const s = current();
  const card = $("card");
  card.replaceChildren();
  const x = el("button", "close", "✕");
  x.setAttribute("aria-label", "Close");
  x.addEventListener("click", closeDrawer);
  card.append(x, el("div", "id", `Flat ${flat(name)}`), el("div", "ens2", name));
  if (s) {
    const q = s.quotes.find((m) => m.from === name);
    const pay = s.payouts.find((pp) => pp.to === name);
    const peak = Math.max(0, ...s.readings.filter((r) => r.flat === name).map((r) => r.max_db));
    card.append(el("h4", null, `This night · ${s.id}`));
    const recs = el("div", "records");
    if (name === s.host) recs.append(rec("role", "host"));
    if (q) recs.append(rec("asked", `${money(q.body?.price)} hUSDC — “${q.body?.reason ?? ""}”`));
    if (s.agreed.has(name)) recs.append(rec("agreed", `${money(s.agreed.get(name))} hUSDC`));
    if (pay) recs.append(rec("paid", `${paidAs(pay)} on ${place(pay.chain)}`, pay.chain === "sepolia" ? etherscan("tx", pay.tx) : hashscan("schedule", pay.tx)));
    if (peak) recs.append(rec("loudest", `${peak} dB`));
    if (!recs.childElementCount) recs.append(rec("role", "not part of this night"));
    card.append(recs);
  }
  if (f) {
    card.append(el("h4", null, "ENS text records"));
    const recs = el("div", "records");
    recs.append(
      rec("hush.agent", p.agent ?? "—", p.agent ? etherscan("address", p.agent) : null),
      rec("hush.owner", p.owner ?? "— (cannot host)", p.owner ? etherscan("address", p.owner) : null),
      rec("hush.hedera", p.hedera ?? "—", p.hedera ? hashscan("account", p.hedera) : null),
      rec("hush.quiet", JSON.stringify(p.quiet ?? {})),
      rec("hush.floor", p.floor != null ? `${money(p.floor)} hUSDC / quiet hour` : "—"),
      rec("hush.ceiling", p.ceiling != null ? `${money(p.ceiling)} hUSDC` : "—"),
      rec("hush.dnd", JSON.stringify(p.dnd ?? [])),
      rec("hush.payout", JSON.stringify(p.payout ?? {})),
      rec("hush.endpoint", p.endpoint ?? "—"),
      rec("hush.rep", JSON.stringify(p.rep ?? {})),
    );
    card.append(recs);
    card.append(el("p", "muted small", "The agent key may write hush.rep and nothing else: a resolver role scoped to one setText call. Prices, payout and the agent key itself can only be changed by the owner."));
  }
  card.append(link(ensApp(name), "Open in the ENS app ↗"));
  card.classList.add("on");
  card.setAttribute("aria-hidden", "false");
  $("scrim").classList.add("on");
}
function closeDrawer() {
  $("card").classList.remove("on");
  $("card").setAttribute("aria-hidden", "true");
  if (!$("approve").classList.contains("on")) $("scrim").classList.remove("on");
}
$("scrim").addEventListener("click", () => { closeDrawer(); closeApprove(); });

/* ═════════════════════════ ESCROW · HEDERA ═══════════════════════ */
function renderEscrow() {
  const s = current();
  const box = $("escrowdeal");
  box.replaceChildren();
  if (!s) box.append(h("div", "card empty", el("b", null, "No night selected."), "Pick one from the top bar."));
  else if (!s.escrowed) box.append(h("div", "card", h("header", "card-h", el("h3", null, `${s.id}`), el("span", "status wait", s.status)), pipeline(s), el("p", "muted", "Nothing is held yet. The host funds escrow only once every flat that was asked has accepted, and only within its owner's budget.")));
  else {
    const e = s.escrowed.body;
    const total = (e.amount ?? 0) + (e.bond ?? 0);
    const split = h("div", "split", el("i", "p"), el("i", "b"));
    split.children[0].style.width = `${(e.amount / total) * 100}%`;
    split.children[1].style.width = `${(e.bond / total) * 100}%`;
    const amt = el("div", "amt");
    countUp(amt, total / 1e6, (v) => v.toLocaleString("en-US", { maximumFractionDigits: 2 }), `vault:${s.id}`);
    const vault = h("div", "bigvault", el("p", "eyebrow", "held in escrow"), h("div", null, amt, el("small", null, " hUSDC")), split,
      h("div", "splitlbl", el("span", null, `${money(e.amount)} prices`), el("span", null, `${money(e.bond)} host bond`)),
      h("p", "small", link(hashscan("account", e.escrowAccount), `account ${e.escrowAccount} ↗`, "mono")));

    const finalSched = s.payouts.find((p) => p.chain === "hedera")?.tx;
    const tl = el("ol", "timeline");
    const step = (cls, title, body) => tl.append(h("li", cls, el("b", null, title), body));
    step("ok", "Escrow funded", h("span", null, `${money(total)} hUSDC moved by the host's agent into a 2-of-3 account. `, link(hashscan("account", e.escrowAccount), "HashScan ↗")));
    const replaced = s.violation && finalSched && finalSched !== e.scheduleId;
    step(replaced ? "bad" : "ok", "Payout scheduled", h("span", null, replaced ? el("s", null, e.scheduleId) : el("span", "mono", e.scheduleId), ` · waitForExpiry, fires after ${hhmm(s.end)} + grace. `, link(hashscan("schedule", e.scheduleId), "HashScan ↗")));
    if (s.violation) {
      const v = s.violation.body ?? {};
      step("bad", "Breach detected", h("span", null, `${v.rule ?? "rule"} · ${v.evidence?.length ?? 0} signed readings as evidence · reported by Flat ${flat(s.violation.from)}. Penalty ${money(v.penalty)} hUSDC.`));
      if (finalSched) step("ok", "Schedule deleted & replaced", h("span", null, "The original was deleted before expiry and a new one created with the bond split among the flats kept awake: ", link(hashscan("schedule", finalSched), `${finalSched} ↗`)));
    }
    if (s.settled) step("ok", "Executed with nobody online", h("span", null, `${money(s.paidTotal)} hUSDC paid out to ${s.payouts.length} flat${s.payouts.length === 1 ? "" : "s"}.`));
    else { const cd = el("span", "countdown", countdownTo(s.end)); cd.id = "countdown"; cd.dataset["end"] = s.end; step("wait", "Waiting for expiry", cd); }
    box.append(h("div", "card", h("header", "card-h", el("h3", null, `${cap(s.kind)} at Flat ${flat(s.host)}`), el("span", "muted small", s.id)), h("div", "vaultcard", vault, tl)));
    if (s.settled) box.append(h("div", "card", h("header", "card-h", el("h3", null, "Where it went")), payoutTable(s.payouts)));
  }

  const t = $("escrowtable");
  t.replaceChildren(h("thead", null, h("tr", null, ...["Night", "Host", "Escrow account", "Held", "Schedule", "Outcome"].map((x) => el("th", null, x)))));
  const tb = el("tbody");
  for (const n of allNights().filter((n) => n.escrowed)) {
    const e = n.escrowed.body;
    const tr = h("tr", null, el("td", "num", `${day(n.start)} ${hhmm(n.start)}`), el("td", null, `Flat ${flat(n.host)}`), h("td", null, link(hashscan("account", e.escrowAccount), e.escrowAccount, "mono")),
      el("td", "num", `${money(n.escrowTotal)}`), h("td", null, link(hashscan("schedule", e.scheduleId), e.scheduleId, "mono")),
      h("td", null, el("span", `status ${n.violation ? "no" : n.settled ? "ok" : "wait"}`, n.violation ? "penalty" : n.settled ? "kept" : "pending")));
    tr.style.cursor = "pointer";
    tr.addEventListener("click", () => { void selectDeal(n.id); });
    tb.append(tr);
  }
  if (!tb.childElementCount) tb.append(h("tr", null, h("td", null, el("span", "muted", "No escrow on this topic yet."))));
  t.append(tb);
}
function countdownTo(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "any moment";
  const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000);
  return m > 90 ? `${Math.round(m / 60)}h to go` : `${m}m ${String(s).padStart(2, "0")}s`;
}

/* ═════════════════════════ PAYOUTS · UNISWAP ═════════════════════ */
function renderPayouts() {
  const nights = allNights();
  const pays = nights.flatMap((n) => n.payouts.map((p) => ({ ...p, night: n })));
  const swaps = pays.filter((p) => p.chain === "sepolia");
  const m = (v) => money(v * 1e6);
  $("paykpis").replaceChildren(
    kpi("Payouts", pays.length, "var(--money)", "across every settled night"),
    kpi("Swapped on Uniswap", swaps.length, "var(--uni)", "delivered on Sepolia"),
    kpi("hUSDC routed to swaps", swaps.reduce((s, p) => s + p.amount, 0) / 1e6, "var(--window)", "max slippage 1%", m),
    kpi("Paid on Hedera", (pays.length - swaps.length), "var(--hedera)", "straight from the schedule"),
  );
  const t = $("paytable");
  t.replaceChildren(h("thead", null, h("tr", null, ...["Night", "To", "Amount", "Route", "Proof"].map((x) => el("th", null, x)))));
  const tb = el("tbody");
  for (const p of pays) tb.append(h("tr", null, el("td", "num", `${day(p.night.start)}`), el("td", null, `Flat ${flat(p.to)}`), el("td", "num", paidAs(p)),
    h("td", null, el("span", `tag ${p.chain === "sepolia" ? "uni" : ""}`, p.chain === "sepolia" ? "v4 swap" : "HTS")), h("td", null, payLink(p))));
  if (!tb.childElementCount) tb.append(h("tr", null, h("td", null, el("span", "muted", "Nothing settled yet."))));
  t.append(tb);
  $("prefs").replaceChildren(...S.flats.map((f) => {
    const p = f.profile?.payout;
    return h("li", null, el("b", null, f.label), el("span", "grow", "hush.payout"), el("span", `tag ${p?.chain === "sepolia" ? "uni" : ""}`, p ? `${p.token} on ${place(p.chain)}` : "—"));
  }));
  const kv = $("unikv");
  const row = (k, v, href) => h("div", null, el("dt", null, k), h("dd", null, href ? link(href, v) : v));
  kv.replaceChildren(
    row("Pool id", S.ctx.poolId ?? "set HUSH_V4_POOL_ID"),
    row("Pair · fee", "hUSDC / ETH · 0.10% · tick 20 · hookless"),
    row("PoolManager", UNI.PoolManager, etherscan("address", UNI.PoolManager)),
    row("Universal Router", UNI.UniversalRouter, etherscan("address", UNI.UniversalRouter)),
    row("Permit2", UNI.Permit2, etherscan("address", UNI.Permit2)),
    row("StateView", UNI.StateView, etherscan("address", UNI.StateView)),
    ...(S.ctx.sepoliaToken ? [row("hUSDC (Sepolia)", S.ctx.sepoliaToken, etherscan("address", S.ctx.sepoliaToken))] : []),
  );
}
/** Uniswap v4 Sepolia deployments, as verified in docs/DECISIONS.md §2. */
const UNI = {
  PoolManager: "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543",
  UniversalRouter: "0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3",
  Permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  StateView: "0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C",
};

/* ═════════════════════════════ METER ═════════════════════════════ */
const PALETTE = ["#ffb547", "#7c93ff", "#3ddc97", "#ff4fb8", "#a78bfa"];
function renderMeter() {
  const frame = $("meterframe");
  if (!frame.src) { const k = new URLSearchParams(location.search).get("k"); frame.src = `/meter${k ? `?k=${encodeURIComponent(k)}` : ""}`; }
  const s = current();
  const chart = $("chart");
  $("legend").replaceChildren();
  if (!s || !s.readings.length) { chart.replaceChildren(h("div", "empty", el("b", null, "No readings for this night."), "Readings appear here as neighbours' meters sign them onto the topic.")); $("chartsub").textContent = ""; return; }
  $("chartsub").textContent = `${s.readings.length} windows · limit ${s.maxDb} dB`;
  const W = 720, H = 300, L = 40, R = 64, T = 14, B = 30;
  const t0 = Math.min(...s.readings.map((r) => Date.parse(r.window_start)));
  const t1 = Math.max(Date.parse(s.end), ...s.readings.map((r) => Date.parse(r.window_end)));
  const lo = 40, hi = Math.max(110, ...s.readings.map((r) => r.max_db + 5));
  const x = (t) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (db) => T + (1 - (db - lo) / (hi - lo)) * (H - T - B);
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const add = (tag, attrs, text) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); if (text) n.textContent = text; svg.append(n); return n; };
  add("rect", { class: "over", x: L, y: T, width: W - L - R, height: Math.max(0, y(s.maxDb) - T) });
  for (let db = Math.ceil(lo / 10) * 10; db <= hi; db += 10) { add("line", { class: "ax", x1: L, x2: W - R, y1: y(db), y2: y(db), opacity: 0.5 }); add("text", { class: "axt", x: 6, y: y(db) + 3 }, `${db}`); }
  for (let i = 0; i <= 4; i += 1) { const t = t0 + ((t1 - t0) * i) / 4; add("text", { class: "axt", x: x(t) - 14, y: H - 8 }, hhmm(new Date(t).toISOString())); }
  add("line", { class: "lim", x1: L, x2: W - R, y1: y(s.maxDb), y2: y(s.maxDb) });
  add("text", { class: "axt", x: W - R - 78, y: y(s.maxDb) - 6, fill: "#ff5c7a" }, `limit ${s.maxDb} dB`);
  const ex = x(Date.parse(s.end));
  add("line", { class: "endl", x1: ex, x2: ex, y1: T, y2: H - B });
  add("text", { class: "axt", x: ex + 4, y: T + 10 }, "agreed end");
  const byFlat = new Map();
  for (const r of s.readings) { if (!byFlat.has(r.flat)) byFlat.set(r.flat, []); byFlat.get(r.flat).push(r); }
  let i = 0;
  for (const [f, rs] of byFlat) {
    const c = PALETTE[i++ % PALETTE.length];
    rs.sort((a, b) => Date.parse(a.window_start) - Date.parse(b.window_start));
    const pts = rs.map((r) => [x((Date.parse(r.window_start) + Date.parse(r.window_end)) / 2), y(r.max_db)]);
    add("path", { class: "ln draw", d: pts.map((p, k) => `${k ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" "), stroke: c });
    for (const [px, py] of pts) add("circle", { cx: px, cy: py, r: 3.5, fill: c });
    const lg = el("span"); const sw = el("i"); sw.style.background = c; lg.append(sw, document.createTextNode(`Flat ${flat(f)} · peak ${Math.max(...rs.map((r) => r.max_db))} dB`)); $("legend").append(lg);
  }
  chart.replaceChildren(svg);
}

/* ═════════════════════════════ LOG ═══════════════════════════════ */
const ICON = { REQUEST: "🎉", QUOTE: "💬", COUNTER: "🤝", ACCEPT: "✅", DECLINE: "🙅", ESCROWED: "🔒", READING: "🔊", VIOLATION: "⚠️", SETTLED: "💸", GUARDRAIL: "🛡️" };
const describe = (m) => {
  const b = m.body ?? {};
  switch (m.type) {
    case "REQUEST": return `wants a ${b.kind} until ${hhmm(b.end)}, up to ${b.maxDb} dB`;
    case "QUOTE": return b.price ? `asks ${money(b.price)} hUSDC — “${b.reason}”` : `asks nothing — “${b.reason}”`;
    case "COUNTER": return `offers Flat ${flat(m.to)} ${money(b.price)} hUSDC`;
    case "ACCEPT": return `agrees ${money(b.price)} hUSDC with Flat ${flat(m.to)}`;
    case "DECLINE": return `will not sell — “${b.reason}”`;
    case "ESCROWED": return `holds ${money(b.amount)} + ${money(b.bond)} bond in ${b.escrowAccount}`;
    case "READING": return `${b.maxDb} dB peak, 30s to ${hhmm(b.windowEnd)}`;
    case "VIOLATION": return `${b.rule} — ${b.evidence?.length ?? 0} readings, ${money(b.penalty)} hUSDC penalty`;
    case "SETTLED": return (b.payouts ?? []).map((p) => `${flat(p.to)} ← ${paidAs(p)}`).join(", ");
    case "GUARDRAIL": return `${b.rule}: ${b.decision} — ${humanise(b.detail)}`;
    default: return String(m.type ?? "").toLowerCase();
  }
};
const logFilter = new Set();
$("logq").addEventListener("input", () => renderLog());
$("logscope").addEventListener("change", () => renderLog());
function renderLog() {
  const scope = $("logscope").value;
  const ms = scope === "all" ? allNights().flatMap((n) => n.messages) : (current()?.messages ?? []);
  const counts = new Map();
  for (const m of ms) counts.set(m.type, (counts.get(m.type) ?? 0) + 1);
  const fb = $("logfilters");
  fb.replaceChildren(...[...counts].map(([t, c]) => {
    const b = h("button", null, t, el("b", null, String(c)));
    b.setAttribute("aria-pressed", String(logFilter.has(t)));
    b.addEventListener("click", () => { logFilter.has(t) ? logFilter.delete(t) : logFilter.add(t); renderLog(); });
    return b;
  }));
  const q = $("logq").value.trim().toLowerCase();
  const shown = ms.filter((m) => (!logFilter.size || logFilter.has(m.type)) && (!q || `${m.type} ${m.from} ${m.to ?? ""} ${describe(m)} ${m.seq}`.toLowerCase().includes(q))).sort((a, b) => b.seq - a.seq);
  $("logtitle").textContent = `The signed log · ${shown.length} of ${ms.length}`;
  $("feed").replaceChildren(...(shown.length ? shown.slice(0, 400).map((m) => {
    const li = el("li");
    const row = h("button", "lr", el("span", "seq", `#${m.seq}`), el("span", `ty ${m.type}`, m.type), el("span", "fr", `Flat ${flat(m.from)}`), el("span", "ds", describe(m)), el("span", "tm", `${hhmm(m.ts)}`));
    const pre = el("pre", null, JSON.stringify({ seq: m.seq, type: m.type, from: m.from, to: m.to ?? undefined, ts: m.ts, body: m.body }, null, 2));
    pre.hidden = true;
    row.addEventListener("click", () => { pre.hidden = !pre.hidden; });
    li.append(row, pre);
    return li;
  }) : [h("li", "empty", el("b", null, "Nothing matches."), "Clear the filters or widen the scope to every night.")]));
}

/* ═════════════════════════════ TRACKS ════════════════════════════ */
function renderTracks() {
  const nights = allNights();
  const esc = nights.filter((n) => n.escrowed);
  const replaced = nights.filter((n) => n.violation && n.settled);
  const swaps = nights.flatMap((n) => n.payouts).filter((p) => p.chain === "sepolia");
  const item = (text, href, label) => h("li", null, h("span", null, text, href ? " " : null, href ? link(href, label ?? "proof ↗") : null));
  const track = (cls, logo, name, role, items, score) => h("article", `track ${cls}`, h("div", "tk-h", el("span", "tk-logo", logo), h("div", null, el("h3", null, name), el("p", "role", role))), h("ul", null, ...items), h("div", "score", el("span", null, score[0]), el("b", null, score[1])));
  const t = S.ctx.topicId;
  const e0 = esc[0]?.escrowed?.body;
  $("tracks").replaceChildren(
    track("hedera", "ℏ", "Hedera", "coordination, evidence and settlement", [
      item("One HCS topic per building is the agents' negotiation bus — every message signed and checked against ENS.", t ? hashscan("topic", t) : null, t),
      item("hUSDC is an HTS token (6 dp), airdropped to every flat.", S.ctx.token ? hashscan("token", S.ctx.token) : null, S.ctx.token ?? undefined),
      item(`Escrow in a 2-of-3 threshold account per night — ${esc.length} funded on this topic.`, e0 ? hashscan("account", e0.escrowAccount) : null, e0?.escrowAccount),
      item("Scheduled payout with waitForExpiry: it executes at the agreed end with nobody online.", e0 ? hashscan("schedule", e0.scheduleId) : null, e0?.scheduleId),
      item(`On a breach the schedule is deleted before expiry and recreated with the penalty split — ${replaced.length} time${replaced.length === 1 ? "" : "s"} here.`, null),
      item("SQLite is only a cache: the whole state is rebuilt from the Mirror Node on boot.", null),
    ], ["evidence on HashScan", `${esc.length} escrows`]),
    track("ens", "◈", "ENS", "identity, discovery and preferences — ENSv2", [
      item(`${S.ctx.building ?? "The building"} lists its flats in hush.flats; agents discover neighbours only through it.`, S.ctx.building ? ensApp(S.ctx.building) : null, S.ctx.building ?? undefined),
      item(`Each flat's text records are its agent's public profile: quiet hours, floor, ceiling, DND dates, payout, endpoint, reputation.`, null),
      item(`hush.owner names the wallet that may instruct an agent — sign-in on this page is checked against it. ${S.flats.filter((f) => f.owner).length} of ${S.flats.length} flats claimed.`, null),
      item("Each agent key holds a resolver role scoped to setText(hush.rep) and writes its own reputation after every deal.", null),
      item("Payout addresses are re-resolved from ENS at settlement time; nothing is cached.", null),
    ], ["flats discovered", `${S.flats.length}`]),
    track("uni", "🦄", "Uniswap v4", "paid in the token you asked for", [
      item("hush.payout in ENS decides the coin; settlement routes that leg through our own hookless v4 pool on Sepolia.", null),
      item("Universal Router + Permit2, quoted first, 1% max slippage, recipient = the address resolved from ENS.", etherscan("address", UNI.UniversalRouter), "router ↗"),
      item(`${swaps.length} live payout swap${swaps.length === 1 ? "" : "s"} on this topic.`, swaps[0] ? etherscan("tx", swaps[0].tx) : null, swaps[0] ? short(swaps[0].tx) : undefined),
      item("Quote, amounts and the tx hash are logged back to HCS in SETTLED, linked by dealId.", null),
      item("FEEDBACK.md records what was hard about the v4 docs and SDK.", null),
    ], ["swaps", `${swaps.length}`]),
  );
}

/* ═════════════════════════════ boot ══════════════════════════════ */
$("menu").addEventListener("click", () => document.body.classList.toggle("navopen"));
$("connect").addEventListener("click", () => { void connect(false); });
$("guest").addEventListener("click", () => {
  S.guest = true;
  try { sessionStorage.setItem("hush.guest", "1"); } catch { /* */ }
  enterApp();
});

async function boot() {
  let seenSplash = false;
  try { seenSplash = sessionStorage.getItem("hush.splash") === "1"; sessionStorage.setItem("hush.splash", "1"); } catch { /* */ }
  const splashDone = new Promise((res) => {
    if (seenSplash || calm) { res(); return; }
    const t = setTimeout(res, 2900);
    $("splashskip").addEventListener("click", () => { clearTimeout(t); res(); });
    $("splash").addEventListener("click", () => { clearTimeout(t); res(); });
  });

  try {
    S.ctx = await getJson("/api/context");
    try {
      const saved = JSON.parse(sessionStorage.getItem("hush.session") ?? "null");
      if (saved?.token) {
        S.session = saved;
        const me = await getJson("/api/me").catch(() => null);
        if (!me) { S.session = null; sessionStorage.removeItem("hush.session"); }
      }
      S.guest = sessionStorage.getItem("hush.guest") === "1";
    } catch { S.session = null; }
    [S.flats] = await Promise.all([S.ctx.live ? getJson("/api/flats") : Promise.resolve([]), refreshDeals()]);
  } catch (err) {
    console.error(err);
    gateSay("Couldn't reach the building. Is `pnpm agentd` still running?", "bad");
  }
  renderChrome();
  if (!S.ctx.live) { $("connect").disabled = true; gateSay("This deployment is read-only: it shows the public log, and runs no agents to sign in to."); }
  await splashDone;
  if (S.session || S.guest) enterApp(location.hash.slice(2) || "overview");
  else phase("gate");

  setInterval(async () => {
    if (document.hidden) return;
    try {
      const changed = await refreshDeals();
      if (changed.size) {
        for (const id of changed) {
          const s = summarise(S.details.get(id));
          const last = s?.messages[s.messages.length - 1];
          if (last && document.body.dataset["phase"] === "app" && S.deals.length) {
            if (last.type === "ESCROWED") toast(`Escrow funded for ${s.id}: ${money(s.escrowTotal)} hUSDC held.`, "good");
            if (last.type === "VIOLATION") toast(`Breach reported on ${s.id} — the payout is being rewritten.`, "bad");
            if (last.type === "SETTLED") toast(`${s.id} settled: ${money(s.paidTotal)} hUSDC paid with nobody online.`, "good");
          }
        }
        if (document.body.dataset["phase"] === "app") renderAll();
      }
    } catch { /* keep what we have */ }
  }, 4000);
  setInterval(() => { void checkHolds(); }, 3000);
  setInterval(() => { const cd = $("countdown"); if (cd) cd.textContent = countdownTo(cd.dataset["end"]); }, 1000);
}
void boot();
