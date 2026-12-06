/**
 * `pnpm web:preview` — the HUSH page with no keys, no chain and no agents.
 *
 * For working on the UI (and for showing it on a laptop with no `.env`). It
 * serves the real `apps/web` server against an in-memory copy of two nights
 * that really happened on the live topic — deal ids, accounts, schedules and
 * swap hashes are copied from `docs/DECISIONS.md` §9 — and a control that
 * pretends to run agents so the sign-in and the form can be clicked.
 *
 * The page knows it is a preview (`/api/context` says `preview: true`) and says
 * so on every screen. Nothing here signs or publishes anything.
 */
import { startWeb, type Control } from "../apps/web/server.js";
import type { Store } from "../apps/agentd/src/store/index.js";
import type { Bus } from "../apps/agentd/src/bus/index.js";

const B = "hush-skyline.eth";
const TOPIC = "0.0.11733955";
const u = (n: number): number => Math.round(n * 1e6);
const n = (label: string): string => `${label}.${B}`;

type Msg = { type: string; from: string; to?: string; body: unknown; at: number };
type Deal = { deal_id: string; host: string; start: string; end_ts: string; max_db: number; kind: string; status: string };
type Reading = { id: string; deal_id: string; flat: string; window_start: string; window_end: string; avg_db: number; max_db: number; n: number; hash: string };

const deals = new Map<string, Deal>();
const rows: { seq: number; deal_id: string; type: string; sender: string; recipient: string | null; msg_ts: string; raw: string }[] = [];
const readings: Reading[] = [];
let seq = 3600;

function night(dealId: string, host: string, startIso: string, endIso: string, maxDb: number, msgs: Msg[], status: string): void {
  const kind = String((msgs.find((m) => m.type === "REQUEST")?.body as { kind?: string } | undefined)?.kind ?? "party");
  deals.set(dealId, { deal_id: dealId, host: n(host), start: startIso, end_ts: endIso, max_db: maxDb, kind, status });
  const t0 = Date.parse(startIso) - 20 * 60_000;
  for (const m of msgs) {
    seq += 1;
    const ts = new Date(t0 + m.at * 1000).toISOString();
    rows.push({
      seq,
      deal_id: dealId,
      type: m.type,
      sender: n(m.from),
      recipient: m.to ? n(m.to) : null,
      msg_ts: ts,
      raw: JSON.stringify({ v: 1, type: m.type, dealId, from: n(m.from), to: m.to ? n(m.to) : undefined, ts, body: m.body }),
    });
  }
}

function meter(dealId: string, flat: string, startIso: string, levels: number[]): Msg[] {
  const out: Msg[] = [];
  levels.forEach((db, i) => {
    const ws = new Date(Date.parse(startIso) + i * 30_000).toISOString();
    const we = new Date(Date.parse(startIso) + (i + 1) * 30_000).toISOString();
    const id = `${dealId}-${flat}-${i}`;
    const avg = Math.round(db - 4 - Math.random() * 3);
    readings.push({ id, deal_id: dealId, flat: n(flat), window_start: ws, window_end: we, avg_db: avg, max_db: db, n: 30, hash: `0x${(i + 17).toString(16).padStart(64, "a")}` });
    out.push({ type: "READING", from: flat, body: { windowStart: ws, windowEnd: we, avgDb: avg, maxDb: db, n: 30, hash: `0x${(i + 17).toString(16).padStart(64, "a")}` }, at: 1200 + i * 30 });
  });
  return out;
}

