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
import { ensClient, listFlats, resolveFlat } from "../packages/ens/src/index.js";
import { openStore } from "../apps/agentd/src/store/index.js";
import { liveBus } from "../apps/agentd/src/bus/live.js";
import { createDaemon, ensDirectory } from "../apps/agentd/src/daemon.js";
import { loadFlatConfigs } from "../apps/agentd/src/config.js";
import { pickWorkingLlm } from "../apps/agentd/src/brain/llm.js";
import type { AgentConfig } from "../apps/agentd/src/agent/index.js";
import { createSettlement, type Award } from "../apps/agentd/src/settle/index.js";
import { legs, nextRep, settledBody, type Swap } from "../apps/agentd/src/settle/finish.js";
import { scheduleState } from "@hush/hedera";
import { resolverOf, setRep } from "../packages/ens/src/index.js";
import { v4Sepolia, NATIVE } from "../packages/uniswap/src/index.js";
import { getAddress } from "viem";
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
const picked = await pickWorkingLlm();
console.log(`brain: ${picked.source}`);
for (const note of picked.notes) console.log(`  not using ${note}`);
if (!picked.llm)
  console.log(
    `  Every price tonight will come from the §5.1 formula. That is a supported mode, not a broken one,\n` +
      `  but "each agent prices its owner's situation" is a much weaker claim when a formula does it.`,
  );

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

/**
 * Deals this process has funded and is still waiting on.
 *
 * In memory, and that is a real limitation rather than an oversight: if the
 * daemon dies mid-party the Hedera schedule still fires on its own — that is
 * the whole point of `waitForExpiry` — but the Sepolia leg and the SETTLED
 * receipt are owed by *this* process and nobody re-derives them. On boot it
 * says which deals are in that state instead of pretending otherwise.
 */
type Watched = {
  escrow: Awaited<ReturnType<ReturnType<typeof createSettlement>["openEscrow"]>>;
  /** What the deal agreed. Never overwritten, so a re-split always starts here. */
  agreed: Award[];
  /** What the current schedule will actually pay. */
  awards: Award[];
  scheduleId: string;
  host: string;
  /** A bond is forfeited once. */
  penalised?: boolean;
};
const watching = new Map<string, Watched>();

const resolver = await resolverOf(ens, building);

/**
 * The last thing anybody is owed: the leg that crosses chains.
 *
 * A neighbour whose ENS `hush.payout` asks for a Sepolia token was paid to the
 * HUSH treasury on Hedera by the schedule, and the treasury owes it a token
 * here. The recipient address is re-resolved from ENS *at this moment* (§6) —
 * never from the cached award — because the one way this pays the wrong person
 * is a stale address that every other rule happily allows.
 */
async function paySepolia(awards: readonly Award[]): Promise<Swap[]> {
  const { owedOnSepolia } = legs(awards);
  if (!owedOnSepolia.length) return [];
  const uni = v4Sepolia(need("SEPOLIA_RPC_URL"), needHexKey("SEPOLIA_TREASURY_PK"));
  const hUSDC = getAddress(need("HUSH_SEPOLIA_USDC"));
  const out: Swap[] = [];
  for (const a of owedOnSepolia) {
    const fresh = await resolveFlat(ens, a.flat);
    if (!fresh.agent)
      throw new Error(`${a.flat} asked to be paid on Sepolia but publishes no hush.agent address in ENS`);
    const to = getAddress(fresh.agent);
    const q = await uni.quote(hUSDC, NATIVE, BigInt(a.amount));
    console.log(`   ${a.flat} wants ${a.payout.token}: quote ${(a.amount / 1e6).toFixed(2)} hUSDC → ${q.amountOut} wei`);
    // swapTo takes the recipient, so the output never rests in the treasury.
    const swap = await uni.swapTo(to, hUSDC, NATIVE, BigInt(a.amount));
    console.log(`   swapped on Uniswap v4  https://sepolia.etherscan.io/tx/${swap.hash}`);
    out.push({ flat: a.flat, token: a.payout.token, amountIn: a.amount, amountOut: String(q.amountOut), tx: swap.hash });
  }
  return out;
}

/**
 * Watch one funded deal to its end, and then close the books.
 *
 * Nothing here signs the settlement: the schedule does that by itself at
 * expiry, which is the behaviour §7.3 exists to demonstrate. This waits for it,
 * pays the cross-chain leg it cannot schedule, and publishes the receipt. The
 * host's own agent publishes SETTLED because the host is the party that funded
 * it; every agent then writes its own `hush.rep` on seeing it.
 */
