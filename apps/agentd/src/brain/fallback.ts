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
export function quietMinutes(start: string, end: string, quiet: FlatProfile["quiet"]): number {
  const from = Date.parse(start);
  const to = Date.parse(end);
  let count = 0;
  for (let t = from; t < to; t += MINUTE_MS) {
    const d = new Date(t);
    const weekend = d.getUTCDay() === 0 || d.getUTCDay() === 6;
    const window = weekend ? quiet.weekend : quiet.weekday;
    if (inWindow(d.getUTCHours() * 60 + d.getUTCMinutes(), window)) count++;
  }
  return count;
}

/** Every UTC calendar date the window touches, as YYYY-MM-DD. */
export function datesSpanned(start: string, end: string): string[] {
  const dates = new Set<string>();
  const to = Date.parse(end);
  for (let t = Date.parse(start); t <= to; t += 24 * 60 * MINUTE_MS) {
    dates.add(new Date(t).toISOString().slice(0, 10));
  }
  dates.add(new Date(to).toISOString().slice(0, 10));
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

  const onDnd = datesSpanned(request.start, request.end).some((d) => flat.dnd.includes(d));
  if (onDnd && !owner.allowDndQuotes)
    return { action: "DECLINE", reason: FALLBACK_REASONS.dndRefuse };

  const minutes = quietMinutes(request.start, request.end, flat.quiet);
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
