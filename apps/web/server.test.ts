/**
 * The front door's CSRF boundary.
 *
 * Every POST here either signs with a flat's key or moves a flat's money, so the
 * `Host`/`Origin` allowlist in `sameSite` is the only thing between a page you
 * merely happen to be visiting and this daemon. It had no tests at all until
 * HUSH_PUBLIC_HOST was added for tunnelled demos, which widens exactly that
 * boundary — so these pin what the allowlist does and, more importantly, what it
 * still refuses.
 *
 * The POSTs below are refused for two different reasons and the distinction is
 * the whole point: "cross-origin" means the allowlist rejected it, anything else
 * means it got past the allowlist and was refused further in. A test that only
 * checked "did it fail" would pass with the allowlist deleted.
 */
import { request as httpRequest } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { startWeb, type Control } from "./server.js";
import type { Store } from "../agentd/src/store/index.js";
import type { Bus } from "../agentd/src/bus/index.js";

const control: Control = {
  request: async () => ({ dealId: "d1" }),
  pending: () => [],
  approve: async () => true,
  decline: () => true,
  flats: async () => [
    { name: "402.hush-skyline.eth", label: "402", owner: "0x" + "11".repeat(20), hosted: true, profile: {} },
  ],
};
/** Never reached by anything these tests ask for; a Proxy makes that an error, not a silent pass. */
const unreachable = <T,>(what: string): T =>
  new Proxy({} as object, {
    get(_t, prop) {
      throw new Error(`${what}.${String(prop)} should not be reached by a request the allowlist refuses`);
    },
  }) as T;

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
  delete process.env["HUSH_PUBLIC_HOST"];
});

/**
 * A counter, not `Math.random()`. The first version of this file picked a random
 * port per test and failed about one run in ten on a port collision — a flaky
 * security test is worse than no security test, because the next person to see
 * it red learns to re-run instead of to look.
 */
let nextPort = 14600;

const serve = (publicHost?: string): { port: number } => {
  if (publicHost === undefined) delete process.env["HUSH_PUBLIC_HOST"];
  else process.env["HUSH_PUBLIC_HOST"] = publicHost;
  const port = nextPort++;
  const w = startWeb({
    store: unreachable<Store>("store"),
    bus: unreachable<Bus>("bus"),
    control,
    port,
    building: "hush-skyline.eth",
    topicId: "0.0.1",
    log: () => {},
  });
  close = w.close;
  return { port };
};

/**
 * Raw `node:http`, not `fetch`. undici silently drops an attempt to set `Host`,
 * so a fetch-based version of these tests sends `127.0.0.1:<port>` every time,
 * is accepted every time, and passes while asserting nothing at all. The first
 * draft of this file did exactly that. An attacker's browser does set `Host`,
 * so the test has to be able to as well.
 */
