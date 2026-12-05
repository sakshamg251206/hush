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
import { createSettlement, type Award } from "../apps/agentd/src/settle/index.js";
import { privateKey } from "@hush/hedera";
import { need, needHexKey } from "./env.js";
import { startWeb } from "../apps/web/server.js";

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

/**
 * Grace between the end of the agreed window and the settlement firing. Long
 * enough that a meter reporting the last seconds of a party still lands before
 * the money moves, short enough that nobody waits up for it.
 */
const GRACE_SECONDS = Number(process.env["HUSH_GRACE_SECONDS"] ?? 300);

/**
 * The money. One settlement client per flat this process hosts, because the
 * funds leave *that flat's own* Hedera account and are signed with that flat's
 * own key — a host pays for its own party, and no agent here can spend from a
 * neighbour's account.
 *
 * Built lazily: most flats never host anything, and creating a Hedera client
 * for each of five agents at boot would open five connections to wait on.
 */
const settlements = new Map<string, ReturnType<typeof createSettlement>>();
const settlementFor = (label: string): ReturnType<typeof createSettlement> => {
  let s = settlements.get(label);
  if (!s) {
    s = createSettlement({
      host: { account: need(`HUSH_FLAT_${label}_ID`), key: privateKey(need(`HUSH_FLAT_${label}_KEY`)) },
      treasury: { account: need("HUSH_TREASURY_ID"), key: privateKey(need("HUSH_TREASURY_KEY")) },
      admin: privateKey(need("HEDERA_OPERATOR_KEY")),
      token: need("HUSH_HTS_TOKEN_ID"),
      log: (l) => console.log(`   ${l}`),
    });
    settlements.set(label, s);
  }
  return s;
};

const daemon = createDaemon({
  bus,
  store,
  brain: { llm: picked.llm },
  building,
  agents,
  /**
   * An agreed night becomes money here, and this is the only place in the
   * process that can move any.
   *
   * Where it goes is read from **ENS at this moment**, never from config: a
   * payout address is the neighbour's to change, and §6 refuses to pay an
   * address that does not resolve right now. The schedule is set against the
   * real end of the agreed window, so the transfer fires on its own hours
   * later with every phone asleep — that is the auto-deduction, and it is
   * signed before anybody goes to bed.
   */
  escrow: async ({ dealId, host, prices }) => {
    // The daemon has already claimed this deal exclusively; this callback is
    // only ever reached once per dealId, and hands the claim back if it fails
    // before anything is spent.
    const label = host.split(".")[0] ?? "";
    const settle = settlementFor(label);
    const deal = store.deal(dealId);
    if (!deal) {
      store.releaseEscrow(dealId);
      throw new Error(`${dealId} is not in the local cache, so its end time is unknown`);
    }

    /**
     * The claim is handed back only for failures that provably cost nothing —
     * reading ENS, and checking the recipients. Everything in that first block
     * is a read.
     *
     * Nothing after it is releasable. `openEscrow` is three chain operations
     * (create the account, associate the token, transfer), and a transfer that
     * errors *after submission* may still have landed: from here that is
     * indistinguishable from one that never left. Releasing on it would let a
     * retry open a second escrow and send the money a second time, which is
     * the exact failure the claim exists to prevent. So once the first chain
     * call is made the claim stands, and a deal stuck that way is an
     * operator's problem rather than a lost balance.
     */
    let awards: Award[];
    try {
      awards = await Promise.all(
        prices.map(async (p) => {
          const profile = await directory.profileOf(p.flat);
          return { flat: p.flat, hederaAccount: profile.hedera, amount: p.price, payout: profile.payout, address: profile.agent };
        }),
      );
      // §6, and not a formality: re-resolve every recipient and refuse the lot
      // if one has moved since it agreed.
      settle.checkRecipients(awards, Object.fromEntries(awards.map((a) => [a.flat, a.hederaAccount])));
    } catch (e) {
      store.releaseEscrow(dealId);
      throw e;
    }

    // Past this line the claim is never released. The account id is recorded as
    // soon as it exists, so a failure mid-way still says where the money is.
    const escrow = await settle.openEscrow(
      dealId,
      prices.reduce((s, p) => s + p.price, 0),
      (account) => store.noteEscrow(dealId, account),
    );
    console.log(`   escrow ${escrow.account.toString()}  https://hashscan.io/testnet/account/${escrow.account.toString()}`);

    const endsIn = Math.round((Date.parse(deal.end_ts) - Date.now()) / 1000);
    const expiresIn = Math.max(60, endsIn + GRACE_SECONDS);
    const scheduleId = await settle.scheduleDefault(escrow, awards, expiresIn);
    console.log(`   schedule ${scheduleId.toString()}  https://hashscan.io/testnet/schedule/${scheduleId.toString()}`);
    console.log(`   fires ${Math.round(expiresIn / 60)} min from now, with nobody online`);

    await bus.publish(
      {
        v: 1,
        type: "ESCROWED",
        dealId,
        from: host,
        ts: new Date().toISOString(),
        body: {
          escrowAccount: escrow.account.toString(),
          amount: escrow.amount,
          bond: escrow.bond,
          scheduleId: scheduleId.toString(),
        },
      },
      agents.find((a) => a.config.name === host)!.key,
    );
  },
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
 * The page, in this process.
 *
 * Not a second service: the browser needs the same cache the agents decide
 * from, and the only code that may move money is here. Running them apart is
 * what left HUSH with a dashboard that could replay a night and a script that
 * could hold one, and no way to get from one to the other.
 */
const web = startWeb({
  store,
  bus,
  building,
  topicId: need("HUSH_HCS_TOPIC_ID"),
  control: {
    request: (args) => daemon.request(args),
    pending: () => daemon.pending().map(({ dealId, flat, detail, at }) => ({ dealId, flat, detail, at })),
    approve: (dealId, flat) => daemon.approve(dealId, flat),
    decline: (dealId, flat) => daemon.decline(dealId, flat),
    /**
     * The building, as ENS describes it — including the flats this process runs
     * no agent for. A neighbour is a neighbour whether or not their agent
     * happens to live on this machine, and the page should say which is which
     * rather than quietly listing only ours.
     */
    flats: async () =>
      Promise.all(
        known.map(async (name) => {
          const profile = await directory.profileOf(name);
          const label = name.split(".")[0] ?? name;
          const persona = configs.find((c) => c.flat === label);
          return {
            name,
            label,
            owner: profile.owner,
            hosted: agents.some((a) => a.config.name === name),
            profile,
            ...(persona ? { summary: persona.owner.context } : {}),
          };
        }),
      ),
  },
});

/**
 * Approvals also arrive on stdin: one line, `approve <dealId>` or
 * `decline <dealId>`. The owner's own wallet in the browser is the real answer
 * (it is the only one that proves who is asking); this stays because a terminal
 * is what you have when the browser is the thing that is broken.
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
  web.close();
  for (const s of settlements.values()) s.close();
  bus.close();
  store.close();
  console.log("\nagents stopped.");
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(`\nwatching ${building} — open ${web.url} — ctrl-c to stop`);
