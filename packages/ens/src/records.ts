import { encodeFunctionData, toHex, type Hex } from "viem";
import { normalize } from "viem/ens";
import { z } from "zod";
import { resolverAbi } from "./chain.js";

/**
 * DNS wire format: every label prefixed with its length in bytes, the whole thing
 * terminated by a zero byte. `402.hush-skyline.eth` becomes
 * 03 "402" 0c "hush-skyline" 03 "eth" 00.
 *
 * Why not viem's `packetToBytes`? It is an internal module in viem 2.58 and is not
 * re-exported, and it carries extra behaviour we do not want (it silently replaces
 * a label longer than 255 bytes with its labelhash). Flat and building labels are
 * short, so we encode straight and throw on anything oversized rather than quietly
 * writing records to a name the caller did not ask for.
 */
export function dnsEncode(name: string): Hex {
  const normalized = normalize(name);
  if (normalized === "") return "0x00";
  const out: number[] = [];
  for (const label of normalized.split(".")) {
    if (label === "") throw new Error(`empty label in "${name}"`);
    const bytes = new TextEncoder().encode(label);
    if (bytes.length > 255) throw new Error(`label "${label}" is ${bytes.length} bytes, max 255`);
    out.push(bytes.length, ...bytes);
  }
  out.push(0);
  return toHex(new Uint8Array(out));
}

// --- the HUSH profile (CLAUDE.md §4.1) ------------------------------------------
// These values are read off a public chain. Anyone can write junk into a text
// record, so everything JSON-shaped is parsed through zod and a bad record is a
// named error, not a crash three frames deep inside the pricing brain.

const Hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
const Window = z.string().refine((s) => {
  const [a, b] = s.split("-");
  return a !== undefined && b !== undefined && Hhmm.test(a) && Hhmm.test(b);
}, "quiet window must be HH:MM-HH:MM (24h)");

export const QuietHours = z.object({ weekday: Window, weekend: Window }).strict();

/** Payout preference — this is what drives the Uniswap leg, so it is strict. */
export const Payout = z
  .discriminatedUnion("chain", [
    z.object({ chain: z.literal("hedera"), token: z.literal("USDC") }).strict(),
    z.object({ chain: z.literal("sepolia"), token: z.enum(["ETH", "USDC"]) }).strict(),
  ]);

export const Rep = z
  .object({
    deals: z.number().int().nonnegative(),
    kept: z.number().int().nonnegative(),
    violations: z.number().int().nonnegative(),
  })
  .strict()
  .refine((r) => r.kept <= r.deals, "kept cannot exceed deals");

const EvmAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "not an EVM address");
const HederaId = z.string().regex(/^\d+\.\d+\.\d+$/, "not a Hedera account id (0.0.x)");
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "not an ISO date (YYYY-MM-DD)");
/** Integer minor units of hUSDC (6dp), matching @hush/protocol's Amount. */
const Price = z.number().int().nonnegative();

export const FlatProfile = z
  .object({
    name: z.string(),
    agent: EvmAddress,
    hedera: HederaId,
    quiet: QuietHours,
    floor: Price,
    ceiling: Price,
    dnd: z.array(IsoDate),
    payout: Payout,
    endpoint: z.string().min(1),
    rep: Rep,
    /**
     * The wallet that owns this flat — a person, not an agent.
     *
     * `agent` is the key that *speaks* for the flat and lives on the host
     * machine; this is the key that may *instruct* it. The daemon will only
     * organise a night on behalf of a flat for the wallet named here, proven by
     * a signature, so a stranger who can reach the port cannot spend a
     * neighbour's budget. Optional because flats registered before this record
     * existed still have to parse; a flat without one simply cannot be hosted
     * from, which is a refusal rather than a silent fallback.
     */
    owner: EvmAddress.optional(),
  })
  .strict()
  .refine((f) => f.ceiling >= f.floor, "hush.ceiling must be >= hush.floor");

export type FlatProfile = z.infer<typeof FlatProfile>;

export const BuildingProfile = z
  .object({
    name: z.string(),
    topic: z.string().regex(/^\d+\.\d+\.\d+$/, "hush.topic must be an HCS topic id (0.0.x)"),
    rules: z
      .object({
        maxDb: z.number().min(0).max(140),
        curfew: Window,
        /**
         * The zone the building's hours are written in, IANA style
         * ("Asia/Kolkata"). `hush.quiet` says "23:00-08:00" and means eleven at
         * night where the building stands; without this every agent reads those
         * hours as UTC, and a building five hours off UTC prices real nights at
         * zero. Optional so records written before this existed still parse,
         * and validated against the runtime's own zone database so a typo is
         * caught here rather than becoming a free party.
         */
        tz: z
          .string()
          .refine(
            (z0) => {
              try {
                new Intl.DateTimeFormat("en-GB", { timeZone: z0 });
                return true;
              } catch {
                return false;
              }
            },
            { message: "not an IANA time zone, e.g. Asia/Kolkata" },
          )
          .optional(),
      })
      .strict(),
  })
  .strict();

