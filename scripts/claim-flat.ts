/**
 * claim-flat.ts — say on chain which wallet owns a flat.
 *
 * `hush.agent` is the key that speaks for a flat. This writes `hush.owner`: the
 * wallet that may *instruct* it. Until a flat has one, HUSH will not organise a
 * night on its behalf for anybody — the daemon refuses rather than falling back
 * to trusting whoever reached the port.
 *
 * The record is written by the building owner's key, because in ENSv2 the flats
 * are wildcard records on the building's single resolver (docs/DECISIONS.md §1d)
 * and the agents' own grants are narrowed to `hush.rep`. An agent therefore
 * cannot appoint its own owner, which is the point.
 *
 * Run with:  pnpm claim 402 0xYourWallet
 *            pnpm claim --list
 */
import "dotenv/config";
import { getAddress } from "viem";
import { ensClient, resolveFlat, resolverOf, setRecords, listFlats } from "../packages/ens/src/index.js";
import { need, needHexKey } from "./env.js";

const building = need("HUSH_BUILDING_NAME");
const rpc = need("SEPOLIA_RPC_URL");
const client = ensClient(rpc);
const flats = await listFlats(client, building);

const [arg1, arg2] = process.argv.slice(2);

if (!arg1 || arg1 === "--list") {
  console.log(`\n${building}\n`);
  for (const name of flats) {
    const p = await resolveFlat(client, name);
    console.log(`  ${name.padEnd(28)} agent ${p.agent}  owner ${p.owner ?? "— unclaimed, cannot host"}`);
  }
  console.log(`\nclaim one with:  pnpm claim <label> <wallet>\n`);
  process.exit(0);
}

const name = arg1.includes(".") ? arg1 : `${arg1}.${building}`;
if (!flats.includes(name)) throw new Error(`${name} is not in ${building}'s hush.flats record. Flats: ${flats.join(", ")}`);
if (!arg2) throw new Error(`usage: pnpm claim ${arg1} 0xYourWallet`);
// getAddress throws on a bad checksum rather than writing a record that will
// never match a signature — the failure would otherwise only show up as a 403
// at sign-in with nothing to point at.
const owner = getAddress(arg2);

const resolver = await resolverOf(client, building);
const tx = await setRecords(rpc, resolver, name, { "hush.owner": owner }, needHexKey("SEPOLIA_OWNER_PK"));
console.log(`hush.owner = ${owner} on ${name}`);
console.log(`https://sepolia.etherscan.io/tx/${tx}`);

const after = await resolveFlat(client, name);
if (after.owner?.toLowerCase() !== owner.toLowerCase())
  throw new Error(`wrote ${owner} but ${name} reads back ${after.owner ?? "nothing"} — the record did not take`);
console.log(`verified: ${name} now answers to ${after.owner}`);
