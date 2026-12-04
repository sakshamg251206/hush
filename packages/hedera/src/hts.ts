import {
  AccountId,
  Client,
  PrivateKey,
  TokenAssociateTransaction,
  TokenCreateTransaction,
  TokenId,
  TokenType,
  TransferTransaction,
} from "@hashgraph/sdk";
import { run } from "./client.js";

/** hUSDC: fungible, 6 decimals, whole supply minted to the treasury (CLAUDE.md §7.1). */
export async function createToken(
  client: Client,
  args: { name: string; symbol: string; decimals: number; initialSupply: number; treasury: AccountId; treasuryKey: PrivateKey },
): Promise<TokenId> {
  const receipt = await run(
    client,
    new TokenCreateTransaction()
      .setTokenName(args.name)
      .setTokenSymbol(args.symbol)
      .setTokenType(TokenType.FungibleCommon)
      .setDecimals(args.decimals)
      .setInitialSupply(args.initialSupply)
      .setTreasuryAccountId(args.treasury),
    [args.treasuryKey],
  );
  if (!receipt.tokenId) throw new Error(`token create returned no tokenId (status ${receipt.status})`);
  return receipt.tokenId;
}

/** An account must opt in before it can hold the token; signed by that account. */
export async function associate(
  client: Client,
  tokenId: TokenId | string,
  accountId: AccountId | string,
  accountKey: PrivateKey,
): Promise<void> {
  await run(
    client,
    new TokenAssociateTransaction().setAccountId(accountId).setTokenIds([tokenId]),
    [accountKey],
  );
}

/** `amount` is integer minor units (6 decimals for hUSDC), never a float. */
export function tokenTransfer(
  tokenId: TokenId | string,
  from: AccountId | string,
  to: AccountId | string,
  amount: number,
): TransferTransaction {
  return new TransferTransaction()
    .addTokenTransfer(tokenId, from, -amount)
    .addTokenTransfer(tokenId, to, amount);
}

export async function transfer(
  client: Client,
  tx: TransferTransaction,
  signers: PrivateKey[] = [],
): Promise<string> {
  return (await run(client, tx, signers)).status.toString();
}
