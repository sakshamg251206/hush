import { readFileSync } from "node:fs";
import type { BuildingProfile, FlatProfile } from "@hush/ens";
import { effectiveFloor } from "../guardrails/index.js";
import {
  datesSpanned,
  quietMinutes,
  zoned,
  fallbackHostPlan,
  fallbackQuote,
  DEFAULT_TZ,
  type HostQuote,
  type Owner,
  type Request,
} from "./fallback.js";
import { extractJson, type Llm } from "./llm.js";
import { leaksContext } from "./privacy.js";
import { HostDecision, QuoteDecision } from "./schema.js";

export * from "./fallback.js";
export * from "./llm.js";
export * from "./personas.js";
export * from "./privacy.js";
export * from "./schema.js";

/** Prompts are files (§5), loaded once. */
const prompt = (file: string): string =>
  readFileSync(new URL(`./prompts/${file}`, import.meta.url), "utf8");
const NEIGHBOUR_PROMPT = prompt("neighbour.md");
const HOST_PROMPT = prompt("host.md");

/** `llm: null` — no API key, or deliberately offline — means straight to §5.1. */
export type Brain = { llm: Llm | null };

export type Outcome<D> = {
  decision: D;
  source: "llm" | "fallback";
  /** Why the LLM output was rejected, if it was. Worth showing in the demo feed. */
  notes: string[];
};

/**
 * One LLM attempt, one retry, then the deterministic fallback (§5).
 *
 * No backoff, no jitter, no circuit breaker: the spec says one retry, and during a
 * four-minute demo a second failure should fall through to the formula immediately
 * rather than stall the negotiation.
 */
