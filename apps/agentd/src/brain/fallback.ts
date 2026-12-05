import type { FlatProfile, BuildingProfile } from "@hush/ens";
import type { bodies } from "@hush/protocol";
import type { z } from "zod";
import type { HostDecision, QuoteDecision } from "./schema.js";

/**
 * The deterministic pricing fallback (CLAUDE.md §5.1).
 *
 * This is what runs when the Anthropic API is slow, rate-limited or down in the
 * middle of the demo, and when the model returns something that does not validate
 * or that leaks the owner's private context. It is a pure function of (request,
 * ENS profile, building rules, owner flags) — no clock, no network, no LLM — so it
 * is testable and reproducible, which the LLM path is not.
 */

export type Request = z.infer<typeof bodies.REQUEST>;

/** Local, never published: the owner's own situation and their standing permissions. */
export type Owner = {
  /** Free text, e.g. "exam Sunday 9am". Fed to the model, never to the bus. */
  context: string;
  /** §4.1 `hush.dnd`: may the agent still quote (at a premium) on a blocked date? */
  allowDndQuotes: boolean;
};

/**
 * Reasons the fallback is allowed to publish. A fixed, pre-vetted set is the
 * cheapest possible guarantee that the offline path cannot leak owner context.
 */
export const FALLBACK_REASONS = {
  outsideQuiet: "Outside my quiet hours, so this one is easy.",
  quiet: "This runs into my quiet hours.",
  loud: "Louder than the building limit during my quiet hours.",
  dndPremium: "That date is blocked for me, so this is a premium price.",
  dndRefuse: "That date is blocked for me.",
} as const;

const MINUTE_MS = 60_000;

