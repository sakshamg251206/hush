import { describe, expect, it } from "vitest";
import { hostCommitment, neighbourCounter } from "../guardrails/index.js";
import {
  BUILDING_RULES,
  datesSpanned,
  FALLBACK_REASONS,
  fallbackHostPlan,
  fallbackQuote,
  persona,
  quietMinutes,
  zoned,
  type Request,
} from "./index.js";

/** Sat 2026-12-05 22:00 → Sun 01:00 UTC: the demo window from CLAUDE.md §12. */
const saturdayNight: Request = {
  start: "2026-12-05T22:00:00.000Z",
  end: "2026-12-06T01:00:00.000Z",
  maxDb: 70,
  kind: "party",
};

const f402 = persona("402");
const f301 = persona("301");
const f201 = persona("201");

describe("quietMinutes", () => {
  it("counts only the part of the window inside the quiet window", () => {
    // 402 weekend quiet 23:30-08:00; Sat 23:30 → Sun 00:00 is 30 min of Saturday,
    // then Sun 00:00-01:00 is another 60 inside the weekend window.
    expect(quietMinutes(saturdayNight.start, saturdayNight.end, f402.profile.quiet)).toBe(90);
  });

  it("handles a window that never touches quiet hours", () => {
    expect(quietMinutes("2026-12-05T15:00:00Z", "2026-12-05T18:00:00Z", f402.profile.quiet)).toBe(0);
  });

  it("handles a wrapping window entirely after midnight", () => {
    // 301 weekend quiet 02:00-07:00: a 03:00-04:00 Sunday hour is fully quiet.
    expect(quietMinutes("2026-12-06T03:00:00Z", "2026-12-06T04:00:00Z", f301.profile.quiet)).toBe(60);
  });

  it("uses daytime quiet hours for a night-shift flat", () => {
    expect(quietMinutes("2026-12-07T09:00:00Z", "2026-12-07T11:00:00Z", f201.profile.quiet)).toBe(120);
    expect(quietMinutes(saturdayNight.start, saturdayNight.end, f201.profile.quiet)).toBe(0);
  });

  it("is zero for an empty window", () => {
    expect(quietMinutes(saturdayNight.start, saturdayNight.start, f402.profile.quiet)).toBe(0);
  });
});

describe("datesSpanned", () => {
  it("includes both UTC dates a midnight-crossing window touches", () => {
    expect(datesSpanned(saturdayNight.start, saturdayNight.end)).toEqual(["2026-12-05", "2026-12-06"]);
  });

  it("is a single date for a window inside one day", () => {
    expect(datesSpanned("2026-12-05T10:00:00Z", "2026-12-05T12:00:00Z")).toEqual(["2026-12-05"]);
  });
});

