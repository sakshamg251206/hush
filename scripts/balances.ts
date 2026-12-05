/**
 * balances.ts — who can actually pay, and who has been paid.
 *
 * Reads each flat's hUSDC balance from the Mirror Node, using the Hedera
 * account in that flat's own ENS record — the same place settlement reads it.
 * Run it before and after a deal to watch the money move.
 *
 *   pnpm balances
 */
import "dotenv/config";
import { ensClient, listFlats, resolveFlat } from "../packages/ens/src/index.js";
import { need } from "./env.js";

const token = need("HUSH_HTS_TOKEN_ID");
const building = need("HUSH_BUILDING_NAME");
const client = ensClient(need("SEPOLIA_RPC_URL"));

/** hUSDC held by one account, in minor units. 0 when it holds none. */
async function balanceOf(account: string): Promise<number> {
  const url = `https://testnet.mirrornode.hedera.com/api/v1/accounts/${account}/tokens?token.id=${token}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`mirror node ${res.status} for ${account}`);
  const body = (await res.json()) as { tokens?: { balance?: number }[] };
  return body.tokens?.[0]?.balance ?? 0;
}

const hUSDC = (n: number): string => (n / 1e6).toFixed(2).padStart(10);

const names = await listFlats(client, building);
console.log(`hUSDC (${token}) in ${building}\n`);
for (const name of names) {
  const p = await resolveFlat(client, name);
  console.log(`  ${name.padEnd(26)} ${p.hedera.padEnd(12)} ${hUSDC(await balanceOf(p.hedera))}`);
}
const treasury = need("HUSH_TREASURY_ID");
console.log(`  ${"treasury".padEnd(26)} ${treasury.padEnd(12)} ${hUSDC(await balanceOf(treasury))}`);
