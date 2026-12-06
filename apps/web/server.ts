/**
 * apps/web — HUSH's front door, served by Node's own http module.
 *
 * Deliberately not Next.js: there is no build step, no framework and no
 * dependency that can break on demo night.
 *
 * It is **not a separate service**. `startWeb` is called from inside the agent
 * daemon (`scripts/agentd.ts`), so the page, the agents and the keys are one
 * process sharing one cache. That is not a shortcut — it is the fix for the
 * worst thing about the previous arrangement, where a read-only dashboard
 * replayed the topic in one process while the only code that could actually
 * *start* anything lived in a script nobody could reach from a browser. There
 * was a demo and there was a daemon, and they were different products.
 *
 * What the browser may do here is deliberately narrow:
 *   - read the public log (anyone),
 *   - prove with a wallet signature that it owns a flat (anyone),
 *   - and then, only for that flat: ask for a night, approve or refuse a held
 *     deal, and post meter readings.
 *
 * No private key ever reaches the browser, and no endpoint spends money without
 * a signature from the wallet that ENS says owns the flat.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { verifyMessage, type Address } from "viem";
import type { Store } from "../agentd/src/store/index.js";
import type { Bus } from "../agentd/src/bus/index.js";
import { windows, readingMessage, type Sample } from "../agentd/src/meter/index.js";
import { needHexKey } from "../../scripts/env.js";

/**
 * What the page is allowed to ask the daemon to do. Narrow on purpose: the
 * server does not reach into the daemon, it is handed exactly these four verbs.
 */
export type Control = {
  request(args: {
    flat: string;
    start: string;
    end: string;
    maxDb: number;
    kind: "party" | "renovation" | "music";
    budget?: number;
  }): Promise<{ dealId: string }>;
  pending(): { dealId: string; flat: string; detail: string; at: number }[];
  approve(dealId: string, flat: string): Promise<boolean>;
  decline(dealId: string, flat: string): boolean;
  /**
   * Preview only (`pnpm web:preview`): make this wallet the sample owner of a
   * flat so the sign-in can be tried with any wallet. The live daemon never
   * provides it, and the route below does not exist without it.
   */
  previewClaim?(address: string): { flat: string };
  /** Public terms of every flat in the building, from ENS. Drives the whole UI. */
  flats(): Promise<
    {
      name: string;
      label: string;
      owner?: string | undefined;
      hosted: boolean;
      profile: unknown;
      summary?: string;
    }[]
  >;
};

export type WebDeps = {
  store: Store;
  bus: Bus;
  /** Absent in a read-only deployment: the page then shows the log and nothing else. */
  control?: Control;
  port?: number;
  host?: string;
  building: string;
  topicId: string;
  log?: (line: string) => void;
  /** Set only by `pnpm web:preview`: the page labels everything as sample data. */
  preview?: boolean;
};

