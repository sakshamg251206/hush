/**
 * Record the building's topic into apps/web/snapshot.json, so the dashboard can
 * be published as a static site that anyone can open without our keys.
 *
 * Every message in the snapshot came through the same replay `pnpm web` does:
 * fetched from the Mirror Node, signature-checked against the sender's ENS
 * `hush.agent` record, anything that failed dropped. The snapshot is a copy of
 * that verified view, stamped with when it was taken; the topic stays the source
 * of truth and every line in the page still links to it.
 *
 * Run with: pnpm snapshot   (after `pnpm demo`)
 */
import { writeFile } from "node:fs/promises";
import "./env.js";
import { openStore } from "../apps/agentd/src/store/index.js";
import { liveBus } from "../apps/agentd/src/bus/live.js";
import { context, dealPayload, dealsIndex } from "../apps/web/data.js";

const out = new URL("../apps/web/snapshot.json", import.meta.url);
const store = openStore();
const bus = liveBus({ store });
try {
  const { accepted, drops } = await bus.rebuild();
  console.log(`replayed ${accepted.length} messages from HCS; dropped ${JSON.stringify(drops)}`);
  // The page only tells deals with a story to them; skip half-started runs.
  const deals = dealsIndex(store).filter((d) => d.messages > 4);
  if (!deals.length) throw new Error("no complete deal on the topic yet — run `pnpm demo` first");
  const payloads = Object.fromEntries(deals.map((d) => [d.dealId, dealPayload(store, d.dealId)]));
  const snapshot = { takenAt: new Date().toISOString(), context: context(), deals, payloads };
  await writeFile(out, JSON.stringify(snapshot));
  console.log(`wrote ${out.pathname} — ${deals.length} deals, latest by ${deals[0]!.host} (${deals[0]!.status})`);
} finally {
  bus.close();
}