const minuteOfDay = (s: string): number => {
  const [h, m] = s.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** Is `minutes` inside `HH:MM-HH:MM`? The window wraps midnight when end <= start. */
function inWindow(minutes: number, window: string): boolean {
  const [from, to] = window.split("-");
  const a = minuteOfDay(from ?? "0:00");
  const b = minuteOfDay(to ?? "0:00");
  return b > a ? minutes >= a && minutes < b : minutes >= a || minutes < b;
}

/**
 * A building keeps its own clock.
 *
 * `hush.quiet` says "23:00-08:00" and means eleven at night *where the building
 * is*. Reading those hours in UTC is not a rounding error: for a building in
 * India it shifts every window by five and a half hours, so a genuine 11pm party
 * lands outside everybody's quiet hours and the agents price it at zero. Free
 * parties, silently, for the whole building.
 *
 * `Intl` is the stdlib answer and already knows every zone and its DST history,
 * which is the part worth not writing: "23:00-08:00" has to keep meaning the
 * same evening on the night a clock goes back. Formatters are cached because
 * quiet hours are counted a minute at a time.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();
const formatterFor = (tz: string): Intl.DateTimeFormat => {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour12: false,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
};

export type ZonedTime = { minutes: number; weekend: boolean; date: string };

/** One instant as the building sees it: minute of its day, its date, its weekend. */
export function zoned(at: number | Date, tz: string): ZonedTime {
  const parts = new Map(formatterFor(tz).formatToParts(at).map((p) => [p.type, p.value]));
  const hour = Number(parts.get("hour"));
  return {
    // Some zones format midnight as 24; both mean minute zero of the new day.
    minutes: ((hour === 24 ? 0 : hour) * 60 + Number(parts.get("minute"))) % 1440,
    weekend: parts.get("weekday") === "Sat" || parts.get("weekday") === "Sun",
    date: `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}`,
  };
}

/**
 * The zone a building's hours are written in. UTC is the default only so that
 * a record written before `hush.tz` existed keeps its old meaning rather than
 * silently shifting; every real building should set it.
 */
export const DEFAULT_TZ = "UTC";

/**
 * Minutes of [start, end) that fall inside the flat's quiet hours.
 *
 * ponytail: steps one minute at a time. A noise window is hours, not years, so
 * this is a few hundred iterations and obviously correct, where interval algebra
 * over two midnight-wrapping windows across a weekday/weekend boundary is not.
 * Swap for interval maths only if we ever price multi-day deals.
 *
 * Each minute is classified by *its own* UTC day, so a Saturday-night party is
 * priced against the weekend window after midnight and the weekday window before
 * it only if that Saturday counts as a weekday — Sat/Sun are the weekend here.
 */
export function quietMinutes(start: string, end: string, quiet: FlatProfile["quiet"], tz: string = DEFAULT_TZ): number {
  const from = Date.parse(start);
  const to = Date.parse(end);
  let count = 0;
  for (let t = from; t < to; t += MINUTE_MS) {
    const { minutes, weekend } = zoned(t, tz);
    if (inWindow(minutes, weekend ? quiet.weekend : quiet.weekday)) count++;
  }
  return count;
}

/**
 * Every calendar date the window touches, in the building's own zone, as
 * YYYY-MM-DD. `hush.dnd` holds dates a person wrote on a calendar, so they have
 * to be matched against the date that person would call it: a party from 23:30
 * to 01:00 touches two dates, and in UTC it might touch two different ones.
 */
export function datesSpanned(start: string, end: string, tz: string = DEFAULT_TZ): string[] {
  const dates = new Set<string>();
  const to = Date.parse(end);
  /**
   * Hourly, not daily. A local day is not always 24 hours: where clocks change
   * it is 23 or 25, so stepping a fixed 24 hours drifts and can step clean over
   * a local date. A skipped date is not a cosmetic miss — `hush.dnd` holds the
   * dates an owner said no to, so the one day that vanishes is a day the agent
   * would quote on after being told not to.
   */
  for (let t = Date.parse(start); t <= to; t += 60 * MINUTE_MS) dates.add(zoned(t, tz).date);
  dates.add(zoned(to, tz).date);
  return [...dates];
}

/**
 * §5.1: `price = hoursInQuietTime × floor × dbFactor × dndFactor`, clamped to
 * [floor, ceiling].
 *
 * Money is integer minor units of hUSDC (6dp) everywhere downstream, but hours and
 * the dB factor are genuinely fractional, so the arithmetic happens in reals and
 * is rounded **once**, here, at the boundary. Nothing after this point sees a float.
 */
export function fallbackQuote(args: {
  request: Request;
  flat: FlatProfile;
  rules: BuildingProfile["rules"];
  owner: Owner;
}): QuoteDecision {
  const { request, flat, rules, owner } = args;

  const tz = rules.tz ?? DEFAULT_TZ;
  const onDnd = datesSpanned(request.start, request.end, tz).some((d) => flat.dnd.includes(d));
  if (onDnd && !owner.allowDndQuotes)
    return { action: "DECLINE", reason: FALLBACK_REASONS.dndRefuse };

  const minutes = quietMinutes(request.start, request.end, flat.quiet, tz);
  // No overlap with quiet hours means the floor ("minimum price per hour of noise
  // *during quiet hours*", §4.1) has nothing to apply to, so it is not clamped up:
  // a 3pm party genuinely costs this owner nothing.
  if (minutes === 0) return { action: "QUOTE", price: 0, conditions: {}, reason: FALLBACK_REASONS.outsideQuiet };

  const dbFactor = 1 + Math.max(0, request.maxDb - rules.maxDb) / 10;
  const dndFactor = onDnd ? 3 : 1;
  const raw = (minutes / 60) * flat.floor * dbFactor * dndFactor;
  const price = Math.min(flat.ceiling, Math.max(flat.floor, Math.round(raw)));

  const reason = onDnd
    ? FALLBACK_REASONS.dndPremium
    : dbFactor > 1
      ? FALLBACK_REASONS.loud
      : FALLBACK_REASONS.quiet;
  return { action: "QUOTE", price, conditions: {}, reason };
}

export type HostQuote = { flat: string; price: number; floor: number };

/**
 * Deterministic host fallback: accept everything if it fits the budget, otherwise
 * counter the expensive flats down to an equal share of the budget (never below
 * their published floor, since they would be guardrailed into declining anyway),
 * and cancel if even the floors do not fit.
 */
export function fallbackHostPlan(args: { quotes: readonly HostQuote[]; budget: number }): HostDecision {
  const { quotes, budget } = args;
  const total = quotes.reduce((a, q) => a + q.price, 0);
  if (total <= budget) return { action: "ACCEPT_ALL", reason: `All quotes fit the budget (${total}).` };
  if (!quotes.length) return { action: "CANCEL", reason: "No quotes to accept." };

  const share = Math.floor(budget / quotes.length);
  const targets = quotes.map((q) => ({ ...q, target: Math.min(q.price, Math.max(q.floor, share)) }));
  const retotal = targets.reduce((a, t) => a + t.target, 0);
  if (retotal > budget)
    return { action: "CANCEL", reason: `Even the published floors (${retotal}) exceed the budget.` };

  const counters = targets
    .filter((t) => t.target < t.price)
    .map((t) => ({ flat: t.flat, price: t.target }));
  return counters.length
    ? { action: "COUNTER", counters, reason: `Over budget by ${total - budget}; offering an equal share.` }
    : { action: "ACCEPT_ALL", reason: `All quotes fit the budget (${total}).` };
}