export type BuildingProfile = z.infer<typeof BuildingProfile>;

/**
 * The text-record keys a flat profile is spread across, and how each one is
 * decoded. One place, so the reader and the setup script cannot drift apart.
 */
export const FLAT_KEYS = {
  agent: "hush.agent",
  hedera: "hush.hedera",
  quiet: "hush.quiet",
  floor: "hush.floor",
  ceiling: "hush.ceiling",
  dnd: "hush.dnd",
  payout: "hush.payout",
  endpoint: "hush.endpoint",
  rep: "hush.rep",
  owner: "hush.owner",
} as const satisfies Record<keyof Omit<FlatProfile, "name">, string>;

/**
 * Records a flat may legitimately not publish. Everything else missing is a
 * misconfiguration worth stopping for.
 */
const OPTIONAL_FIELDS = new Set<keyof typeof FLAT_KEYS>(["owner"]);

const JSON_FIELDS = new Set(["quiet", "dnd", "payout", "rep"]);
const NUMBER_FIELDS = new Set(["floor", "ceiling"]);

/**
 * hUSDC's decimals. CLAUDE.md §4.1 writes `hush.floor` as `150` and glosses it
 * "(USDC)", i.e. **whole** USDC — a human writes a human number into a public
 * record. Every money path downstream is integer minor units, so the conversion
 * belongs here, at the one boundary where the record is read, rather than in each
 * caller. Getting this wrong is silent: a quote comes out a millionth of its
 * intended size and everything still "works".
 */
const HUSDC_DECIMALS = 6;
export const MINOR = 10 ** HUSDC_DECIMALS;

/**
 * Turn the nine raw text records into a validated profile.
 * `raw[k] === undefined` means "no such record"; we report the missing keys by
 * name, because "402 has no hush.agent" is the difference between a misconfigured
 * flat and a flat whose agent key we are about to trust.
 */
export function parseFlat(name: string, raw: Partial<Record<keyof typeof FLAT_KEYS, string>>): FlatProfile {
  const missing = Object.entries(FLAT_KEYS)
    .filter(([field]) => !raw[field as keyof typeof FLAT_KEYS] && !OPTIONAL_FIELDS.has(field as keyof typeof FLAT_KEYS))
    .map(([, key]) => key);
  if (missing.length) throw new Error(`${name}: missing ENS text record(s) ${missing.join(", ")}`);

  const decoded: Record<string, unknown> = { name };
  for (const field of Object.keys(FLAT_KEYS) as (keyof typeof FLAT_KEYS)[]) {
    const value = raw[field] as string | undefined;
    if (value === undefined) continue; // optional, and absent
    if (JSON_FIELDS.has(field)) {
      try {
        decoded[field] = JSON.parse(value);
      } catch {
        throw new Error(`${name}: ${FLAT_KEYS[field]} is not valid JSON: ${value.slice(0, 80)}`);
      }
    } else if (NUMBER_FIELDS.has(field)) {
      const whole = Number(value);
      if (!Number.isFinite(whole) || whole < 0)
        throw new Error(`${name}: ${FLAT_KEYS[field]} is not a non-negative number: ${value.slice(0, 40)}`);
      decoded[field] = Math.round(whole * MINOR); // whole USDC on chain → minor units here
    } else {
      decoded[field] = value;
    }
  }

  const parsed = FlatProfile.safeParse(decoded);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${FLAT_KEYS[i.path[0] as keyof typeof FLAT_KEYS] ?? i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`${name}: bad ENS records — ${issues}`);
  }
  return parsed.data;
}

/** `hush.flats` on the building name: a comma-separated list of labels, e.g. "402,302,301". */
export function parseFlatList(building: string, value: string | undefined): string[] {
  const labels = (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  if (!labels.length) throw new Error(`${building}: hush.flats is empty — no flats to discover`);
  const bad = labels.filter((l) => !/^[a-z0-9-]+$/.test(l));
  if (bad.length) throw new Error(`${building}: hush.flats has invalid label(s) ${bad.join(", ")}`);
  return [...new Set(labels)].map((l) => `${l}.${building}`);
}

/**
 * The `setter` argument of `grantSetterRoles`: ABI-encoded calldata for the setter
 * being delegated. Only the selector and the key matter — the name and value are
 * placeholders, which is why they are `0x` and `""`.
 */
export function setterGrant(key: string): Hex {
  return encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: ["0x", key, ""] });
}
