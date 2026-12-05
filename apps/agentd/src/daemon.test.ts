import { describe, expect, it, vi } from "vitest";
import { openStore } from "./store/index.js";
import { createDaemon, type Pending } from "./daemon.js";
import type { AgentConfig, Intent } from "./agent/index.js";
import { persona } from "./brain/index.js";

/**
 * Money tests, so none of this touches a chain: the daemon's escrow and publish
 * edges are injected, and what is asserted is how many times they were called.
 */
const B = "hush-skyline.eth";
const config = (label: string): AgentConfig => {
  const p = persona(label);
  return { name: `${label}.${B}`, building: B, profile: p.profile, owner: p.owner, budget: 300_000_000, cap: 250_000_000 };
};

const harness = () => {
  const store = openStore(":memory:");
  type EscrowArgs = { dealId: string; host: string; prices: { flat: string; price: number }[] };
  const escrow = vi.fn(async (_args: EscrowArgs): Promise<void> => {});
  const publish = vi.fn(async () => ({ id: "0x1", transactionId: "t", sequenceNumber: 1, hashscan: "h" }));
  const daemon = createDaemon({
    bus: { publish, poll: vi.fn(), subscribe: vi.fn(), rebuild: vi.fn() } as never,
    store,
    brain: { llm: null },
    building: B,
    agents: [{ config: config("302"), key: `0x${"1".repeat(64)}` }],
    escrow,
    log: () => {},
  });
  return { store, escrow, publish, daemon };
};

describe("one deal is funded once", () => {
  it("an atomic claim lets exactly one caller through", () => {
    const store = openStore(":memory:");
    expect(store.claimEscrow("d1")).toBe(true);
    expect(store.claimEscrow("d1")).toBe(false);
    expect(store.claimEscrow("d2")).toBe(true);
    store.close();
  });

  it("the claim outlives a rebuild, because the money does", () => {
    const store = openStore(":memory:");
    expect(store.claimEscrow("d1")).toBe(true);
    store.noteEscrow("d1", "0.0.99");
    // Replaying the topic must not make a funded deal look unfunded: HCS never
    // saw the transfer if the ESCROWED publish is what crashed.
    store.rebuild();
    expect(store.claimEscrow("d1")).toBe(false);
    expect(store.escrows()[0]?.account).toBe("0.0.99");
    store.close();
  });

  it("releases the claim when nothing was spent", () => {
    const store = openStore(":memory:");
    store.claimEscrow("d1");
    store.releaseEscrow("d1");
    expect(store.claimEscrow("d1")).toBe(true);
    store.close();
  });

  it("will not release a claim once money has moved", () => {
    const store = openStore(":memory:");
    store.claimEscrow("d1");
    store.noteEscrow("d1", "0.0.99");
    store.releaseEscrow("d1");
    expect(store.claimEscrow("d1")).toBe(false);
    store.close();
  });
});

describe("the daemon funding a deal", () => {
  /**
   * The reactor returns an escrow intent whenever it sees the deal is whole, so
   * the daemon is handed the same intent more than once in normal operation —
   * a second ACCEPT in the same poll batch, a redelivered message, an owner
   * approving twice. Only the first may move money.
   */
  const intent = (dealId: string): Intent => ({
    kind: "escrow",
    dealId,
    prices: [{ flat: `402.${B}`, price: 150_000_000 }],
    why: "agreed",
  });

  const feed = (h: ReturnType<typeof harness>, intents: Intent[]): Promise<void> =>
    (h.daemon as unknown as { perform: (a: unknown, i: Intent[]) => Promise<void> }).perform(
      { config: config("302"), key: `0x${"1".repeat(64)}` },
      intents,
    );

  it("funds once when handed the same intent twice", async () => {
    const h = harness();
    await feed(h, [intent("d1"), intent("d1")]);
    expect(h.escrow).toHaveBeenCalledTimes(1);
    h.store.close();
  });

  it("funds once across separate deliveries, as a redelivered message would", async () => {
    const h = harness();
    await feed(h, [intent("d1")]);
    await feed(h, [intent("d1")]);
    expect(h.escrow).toHaveBeenCalledTimes(1);
    h.store.close();
  });

  it("still funds a different deal", async () => {
    const h = harness();
    await feed(h, [intent("d1"), intent("d2")]);
    expect(h.escrow).toHaveBeenCalledTimes(2);
    h.store.close();
  });

  it("lets a deal be retried when funding failed before anything was spent", async () => {
    const h = harness();
    h.escrow.mockImplementationOnce(async ({ dealId }) => {
      // The real callback releases only for failures before any chain call.
      h.store.releaseEscrow(dealId);
      throw new Error("ENS unreachable");
    });
    await expect(feed(h, [intent("d1")])).rejects.toThrow("ENS unreachable");
    await feed(h, [intent("d1")]);
    expect(h.escrow).toHaveBeenCalledTimes(2);
    h.store.close();
  });

  it("does not retry when the money already left", async () => {
    const h = harness();
    h.escrow.mockImplementationOnce(async ({ dealId }) => {
      // A transfer that errored after submission may still have landed, so the
      // real callback does not release. The account id was recorded first.
      h.store.noteEscrow(dealId, "0.0.99");
      throw new Error("transfer timed out");
    });
    await expect(feed(h, [intent("d1")])).rejects.toThrow("transfer timed out");
    await feed(h, [intent("d1")]);
    expect(h.escrow).toHaveBeenCalledTimes(1);
    h.store.close();
  });

  it("refuses to move money at all when no escrow is configured", async () => {
    const store = openStore(":memory:");
    const escrow = vi.fn();
    const daemon = createDaemon({
      bus: { publish: vi.fn(), poll: vi.fn(), subscribe: vi.fn(), rebuild: vi.fn() } as never,
      store,
      brain: { llm: null },
      building: B,
      agents: [{ config: config("302"), key: `0x${"1".repeat(64)}` }],
      log: () => {},
    });
    await (daemon as unknown as { perform: (a: unknown, i: Intent[]) => Promise<void> }).perform(
      { config: config("302"), key: `0x${"1".repeat(64)}` },
      [intent("d1")],
    );
    expect(escrow).not.toHaveBeenCalled();
    // And it did not burn the claim, so a process that can pay still may.
    expect(store.claimEscrow("d1")).toBe(true);
    store.close();
  });
});

