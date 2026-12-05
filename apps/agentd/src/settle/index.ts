/**
 * settle/ — escrow, scheduled payout, violation recompute, cross-chain payout.
 *
 * Everything here was proven against testnet before it was written (see
 * `docs/DECISIONS.md` §3): a `waitForExpiry` schedule fires unattended, and a
 * schedule with an admin key can be deleted before expiry and replaced with a
 * different split. This module is the policy on top of those primitives.
 *
 * The money rule, from CLAUDE.md §6: no transfer is signed unless the guardrail
 * layer returned `allow`. `requireAllow` throws, so a missed check is a crash
 * rather than a payment.
 */
import {
  associate,
  createAccount,
  deleteSchedule,
  hederaClient,
  privateKey,
  scheduleTransaction,
  tokenTransfer,
  transfer,
  thresholdKey,
  AccountId,
  TokenId,
  type PrivateKey,
} from "@hush/hedera";
import { requireAllow, settlementSums, settlementRecipients, settlementOnce, type Payout } from "../guardrails/index.js";

/** What a flat is owed, and where it wants it (from its ENS `hush.payout`). */
export type Award = {
  flat: string;
  hederaAccount: string;
  /** integer minor units of hUSDC */
  amount: number;
  payout: { chain: "hedera" | "sepolia"; token: string };
  /** EVM address from ENS, needed only for a Sepolia payout */
  address?: string;
};

export type Escrow = {
  dealId: string;
  account: AccountId;
  /** sum of agreed prices */
  amount: number;
  /** the host's stake against breaking the deal */
  bond: number;
};

/** §7.2: the bond is the host's skin in the game. Default half the price. */
export const BOND_RATIO = 0.5;
export const bondFor = (prices: number): number => Math.round(prices * BOND_RATIO);

export type SettleDeps = {
  /** Host flat's Hedera key — funds the escrow. */
  host: { account: string; key: PrivateKey };
  /** HUSH settlement/treasury key — second member of the escrow threshold key. */
  treasury: { account: string; key: PrivateKey };
  /** Building admin — the third member, and the schedule's admin key. */
  admin: PrivateKey;
  token: string;
  log?: (line: string) => void;
};

