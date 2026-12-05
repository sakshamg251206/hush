import { createPublicClient, formatEther, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { need, needHexKey, etherscan } from "./env.js";

/**
 * Pre-flight: everything the setup scripts assume. Run this before each of them;
 * a wrong key or an unfunded faucet address is much cheaper to find here.
 */
const MIN_ETH = { owner: 0.03, treasury: 0.05 } as const;

const results: string[] = [];
let failed = false;
const fail = (m: string) => {
  failed = true;
  results.push(`  FAIL  ${m}`);
};
const pass = (m: string) => results.push(`  ok    ${m}`);

// --- Sepolia ---
const client = createPublicClient({ chain: sepolia, transport: http(need("SEPOLIA_RPC_URL")) });
const chainId = await client.getChainId();
chainId === 11155111 ? pass(`RPC is Sepolia, head block ${await client.getBlockNumber()}`) : fail(`RPC chainId is ${chainId}, expected 11155111 (Sepolia)`);

for (const role of ["owner", "treasury"] as const) {
  const account = privateKeyToAccount(needHexKey(`SEPOLIA_${role.toUpperCase()}_PK`));
  const eth = Number(formatEther(await client.getBalance({ address: account.address })));
  const line = `${role} ${account.address} — ${eth} ETH  ${etherscan("address", account.address)}`;
  eth >= MIN_ETH[role] ? pass(line) : fail(`${line}  (needs >= ${MIN_ETH[role]} ETH, use a faucet)`);
}

// --- Hedera ---
const id = need("HEDERA_OPERATOR_ID");
if (!/^\d+\.\d+\.\d+$/.test(id)) fail(`HEDERA_OPERATOR_ID "${id}" is not shaped 0.0.x`);
else {
  const res = await fetch(`${need("HEDERA_MIRROR_URL")}/api/v1/accounts/${id}`);
  if (!res.ok) fail(`Hedera mirror node does not know account ${id} (HTTP ${res.status})`);
  else {
    const { balance } = (await res.json()) as { balance: { balance: number } };
    const hbar = balance.balance / 1e8;
    const line = `hedera operator ${id} — ${hbar} HBAR  https://hashscan.io/testnet/account/${id}`;
    hbar >= 10 ? pass(line) : fail(`${line}  (needs >= 10 HBAR, top up at portal.hedera.com)`);
  }
}
need("HEDERA_OPERATOR_KEY");

// --- Anthropic ---
// Ask the API rather than guess from the prefix: Console issues several key
// shapes (sk-ant-api…, sk-ant-usr…) and they all authenticate the same way.
// Only the server knows whether this key works and has credit.
const anthropic = need("ANTHROPIC_API_KEY");
if (!anthropic.startsWith("sk-ant-")) fail("ANTHROPIC_API_KEY does not start sk-ant-");
else {
  const res = await fetch("https://api.anthropic.com/v1/models?limit=1", {
    headers: { "x-api-key": anthropic, "anthropic-version": "2023-06-01" },
  });
  if (res.ok) {
    const { data } = (await res.json()) as { data: { id: string }[] };
    pass(`ANTHROPIC_API_KEY works — /v1/models returned ${data[0]?.id ?? "no models"}`);
  } else {
    const detail = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message;
    fail(`ANTHROPIC_API_KEY rejected: HTTP ${res.status}${detail ? ` — ${detail}` : ""}`);
  }
}

// --- ENS records agree with the Hedera accounts -------------------------------
/**
 * Every flat's `hush.hedera` must be the account `setup-hedera.ts` actually
 * created. This is the check that was missing: the two setup scripts disagreed on
 * the variable name, every record was published as the placeholder `0.0.0`, and
 * nothing noticed until the §6 settlement guardrail was switched on — three
 * minutes into a live run, after the escrow had already been funded.
 *
 * Skipped rather than failed when the ENS setup has not run yet, so this stays
 * useful as a pre-flight for `setup:ens` itself.
 */
if (!process.env["HUSH_BUILDING_NAME"]?.trim()) {
  results.push("  skip  ENS flat records — HUSH_BUILDING_NAME unset, run setup:ens first");
} else {
  const { ensClient, resolveFlat, listFlats } = await import("../packages/ens/src/index.js");
  const ens = ensClient(need("SEPOLIA_RPC_URL"));
  const building = need("HUSH_BUILDING_NAME");
  try {
    const flats = await listFlats(ens, building);
    for (const name of flats) {
      const label = name.slice(0, name.indexOf("."));
      const expected = process.env[`HUSH_FLAT_${label}_ID`]?.trim();
      const onChain = (await resolveFlat(ens, name)).hedera;
      if (!expected) fail(`${name} publishes hush.hedera ${onChain} but HUSH_FLAT_${label}_ID is unset`);
      else if (onChain !== expected)
        fail(`${name} publishes hush.hedera ${onChain}, but this .env says ${expected} — settlement would be denied`);
      else pass(`${name} → ${onChain}`);
    }
  } catch (err) {
    fail(`could not read ${building}'s flats from ENS: ${err instanceof Error ? err.message : String(err)}`);
  }
}

console.log(results.join("\n"));
process.exit(failed ? 1 : 0);
