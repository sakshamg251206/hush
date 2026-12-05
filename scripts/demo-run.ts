/**
 * demo-run.ts — the whole HUSH story on live testnets, in about four minutes.
 *
 * §12's script, headless: flat 302 asks for a noise window, its neighbours' agents
 * price it from their own situations, the host counters, money is escrowed on
 * Hedera with a settlement scheduled to fire unattended, the party runs loud past
 * the agreed end, the violation is detected from signed meter readings, the
 * schedule is replaced with one where the host forfeits its bond, the payout goes
 * out — one leg swapped to ETH on Sepolia because that is what the recipient's ENS
 * record asks for — and each agent updates its own reputation with its own key.
 *
 * Everything public happens on the real HCS topic and the real chains. Nothing is
 * mocked. Explorer links are printed as it goes.
 *
 * Run with: pnpm demo
 */
import {
  ensClient,
  resolveFlat,
  listFlats,
  readBuilding,
  setRep,
  type FlatProfile,
} from "../packages/ens/src/index.js";
import { privateKey, AccountId } from "@hush/hedera";
import { openStore } from "../apps/agentd/src/store/index.js";
import { liveBus } from "../apps/agentd/src/bus/live.js";
import { createSettlement, bondFor, type Award } from "../apps/agentd/src/settle/index.js";
import { windows, readingMessage, detectViolation, type Sample } from "../apps/agentd/src/meter/index.js";
import { priceRequest, planHost, type Brain } from "../apps/agentd/src/brain/index.js";
import { persona } from "../apps/agentd/src/brain/personas.js";
import {
  hostCommitment,
  neighbourAccept,
  neighbourCounter,
  effectiveFloor,
  roundLimit,
  requireAllow,
  type Decision,
} from "../apps/agentd/src/guardrails/index.js";
import { quietMinutes } from "../apps/agentd/src/brain/fallback.js";
import { v4Sepolia, NATIVE } from "../packages/uniswap/src/index.js";
import { etherscan, hashscan, need, needHexKey } from "./env.js";
import { getAddress, type Hex } from "viem";

// ---------------------------------------------------------------- cast

/**
 * Four flats, chosen because they exist on **both** chains: `.env` has Hedera
 * accounts for 301/302/402/501/502 but ENS records for 301/302/402/502/201, and
 * reconciling the fifth is not worth demo-night risk.
 */
const HOST = "302";
const NEIGHBOURS = ["402", "301", "502"] as const;

/**
 * The agreed window is a **real late-night slot** — 23:30 to 01:00 UTC — because
 * that is the only kind of request this market is about: the floor in §4.1 is a
 * price *per hour of quiet time*, so a 3pm party is correctly worth nothing and
 * nobody would escrow anything. Deriving the window from wall-clock `now` made
 * the whole demo depend on what time of day it was run, which is no good for a
 * recorded video.
 *
 * Everything else is real time: the readings are published now, and the
 * settlement schedule expires `GRACE_SECONDS` from now. So the *party clock* is
 * compressed and the chain work is not — stated plainly in the output, because a
 * demo that hides which parts are simulated is worthless.
 */
const PARTY_START_UTC = "23:30";
const PARTY_MINUTES = 90;
/**
 * How long the **default** settlement waits before firing. Generous on purpose.
 *
 * It was 45s, and the violation path has to delete that schedule before it
 * executes — but between creating it and deleting it the demo publishes a dozen
 * signed readings to HCS, which takes ~20s and is not under our control. Slip
 * past 45s and `ScheduleDeleteTransaction` fails with SCHEDULE_ALREADY_EXECUTED,
 * the host silently keeps its bond, and the demo dies at step 7 on camera.
 * The *penalty* schedule is the one that has to fire quickly, and it still does
 * (60s, set in `settle.recompute`), so this costs the demo no waiting at all.
 */
const GRACE_SECONDS = 180;
/**
 * The budget is deliberately **below** what the neighbours will ask for between
 * them (345 hUSDC at their published floors). A market where the first number is
 * always affordable is not a market: it is the budget that makes the host's own
 * guardrail deny, and the denial is what makes it negotiate.
 *
 * The cap is lower still, so the total the host ends up with lands in
 * `needs-human` — §10 cut the approval UI, so the script approves it and says so.
 */
