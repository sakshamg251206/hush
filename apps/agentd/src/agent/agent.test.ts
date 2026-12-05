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

  it("answers every neighbour when it counters, so none of them is left waiting", async () => {
    // 225 + 0 + 120 + 90 = 435 against a 300 budget: the host counters the
    // expensive flats and must still say yes to the rest, or the deal stalls
    // with nobody owing it a reply.
    const history = (): MessageRow[] => [
      row(request),
      quote("402", 225_000_000),
      quote("301", 0),
      quote("502", 120_000_000),
      quote("201", 90_000_000),
    ];
    const out = await react(ctxFor("302", { history }), incoming);
    const msgs = publishes(out).concat(
      out.flatMap((i) => (i.kind === "needs-human" ? publishes(i.resume) : [])),
    );
    const addressed = new Set(msgs.map((m) => (m as { to?: string }).to));
    expect(addressed).toEqual(new Set([n("402"), n("301"), n("502"), n("201")]));
    expect(msgs.every((m) => m.type === "COUNTER" || m.type === "ACCEPT")).toBe(true);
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
    expect(msgs.some((m) => m.type === "COUNTER")).toBe(true);
    // The expensive flats are haggled down; nobody is accepted at 225.
    const accepted = msgs.filter((m) => m.type === "ACCEPT").map((m) => (m.body as { price: number }).price);
    expect(Math.max(0, ...accepted)).toBeLessThan(225_000_000);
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
  const hostAccept = (label: string, price: number): MessageRow =>
    row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n("302"), to: n(label), ts, body: { price, terms: {} } });
  const theirAccept = (label: string, price: number): MessageRow =>
    row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n(label), to: n("302"), ts, body: { price, terms: {} } });
  const counter = (label: string, price: number): MessageRow =>
    row({ v: 1, type: "COUNTER", dealId: DEAL, from: n("302"), to: n(label), ts, body: { price } });
  const own = signed({ v: 1, type: "ACCEPT", dealId: DEAL, from: n("302"), to: n("201"), ts, body: { price: 0, terms: {} } });

  const escrowOf = (out: Intent[]): Extract<Intent, { kind: "escrow" }> | undefined =>
    out.find((i): i is Extract<Intent, { kind: "escrow" }> => i.kind === "escrow");

  it("escrows what the host itself offered, once every flat is agreed", async () => {
    // 150 + 0 + 50 + 0 = 200, inside the 250 cap, so it funds without a human.
    const history = (): MessageRow[] => [
      row(request),
      hostAccept("402", 150_000_000),
      hostAccept("301", 0),
      hostAccept("502", 50_000_000),
      hostAccept("201", 0),
    ];
    const out = await react(ctxFor("302", { history }), own);
    expect(escrowOf(out)?.prices).toEqual([
      { flat: n("402"), price: 150_000_000 },
      { flat: n("301"), price: 0 },
      { flat: n("502"), price: 50_000_000 },
      { flat: n("201"), price: 0 },
    ]);
  });

  it("pays the countered price, not the price the neighbour claims it accepted", async () => {
    const history = (): MessageRow[] => [
      row(request),
      counter("402", 150_000_000),
      theirAccept("402", 150_000_000),
      hostAccept("301", 0),
      hostAccept("502", 0),
      hostAccept("201", 0),
    ];
    const out = await react(ctxFor("302", { history }), own);
    expect(escrowOf(out)?.prices.find((p) => p.flat === n("402"))?.price).toBe(150_000_000);
  });

  it("refuses to fund when a neighbour accepts a different number than it was offered", async () => {
    const history = (): MessageRow[] => [
      row(request),
      counter("402", 150_000_000),
      // 402 says yes — to 900, which nobody offered it.
      theirAccept("402", 900_000_000),
      hostAccept("301", 0),
      hostAccept("502", 0),
      hostAccept("201", 0),
    ];
    const out = await react(ctxFor("302", { history }), own);
    expect(escrowOf(out)).toBeUndefined();
  });

  it("will not act as host for a deal it did not open", async () => {
    // 201 opened this deal; 302 is merely addressed. It must not fund it.
    const other = { ...request, from: n("201") };
    const history = (): MessageRow[] => [row(other), hostAccept("402", 150_000_000)];
    const out = await react(ctxFor("302", { history }), signed({ ...own, dealId: DEAL }));
    expect(out).toEqual([]);
  });

  it("ignores an accept from an address that is not a flat in this building", async () => {
    const outsider = row({
      v: 1,
      type: "ACCEPT",
      dealId: DEAL,
      from: "999.elsewhere.eth",
      to: n("302"),
      ts,
      body: { price: 500_000_000, terms: {} },
    });
    const history = (): MessageRow[] => [row(request), outsider, hostAccept("402", 1), hostAccept("301", 0)];
    const out = await react(ctxFor("302", { history }), own);
    // 502 and 201 are still unagreed, so nothing is funded — and the outsider
    // never counted toward completion in the first place.
    expect(escrowOf(out)).toBeUndefined();
  });

  it("treats a flat that declined as not covered, rather than waiting for it", async () => {
    const history = (): MessageRow[] => [
      row(request),
      hostAccept("402", 150_000_000),
      hostAccept("301", 0),
      hostAccept("201", 0),
      row({ v: 1, type: "DECLINE", dealId: DEAL, from: n("502"), to: n("302"), ts, body: { reason: "no" } }),
    ];
    const out = await react(ctxFor("302", { history }), own);
    expect(escrowOf(out)?.prices.map((p) => p.flat)).not.toContain(n("502"));
    expect(escrowOf(out)).toBeDefined();
  });

  it("does not escrow a second time", async () => {
    const history = (): MessageRow[] => [
      row(request),
      hostAccept("402", 1),
      hostAccept("301", 0),
      hostAccept("502", 0),
      hostAccept("201", 0),
      row({
        v: 1,
        type: "ESCROWED",
        dealId: DEAL,
        from: n("302"),
        ts,
        body: { escrowAccount: "0.0.1", amount: 1, bond: 1, scheduleId: "0.0.2" },
      }),
    ];
    expect(await react(ctxFor("302", { history }), own)).toEqual([]);
  });

  it("holds for a human when the agreed bill is over the owner's cap", async () => {
    // 150 + 120 = 270: inside the 300 budget, past the 250 cap.
    const history = (): MessageRow[] => [
      row(request),
      hostAccept("402", 150_000_000),
      hostAccept("301", 0),
      hostAccept("502", 120_000_000),
      hostAccept("201", 0),
    ];
    const out = await react(ctxFor("302", { history }), own);
    const held = out.find((i) => i.kind === "needs-human");
    expect(held).toBeDefined();
    // Approval funds exactly this bill, not one recomputed later.
    expect(held?.kind === "needs-human" && held.resume[0]?.kind).toBe("escrow");
    expect(out.some((i) => i.kind === "escrow")).toBe(false);
  });

  it("refuses outright when the agreed bill is over the owner's budget", async () => {
    const history = (): MessageRow[] => [
      row(request),
      hostAccept("402", 200_000_000),
      hostAccept("301", 0),
      hostAccept("502", 200_000_000),
      hostAccept("201", 0),
    ];
    const out = await react(ctxFor("302", { history }), own);
    expect(out.some((i) => i.kind === "escrow" || i.kind === "needs-human")).toBe(false);
  });
});

