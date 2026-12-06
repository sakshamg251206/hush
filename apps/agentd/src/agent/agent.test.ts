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

  /**
   * hush-1796478689785 on the live topic: 201 and 402 quoted, 302 and 502
   * declined, 502 answered last, and the host never replied to anybody. A
   * decline is an answer; it has to be able to complete the round.
   */
  it("plans when the last neighbour to answer declines", async () => {
    const decline = signed({ v: 1, type: "DECLINE", dealId: DEAL, from: n("502"), to: n("302"), ts, body: { reason: "no" } });
    const history = (): MessageRow[] => [
      row(request),
      quote("402", 150_000_000),
      quote("201", 0),
      row({ v: 1, type: "DECLINE", dealId: DEAL, from: n("301"), to: n("302"), ts, body: { reason: "no" } }),
      row(decline),
    ];
    const msgs = publishes(await react(ctxFor("302", { history }), decline));
    expect(msgs.length).toBeGreaterThan(0);
    // The two flats that declined are not party to the deal and are not answered.
    const addressed = new Set(msgs.map((m) => (m as { to?: string }).to));
    expect(addressed).toEqual(new Set([n("402"), n("201")]));
  });

  it("a neighbour that is not the host still only notes a decline", async () => {
    const decline = signed({ v: 1, type: "DECLINE", dealId: DEAL, from: n("502"), to: n("402"), ts, body: { reason: "no" } });
    const out = await react(ctxFor("402", { history: () => [row(request), row(decline)] }), decline);
    expect(publishes(out)).toEqual([]);
    expect(out.every((i) => i.kind === "note")).toBe(true);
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

  it("says so on the topic when it gives up, instead of leaving everyone waiting", async () => {
    // 1,200 + 100 + 0 + 0 against a 300 budget. Countering every flat to its
    // floor cannot save it, so the host walks away — and the four flats that
    // answered learn that from the log, not from a line in one process's
    // stdout. This is the deal that sat open forever on the live topic.
    // A budget of 1 that not even every flat's published floor can fit under,
    // so countering cannot rescue it either.
    const broke = { ...request, body: { ...request.body, budget: 1 } };
    const history = (): MessageRow[] => [
      row(broke),
      quote("502", 1_200_000_000),
      quote("201", 100_000_000),
      quote("301", 0),
      quote("402", 0),
    ];
    const out = await react(ctxFor("302", { history }), incoming);
    const msgs = publishes(out);
    expect(msgs.length).toBeGreaterThan(0);
    expect(msgs.every((m) => m.type === "DECLINE")).toBe(true);
    expect(new Set(msgs.map((m) => (m as { to?: string }).to))).toEqual(
      new Set([n("502"), n("201"), n("301"), n("402")]),
    );
    expect(msgs.every((m) => /budget/i.test((m.body as { reason: string }).reason))).toBe(true);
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

/**
 * The tail of a deal: the part that used to exist only in the demo script.
 *
 * Everything here is a decision over rows from the public log, so the verdict a
 * neighbour reaches, the verdict the host re-derives, and the verdict a judge
 * replaying the topic reaches are the same verdict by construction.
 */
describe("a funded deal reaching its end", () => {
  const END = "2026-12-06T01:00:00.000Z";
  const endMs = Date.parse(END);

  /** The log of a deal that was quoted, accepted by the host, and funded. */
  const funded = (): MessageRow[] => {
    const rows = [row(request)];
    for (const label of ["402", "301"]) {
      rows.push(
        row({ v: 1, type: "QUOTE", dealId: DEAL, from: n(label), to: n("302"), ts, body: { price: 40_000_000, currency: "USDC", reason: "late" } }),
      );
      rows.push(
        row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n("302"), to: n(label), ts, body: { price: 40_000_000, terms: { endBy: END } } }),
      );
    }
    rows.push(
      row({
        v: 1,
        type: "ESCROWED",
        dealId: DEAL,
        from: n("302"),
        ts,
        body: { escrowAccount: "0.0.900", amount: 80_000_000, bond: 40_000_000, scheduleId: "0.0.901" },
      }),
    );
    return rows;
  };

  /** `n` consecutive 30s windows after the agreed end, from one flat, all loud. */
  const loud = (flat: string, count: number, db = 78): MessageRow[] =>
    Array.from({ length: count }, (_, i) =>
      row({
        v: 1,
        type: "READING",
        dealId: DEAL,
        from: flat,
        // A meter signs what it just heard, so the message is written at the
        // end of the window it describes. Readings dated hours apart from their
        // own windows are filtered out as invented, which is the point.
        ts: new Date(endMs + (i + 1) * 30_000).toISOString(),
        body: {
          windowStart: new Date(endMs + i * 30_000).toISOString(),
          windowEnd: new Date(endMs + (i + 1) * 30_000).toISOString(),
          avgDb: db - 2,
          maxDb: db,
          n: 30,
          hash: `0x${"1".repeat(64)}`,
        },
      }),
    );

  const last = (rows: MessageRow[]): Message => signed(JSON.parse(rows[rows.length - 1]!.raw) as Unsigned);

  it("a kept-awake neighbour reports the violation its own meter proves", async () => {
    const rows = [...funded(), ...loud(n("402"), 3)];
    const out = await react(ctxFor("402", { history: () => rows }), last(rows));
    const [msg] = publishes(out);
    expect(msg?.type).toBe("VIOLATION");
    expect((msg?.body as { evidence: string[] }).evidence).toHaveLength(3);
    // The penalty named is the bond that is actually in escrow, from ESCROWED.
    expect((msg?.body as { penalty: number }).penalty).toBe(40_000_000);
  });

  it("does not report a night that stayed inside the agreed terms", async () => {
    const rows = funded();
    rows.push(
      ...Array.from({ length: 6 }, (_, i) =>
        row({
          v: 1,
          type: "READING",
          dealId: DEAL,
          from: n("402"),
          ts: new Date(endMs - (5 - i) * 30_000).toISOString(),
          body: {
            windowStart: new Date(endMs - (6 - i) * 30_000).toISOString(),
            windowEnd: new Date(endMs - (5 - i) * 30_000).toISOString(),
            avgDb: 60,
            maxDb: 70,
            n: 30,
            hash: `0x${"2".repeat(64)}`,
          },
        }),
      ),
    );
    expect(publishes(await react(ctxFor("402", { history: () => rows }), last(rows)))).toHaveLength(0);
  });

  /**
   * The host reporting its own offence is the one version nobody would believe,
   * and a bystander is not a witness.
   */
  it("neither the host nor a flat outside the deal reports it", async () => {
    const rows = [...funded(), ...loud(n("402"), 3)];
    expect(publishes(await react(ctxFor("302", { history: () => rows }), last(rows)))).toHaveLength(0);
    expect(publishes(await react(ctxFor("502", { history: () => rows }), last(rows)))).toHaveLength(0);
  });

  /**
   * hush-1796502437673 on the live topic: the host countered 402 down to its
   * floor, 402 accepted, 402 was paid 225 hUSDC — and 402 was not party to the
   * deal as far as the evidence rule was concerned. It could not report a
   * breach of the night it had just been paid for, its meter was not evidence,
   * and it never wrote its own reputation.
   */
  const counteredIn = (label: string): MessageRow[] => [
    row({ v: 1, type: "QUOTE", dealId: DEAL, from: n(label), to: n("302"), ts, body: { price: 90_000_000, currency: "USDC", reason: "late" } }),
    row({ v: 1, type: "COUNTER", dealId: DEAL, from: n("302"), to: n(label), ts, body: { price: 40_000_000 } }),
    row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n(label), to: n("302"), ts, body: { price: 40_000_000, terms: { endBy: END } } }),
  ];

  it("a flat that accepted the host's counter is a witness to its own night", async () => {
    const rows = [row(request), ...counteredIn("502"), ...loud(n("502"), 3)];
    rows.splice(4, 0, row({ v: 1, type: "ESCROWED", dealId: DEAL, from: n("302"), ts, body: { escrowAccount: "0.0.900", amount: 40_000_000, bond: 20_000_000, scheduleId: "0.0.901" } }));
    const msgs = publishes(await react(ctxFor("502", { history: () => rows }), last(rows)));
    expect(msgs[0]?.type).toBe("VIOLATION");
  });

  it("and writes its own reputation when the books close", async () => {
    const rows = [row(request), ...counteredIn("502")];
    rows.push(row({ v: 1, type: "SETTLED", dealId: DEAL, from: n("302"), ts, body: { payouts: [{ to: n("502"), amount: 40_000_000, chain: "hedera", token: "hUSDC", tx: "0.0.901" }], refund: 0 } }));
    const out = await react(ctxFor("502", { history: () => rows }), last(rows));
    expect(out.find((i) => i.kind === "rep")).toMatchObject({ kept: true });
  });

  /**
   * A neighbour's ACCEPT carries `terms.endBy`, and the latest end wins. If
   * membership and terms were read from the same pile of ACCEPTs, one flat
   * could set the end of the night to next week and the past-end rule could
   * never fire again.
   */
  it("a neighbour cannot set the end of the night in its own acceptance", async () => {
    const rows = [
      row(request),
      row({ v: 1, type: "QUOTE", dealId: DEAL, from: n("502"), to: n("302"), ts, body: { price: 90_000_000, currency: "USDC", reason: "late" } }),
      row({ v: 1, type: "COUNTER", dealId: DEAL, from: n("302"), to: n("502"), ts, body: { price: 40_000_000 } }),
      // Agreed window ends at END; 502 claims it ends a week later.
      row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n("502"), to: n("302"), ts, body: { price: 40_000_000, terms: { endBy: new Date(endMs + 7 * 86_400_000).toISOString() } } }),
      row({ v: 1, type: "ESCROWED", dealId: DEAL, from: n("302"), ts, body: { escrowAccount: "0.0.900", amount: 40_000_000, bond: 20_000_000, scheduleId: "0.0.901" } }),
      // Quiet enough during the window, but still going after the agreed end.
      ...loud(n("502"), 3),
    ];
    const msgs = publishes(await react(ctxFor("502", { history: () => rows }), last(rows)));
    expect(msgs[0]?.type).toBe("VIOLATION");
  });

  it("an acceptance at a price the host never offered is not an acceptance", async () => {
    const rows = [
      row(request),
      row({ v: 1, type: "QUOTE", dealId: DEAL, from: n("502"), to: n("302"), ts, body: { price: 90_000_000, currency: "USDC", reason: "late" } }),
      row({ v: 1, type: "COUNTER", dealId: DEAL, from: n("302"), to: n("502"), ts, body: { price: 40_000_000 } }),
      row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n("502"), to: n("302"), ts, body: { price: 85_000_000, terms: { endBy: END } } }),
      row({ v: 1, type: "ESCROWED", dealId: DEAL, from: n("302"), ts, body: { escrowAccount: "0.0.900", amount: 40_000_000, bond: 20_000_000, scheduleId: "0.0.901" } }),
      ...loud(n("502"), 3),
    ];
    expect(publishes(await react(ctxFor("502", { history: () => rows }), last(rows)))).toHaveLength(0);
  });

  it("a flat the host only countered, with no reply, is still not party to it", async () => {
    const rows = [row(request), ...counteredIn("502").slice(0, 2), ...loud(n("502"), 3)];
    expect(publishes(await react(ctxFor("502", { history: () => rows }), last(rows)))).toHaveLength(0);
  });

  it("will not report before the money is held", async () => {
    const rows = funded().filter((r) => r.type !== "ESCROWED");
    rows.push(...loud(n("402"), 3));
    expect(publishes(await react(ctxFor("402", { history: () => rows }), last(rows)))).toHaveLength(0);
  });

  it("the host re-splits the bond when the log supports the claim", async () => {
    const rows = [...funded(), ...loud(n("402"), 3)];
    const claim = row({
      v: 1,
      type: "VIOLATION",
      dealId: DEAL,
      from: n("402"),
      ts,
      body: { rule: "past-end", evidence: [rows[rows.length - 1]!.id as string], penalty: 40_000_000 },
    });
    rows.push(claim);
    const out = await react(ctxFor("302", { history: () => rows }), last(rows));
    expect(out.map((i) => i.kind)).toContain("recompute");
  });

  /**
   * A neighbour who could make the host forfeit a bond by *asserting* a
   * violation would be a neighbour worth bribing. The host re-derives the
   * verdict from the readings rather than trusting the message.
   */
  it("refuses a violation the readings do not support", async () => {
    const rows = funded();
    rows.push(
      row({
        v: 1,
        type: "VIOLATION",
        dealId: DEAL,
        from: n("402"),
        ts,
        body: { rule: "past-end", evidence: ["0xmade-up"], penalty: 40_000_000 },
      }),
    );
    const out = await react(ctxFor("302", { history: () => rows }), last(rows));
    expect(out.map((i) => i.kind)).not.toContain("recompute");
    expect(out.map((i) => (i.kind === "note" ? i.line : ""))).toContainEqual(expect.stringMatching(/do not support/));
  });

  it("every party writes its own reputation once the deal is settled", async () => {
    const rows = [...funded(), ...loud(n("402"), 3)];
    rows.push(
      row({
        v: 1,
        type: "VIOLATION",
        dealId: DEAL,
        from: n("402"),
        ts: new Date(endMs + 120_000).toISOString(),
        body: { rule: "past-end", evidence: [rows[rows.length - 1]!.id as string], penalty: 40_000_000 },
      }),
    );
    rows.push(
      row({
        v: 1,
        type: "SETTLED",
        dealId: DEAL,
        from: n("302"),
        ts,
        body: { payouts: [{ to: n("402"), amount: 60_000_000, chain: "hedera", token: "hUSDC", tx: "0.0.901" }], refund: 0 },
      }),
    );
    const host = await react(ctxFor("302", { history: () => rows }), last(rows));
    const neighbour = await react(ctxFor("402", { history: () => rows }), last(rows));
    // The host broke it, so the host's own record says so; the neighbour kept
    // its side of a deal it did not host.
    expect(host.find((i) => i.kind === "rep")).toMatchObject({ kept: false });
    expect(neighbour.find((i) => i.kind === "rep")).toMatchObject({ kept: true });
    // A flat that was not part of the deal writes nothing.
    expect(await react(ctxFor("502", { history: () => rows }), last(rows))).toHaveLength(0);
  });

  /**
   * A host that shortened the window bought a short night and must be measured
   * against the one it bought, not the one it first asked for.
   */
  it("judges the night against the agreed end, not the requested one", async () => {
    const shortened = "2026-12-06T00:00:00.000Z";
    const rows = [row(request)];
    rows.push(row({ v: 1, type: "QUOTE", dealId: DEAL, from: n("402"), to: n("302"), ts, body: { price: 40_000_000, currency: "USDC", reason: "late" } }));
    rows.push(row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n("302"), to: n("402"), ts, body: { price: 40_000_000, terms: { endBy: shortened } } }));
    rows.push(
      row({ v: 1, type: "ESCROWED", dealId: DEAL, from: n("302"), ts, body: { escrowAccount: "0.0.900", amount: 40_000_000, bond: 20_000_000, scheduleId: "0.0.901" } }),
    );
    // Loud from midnight — fine against the requested 01:00, a violation
    // against the 00:00 the host actually agreed to.
    const shortEnd = Date.parse(shortened);
    for (let i = 0; i < 3; i += 1)
      rows.push(
        row({
          v: 1,
          type: "READING",
          dealId: DEAL,
          from: n("402"),
          ts: new Date(shortEnd + (i + 1) * 30_000).toISOString(),
          body: {
            windowStart: new Date(shortEnd + i * 30_000).toISOString(),
            windowEnd: new Date(shortEnd + (i + 1) * 30_000).toISOString(),
            avgDb: 74,
            maxDb: 76,
            n: 30,
            hash: `0x${"3".repeat(64)}`,
          },
        }),
      );
    const out = await react(ctxFor("402", { history: () => rows }), last(rows));
    expect(publishes(out)[0]?.type).toBe("VIOLATION");
  });
});

