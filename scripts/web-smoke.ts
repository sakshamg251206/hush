/**
 * web-smoke.ts — drive HUSH's front door the way the browser does.
 *
 * Not a unit test: it talks to a running `pnpm agentd` over HTTP, signs the
 * sign-in challenge with a real key, and asks for a real night on the live
 * topic. It exists because the three things it checks cannot be checked without
 * a server — that the ENS owner record actually gates the endpoint, that a
 * signature from the wrong wallet is refused, and that a request from the right
 * one reaches the agents.
 *
 * It signs with SEPOLIA_OWNER_PK, which is whatever `pnpm claim` pointed the
 * flat at. In a browser this is MetaMask; here it is viem, and the server
 * cannot tell the difference, which is the point.
 *
 * Run `pnpm agentd` in another terminal, then: pnpm smoke:web [flat] [--ask]
 */
import "dotenv/config";
import { privateKeyToAccount } from "viem/accounts";
import { need, needHexKey } from "./env.js";

const base = process.env["HUSH_WEB_URL"] ?? "http://localhost:4600";
const building = need("HUSH_BUILDING_NAME");
const label = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "302";
const flat = `${label}.${building}`;
const ask = process.argv.includes("--ask");

let failures = 0;
const ok = (line: string): void => console.log(`  ok    ${line}`);
const bad = (line: string): void => {
  failures += 1;
  console.log(`  FAIL  ${line}`);
};

type Res = { status: number; body: Record<string, unknown> };
const post = async (path: string, body: unknown, token?: string): Promise<Res> => {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
};

console.log(`HUSH · front door  ${base}  as ${flat}\n`);

const ctx = (await (await fetch(`${base}/api/context`)).json()) as { building?: string; live?: boolean };
if (ctx.building !== building) bad(`/api/context says building ${String(ctx.building)}, expected ${building}`);
else ok(`serving ${ctx.building}`);
if (!ctx.live) {
  console.log(`\n  This server runs no agents, so there is nothing to drive. Start it with \`pnpm agentd\`.`);
  process.exit(1);
}
ok("agents are running in this process");

const flats = (await (await fetch(`${base}/api/flats`)).json()) as { name: string; owner?: string; hosted: boolean; profile: Record<string, unknown> }[];
const me = flats.find((f) => f.name === flat);
if (!me) bad(`${flat} is not in the building's ENS flat list`);
else ok(`${flats.length} flats from ENS; ${flat} owner ${me.owner ?? "(unclaimed)"}`);
// §13: the private owner context must never be served. This is the regression
// test for a leak that was in this endpoint for one commit.
if (flats.some((f) => JSON.stringify(f).includes("exam") || "summary" in f))
  bad("a flat listing contains private owner context — §13 says it never leaves the host");
else ok("no private owner context in the public listing");

const account = privateKeyToAccount(needHexKey("SEPOLIA_OWNER_PK"));

// Wrong flat for this wallet, or an unclaimed one: refused before any signature.
const stranger = await post("/api/nonce", { flat, address: `0x${"1".repeat(40)}` });
if (stranger.status === 403) ok(`a wallet ENS does not name is refused: ${String(stranger.body["error"]).slice(0, 60)}…`);
else bad(`expected 403 for a wallet that does not own ${flat}, got ${stranger.status}`);

// A request with no session must not reach the agents.
const naked = await post("/api/request", { flat, start: new Date().toISOString(), end: new Date().toISOString(), maxDb: 70, kind: "party" });
if (naked.status === 401) ok("a request with no session is refused");
else bad(`expected 401 for an unsigned request, got ${naked.status}`);

const challenge = await post("/api/nonce", { flat, address: account.address });
if (challenge.status !== 200) {
  bad(`/api/nonce refused ${account.address}: ${String(challenge.body["error"])}`);
  process.exit(1);
}
ok("challenge issued");

// A signature over a *different* message must not open a session.
const forged = await post("/api/signin", {
  nonce: challenge.body["nonce"],
  signature: await account.signMessage({ message: "let me in" }),
});
if (forged.status === 403) ok("a signature over the wrong message is refused");
else bad(`expected 403 for a forged signature, got ${forged.status}`);

const fresh = await post("/api/nonce", { flat, address: account.address });
const signed = await post("/api/signin", {
  nonce: fresh.body["nonce"],
  signature: await account.signMessage({ message: String(fresh.body["message"]) }),
});
if (signed.status !== 200) {
  bad(`/api/signin refused a valid signature: ${String(signed.body["error"])}`);
  process.exit(1);
}
const token = String(signed.body["token"]);
ok(`signed in as ${String(signed.body["address"])} for ${String(signed.body["flat"])}`);