/**
 * What a person types into the form has to bind, or the form is decoration.
 *
 * §4.2 already puts `budget` in the REQUEST body, so the limit the host agent
 * enforces is the lower of the owner's standing budget and the budget published
 * for this night. It is read back off the host's own REQUEST rather than held in
 * memory, which is what makes it survive a restart and what lets a neighbour
 * replaying the topic compute the same number.
 */
describe("the budget asked for binds the host", () => {
  /** The host, with every neighbour's quote already in. */
  const quoted = (budget?: number) => {
    const req = { ...request, body: { ...request.body, ...(budget === undefined ? {} : { budget }) } };
    const rows = [row(req)];
    for (const label of ["402", "301", "502", "201"])
      rows.push(
        row({
          v: 1,
          type: "QUOTE",
          dealId: DEAL,
          from: n(label),
          to: n("302"),
          ts,
          body: { price: 40_000_000, currency: "USDC", reason: "late" },
        }),
      );
    return { rows, last: signed(rows[rows.length - 1] ? JSON.parse(rows[rows.length - 1]!.raw) : req) };
  };

  it("commits when the quotes fit inside the night's budget", async () => {
    const { rows, last } = quoted(200_000_000);
    const out = await react(ctxFor("302", { history: () => rows }), last);
    // Four quotes at 40 each is 160, inside both the 200 asked for and the cap.
    expect(publishes(out).filter((m) => m.type === "ACCEPT")).toHaveLength(4);
  });

  /** Everything this host has committed to pay, across accepts and counters. */
  const committed = (out: Intent[]): number =>
    publishes(out)
      .filter((m) => m.type === "ACCEPT" || m.type === "COUNTER")
      .reduce((sum, m) => sum + ((m.body as { price?: number }).price ?? 0), 0);

  it("negotiates down rather than silently overspending", async () => {
    const { rows, last } = quoted(100_000_000);
    const out = await react(ctxFor("302", { history: () => rows }), last);
    // 160 was quoted and only 100 was asked for, so it must not commit 160 —
    // either it counters its way under the limit or it commits nothing at all.
    expect(committed(out)).toBeLessThanOrEqual(100_000_000);
  });

  it("still obeys the owner's standing budget when the night asks for more", async () => {
    const { rows, last } = quoted(900_000_000);
    const tight = { ...ctxFor("302").config, budget: 100_000_000, cap: 100_000_000 };
    const out = await react(ctxFor("302", { history: () => rows, config: tight }), last);
    expect(committed(out)).toBeLessThanOrEqual(100_000_000);
  });

  it("falls back to the owner's budget when the request names none", async () => {
    const { rows, last } = quoted();
    const out = await react(ctxFor("302", { history: () => rows }), last);
    expect(publishes(out).filter((m) => m.type === "ACCEPT")).toHaveLength(4);
  });
});