/**
 * Evidence has to have been possible. A READING's envelope `ts` is checked
 * against consensus time by the protocol, but `windowStart` is a number in the
 * body — so a flat with its own key can sign a reading now that claims to
 * describe three in the morning, and have a host forfeit a bond for a window
 * that never happened.
 */
describe("invented evidence is not evidence", () => {
  it("ignores a window that starts after the message reporting it was written", async () => {
    const END = "2026-12-06T01:00:00.000Z";
    const rows = [row(request)];
    rows.push(row({ v: 1, type: "QUOTE", dealId: DEAL, from: n("402"), to: n("302"), ts, body: { price: 40_000_000, currency: "USDC", reason: "late" } }));
    rows.push(row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n("302"), to: n("402"), ts, body: { price: 40_000_000, terms: { endBy: END } } }));
    rows.push(row({ v: 1, type: "ESCROWED", dealId: DEAL, from: n("302"), ts, body: { escrowAccount: "0.0.900", amount: 40_000_000, bond: 20_000_000, scheduleId: "0.0.901" } }));
    // Signed at 18:00, describing windows at 01:00 the next morning.
    const endMs = Date.parse(END);
    for (let i = 0; i < 4; i += 1)
      rows.push(
        row({
          v: 1,
          type: "READING",
          dealId: DEAL,
          from: n("402"),
          ts,
          body: {
            windowStart: new Date(endMs + i * 30_000).toISOString(),
            windowEnd: new Date(endMs + (i + 1) * 30_000).toISOString(),
            avgDb: 74,
            maxDb: 78,
            n: 30,
            hash: `0x${"4".repeat(64)}`,
          },
        }),
      );
    const last = signed(JSON.parse(rows[rows.length - 1]!.raw) as Unsigned);
    expect(publishes(await react(ctxFor("402", { history: () => rows }), last))).toHaveLength(0);
  });
});

