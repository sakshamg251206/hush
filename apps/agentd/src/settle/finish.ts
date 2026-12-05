/**
 * settle/finish — what happens after the schedule fires.
 *
 * The Hedera schedule moves the hUSDC on its own, with nobody online. Three
 * things are still owed at that moment, and all three used to live only in the
 * demo script: a neighbour whose ENS record asks for a different token has to
 * be swapped and paid on Sepolia, the public log has to say what happened, and
 * each agent has to write its own reputation.
 *
 * The I/O is injected. What is left here is the arithmetic and the ordering,
 * which is the part worth testing: who gets paid on which chain, and whether
 * the receipt adds up.
 */
import type { Award } from "./index.js";

export type Swap = { flat: string; token: string; amountIn: number; amountOut: string; tx: string };

export type Payout = { to: string; amount: number; chain: "hedera" | "sepolia"; token: string; tx: string };

/**
 * Split a settlement into the legs that are already done and the legs that are
 * still owed on another chain.
 *
 * `hedera` awards were paid by the schedule itself, so their "tx" is the
 * schedule that moved them. `sepolia` awards were paid *to the HUSH treasury*
 * on Hedera by that same schedule (see `splitTx`), and the treasury now owes
 * them a token on Sepolia — which is the hackathon bridge README discloses, and
 * the reason the two legs share one `dealId`.
 */
export function legs(awards: readonly Award[]): { onHedera: Award[]; owedOnSepolia: Award[] } {
  return {
    onHedera: awards.filter((a) => a.payout.chain === "hedera"),
    owedOnSepolia: awards.filter((a) => a.payout.chain === "sepolia"),
  };
}

/**
 * The SETTLED body (§4.2), assembled from what actually happened rather than
 * from what was planned.
 *
 * It throws if a Sepolia award has no swap to point at. A receipt that silently
 * omits a payout is worse than no receipt: the log would read as if the deal
 * completed while a neighbour's money sat in the treasury, and the log is the
 * only thing anybody can audit.
 */
export function settledBody(args: {
  awards: readonly Award[];
  scheduleId: string;
  swaps: readonly Swap[];
  refund: number;
}): { payouts: Payout[]; refund: number } {
  const { onHedera, owedOnSepolia } = legs(args.awards);
  const byFlat = new Map(args.swaps.map((s) => [s.flat, s]));
  const payouts: Payout[] = onHedera.map((a) => ({
    to: a.flat,
    amount: a.amount,
    chain: "hedera" as const,
    token: "hUSDC",
    tx: args.scheduleId,
  }));
  for (const a of owedOnSepolia) {
    const swap = byFlat.get(a.flat);
    if (!swap)
      throw new Error(
        `${a.flat} asked to be paid on Sepolia but no swap was recorded — refusing to publish a receipt that omits it`,
      );
    payouts.push({ to: a.flat, amount: a.amount, chain: "sepolia", token: swap.token, tx: swap.tx });
  }
  return { payouts, refund: args.refund };
}

/**
 * This flat's new reputation after one more deal.
 *
 * `deals` always grows; `kept` grows for everyone who did not break it. Kept can
 * never exceed deals — the ENS `Rep` schema refuses a record where it does, so
 * getting this wrong is a failed transaction rather than a flattering lie.
 */
export function nextRep(
  current: { deals: number; kept: number; violations: number },
  kept: boolean,
): { deals: number; kept: number; violations: number } {
  return {
    deals: current.deals + 1,
    kept: current.kept + (kept ? 1 : 0),
    violations: current.violations + (kept ? 0 : 1),
  };
}
