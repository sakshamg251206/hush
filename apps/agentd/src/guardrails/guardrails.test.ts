import { describe, expect, it } from "vitest";
import {
  effectiveFloor,
  hostCommitment,
  MAX_ROUNDS,
  neighbourAccept,
  neighbourCounter,
  REQUEST_WINDOW_MS,
  requestRate,
  requireAllow,
  roundLimit,
  settlementOnce,
  settlementRecipients,
  settlementSums,
  type Payout,
} from "./index.js";

describe("host.budget / host.cap", () => {
  const budget = 1_000_000; // 1.0 hUSDC in minor units
  const cap = 600_000;

  it("allows a total under the cap", () => {
    expect(hostCommitment({ prices: [200_000, 300_000], budget, cap }).decision).toBe("allow");
  });

  it("allows exactly at the cap", () => {
    expect(hostCommitment({ prices: [cap], budget, cap }).decision).toBe("allow");
  });

  it("asks the owner one unit over the cap", () => {
    const d = hostCommitment({ prices: [cap + 1], budget, cap });
    expect(d.decision).toBe("needs-human");
    expect(d.rule).toBe("host.cap");
  });

  it("allows exactly at budget (still above cap, so needs-human)", () => {
    expect(hostCommitment({ prices: [budget], budget, cap }).decision).toBe("needs-human");
  });

  it("allows exactly at budget when the cap is the budget", () => {
    expect(hostCommitment({ prices: [budget], budget, cap: budget }).decision).toBe("allow");
  });

  it("denies one unit over budget — not even the owner may approve it", () => {
    const d = hostCommitment({ prices: [budget + 1], budget, cap: budget });
    expect(d.decision).toBe("deny");
    expect(d.rule).toBe("host.budget");
  });

  it("sums every quote, not just the largest", () => {
    expect(hostCommitment({ prices: [400_000, 400_000, 400_000], budget, cap }).decision).toBe("deny");
  });

  it("allows a request with no quotes at all", () => {
    expect(hostCommitment({ prices: [], budget, cap }).decision).toBe("allow");
  });
});

describe("neighbour.floor", () => {
  const floor = 150_000;
  const ceiling = 800_000;

  const quietMinutes = 90; // the window touches quiet hours, so the floor binds

  it("allows exactly at floor", () => {
    expect(neighbourAccept({ price: floor, floor, ceiling, quietMinutes }).decision).toBe("allow");
  });

  it("denies one unit below floor", () => {
    const d = neighbourAccept({ price: floor - 1, floor, ceiling, quietMinutes });
    expect(d.decision).toBe("deny");
    expect(d.rule).toBe("neighbour.floor");
  });

  it("allows above ceiling — income is never a risk", () => {
    expect(neighbourAccept({ price: ceiling + 1, floor, ceiling, quietMinutes }).decision).toBe("allow");
  });

  it("allows a counter exactly at floor and denies one unit below", () => {
    expect(neighbourCounter({ price: floor, floor, quietMinutes }).decision).toBe("allow");
    expect(neighbourCounter({ price: floor - 1, floor, quietMinutes }).decision).toBe("deny");
  });

  it("lets a flat accept 0 when the window never touches its quiet hours (§4.1)", () => {
    expect(effectiveFloor(floor, 0)).toBe(0);
    expect(neighbourAccept({ price: 0, floor, ceiling, quietMinutes: 0 }).decision).toBe("allow");
    expect(neighbourCounter({ price: 0, floor, quietMinutes: 0 }).decision).toBe("allow");
  });

  it("binds the floor again from the very first quiet minute", () => {
    expect(effectiveFloor(floor, 1)).toBe(floor);
    expect(neighbourAccept({ price: 0, floor, ceiling, quietMinutes: 1 }).decision).toBe("deny");
  });
});