// --- Night 1: deal hush-1796502437673, the broken one (DECISIONS §9) --------
{
  const id = "hush-1796502437673";
  const start = "2026-12-05T20:33:00.000Z";
  const end = "2026-12-05T20:41:00.000Z";
  const meterStart = "2026-12-05T20:38:00.000Z";
  const m: Msg[] = [
    { type: "REQUEST", from: "502", body: { start, end, maxDb: 70, kind: "party", budget: u(300) }, at: 0 },
    { type: "DECLINE", from: "201", to: "502", body: { reason: "outside my quiet hours — no cost to me" }, at: 6 },
    { type: "DECLINE", from: "301", to: "502", body: { reason: "outside my quiet hours — no cost to me" }, at: 8 },
    { type: "QUOTE", from: "302", to: "502", body: { price: u(60), currency: "USDC", reason: "light sleeper, but it's short" }, at: 11 },
    { type: "QUOTE", from: "402", to: "502", body: { price: u(510), currency: "USDC", conditions: { endBy: end }, reason: "early start tomorrow" }, at: 14 },
    { type: "GUARDRAIL", from: "502", body: { rule: "host.budget", decision: "deny", detail: "570000000 exceeds the 300000000 budget" }, at: 15 },
    { type: "ACCEPT", from: "502", to: "302", body: { price: u(60), terms: { start, end, maxDb: 70 } }, at: 17 },
    { type: "COUNTER", from: "502", to: "402", body: { price: u(150) }, at: 18 },
    { type: "GUARDRAIL", from: "402", body: { rule: "neighbour.counter-floor", decision: "allow", detail: "150000000 clears the 150000000 floor" }, at: 20 },
    { type: "ACCEPT", from: "402", to: "502", body: { price: u(150), terms: { start, end, maxDb: 70 } }, at: 21 },
    { type: "ESCROWED", from: "502", body: { escrowAccount: "0.0.11751390", amount: u(210), bond: u(105), scheduleId: "0.0.11751391" }, at: 40 },
    ...meter(id, "302", meterStart, [62, 71, 84, 97, 96, 97, 95, 94]).slice(0, 4),
    ...meter(id, "402", meterStart, [60, 72, 88, 95]),
    { type: "VIOLATION", from: "302", body: { rule: "maxDb", evidence: [`${id}-302-1`, `${id}-302-2`, `${id}-302-3`], penalty: u(105) }, at: 1350 },
    {
      type: "SETTLED",
      from: "502",
      body: {
        payouts: [
          { to: n("402"), amount: u(225), chain: "sepolia", token: "ETH", tx: "0xb28ac711feae0514a1707f4470d531999dc435c2f9e99550d7624deca588a410" },
          { to: n("302"), amount: u(90), chain: "hedera", token: "USDC", tx: "0.0.11751457" },
        ],
        refund: 0,
      },
      at: 1500,
    },
  ];
  night(id, "502", start, end, 70, m, "settled");
}

// --- Night 2: deal hush-1796509657781, the kept one -------------------------
{
  const id = "hush-1796509657781";
  const start = "2026-12-05T23:04:00.000Z";
  const end = "2026-12-05T23:12:00.000Z";
  const m: Msg[] = [
    { type: "REQUEST", from: "502", body: { start, end, maxDb: 75, kind: "music", budget: u(400) }, at: 0 },
    { type: "DECLINE", from: "201", to: "502", body: { reason: "away that night" }, at: 5 },
    { type: "QUOTE", from: "301", to: "502", body: { price: u(150), currency: "USDC", reason: "works an early shift" }, at: 9 },
    { type: "QUOTE", from: "402", to: "502", body: { price: u(150), currency: "USDC", reason: "fine if it ends on time" }, at: 12 },
    { type: "DECLINE", from: "302", to: "502", body: { reason: "doesn't mind music" }, at: 13 },
    { type: "ACCEPT", from: "502", to: "301", body: { price: u(150), terms: { start, end, maxDb: 75 } }, at: 16 },
    { type: "ACCEPT", from: "502", to: "402", body: { price: u(150), terms: { start, end, maxDb: 75 } }, at: 17 },
    { type: "ESCROWED", from: "502", body: { escrowAccount: "0.0.11752712", amount: u(300), bond: u(150), scheduleId: "0.0.11752714" }, at: 35 },
    ...meter(id, "301", "2026-12-05T23:06:00.000Z", [58, 64, 66, 61]),
    {
      type: "SETTLED",
      from: "502",
      body: {
        payouts: [
          { to: n("402"), amount: u(150), chain: "sepolia", token: "ETH", tx: "0x1e7210936da6380aad59b9b2dd9ae16ce939982117aa9d8c57b5cd8085f523de" },
          { to: n("301"), amount: u(150), chain: "hedera", token: "USDC", tx: "0.0.11752714" },
          { to: n("502"), amount: u(150), chain: "hedera", token: "USDC", tx: "0.0.11752714" },
        ],
        refund: 0,
      },
      at: 1500,
    },
  ];
  night(id, "502", start, end, 75, m, "settled");
}