function watch(dealId: string, expiresInSeconds: number): void {
  /**
   * Wait past the schedule's own expiry, not for a fixed half hour.
   *
   * This was `now + 30 min`, which is fine only while every demo window starts
   * within a few minutes. Ask for a night 36 minutes out and the schedule is
   * set to fire in 48 — so the watcher gave up eighteen minutes before the
   * thing it was waiting for. Hedera still executed the payout on time; the
   * Uniswap leg, the SETTLED receipt and every `hush.rep` write simply never
   * happened, with nothing in the log but one line saying it had stopped.
   */
  const deadline = Date.now() + (expiresInSeconds + 10 * 60) * 1000;
  const tick = async (): Promise<void> => {
    const w = watching.get(dealId);
    if (!w) return;
    const st = await scheduleState(w.scheduleId);
    if (st?.deleted) {
      // Replaced by a penalty schedule; `recompute` has already re-pointed us.
      if (watching.get(dealId)?.scheduleId === w.scheduleId) {
        console.log(`   ${dealId}: schedule ${w.scheduleId} was deleted and not replaced — stopping`);
        watching.delete(dealId);
      }
      return;
    }
    if (!st?.executedTimestamp) {
      if (Date.now() > deadline) {
        console.log(
          `   ${dealId}: schedule ${w.scheduleId} is ${Math.round((Date.now() - deadline) / 60_000)} min past its expiry and has not executed — stopping`,
        );
        watching.delete(dealId);
      }
      return;
    }
    // Claim it before any of the irreversible part, so two ticks cannot both
    // swap and both publish.
    watching.delete(dealId);
    console.log(`\n${dealId}: schedule ${w.scheduleId} executed at ${st.executedTimestamp} — nobody signed anything`);
    const settle = settlementFor(w.host.split(".")[0] ?? "");
    settle.markSettled(dealId);
    const swaps = await paySepolia(w.awards);
    await bus.publish(
      {
        v: 1,
        type: "SETTLED",
        dealId,
        from: w.host,
        ts: new Date().toISOString(),
        body: settledBody({ awards: w.awards, scheduleId: w.scheduleId, swaps, refund: 0 }),
      },
      agents.find((a) => a.config.name === w.host)!.key,
    );
  };
  const timer = setInterval(() => {
    if (!watching.has(dealId)) {
      clearInterval(timer);
      return;
    }
    void tick().catch((e) => console.log(`   ${dealId}: watch failed — ${String(e)}`));
  }, 10_000);
  timer.unref?.();
}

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

    // From here the deal pays itself out. This only waits for it and settles
    // the leg that cannot be scheduled.
    watching.set(dealId, { escrow, agreed: awards, awards, scheduleId: scheduleId.toString(), host });
    watch(dealId, expiresIn);
  },

  /**
   * The host broke its own deal, and the agents said so in public.
   *
   * §7.4: delete the pending schedule and replace it with one where the bond is
   * spread across the flats that were kept awake. This is the host's agent
   * acting against its own owner's money on the strength of signed readings —
   * which is the only reason the bond means anything.
   */
  recompute: async ({ dealId, evidence }) => {
    const w = watching.get(dealId);
    if (!w) {
      console.log(`   ${dealId}: nothing being watched here to re-split (was this deal funded by this process?)`);
      return;
    }
    if (w.penalised) {
      console.log(`   ${dealId}: the bond has already been re-split — not doing it twice`);
      return;
    }
    // Claimed before the first chain call. `recompute` deletes a schedule and
    // creates another; a second pass would delete the *penalty* schedule and
    // re-split an already-penalised split, which `settlementSums` would refuse
    // — leaving the escrow with no schedule at all and the money stuck.
    watching.set(dealId, { ...w, penalised: true });
    const settle = settlementFor(w.host.split(".")[0] ?? "");
    // From the agreed split, never from a penalised one.
    const { scheduleId, awards } = await settle.recompute(w.escrow, w.scheduleId, w.agreed);
    console.log(`   penalty schedule ${scheduleId.toString()}  https://hashscan.io/testnet/schedule/${scheduleId.toString()}`);
    for (const a of awards) console.log(`   ${a.flat} now gets ${(a.amount / 1e6).toFixed(2)} hUSDC (${evidence.length} windows of evidence)`);
    // Re-point the watcher at the replacement, or it waits forever on a
    // schedule that can never execute.
    watching.set(dealId, { ...w, penalised: true, scheduleId: scheduleId.toString(), awards });
  },

  /**
   * Each agent writes its own reputation, with its own key — the delegated ENS
   * write that `setup-ens.ts` proves at setup time, happening for real.
   */
  rep: async ({ flat, kept }) => {
    const label = flat.split(".")[0] ?? "";
    const before = await resolveFlat(ens, flat);
    const next = nextRep(before.rep, kept);
    const tx = await setRep(need("SEPOLIA_RPC_URL"), resolver, flat, next, needHexKey(`HUSH_AGENT_${label}_PK`));
    console.log(`   ${flat} rep → ${JSON.stringify(next)}  https://sepolia.etherscan.io/tx/${tx}`);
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
          /**
           * Public records only. `owner.context` — "exam Sunday", "new baby",
           * "works nights" — is the one thing in HUSH that must never leave the
           * agent host (§13), and an early version of this endpoint served it
           * to anyone who could open the page. The whole privacy claim is that
           * a neighbour's situation stays private while its *price* is public;
           * a listing that explains why 402 is expensive breaks it completely.
           */
          return {
            name,
            label: name.split(".")[0] ?? name,
            owner: profile.owner,
            hosted: agents.some((a) => a.config.name === name),
            profile,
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

/**
 * Deals this building funded and never closed the books on.
 *
 * The watcher above is in memory, so a restart mid-party loses it: the Hedera
 * schedule still fires unattended, but the Sepolia leg and the SETTLED receipt
 * are owed by this process and nothing re-derives them. Saying which deals are
 * in that state is cheap and honest; silently serving a page that shows them as
 * unfinished forever is not.
 */
const unfinished = store
  .messages()
  .filter((m) => m.type === "ESCROWED")
  .map((m) => m.deal_id)
  .filter((id): id is string => !!id && store.deal(id)?.status !== "settled");
if (unfinished.length)
  console.log(
    `\n${unfinished.length} deal(s) on this topic are funded but not settled: ${unfinished.join(", ")}` +
      `\n  Their schedules fire on Hedera by themselves. Any cross-chain leg and receipt they still owe` +
      `\n  were this process's job before it restarted, and are not re-derived.`,
  );

console.log(`\nwatching ${building} — open ${web.url} — ctrl-c to stop`);