export function createSettlement(deps: SettleDeps) {
  const client = hederaClient();
  const token = TokenId.fromString(deps.token);
  const host = { id: AccountId.fromString(deps.host.account), key: deps.host.key };
  const treasury = { id: AccountId.fromString(deps.treasury.account), key: deps.treasury.key };
  const log = deps.log ?? (() => {});
  const settled = new Set<string>();

  /**
   * §7.2: a per-deal account whose key is 2-of-3 (host, HUSH settlement, building
   * admin). No single party — us included — can move the money alone. The flip
   * side, stated plainly in README §13: any *two* of us can.
   */
  async function openEscrow(dealId: string, prices: number, onAccount?: (id: string) => void): Promise<Escrow> {
    const bond = bondFor(prices);
    const key = thresholdKey([host.key.publicKey, treasury.key.publicKey, deps.admin.publicKey], 2);
    const account = await createAccount(client, key, 2);
    /**
     * Tell the caller the account id the moment it exists, before any money is
     * sent to it. This is not bookkeeping: if the transfer below fails after
     * being submitted, nobody can tell from here whether it landed, and the
     * only way to find out — or to get the money back — is to know which
     * account to look at. Without this, a failed transfer leaves funds in an
     * account whose id died with the exception.
     */
    onAccount?.(account.toString());
    // One member key signs; the operator's own signature is the second of the two.
    await associate(client, token, account, host.key);
    await transfer(client, tokenTransfer(token, host.id, account, prices + bond), [host.key]);
    log(`escrow ${account.toString()} funded with ${prices + bond} (${prices} prices + ${bond} bond)`);
    return { dealId, account, amount: prices, bond };
  }

  /**
   * Build the transfer that empties the escrow. Every payout is an explicit leg
   * and the legs must sum to exactly what is in there — `settlementSums` checks
   * it before anything is signed, because a transfer that does not balance is
   * rejected by the network anyway and a transfer that balances *wrongly* is a
   * silent theft.
   *
   * A `sepolia` award is paid to the treasury on Hedera and then forwarded by
   * `payoutSepolia`; §3.2 discloses that bridge.
   */
  function splitTx(escrow: Escrow, awards: readonly Award[], refund: number) {
    const total = escrow.amount + escrow.bond;
    requireAllow(
      settlementSums({
        escrow: total,
        refund,
        payouts: awards.map((a) => ({ to: a.flat, address: a.hederaAccount, amount: a.amount })),
      }),
    );
    let tx: ReturnType<typeof tokenTransfer> | undefined;
    const add = (to: AccountId | string, amount: number): void => {
      if (amount <= 0) return;
      if (!tx) tx = tokenTransfer(token, escrow.account, to, amount);
      // addTokenTransfer sums per account, so later legs are added to the first pair.
      else tx.addTokenTransfer(token, escrow.account, -amount).addTokenTransfer(token, to, amount);
    };
    for (const a of awards) add(a.payout.chain === "sepolia" ? treasury.id : a.hederaAccount, a.amount);
    add(host.id, refund);
    if (!tx) throw new Error(`settlement for ${escrow.dealId} has no payouts and no refund`);
    return tx;
  }

  return {
    openEscrow,

    /**
     * §7.3: the default settlement — neighbours get their price, the host gets
     * its bond back — scheduled to fire at the event's end plus a grace period,
     * with every required signature collected now. Nobody needs to be online.
     */
    async scheduleDefault(escrow: Escrow, awards: readonly Award[], expiresInSeconds: number) {
      const id = await scheduleTransaction(client, splitTx(escrow, awards, escrow.bond), {
        expiresInSeconds,
        adminKey: deps.admin.publicKey,
        signers: [host.key, treasury.key],
        memo: `HUSH ${escrow.dealId} default`,
      });
      log(`default settlement scheduled ${id.toString()}, fires in ${expiresInSeconds}s`);
      return id;
    },

    /**
     * §7.4: the host broke the deal. Delete the pending schedule and replace it
     * with one where the bond goes to the affected neighbours pro rata instead of
     * back to the host. Requires the admin key — which is why §7.3 always sets
     * one, or this would be impossible (`SCHEDULE_IS_IMMUTABLE`).
     */
    async recompute(escrow: Escrow, scheduleId: string, awards: readonly Award[]) {
      const status = await deleteSchedule(client, scheduleId, deps.admin);
      log(`deleted ${scheduleId}: ${status}`);
      const penalised = shareBond(awards, escrow.bond);
      const id = await scheduleTransaction(client, splitTx(escrow, penalised, 0), {
        expiresInSeconds: 60,
        adminKey: deps.admin.publicKey,
        signers: [host.key, treasury.key],
        memo: `HUSH ${escrow.dealId} penalty`,
      });
      log(`penalty settlement scheduled ${id.toString()} — host forfeits ${escrow.bond}`);
      return { scheduleId: id, awards: penalised };
    },

    /** §6: one settlement per dealId, enforced here as well as in the store. */
    markSettled(dealId: string): void {
      requireAllow(settlementOnce({ dealId, settled }));
      settled.add(dealId);
    },

    /** §6: never pay an address that does not resolve from ENS right now. */
    checkRecipients(awards: readonly Award[], resolved: Readonly<Record<string, string>>): void {
      requireAllow(
        settlementRecipients({
          payouts: awards.map((a) => ({ to: a.flat, address: a.hederaAccount, amount: a.amount })),
          resolved,
        }),
      );
    },

    close(): void {
      client.close();
    },
  };
}

/**
 * Spread the forfeited bond across the awards in proportion to what each is
 * already owed, giving any rounding remainder to the largest award so the total
 * is exact. Inexact arithmetic here would fail `settlementSums` — which is the
 * point of checking.
 */
export function shareBond(awards: readonly Award[], bond: number): Award[] {
  const total = awards.reduce((s, a) => s + a.amount, 0);
  if (total <= 0 || bond <= 0) return awards.map((a) => ({ ...a }));
  const out = awards.map((a) => ({ ...a, amount: a.amount + Math.floor((bond * a.amount) / total) }));
  const remainder = bond - out.reduce((s, a, i) => s + (a.amount - (awards[i]?.amount ?? 0)), 0);
  if (remainder > 0) {
    let biggest = 0;
    for (let i = 1; i < out.length; i += 1) if ((out[i]?.amount ?? 0) > (out[biggest]?.amount ?? 0)) biggest = i;
    const target = out[biggest];
    if (target) target.amount += remainder;
  }
  return out;
}