const HOST_BUDGET = 300_000_000; // 300 hUSDC in minor units
const HOST_CAP = 250_000_000; // above this the owner decides, not the agent

const line = (s = ""): void => console.log(s);
/** Keep a fallback note to one readable clause; the full error is not the story. */
const short = (notes: readonly string[]): string => {
  const first = notes[0] ?? "no LLM configured";
  const m = /credit balance is too low/.test(first) ? "Anthropic account has no credit" : first;
  return m.length > 70 ? `${m.slice(0, 67)}…` : m;
};
const step = (n: number, title: string): void => line(`\n${"─".repeat(68)}\n${n}. ${title}\n`);

async function main(): Promise<void> {
  const rpcUrl = need("SEPOLIA_RPC_URL");
  const resolver = getAddress(need("HUSH_ENS_RESOLVER"));
  const building = need("HUSH_BUILDING_NAME");
  const client = ensClient(rpcUrl);
  const store = openStore();
  const dealId = `hush-${Date.now()}`;

  line("HUSH — neighbours' agents negotiate noise");
  line(`deal ${dealId} · building ${building} · topic ${need("HUSH_HCS_TOPIC_ID")}`);

  // ---- 1. discovery, from ENS only (§9.2) --------------------------------
  step(1, "Who lives here? (ENS is the only source)");
  const bld = await readBuilding(client, building);
  line(`   ${building}  topic ${bld.topic}  rules ${JSON.stringify(bld.rules)}`);
  const names = await listFlats(client, building);
  line(`   hush.flats → ${names.join(", ")}`);

  /** Real, on-chain profiles. The personas supply only the *private* context. */
  const profiles = new Map<string, FlatProfile>();
  for (const label of [HOST, ...NEIGHBOURS]) {
    const p = await resolveFlat(client, `${label}.${building}`);
    profiles.set(label, p);
    line(
      `   ${label}: floor ${p.floor} ceiling ${p.ceiling} quiet ${p.quiet.weekend} ` +
        `payout ${p.payout.chain}/${p.payout.token} rep ${JSON.stringify(p.rep)}`,
    );
  }

  // ---- 2. the request ----------------------------------------------------
  step(2, `Flat ${HOST} wants a party`);
  const [hh, mm] = PARTY_START_UTC.split(":").map(Number) as [number, number];
  const start = new Date();
  start.setUTCHours(hh, mm, 0, 0);
  const startMs = start.getTime();
  /**
   * `let`, because the host may answer a round of quotes by pulling the end in or
   * moving the window (§5's SHORTEN / MOVE). Everything downstream — the agreed
   * terms, the meter's party clock, the violation rule — reads the window from
   * here, so a re-plan cannot leave one of them holding the old times.
   */
  let request = {
    start: new Date(startMs).toISOString(),
    end: new Date(startMs + PARTY_MINUTES * 60_000).toISOString(),
    maxDb: 85,
    kind: "party" as const,
    budget: HOST_BUDGET,
  };
  const bus = liveBus({ store });
  const agentKey = (label: string): Hex => needHexKey(`HUSH_AGENT_${label}_PK`);

  const published = await bus.publish(
    { v: 1, type: "REQUEST", dealId, from: `${HOST}.${building}`, ts: new Date().toISOString(), body: request },
    agentKey(HOST),
  );
  line(`   REQUEST ${request.start} → ${request.end}, max ${request.maxDb} dB, budget ${HOST_BUDGET}`);
  line(`   (the party window is tonight's real 23:30–01:00 slot; the waiting is compressed,`);
  line(`    the escrow, schedule, readings and payouts are not)`);
  line(`   on HCS: ${published.hashscan}`);

  // ---- 3. the neighbours price it ---------------------------------------
  step(3, "Each agent prices its own owner's peace and quiet");
  // Anthropic if its key is set, else any OpenAI-compatible provider, else the
  // deterministic fallback. Printed, because which one answered changes what the
  // demo is entitled to claim.
  const { pickLlm } = await import("../apps/agentd/src/brain/llm.js");
  const picked = pickLlm();
  const brain: Brain = { llm: picked.llm };
  line(`   brain: ${picked.source}`);

  type Quoted = { label: string; price: number; reason: string; source: string };
  /**
   * One round of quoting: every neighbour prices the window **as it currently
   * stands**. A function rather than a one-shot loop because a host that moves or
   * shortens the window has to ask again — the old prices were for a different
   * night, and reusing them would be the host quietly getting a discount.
   */
  const priceAll = async (): Promise<Quoted[]> => {
    const quotes: Quoted[] = [];
    for (const label of NEIGHBOURS) {
      const profile = profiles.get(label)!;
      const out = await priceRequest(brain, {
        request,
        flat: profile,
        rules: bld.rules,
        owner: persona(label).owner,
      });
      const d = out.decision;
      const source = out.source === "llm" ? "llm" : `fallback: ${short(out.notes)}`;
      if (d.action === "DECLINE") {
        line(`   ${label} DECLINE — "${d.reason}"  [${source}]`);
        await bus.publish(
          { v: 1, type: "DECLINE", dealId, from: `${label}.${building}`, to: `${HOST}.${building}`, ts: new Date().toISOString(), body: { reason: d.reason } },
          agentKey(label),
        );
        continue;
      }
      quotes.push({ label, price: d.price, reason: d.reason, source });
      line(`   ${label} QUOTE ${(d.price / 1e6).toFixed(2)} hUSDC — "${d.reason}"  [${source}]`);
      await bus.publish(
        {
          v: 1,
          type: "QUOTE",
          dealId,
          from: `${label}.${building}`,
          to: `${HOST}.${building}`,
          ts: new Date().toISOString(),
          body: { price: d.price, currency: "USDC", reason: d.reason, ...(d.conditions ? { conditions: d.conditions } : {}) },
        },
        agentKey(label),
      );
    }
    return quotes;
  };
  let quotes = await priceAll();
  line(`   (private owner context never left this process — only prices and shareable reasons did)`);

  // ---- 4. the host decides, inside its guardrails ------------------------
  step(4, "The host agent decides — and the guardrails decide whether it may");

  /** §6: every allow/deny is published, with its rule name, by whoever it binds. */
  const publishGuardrail = async (label: string, d: Decision): Promise<void> => {
    line(`   guardrail ${d.rule}: ${d.decision}${d.detail ? ` — ${d.detail}` : ""}`);
    await bus.publish(
      {
        v: 1,
        type: "GUARDRAIL",
        dealId,
        from: `${label}.${building}`,
        ts: new Date().toISOString(),
        body: { rule: d.rule, decision: d.decision, ...(d.detail ? { detail: d.detail } : {}) },
      },
      agentKey(label),
    );
  };

  /**
   * What each flat will actually be paid, once the haggling stops. Keyed by label,
   * because a counter replaces the price the flat first asked for — and a flat
   * that refuses the counter is removed, not quietly paid the old number.
   */
  const settledPrice = new Map<string, number>();
  const walkedAway: string[] = [];

  for (let round = 1; ; round += 1) {
    const asked = quotes.reduce((s, q) => s + q.price, 0);
    line(
      `   round ${round}: asked ${(asked / 1e6).toFixed(2)} hUSDC, budget ` +
        `${(HOST_BUDGET / 1e6).toFixed(2)}, owner-approval cap ${(HOST_CAP / 1e6).toFixed(2)}`,
    );
    // Published before the plan, because this denial is *why* the host negotiates.
    await publishGuardrail(HOST, hostCommitment({ prices: quotes.map((q) => q.price), budget: HOST_BUDGET, cap: HOST_CAP }));

    const plan = await planHost(brain, {
      request,
      budget: HOST_BUDGET,
      quotes: quotes.map((q) => ({ flat: `${q.label}.${building}`, price: q.price, floor: profiles.get(q.label)!.floor })),
      owner: persona(HOST).owner,
    });
    const d = plan.decision;
    line(`   host plan: ${d.action} — "${d.reason}"  [${plan.source}]`);

    if (d.action === "CANCEL") throw new Error(`the host cancelled: ${d.reason}`);

    if (d.action === "ACCEPT_ALL") {
      for (const q of quotes) settledPrice.set(q.label, q.price);
      break;
    }

    if (d.action === "COUNTER") {
      for (const q of quotes) settledPrice.set(q.label, q.price);
      for (const c of d.counters) {
        const dot = c.flat.indexOf(".");
        const label = dot === -1 ? c.flat : c.flat.slice(0, dot);
        const profile = profiles.get(label);
        // planHost already rejects counters to flats that never quoted; this is the
        // belt to that braces, because the next line spends the owner's money.
        if (!profile) continue;
        requireAllow(roundLimit({ rounds: round }));
        line(`   ${label} is offered ${(c.price / 1e6).toFixed(2)} hUSDC instead`);
        await bus.publish(
          {
            v: 1,
            type: "COUNTER",
            dealId,
            from: `${HOST}.${building}`,
            to: `${label}.${building}`,
            ts: new Date().toISOString(),
            body: { price: c.price },
          },
          agentKey(HOST),
        );

        /**
         * The neighbour's own rule answers, not the host's and not a model's: a
         * counter at or above its published floor is taken, and one below it is
         * refused even though the owner would be better off taking something than
         * nothing. That is the whole point of publishing a floor.
         */
        const qm = quietMinutes(request.start, request.end, profile.quiet);
        const verdict = neighbourCounter({ price: c.price, floor: profile.floor, quietMinutes: qm });
        await publishGuardrail(label, verdict);
        if (verdict.decision === "allow") {
          settledPrice.set(label, c.price);
          await bus.publish(
            {
              v: 1,
              type: "ACCEPT",
              dealId,
              from: `${label}.${building}`,
              to: `${HOST}.${building}`,
              ts: new Date().toISOString(),
              body: { price: c.price, terms: { endBy: request.end, maxDb: request.maxDb } },
            },
            agentKey(label),
          );
          line(`   ${label} takes it`);
        } else {
          settledPrice.delete(label);
          walkedAway.push(label);
          await bus.publish(
            {
              v: 1,
              type: "DECLINE",
              dealId,
              from: `${label}.${building}`,
              to: `${HOST}.${building}`,
              ts: new Date().toISOString(),
              body: { reason: "That is under the floor I publish on ENS." },
            },
            agentKey(label),
          );
          line(`   ${label} walks away — ${verdict.detail}`);
        }
      }
      break;
    }

    /**
     * SHORTEN / MOVE: the host did not argue about price, it changed the night.
     * Every quote is now stale, so the window moves and everyone prices again.
     * `roundLimit` is what stops a model from doing this forever (§6: 4 rounds,
     * then auto-decline) — it throws, which is the auto-decline.
     */
    requireAllow(roundLimit({ rounds: round }));
    request = d.action === "SHORTEN" ? { ...request, end: d.end } : { ...request, start: d.start, end: d.end };
    line(`   window is now ${request.start} → ${request.end}; every agent re-prices it`);
    quotes = await priceAll();
  }

  /**
   * Whatever the host planned, the deal is only *on* for flats that accept, and a
   * neighbour may never accept below its own effective floor (§6). This is the
   * point where an LLM's opinion stops mattering and arithmetic takes over.
   */
  const agreed: Quoted[] = [];
  for (const q of quotes) {
    const price = settledPrice.get(q.label);
    if (price === undefined) continue; // refused the counter above
    const profile = profiles.get(q.label)!;
    const qm = quietMinutes(request.start, request.end, profile.quiet);
    const floor = effectiveFloor(profile.floor, qm);
    const check = neighbourAccept({ price, floor: profile.floor, ceiling: profile.ceiling, quietMinutes: qm });
    line(`   ${q.label}: ${qm} quiet min → floor ${floor}; accept ${price} → ${check.decision}`);
    if (check.decision !== "allow") continue;
    agreed.push({ ...q, price });
    await bus.publish(
      { v: 1, type: "ACCEPT", dealId, from: `${HOST}.${building}`, to: `${q.label}.${building}`, ts: new Date().toISOString(), body: { price, terms: { endBy: request.end, maxDb: request.maxDb } } },
      agentKey(HOST),
    );
  }
  const prices = agreed.reduce((s, q) => s + q.price, 0);
  if (!prices) throw new Error("no flat accepted — nothing to escrow");
  if (walkedAway.length)
    line(`   NOT covered: ${walkedAway.join(", ")} — the party has no licence against them`);

  /**
   * The last gate before any money moves (§6). `needs-human` is a real outcome
   * here, not a theoretical one: §10 cut the approval UI, so the script approves
   * on the owner's behalf and says so out loud. The rule is what matters, and it
   * is the rule that decided a human was needed.
   */
  const gate = hostCommitment({ prices: agreed.map((q) => q.price), budget: HOST_BUDGET, cap: HOST_CAP });
  await publishGuardrail(HOST, gate);
  if (gate.decision === "needs-human") line(`   ↑ a human would decide here; the demo approves for them`);
  else requireAllow(gate);
  line(`   deal is on with ${agreed.map((q) => q.label).join(", ")} for ${(prices / 1e6).toFixed(2)} hUSDC`);

  // ---- 5. escrow + a settlement that needs nobody online -----------------
  step(5, "Money into escrow, settlement scheduled");
  const settle = createSettlement({
    host: { account: need(`HUSH_FLAT_${HOST}_ID`), key: privateKey(need(`HUSH_FLAT_${HOST}_KEY`)) },
    treasury: { account: need("HUSH_TREASURY_ID"), key: privateKey(need("HUSH_TREASURY_KEY")) },
    admin: privateKey(need("HEDERA_OPERATOR_KEY")),
    token: need("HUSH_HTS_TOKEN_ID"),
    log: (l) => line(`   ${l}`),
  });

  /**
   * Where the money goes comes from **ENS**, not from `.env`: `hush.hedera` for
   * the Hedera leg and `hush.agent` for the Sepolia one. It read `.env` before,
   * which made the §6 "no payout to an address not resolved from ENS" rule
   * vacuous — it was comparing a local file against itself — and hid the fact
   * that every `hush.hedera` record on chain still said `0.0.0`.
   */
  const awards: Award[] = agreed.map((q) => {
    const p = profiles.get(q.label)!;
    return {
      flat: `${q.label}.${building}`,
      hederaAccount: p.hedera,
      amount: q.price,
      payout: p.payout,
      address: p.agent,
    };
  });

  const escrow = await settle.openEscrow(dealId, prices);
  line(`   escrow ${escrow.account.toString()}  ${hashscan("account", escrow.account.toString())}`);
  // Real time, not party time: the schedule must fire while the demo is running.
  const expiresIn = GRACE_SECONDS;
  const defaultSchedule = await settle.scheduleDefault(escrow, awards, expiresIn);
  line(`   schedule ${defaultSchedule.toString()}  ${hashscan("schedule", defaultSchedule.toString())}`);
  await bus.publish(
    { v: 1, type: "ESCROWED", dealId, from: `${HOST}.${building}`, ts: new Date().toISOString(), body: { escrowAccount: escrow.account.toString(), amount: escrow.amount, bond: escrow.bond, scheduleId: defaultSchedule.toString() } },
    agentKey(HOST),
  );
  line(`   bond ${(escrow.bond / 1e6).toFixed(2)} hUSDC is the host's stake — it comes back only if the deal is kept`);

  // ---- 6. the party, and the meters ------------------------------------
  step(6, "The party runs loud past the agreed end");
  const affected = agreed.map((q) => `${q.label}.${building}`);
  /**
   * Synthetic levels, as §8's demo mode allows: polite until the agreed end, then
   * 78 dB for two more minutes. The real microphone path feeds the identical
   * pipeline — the violation rule cannot tell the difference, which is the point.
   */
  // The **agreed** end, which is not necessarily the one first asked for: if the
  // host shortened the window, the meters must judge it against what was agreed.
  const agreedEndMs = Date.parse(request.end);
  const samples = (loud: boolean): Sample[] => {
    const out: Sample[] = [];
    for (let t = 0; t < 120; t += 1) {
      const at = agreedEndMs + t * 1_000; // party-clock timestamps, signed and published now
      out.push({ ts: new Date(at).toISOString(), db: loud ? 76 + (t % 5) : 6 + (t % 3) });
    }
    return out;
  };

  const readings: Parameters<typeof detectViolation>[0] = [];
  for (const label of agreed.map((q) => q.label)) {
    const loud = label !== "301"; // 301's meter is honest too, it just does not care
    for (const w of windows(samples(loud))) {
      const msg = readingMessage(dealId, `${label}.${building}`, w);
      const res = await bus.publish(msg, agentKey(label));
      readings.push({ id: res.id, flat: `${label}.${building}`, windowStart: w.windowStart, maxDb: w.maxDb });
    }
    line(`   ${label} posted ${windows(samples(loud)).length} signed 30s windows (peak ${loud ? "~80" : "~8"} dB)`);
  }

  const violation = detectViolation(readings, { end: request.end, maxDb: request.maxDb, affected });
  if (!violation) throw new Error("expected a violation from these readings — the demo's premise failed");
  /**
   * The flat that was kept awake reports it — not the host.
   *
   * `store.authorise` accepts a VIOLATION from the host *or* from a party to the
   * deal, and the host reporting its own offence is the one version no judge and
   * no neighbour would believe. The reporter is picked from the evidence itself,
   * so it is necessarily a flat whose own signed readings prove the case.
   */
  const evidence = new Set(violation.evidence);
  const reporter = readings.find((r) => evidence.has(r.id))?.flat ?? `${HOST}.${building}`;
  const reporterLabel = reporter.slice(0, reporter.indexOf("."));
  line(`   VIOLATION ${violation.rule}, evidence ${violation.evidence.length} readings`);
  line(`   reported by ${reporter}, whose own meter is the evidence`);
  await bus.publish(
    { v: 1, type: "VIOLATION", dealId, from: reporter, ts: new Date().toISOString(), body: { rule: violation.rule, evidence: violation.evidence, penalty: escrow.bond } },
    agentKey(reporterLabel),
  );

  // ---- 7. the schedule is replaced --------------------------------------
  step(7, "The pending settlement is torn up and rewritten");
  const { scheduleId: penaltySchedule, awards: penalised } = await settle.recompute(
    escrow,
    defaultSchedule.toString(),
    awards,
  );
  line(`   ${hashscan("schedule", penaltySchedule.toString())}`);
  for (const a of penalised) line(`   ${a.flat} now gets ${(a.amount / 1e6).toFixed(2)} hUSDC`);

  // ---- 8. it fires by itself -------------------------------------------
  step(8, "Nobody is online. It settles anyway.");
  const { scheduleState } = await import("@hush/hedera");
  const deadline = Date.now() + 180_000;
  let executed: string | null = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10_000));
    const st = await scheduleState(penaltySchedule);
    if (st?.executedTimestamp) {
      executed = st.executedTimestamp;
      break;
    }
    // A deleted schedule will never execute: say so now rather than after 3 minutes.
    if (st?.deleted) throw new Error(`schedule ${penaltySchedule.toString()} was deleted — it can never execute`);
    line(`   waiting for expiry…`);
  }
  if (!executed) throw new Error("the scheduled settlement did not execute in time");
  line(`   executed at ${executed} — no signature was sent after creation`);

  // ---- 9. the cross-chain leg, driven by an ENS record -----------------
  step(9, "402 asked to be paid in ETH, so it is");

  /**
   * §6's last money rule, and the one most easily skipped: re-resolve every
   * recipient from ENS **now** and refuse to pay an address that has moved since
   * the deal was struck. Nothing in this demo moves one — which is precisely why
   * it has to be checked rather than assumed. A stale cached address is how a
   * settlement pays the wrong person while every other rule says allow.
   */
  const resolvedNow: Record<string, string> = {};
  for (const a of penalised) resolvedNow[a.flat] = (await resolveFlat(client, a.flat)).hedera;
  settle.checkRecipients(penalised, resolvedNow);
  line(`   re-resolved ${penalised.length} payout addresses from ENS at settlement time — none had moved`);

  const sepolia = penalised.filter((a) => a.payout.chain === "sepolia");
  const settledPayouts: { to: string; amount: number; chain: "hedera" | "sepolia"; token: string; tx: string }[] = [];
  for (const a of penalised.filter((x) => x.payout.chain === "hedera")) {
    settledPayouts.push({ to: a.flat, amount: a.amount, chain: "hedera", token: "hUSDC", tx: penaltySchedule.toString() });
    line(`   ${a.flat} ← ${(a.amount / 1e6).toFixed(2)} hUSDC on Hedera`);
  }
  if (sepolia.length) {
    const uni = v4Sepolia(rpcUrl, needHexKey("SEPOLIA_TREASURY_PK"));
    const hUSDC = getAddress(need("HUSH_SEPOLIA_USDC"));
    for (const a of sepolia) {
      // Without this, a flat missing `hush.agent` fails as viem's "Address
      // \"402.hush-skyline.eth\" is invalid" three frames down, which says nothing
      // about the actual problem: an incomplete ENS profile.
      if (!a.address)
        throw new Error(`${a.flat} asked to be paid on Sepolia but publishes no hush.agent address in ENS`);
      const to = getAddress(a.address);
      const q = await uni.quote(hUSDC, NATIVE, BigInt(a.amount));
      line(`   ${a.flat} wants ${a.payout.token}: quote ${(a.amount / 1e6).toFixed(2)} hUSDC → ${q.amountOut} wei`);
      const swap = await uni.swapTo(to, hUSDC, NATIVE, BigInt(a.amount));
      line(`   swapped on Uniswap v4: ${etherscan("tx", swap.hash)}`);
      settledPayouts.push({ to: a.flat, amount: a.amount, chain: "sepolia", token: a.payout.token, tx: swap.hash });
    }
  }
  settle.markSettled(dealId);
  await bus.publish(
    { v: 1, type: "SETTLED", dealId, from: `${HOST}.${building}`, ts: new Date().toISOString(), body: { payouts: settledPayouts, refund: 0 } },
    agentKey(HOST),
  );

  // ---- 10. reputation, written by the agents themselves ----------------
  step(10, "Each agent updates its own reputation, with its own key");
  for (const label of [HOST, ...agreed.map((q) => q.label)]) {
    const p = profiles.get(label)!;
    const kept = label === HOST ? p.rep.kept : p.rep.kept + 1;
    const violations = label === HOST ? p.rep.violations + 1 : p.rep.violations;
    const tx = await setRep(rpcUrl, resolver, `${label}.${building}`, { deals: p.rep.deals + 1, kept, violations }, agentKey(label));
    line(`   ${label}.${building} rep → {deals:${p.rep.deals + 1}, kept:${kept}, violations:${violations}}  ${etherscan("tx", tx)}`);
  }

  // ---- what the public log says ----------------------------------------
  step(11, "Everything above is on a public log");
  /**
   * This cache started empty, so the poll replays the building's **entire**
   * topic — every deal anyone has ever done here, re-verified from sequence 1.
   * The drop counts below are therefore the whole log's, not this run's: mostly
   * old setup messages with no `from`, plus one genuinely mis-signed message
   * from an early experiment, which is the verifier earning its keep.
   */
  const polled = await bus.poll();
  const mine = store.messages(dealId);
  line(`   ${store.messages().length} messages on the topic, every one signature-checked`);
  line(`   ${mine.length} of them belong to this deal`);
  line(`   rejected across the whole topic's history: ${JSON.stringify(polled.drops)}`);
  line(`   topic: ${hashscan("topic", need("HUSH_HCS_TOPIC_ID"))}`);
  line(`   escrow: ${hashscan("account", escrow.account.toString())}`);
  line(`\n✓ deal ${dealId} complete.`);
  if (brain.llm === null) line(`  NOTE: prices came from the deterministic §5.1 fallback, not the LLM.`);
  // Close everything that holds a socket, or the process prints its last line and
  // then hangs: the bus's Hedera client keeps Node's event loop alive by itself.
  bus.close();
  settle.close();
  store.close();
}

await main();
