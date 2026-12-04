/**
 * Guardrails (CLAUDE.md §6). Deterministic, no LLM, no I/O, no clock of its own:
 * every rule is a pure function of the facts it is handed, so it can be unit
 * tested at its boundaries and replayed from the HCS log.
 *
 * This module is the only path to signing: `settle/` and the negotiation loop call
 * `requireAllow()` (or inspect the `Decision`) before they touch a key. An LLM never
 * reaches a signer — it only ever produces a *proposal* that lands here first.
 *
 * All money is **integer minor units of hUSDC (6 decimals)**, matching
 * `@hush/protocol`'s `Amount`. No floats anywhere in this file: a settlement has
 * to sum *exactly* to the escrow, and 0.1 + 0.2 does not.
 */

/** Exactly the shape of the protocol's GUARDRAIL body, so logging is a no-op copy. */
export type Decision = {
  rule: string;
  decision: "allow" | "deny" | "needs-human";
  detail: string;
};

const allow = (rule: string, detail: string): Decision => ({ rule, decision: "allow", detail });
const deny = (rule: string, detail: string): Decision => ({ rule, decision: "deny", detail });
const human = (rule: string, detail: string): Decision => ({ rule, decision: "needs-human", detail });

/** Throw unless a rule allowed. Callers that are about to sign use this. */
export function requireAllow(d: Decision): Decision {
  if (d.decision !== "allow") throw new Error(`guardrail ${d.rule} returned ${d.decision}: ${d.detail}`);
  return d;
}

// --- host side -----------------------------------------------------------------

/**
 * §6: total commitment <= host budget; above the host's own cap -> needs-human.
 *
 * Order matters: unaffordable is a hard deny (no human can approve spending money
 * the owner said they do not have), while merely large is a question for the owner.
 */
export function hostCommitment(args: {
  prices: readonly number[];
  budget: number;
  cap: number;
}): Decision {
  const total = args.prices.reduce((a, b) => a + b, 0);
  const at = `total ${total} / budget ${args.budget} / cap ${args.cap}`;
  if (total > args.budget) return deny("host.budget", `over budget: ${at}`);
  if (total > args.cap) return human("host.cap", `above cap, owner must approve: ${at}`);
  return allow("host.budget", at);
}

// --- neighbour side ------------------------------------------------------------

/**
 * `hush.floor` is defined in §4.1 as the "minimum price per hour of noise **during
 * quiet hours**", so it only binds on a window that actually touches them.
 *
 * Without this, the demo deadlocks: the flat that does not care ("301 quotes 0",
 * §12) quotes 0 for a window outside its quiet hours, and is then forbidden by its
 * own guardrail from accepting the quote it just sent. Callers pass the minutes
 * from `brain/fallback.quietMinutes`, which is deterministic and replayable.
 */
export function effectiveFloor(floor: number, quietMinutes: number): number {
  return quietMinutes > 0 ? floor : 0;
}

/** §6: a neighbour never accepts below its ENS `hush.floor`. Exactly at floor is fine. */
export function neighbourAccept(args: {
  price: number;
  floor: number;
  ceiling: number;
  quietMinutes: number;
}): Decision {
  const floor = effectiveFloor(args.floor, args.quietMinutes);
  if (args.price < floor) return deny("neighbour.floor", `offer ${args.price} is below floor ${floor}`);
  // Above `ceiling` needs no approval: more income for the owner is never a risk.
  return allow("neighbour.floor", `offer ${args.price} >= floor ${floor}`);
}

/** §6: a counter the neighbour sends must itself stay at or above its floor. */
export function neighbourCounter(args: { price: number; floor: number; quietMinutes: number }): Decision {
  const floor = effectiveFloor(args.floor, args.quietMinutes);
  if (args.price < floor)
    return deny("neighbour.counter-floor", `counter ${args.price} is below floor ${floor}`);
  return allow("neighbour.counter-floor", `counter ${args.price} >= floor ${floor}`);
}

// --- settlement ----------------------------------------------------------------

export type Payout = { to: string; address: string; amount: number };

/** §6: payouts must sum **exactly** to escrow minus refund. One unit off is a deny. */
export function settlementSums(args: {
  escrow: number;
  refund: number;
  payouts: readonly Payout[];
}): Decision {
  const paid = args.payouts.reduce((a, p) => a + p.amount, 0);
  const expected = args.escrow - args.refund;
  if (paid !== expected)
    return deny(
      "settle.sums",
      `payouts ${paid} != escrow ${args.escrow} - refund ${args.refund} = ${expected}`,
    );
  return allow("settle.sums", `payouts ${paid} == escrow ${args.escrow} - refund ${args.refund}`);
}

/**
 * §6: no payout to an address that is not the one resolved from ENS **at settlement
 * time**. `resolved` is the fresh read; a recipient who re-pointed `hush.agent`
 * (or whose profile we cached an hour ago) is denied rather than paid to a stale
 * address. Case-insensitive because EVM addresses are hex with EIP-55 casing.
 */
export function settlementRecipients(args: {
  payouts: readonly Payout[];
  resolved: Readonly<Record<string, string>>;
}): Decision {
  for (const p of args.payouts) {
    const fresh = args.resolved[p.to];
    if (fresh === undefined) return deny("settle.recipient", `${p.to} did not resolve from ENS`);
    if (fresh.toLowerCase() !== p.address.toLowerCase())
      return deny("settle.recipient", `${p.to} resolves to ${fresh}, payout targets ${p.address}`);
  }
  return allow("settle.recipient", `${args.payouts.length} recipient(s) match ENS`);
}

/** §6: one settlement per dealId, ever. `settled` is the set of dealIds already paid. */
export function settlementOnce(args: { dealId: string; settled: ReadonlySet<string> }): Decision {
  if (args.settled.has(args.dealId))
    return deny("settle.once", `deal ${args.dealId} has already been settled`);
  return allow("settle.once", `deal ${args.dealId} not yet settled`);
}

// --- rate limits ---------------------------------------------------------------

export const REQUEST_WINDOW_MS = 60 * 60_000;
export const MAX_ROUNDS = 4;

/** §6: at most 1 REQUEST per host per hour. `recent` is that host's REQUEST timestamps (ms). */
export function requestRate(args: { recent: readonly number[]; now: number }): Decision {
  const last = Math.max(-Infinity, ...args.recent.filter((t) => t <= args.now));
  const age = args.now - last;
  if (age < REQUEST_WINDOW_MS)
    return deny("rate.request", `last REQUEST was ${Math.round(age / 1000)}s ago, limit 1/hour`);
  return allow("rate.request", "no REQUEST in the last hour");
}

/**
 * §6: at most 4 negotiation rounds per pair, then auto-decline. `rounds` is how
 * many have already completed, so 4 already-used rounds denies the 5th.
 */
export function roundLimit(args: { rounds: number }): Decision {
  if (args.rounds >= MAX_ROUNDS)
    return deny("rate.rounds", `${args.rounds} rounds used, limit ${MAX_ROUNDS} — auto-decline`);
  return allow("rate.rounds", `round ${args.rounds + 1} of ${MAX_ROUNDS}`);
}
