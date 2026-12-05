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
