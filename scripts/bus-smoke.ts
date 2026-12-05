/**
 * End-to-end check of the negotiation bus against the live testnet topic.
 *
 *   1. drain whatever is already on the topic (exercises the replay path)
 *   2. flat 302's agent publishes a REQUEST
 *   3. poll it back through the full verifying path and assert it round-trips
 *   4. publish the same message signed by the WRONG key and assert it is dropped
 *
 * Run: pnpm smoke:bus
 */
import { need, needHexKey, hashscan } from "./env.js";
import { openStore } from "../apps/agentd/src/store/index.js";
import { liveBus } from "../apps/agentd/src/bus/live.js";
import type { Unsigned } from "@hush/protocol";

const HOST = "302";
const WRONG = "402";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The mirror node lags consensus by a second or two. Poll, don't panic. */
async function pollFor(
  bus: ReturnType<typeof liveBus>,
  want: string,
  attempts = 10,
): Promise<{ accepted: Awaited<ReturnType<typeof bus.poll>>["accepted"]; drops: Record<string, number> }> {
  const drops: Record<string, number> = {};
  const accepted: Awaited<ReturnType<typeof bus.poll>>["accepted"] = [];
  for (let i = 0; i < attempts; i++) {
    const res = await bus.poll();
    accepted.push(...res.accepted);
    for (const [k, v] of Object.entries(res.drops)) drops[k] = (drops[k] ?? 0) + v;
    if (accepted.length || Object.keys(drops).length) return { accepted, drops };
    process.stdout.write(`  …waiting for ${want} (${i + 1}/${attempts})\n`);
    await sleep(3_000);
  }
  return { accepted, drops };
}

async function main(): Promise<void> {
  const topicId = need("HUSH_HCS_TOPIC_ID");
  const building = need("HUSH_BUILDING_NAME");
  const hostName = `${HOST}.${building}`;
  const hostKey = needHexKey(`HUSH_AGENT_${HOST}_PK`);
  const wrongKey = needHexKey(`HUSH_AGENT_${WRONG}_PK`);

  console.log(`topic ${topicId} → ${hashscan("topic", topicId)}`);
  console.log(`building ${building}, host agent ${hostName}\n`);

  const store = openStore();
  const bus = liveBus({ store, as: hostName });

  console.log("1. draining the topic's history (replay from sequence 1)");
  const history = await bus.poll();
  console.log(
    `   ${history.accepted.length} accepted, drops ${JSON.stringify(history.drops)}, cursor now ${store.lastSeq()}\n`,
  );

  const start = new Date(Date.now() + 3_600_000);
  const request: Unsigned = {
    v: 1,
    type: "REQUEST",
    dealId: `smoke-${Date.now()}`,
    from: hostName,
    ts: new Date().toISOString(),
    body: {
      start: start.toISOString(),
      end: new Date(start.getTime() + 3 * 3_600_000).toISOString(),
      maxDb: 85,
      kind: "party",
    },
  } as Unsigned;

  console.log(`2. ${hostName} publishes REQUEST ${request.dealId}`);
  const pub = await bus.publish(request, hostKey);
  console.log(`   tx ${pub.transactionId} seq ${pub.sequenceNumber}`);
  console.log(`   ${pub.hashscan}`);
  console.log(`   messageId ${pub.id}\n`);

  console.log("3. polling it back through verify()");
  const round = await pollFor(bus, "the REQUEST");
  const got = round.accepted.find((m) => m.dealId === request.dealId);
  if (!got) throw new Error(`REQUEST did not round-trip. drops: ${JSON.stringify(round.drops)}`);
  if (got.from !== hostName || got.type !== "REQUEST") throw new Error(`round-tripped the wrong message: ${got.type}`);
  if (JSON.stringify(got.body) !== JSON.stringify(request.body)) throw new Error("body changed in flight");
  const deal = store.deal(request.dealId);
  if (deal?.host !== hostName) throw new Error("deal was not derived into the cache");
  console.log(`   ✓ accepted, signature verified against ${hostName}'s hush.agent record`);
  console.log(`   ✓ cache: deal ${deal.deal_id} host ${deal.host} status ${deal.status}\n`);

  console.log(`4. publishing the same REQUEST signed by ${WRONG}'s key (forgery)`);
  const forged = await bus.publish({ ...request, dealId: `${request.dealId}-forged` } as Unsigned, wrongKey);
  console.log(`   tx ${forged.transactionId} → ${forged.hashscan}`);
  const bad = await pollFor(bus, "the forgery");
  const row = store.dropped().at(-1);
  if (!row?.drop_reason?.startsWith("signature:"))
    throw new Error(`expected a signature drop, got ${row?.drop_reason ?? "nothing"}`);
  if (bad.accepted.some((m) => m.dealId.endsWith("-forged"))) throw new Error("the forgery was accepted");
  console.log(`   ✓ dropped: ${row.drop_reason}`);
  console.log(`   ✓ drop counters: ${JSON.stringify(store.dropCounts())}`);
  console.log(`   ✓ the dropped bytes are kept as evidence (seq ${row.seq}, ${row.raw.length} bytes)\n`);

  console.log(`all-time cache: ${store.messages().length} accepted, ${store.dropped().length} dropped`);
  console.log(`topic on HashScan: ${hashscan("topic", topicId)}`);

  // `liveBus` owns a Hedera client whose sockets keep Node's event loop alive.
  // This used to be a `process.exit(0)` after main(), which worked but would also
  // have swallowed a failure in anything still pending. Closing is the real fix.
  bus.close();
  store.close();
}

await main();
