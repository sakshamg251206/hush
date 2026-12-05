import { createPublicClient, formatEther, formatGwei, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { need, needHexKey, etherscan } from "./env.js";

/**
 * Pre-flight: everything the setup scripts assume. Run this before each of them;
 * a wrong key or an unfunded faucet address is much cheaper to find here.
 */
/**
 * Gas a full demo needs from each key, generously rounded up: the owner writes
 * ENS records, the treasury does a v4 swap plus its one-time Permit2 approvals,
 * and each flat's agent writes its own `hush.rep`.
 *
 * Checked against the **live** gas price rather than a fixed ETH figure. Sepolia's
 * base fee moves over five orders of magnitude — it was 0.0005 gwei when this was
 * written, where a `setText` costs 3.8e-8 ETH — so a hardcoded "needs 0.05 ETH"
 * sends you to a faucet while holding a hundred thousand runs' worth of gas, and
 * would still miss a real shortfall if the fee spiked. `HEADROOM` covers a spike
 * between this check and the demo.
 */
const GAS_BUDGET = { owner: 1_500_000n, treasury: 2_500_000n, agent: 300_000n } as const;
const HEADROOM = 20n;

const results: string[] = [];
let failed = false;
const fail = (m: string) => {
  failed = true;
  results.push(`  FAIL  ${m}`);
};
const pass = (m: string) => results.push(`  ok    ${m}`);
/** Not a failure: the run still works, but it works in a weaker way worth seeing. */
const warn = (m: string) => results.push(`  warn  ${m}`);

// --- Sepolia ---
const client = createPublicClient({ chain: sepolia, transport: http(need("SEPOLIA_RPC_URL")) });
const chainId = await client.getChainId();
chainId === 11155111 ? pass(`RPC is Sepolia, head block ${await client.getBlockNumber()}`) : fail(`RPC chainId is ${chainId}, expected 11155111 (Sepolia)`);

const gasPrice = await client.getGasPrice();
const needFor = (gas: bigint): bigint => gas * gasPrice * HEADROOM;
results.push(`  ok    sepolia gas price ${formatGwei(gasPrice)} gwei`);

const checkGas = async (who: string, address: `0x${string}`, gas: bigint): Promise<void> => {
  const have = await client.getBalance({ address });
  const want = needFor(gas);
  const line = `${who} ${address} — ${formatEther(have)} ETH`;
  if (have >= want) pass(line);
  else fail(`${line}, needs ~${formatEther(want)} for ${gas} gas at this price  ${etherscan("address", address)}`);
};

for (const role of ["owner", "treasury"] as const)
  await checkGas(role, privateKeyToAccount(needHexKey(`SEPOLIA_${role.toUpperCase()}_PK`)).address, GAS_BUDGET[role]);

/**
 * The agent keys were not checked at all, and they are the ones that write
 * `hush.rep` in the last step of the demo — the ENS track's headline claim. An
 * agent out of gas fails on camera, at the end, after everything else worked.
 */
for (const label of (process.env["HUSH_FLATS"] ?? "").split(",").map((l) => l.trim()).filter(Boolean)) {
  const pk = process.env[`HUSH_AGENT_${label}_PK`]?.trim();
  if (!pk) continue;
  await checkGas(`agent ${label}`, privateKeyToAccount(pk as `0x${string}`).address, GAS_BUDGET.agent);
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
// An LLM key is optional — no key means the deterministic fallback (§5.1) prices
// every quote, which is a supported state. But it is a weaker demo, so say so
// rather than passing silently.
const anthropic = process.env["ANTHROPIC_API_KEY"] ?? "";
/**
 * The same lookup `openaiLlm` does, including recognising GROQ_API_KEY on its
 * own. A check that looks in different places from the code it checks is worse
 * than no check: this file once reported a working brain while the daemon priced
 * every quote with a formula.
 */
const groqKey = process.env["GROQ_API_KEY"] ?? "";
const llmKey = process.env["HUSH_LLM_KEY"] ?? groqKey;
const llmBase = (
  process.env["HUSH_LLM_BASE_URL"] ?? (llmKey && llmKey === groqKey ? "https://api.groq.com/openai/v1" : "")
).replace(/\/$/, "");
const llmModel = process.env["HUSH_LLM_MODEL"] ?? "";

/**
 * Probe every configured provider with a real completion, in the order the
 * daemon tries them, and say which one would actually price tonight's quotes.
 *
 * This used to check Anthropic against `/v1/models`, which succeeds on a key
 * whose account has no credit — so the check said "ANTHROPIC_API_KEY works",
 * the daemon said "priced by fallback", and the two were both telling the truth
 * about different questions. Three live demo runs were priced by a formula
 * because of it. A brain is only working if it answers a question.
 *
 * It also only ever probed one of the two, so a second configured provider that
 * would have worked was never found.
 */
const brains: { name: string; probe: () => Promise<string | null> }[] = [];
if (anthropic)
  brains.push({
    name: `Anthropic ${anthropic.startsWith("sk-ant-") ? "" : "(key does not start sk-ant-) "}claude-sonnet-5-5`,
    probe: async () => {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": anthropic, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 4, messages: [{ role: "user", content: "ping" }] }),
      });
      if (res.ok) return null;
      const detail = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message;
      return `HTTP ${res.status}${detail ? ` — ${detail}` : ""}`;
    },
  });
if (llmKey) {
  if (!llmBase || !llmModel) fail("HUSH_LLM_KEY is set but HUSH_LLM_BASE_URL or HUSH_LLM_MODEL is missing");
  else
    brains.push({
      name: `${llmBase} ${llmModel}`,
      probe: async () => {
        // Ask the provider rather than trust the id: a renamed model is a 404 at
        // the worst moment, and `scripts/llm-models.ts` exists to avoid that.
        const res = await fetch(`${llmBase}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${llmKey}` },
          body: JSON.stringify({ model: llmModel, max_tokens: 4, messages: [{ role: "user", content: "ping" }] }),
        });
        return res.ok ? null : `HTTP ${res.status} — ${(await res.text()).slice(0, 160)}`;
      },
    });
}

if (!brains.length)
  warn(
    "no LLM key set — every price will come from the deterministic fallback (§5.1). " +
      "Set ANTHROPIC_API_KEY, or HUSH_LLM_BASE_URL + HUSH_LLM_KEY + HUSH_LLM_MODEL.",
  );
else {
  let chosen: string | null = null;
  for (const b of brains) {
    const failed = await b.probe();
    if (failed === null && chosen === null) {
      chosen = b.name;
      pass(`brain: ${b.name} answered a real completion`);
    } else if (failed === null) {
      pass(`${b.name} also answers (unused — ${chosen} comes first)`);
    } else {
      warn(`${b.name} will NOT be used: ${failed}`);
    }
  }
  if (!chosen)
    fail(
      "every configured LLM provider refused a real completion — the agents will price with the " +
        "§5.1 formula, and \"each agent prices its owner's situation\" is a much weaker claim when a formula does it",
    );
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
