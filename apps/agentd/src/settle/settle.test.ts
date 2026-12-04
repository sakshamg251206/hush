import { describe, expect, it } from "vitest";
import { bondFor, shareBond, type Award } from "./index.js";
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
