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
import { windows, readingMessage, type Sample } from "../agentd/src/meter/index.js";
import { needHexKey } from "../../scripts/env.js";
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

/**
 * The meter page measures; the flat's agent signs. A browser cannot hold a flat's
 * agent key — the keys live in .env on this machine — so the page sends the
 * per-second samples it heard and this endpoint turns them into the same signed
 * READING the demo publishes, through the same `windows()` and `readingMessage()`.
 * The microphone is a new source for the pipeline, not a second pipeline.
 *
 * It will only sign for a flat in this building whose key is already in .env, and
 * the server binds to loopback unless HUSH_WEB_HOST says otherwise — put a phone
 * on it and you have deliberately opened a signing oracle to your LAN, because
 * this is a demo instrument, not an API: anyone who can reach the port can post
 * readings as any flat whose key lives here. That is the trust assumption
 * CLAUDE.md §13 already states about meters, made explicit rather than implied.
 */
async function postSamples(body: string): Promise<[number, Record<string, string>, string]> {
  const building = process.env["HUSH_BUILDING_NAME"];
  const parsed = JSON.parse(body) as { flat?: unknown; dealId?: unknown; samples?: unknown };
  const flat = String(parsed.flat ?? "");
  const dealId = String(parsed.dealId ?? "");
  const label = flat.split(".")[0] ?? "";
  if (!building || !flat.endsWith(`.${building}`) || !/^[0-9]{1,4}$/.test(label))
    return json({ error: `flat must be a label in ${building ?? "this building"}` });
  if (!store.deal(dealId)) return json({ error: `no deal ${dealId} on this topic` });
  const raw = Array.isArray(parsed.samples) ? parsed.samples : [];
  // A window is 30 one-second samples; a flush that straddles a boundary spans
  // two. More than that in one request is not a meter, so it is not signed.
  if (!raw.length || raw.length > 60) return json({ error: "send 1..60 samples" });
  const samples = raw.map((x) => {
    const s = x as { ts?: unknown; db?: unknown };
    return { ts: String(s.ts ?? ""), db: Number(s.db) } satisfies Sample;
  });
  // These timestamps become public evidence that a flat's agent signed, and the
  // violation rule counts consecutive windows — so a backdated or far-future
  // sample is not bad input, it is forged evidence. A meter reports what it just
  // heard; anything outside the last two minutes did not come from one.
  const now = Date.now();
  const when = samples.map((s) => Date.parse(s.ts));
  if (when.some((ms) => !Number.isFinite(ms) || ms < now - 120_000 || ms > now + 5_000))
    return json({ error: "samples must be timestamped within the last two minutes" });
  let key: `0x${string}`;
  try {
    key = needHexKey(`HUSH_AGENT_${label}_PK`);
  } catch {
    return json({ error: `this machine holds no agent key for flat ${label}` });
  }
  const published = [];
  // `windows()` throws on a sample outside 0..140 dB rather than clamping it,
  // so a broken microphone fails loudly instead of posting quiet evidence.
  for (const w of windows(samples)) {
    const res = await bus.publish(readingMessage(dealId, flat, w), key);
    published.push({ maxDb: w.maxDb, avgDb: w.avgDb, n: w.n, seq: res.sequenceNumber, hashscan: res.hashscan });
  }
  return json({ published });
}

/**
 * The names this server will answer a signing request on. Loopback by default;
 * HUSH_WEB_HOST adds whatever you deliberately exposed it as, so serving the
 * meter to a phone still works but `evil.example` pointed at 127.0.0.1 does not.
 */
const ALLOWED_HOSTS = new Set(
  ["localhost", "127.0.0.1", "[::1]", process.env["HUSH_WEB_HOST"]]
    .filter((h): h is string => typeof h === "string" && h.length > 0)
    .flatMap((h) => [`${h}:${PORT}`, h]),
);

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
      if (url.pathname === "/meter") {
        const html = await readFile(join(here, "meter.html"), "utf8");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
        return;
      }
      if (url.pathname === "/api/samples" && req.method === "POST") {
        /**
         * This endpoint signs with a flat's agent key, so a page you happen to be
         * visiting must not be able to reach it. Demanding JSON makes a cross-site
         * `fetch` preflight, and this server answers no preflight.
         *
         * `Host` and `Origin` are both checked against ALLOWED_HOSTS rather than
         * against each other. Comparing them is circular: under DNS rebinding the
         * attacker's page resolves `evil.example` to 127.0.0.1, so the browser
         * treats it as same-origin — no preflight is sent at all — and `Host` and
         * `Origin` agree because the attacker chose both. A fixed list is the only
         * one of the three the attacker does not control.
         *
         * Network position is still not authentication: see postSamples.
         */
        const origin = req.headers.origin;
        if (
          req.headers["content-type"] !== "application/json" ||
          !ALLOWED_HOSTS.has(req.headers.host ?? "") ||
          (origin !== undefined && !ALLOWED_HOSTS.has(new URL(origin).host))
        ) {
          res
            .writeHead(403, { "content-type": "application/json", "cache-control": "no-store" })
            .end(JSON.stringify({ error: "cross-origin" }));
          return;
        }
        // 60 samples of {ts,db} is well under 8 KiB. Stop reading rather than
        // buffer whatever a caller feels like sending.
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) {
          size += (c as Buffer).length;
          if (size > 8192) {
            res
              .writeHead(413, { "content-type": "application/json", "cache-control": "no-store" })
              .end(JSON.stringify({ error: "body too large" }));
            req.destroy();
            return;
          }
          chunks.push(c as Buffer);
        }
        const [status, headers, out] = await postSamples(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(status, headers).end(out);
        return;
      }
      if (url.pathname === "/api/flats") {
        // Only flats this machine can actually sign for appear in the meter.
        const names = Object.keys(process.env)
          .map((k) => /^HUSH_AGENT_([0-9]{1,4})_PK$/.exec(k)?.[1])
          .filter((x): x is string => !!x)
          .sort();
        const [status, headers, out] = json({ building: process.env["HUSH_BUILDING_NAME"] ?? null, flats: names });
        res.writeHead(status, headers).end(out);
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

// Loopback by default: /api/samples signs with a flat's agent key, so exposing
// this port is a decision, not a default.
server.listen(PORT, process.env["HUSH_WEB_HOST"] ?? "127.0.0.1", () => {
  console.log(`HUSH dashboard  http://localhost:${PORT}`);
  console.log(`replaying the building topic from HCS…`);
});