describe("settle.sums", () => {
  const payouts = (...amounts: number[]): Payout[] =>
    amounts.map((amount, i) => ({ to: `f${i}.x.eth`, address: `0x${String(i).repeat(40)}`, amount }));

  it("allows an exact split", () => {
    expect(
      settlementSums({ escrow: 1_000_000, refund: 400_000, payouts: payouts(300_000, 300_000) }).decision,
    ).toBe("allow");
  });

  it("denies one unit short", () => {
    const d = settlementSums({ escrow: 1_000_000, refund: 400_000, payouts: payouts(300_000, 299_999) });
    expect(d.decision).toBe("deny");
    expect(d.rule).toBe("settle.sums");
  });

  it("denies one unit over", () => {
    expect(
      settlementSums({ escrow: 1_000_000, refund: 400_000, payouts: payouts(300_000, 300_001) }).decision,
    ).toBe("deny");
  });

  it("allows a full refund with no payouts", () => {
    expect(settlementSums({ escrow: 500_000, refund: 500_000, payouts: [] }).decision).toBe("allow");
  });
});

describe("settle.recipient", () => {
  const a = "0xAAaAaAAAaAAAaAaAAaaAAaaAaAaaAAaAaAaaaAaA";
  const b = "0xBbBBbBbBBbBbbbBBbbbBbbBBbBBbBbbBBBbBBbbB";
  const payout = (to: string, address: string): Payout => ({ to, address, amount: 1 });

  it("allows when the fresh ENS read matches, ignoring checksum casing", () => {
    const d = settlementRecipients({
      payouts: [payout("402.h.eth", a.toLowerCase())],
      resolved: { "402.h.eth": a },
    });
    expect(d.decision).toBe("allow");
  });

  it("denies a recipient that resolved differently a moment ago", () => {
    const d = settlementRecipients({ payouts: [payout("402.h.eth", a)], resolved: { "402.h.eth": b } });
    expect(d.decision).toBe("deny");
    expect(d.detail).toContain("402.h.eth");
  });

  it("denies a recipient that does not resolve at all", () => {
    expect(settlementRecipients({ payouts: [payout("402.h.eth", a)], resolved: {} }).decision).toBe("deny");
  });

  it("denies if any one of several recipients is wrong", () => {
    const d = settlementRecipients({
      payouts: [payout("402.h.eth", a), payout("301.h.eth", a)],
      resolved: { "402.h.eth": a, "301.h.eth": b },
    });
    expect(d.decision).toBe("deny");
    expect(d.detail).toContain("301.h.eth");
  });
});

describe("settle.once", () => {
  it("allows the first settlement and denies the second", () => {
    const settled = new Set<string>();
    expect(settlementOnce({ dealId: "d1", settled }).decision).toBe("allow");
    settled.add("d1");
    expect(settlementOnce({ dealId: "d1", settled }).decision).toBe("deny");
    expect(settlementOnce({ dealId: "d2", settled }).decision).toBe("allow");
  });
});

describe("rate.request", () => {
  const now = Date.parse("2026-12-06T20:00:00Z");

  it("allows a host that has never asked", () => {
    expect(requestRate({ recent: [], now }).decision).toBe("allow");
  });

  it("denies a second request one second inside the hour", () => {
    expect(requestRate({ recent: [now - REQUEST_WINDOW_MS + 1_000], now }).decision).toBe("deny");
  });

  it("allows exactly one hour later", () => {
    expect(requestRate({ recent: [now - REQUEST_WINDOW_MS], now }).decision).toBe("allow");
  });

  it("uses the most recent request, not the first", () => {
    expect(requestRate({ recent: [now - 10 * REQUEST_WINDOW_MS, now - 60_000], now }).decision).toBe("deny");
  });

  it("ignores timestamps in the future (a forged ts must not unlock the limit)", () => {
    expect(requestRate({ recent: [now + REQUEST_WINDOW_MS], now }).decision).toBe("allow");
  });
});

describe("rate.rounds", () => {
  it("allows rounds 1..4 and auto-declines the 5th", () => {
    for (let used = 0; used < MAX_ROUNDS; used++) {
      expect(roundLimit({ rounds: used }).decision).toBe("allow");
    }
    const d = roundLimit({ rounds: MAX_ROUNDS });
    expect(d.decision).toBe("deny");
    expect(d.rule).toBe("rate.rounds");
  });
});

describe("requireAllow", () => {
  it("passes an allow through and throws on anything else", () => {
    const ok = roundLimit({ rounds: 0 });
    expect(requireAllow(ok)).toBe(ok);
    expect(() => requireAllow(roundLimit({ rounds: MAX_ROUNDS }))).toThrow(/rate.rounds returned deny/);
    expect(() => requireAllow(hostCommitment({ prices: [2], budget: 5, cap: 1 }))).toThrow(/needs-human/);
  });
});
