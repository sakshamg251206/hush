/**
 * ask.ts — one flat asks its building for a noise window.
 *
 * The whole client side of HUSH: publish a REQUEST and stop. Everything after
 * this — pricing, haggling, agreeing, funding — happens in `agentd`, driven by
 * agents reading the topic. If this script had to do anything else, the agents
 * would not really be autonomous.
 *
 *   pnpm ask 302 23:30 01:00
 */
import "dotenv/config";
import { openStore } from "../apps/agentd/src/store/index.js";
import { liveBus } from "../apps/agentd/src/bus/live.js";
import { need, needHexKey } from "./env.js";

const [label, from = "23:30", to = "01:00"] = process.argv.slice(2);
if (!label) throw new Error("usage: pnpm ask <flat> [start HH:MM] [end HH:MM]");

/** Tonight at HH:MM local, as an instant. Past times mean tomorrow. */
const at = (hhmm: string, base = new Date()): Date => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const d = new Date(base);
  d.setHours(h, m, 0, 0);
  if (d <= base) d.setDate(d.getDate() + 1);
  return d;
};

const building = need("HUSH_BUILDING_NAME");
const start = at(from);
const end = at(to, start);
const dealId = `hush-${Date.now()}`;
const store = openStore();
const bus = liveBus({ store });

const res = await bus.publish(
  {
    v: 1,
    type: "REQUEST",
    dealId,
    from: `${label}.${building}`,
    ts: new Date().toISOString(),
    body: { start: start.toISOString(), end: end.toISOString(), maxDb: 85, kind: "party" },
  },
  needHexKey(`HUSH_AGENT_${label}_PK`),
);

console.log(`asked for ${start.toLocaleString()} → ${end.toLocaleString()}`);
console.log(`deal ${dealId}  seq ${res.sequenceNumber}`);
console.log(res.hashscan);
bus.close();
store.close();