describe("fallbackQuote (§5.1)", () => {
  const rules = BUILDING_RULES;

  it("prices quiet-hour minutes at the floor rate, scaled by dB over the house limit", () => {
    const q = fallbackQuote({ request: saturdayNight, flat: f402.profile, rules, owner: f402.owner });
    // 90 min = 1.5h × 150_000 × (1 + (70-55)/10 = 2.5) = 562_500, inside [floor, ceiling].
    expect(q).toEqual({ action: "QUOTE", price: 562_500, conditions: {}, reason: FALLBACK_REASONS.loud });
  });

  it("returns an integer number of minor units even when the maths is fractional", () => {
    const q = fallbackQuote({
      request: { ...saturdayNight, maxDb: 61.7 },
      flat: f402.profile,
      rules,
      owner: f402.owner,
    });
    if (q.action !== "QUOTE") throw new Error("expected a quote");
    expect(Number.isInteger(q.price)).toBe(true);
  });

  it("clamps up to the floor and down to the ceiling", () => {
    const tiny = fallbackQuote({
      request: { ...saturdayNight, end: "2026-12-05T23:40:00.000Z", maxDb: 55 },
      flat: f402.profile,
      rules,
      owner: f402.owner,
    });
    if (tiny.action !== "QUOTE") throw new Error("expected a quote");
    expect(tiny.price).toBe(f402.profile.floor); // 10 min would be 25_000, below floor

    const huge = fallbackQuote({
      request: { ...saturdayNight, maxDb: 120 },
      flat: f402.profile,
      rules,
      owner: f402.owner,
    });
    if (huge.action !== "QUOTE") throw new Error("expected a quote");
    expect(huge.price).toBe(f402.profile.ceiling);
  });

  it("prices a window outside quiet hours at zero, not at the floor", () => {
    const q = fallbackQuote({
      request: { ...saturdayNight, start: "2026-12-05T15:00:00.000Z", end: "2026-12-05T18:00:00.000Z" },
      flat: f402.profile,
      rules,
      owner: f402.owner,
    });
    expect(q).toEqual({ action: "QUOTE", price: 0, conditions: {}, reason: FALLBACK_REASONS.outsideQuiet });
  });

  it("triples the price on a blocked date when the owner allows quotes there", () => {
    const dnd: Request = {
      ...saturdayNight,
      start: "2026-12-07T22:00:00.000Z",
      end: "2026-12-08T01:00:00.000Z",
      maxDb: 55,
    };
    const plain = fallbackQuote({
      request: { ...dnd, start: "2026-11-30T22:00:00.000Z", end: "2026-12-01T01:00:00.000Z" },
      flat: f402.profile,
      rules,
      owner: f402.owner,
    });
    const blocked = fallbackQuote({ request: dnd, flat: f402.profile, rules, owner: f402.owner });
    if (plain.action !== "QUOTE" || blocked.action !== "QUOTE") throw new Error("expected quotes");
    expect(blocked.price).toBe(Math.min(f402.profile.ceiling, plain.price * 3));
    expect(blocked.reason).toBe(FALLBACK_REASONS.dndPremium);
  });

  it("declines a blocked date when the owner does not allow quotes there", () => {
    const q = fallbackQuote({
      request: { ...saturdayNight, start: "2026-12-07T22:00:00.000Z", end: "2026-12-08T01:00:00.000Z" },
      flat: f402.profile,
      rules,
      owner: { ...f402.owner, allowDndQuotes: false },
    });
    expect(q).toEqual({ action: "DECLINE", reason: FALLBACK_REASONS.dndRefuse });
  });

  it("only ever publishes a reason from the vetted set", () => {
    const reasons = Object.values(FALLBACK_REASONS) as string[];
    for (const p of [f402, f301, f201, persona("302"), persona("502")]) {
      const q = fallbackQuote({ request: saturdayNight, flat: p.profile, rules, owner: p.owner });
      expect(reasons).toContain(q.reason);
    }
  });
});

describe("fallbackHostPlan", () => {
  const quotes = [
    { flat: "402", price: 500_000, floor: 150_000 },
    { flat: "502", price: 400_000, floor: 220_000 },
    { flat: "301", price: 10_000, floor: 5_000 },
  ];

  it("accepts everything when it fits, including exactly at budget", () => {
    expect(fallbackHostPlan({ quotes, budget: 910_000 }).action).toBe("ACCEPT_ALL");
  });

  it("counters the expensive flats down to an equal share when over budget", () => {
    const d = fallbackHostPlan({ quotes, budget: 600_000 });
    if (d.action !== "COUNTER") throw new Error(`expected COUNTER, got ${d.action}`);
    // share = 200_000; 502's floor (220_000) wins over the share, 301 keeps its quote.
    expect(d.counters).toEqual([
      { flat: "402", price: 200_000 },
      { flat: "502", price: 220_000 },
    ]);
    const total = 200_000 + 220_000 + 10_000;
    expect(total).toBeLessThanOrEqual(600_000);
  });

  it("cancels when even the published floors do not fit", () => {
    expect(fallbackHostPlan({ quotes, budget: 100_000 }).action).toBe("CANCEL");
  });

  it("accepts a request nobody charged for", () => {
    expect(fallbackHostPlan({ quotes: [], budget: 0 }).action).toBe("ACCEPT_ALL");
  });
});

/**
 * The demo is the submission, and its whole claim is that agents *negotiate*.
 * They only do if the host's budget is tight enough to force a counter — and the
 * demo ran for three successful rounds doing no such thing, because the budget
 * was double what anybody asked for and `fallbackHostPlan` answered ACCEPT_ALL
 * every time. A later edit to `HOST_BUDGET` can undo that silently, so the
 * numbers that make the negotiation happen are pinned here.
 *
 * These are the live ENS profiles of the demo's cast, in minor units of hUSDC.
 */
