/**
 * docs/index.html is the public, keyless proof page. It cannot import from this
 * package — it is one static file a judge loads from GitHub Pages with no build
 * step — so it carries its own copy of `canonical()`. If the two ever disagree
 * by a single byte, every signature on that page fails to recover and the page
 * quietly claims the agents' own messages are forged.
 *
 * So: pull the copy out of the HTML and run both over the same values.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonical } from "./sign.js";

const html = readFileSync(join(import.meta.dirname, "../../../docs/index.html"), "utf8");

/** The page's own implementation, lifted verbatim out of the <script> block. */
function pageCanonical(): (v: unknown) => string {
  const m = html.match(/^function canonical\(v\) \{\n(?:.*\n)*?\}$/m);
  if (!m) throw new Error("docs/index.html: could not find `function canonical(v)` — did it get renamed?");
  return new Function(`${m[0]}; return canonical;`)() as (v: unknown) => string;
}

describe("docs/index.html carries a faithful copy of canonical()", () => {
  const theirs = pageCanonical();

  const cases: [string, unknown][] = [
    ["a flat object with keys out of order", { z: 1, a: 2, m: 3 }],
    ["nested objects", { b: { d: 4, c: 3 }, a: { f: 6, e: 5 } }],
    ["arrays keep their order", [3, 1, 2]],
    ["arrays of objects", [{ b: 1, a: 2 }, { d: 3, c: 4 }]],
    ["undefined members are dropped", { a: 1, b: undefined, c: 3 }],
    ["null is not an object here", { a: null }],
    ["empty object and array", { o: {}, a: [] }],
    ["strings needing JSON escapes", { s: 'he said "hi"\n\t\\ and 😀' }],
    ["keys needing JSON escapes", { 'a"b': 1, "c\\d": 2 }],
    ["numbers", { i: 0, n: -1, f: 1.5, big: 1e21 }],
    ["booleans", { t: true, f: false }],
    ["a realistic QUOTE envelope", {
      v: 1, type: "QUOTE", dealId: "hush-1796519567469", from: "402.hush-skyline.eth",
      to: "502.hush-skyline.eth", ts: "2026-12-06T01:52:00.000Z",
      body: { price: 150000000, currency: "USDC", reason: "early start tomorrow",
              conditions: { endBy: "2026-12-06T01:58:00.000Z", maxDb: 85 } },
    }],
    ["a realistic SETTLED envelope", {
      v: 1, type: "SETTLED", dealId: "hush-1796502437673", from: "302.hush-skyline.eth",
      ts: "2026-12-06T02:03:00.000Z",
      body: { refund: 0, payouts: [
        { to: "402.hush-skyline.eth", amount: 225000000, chain: "sepolia", token: "ETH", tx: "0xf91cfe08" },
        { to: "301.hush-skyline.eth", amount: 0, chain: "hedera", token: "hUSDC", tx: "0.0.11754498" },
      ] },
    }],
    ["top-level primitives", "just a string"],
    ["top-level null", null],
  ];

  for (const [name, value] of cases) {
    it(name, () => expect(theirs(value)).toBe(canonical(value)));
  }

  it("is the same function, not two that happen to agree on these cases", () => {
    // Sorting is the part most likely to drift, so hammer it with random keys.
    for (let i = 0; i < 200; i++) {
      const o: Record<string, unknown> = {};
      const n = 1 + Math.floor(Math.random() * 8);
      for (let k = 0; k < n; k++) o[Math.random().toString(36).slice(2, 7)] = Math.floor(Math.random() * 1000);
      expect(theirs(o)).toBe(canonical(o));
    }
  });
});
