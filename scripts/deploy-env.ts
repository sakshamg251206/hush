/**
 * deploy-env.ts — turn this machine's .env into the variables a host needs.
 *
 * Writes `.env.deploy` (gitignored) and prints only variable NAMES, never
 * values: the point is to move secrets from a file into a host's secret store
 * without them passing through a terminal transcript, a chat log or a commit.
 *
 * Three things differ from local .env and are the reason this is a script:
 *
 *  - `HUSH_FLAT_CONFIGS` does not exist locally. The owner-context files are
 *    gitignored (§13), so a host that builds from the repo has none; this packs
 *    config/flats/*.json into the single JSON array `flatConfigs()` falls back to.
 *  - `HUSH_WEB_HOST` must be 0.0.0.0. The server defaults to loopback, which is
 *    right on a laptop and makes a container unreachable by its own platform.
 *  - `HUSH_PUBLIC_HOST` must be the deployed hostname, or every POST is refused
 *    as cross-origin and sign-in fails with a bare 403. It is left blank here
 *    because only the host knows it; set it once the domain exists.
 *  - `HUSH_SHARE_TOKEN` is generated here. A deployed daemon is bound beyond
 *    loopback, so `/api/samples` — the route that makes a flat's agent sign
 *    evidence — refuses every reading unless this is set. Without it the deploy
 *    works and the meter silently does not, which is the failure you find on
 *    camera.
 *
 *   pnpm deploy-env
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;

/** Everything the daemon reads. Anything absent is reported rather than skipped. */
const REQUIRED = [
  "HEDERA_NETWORK", "HEDERA_OPERATOR_ID", "HEDERA_OPERATOR_KEY", "HEDERA_MIRROR_URL",
  "HUSH_BUILDING_NAME", "HUSH_HCS_TOPIC_ID", "HUSH_HTS_TOKEN_ID",
  "HUSH_TREASURY_ID", "HUSH_TREASURY_KEY",
  "SEPOLIA_RPC_URL", "SEPOLIA_OWNER_PK", "SEPOLIA_TREASURY_PK",
  "HUSH_ENS_RESOLVER", "HUSH_SEPOLIA_USDC", "HUSH_V4_POOL_ID",
];
/** Per-flat keys, discovered rather than listed, so a sixth flat needs no edit. */
const PER_FLAT = /^HUSH_(AGENT|FLAT)_[0-9]{1,4}_(PK|ID|KEY)$/;
/** At least one of these; the brain needs a provider. */
const LLM = ["HUSH_LLM_BASE_URL", "HUSH_LLM_KEY", "HUSH_LLM_MODEL", "GROQ_API_KEY", "ANTHROPIC_API_KEY"];

const out = new Map<string, string>();
const missing: string[] = [];

for (const k of REQUIRED) {
  const v = process.env[k];
  if (v && v.length) out.set(k, v);
  else missing.push(k);
}
for (const [k, v] of Object.entries(process.env)) {
  if (PER_FLAT.test(k) && v && v.length) out.set(k, v);
}
for (const k of LLM) {
  const v = process.env[k];
  if (v && v.length) out.set(k, v);
}
if (!LLM.some((k) => out.has(k)))
  missing.push("a brain provider (HUSH_LLM_KEY or GROQ_API_KEY or ANTHROPIC_API_KEY)");

// The owner context, packed the way flatConfigs() expects to find it.
const dir = join(root, "config/flats");
let configs: unknown[] = [];
try {
  configs = readdirSync(dir)
    .filter((f) => f.endsWith(".json") && !f.endsWith(".example.json"))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as unknown);
} catch {
  /* reported below */
}
if (!configs.length) missing.push(`flat configs in ${dir} (HUSH_FLAT_CONFIGS would be empty)`);
else out.set("HUSH_FLAT_CONFIGS", JSON.stringify(configs));

out.set("HUSH_WEB_HOST", "0.0.0.0");
out.set("HUSH_PUBLIC_HOST", "");
// Reuse one across redeploys if it is already set, so a /meter link you have
// already sent to a phone keeps working.
out.set("HUSH_SHARE_TOKEN", process.env["HUSH_SHARE_TOKEN"] ?? randomBytes(24).toString("base64url"));

if (missing.length) {
  console.error(`\n  Cannot build a deploy env — missing from .env:\n${missing.map((m) => `    · ${m}`).join("\n")}\n`);
  process.exit(1);
}

/** dotenv format, single-quoted, for a host's "paste a .env" box. */
const body = [...out]
  .map(([k, v]) => `${k}='${v.replace(/'/g, "'\\''")}'`)
  .join("\n");
const target = join(root, ".env.deploy");
writeFileSync(target, `${body}\n`, { mode: 0o600 });

const secretish = (k: string): boolean => /_PK$|_KEY$|KEY$|CONFIGS$|TOKEN$/.test(k);
console.log(`\nHUSH · deploy env\n\n  wrote ${target}  (mode 600, gitignored)\n`);
console.log(`  ${out.size} variables, of which ${[...out.keys()].filter(secretish).length} are secret:\n`);
for (const k of [...out.keys()].sort())
  console.log(`    ${secretish(k) ? "🔑" : "  "} ${k}${out.get(k) === "" ? "   ← set this to the deployed hostname" : ""}`);
console.log(
  [
    "",
    "  Values are NOT printed. Open the file, paste it into the host's",
    "  environment-variables box, then set HUSH_PUBLIC_HOST to the hostname the",
    "  host gives you and redeploy — until it is set, every POST is refused as",
    "  cross-origin and sign-in fails with a bare 403.",
    "",
    "  The meter lives at  https://<your-host>/meter?k=<HUSH_SHARE_TOKEN>",
    "  Read the token out of the file. Anyone with that link can post readings",
    "  for the life of the deployment, so send it to your phone and keep it out",
    "  of the video and the README.",
    "",
    "  These are testnet keys, and deploying them means a third party holds them.",
    "  Rotate them after the event rather than trusting that nothing read them.",
    "",
  ].join("\n"),
);