/**
 * The front door. Everything here is about what a browser may talk the daemon
 * into: `request()` is the only way a deal begins that does not come off the
 * topic, so it is the one place where a person's typing becomes a signed
 * message, and the rate limit that was written long before anything could reach
 * it finally has something to limit.
 */
describe("a person asks for a night", () => {
  const night = (hoursFromNow: number) => ({
    start: new Date(Date.now() + hoursFromNow * 3_600_000).toISOString(),
    end: new Date(Date.now() + (hoursFromNow + 3) * 3_600_000).toISOString(),
    maxDb: 75,
    kind: "party" as const,
  });

  it("publishes a REQUEST signed by that flat's own agent", async () => {
    const { daemon, publish } = harness();
    const { dealId } = await daemon.request({ flat: `302.${B}`, ...night(2) });
    expect(dealId).toMatch(/^hush-\d+$/);
    expect(publish).toHaveBeenCalledTimes(1);
    const [msg, key] = publish.mock.calls[0] as unknown as [{ type: string; from: string; body: unknown }, string];
    expect(msg.type).toBe("REQUEST");
    expect(msg.from).toBe(`302.${B}`);
    expect(key).toBe(`0x${"1".repeat(64)}`);
  });

  it("refuses to act for a flat this machine runs no agent for", async () => {
    const { daemon, publish } = harness();
    await expect(daemon.request({ flat: `402.${B}`, ...night(2) })).rejects.toThrow(/runs no agent/);
    expect(publish).not.toHaveBeenCalled();
  });

  it("validates against the protocol's own schema, not a second copy of it", async () => {
    const { daemon, publish } = harness();
    const n = night(2);
    await expect(daemon.request({ ...n, flat: `302.${B}`, end: n.start })).rejects.toThrow();
    await expect(daemon.request({ ...n, flat: `302.${B}`, maxDb: 500 })).rejects.toThrow();
    await expect(daemon.request({ ...n, flat: `302.${B}`, start: "saturday night" })).rejects.toThrow();
    expect(publish).not.toHaveBeenCalled();
  });

  it("will not ask for a night that is already over", async () => {
    const { daemon, publish } = harness();
    await expect(daemon.request({ flat: `302.${B}`, ...night(-9) })).rejects.toThrow(/already over/);
    expect(publish).not.toHaveBeenCalled();
  });

  /**
   * §6's 1-per-hour limit. The history comes off the topic rather than from
   * process memory, so a restart does not hand anybody a fresh hour — which is
   * why this asserts against a stored message and not against a counter.
   */
  it("holds a host to one request an hour, from the log", async () => {
    const { daemon, store, publish } = harness();
    const first = await daemon.request({ flat: `302.${B}`, ...night(2) });
    // What the agent published comes back off the topic; that is the only
    // record the limit consults.
    const raw = JSON.stringify({
      v: 1,
      type: "REQUEST",
      dealId: first.dealId,
      from: `302.${B}`,
      ts: new Date().toISOString(),
      body: night(2),
      sig: `0x${"ab".repeat(65)}`,
    });
    store.accept(1, new Date().toISOString(), raw, JSON.parse(raw) as never);
    await expect(daemon.request({ flat: `302.${B}`, ...night(8) })).rejects.toThrow(/rate\.request/);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

/**
 * The limit cannot wait for the topic.
 *
 * HCS is the source of truth for history, but it lags by a poll interval — so
 * two requests a second apart both look back at a log where neither has
 * appeared, and the limit that exists to stop exactly that would allow both.
 */
describe("the rate limit does not wait for the mirror node", () => {
  it("refuses a second request before the first has come back off the topic", async () => {
    const { daemon, publish } = harness();
    const night = (h: number) => ({
      start: new Date(Date.now() + h * 3_600_000).toISOString(),
      end: new Date(Date.now() + (h + 2) * 3_600_000).toISOString(),
      maxDb: 70,
      kind: "party" as const,
    });
    await daemon.request({ flat: `302.${B}`, ...night(2) });
    // Nothing has been ingested: `store.messages()` is still empty.
    await expect(daemon.request({ flat: `302.${B}`, ...night(9) })).rejects.toThrow(/rate\.request/);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

describe("an accusation is made once", () => {
  /**
   * Two READINGs delivered in one mirror-node batch each decided from a cached
   * log that could not yet show the other's VIOLATION, so 402 published the
   * same accusation twice (seq 892, 893). The duplicate is not harmless: it is
   * a second public claim that a neighbour broke a deal.
   */
  const violation = (dealId: string): Intent => ({
    kind: "publish",
    why: "my own meter is part of the evidence",
    msg: {
      v: 1,
      type: "VIOLATION",
      dealId,
      from: `402.${B}`,
      ts: new Date().toISOString(),
      body: { rule: "above-maxdb", evidence: ["r1"], penalty: 1 },
    } as never,
  });

  it("the second VIOLATION for a deal is not sent", async () => {
    const { publish, daemon } = harness();
    const agent = { config: config("302"), key: `0x${"1".repeat(64)}` as const };
    await daemon.perform(agent, [violation("d1")]);
    await daemon.perform(agent, [violation("d1")]);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("but a different deal still gets one", async () => {
    const { publish, daemon } = harness();
    const agent = { config: config("302"), key: `0x${"1".repeat(64)}` as const };
    await daemon.perform(agent, [violation("d1"), violation("d2")]);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("a failed publish may be retried — only a sent one is blocked", async () => {
    const { publish, daemon } = harness();
    const agent = { config: config("302"), key: `0x${"1".repeat(64)}` as const };
    publish.mockRejectedValueOnce(new Error("hedera said no"));
    await expect(daemon.perform(agent, [violation("d1")])).rejects.toThrow(/hedera said no/);
    await daemon.perform(agent, [violation("d1")]);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("an ordinary message type is never deduplicated", async () => {
    const { publish, daemon } = harness();
    const agent = { config: config("302"), key: `0x${"1".repeat(64)}` as const };
    const quote: Intent = {
      kind: "publish",
      why: "priced it",
      msg: { v: 1, type: "QUOTE", dealId: "d1", from: `402.${B}`, to: `302.${B}`, ts: new Date().toISOString(), body: { price: 1, currency: "USDC", reason: "early start" } } as never,
    };
    await daemon.perform(agent, [quote, quote]);
    expect(publish).toHaveBeenCalledTimes(2);
  });
});

describe("an agent answers a deal once", () => {
  /**
   * Deal hush-1796506038056 on the live topic: two QUOTEs arrived in one
   * mirror-node batch, the host planned twice from a cache that could not yet
   * show its own first answer, and the two plans disagreed — ACCEPT 402 at 150
   * (seq 3645), then COUNTER 402 at 148 (seq 3647), under the floor 402
   * publishes. 402 declined the second, after the host had already escrowed
   * against the first.
   */
  const agent = () => ({ config: config("502"), key: `0x${"1".repeat(64)}` as const });
  const say = (type: string, to: string, price: number): Intent => ({
    kind: "publish",
    why: "plan",
    msg: { v: 1, type, dealId: "d1", from: `502.${B}`, to, ts: new Date().toISOString(), body: { price, terms: {} } } as never,
  });

  it("a second plan for the same deal is not published", async () => {
    const { publish, daemon } = harness();
    const a = agent();
    await daemon.perform(a, [say("ACCEPT", `301.${B}`, 0), say("ACCEPT", `402.${B}`, 150)]);
    await daemon.perform(a, [say("ACCEPT", `301.${B}`, 0), say("COUNTER", `402.${B}`, 148)]);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("another flat's answer to the same deal is its own", async () => {
    const { publish, daemon } = harness();
    await daemon.perform(agent(), [say("ACCEPT", `402.${B}`, 150)]);
    await daemon.perform({ config: config("302"), key: `0x${"2".repeat(64)}` as const }, [say("ACCEPT", `402.${B}`, 150)]);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("and a different deal is a different round", async () => {
    const { publish, daemon } = harness();
    const a = agent();
    await daemon.perform(a, [say("ACCEPT", `402.${B}`, 150)]);
    const other: Intent = { kind: "publish", why: "plan", msg: { v: 1, type: "ACCEPT", dealId: "d2", from: `502.${B}`, to: `402.${B}`, ts: new Date().toISOString(), body: { price: 1, terms: {} } } as never };
    await daemon.perform(a, [other]);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("a round of quotes is not a reply round", async () => {
    const { publish, daemon } = harness();
    const a = agent();
    const quote: Intent = { kind: "publish", why: "priced", msg: { v: 1, type: "QUOTE", dealId: "d1", from: `502.${B}`, to: `302.${B}`, ts: new Date().toISOString(), body: { price: 1, currency: "USDC", reason: "r" } } as never };
    await daemon.perform(a, [quote]);
    await daemon.perform(a, [quote]);
    expect(publish).toHaveBeenCalledTimes(2);
  });
});
