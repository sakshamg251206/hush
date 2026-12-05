import { describe, expect, it } from "vitest";
import { bondFor, shareBond, type Award } from "./index.js";
import { legs, nextRep, settledBody } from "./finish.js";
import { settlementSums } from "../guardrails/index.js";

const award = (flat: string, amount: number): Award => ({
  flat,
  hederaAccount: `0.0.${flat}`,
  amount,
  payout: { chain: "hedera", token: "hUSDC" },
});

describe("bondFor", () => {
  it("is half the price, rounded, and never fractional", () => {
    expect(bondFor(100_000_000)).toBe(50_000_000);
    expect(bondFor(3)).toBe(2); // 1.5 rounds up; the point is it is an integer
    expect(Number.isInteger(bondFor(7))).toBe(true);
  });
});

describe("shareBond", () => {
  it("splits pro rata", () => {
    const out = shareBond([award("402", 70), award("301", 30)], 50);
    expect(out.map((a) => a.amount)).toEqual([105, 45]);
  });

  it("pays out the bond exactly, remainder included", () => {
    // 10 split over 3:3:3 leaves a remainder that must not evaporate.
    const awards = [award("402", 3), award("301", 3), award("502", 3)];
    const out = shareBond(awards, 10);
    const paid = out.reduce((s, a) => s + a.amount, 0) - awards.reduce((s, a) => s + a.amount, 0);
    expect(paid).toBe(10);
  });

  it("gives the remainder to the largest award, so it is never lost or duplicated", () => {
    const out = shareBond([award("402", 100), award("301", 1)], 7);
    expect(out.reduce((s, a) => s + a.amount, 0)).toBe(108);
    expect(out[0]!.amount).toBeGreaterThan(out[1]!.amount);
  });

  it("is a no-op when there is no bond, and does not mutate its input", () => {
    const awards = [award("402", 70)];
    expect(shareBond(awards, 0)[0]!.amount).toBe(70);
    expect(awards[0]!.amount).toBe(70);
  });

  it("survives a zero-value award set rather than dividing by zero", () => {
    expect(shareBond([award("402", 0)], 50)[0]!.amount).toBe(0);
  });

  it("produces a split the settlement guardrail accepts, with the host forfeiting", () => {
    // This is the §7.4 case: bond redistributed, refund 0, must balance exactly.
    const prices = [award("402", 70_000_000), award("301", 30_000_000)];
    const bond = bondFor(100_000_000);
    const penalised = shareBond(prices, bond);
    const d = settlementSums({
      escrow: 100_000_000 + bond,
      refund: 0,
      payouts: penalised.map((a) => ({ to: a.flat, address: a.hederaAccount, amount: a.amount })),
    });
    expect(d.decision).toBe("allow");
  });

  it("a split that loses a unit is refused by the guardrail", () => {
    const penalised = shareBond([award("402", 70), award("301", 30)], 50);
    penalised[0]!.amount -= 1;
    const d = settlementSums({
      escrow: 150,
      refund: 0,
      payouts: penalised.map((a) => ({ to: a.flat, address: a.hederaAccount, amount: a.amount })),
    });
    expect(d.decision).toBe("deny");
  });
});

describe("the receipt after the schedule fires", () => {
  const award = (flat: string, amount: number, chain: "hedera" | "sepolia"): Award => ({
    flat,
    hederaAccount: "0.0.1",
    amount,
    payout: chain === "hedera" ? { chain, token: "USDC" } : { chain, token: "ETH" },
    ...(chain === "sepolia" ? { address: `0x${"a".repeat(40)}` } : {}),
  });

  it("pays the Hedera legs from the schedule that moved them", () => {
    const out = settledBody({
      awards: [award("301.b.eth", 100, "hedera"), award("302.b.eth", 50, "hedera")],
      scheduleId: "0.0.42",
      swaps: [],
      refund: 25,
    });
    expect(out.payouts.map((p) => p.tx)).toEqual(["0.0.42", "0.0.42"]);
    expect(out.payouts.every((p) => p.chain === "hedera" && p.token === "hUSDC")).toBe(true);
    expect(out.refund).toBe(25);
  });

  it("points a Sepolia leg at its own swap, in the token that was asked for", () => {
    const out = settledBody({
      awards: [award("402.b.eth", 500, "sepolia")],
      scheduleId: "0.0.42",
      swaps: [{ flat: "402.b.eth", token: "ETH", amountIn: 500, amountOut: "123", tx: "0xdead" }],
      refund: 0,
    });
    expect(out.payouts).toEqual([{ to: "402.b.eth", amount: 500, chain: "sepolia", token: "ETH", tx: "0xdead" }]);
  });

  /**
   * The log is the only auditable record, so a receipt that quietly drops a
   * payout is worse than none: it would read as a completed deal while the
   * money sat in the treasury.
   */
  it("refuses to publish a receipt that omits a payout", () => {
    expect(() =>
      settledBody({ awards: [award("402.b.eth", 500, "sepolia")], scheduleId: "0.0.42", swaps: [], refund: 0 }),
    ).toThrow(/refusing to publish/);
  });

  it("separates what is done from what is still owed on another chain", () => {
    const { onHedera, owedOnSepolia } = legs([award("301.b.eth", 1, "hedera"), award("402.b.eth", 2, "sepolia")]);
    expect(onHedera.map((a) => a.flat)).toEqual(["301.b.eth"]);
    expect(owedOnSepolia.map((a) => a.flat)).toEqual(["402.b.eth"]);
  });

  it("counts a kept deal and a broken one differently, and never lies upward", () => {
    expect(nextRep({ deals: 7, kept: 7, violations: 0 }, true)).toEqual({ deals: 8, kept: 8, violations: 0 });
    expect(nextRep({ deals: 7, kept: 7, violations: 0 }, false)).toEqual({ deals: 8, kept: 7, violations: 1 });
  });
});