const STATIC: Record<string, { file: string; type: string }> = {
  "/app.css": { file: "app.css", type: "text/css; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
};

const SESSION_MS = 60 * 60_000;
const NONCE_MS = 5 * 60_000;

type Session = { flat: string; address: Address; at: number };

export function startWeb(deps: WebDeps): { close(): void; url: string } {
  const PORT = deps.port ?? Number(process.env["PORT"] ?? 4600);
  const HOST = deps.host ?? process.env["HUSH_WEB_HOST"] ?? "127.0.0.1";
  const here = new URL(".", import.meta.url).pathname;
  const log = deps.log ?? ((l: string) => console.log(l));
  const { store, bus, control } = deps;

  /**
   * Nonces and sessions are in memory and die with the process, which is the
   * right lifetime: a session is permission to spend an owner's money, and
   * surviving a restart is not a feature anybody asked for.
   */
  const nonces = new Map<string, { flat: string; address: Address; message: string; at: number }>();
  const sessions = new Map<string, Session>();
  const sweep = (): void => {
    const now = Date.now();
    for (const [k, v] of nonces) if (now - v.at > NONCE_MS) nonces.delete(k);
    for (const [k, v] of sessions) if (now - v.at > SESSION_MS) sessions.delete(k);
  };

  /**
   * The names this server answers a privileged request on. Loopback by default;
   * HUSH_WEB_HOST adds whatever you deliberately exposed it as, so serving to a
   * phone works but `evil.example` pointed at 127.0.0.1 does not.
   *
   * HUSH_PUBLIC_HOST exists because HUSH_WEB_HOST cannot do this job alone: it is
   * also the *bind* address (see HOST above). Behind a tunnel the two are
   * necessarily different — the socket stays on 127.0.0.1 and the name in the
   * browser's `Host` header is something like `x.trycloudflare.com`, which is not
   * an address this machine can bind. So this is the public name(s) only,
   * comma-separated, and it never widens what we listen on.
   *
   * Still an explicit allowlist, for the reason in `sameSite` below: `Host` and
   * `Origin` are both attacker-chooseable, so a fixed list is the only one of
   * the three that is not. A wildcard like `*.trycloudflare.com` would hand every
   * other person's quick tunnel a same-site path to this daemon, so: no wildcards.
   */
  const publicHosts = (process.env["HUSH_PUBLIC_HOST"] ?? "")
    .split(",")
    .map((h) => h.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .filter((h) => h.length > 0);
  const ALLOWED_HOSTS = new Set([
    ...["localhost", "127.0.0.1", "[::1]", process.env["HUSH_WEB_HOST"]]
      .filter((h): h is string => typeof h === "string" && h.length > 0)
      .flatMap((h) => [`${h}:${PORT}`, h]),
    // A tunnel terminates TLS on :443, so the public name arrives without a port.
    ...publicHosts.flatMap((h) => [h, `${h}:${PORT}`, `${h}:443`]),
  ]);

  /**
   * Every POST here either signs with a flat's key or moves a flat's money, so a
   * page you merely happen to be visiting must not reach one. Demanding JSON
   * makes a cross-site `fetch` preflight, and this server answers no preflight.
   *
   * `Host` and `Origin` are both checked against ALLOWED_HOSTS rather than
   * against each other. Comparing them is circular: under DNS rebinding the
   * attacker's page resolves `evil.example` to 127.0.0.1, so the browser treats
   * it as same-origin — no preflight is sent at all — and `Host` and `Origin`
   * agree because the attacker chose both. A fixed list is the only one of the
   * three the attacker does not control.
   *
   * Network position is still not authentication. It never was: that is what the
   * wallet signature below is for.
   */
  /**
   * Is this daemon reachable by anybody but someone at this keyboard?
   *
   * Read off **our own configuration**, never off the request. The first version
   * of this asked "did this request arrive on a public hostname?" by looking at
   * `req.headers.host`, which an attacker writes: against a container bound to
   * 0.0.0.0, `Host: localhost` is in ALLOWED_HOSTS, so it answered "local" and
   * skipped the gate below. A tunnel happened to be saved by Cloudflare
   * rejecting a mismatched Host before it reached us; that is Cloudflare's
   * behaviour, not ours, and a container has nothing equivalent.
   *
   * Two independent ways to be exposed, and both are things we set:
   *   - bound to anything but a loopback address (a container must be, to be
   *     reachable by its own platform's proxy);
   *   - a public hostname is configured, i.e. something is forwarding to us
   *     even though we are still bound to loopback (`pnpm share`).
   */
  const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]", ""]);
  const exposed = !LOOPBACK.has(HOST) || publicHosts.length > 0;

  const sameSite = (req: IncomingMessage): boolean => {
    if (req.headers["content-type"] !== "application/json") return false;
    if (!ALLOWED_HOSTS.has(req.headers.host ?? "")) return false;
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    try {
      return ALLOWED_HOSTS.has(new URL(origin).host);
    } catch {
      return false;
    }
  };

  const sessionOf = (req: IncomingMessage): Session | null => {
    sweep();
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    return (token && sessions.get(token)) || null;
  };

  const readBody = async (req: IncomingMessage, cap = 8192): Promise<string> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > cap) throw new HttpError(413, "body too large");
      chunks.push(c as Buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
  };

  // ---------------------------------------------------------------- sign-in

  /**
   * Who may act for a flat is read from **ENS**, at the moment they ask.
   *
   * `hush.agent` is the key that speaks for a flat; `hush.owner` is the wallet
   * that may tell it what to do. The owner signs a plain-text challenge — no
   * gas, no transaction, no key leaving their wallet — and the server recovers
   * the address and compares it against the record. A flat that publishes no
   * `hush.owner` cannot be hosted from at all; there is no fallback to "well,
   * you reached the port".
   */
  async function nonce(bodyText: string): Promise<unknown> {
    if (!control) throw new HttpError(503, "this server runs no agents");
    const { flat, address } = parse(bodyText, ["flat", "address"]);
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new HttpError(400, "address must be an EVM address");
    const them = (await control.flats()).find((f) => f.name === flat);
    if (!them) throw new HttpError(404, `${flat} is not a flat in ${deps.building}`);
    if (!them.owner)
      throw new HttpError(
        403,
        `${flat} publishes no hush.owner record, so nobody can act for it. Claim it with: pnpm claim ${them.label} ${address}`,
      );
    if (them.owner.toLowerCase() !== address.toLowerCase())
      throw new HttpError(403, `ENS says ${flat} is owned by ${them.owner}, not by ${address}`);

    const n = randomBytes(16).toString("hex");
    const message =
      `${deps.building} asks you to prove you own ${flat}.\n\n` +
      `Signing this lets ${flat}'s agent negotiate and commit its budget on your behalf for one hour. ` +
      `It authorises no transaction and costs no gas.\n\n` +
      `Flat: ${flat}\nWallet: ${address}\nNonce: ${n}\nIssued: ${new Date().toISOString()}`;
    nonces.set(n, { flat, address: address as Address, message, at: Date.now() });
    return { nonce: n, message };
  }

  async function signin(bodyText: string): Promise<unknown> {
    const { nonce: n, signature } = parse(bodyText, ["nonce", "signature"]);
    sweep();
    const challenge = nonces.get(n);
    // One signature per nonce, deleted before verification so a replayed
    // request cannot race a second session out of the same challenge.
    nonces.delete(n);
    if (!challenge) throw new HttpError(400, "that challenge has expired — connect again");
    if (!/^0x[0-9a-fA-F]+$/.test(signature)) throw new HttpError(400, "signature must be hex");
    const ok = await verifyMessage({
      address: challenge.address,
      message: challenge.message,
      signature: signature as `0x${string}`,
    });
    if (!ok) throw new HttpError(403, "that signature is not from the wallet ENS names as the owner");
    const token = randomBytes(24).toString("hex");
    sessions.set(token, { flat: challenge.flat, address: challenge.address, at: Date.now() });
    log(`signed in: ${challenge.address} for ${challenge.flat}`);
    return { token, flat: challenge.flat, address: challenge.address, expiresIn: SESSION_MS };
  }

  // ------------------------------------------------------------ the meter

  /**
   * The meter page measures; the flat's agent signs. A browser cannot hold a
   * flat's agent key, so the page sends the per-second samples it heard and this
   * turns them into the same signed READING the agents publish, through the same
   * `windows()` and `readingMessage()`. The microphone is a new source for the
   * pipeline, not a second pipeline.
   *
   * Readings are evidence about *somebody else's* night, so this is the one
   * privileged endpoint that does not demand a session for the flat it signs
   * for: see the honest limits in README. It still only signs for a flat in this
   * building whose key is already on this machine.
   *
   * On loopback that is a deliberate, documented trade — whoever is at the
   * keyboard already has the keys. Over a tunnel it is a hole: a reading is the
   * *oracle* the violation rule reads, and a violation moves the host's bond to
   * the neighbours, so anyone who found the URL could make a flat's own agent
   * sign 120 dB onto the public topic and redirect somebody's money. Network
   * position was the only thing holding that shut, and a tunnel removes it.
   *
   * So: whenever this daemon is reachable beyond loopback at all — see `exposed`
   * — this route demands the share token that `pnpm share` generates and puts in
   * the meter's link. Not "whenever the request looks public": that decision was
   * made from the Host header once and was trivially forgeable.
   *
   * It fails closed. Exposed with no token configured means no reading is
   * accepted from anywhere, including loopback, which is the safe direction: a
   * meter that stops working is visible, a signing oracle is not.
   *
   * A token keeps the phone meter usable without a wallet signature per
   * 30-second window on a small screen, which is the whole point of sharing it.
   * It is a demo-grade secret, not an identity — the principled fix is a wallet
   * session per reading, bound to the flat, and it is not this.
   */
  async function postSamples(req: IncomingMessage, bodyText: string): Promise<unknown> {
    if (exposed) {
      const expected = process.env["HUSH_SHARE_TOKEN"] ?? "";
      const given = String(req.headers["x-hush-share"] ?? "");
      if (!expected)
        throw new HttpError(
          403,
          "this HUSH is reachable from outside, so it accepts no meter reading without HUSH_SHARE_TOKEN set — start it with `pnpm share`",
        );
      // Same length every time and compared in full: this is a secret.
      if (given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected)))
        throw new HttpError(403, "that share link is not valid for this run — open the /meter link `pnpm share` printed");
    }
    const parsed = JSON.parse(bodyText) as { flat?: unknown; dealId?: unknown; samples?: unknown };
    const flat = String(parsed.flat ?? "");
    const dealId = String(parsed.dealId ?? "");
    const label = flat.split(".")[0] ?? "";
    if (!flat.endsWith(`.${deps.building}`) || !/^[0-9]{1,4}$/.test(label))
      throw new HttpError(400, `flat must be a label in ${deps.building}`);
    if (!store.deal(dealId)) throw new HttpError(404, `no deal ${dealId} on this topic`);
    const raw = Array.isArray(parsed.samples) ? parsed.samples : [];
    // A window is 30 one-second samples; a flush that straddles a boundary spans
    // two. More than that in one request is not a meter, so it is not signed.
    if (!raw.length || raw.length > 60) throw new HttpError(400, "send 1..60 samples");
    const samples = raw.map((x) => {
      const s = x as { ts?: unknown; db?: unknown };
      return { ts: String(s.ts ?? ""), db: Number(s.db) } satisfies Sample;
    });
    // These timestamps become public evidence that a flat's agent signed, and
    // the violation rule counts consecutive windows — so a backdated or
    // far-future sample is not bad input, it is forged evidence. A meter reports
    // what it just heard; anything outside the last two minutes did not.
    const now = Date.now();
    const when = samples.map((s) => Date.parse(s.ts));
    if (when.some((ms) => !Number.isFinite(ms) || ms < now - 120_000 || ms > now + 5_000))
      throw new HttpError(400, "samples must be timestamped within the last two minutes");
    let key: `0x${string}`;
    try {
      key = needHexKey(`HUSH_AGENT_${label}_PK`);
    } catch {
      throw new HttpError(403, `this machine holds no agent key for flat ${label}`);
    }
    const published = [];
    // `windows()` throws on a sample outside 0..140 dB rather than clamping it,
    // so a broken microphone fails loudly instead of posting quiet evidence.
    for (const w of windows(samples)) {
      const res = await bus.publish(readingMessage(dealId, flat, w), key);
      published.push({ maxDb: w.maxDb, avgDb: w.avgDb, n: w.n, seq: res.sequenceNumber, hashscan: res.hashscan });
    }
    return { published };
  }

  // ------------------------------------------------------------- the night

  async function postRequest(req: IncomingMessage, bodyText: string): Promise<unknown> {
    if (!control) throw new HttpError(503, "this server runs no agents");
    const session = sessionOf(req);
    if (!session) throw new HttpError(401, "connect the wallet that owns this flat first");
    const b = JSON.parse(bodyText) as Record<string, unknown>;
    const flat = String(b["flat"] ?? "");
    // The session names the flat; the body does not get to disagree with it.
    if (flat !== session.flat) throw new HttpError(403, `this session acts for ${session.flat}, not ${flat}`);
    const out = await control.request({
      flat,
      start: String(b["start"] ?? ""),
      end: String(b["end"] ?? ""),
      maxDb: Number(b["maxDb"]),
      kind: String(b["kind"] ?? "party") as "party" | "renovation" | "music",
      ...(b["budget"] === undefined || b["budget"] === null ? {} : { budget: Number(b["budget"]) }),
    });
    log(`${session.address} asked for a night as ${flat} → ${out.dealId}`);
    return out;
  }

  /**
   * A held deal, released by a person — the real one, not a playback button.
   *
   * The owner's wallet signature is what releases it, so the agent cannot
   * approve its own request: the key that would publish the commitment and the
   * key that authorises it are different keys, held by different parties, and
   * only one of them is on this machine.
   */
  async function decide(req: IncomingMessage, bodyText: string, verb: "approve" | "decline"): Promise<unknown> {
    if (!control) throw new HttpError(503, "this server runs no agents");
    const session = sessionOf(req);
    if (!session) throw new HttpError(401, "connect the wallet that owns this flat first");
    const { dealId } = parse(bodyText, ["dealId"]);
    const held = control.pending().filter((p) => p.dealId === dealId && p.flat === session.flat);
    if (!held.length) throw new HttpError(404, `nothing is held for ${dealId} on behalf of ${session.flat}`);
    const done = [];
    for (const p of held) done.push(verb === "approve" ? await control.approve(p.dealId, p.flat) : control.decline(p.dealId, p.flat));
    log(`${session.address} ${verb}d ${dealId} for ${session.flat}`);
    return { [verb === "approve" ? "approved" : "declined"]: done.filter(Boolean).length };
  }

  // ---------------------------------------------------------------- routing

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
      try {
        if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/meter")) {
          const html = await readFile(join(here, url.pathname === "/" ? "index.html" : "meter.html"), "utf8");
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
          return;
        }
        // The app's own stylesheet and script. A fixed list, never a path off
        // the URL, so nothing else in this directory (or above it) is servable.
        const asset = req.method === "GET" ? STATIC[url.pathname] : undefined;
        if (asset) {
          const body = await readFile(join(here, asset.file), "utf8");
          res.writeHead(200, { "content-type": asset.type, "cache-control": "no-cache" }).end(body);
          return;
        }

        if (req.method === "POST") {
          if (!sameSite(req)) throw new HttpError(403, "cross-origin");
          const text = await readBody(req);
          const routes: Record<string, () => Promise<unknown>> = {
            "/api/samples": () => postSamples(req, text),
            "/api/nonce": () => nonce(text),
            "/api/signin": () => signin(text),
            "/api/request": () => postRequest(req, text),
            "/api/preview/claim": async () => {
              if (!deps.preview || !control?.previewClaim) throw new HttpError(404, "not found");
              const { address } = parse(text, ["address"]);
              if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new HttpError(400, "address must be an EVM address");
              return control.previewClaim(address);
            },
            "/api/signout": async () => {
              const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
              if (token) sessions.delete(token);
              return { ok: true };
            },
            "/api/approve": () => decide(req, text, "approve"),
            "/api/decline": () => decide(req, text, "decline"),
          };
          const route = routes[url.pathname];
          if (!route) throw new HttpError(404, "not found");
          send(res, 200, await route());
          return;
        }

        /**
         * Everything below is public — ENS records and a public append-only
         * topic — so a page that reads it learns nothing it could not read off
         * HashScan. The Host check is here anyway: it costs one comparison, and
         * "it was only public data" is the sentence that precedes every
         * accidental disclosure.
         */
        if (url.pathname.startsWith("/api/") && !ALLOWED_HOSTS.has(req.headers.host ?? ""))
          throw new HttpError(403, "cross-origin");

        if (url.pathname === "/api/me") {
          // Lets a reload keep the wallet session the owner already signed for,
          // instead of asking for a second signature every time the tab refreshes.
          const s = sessionOf(req);
          send(res, s ? 200 : 401, s ? { flat: s.flat, address: s.address, expiresIn: SESSION_MS - (Date.now() - s.at) } : { error: "no session" });
          return;
        }
        if (url.pathname === "/api/context") {
          send(res, 200, {
            building: deps.building,
            topicId: deps.topicId,
            // Public identifiers only — the same ones the README and HashScan show.
            token: process.env["HUSH_HTS_TOKEN_ID"] ?? null,
            treasury: process.env["HUSH_TREASURY_ID"] ?? null,
            poolId: process.env["HUSH_V4_POOL_ID"] ?? null,
            sepoliaToken: process.env["HUSH_SEPOLIA_USDC"] ?? null,
            preview: deps.preview ?? false,
            // The page hides the organise-a-party panel outright when no agents
            // run here, rather than offering a button that 503s.
            live: !!control,
            signable: Object.keys(process.env)
              .map((k) => /^HUSH_AGENT_([0-9]{1,4})_PK$/.exec(k)?.[1])
              .filter((x): x is string => !!x)
              .sort(),
          });
          return;
        }
        if (url.pathname === "/api/flats") {
          send(res, 200, control ? await control.flats() : []);
          return;
        }
        if (url.pathname === "/api/pending") {
          send(res, 200, control?.pending() ?? []);
          return;
        }
        if (url.pathname === "/api/deals") {
          // Newest first: whoever is looking wants the night happening now.
          const deals = new Map<string, { dealId: string; host: string; status: string; messages: number }>();
          for (const m of store.messages()) {
            if (!m.deal_id) continue;
            const d = store.deal(m.deal_id);
            if (!d) continue;
            const seen = deals.get(m.deal_id);
            if (seen) seen.messages += 1;
            else deals.set(m.deal_id, { dealId: d.deal_id, host: d.host, status: d.status, messages: 1 });
          }
          send(res, 200, [...deals.values()].reverse());
          return;
        }
        if (url.pathname === "/api/deal") {
          const dealId = url.searchParams.get("id") ?? "";
          send(res, 200, {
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
          return;
        }
        throw new HttpError(404, "not found");
      } catch (err) {
        const e = err instanceof HttpError ? err : new HttpError(400, String((err as Error)?.message ?? err));
        send(res, e.status, { error: e.message });
      }
    })();
  });

  server.listen(PORT, HOST, () => log(`HUSH  http://localhost:${PORT}${control ? "" : "  (read-only: no agents in this process)"}`));
  return { close: () => server.close(), url: `http://localhost:${PORT}` };
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const send = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
};

/** Required string fields, or a 400 that names the one that is missing. */
function parse<K extends string>(bodyText: string, keys: readonly K[]): Record<K, string> {
  let b: Record<string, unknown>;
  try {
    b = JSON.parse(bodyText) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "body is not JSON");
  }
  const out = {} as Record<K, string>;
  for (const k of keys) {
    const v = b[k];
    if (typeof v !== "string" || !v) throw new HttpError(400, `${k} is required`);
    out[k] = v;
  }
  return out;
}

function safeBody(raw: string): unknown {
  try {
    return (JSON.parse(raw) as { body?: unknown }).body ?? null;
  } catch {
    return null;
  }
}