// Whichever wallet connects first is made 502's owner (see previewClaim below),
// so this is only a starting value. HUSH_PREVIEW_OWNER still pins one.
let owner: string | undefined = process.env["HUSH_PREVIEW_OWNER"]?.trim() || undefined;
const profile = (label: string, p: Partial<Record<string, unknown>>): Record<string, unknown> => ({
  name: n(label),
  agent: `0x${label.padStart(4, "0").repeat(10)}`,
  hedera: `0.0.1173${label}`,
  quiet: { weekday: "23:00-08:00", weekend: "00:30-09:00" },
  floor: u(100),
  ceiling: u(600),
  dnd: [],
  payout: { chain: "hedera", token: "USDC" },
  endpoint: `hcs://${TOPIC}/${label}`,
  rep: { deals: 0, kept: 0, violations: 0 },
  ...p,
});
const flats = [
  { label: "502", p: profile("502", { floor: u(80), rep: { deals: 2, kept: 1, violations: 1 } }) },
  { label: "402", p: profile("402", { floor: u(150), ceiling: u(800), dnd: ["2026-12-07", "2026-12-08"], payout: { chain: "sepolia", token: "ETH" }, rep: { deals: 2, kept: 2, violations: 0 }, agent: "0x3BAAE535CA4c2B5b47Db42f29b968e2bA933c3B4" }) },
  { label: "302", p: profile("302", { floor: u(50), quiet: { weekday: "22:30-07:00", weekend: "00:30-09:00" }, rep: { deals: 1, kept: 1, violations: 0 } }) },
  { label: "301", p: profile("301", { floor: u(120), quiet: { weekday: "21:30-06:00", weekend: "23:00-08:00" }, rep: { deals: 1, kept: 1, violations: 0 } }) },
  { label: "201", p: profile("201", { floor: u(200), quiet: { weekday: "22:00-07:30", weekend: "23:30-09:00" } }) },
];

const pending: { dealId: string; flat: string; detail: string; at: number }[] = [];
const control: Control = {
  request: async (a) => {
    const id = `hush-${Date.now()}`;
    night(id, a.flat.split(".")[0] ?? "502", a.start, a.end, a.maxDb, [
      { type: "REQUEST", from: a.flat.split(".")[0] ?? "502", body: { start: a.start, end: a.end, maxDb: a.maxDb, kind: a.kind, budget: a.budget }, at: 0 },
    ], "open");
    // Preview only: a hold appears a moment later so the approval dialog can be seen.
    setTimeout(() => pending.push({ dealId: id, flat: a.flat, detail: "Total 640000000 is above this flat's 500000000 cap", at: Date.now() }), 2500);
    return { dealId: id };
  },
  pending: () => pending,
  approve: async (dealId) => { pending.splice(0, pending.length, ...pending.filter((p) => p.dealId !== dealId)); return true; },
  decline: (dealId) => { pending.splice(0, pending.length, ...pending.filter((p) => p.dealId !== dealId)); return true; },
  previewClaim: (address) => {
    owner = address;
    console.log(`preview: ${address} is now the sample owner of ${n("502")}`);
    return { flat: n("502") };
  },
  flats: async () =>
    flats.map((f) => {
      const o = f.label === "502" ? owner : (f.p["owner"] as string | undefined);
      return { name: n(f.label), label: f.label, owner: o, hosted: true, profile: o ? { ...f.p, owner: o } : f.p };
    }),
};

const store = {
  messages: (dealId?: string) => rows.filter((r) => dealId === undefined || r.deal_id === dealId),
  deal: (id: string) => deals.get(id),
  readings: (id: string) => readings.filter((r) => r.deal_id === id),
  dropped: () => [{ seq: 893, drop_reason: "authorisation" }],
} as unknown as Store;

process.env["HUSH_HTS_TOKEN_ID"] ??= "0.0.11733952";
process.env["HUSH_V4_POOL_ID"] ??= "0xe8c92ce476674868c0ec7182d5096a063830e758c2e7d0101b212b07845bae35";
startWeb({ store, bus: {} as Bus, control, building: B, topicId: TOPIC, preview: true });
console.log(`preview: sample data from two live nights. Connect any wallet — it becomes the sample owner of ${n("502")}.`);