describe("the demo's negotiation actually negotiates", () => {
  const M = 1_000_000;
  const HOST_BUDGET = 300 * M;
  const HOST_CAP = 250 * M;
  /** 90 quiet minutes for 402 at a 150 floor -> 225; 502 clamps up to its 120 floor. */
  const quotes = [
    { flat: "402", price: 225 * M, floor: 150 * M },
    { flat: "301", price: 0, floor: 0 },
    { flat: "502", price: 120 * M, floor: 120 * M },
  ];

  it("asks for more than the host has, so the budget guardrail denies", () => {
    const asked = quotes.reduce((a, q) => a + q.price, 0);
    expect(asked).toBe(345 * M);
    expect(hostCommitment({ prices: quotes.map((q) => q.price), budget: HOST_BUDGET, cap: HOST_CAP }))
      .toMatchObject({ rule: "host.budget", decision: "deny" });
  });

  it("counters the one flat with room above its floor", () => {
    const d = fallbackHostPlan({ quotes, budget: HOST_BUDGET });
    if (d.action !== "COUNTER") throw new Error(`expected COUNTER, got ${d.action}`);
    // 301 and 502 already quote at their floor; only 402 has anything to give up.
    expect(d.counters).toEqual([{ flat: "402", price: 150 * M }]);
  });

  it("offers a counter the countered flat can accept — at exactly its floor", () => {
    const d = fallbackHostPlan({ quotes, budget: HOST_BUDGET });
    if (d.action !== "COUNTER") throw new Error(`expected COUNTER, got ${d.action}`);
    const offer = d.counters[0]!;
    expect(neighbourCounter({ price: offer.price, floor: 150 * M, quietMinutes: 90 }).decision).toBe("allow");
  });

  it("lands above the owner-approval cap, so a human is asked before anything is escrowed", () => {
    const settled = [150 * M, 0, 120 * M];
    expect(settled.reduce((a, b) => a + b, 0)).toBe(270 * M);
    expect(hostCommitment({ prices: settled, budget: HOST_BUDGET, cap: HOST_CAP }))
      .toMatchObject({ rule: "host.cap", decision: "needs-human" });
  });
});

describe("a building keeps its own clock", () => {
  const quiet = { weekday: "23:00-08:00", weekend: "23:00-08:00" };
  /** 23:30–01:00 India time on a Saturday night, written as the instants it is. */
  const start = "2026-12-05T18:00:00.000Z";
  const end = "2026-12-05T19:30:00.000Z";

  it("counts a late party as quiet hours in the building's zone", () => {
    expect(quietMinutes(start, end, quiet, "Asia/Kolkata")).toBe(90);
  });

  it("is the whole bug: the same window reads as zero in UTC", () => {
    // 23:30 IST is 18:00 UTC — the middle of the afternoon. Before hush.tz
    // existed this is what every Indian flat's agent saw, so every real party
    // priced at zero and the building gave its nights away.
    expect(quietMinutes(start, end, quiet, "UTC")).toBe(0);
  });

  it("dates are the ones the owner would have written on a calendar", () => {
    // Locally this is the night of the 5th into the 6th; in UTC it is all the 5th.
    expect(datesSpanned(start, end, "Asia/Kolkata")).toEqual(["2026-12-05", "2026-12-06"]);
    expect(datesSpanned(start, end, "UTC")).toEqual(["2026-12-05"]);
  });

  it("knows a zone's own weekend, not UTC's", () => {
    // Sunday 00:30 in Auckland is still Saturday afternoon in UTC.
    const sunMorning = "2026-12-05T11:30:00.000Z";
    expect(zoned(Date.parse(sunMorning), "Pacific/Auckland").weekend).toBe(true);
    expect(zoned(Date.parse(sunMorning), "UTC").weekend).toBe(true);
    const satUtc = "2026-12-05T20:00:00.000Z";
    expect(zoned(Date.parse(satUtc), "Pacific/Auckland").weekend).toBe(true);
  });

  it("follows a clock change rather than drifting an hour", () => {
    // Europe/London ends summer time at 02:00 on 2026-10-25, so this night is
    // 25 hours long. Quiet hours still mean the same two clock readings.
    const n = quietMinutes("2026-10-24T22:00:00.000Z", "2026-10-25T08:00:00.000Z", quiet, "Europe/London");
    expect(n).toBeGreaterThan(0);
    // Every counted minute really is inside 23:00-08:00 on the building's clock.
    expect(n).toBeLessThanOrEqual(10 * 60);
  });
});

describe("dnd dates survive a clock change", () => {
  it("does not step over a local date when the day is not 24 hours long", () => {
    // Europe/London springs forward at 01:00 on 2026-03-29, so that Sunday is
    // 23 hours long. A fixed 24-hour stride walks straight past it.
    const dates = datesSpanned("2026-03-28T20:00:00.000Z", "2026-03-30T08:00:00.000Z", "Europe/London");
    expect(dates).toContain("2026-03-29");
    expect(dates).toEqual(["2026-03-28", "2026-03-29", "2026-03-30"]);
  });

  it("an owner who blocked that Sunday is not quoted on it", () => {
    const blocked = ["2026-03-29"];
    const spanned = datesSpanned("2026-03-28T20:00:00.000Z", "2026-03-30T08:00:00.000Z", "Europe/London");
    expect(spanned.some((d) => blocked.includes(d))).toBe(true);
  });
});
