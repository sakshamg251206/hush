/**
 * set-record.ts — write one text record on one flat, with the building owner's key.
 *
 * Exists because the only way to change a flat's published terms was to re-run
 * `setup-ens.ts`, which rewrites every record of every flat from the literals in
 * its own table. That is the wrong tool for "201 would like to be paid in ETH".
 *
 * Signed with SEPOLIA_OWNER_PK, the building owner's key — not an agent key. An
 * agent's grant is narrowed to `setText(…, "hush.rep")` precisely so that it
 * cannot move its own price, payout address or quiet hours (§13), and this
 * script does not pretend otherwise.
 *
 *   pnpm set-record 201 hush.payout '{"chain":"sepolia","token":"ETH"}'
 *   pnpm set-record 201 hush.payout '{"chain":"hedera","token":"USDC"}'   # undo
 *
 * It prints the current value first and refuses a no-op, so it is safe to run
 * twice and obvious what it changed.
 */
import "dotenv/config";
import { ensClient, resolverOf, setRecords, listFlats, FLAT_KEYS } from "../packages/ens/src/index.js";
import { need, needHexKey } from "./env.js";
import { getEnsText, normalize } from "viem/ens";
import { ENS } from "../packages/ens/src/chain.js";

const [label, key, ...rest] = process.argv.slice(2);
const value = rest.join(" ");
const building = need("HUSH_BUILDING_NAME");
const rpc = need("SEPOLIA_RPC_URL");

if (!label || !key || value === "") {
  console.error(
    [
      "",
      "  pnpm set-record <flat> <key> <value>",
      "",
      `  keys: ${Object.values(FLAT_KEYS).join(", ")}`,
      "",
      `  e.g.  pnpm set-record 201 hush.payout '{"chain":"sepolia","token":"ETH"}'`,
      "",
    ].join("\n"),
  );
  process.exit(1);
}

const known = Object.values(FLAT_KEYS) as string[];
if (!known.includes(key)) {
  console.error(`\n  "${key}" is not a HUSH record. One of: ${known.join(", ")}\n`);
  process.exit(1);
}

const client = ensClient(rpc);
/**
 * `listFlats` returns fully-qualified names ("201.hush-skyline.eth"), not the
 * bare labels that `hush.flats` stores. Comparing a label against those matched
 * nothing and rejected every valid flat — caught by running the refusal path.
 */
const flats = await listFlats(client, building);
const labels = flats.map((f) => f.split(".")[0] ?? f);
if (!labels.includes(label)) {
  console.error(`\n  ${building} publishes no flat "${label}". It lists: ${labels.join(", ")}\n`);
  process.exit(1);
}
const name = normalize(`${label}.${building}`);

const before = await getEnsText(client, { name, key, universalResolverAddress: ENS.universalResolver });
console.log(`\n  ${name}\n    ${key}\n      was: ${before ?? "(unset)"}\n      now: ${value}`);
if (before === value) {
  console.log("\n  Already that value; nothing to do.\n");
  process.exit(0);
}

const resolver = await resolverOf(client, building);
const tx = await setRecords(rpc, resolver, name, { [key]: value }, needHexKey("SEPOLIA_OWNER_PK"));
console.log(`\n  https://sepolia.etherscan.io/tx/${tx}`);

const after = await getEnsText(client, { name, key, universalResolverAddress: ENS.universalResolver });
if (after !== value) {
  console.error(`\n  the record still reads "${after ?? "(unset)"}" — the write did not take\n`);
  process.exit(1);
}
console.log(`  confirmed: ${name} ${key} = ${after}\n`);