async function decide<D>(
  brain: Brain,
  system: string,
  user: unknown,
  validate: (raw: unknown) => D,
  fallback: () => D,
): Promise<Outcome<D>> {
  const notes: string[] = [];
  if (brain.llm) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const text = await brain.llm({ system, user: JSON.stringify(user) });
        return { decision: validate(extractJson(text)), source: "llm", notes };
      } catch (err) {
        notes.push(`attempt ${attempt}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } else {
    notes.push("no LLM configured");
  }
  return { decision: fallback(), source: "fallback", notes };
}

/** "2026-12-06 23:05 (weekend)" — the window as the building's clock shows it. */
function localTime(at: string, tz: string): string {
  const z = zoned(new Date(at), tz);
  const hh = String(Math.floor(z.minutes / 60)).padStart(2, "0");
  const mm = String(z.minutes % 60).padStart(2, "0");
  return `${z.date} ${hh}:${mm} (${z.weekend ? "weekend" : "weekday"})`;
}

export type NeighbourInput = {
  request: Request;
  flat: FlatProfile;
  rules: BuildingProfile["rules"];
  owner: Owner;
};

/** A neighbour agent pricing one REQUEST (§5). */
export function priceRequest(brain: Brain, input: NeighbourInput): Promise<Outcome<QuoteDecision>> {
  const { request, flat, rules, owner } = input;
  const tz = rules.tz ?? DEFAULT_TZ;
  const onDnd = datesSpanned(request.start, request.end, tz).some((d) => flat.dnd.includes(d));
  // The floor only binds on minutes inside this flat's quiet hours (§4.1), so a
  // free quote for a mid-afternoon window is a valid answer, not a broken one.
  const floor = effectiveFloor(flat.floor, quietMinutes(request.start, request.end, flat.quiet, tz));
  /**
   * Hand the model the arithmetic, not the raw timestamps.
   *
   * It used to get `start`/`end` as UTC instants, the quiet-hour strings, and
   * the `dnd` list, and was expected to do the timezone conversion, the
   * overlap and the date-set membership itself. It is bad at all three, and
   * every one of them is already computed here deterministically. On a live
   * window of 23:05-23:55 IST, three of four agents got it wrong: the flat
   * with 50 costly minutes declined because it believed the night fell on a
   * blocked date it did not, and two flats with *zero* costly minutes charged
   * 100 and 1,200. The model's job is judgement — is this worth more to my
   * owner than the formula says, would a shorter night do, what can I say out
   * loud. Not arithmetic.
   */
  const quiet = quietMinutes(request.start, request.end, flat.quiet, tz);
  const reference = fallbackQuote({ request, flat, rules, owner });
  const facts = {
    tz,
    localStart: localTime(request.start, tz),
    localEnd: localTime(request.end, tz),
    datesSpanned: datesSpanned(request.start, request.end, tz),
    onBlockedDate: onDnd,
    minutesInsideYourQuietHours: quiet,
    minimumYouMayQuote: floor,
    referencePrice: reference.action === "QUOTE" ? reference.price : 0,
    referenceWouldDecline: reference.action === "DECLINE",
  };
  return decide(
    brain,
    NEIGHBOUR_PROMPT,
    {
      facts,
      request,
      // The public ENS profile, minus `name`/`agent`/`hedera`/`endpoint`: the model
      // has no use for addresses and cannot be tricked into quoting them.
      profile: {
        quiet: flat.quiet,
        floor: flat.floor,
        ceiling: flat.ceiling,
        dnd: flat.dnd,
        rep: flat.rep,
      },
      rules,
      owner: { context: owner.context, allowQuotesOnBlockedDates: owner.allowDndQuotes },
    },
    (raw) => {
      const d = QuoteDecision.parse(raw);
      // The privacy boundary is enforced, not just prompted: a leaked reason is
      // rejected output, and after the retry the fallback's vetted reason is used.
      if (leaksContext(d.reason, owner.context)) throw new Error("reason leaks private owner context");
      if (d.action === "QUOTE") {
        // A quote the neighbour's own guardrail would refuse is not a quote.
        if (d.price < floor) throw new Error(`price ${d.price} below floor ${floor}`);
        if (onDnd && !owner.allowDndQuotes) throw new Error("quoted on a date the owner blocked");
      }
      /**
       * Every flat has a price. That is the whole claim of the project, and a
       * flat that simply refuses is not in the market at all — it has a
       * `floor` for "not below this" and `hush.dnd` for "not at any price", and
       * those are the published ways to say no. Refusing on a date the owner
       * did not block says nothing a neighbour can act on, and it is how the
       * model smuggles private owner context back in as a veto. Rejecting it
       * costs a retry and then falls back to the §5.1 price, which never
       * declines off a blocked date either.
       */
      if (d.action === "DECLINE" && !onDnd)
        throw new Error("declined a night that is not on a blocked date — name a price instead");
      return d;
    },
    () => fallbackQuote({ request, flat, rules, owner }),
  );
}

export type HostInput = {
  request: Request;
  budget: number;
  quotes: readonly (HostQuote & { conditions?: unknown; reason?: string })[];
  owner: Owner;
};

/** The host agent choosing what to do with the quotes it got back (§5). */
export function planHost(brain: Brain, input: HostInput): Promise<Outcome<HostDecision>> {
  const { request, budget, quotes, owner } = input;
  const known = new Set(quotes.map((q) => q.flat));
  return decide(
    brain,
    HOST_PROMPT,
    { request, budget, quotes, owner: { context: owner.context } },
    (raw) => {
      const d = HostDecision.parse(raw);
      if (leaksContext(d.reason, owner.context)) throw new Error("reason leaks private owner context");
      if (d.action === "COUNTER") {
        const unknown = d.counters.filter((c) => !known.has(c.flat));
        if (unknown.length) throw new Error(`countered flats that never quoted: ${unknown.map((c) => c.flat).join(", ")}`);
        const total = d.counters.reduce((a, c) => a + c.price, 0)
          + quotes.filter((q) => !d.counters.some((c) => c.flat === q.flat)).reduce((a, q) => a + q.price, 0);
        if (total > budget) throw new Error(`counter plan totals ${total}, over budget ${budget}`);
        /**
         * A counter below a flat's published floor is not a hard bargain, it is
         * a wasted round. The floor is on that flat's own ENS record and is
         * handed to the model in `quotes`; the prompt already says countering
         * under it is pointless. It was the one rule here nobody checked, and on
         * the live topic a host countered three neighbours at 30, 100 and 100
         * against floors of 60, 150 and 120 — all three refused inside a second
         * and the night collapsed to the single flat that had quoted nothing.
         *
         * Rejected rather than clamped: raising a price silently would break the
         * budget total checked just above. One retry, then `fallbackHostPlan`
         * counters to the floors, which is what the README describes.
         */
        const under = d.counters
          .map((c) => ({ c, q: quotes.find((q) => q.flat === c.flat) }))
          .filter((x) => x.q !== undefined && x.c.price < x.q.floor);
        if (under.length)
          throw new Error(
            `countered below published floors: ${under.map((x) => `${x.c.flat} at ${x.c.price} under ${x.q!.floor}`).join(", ")}`,
          );
      }
      /**
       * The prompt gives CANCEL exactly one ground: "even the floors do not fit
       * the budget". That is arithmetic, so it is checkable — and a model got it
       * wrong on the live topic, cancelling a night whose floors totalled 330
       * against a budget of 400 and telling its neighbours in public that it
       * could not afford them.
       *
       * The guardrails protect the owner's money; nothing protected the owner's
       * *party*. A deal killed by a model that cannot add is not a judgement
       * call, it is a false statement about a number we have in front of us —
       * so it is rejected like any other invalid output, retried once, and then
       * the deterministic plan decides instead.
       *
       * What a flat will actually accept is its floor, or its quote if it asked
       * for less than its own floor.
       */
      if (d.action === "CANCEL") {
        const reachable = quotes.reduce((a, q) => a + Math.min(q.price, q.floor), 0);
        if (reachable <= budget)
          throw new Error(`cancelled a reachable deal: floors total ${reachable}, within budget ${budget}`);
      }
      if (d.action === "SHORTEN" && !(d.end > request.start && d.end <= request.end))
        throw new Error(`shortened end ${d.end} is not inside the requested window`);
      if (d.action === "MOVE" && !(d.end > d.start)) throw new Error("moved window ends before it starts");
      return d;
    },
    () => fallbackHostPlan({ quotes, budget }),
  );
}
