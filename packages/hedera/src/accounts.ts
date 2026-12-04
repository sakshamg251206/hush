import { AccountCreateTransaction, AccountId, Client, Hbar, KeyList, type Key } from "@hashgraph/sdk";

export async function createAccount(client: Client, key: Key, initialHbar = 0): Promise<AccountId> {
  const receipt = await (
    await new AccountCreateTransaction()
      // setKey is deprecated in SDK 2.81; setKeyWithoutAlias is the non-EVM-alias form.
      .setKeyWithoutAlias(key)
      .setInitialBalance(new Hbar(initialHbar))
      .execute(client)
  ).getReceipt(client);
  if (!receipt.accountId) throw new Error(`account create returned no accountId (status ${receipt.status})`);
  return receipt.accountId;
}

/**
 * Escrow trust model, CLAUDE.md §7.2: 2-of-3 over host / HUSH settlement / building
 * admin, so no single party can move escrowed money and any two can unstick it.
 */
export function thresholdKey(keys: Key[], threshold: number): KeyList {
  if (threshold < 1 || threshold > keys.length)
    throw new Error(`threshold ${threshold} impossible for ${keys.length} keys`);
  return new KeyList(keys, threshold);
}
