/**
 * agentd.ts — the agents, running.
 *
 * This is the difference between HUSH the demo and HUSH the thing. `demo-run.ts`
 * performs a negotiation from the top of the file to the bottom; this starts
 * agents that sit on the building's topic and answer what arrives, in their own
 * owners' interests, for as long as the process lives. Nothing here knows the
 * story. A request may come at any time, from any flat, or never.
 *
 * Each flat's private situation is read from config/flats/<label>.json and never
 * leaves this process (§13). Each flat's public terms are read from ENS, where
 * its neighbours read them too.
 *
 * Run with: pnpm agentd
 */
import "dotenv/config";
import type { Hex } from "viem";
import { ensClient, listFlats } from "../packages/ens/src/index.js";
import { openStore } from "../apps/agentd/src/store/index.js";
import { liveBus } from "../apps/agentd/src/bus/live.js";
import { createDaemon, ensDirectory } from "../apps/agentd/src/daemon.js";
import { loadFlatConfigs } from "../apps/agentd/src/config.js";
import { pickLlm } from "../apps/agentd/src/brain/llm.js";
import type { AgentConfig } from "../apps/agentd/src/agent/index.js";
import { need, needHexKey } from "./env.js";

const building = need("HUSH_BUILDING_NAME");
const configs = loadFlatConfigs(new URL("../config/flats", import.meta.url).pathname);
const ens = ensClient(need("SEPOLIA_RPC_URL"));
const directory = ensDirectory(ens, building);

const known = await listFlats(ens, building);
const agents = await Promise.all(
  configs.map(async (c) => {
    const name = `${c.flat}.${building}`;
    if (!known.includes(name))
      throw new Error(`${name} is not in ${building}'s hush.flats record — register it before running its agent`);
    const config: AgentConfig = {
      name,
      building,
      profile: await directory.profileOf(name),
      owner: c.owner,
      budget: c.budget,
      cap: c.cap,
    };
    return { config, key: needHexKey(`HUSH_AGENT_${c.flat}_PK`) as Hex };
  }),
);

const store = openStore();
const bus = liveBus({ store });
const picked = pickLlm();
console.log(`brain: ${picked.source}`);

const rules = await directory.rules();
const daemon = createDaemon({
  bus,
  store,
  brain: { llm: picked.llm },
  building,
  agents,
  // Money is deliberately not wired in yet: an agreed deal is announced and
  // held rather than funded, because `settle/` needs the host's Hedera key and
  // deciding which process may spend is a separate decision from deciding what
  // the agents conclude.
});

const stop = await daemon.start((config) => ({
  config,
  brain: { llm: picked.llm },
  flats: known,
  profileOf: (name) => directory.profileOf(name),
  rules,
  history: (dealId) => store.messages(dealId),
}));

/**
 * Approvals arrive on stdin for now: one line, `approve <dealId>` or
 * `decline <dealId>`. A phone notification is the real answer and this is the
 * same decision made from a terminal — what matters is that the agent stopped.
 */
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  for (const line of String(chunk).split("\n").map((l) => l.trim()).filter(Boolean)) {
    const [verb, dealId] = line.split(/\s+/);
    const held = daemon.pending().filter((p) => p.dealId === dealId);
    if (!held.length) {
      console.log(`nothing held for ${dealId ?? "(no deal given)"}; pending: ${daemon.pending().map((p) => p.dealId).join(", ") || "none"}`);
      continue;
    }
    for (const p of held) {
      if (verb === "approve") void daemon.approve(p.dealId, p.flat);
      else if (verb === "decline") console.log(daemon.decline(p.dealId, p.flat) ? `declined ${p.dealId}` : `nothing to decline`);
      else console.log(`say "approve <dealId>" or "decline <dealId>"`);
    }
  }
});

const shutdown = (): void => {
  stop();
  bus.close();
  store.close();
  console.log("\nagents stopped.");
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(`\nwatching ${building} — ctrl-c to stop`);
