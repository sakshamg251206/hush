/**
 * share.ts — put the running HUSH on the public internet for a two-device demo.
 *
 * Why this exists rather than a deployment: the daemon holds every flat's agent
 * key and the Hedera operator key. Deploying it means copying those to somebody
 * else's machine. A tunnel means the keys never move — the socket stays on
 * loopback and Cloudflare forwards to it — which is the right trade for showing
 * a demo from a phone, and the wrong one for anything permanent.
 *
 * Two things make this a script instead of two commands in a README:
 *
 * 1. A quick tunnel's hostname is random and is only known *after* cloudflared
 *    starts, but the daemon needs it at boot — `HUSH_PUBLIC_HOST` is what lets
 *    its CSRF allowlist accept that hostname. So the order is forced: tunnel
 *    first, read the name, then the daemon. Doing it by hand means restarting
 *    the daemon every time the tunnel is restarted, and forgetting to is a
 *    confusing 403 on the phone and nothing in the log.
 * 2. `HUSH_WEB_HOST` cannot do this job, because it is also the bind address.
 *
 * The URL changes every run. That is a property of free quick tunnels, not a
 * bug here: for a permanent name you need a Cloudflare account and a named
 * tunnel, which is out of scope for a hackathon demo.
 *
 *   pnpm share            # tunnel + daemon, prints the public URL
 *   pnpm share --port 4601
 */
import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const PORT = Number(flag("port") ?? process.env["PORT"] ?? 4600);

const children: ChildProcess[] = [];
const stop = (code: number): never => {
  for (const c of children) if (!c.killed) c.kill("SIGTERM");
  process.exit(code);
};
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => stop(0));

const die = (lines: string[]): never => {
  console.error(`\n  ${lines.join("\n  ")}\n`);
  return stop(1);
};

/**
 * Refuse to start a second set of agents. Two daemons on one topic both answer
 * the same REQUEST, so every flat quotes twice and the host's budget guardrail
 * trips on double the bill — and nothing throws, so you find out from the
 * recording. `docs/VIDEO.md` says the same thing; this enforces it.
 */
const already = await new Promise<string>((resolve) => {
  const p = spawn("pgrep", ["-fl", "scripts/agentd"]);
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.on("close", () => resolve(out.trim()));
});
if (already)
  die([
    "A daemon is already running — two on one topic will both answer every request:",
    ...already.split("\n").map((l) => `  ${l}`),
    "",
    "Either share that one instead (it is already serving; you only need the tunnel),",
    "or stop it first:   pkill -f \"scripts/agentd\"",
  ]);

console.log(`\nHUSH · share\n\n  opening a tunnel to localhost:${PORT} …`);

const tunnel = spawn("cloudflared", ["tunnel", "--url", `http://localhost:${PORT}`, "--no-autoupdate"], {
  stdio: ["ignore", "pipe", "pipe"],
});
children.push(tunnel);
tunnel.on("error", (e) =>
  die([
    `could not run cloudflared: ${e.message}`,
    "",
    "Install it with:   brew install cloudflared",
  ]),
);

/** cloudflared prints the URL to stderr, inside a box, once it is ready. */
const url = await new Promise<string>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("cloudflared printed no URL in 60s")), 60_000);
  const scan = (chunk: Buffer): void => {
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(chunk));
    if (m) {
      clearTimeout(timer);
      resolve(m[0]);
    }
  };
  tunnel.stderr?.on("data", scan);
  tunnel.stdout?.on("data", scan);
  tunnel.on("close", (c) => reject(new Error(`cloudflared exited with ${c} before printing a URL`)));
}).catch((e: Error) => die([e.message]));

const host = new URL(url).host;
console.log(`  tunnel up: ${url}\n\n  starting the daemon with that name allowed …\n`);

/**
 * A per-run secret for `/api/samples`. That route makes a flat's agent sign a
 * meter reading and readings are what the violation rule treats as evidence, so
 * over a tunnel it is a way to move somebody's bond. It has never demanded a
 * session — on loopback, whoever is at the keyboard has the keys anyway — so
 * exposing it is what makes a gate necessary.
 *
 * A token in the link, not a wallet signature, because the device that posts
 * readings is a phone and asking for a MetaMask signature per window on a phone
 * mid-demo is how the feature stops being used. It dies with this process.
 */
const shareToken = randomBytes(24).toString("base64url");

const daemon = spawn("pnpm", ["agentd"], {
  env: { ...process.env, PORT: String(PORT), HUSH_PUBLIC_HOST: host, HUSH_SHARE_TOKEN: shareToken },
  stdio: ["ignore", "pipe", "pipe"],
});
children.push(daemon);
daemon.on("error", (e) => die([`could not start the daemon: ${e.message}`]));
daemon.on("close", (c) => {
  console.log(`\n  the daemon exited (${c}); closing the tunnel too.`);
  stop(c ?? 0);
});

/** Pass the daemon's own output through, and announce once it is actually serving. */
let announced = false;
const banner = (): void => {
  if (announced) return;
  announced = true;
  console.log(
    [
      "",
      "  ──────────────────────────────────────────────────────────────",
      `   Open on both devices:   ${url}`,
      `   The meter, on a phone:  ${url}/meter?k=${shareToken}`,
      "  ──────────────────────────────────────────────────────────────",
      "",
      "   The tunnel is HTTPS, which is why the phone will let the meter",
      "   use its microphone — a LAN address over http never would.",
      "",
      "   The meter link carries a one-run token, and it is the only link that",
      "   needs it: posting a reading makes a flat's agent sign evidence, and a",
      "   violation moves the host's bond, so it is not left open to whoever",
      "   finds the URL. Send that link to the phone; keep it out of the video.",
      "",
      "   Connect the wallet that ENS says owns the flat. `pnpm claim --list`",
      "   shows which wallet owns what; a flat you do not own cannot be hosted",
      "   from, and that refusal is the point rather than a bug.",
      "",
      "   Both devices read the same Hedera topic, so a night asked for on one",
      "   shows up on the other as the agents answer it. Neither holds state.",
      "",
      "   This URL dies with this process and is different next time.",
      "   Ctrl-C stops the daemon and the tunnel together.",
      "",
    ].join("\n"),
  );
};
for (const s of [daemon.stdout, daemon.stderr]) {
  if (!s) continue;
  createInterface({ input: s }).on("line", (line) => {
    console.log(`  ${line}`);
    if (line.includes("HUSH  http://") || line.includes("watching ")) banner();
  });
}
