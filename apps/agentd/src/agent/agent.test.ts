import { describe, expect, it } from "vitest";
import type { Message, Unsigned } from "@hush/protocol";
import { BUILDING_RULES, persona, type Brain } from "../brain/index.js";
import type { MessageRow } from "../store/index.js";
import { react, type AgentCtx, type Intent } from "./index.js";

/**
 * Nothing here touches a network, a key or a chain. `react()` takes a message
 * and the deal's history and returns intentions, so a whole negotiation can be
 * played out as a list of rows — which is also how the daemon will see it after
 * a crash, since the rows come from HCS rather than from memory.
 */
const B = "hush-skyline.eth";
const n = (label: string): string => `${label}.${B}`;
const FLATS = ["402", "302", "301", "502", "201"].map(n);

/** No LLM: every decision below comes from the deterministic fallback (§5.1). */
const brain: Brain = { llm: null };

const ctxFor = (label: string, over: Partial<AgentCtx> = {}): AgentCtx => {
  const p = persona(label);
  return {
    config: { name: n(label), building: B, profile: p.profile, owner: p.owner, budget: 300_000_000, cap: 250_000_000 },
    brain,
    flats: FLATS,
    profileOf: async (name) => persona(name.split(".")[0] ?? "").profile,
    rules: BUILDING_RULES,
    history: () => [],
    ...over,
  };
};

let seq = 0;
/** A row as the store holds it: the raw signed JSON plus the indexed columns. */
const row = (msg: Unsigned): MessageRow => ({
  seq: ++seq,
  consensus_ts: String(1796400000 + seq),
  id: `0x${seq}`,
  type: msg.type,
  deal_id: msg.dealId,
  sender: msg.from,
  recipient: (msg as { to?: string }).to ?? null,
  msg_ts: msg.ts,
  raw: JSON.stringify({ ...msg, sig: "0xstub" }),
  drop_reason: null,
});

const DEAL = "deal-1";
const ts = "2026-12-05T18:00:00.000Z";
/** 23:30–01:00 lands inside every quiet-hours window in the demo building. */
const request = {
  v: 1 as const,
  type: "REQUEST" as const,
  dealId: DEAL,
  from: n("302"),
  ts,
  body: { start: "2026-12-05T23:30:00.000Z", end: "2026-12-06T01:00:00.000Z", maxDb: 85, kind: "party" as const },
};
const signed = (m: Unsigned): Message => ({ ...m, sig: "0xstub" }) as Message;

const publishes = (out: Intent[]): Extract<Intent, { kind: "publish" }>["msg"][] =>
  out.filter((i): i is Extract<Intent, { kind: "publish" }> => i.kind === "publish").map((i) => i.msg);

describe("a neighbour answering a request", () => {
  it("quotes its own price, addressed to the host", async () => {
    const out = await react(ctxFor("402"), signed(request));
    const [msg] = publishes(out);
    expect(msg?.type).toBe("QUOTE");
    expect(msg?.to).toBe(n("302"));
    expect((msg?.body as { price: number }).price).toBeGreaterThan(0);
  });

  it("prices the same night differently for different owners", async () => {
    const price = async (label: string): Promise<number> => {
      const [msg] = publishes(await react(ctxFor(label), signed(request)));
      return (msg?.body as { price: number }).price;
    };
    // 301 sleeps through anything and its quiet hours start at 02:00, so this
    // window costs it nothing; 402 has an exam. Same request, different nights.
    expect(await price("301")).toBe(0);
    expect(await price("402")).toBeGreaterThan(0);
  });

  it("ignores a request it sent itself", async () => {
    expect(await react(ctxFor("302"), signed(request))).toEqual([]);
  });

  it("does not quote twice if the request is redelivered", async () => {
    const mine = row({ ...request, type: "QUOTE", from: n("402"), to: n("302"), body: { price: 1, currency: "USDC", reason: "x" } });
    const out = await react(ctxFor("402", { history: () => [row(request), mine] }), signed(request));
    expect(out).toEqual([]);
  });
});

describe("a neighbour answering a counter", () => {
  const counter = (price: number): Message =>
    signed({ v: 1, type: "COUNTER", dealId: DEAL, from: n("302"), to: n("402"), ts, body: { price } });
  const history = (): MessageRow[] => [row(request)];

  it("accepts an offer at its floor", async () => {
    const floor = persona("402").profile.floor;
    const out = await react(ctxFor("402", { history }), counter(floor));
    const [msg] = publishes(out);
    expect(msg?.type).toBe("ACCEPT");
    expect((msg?.body as { price: number }).price).toBe(floor);
  });

  it("declines one rupee below its floor, and says nothing about why", async () => {
    const out = await react(ctxFor("402", { history }), counter(persona("402").profile.floor - 1));
    const [msg] = publishes(out);
    expect(msg?.type).toBe("DECLINE");
    // The owner's private situation must not travel with the refusal (§13).
    expect(JSON.stringify(msg?.body)).not.toContain("exam");
  });

  it("gives up after four rounds rather than haggling forever", async () => {
    const counters = [1, 2, 3, 4].map((i) =>
      row({ v: 1, type: "COUNTER", dealId: DEAL, from: n("302"), to: n("402"), ts, body: { price: i } }),
    );
    const out = await react(ctxFor("402", { history: () => [row(request), ...counters] }), counter(999_000_000));
    const [msg] = publishes(out);
    // Generous offer, but the round limit is not a price negotiation.
    expect(msg?.type).toBe("DECLINE");
  });
});

