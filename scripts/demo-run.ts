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
  effectiveFloor,
  requireAllow,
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
const GRACE_SECONDS = 45;
const HOST_BUDGET = 600_000_000; // minor units of hUSDC = 600 hUSDC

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
  const endMs = startMs + PARTY_MINUTES * 60_000;
  const request = {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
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
  const brain: Brain = { llm: null }; // replaced below if the API is usable
  const { anthropicLlm } = await import("../apps/agentd/src/brain/llm.js");
  brain.llm = anthropicLlm({ apiKey: process.env["ANTHROPIC_API_KEY"] });

  type Quoted = { label: string; price: number; reason: string; source: string };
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
  line(`   (private owner context never left this process — only prices and shareable reasons did)`);

  // ---- 4. the host decides, inside its guardrails ------------------------
  step(4, "The host agent decides — and the guardrails decide whether it may");
  const total = quotes.reduce((s, q) => s + q.price, 0);
  const commitment = hostCommitment({ prices: quotes.map((q) => q.price), budget: HOST_BUDGET, cap: HOST_BUDGET });
  line(`   total asked ${(total / 1e6).toFixed(2)} hUSDC vs budget ${(HOST_BUDGET / 1e6).toFixed(2)}`);
  line(`   guardrail ${commitment.rule}: ${commitment.decision}${commitment.detail ? ` — ${commitment.detail}` : ""}`);
  await bus.publish(
    { v: 1, type: "GUARDRAIL", dealId, from: `${HOST}.${building}`, ts: new Date().toISOString(), body: { rule: commitment.rule, decision: commitment.decision, ...(commitment.detail ? { detail: commitment.detail } : {}) } },
    agentKey(HOST),
  );

  const plan = await planHost(brain, {
    request,
    budget: HOST_BUDGET,
    quotes: quotes.map((q) => ({ flat: `${q.label}.${building}`, price: q.price, floor: profiles.get(q.label)!.floor })),
    owner: persona(HOST).owner,
  });
  line(`   host plan: ${plan.decision.action} — "${plan.decision.reason}"  [${plan.source}]`);

  /**
   * Whatever the host planned, the deal is only *on* for flats that accept, and a
   * neighbour may never accept below its own effective floor (§6). This is the
   * point where an LLM's opinion stops mattering and arithmetic takes over.
   */
  const agreed: Quoted[] = [];
  for (const q of quotes) {
    const profile = profiles.get(q.label)!;
    const qm = quietMinutes(request.start, request.end, profile.quiet);
    const floor = effectiveFloor(profile.floor, qm);
    const check = neighbourAccept({ price: q.price, floor: profile.floor, ceiling: profile.ceiling, quietMinutes: qm });
    line(`   ${q.label}: ${qm} quiet min → floor ${floor}; accept ${q.price} → ${check.decision}`);
    if (check.decision !== "allow") continue;
    agreed.push(q);
    await bus.publish(
      { v: 1, type: "ACCEPT", dealId, from: `${HOST}.${building}`, to: `${q.label}.${building}`, ts: new Date().toISOString(), body: { price: q.price, terms: { endBy: request.end, maxDb: request.maxDb } } },
      agentKey(HOST),
    );
  }
  const prices = agreed.reduce((s, q) => s + q.price, 0);
  if (!prices) throw new Error("no flat accepted — nothing to escrow");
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

  const awards: Award[] = agreed.map((q) => {
    const p = profiles.get(q.label)!;
    return {
      flat: `${q.label}.${building}`,
      hederaAccount: need(`HUSH_FLAT_${q.label}_ID`),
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
  const samples = (loud: boolean): Sample[] => {
    const out: Sample[] = [];
    for (let t = 0; t < 120; t += 1) {
      const at = endMs + t * 1_000; // party-clock timestamps, signed and published now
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
  line(`   VIOLATION ${violation.rule}, evidence ${violation.evidence.length} readings`);
  await bus.publish(
    { v: 1, type: "VIOLATION", dealId, from: `${HOST}.${building}`, ts: new Date().toISOString(), body: { rule: violation.rule, evidence: violation.evidence, penalty: escrow.bond } },
    agentKey(HOST),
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
    line(`   waiting for expiry…`);
  }
  if (!executed) throw new Error("the scheduled settlement did not execute in time");
  line(`   executed at ${executed} — no signature was sent after creation`);

  // ---- 9. the cross-chain leg, driven by an ENS record -----------------
  step(9, "402 asked to be paid in ETH, so it is");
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
      const to = getAddress(a.address ?? a.flat);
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
  const polled = await bus.poll();
  const mine = store.messages(dealId);
  line(`   ${mine.length} messages for this deal on HCS, all signature-checked`);
  line(`   drops this run: ${JSON.stringify(polled.drops)}`);
  line(`   topic: ${hashscan("topic", need("HUSH_HCS_TOPIC_ID"))}`);
  line(`   escrow: ${hashscan("account", escrow.account.toString())}`);
  line(`\n✓ deal ${dealId} complete.`);
  if (brain.llm === null) line(`  NOTE: prices came from the deterministic §5.1 fallback, not the LLM.`);
  settle.close();
  store.close();
}

await main();
