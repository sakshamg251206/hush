import { AccountId, Client, PrivateKey, type Transaction, type TransactionReceipt } from "@hashgraph/sdk";

/**
 * Parse one of our `.env` keys. They are written 0x-prefixed (same shape as the
 * Sepolia keys) but Hedera's parser wants bare hex, hence the strip.
 */
export function privateKey(hex: string): PrivateKey {
  return PrivateKey.fromStringECDSA(hex.replace(/^0x/, ""));
}

/** The one place that knows who the operator is. Testnet only (CLAUDE.md §0.2). */
export function hederaClient(): Client {
  const id = env("HEDERA_OPERATOR_ID");
  return Client.forTestnet().setOperator(AccountId.fromString(id), operatorKey());
}

export function operatorKey(): PrivateKey {
  return privateKey(env("HEDERA_OPERATOR_KEY"));
}

export const mirrorUrl = (): string => env("HEDERA_MIRROR_URL").replace(/\/$/, "");

export function env(key: string): string {
  const v = process.env[key]?.trim();
  if (!v) throw new Error(`${key} is missing from the environment — see .env.example`);
  return v;
}

/**
 * freeze → sign with each extra key → execute → receipt. The operator signs
 * automatically; `signers` are the *other* required keys (token treasury, escrow
 * threshold members, schedule admin), which is where these calls otherwise
 * fail with INVALID_SIGNATURE.
 */
export async function run(
  client: Client,
  tx: Transaction,
  signers: PrivateKey[] = [],
): Promise<TransactionReceipt> {
  let frozen = tx.freezeWith(client);
  for (const k of signers) frozen = await frozen.sign(k);
  const res = await frozen.execute(client);
  return res.getReceipt(client);
}