describe("the host collecting quotes", () => {
  const quote = (label: string, price: number): MessageRow =>
    row({ v: 1, type: "QUOTE", dealId: DEAL, from: n(label), to: n("302"), ts, body: { price, currency: "USDC", reason: "r" } });
  const incoming = signed({
    v: 1,
    type: "QUOTE",
    dealId: DEAL,
    from: n("201"),
    to: n("302"),
    ts,
    body: { price: 10_000_000, currency: "USDC", reason: "r" },
  });

  it("waits until every neighbour has answered", async () => {
    const history = (): MessageRow[] => [row(request), quote("402", 1), quote("201", 1)];
    expect(await react(ctxFor("302", { history }), incoming)).toEqual([]);
  });

  it("counters instead of committing when the quotes exceed its budget", async () => {
    const history = (): MessageRow[] => [
      row(request),
      ...[["402", 225_000_000] as const, ["301", 0] as const, ["502", 120_000_000] as const, ["201", 90_000_000] as const].map(
        ([l, p]) => quote(l, p),
      ),
    ];
    const out = await react(ctxFor("302", { history }), incoming);
    const msgs = publishes(out);
    expect(msgs.length).toBeGreaterThan(0);
    expect(msgs.every((m) => m.type === "COUNTER")).toBe(true);
    // 435 is over the 300 budget, so nothing may be accepted at these prices.
    expect(msgs.some((m) => m.type === "ACCEPT")).toBe(false);
  });

  it("stops for a human when the total is inside the budget but over the cap", async () => {
    const history = (): MessageRow[] => [
      row(request),
      quote("402", 150_000_000),
      quote("301", 0),
      quote("502", 120_000_000),
      quote("201", 0),
    ];
    const out = await react(ctxFor("302", { history }), incoming);
    const stop = out.find((i) => i.kind === "needs-human");
    expect(stop).toBeDefined();
    // The accepts are prepared but held: approval resumes them unchanged.
    expect(stop?.kind === "needs-human" && publishes(stop.resume).every((m) => m.type === "ACCEPT")).toBe(true);
  });

  it("does not reopen quoting once it has countered", async () => {
    const history = (): MessageRow[] => [
      row(request),
      quote("402", 1),
      quote("301", 1),
      quote("502", 1),
      quote("201", 1),
      row({ v: 1, type: "COUNTER", dealId: DEAL, from: n("302"), to: n("402"), ts, body: { price: 1 } }),
    ];
    expect(await react(ctxFor("302", { history }), incoming)).toEqual([]);
  });
});

describe("the host funding an agreed deal", () => {
  const accept = (label: string, price: number): MessageRow =>
    row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n(label), to: n("302"), ts, body: { price, terms: {} } });
  const incoming = signed({
    v: 1,
    type: "ACCEPT",
    dealId: DEAL,
    from: n("201"),
    to: n("302"),
    ts,
    body: { price: 0, terms: {} },
  });

  it("escrows only once every covered flat has accepted", async () => {
    const partial = (): MessageRow[] => [row(request), accept("402", 150_000_000)];
    expect(await react(ctxFor("302", { history: partial }), incoming)).toEqual([]);

    const all = (): MessageRow[] => [
      row(request),
      accept("402", 150_000_000),
      accept("301", 0),
      accept("502", 120_000_000),
      accept("201", 0),
    ];
    const out = await react(ctxFor("302", { history: all }), incoming);
    const escrow = out.find((i) => i.kind === "escrow");
    expect(escrow?.kind === "escrow" && escrow.prices.length).toBe(4);
  });

  it("treats a flat that declined as not covered, rather than waiting for it", async () => {
    const history = (): MessageRow[] => [
      row(request),
      accept("402", 150_000_000),
      accept("301", 0),
      accept("201", 0),
      row({ v: 1, type: "DECLINE", dealId: DEAL, from: n("502"), to: n("302"), ts, body: { reason: "no" } }),
    ];
    const out = await react(ctxFor("302", { history }), incoming);
    expect(out.some((i) => i.kind === "escrow")).toBe(true);
  });

  it("does not escrow a second time", async () => {
    const history = (): MessageRow[] => [
      row(request),
      accept("402", 150_000_000),
      accept("301", 0),
      accept("502", 120_000_000),
      accept("201", 0),
      row({
        v: 1,
        type: "ESCROWED",
        dealId: DEAL,
        from: n("302"),
        ts,
        body: { escrowAccount: "0.0.1", amount: 1, bond: 1, scheduleId: "0.0.2" },
      }),
    ];
    expect(await react(ctxFor("302", { history }), incoming)).toEqual([]);
  });
});
