import { beforeEach, describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { canonical, messageId, sign, type Unsigned } from "@hush/protocol";
import type { BusMessage } from "@hush/hedera";
import { createBus } from "./index.js";
import { openStore, type Store } from "../store/index.js";

const B = "hush-skyline.eth";
const keys = {
  "302": generatePrivateKey(),
  "402": generatePrivateKey(),
} as const;
const agents = Object.fromEntries(
  Object.entries(keys).map(([flat, pk]) => [`${flat}.${B}`, privateKeyToAccount(pk).address]),
);

const NOW = Date.parse("2026-12-05T16:30:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
/** Mirror-node consensus timestamps are "<seconds>.<nanos>". */
const consensus = (ms: number) => `${Math.floor(ms / 1000)}.${String((ms % 1000) * 1e6).padStart(9, "0")}`;

const request = (dealId = "deal-1"): Unsigned =>
  ({
    v: 1,
    type: "REQUEST",
    dealId,
    from: `302.${B}`,
    ts: iso(NOW),
    body: { start: iso(NOW + 3_600_000), end: iso(NOW + 7_200_000), maxDb: 85, kind: "party" },
  }) as Unsigned;

const quoteTo = (to: string): Unsigned =>
  ({
    v: 1,
    type: "QUOTE",
    dealId: "deal-1",
    from: `402.${B}`,
    to,
    ts: iso(NOW),
    body: { price: 150_000_000, currency: "USDC", reason: "early start tomorrow" },
  }) as Unsigned;

/** A fake topic: the same page shape `@hush/hedera`'s `fetchMessages` returns. */
function topic() {
  const msgs: BusMessage[] = [];
  const sinceCalls: number[] = [];
  return {
    msgs,
    sinceCalls,
    put(contents: string, atMs = NOW): BusMessage {
      const m = { sequenceNumber: msgs.length + 1, consensusTimestamp: consensus(atMs), contents };
      msgs.push(m);
      return m;
    },
    fetch(since: number): Promise<BusMessage[]> {
      sinceCalls.push(since);
      return Promise.resolve(msgs.filter((m) => m.sequenceNumber > since));
    },
  };
}

function bus(store: Store, t: ReturnType<typeof topic>, as?: string) {
  return createBus({
    topicId: "0.0.11733955",
    store,
    ...(as === undefined ? {} : { as }),
    agentOf: (name) => Promise.resolve(agents[name] ?? null),
    fetch: (since) => t.fetch(since),
    submit: (payload) =>
      Promise.resolve({ transactionId: `0.0.1@1.0`, sequenceNumber: t.put(payload).sequenceNumber }),
    now: () => NOW,
    log: () => {},
  });
}

describe("bus.poll — verify and drop", () => {
  let store: Store;
  let t: ReturnType<typeof topic>;
  beforeEach(() => {
    store = openStore();
    t = topic();
  });

  it("accepts a well-signed message and derives the deal", async () => {
    t.put(canonical(await sign(request(), keys["302"])));
    const res = await bus(store, t).poll();
    expect(res.drops).toEqual({});
    expect(res.accepted.map((m) => m.type)).toEqual(["REQUEST"]);
    expect(store.deal("deal-1")).toMatchObject({ host: `302.${B}`, status: "open", max_db: 85 });
    expect(store.lastSeq()).toBe(1);
    // The exact topic bytes are kept so a replay can re-verify the signature.
    expect(store.messages()[0]?.raw).toBe(t.msgs[0]?.contents);
  });

  it("drops a message signed by the wrong key — reason, counter and evidence", async () => {
    const forged = await sign({ ...request(), from: `402.${B}` } as Unsigned, keys["302"]);
    t.put(canonical(forged));
    const res = await bus(store, t).poll();
    expect(res.accepted).toEqual([]);
    expect(res.drops).toEqual({ signature: 1 });
    expect(store.dropCounts()).toEqual({ signature: 1 });
    const [row] = store.dropped();
    expect(row?.drop_reason).toContain("signature:");
    expect(row?.raw).toBe(canonical(forged)); // the dropped bytes survive
    expect(store.messages()).toEqual([]);
  });

  it("drops an unknown sender without trusting its own claim", async () => {
    t.put(canonical(await sign({ ...request(), from: `999.evil.eth` } as Unsigned, keys["302"])));
    expect((await bus(store, t).poll()).drops).toEqual({ "unknown-sender": 1 });
  });

  it("drops junk payloads and payloads with no `from`", async () => {
    t.put("not json at all");
    t.put('{"type":"REQUEST"}');
    expect((await bus(store, t).poll()).drops).toEqual({ schema: 2 });
  });

  it("drops a tampered body even though the envelope parses", async () => {
    const signed = await sign(request(), keys["302"]);
    t.put(canonical({ ...signed, body: { ...signed.body, maxDb: 120 } }));
    expect((await bus(store, t).poll()).drops).toEqual({ signature: 1 });
  });

  it("drops a stale message: a valid old one resubmitted later", async () => {
    // Same signed bytes, consensus timestamp 10 minutes after the signed ts.
    t.put(canonical(await sign(request(), keys["302"])), NOW + 10 * 60_000);
    expect((await bus(store, t).poll()).drops).toEqual({ freshness: 1 });
  });

  it("drops a directed message addressed to another flat", async () => {
    t.put(canonical(await sign(quoteTo(`502.${B}`), keys["402"])));
    t.put(canonical(await sign(quoteTo(`302.${B}`), keys["402"])));
    const res = await bus(store, t, `302.${B}`).poll();
    expect(res.drops).toEqual({ recipient: 1 });
    expect(res.accepted).toHaveLength(1);
  });
});

describe("bus.poll — dedupe on messageId", () => {
  it("drops a verbatim re-submission off the public topic", async () => {
    const store = openStore();
    const t = topic();
    const signed = await sign(request(), keys["302"]);
    t.put(canonical(signed));
    await bus(store, t).poll();

    // Anyone can lift these bytes off the public topic and submit them again;
    // they arrive with a fresh sequence number and a perfectly good signature.
    // Dedupe is on messageId() — keccak of the content — not on `sig`, which is
    // malleable and so could be varied to slip a second copy past the check.
    t.put(canonical(signed));
    const res = await bus(store, t).poll();

    expect(res.accepted).toEqual([]);
    expect(res.drops).toEqual({ duplicate: 1 });
    expect(store.messages()).toHaveLength(1);
    expect(store.dropped()[0]?.drop_reason).toContain(messageId(signed));
  });

  it("does not confuse two distinct deals", async () => {
    const store = openStore();
    const t = topic();
    t.put(canonical(await sign(request("deal-1"), keys["302"])));
    t.put(canonical(await sign(request("deal-2"), keys["302"])));
    const res = await bus(store, t).poll();
    expect(res.accepted).toHaveLength(2);
    expect(res.drops).toEqual({});
  });
});

describe("bus.poll — resume from the last sequence number", () => {
  it("asks for 0 from a cold cache, then only for what it has not seen", async () => {
    const store = openStore();
    const t = topic();
    t.put(canonical(await sign(request(), keys["302"])));
    await bus(store, t).poll();
    // seq 2 is junk: it must still move the cursor, or every poll re-drops it.
    t.put("junk");
    t.put(canonical(await sign(request("deal-2"), keys["302"])));
    const b = bus(store, t);
    await b.poll();
    expect(store.lastSeq()).toBe(3);
    const res = await b.poll();
    expect(res.accepted).toEqual([]);
    expect(res.drops).toEqual({});
    // gt:0 is a 400 at the mirror node, so a cold cache must ask with 0 (= omit).
    expect(t.sinceCalls).toEqual([0, 1, 3]);
  });

  it("rebuild() replays the topic from sequence 1 onto the same state", async () => {
    const store = openStore();
    const t = topic();
    t.put(canonical(await sign(request(), keys["302"])));
    t.put("junk");
    t.put(canonical(await sign(quoteTo(`302.${B}`), keys["402"])));
    const b = bus(store, t);
    await b.poll();
    const before = { msgs: store.messages(), deal: store.deal("deal-1"), drops: store.dropCounts() };

    const res = await b.rebuild();
    expect(res.accepted).toHaveLength(2);
    expect(store.messages()).toEqual(before.msgs);
    expect(store.deal("deal-1")).toEqual(before.deal);
    expect(store.dropCounts()).toEqual(before.drops);
  });
});

describe("bus.publish", () => {
  it("signs, submits and keeps the tx receipt with a HashScan link", async () => {
    const store = openStore();
    const t = topic();
    const b = bus(store, t);
    const out = await b.publish(request(), keys["302"]);
    expect(out.hashscan).toBe("https://hashscan.io/testnet/transaction/0.0.1@1.0");
    expect(out.id).toBe(messageId(request()));
    // Publishing must not pre-empt the cursor: the message is still ingested
    // from the mirror node, which is what proves the round trip.
    expect(store.lastSeq()).toBe(0);
    expect((await b.poll()).accepted).toHaveLength(1);
  });

  it("refuses to sign a message the schema rejects", async () => {
    const store = openStore();
    const bad = { ...request(), body: { ...request().body, end: iso(NOW) } } as Unsigned;
    await expect(bus(store, topic()).publish(bad, keys["302"])).rejects.toThrow();
  });
});

describe("store derivation", () => {
  it("records a READING as evidence keyed by its messageId", async () => {
    const store = openStore();
    const t = topic();
    const reading: Unsigned = {
      v: 1,
      type: "READING",
      dealId: "deal-1",
      from: `402.${B}`,
      ts: iso(NOW),
      body: {
        windowStart: iso(NOW),
        windowEnd: iso(NOW + 30_000),
        avgDb: 72.5,
        maxDb: 91,
        n: 30,
        hash: `0x${"ab".repeat(32)}`,
      },
    } as Unsigned;
    const signed = await sign(reading, keys["402"]);
    t.put(canonical(signed));
    await bus(store, t).poll();
    expect(store.readings("deal-1")).toEqual([
      {
        id: messageId(signed),
        deal_id: "deal-1",
        flat: `402.${B}`,
        window_start: iso(NOW),
        window_end: iso(NOW + 30_000),
        avg_db: 72.5,
        max_db: 91,
        n: 30,
        hash: `0x${"ab".repeat(32)}`,
      },
    ]);
  });

  it("walks the deal status through escrow, violation and settlement", async () => {
    const store = openStore();
    const t = topic();
    const base = { v: 1, dealId: "deal-1", from: `302.${B}`, ts: iso(NOW) };
    t.put(canonical(await sign(request(), keys["302"])));
    t.put(
      canonical(
        await sign(
          { ...base, type: "ESCROWED", body: { escrowAccount: "0.0.9", amount: 500, bond: 250, scheduleId: "0.0.42" } } as Unsigned,
          keys["302"],
        ),
      ),
    );
    await bus(store, t).poll();
    expect(store.deal("deal-1")?.status).toBe("escrowed");

    t.put(
      canonical(
        await sign({ ...base, type: "VIOLATION", body: { rule: "past-end", evidence: ["0xaa"], penalty: 250 } } as Unsigned, keys["302"]),
      ),
    );
    await bus(store, t).poll();
    expect(store.deal("deal-1")?.status).toBe("violated");

    t.put(
      canonical(
        await sign(
          {
            ...base,
            type: "SETTLED",
            body: { payouts: [{ to: `402.${B}`, amount: 500, chain: "hedera", token: "hUSDC", tx: "0.0.1@1" }], refund: 0 },
          } as Unsigned,
          keys["302"],
        ),
      ),
    );
    await bus(store, t).poll();
    expect(store.deal("deal-1")?.status).toBe("settled");
  });
});

describe("authority — a valid signature is not permission", () => {
  let store: Store;
  let t: ReturnType<typeof topic>;
  beforeEach(() => {
    store = openStore();
    t = topic();
  });

  it("refuses a state transition posted by a flat that is not the deal's host", async () => {
    t.put(canonical(await sign(request(), keys["302"])));
    // 402 is a real neighbour and signs correctly — it just has no authority here.
    const settled = {
      v: 1,
      type: "SETTLED",
      dealId: "deal-1",
      from: `402.${B}`,
      ts: iso(NOW),
      body: {
        payouts: [{ to: `402.${B}`, amount: 999_000_000, chain: "hedera", token: "hUSDC", tx: "0.0.1@1.2" }],
        refund: 0,
      },
    } as Unsigned;
    t.put(canonical(await sign(settled, keys["402"])));

    const res = await bus(store, t).poll();
    expect(res.accepted.map((m) => m.type)).toEqual(["REQUEST"]);
    expect(res.drops).toEqual({ authorisation: 1 });
    expect(store.deal("deal-1")?.status).toBe("open");
  });

  it("refuses a second REQUEST that would rewrite another host's terms", async () => {
    t.put(canonical(await sign(request(), keys["302"])));
    const hijack = {
      ...request(),
      from: `402.${B}`,
      body: { start: iso(NOW + 3_600_000), end: iso(NOW + 36_000_000), maxDb: 120, kind: "party" },
    } as Unsigned;
    t.put(canonical(await sign(hijack, keys["402"])));

    const res = await bus(store, t).poll();
    expect(res.drops).toEqual({ authorisation: 1 });
    expect(store.deal("deal-1")).toMatchObject({ host: `302.${B}`, max_db: 85 });
  });

  it("refuses a SETTLED for a deal that was never escrowed", async () => {
    t.put(canonical(await sign(request(), keys["302"])));
    const settled = {
      v: 1,
      type: "SETTLED",
      dealId: "deal-1",
      from: `302.${B}`,
      ts: iso(NOW),
      body: { payouts: [{ to: `402.${B}`, amount: 1_000, chain: "hedera", token: "hUSDC", tx: "0.0.1@1.2" }], refund: 0 },
    } as Unsigned;
    t.put(canonical(await sign(settled, keys["302"])));
    const res = await bus(store, t).poll();
    expect(res.drops).toEqual({ authorisation: 1 });
    expect(store.deal("deal-1")?.status).toBe("open");
  });

  it("refuses to re-settle a deal that is already settled", async () => {
    t.put(canonical(await sign(request(), keys["302"])));
    const escrowed = {
      v: 1,
      type: "ESCROWED",
      dealId: "deal-1",
      from: `302.${B}`,
      ts: iso(NOW),
      body: { escrowAccount: "0.0.9", amount: 100_000_000, bond: 50_000_000, scheduleId: "0.0.10" },
    } as Unsigned;
    t.put(canonical(await sign(escrowed, keys["302"])));
    const settled = {
      v: 1,
      type: "SETTLED",
      dealId: "deal-1",
      from: `302.${B}`,
      ts: iso(NOW),
      body: { payouts: [{ to: `402.${B}`, amount: 1_000, chain: "hedera", token: "hUSDC", tx: "0.0.1@1.2" }], refund: 0 },
    } as Unsigned;
    t.put(canonical(await sign(settled, keys["302"])));
    const first = await bus(store, t).poll();
    expect(first.drops).toEqual({});
    expect(store.deal("deal-1")?.status).toBe("settled");

    // A different SETTLED for the same deal, from the host, must not reopen it.
    const again = { ...settled, ts: iso(NOW + 1_000) } as Unsigned;
    t.put(canonical(await sign(again, keys["302"])), NOW + 1_000);
    const second = await bus(store, t).poll();
    expect(second.drops).toEqual({ authorisation: 1 });
    expect(store.deal("deal-1")?.status).toBe("settled");
  });
});

describe("agent-address cache", () => {
  it("re-reads ENS when a signature fails, so a rotated agent key is not a permanent rejection", async () => {
    const store = openStore();
    const t = topic();
    const rotated = generatePrivateKey();
    let calls = 0;
    let current = agents[`302.${B}`]!;
    const b = createBus({
      topicId: "0.0.1",
      store,
      agentOf: (name) => {
        calls += 1;
        return Promise.resolve(name === `302.${B}` ? current : (agents[name] ?? null));
      },
      fetch: (since) => t.fetch(since),
      submit: () => Promise.reject(new Error("unused")),
      now: () => NOW,
      log: () => {},
    });

    // Warm the cache with the old address.
    t.put(canonical(await sign(request("deal-a"), keys["302"])));
    expect((await b.poll()).drops).toEqual({});

    // The owner rotates the key; ENS now returns the new address.
    current = privateKeyToAccount(rotated).address;
    t.put(canonical(await sign(request("deal-b"), rotated)));
    const res = await b.poll();
    expect(res.drops).toEqual({});
    expect(res.accepted.map((m) => m.dealId)).toEqual(["deal-b"]);
    expect(calls).toBeGreaterThan(1); // it really went back to ENS
  });

  it("does not cache a failed lookup, so one flaky read is not a lasting ban", async () => {
    const store = openStore();
    const t = topic();
    let fail = true;
    const b = createBus({
      topicId: "0.0.1",
      store,
      agentOf: (name) => (fail ? Promise.reject(new Error("rpc down")) : Promise.resolve(agents[name] ?? null)),
      fetch: (since) => t.fetch(since),
      submit: () => Promise.reject(new Error("unused")),
      now: () => NOW,
      log: () => {},
    });

    t.put(canonical(await sign(request("deal-a"), keys["302"])));
    expect((await b.poll()).drops).toEqual({ "unknown-sender": 1 });

    fail = false;
    t.put(canonical(await sign(request("deal-b"), keys["302"])));
    expect((await b.poll()).drops).toEqual({});
  });
});

describe("party status comes from the host, not the claimant", () => {
  it("lets a neighbour the host accepted report a violation", async () => {
    const store = openStore();
    const t = topic();
    t.put(canonical(await sign(request(), keys["302"])));
    const hostAccept = {
      v: 1, type: "ACCEPT", dealId: "deal-1", from: `302.${B}`, to: `402.${B}`, ts: iso(NOW),
      body: { price: 150_000_000, terms: { maxDb: 85 } },
    } as Unsigned;
    t.put(canonical(await sign(hostAccept, keys["302"])));
    const escrowed = {
      v: 1, type: "ESCROWED", dealId: "deal-1", from: `302.${B}`, ts: iso(NOW),
      body: { escrowAccount: "0.0.9", amount: 150_000_000, bond: 75_000_000, scheduleId: "0.0.10" },
    } as Unsigned;
    t.put(canonical(await sign(escrowed, keys["302"])));
    const violation = {
      v: 1, type: "VIOLATION", dealId: "deal-1", from: `402.${B}`, ts: iso(NOW),
      body: { rule: "past-end", evidence: ["0xabc"], penalty: 75_000_000 },
    } as Unsigned;
    t.put(canonical(await sign(violation, keys["402"])));

    const res = await bus(store, t).poll();
    expect(res.drops).toEqual({});
    expect(store.deal("deal-1")?.status).toBe("violated");
  });

  it("refuses a violation from a flat that only quoted itself in", async () => {
    const store = openStore();
    const t = topic();
    t.put(canonical(await sign(request(), keys["302"])));
    // 402 quotes, uninvited; the host never answers it.
    t.put(canonical(await sign(quoteTo(`302.${B}`), keys["402"])));
    const escrowed = {
      v: 1, type: "ESCROWED", dealId: "deal-1", from: `302.${B}`, ts: iso(NOW),
      body: { escrowAccount: "0.0.9", amount: 150_000_000, bond: 75_000_000, scheduleId: "0.0.10" },
    } as Unsigned;
    t.put(canonical(await sign(escrowed, keys["302"])));
    const violation = {
      v: 1, type: "VIOLATION", dealId: "deal-1", from: `402.${B}`, ts: iso(NOW),
      body: { rule: "past-end", evidence: ["0xabc"], penalty: 75_000_000 },
    } as Unsigned;
    t.put(canonical(await sign(violation, keys["402"])));

    const res = await bus(store, t).poll();
    expect(res.drops).toEqual({ authorisation: 1 });
    expect(store.deal("deal-1")?.status).toBe("escrowed");
  });
});