const send = (
  port: number,
  opts: { path?: string; method?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const body = opts.body ?? "";
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: opts.path ?? "/api/nonce",
        method: opts.method ?? "POST",
        headers: {
          ...(opts.method === "GET" ? {} : { "content-type": "application/json" }),
          "content-length": Buffer.byteLength(body),
          ...opts.headers,
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });

const post = (port: number, headers: Record<string, string>): Promise<{ status: number; body: string }> =>
  send(port, { headers, body: JSON.stringify({ flat: "402.hush-skyline.eth", address: "0x" + "22".repeat(20) }) });

const TUNNEL = "neighbourly-noise-demo.trycloudflare.com";

describe("the POST allowlist", () => {
  it("accepts loopback with the port, as a browser on this machine sends it", async () => {
    const { port } = serve();
    const r = await post(port, { host: `localhost:${port}` });
    expect(r.body).not.toContain("cross-origin");
  });

  it("refuses a tunnel hostname when HUSH_PUBLIC_HOST is not set", async () => {
    const { port } = serve();
    const r = await post(port, { host: TUNNEL });
    expect(r.status).toBe(403);
    expect(r.body).toContain("cross-origin");
  });

  it("accepts that same hostname once HUSH_PUBLIC_HOST names it", async () => {
    const { port } = serve(TUNNEL);
    const r = await post(port, { host: TUNNEL });
    expect(r.body).not.toContain("cross-origin");
  });

  it("accepts it with :443, which is how a TLS-terminating tunnel may send it", async () => {
    const { port } = serve(TUNNEL);
    const r = await post(port, { host: `${TUNNEL}:443` });
    expect(r.body).not.toContain("cross-origin");
  });

  it("takes a URL or a trailing slash in the env var, not just a bare host", async () => {
    const { port } = serve(`https://${TUNNEL}/`);
    const r = await post(port, { host: TUNNEL });
    expect(r.body).not.toContain("cross-origin");
  });

  it("still refuses a DIFFERENT tunnel on the same domain — no wildcards", async () => {
    const { port } = serve(TUNNEL);
    const r = await post(port, { host: "someone-elses.trycloudflare.com" });
    expect(r.status).toBe(403);
    expect(r.body).toContain("cross-origin");
  });

  it("refuses an allowed Host carrying somebody else's Origin", async () => {
    const { port } = serve(TUNNEL);
    const r = await post(port, { host: TUNNEL, origin: "https://evil.example" });
    expect(r.status).toBe(403);
    expect(r.body).toContain("cross-origin");
  });

  it("accepts an allowed Host with its own Origin", async () => {
    const { port } = serve(TUNNEL);
    const r = await post(port, { host: TUNNEL, origin: `https://${TUNNEL}` });
    expect(r.body).not.toContain("cross-origin");
  });

  it("refuses a rebinding attacker who points his own name at us", async () => {
    const { port } = serve(TUNNEL);
    const r = await post(port, { host: `evil.example:${port}`, origin: `http://evil.example:${port}` });
    expect(r.status).toBe(403);
    expect(r.body).toContain("cross-origin");
  });

  it("demands JSON, so a cross-site form post cannot reach a route", async () => {
    const { port } = serve();
    const r = await send(port, {
      headers: { "content-type": "application/x-www-form-urlencoded", host: `localhost:${port}` },
      body: "flat=402.hush-skyline.eth",
    });
    expect(r.status).toBe(403);
    expect(r.body).toContain("cross-origin");
  });
});

/**
 * `/api/samples` makes a flat's agent sign a meter reading, and a reading is the
 * oracle the violation rule reads — a violation moves the host's bond to the
 * neighbours. It has never demanded a session, which is a documented trade on
 * loopback (whoever is at the keyboard has the keys) and a hole over a tunnel.
 *
 * The bus here is a stub that records instead of publishing: a test for forged
 * evidence must not be able to put forged evidence on the real topic.
 */
describe("meter readings over a public host", () => {
  const published: unknown[] = [];
  const storeStub = { deal: () => ({ deal_id: "d1" }) } as unknown as Store;
  const busStub = {
    publish: async (msg: unknown) => {
      published.push(msg);
      return { sequenceNumber: published.length, hashscan: "x" };
    },
  } as unknown as Bus;

  // postSamples signs each window with the flat's agent key, read from the
  // environment. Without this the "accepts" cases only passed on a machine whose
  // .env held a real key for flat 402, and failed on a fresh clone and in CI.
  // The bus is a stub, so this throwaway key never signs anything real.
  const AGENT_KEY_VAR = "HUSH_AGENT_402_PK";
  const realAgentKey = process.env[AGENT_KEY_VAR];

  const serveMeter = (
    publicHost?: string,
    token?: string,
    bind?: string,
  ): { port: number } => {
    process.env[AGENT_KEY_VAR] = `0x${"11".repeat(32)}`;
    if (publicHost === undefined) delete process.env["HUSH_PUBLIC_HOST"];
    else process.env["HUSH_PUBLIC_HOST"] = publicHost;
    if (token === undefined) delete process.env["HUSH_SHARE_TOKEN"];
    else process.env["HUSH_SHARE_TOKEN"] = token;
    const port = nextPort++;
    const w = startWeb({
      store: storeStub, bus: busStub, control, port,
      // A container must bind a non-loopback address to be reachable at all;
      // that, not the request, is what makes this daemon "exposed".
      ...(bind === undefined ? {} : { host: bind }),
      building: "hush-skyline.eth", topicId: "0.0.1", log: () => {},
    });
    close = w.close;
    return { port };
  };

  const sample = (): string =>
    JSON.stringify({
      flat: "402.hush-skyline.eth",
      dealId: "d1",
      samples: [{ ts: new Date().toISOString(), db: 120 }],
    });

  afterEach(() => {
    published.length = 0;
    delete process.env["HUSH_SHARE_TOKEN"];
    if (realAgentKey === undefined) delete process.env[AGENT_KEY_VAR];
    else process.env[AGENT_KEY_VAR] = realAgentKey;
  });

  it("refuses a reading over a public host when no share token exists", async () => {
    const { port } = serveMeter(TUNNEL);
    const r = await send(port, { path: "/api/samples", headers: { host: TUNNEL }, body: sample() });
    expect(r.status).toBe(403);
    expect(r.body).toContain("HUSH_SHARE_TOKEN");
    expect(published).toHaveLength(0);
  });

  it("refuses a reading over a public host with no token presented", async () => {
    const { port } = serveMeter(TUNNEL, "s3cret-token-value");
    const r = await send(port, { path: "/api/samples", headers: { host: TUNNEL }, body: sample() });
    expect(r.status).toBe(403);
    expect(published).toHaveLength(0);
  });

  it("refuses a reading with the wrong token", async () => {
    const { port } = serveMeter(TUNNEL, "s3cret-token-value");
    const r = await send(port, {
      path: "/api/samples",
      headers: { host: TUNNEL, "x-hush-share": "wrong-token-value!" },
      body: sample(),
    });
    expect(r.status).toBe(403);
    expect(published).toHaveLength(0);
  });

  it("accepts a reading with the right token", async () => {
    const { port } = serveMeter(TUNNEL, "s3cret-token-value");
    const r = await send(port, {
      path: "/api/samples",
      headers: { host: TUNNEL, "x-hush-share": "s3cret-token-value" },
      body: sample(),
    });
    expect(r.status).toBe(200);
    expect(published).toHaveLength(1);
  });

  it("accepts a reading on a purely local run, with no token, as it always has", async () => {
    const { port } = serveMeter(undefined, undefined);
    const r = await send(port, { path: "/api/samples", headers: { host: `localhost:${port}` }, body: sample() });
    expect(r.status).toBe(200);
    expect(published).toHaveLength(1);
  });

  /**
   * The bypass this gate was rewritten for. The first version asked whether the
   * request *looked* public, by reading `Host` — which the sender writes. So
   * `Host: localhost` against an exposed daemon answered "local", skipped the
   * token, and signed whatever it was given. One of these would have passed
   * before and does not now.
   */
  it("refuses a forged `Host: localhost` once a public host is configured", async () => {
    const { port } = serveMeter(TUNNEL, "s3cret-token-value");
    const r = await send(port, { path: "/api/samples", headers: { host: `localhost:${port}` }, body: sample() });
    expect(r.status).toBe(403);
    expect(published).toHaveLength(0);
  });

  it("refuses a forged `Host: localhost` against a container bound to 0.0.0.0", async () => {
    const { port } = serveMeter(undefined, "s3cret-token-value", "0.0.0.0");
    const r = await send(port, { path: "/api/samples", headers: { host: `localhost:${port}` }, body: sample() });
    expect(r.status).toBe(403);
    expect(published).toHaveLength(0);
  });

  it("a container with the token still accepts a proper reading", async () => {
    const { port } = serveMeter(undefined, "s3cret-token-value", "0.0.0.0");
    const r = await send(port, {
      path: "/api/samples",
      headers: { host: `localhost:${port}`, "x-hush-share": "s3cret-token-value" },
      body: sample(),
    });
    expect(r.status).toBe(200);
    expect(published).toHaveLength(1);
  });

  it("fails closed: exposed with no token configured signs nothing, from anywhere", async () => {
    const { port } = serveMeter(undefined, undefined, "0.0.0.0");
    // These two are on the allowlist, so they reach the gate and the gate stops
    // them — which is the behaviour being pinned.
    for (const host of [`localhost:${port}`, "127.0.0.1"]) {
      const r = await send(port, { path: "/api/samples", headers: { host }, body: sample() });
      expect(r.status).toBe(403);
      expect(r.body).toContain("HUSH_SHARE_TOKEN");
    }
    // A hostname nobody allowed never gets that far; refused is refused.
    const far = await send(port, { path: "/api/samples", headers: { host: TUNNEL }, body: sample() });
    expect(far.status).toBe(403);
    expect(published).toHaveLength(0);
  });
});

describe("the public read path", () => {
  it("serves /api/context on an allowed public host", async () => {
    const { port } = serve(TUNNEL);
    const r = await send(port, { path: "/api/context", method: "GET", headers: { host: TUNNEL } });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ building: "hush-skyline.eth", topicId: "0.0.1" });
  });

  it("refuses /api/context on a host nobody allowed", async () => {
    const { port } = serve();
    const r = await send(port, { path: "/api/context", method: "GET", headers: { host: "evil.example" } });
    expect(r.status).toBe(403);
  });
});

describe("the app's own files and session endpoints", () => {
  it("serves exactly the listed assets, and nothing else from the directory", async () => {
    const { port } = serve();
    const h = { host: `localhost:${port}` };
    const css = await send(port, { method: "GET", path: "/app.css", headers: h });
    const js = await send(port, { method: "GET", path: "/app.js", headers: h });
    expect(css.status).toBe(200);
    expect(js.status).toBe(200);
    for (const path of ["/server.ts", "/server.test.ts", "/../../.env", "/app.css/../server.ts"]) {
      const r = await send(port, { method: "GET", path, headers: h });
      expect(r.status, path).toBe(404);
    }
  });

  it("answers /api/me with 401 when no wallet has signed in", async () => {
    const { port } = serve();
    const r = await send(port, { method: "GET", path: "/api/me", headers: { host: `localhost:${port}`, authorization: "Bearer nope" } });
    expect(r.status).toBe(401);
  });

  it("refuses a cross-site sign-out like every other POST", async () => {
    const { port } = serve();
    const r = await send(port, { path: "/api/signout", headers: { host: "evil.example" }, body: "{}" });
    expect(r.status).toBe(403);
    expect(r.body).toContain("cross-origin");
  });
});
