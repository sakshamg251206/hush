/**
 * apps/web — the dashboard, served by Node's own http module.
 *
 * Deliberately not Next.js: this page shows a public append-only log and a few
 * numbers. The store is the read model, so a static file plus two JSON endpoints
 * is the whole requirement, with no build step, no framework and no dependency
 * that could break on demo night.
 *
 * Run with: pnpm web   (then open http://localhost:4600)
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { openStore } from "../agentd/src/store/index.js";
import { liveBus } from "../agentd/src/bus/live.js";
import "../../scripts/env.js";

const PORT = Number(process.env["PORT"] ?? 4600);
const here = new URL(".", import.meta.url).pathname;
const store = openStore();

/**
 * The dashboard owns no state. HCS is the source of truth (§4.3), so the page
 * replays the building's whole topic into a fresh cache on boot and then polls
 * for new messages — which is why it can show a deal it never saw happen, and
 * why every message it displays has been signature-checked on the way in.
 */
const bus = liveBus({ store });
const ready = bus
  .rebuild()
  .then(({ accepted, drops }) => {
    console.log(`replayed ${accepted.length} messages from HCS; dropped ${JSON.stringify(drops)}`);
    bus.subscribe(() => {}, 3_000);
  })
  .catch((err: unknown) => {
    // A dead mirror node must not take the page down: it serves what it has.
    console.error(`replay failed — serving an empty cache: ${String(err)}`);
  });

const json = (body: unknown): [number, Record<string, string>, string] => [
  200,
  { "content-type": "application/json", "cache-control": "no-store" },
  JSON.stringify(body),
];

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  void (async () => {
    try {
      await ready;
      if (url.pathname === "/") {
        const html = await readFile(join(here, "index.html"), "utf8");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
        return;
      }
      if (url.pathname === "/api/context") {
        // The page needs the building's name and topic to link out to HashScan.
        const [status, headers, body] = json({
          building: process.env["HUSH_BUILDING_NAME"] ?? null,
          topicId: process.env["HUSH_HCS_TOPIC_ID"] ?? null,
        });
        res.writeHead(status, headers).end(body);
        return;
      }
      if (url.pathname === "/api/deals") {
        // Newest first: the demo always wants the run that is happening now.
        const messages = store.messages();
        const deals = new Map<string, { dealId: string; host: string; status: string; messages: number }>();
        for (const m of messages) {
          if (!m.deal_id) continue;
          const d = store.deal(m.deal_id);
          if (!d) continue;
          const seen = deals.get(m.deal_id);
          if (seen) seen.messages += 1;
          else deals.set(m.deal_id, { dealId: d.deal_id, host: d.host, status: d.status, messages: 1 });
        }
        const [status, headers, body] = json([...deals.values()].reverse());
        res.writeHead(status, headers).end(body);
        return;
      }
      if (url.pathname === "/api/deal") {
        const dealId = url.searchParams.get("id") ?? "";
        const [status, headers, body] = json({
          deal: store.deal(dealId) ?? null,
          messages: store.messages(dealId).map((m) => ({
            seq: m.seq,
            type: m.type,
            from: m.sender,
            to: m.recipient,
            ts: m.msg_ts,
            // The raw bytes are what was signed; the page shows the body only.
            body: safeBody(m.raw),
          })),
          readings: store.readings(dealId),
          dropped: store.dropped().map((m) => ({ seq: m.seq, reason: m.drop_reason })),
        });
        res.writeHead(status, headers).end(body);
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain" }).end(String(err));
    }
  })();
});

function safeBody(raw: string): unknown {
  try {
    return (JSON.parse(raw) as { body?: unknown }).body ?? null;
  } catch {
    return null;
  }
}

server.listen(PORT, () => {
  console.log(`HUSH dashboard  http://localhost:${PORT}`);
  console.log(`replaying the building topic from HCS…`);
});
