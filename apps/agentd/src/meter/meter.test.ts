import { describe, expect, it } from "vitest";
import { Message } from "@hush/protocol";
import { AFTER_END_DB, detectViolation, readingMessage, windows, type Reading, type Terms } from "./index.js";

const T0 = Date.parse("2026-12-06T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const W = 30_000;
const B = "hush-skyline.eth";

describe("windows", () => {
  const samples = (from: number, n: number, db: (i: number) => number) =>
    Array.from({ length: n }, (_, i) => ({ ts: iso(from + i * 1000), db: db(i) }));

  it("aggregates per-second samples into 30s windows aligned to the epoch", () => {
    const out = windows(samples(T0, 45, (i) => (i < 30 ? 60 : 80)));
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ windowStart: iso(T0), windowEnd: iso(T0 + W), avgDb: 60, maxDb: 60, n: 30 });
    expect(out[1]).toMatchObject({ windowStart: iso(T0 + W), avgDb: 80, maxDb: 80, n: 15 });
    expect(out[0]?.hash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("aligns windows to the epoch so two flats' windows line up", () => {
    // A meter that starts 7 seconds into a window still reports that window.
    expect(windows(samples(T0 + 7_000, 5, () => 70))[0]?.windowStart).toBe(iso(T0));
  });

  it("averages and takes the max, rounded to 0.1 dB so the hash is stable", () => {
    const out = windows([
      { ts: iso(T0), db: 60 },
      { ts: iso(T0 + 1000), db: 61 },
      { ts: iso(T0 + 2000), db: 95.44 },
    ]);
    expect(out[0]).toMatchObject({ avgDb: 72.1, maxDb: 95.4, n: 3 });
  });

  it("hashes the raw samples: a changed sample changes the hash", () => {
    const a = windows(samples(T0, 30, () => 60))[0]?.hash;
    const b = windows(samples(T0, 30, (i) => (i === 7 ? 61 : 60)))[0]?.hash;
    expect(a).not.toBe(b);
    expect(windows(samples(T0, 30, () => 60))[0]?.hash).toBe(a);
  });

  it("throws rather than clamping a nonsense sample — evidence is not edited", () => {
    expect(() => windows([{ ts: iso(T0), db: 500 }])).toThrow(/0\.\.140/);
    expect(() => windows([{ ts: "not a date", db: 60 }])).toThrow(/unparseable/);
  });

  it("produces a READING the protocol schema accepts", () => {
    const w = windows(samples(T0, 30, () => 72.5))[0];
    const msg = { ...readingMessage("deal-1", `402.${B}`, w!), sig: `0x${"11".repeat(65)}` };
    expect(Message.safeParse(msg).success).toBe(true);
  });
});

describe("detectViolation", () => {
  const terms: Terms = { end: iso(T0), maxDb: 85, affected: [`402.${B}`, `301.${B}`] };

  /** `n` consecutive post-end windows from one flat, starting at slot `offset`. */
  const loudAfterEnd = (flat: string, n: number, offset = 0, db = 70): Reading[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `${flat}-${offset + i}`,
      flat,
      windowStart: iso(T0 + (offset + i) * W),
      maxDb: db,
    }));

  it("does not fire on exactly two consecutive windows", () => {
    expect(detectViolation(loudAfterEnd(`402.${B}`, 2), terms)).toBeNull();
  });

  it("fires on three", () => {
    const v = detectViolation(loudAfterEnd(`402.${B}`, 3), terms);
    expect(v).toEqual({ rule: "past-end", evidence: [`402.${B}-0`, `402.${B}-1`, `402.${B}-2`] });
  });

  it("resets the run on a gap", () => {
    // Windows 0, 1 then 3, 4 — never three in a row.
    const rs = [...loudAfterEnd(`402.${B}`, 2, 0), ...loudAfterEnd(`402.${B}`, 2, 3)];
    expect(detectViolation(rs, terms)).toBeNull();
    // Filling the hole is the whole difference.
    expect(detectViolation([...rs, ...loudAfterEnd(`402.${B}`, 1, 2)], terms)).not.toBeNull();
  });

  it("ignores readings from a flat the deal does not cover", () => {
    const outsider = loudAfterEnd(`502.${B}`, 5);
    expect(detectViolation(outsider, terms)).toBeNull();
    // ...and an outsider cannot top up an affected flat's short run either.
    expect(detectViolation([...outsider, ...loudAfterEnd(`402.${B}`, 2)], terms)).toBeNull();
  });

  it("counts a reading that arrives late but belongs inside the window", () => {
    const [a, b, c] = loudAfterEnd(`402.${B}`, 3);
    // Delivered out of order, as a phone flushing a backlog would.
    const v = detectViolation([c!, a!, b!], terms);
    expect(v?.evidence).toHaveLength(3);
  });

  it("needs two reporters when two affected flats have meters", () => {
    const one = loudAfterEnd(`402.${B}`, 3);
    const both = [...one, ...loudAfterEnd(`301.${B}`, 3)];
    // Only 402 metering: 402 is the only meter available, so one is enough.
    expect(detectViolation(one, terms)).not.toBeNull();
    // 301 metering too but staying quiet: its silence contradicts 402.
    const quiet301: Reading[] = [{ id: "301-q", flat: `301.${B}`, windowStart: iso(T0), maxDb: 1 }];
    expect(detectViolation([...one, ...quiet301], terms)).toBeNull();
    // Both report loud: violation, with both flats' readings as evidence.
    const v = detectViolation(both, terms);
    expect(v?.evidence).toHaveLength(6);
  });

  it("fires on three windows above the agreed maxDb even inside the window", () => {
    const inside = Array.from({ length: 3 }, (_, i) => ({
      id: `in-${i}`,
      flat: `402.${B}`,
      windowStart: iso(T0 - 5 * W + i * W),
      maxDb: 95,
    }));
    expect(detectViolation(inside, terms)).toEqual({
      rule: "above-maxdb",
      evidence: ["in-0", "in-1", "in-2"],
    });
  });

  it("names both rules when the run breaks both", () => {
    const rs: Reading[] = [
      { id: "a", flat: `402.${B}`, windowStart: iso(T0 - W), maxDb: 95 },
      { id: "b", flat: `402.${B}`, windowStart: iso(T0), maxDb: 95 },
      { id: "c", flat: `402.${B}`, windowStart: iso(T0 + W), maxDb: 70 },
    ];
    expect(detectViolation(rs, terms)?.rule).toBe("above-maxdb+past-end");
  });

  it("does not punish a host for a quiet room after the end", () => {
    const quiet = loudAfterEnd(`402.${B}`, 5, 0, AFTER_END_DB - 1);
    expect(detectViolation(quiet, terms)).toBeNull();
  });

  it("treats the window boundary as inside the deal, not past it", () => {
    // A window starting exactly at `end` is already past the agreed end.
    const atEnd = loudAfterEnd(`402.${B}`, 3, 0);
    expect(detectViolation(atEnd, terms)).not.toBeNull();
    // One starting a window earlier is inside the deal and within the dB limit.
    expect(detectViolation(loudAfterEnd(`402.${B}`, 3, -3), terms)).toBeNull();
  });

  it("is a pure function: no readings, no verdict", () => {
    expect(detectViolation([], terms)).toBeNull();
  });
});