/**
 * A neighbour who is a party to the deal can get a VIOLATION onto the log. The
 * host already refuses to re-split on one the readings do not support, so
 * treating the message's mere existence as the verdict would let that neighbour
 * blacken the host's public reputation for free — on an accusation the same code
 * declined to act on.
 */
describe("reputation answers to the evidence, not the accusation", () => {
  it("does not record a broken deal on an unsupported claim", async () => {
    const END = "2026-12-06T01:00:00.000Z";
    const rows = [row(request)];
    rows.push(row({ v: 1, type: "QUOTE", dealId: DEAL, from: n("402"), to: n("302"), ts, body: { price: 40_000_000, currency: "USDC", reason: "late" } }));
    rows.push(row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n("302"), to: n("402"), ts, body: { price: 40_000_000, terms: { endBy: END } } }));
    rows.push(row({ v: 1, type: "ESCROWED", dealId: DEAL, from: n("302"), ts, body: { escrowAccount: "0.0.900", amount: 40_000_000, bond: 20_000_000, scheduleId: "0.0.901" } }));
    rows.push(row({ v: 1, type: "VIOLATION", dealId: DEAL, from: n("402"), ts, body: { rule: "past-end", evidence: ["0xinvented"], penalty: 20_000_000 } }));
    rows.push(
      row({
        v: 1,
        type: "SETTLED",
        dealId: DEAL,
        from: n("302"),
        ts,
        body: { payouts: [{ to: n("402"), amount: 40_000_000, chain: "hedera", token: "hUSDC", tx: "0.0.901" }], refund: 20_000_000 },
      }),
    );
    const last = signed(JSON.parse(rows[rows.length - 1]!.raw) as Unsigned);
    expect(await react(ctxFor("302", { history: () => rows }), last)).toContainEqual(
      expect.objectContaining({ kind: "rep", kept: true }),
    );
  });
});

/**
 * Every flat quoting zero is the right answer to a Tuesday afternoon, and the
 * first live run through the new front door did exactly that — then created a
 * Hedera escrow account to hold nothing, which `splitTx` refused as "no payouts
 * and no refund" *after* the account had been paid for.
 */
describe("a night nobody charges for", () => {
  it("is agreed without an escrow", async () => {
    const rows = [row(request)];
    for (const label of ["402", "301"]) {
      rows.push(row({ v: 1, type: "QUOTE", dealId: DEAL, from: n(label), to: n("302"), ts, body: { price: 0, currency: "USDC", reason: "these hours are fine" } }));
      rows.push(row({ v: 1, type: "ACCEPT", dealId: DEAL, from: n("302"), to: n(label), ts, body: { price: 0, terms: { endBy: request.body.end } } }));
    }
    const out = await react(ctxFor("302", { flats: [n("302"), n("402"), n("301")], history: () => rows }), signed(JSON.parse(rows[rows.length - 1]!.raw) as Unsigned));
    expect(out.map((i) => i.kind)).not.toContain("escrow");
    expect(out.map((i) => (i.kind === "note" ? i.line : ""))).toContainEqual(expect.stringMatching(/nothing to escrow/));
  });
});