// A session for one flat must not be usable for another.
const other = flats.find((f) => f.name !== flat)?.name;
if (other) {
  const crossed = await post("/api/request", { flat: other, start: new Date().toISOString(), end: new Date().toISOString(), maxDb: 70, kind: "party" }, token);
  if (crossed.status === 403) ok(`a session for ${label} cannot act for ${other.split(".")[0]}`);
  else bad(`expected 403 acting for another flat, got ${crossed.status}`);
}

// A night in the past is refused by the daemon, not by the page.
const past = await post(
  "/api/request",
  { flat, start: "2020-01-01T22:00:00.000Z", end: "2020-01-02T01:00:00.000Z", maxDb: 75, kind: "party" },
  token,
);
if (past.status >= 400 && String(past.body["error"]).includes("already over")) ok("a night that has already ended is refused");
else bad(`expected a refusal for a past night, got ${past.status} ${String(past.body["error"])}`);

if (!ask) {
  console.log(`\n${failures ? `${failures} FAILED` : "all checks passed"} — add --ask to publish a real REQUEST on the live topic.`);
  process.exit(failures ? 1 : 0);
}

/**
 * The real thing. Two numbers decide whether it costs anything:
 *
 * `--at HH:MM` is wall-clock **in the building's own time zone**, because that
 * is what `hush.quiet` means. A window outside every flat's quiet hours is
 * correctly priced at zero by every agent — which looks exactly like a broken
 * negotiation and is not one. Default: the next 01:15, which on this building's
 * published records touches three flats' quiet hours including the one that
 * asks to be paid in ETH.
 *
 * `--mins N` is how long the party is. Short, because the settlement schedule
 * fires at the agreed end plus the grace period and somebody has to watch it.
 */
const tz = process.env["HUSH_TZ"] ?? "Asia/Kolkata";
const at = (process.argv.find((a) => a.startsWith("--at="))?.split("=")[1] ?? "01:15").split(":");
const mins = Number(process.argv.find((a) => a.startsWith("--mins="))?.split("=")[1] ?? 5);

/**
 * How far `tz` is from UTC at a given instant.
 *
 * `sv-SE` formats as "YYYY-MM-DD HH:mm:ss", so parsing that wall clock *as if
 * it were UTC* and subtracting gives the offset exactly, DST included. The
 * obvious version of this — formatting into `new Date(...)` and comparing —
 * double-applies the running machine's own offset, which is why the first run
 * of this script asked for a party at a quarter to eight in the evening.
 */
const offsetOf = (at: Date): number => Date.parse(`${at.toLocaleString("sv-SE", { timeZone: tz })}Z`) - at.getTime();

/** The next occurrence of HH:MM in `tz`, as an instant. */
const nextLocal = (hh: number, mm: number): Date => {
  const now = new Date();
  const wall = new Date(now.getTime() + offsetOf(now));
  wall.setUTCHours(hh, mm, 0, 0);
  let utc = new Date(wall.getTime() - offsetOf(now));
  if (utc.getTime() < now.getTime() + 60_000) utc = new Date(utc.getTime() + 86_400_000);
  // Re-settle against the offset in force at the target, not at now.
  return new Date(utc.getTime() + offsetOf(now) - offsetOf(utc));
};

const startAt = nextLocal(Number(at[0]), Number(at[1] ?? 0));
const start = startAt.toISOString();
const end = new Date(startAt.getTime() + mins * 60_000).toISOString();
const local = (d: string): string => new Date(d).toLocaleString("en-GB", { timeZone: tz, hour12: false });
console.log(`\n  asking for ${local(start)} → ${local(end)} (${tz}), ${mins} min`);
const asked = await post("/api/request", { flat, start, end, maxDb: 80, kind: "party", budget: 400_000_000 }, token);
if (asked.status !== 200) {
  bad(`/api/request refused: ${String(asked.body["error"])}`);
  process.exit(1);
}
ok(`asked for ${local(start)}–${local(end)} ${tz}: ${String(asked.body["dealId"])}`);
console.log(`\nwatch the daemon's output, or open ${base}`);
console.log(`${failures ? `${failures} FAILED` : "all checks passed"}`);
process.exit(failures ? 1 : 0);
