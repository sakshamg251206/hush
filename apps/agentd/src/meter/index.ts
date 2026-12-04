import { createHash } from "node:crypto";
import { canonical, type Unsigned } from "@hush/protocol";

/** CLAUDE.md §8: per-second samples aggregated into 30-second windows. */
export const WINDOW_MS = 30_000;

/**
 * A window that starts after the agreed `end` only counts as an offence if it is
 * actually noisy — otherwise a silent flat posting readings would frame the host.
 * Readings are "dB above baseline" (§8 calibration), so this is a loudness floor,
 * not an absolute SPL. It is a calibration knob: a quiet flat still registers a
 * few dB of room noise, and the real value depends on the phone and the room.
 */
export const AFTER_END_DB = 10;

export type Sample = { ts: string; db: number };

export type Window = {
  windowStart: string;
  windowEnd: string;
  avgDb: number;
  maxDb: number;
  n: number;
  hash: `0x${string}`;
};

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Bucket per-second samples into fixed 30-second windows aligned to the epoch, so
 * two flats metering the same party produce windows with identical boundaries —
 * which is what lets the violation rule count "the same window across flats".
 */
export function windows(samples: Sample[], windowMs = WINDOW_MS): Window[] {
  const buckets = new Map<number, number[]>();
  for (const s of samples) {
    const at = Date.parse(s.ts);
    if (!Number.isFinite(at)) throw new Error(`meter: sample has an unparseable ts "${s.ts}"`);
    if (!Number.isFinite(s.db) || s.db < 0 || s.db > 140)
      throw new Error(`meter: sample db ${s.db} is outside 0..140 — evidence must not be silently clamped`);
    const start = Math.floor(at / windowMs) * windowMs;
    const bucket = buckets.get(start);
    if (bucket) bucket.push(s.db);
    else buckets.set(start, [s.db]);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([start, dbs]) => ({
      windowStart: new Date(start).toISOString(),
      windowEnd: new Date(start + windowMs).toISOString(),
      avgDb: round1(dbs.reduce((a, b) => a + b, 0) / dbs.length),
      maxDb: round1(Math.max(...dbs)),
      n: dbs.length,
      // Hash of the raw samples, so the window can be audited against them later.
      hash: `0x${createHash("sha256").update(canonical(dbs)).digest("hex")}` as const,
    }));
}

/** The READING message for one window (§4.2). Sign + publish it with the bus. */
export function readingMessage(dealId: string, from: string, w: Window): Unsigned {
  return {
    v: 1,
    type: "READING",
    dealId,
    from,
    ts: new Date().toISOString(),
    body: { windowStart: w.windowStart, windowEnd: w.windowEnd, avgDb: w.avgDb, maxDb: w.maxDb, n: w.n, hash: w.hash },
  } as Unsigned;
}

export type Terms = {
  /** The agreed end of the noise window, ISO-8601. */
  end: string;
  /** The agreed dB ceiling. */
  maxDb: number;
  /** Flats covered by the deal. Readings from anybody else are not evidence. */
  affected: string[];
  afterEndDb?: number;
};

/** What `detectViolation` reads — the shape `store.readings()` rows map onto. */
export type Reading = {
  id: string;
  flat: string;
  windowStart: string;
  maxDb: number;
};

export type Violation = { rule: string; evidence: string[] };

/** §8 demo rule: three consecutive offending windows. */
export const CONSECUTIVE_WINDOWS = 3;

/**
 * Pure function over readings + deal terms. This decides who loses money, so it
 * has no clock, no I/O and no state: the same rows always give the same verdict,
 * and `rebuild()` cannot change a past verdict.
 *
 * Offence per window: louder than the agreed `maxDb`, or still audible after the
 * agreed `end`. A window counts only if enough *affected* flats reported it
 * offending — ≥ 2 when two or more affected flats have meters, otherwise 1
 * (§8 "reported by ≥ 1 affected flat, ≥ 2 if available"). The first run of
 * `CONSECUTIVE_WINDOWS` adjacent qualifying windows is the violation; a gap, or
 * one window with too few reporters, resets the run.
 */
export function detectViolation(readings: Reading[], terms: Terms, windowMs = WINDOW_MS): Violation | null {
  const affected = new Set(terms.affected);
  const mine = readings.filter((r) => affected.has(r.flat));
  if (!mine.length) return null;
  const meters = new Set(mine.map((r) => r.flat)).size;
  const required = Math.min(2, meters);
  const endAt = Date.parse(terms.end);
  const loudFloor = terms.afterEndDb ?? AFTER_END_DB;

  type Slot = { flats: Set<string>; ids: string[]; rules: Set<string> };
  const slots = new Map<number, Slot>();
  for (const r of mine) {
    const start = Date.parse(r.windowStart);
    if (!Number.isFinite(start)) throw new Error(`meter: reading ${r.id} has an unparseable windowStart`);
    const rule =
      r.maxDb > terms.maxDb ? "above-maxdb" : start >= endAt && r.maxDb > loudFloor ? "past-end" : null;
    if (!rule) continue;
    const slot = slots.get(start) ?? { flats: new Set<string>(), ids: [], rules: new Set<string>() };
    slot.flats.add(r.flat);
    slot.ids.push(r.id);
    slot.rules.add(rule);
    slots.set(start, slot);
  }

  let run: { start: number; slots: Slot[] } | null = null;
  for (const start of [...slots.keys()].sort((a, b) => a - b)) {
    const slot = slots.get(start) as Slot;
    if (slot.flats.size < required) {
      run = null;
      continue;
    }
    run = run && run.start + windowMs === start ? { start, slots: [...run.slots, slot] } : { start, slots: [slot] };
    if (run.slots.length >= CONSECUTIVE_WINDOWS) {
      const rules = [...new Set(run.slots.flatMap((s) => [...s.rules]))].sort();
      return { rule: rules.join("+"), evidence: run.slots.flatMap((s) => s.ids) };
    }
  }
  return null;
}
