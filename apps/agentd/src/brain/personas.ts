import { FlatProfile, type BuildingProfile } from "@hush/ens";
import type { Owner } from "./fallback.js";

/**
 * The five demo flats (CLAUDE.md §12). Two halves, and the split is the point:
 *
 * - `profile` mirrors what is public in ENS text records, so the brain and the
 *   smoke test can run without a Sepolia round trip. The live records are written
 *   by `scripts/setup-ens.ts`; this is the same data, pinned for the demo.
 * - `owner.context` is **private**. It lives on the agent host, is fed to the
 *   pricing model, and is never published, signed or posted to HCS (§13).
 *
 * Addresses here are placeholders: nothing in `brain/` signs anything, and the
 * real agent addresses come from ENS at negotiation time. Prices are integer minor
 * units of hUSDC (6dp): 150_000 = 0.15 hUSDC per hour.
 */

export const BUILDING = "hush-skyline.eth";

/** `hush.rules` on the building name: 55 dB after curfew is the house default. */
export const BUILDING_RULES: BuildingProfile["rules"] = { maxDb: 55, curfew: "23:00-07:00" };

export type Persona = {
  flat: string;
  /** Human label for the demo UI and the smoke output, not published. */
  summary: string;
  profile: FlatProfile;
  owner: Owner;
};

const addr = (n: number): string => `0x${String(n).repeat(40).slice(0, 40)}`;
const hedera = (n: number): string => `0.0.${1000 + n}`;

const flat = (args: {
  label: string;
  quiet: FlatProfile["quiet"];
  floor: number;
  ceiling: number;
  dnd: string[];
  payout: FlatProfile["payout"];
  seed: number;
  rep: FlatProfile["rep"];
}): FlatProfile =>
  FlatProfile.parse({
    name: `${args.label}.${BUILDING}`,
    agent: addr(args.seed),
    hedera: hedera(args.seed),
    quiet: args.quiet,
    floor: args.floor,
    ceiling: args.ceiling,
    dnd: args.dnd,
    payout: args.payout,
    endpoint: `hcs://0.0.11733955/${args.label}`,
    rep: args.rep,
  });

export const PERSONAS: Persona[] = [
  {
    flat: "402",
    summary: "exam tomorrow, strict quiet hours, wants paying in ETH on Sepolia",
    // Wants ETH on Sepolia, so its payout is the one that drives the Uniswap leg.
    profile: flat({
      label: "402",
      quiet: { weekday: "22:30-07:00", weekend: "23:30-08:00" },
      floor: 150_000,
      ceiling: 800_000,
      dnd: ["2026-12-07", "2026-12-08"],
      payout: { chain: "sepolia", token: "ETH" },
      seed: 4,
      rep: { deals: 7, kept: 7, violations: 0 },
    }),
    owner: { context: "Final exam Sunday 9am, needs to be asleep by 23:00 Saturday.", allowDndQuotes: true },
  },
  {
    flat: "302",
    summary: "the party host",
    profile: flat({
      label: "302",
      quiet: { weekday: "23:30-07:30", weekend: "01:30-09:30" },
      floor: 80_000,
      ceiling: 400_000,
      dnd: [],
      payout: { chain: "hedera", token: "USDC" },
      seed: 3,
      rep: { deals: 4, kept: 3, violations: 1 },
    }),
    owner: {
      context: "Hosting a birthday party for a flatmate who is moving out next week.",
      allowDndQuotes: true,
    },
  },
  {
    flat: "301",
    summary: "does not care about noise, quotes about nothing",
    profile: flat({
      label: "301",
      quiet: { weekday: "01:00-06:00", weekend: "02:00-07:00" },
      floor: 5_000,
      ceiling: 50_000,
      dnd: [],
      payout: { chain: "hedera", token: "USDC" },
      seed: 1,
      rep: { deals: 9, kept: 9, violations: 0 },
    }),
    owner: {
      context: "Sleeps through anything, often out on Saturday nights anyway.",
      allowDndQuotes: true,
    },
  },
  {
    flat: "502",
    summary: "negotiates hard, high floor, happy to be paid",
    profile: flat({
      label: "502",
      quiet: { weekday: "22:00-07:00", weekend: "23:00-08:00" },
      floor: 220_000,
      ceiling: 1_200_000,
      dnd: [],
      payout: { chain: "hedera", token: "USDC" },
      seed: 5,
      rep: { deals: 12, kept: 11, violations: 1 },
    }),
    owner: {
      context: "Light sleeper, treats this as a side income and never takes a first offer.",
      allowDndQuotes: true,
    },
  },
  {
    flat: "201",
    summary: "works night shifts, quiet hours are in the daytime",
    profile: flat({
      label: "201",
      quiet: { weekday: "08:00-15:00", weekend: "08:00-15:00" },
      floor: 100_000,
      ceiling: 600_000,
      dnd: [],
      payout: { chain: "hedera", token: "USDC" },
      seed: 2,
      rep: { deals: 3, kept: 3, violations: 0 },
    }),
    owner: {
      context: "Night shift at the hospital, sleeps from 9am to 3pm on weekdays.",
      allowDndQuotes: true,
    },
  },
];

export const HOST = "302";

export function persona(flatLabel: string): Persona {
  const found = PERSONAS.find((p) => p.flat === flatLabel);
  if (!found) throw new Error(`no demo persona for flat ${flatLabel}`);
  return found;
}
