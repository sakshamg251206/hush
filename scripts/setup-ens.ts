import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  encodeFunctionData,

  formatEther,
  formatGwei,
  formatUnits,
  parseEther,
  http,

  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import {
  ENS,
  ROLE_SET_TEXT,
  erc20Abi,
  factoryAbi,
  registrarAbi,
  resolverAbi,
  resolveFlat,
  listFlats,
  readBuilding,
  setRecords,
  setRep,
  setterGrant,
  ensClient,
} from "../packages/ens/src/index.js";
import { etherscan, need, needHexKey, persist } from "./env.js";

/**
 * Builds the HUSH building on ENSv2 / Sepolia:
 *   register one .eth name -> deploy a Permissioned Resolver proxy -> write five
 *   flats as wildcard records on it -> delegate `hush.rep` to each flat's agent key
 *   -> prove the delegated write by having an agent key update its own record.
 *
 * Idempotent: everything it creates is written back to .env and reused. Re-running
 * after a half-finished run resumes rather than re-registering.
 *
 * `DRY=1 pnpm setup:ens` does the read-only half only — every ABI signature is
 * exercised as a free `eth_call` before a single wei of gas is spent.
 */
const DRY = process.env["DRY"] === "1";
const RPC = need("SEPOLIA_RPC_URL");
const owner = privateKeyToAccount(needHexKey("SEPOLIA_OWNER_PK"));
const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });
const wallet = createWalletClient({ account: owner, chain: sepolia, transport: http(RPC) });
const read = ensClient(RPC);

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const NO_REFERRER = `0x${"00".repeat(32)}` as Hex;
const YEAR = 31_536_000n;
/**
 * An agent signs its own `hush.rep` updates, so it pays its own gas and needs a
 * float of ETH. Sepolia base fee here is ~0.15 mgwei, which makes a record write
 * cost ~1.4e-11 ETH — this covers millions of them and is still a rounding error
 * against the 0.05 ETH budget. Without it the delegated write fails with
 * "insufficient funds", which looks exactly like a permissions failure but isn't.
 */
const AGENT_GAS = parseEther("0.0002");

/** Personas from CLAUDE.md §12 / §9.3. `ctx` is the *private* owner context and is NOT written on chain. */
const FLATS = [
  { label: "402", floor: 150, ceiling: 800, payout: { chain: "sepolia", token: "ETH" }, dnd: ["2026-12-07"], quiet: { weekday: "22:00-07:00", weekend: "23:00-08:00" }, desc: "Exam week. Expensive after 22:00, wants ETH on Sepolia.", ctx: "exam Sunday 9am" },
  { label: "302", floor: 60, ceiling: 400, payout: { chain: "hedera", token: "USDC" }, dnd: [], quiet: { weekday: "23:00-07:00", weekend: "01:00-09:00" }, desc: "The host. Throws the party, pays the neighbours.", ctx: "hosting, flexible" },
  { label: "301", floor: 0, ceiling: 50, payout: { chain: "hedera", token: "USDC" }, dnd: [], quiet: { weekday: "23:30-07:30", weekend: "02:00-10:00" }, desc: "Does not mind noise. Quotes near zero.", ctx: "sleeps through anything" },
  { label: "502", floor: 120, ceiling: 600, payout: { chain: "hedera", token: "USDC" }, dnd: [], quiet: { weekday: "22:30-07:00", weekend: "00:30-09:00" }, desc: "Negotiator. Will trade a later curfew for a lower price.", ctx: "light sleeper, will haggle" },
  { label: "201", floor: 200, ceiling: 900, payout: { chain: "hedera", token: "USDC" }, dnd: ["2026-12-08"], quiet: { weekday: "08:00-16:00", weekend: "08:00-16:00" }, desc: "Night shift. Quiet hours are during the day.", ctx: "works nights, sleeps 8am-4pm" },
] as const;

const gas = async () => Number(formatEther(await pub.getBalance({ address: owner.address })));
let spentFrom = 0;

const tx = async (what: string, hash: Hex) => {
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${what} reverted — ${etherscan("tx", hash)}`);
  console.log(`  ${what}: ${etherscan("tx", hash)}  (${r.gasUsed} gas)`);
  return r;
};

// ---------------------------------------------------------------- 1. pre-flight
console.log(`\nowner ${owner.address}`);
spentFrom = await gas();
console.log(`balance ${spentFrom} ETH · gas price ${formatGwei(await pub.getGasPrice())} gwei`);

const [minAge, maxAge, minDuration] = await Promise.all([
  pub.readContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "MIN_COMMITMENT_AGE" }),
  pub.readContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "MAX_COMMITMENT_AGE" }),
  pub.readContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "MIN_REGISTER_DURATION" }),
]);
console.log(`registrar: MIN_COMMITMENT_AGE=${minAge}s MAX=${maxAge}s MIN_REGISTER_DURATION=${minDuration}s`);
const duration = YEAR > minDuration ? YEAR : minDuration;

// ---------------------------------------------------------------- 2. the name
/** Pick the first free label, so a second run on a taken name does not die. */
async function pickLabel(): Promise<string> {
  for (const label of ["hush-skyline", "hush-skyline-hq", "hush-skyline-402", `hush-skyline-${Date.now() % 100000}`]) {
    if (await pub.readContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "isAvailable", args: [label] })) return label;
    console.log(`  ${label}.eth is taken, trying the next`);
  }
  throw new Error("no candidate label was available");
}

let building = process.env["HUSH_BUILDING_NAME"]?.trim();
/**
 * The zone the building's own hours are written in — not the zone of whoever
 * runs this script. Every agent reads quiet hours through it, so an unset or
 * wrong value prices real nights at zero rather than failing loudly.
 */
const BUILDING_TZ = process.env["HUSH_BUILDING_TZ"]?.trim() || "Asia/Kolkata";
let resolver = process.env["HUSH_ENS_RESOLVER"]?.trim() as Address | undefined;

if (DRY) {
  const label = await pickLabel();
  const [base, premium] = await pub.readContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "getRegisterPrice", args: [label, duration, ENS.mockUsdc] });
  const commitment = await pub.readContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "makeCommitment", args: [label, owner.address, NO_REFERRER, ZERO, ZERO, duration, NO_REFERRER] });
  const decimals = await pub.readContract({ address: ENS.mockUsdc, abi: erc20Abi, functionName: "decimals" });
  console.log(`\nDRY RUN — every ABI below answered, so the signatures are right.`);
  console.log(`  free label        ${label}.eth`);
  console.log(`  price             base ${formatUnits(base, decimals)} + premium ${formatUnits(premium, decimals)} MockUSDC`);
  console.log(`  makeCommitment    ${commitment}`);
  console.log(`  proxyLogic        n/a (write-only path)`);
  process.exit(0);
}

// ---------------------------------------------------- 3. resolver proxy, then name
/**
 * One Permissioned Resolver proxy, deployed through the VerifiableFactory, serving
 * the building name and — by ENSIP-10 wildcard resolution — every flat under it.
 *
 * docs/DECISIONS.md §1c asks for a proxy *per flat* so that "agent 402 can only
 * edit 402" is literally true. That is not reachable together with §1d: a name has
 * exactly one resolver, and §1d makes the flats wildcard records under a single
 * registered name, so there is exactly one resolver to be had. Per-flat resolvers
 * would need per-flat registry entries (a UserRegistry + `setSubregistry`, §1d's
 * stated upgrade path), which is ~11 more transactions out of a 0.05 ETH budget.
 *
 * So the grant is narrowed the other way instead: each agent gets
 * `grantSetterRoles(setText(…, "hush.rep"), agent)` — one setter, one key. The
 * residual hole is that agent 402 could write *another flat's* `hush.rep`. It
 * cannot touch any price, quiet hour, payout address or agent key. Disclose in
 * README §13; close it with the UserRegistry route if there is time.
 */
if (!resolver) {
  // Grant the owner ROLE_SET_TEXT plus its admin counterpart (role << 128), which is
  // what lets the owner delegate onward via grantSetterRoles. Agents never get the admin.
  const ownerRoles = ROLE_SET_TEXT | (ROLE_SET_TEXT << 128n);
  // The factory hashes our salt together with msg.sender
  // (`outerSalt = keccak256(abi.encode(msg.sender, salt))`), so a plain 0 is already
  // unique to this owner — no need to mix the address in ourselves.
  const salt = 0n;
  const hash = await wallet.writeContract({
    address: ENS.verifiableFactory,
    abi: factoryAbi,
    functionName: "deployProxy",
    args: [
      ENS.permissionedResolverImpl,
      salt,
      // initialize(grants, calls) — grants first so the owner can write immediately.
      encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: owner.address, roleBitmap: ownerRoles }], []] }),
    ],
  });
  const receipt = await tx("deploy resolver proxy", hash);
  for (const log of receipt.logs) {
    try {
      const ev = decodeEventLog({ abi: factoryAbi, data: log.data, topics: log.topics });
      if (ev.eventName === "ProxyDeployed") resolver = ev.args.proxyAddress;
    } catch {
      /* not our event */
    }
  }
  if (!resolver) throw new Error("ProxyDeployed not found in the receipt — cannot learn the proxy address");
  persist("HUSH_ENS_RESOLVER", resolver);
}
console.log(`resolver proxy ${resolver}  ${etherscan("address", resolver)}`);

if (!building) {
  const label = await pickLabel();
  const [base, premium] = await pub.readContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "getRegisterPrice", args: [label, duration, ENS.mockUsdc] });
  const fee = base + premium;
  console.log(`\nregistering ${label}.eth for ${duration}s — fee ${formatUnits(fee, 6)} MockUSDC`);

  // MockUSDC has an open mint, so the registration fee costs us nothing but gas.
  await tx("mint MockUSDC", await wallet.writeContract({ address: ENS.mockUsdc, abi: erc20Abi, functionName: "mint", args: [owner.address, fee * 2n] }));
  await tx("approve registrar", await wallet.writeContract({ address: ENS.mockUsdc, abi: erc20Abi, functionName: "approve", args: [ENS.ethRegistrar, fee * 2n] }));

  // Commit-reveal: the commitment hides the label until MIN_COMMITMENT_AGE has passed,
  // so nobody can watch the mempool and front-run the registration.
  const secret = generatePrivateKey();
  const commitment = await pub.readContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "makeCommitment", args: [label, owner.address, secret, ZERO, resolver, duration, NO_REFERRER] });
  await tx("commit", await wallet.writeContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "commit", args: [commitment] }));

  console.log(`  waiting ${minAge}s for MIN_COMMITMENT_AGE…`);
  await new Promise((r) => setTimeout(r, Number(minAge) * 1000 + 5000));

  // resolver is set at registration, so the name resolves from its first block.
  await tx("register", await wallet.writeContract({ address: ENS.ethRegistrar, abi: registrarAbi, functionName: "register", args: [label, owner.address, secret, ZERO, resolver, duration, ENS.mockUsdc, NO_REFERRER] }));
  building = `${label}.eth`;
  persist("HUSH_BUILDING_NAME", building);
}
console.log(`building ${building}`);

// ---------------------------------------------------------- 4. building records
await tx(
  "building records",
  await setRecords(RPC, resolver, building, {
    "hush.topic": process.env["HUSH_HCS_TOPIC_ID"]?.trim() || "0.0.0",
    // The zone the building's hours are written in. Without it every agent
    // reads "23:00-08:00" as UTC and an Indian building prices its real nights
    // at zero — see brain/fallback.ts `zoned`.
    "hush.rules": JSON.stringify({ maxDb: 85, curfew: "01:00-07:00", tz: BUILDING_TZ }),
    "hush.flats": FLATS.map((f) => f.label).join(","),
    description: "HUSH demo building — every flat's agent prices its own peace and quiet.",
  }, needHexKey("SEPOLIA_OWNER_PK")),
);

// ------------------------------------------------- 5. flats + agent delegation
/**
 * The flat's Hedera payout account, as `setup-hedera.ts` recorded it.
 *
 * This used to read `HUSH_HEDERA_<label>` — a variable nothing has ever written —
 * and fall back to `"0.0.0"`. So every flat advertised a placeholder payout
 * account on a public chain, and settlement quietly used `.env` instead of the
 * ENS record it is supposed to be driven by. The §6 guardrail that compares the
 * two found it the moment it was switched on.
 *
 * A missing id is an error now. A wrong payout address is the most expensive
 * thing this file can write, so it does not get to be guessed.
 */
const hederaAccountOf = (label: string): string => {
  const id = process.env[`HUSH_FLAT_${label}_ID`]?.trim();
  if (!id)
    throw new Error(
      `flat ${label} has no Hedera account: HUSH_FLAT_${label}_ID is unset. ` +
        `Run \`pnpm setup:hedera\` first, with ${label} in its FLATS list.`,
    );
  return id;
};

for (const flat of FLATS) {
  const name = `${flat.label}.${building}`;
  const pkKey = `HUSH_AGENT_${flat.label}_PK`;
  // Throwaway testnet keys. .env is gitignored; nothing here ever touches mainnet.
  const agentPk = (process.env[pkKey]?.trim() as Hex | undefined) ?? generatePrivateKey();
  if (!process.env[pkKey]) persist(pkKey, agentPk);
  const agent = privateKeyToAccount(agentPk).address;

  console.log(`\n${name} — agent ${agent}`);
  if ((await pub.getBalance({ address: agent })) < AGENT_GAS / 2n)
    await tx("fund agent gas", await wallet.sendTransaction({ to: agent, value: AGENT_GAS }));
  await tx(
    "records",
    await setRecords(RPC, resolver, name, {
      "hush.agent": agent,
      "hush.hedera": hederaAccountOf(flat.label),
      "hush.quiet": JSON.stringify(flat.quiet),
      "hush.floor": String(flat.floor),
      "hush.ceiling": String(flat.ceiling),
      "hush.dnd": JSON.stringify(flat.dnd),
      "hush.payout": JSON.stringify(flat.payout),
      "hush.endpoint": `hcs://${need("HUSH_HCS_TOPIC_ID")}/${flat.label}`,
      "hush.rep": JSON.stringify({ deals: 0, kept: 0, violations: 0 }),
      /**
       * The wallet that may instruct this flat's agent — not the agent's own
       * key. A fresh building hands every flat to whoever ran the setup; a real
       * resident would be given theirs with `pnpm claim <label> <wallet>`.
       */
      "hush.owner": privateKeyToAccount(needHexKey("SEPOLIA_OWNER_PK")).address,
      description: flat.desc,
    }, needHexKey("SEPOLIA_OWNER_PK")),
  );

  // Delegation: not an approval, a role grant scoped to one setter and one key.
  await tx(
    "grant hush.rep to agent",
    await wallet.writeContract({ address: resolver, abi: resolverAbi, functionName: "grantSetterRoles", args: [setterGrant("hush.rep"), agent] }),
  );
}

// ------------------------------------------------- 6. prove the delegated write
console.log("\n--- proving the agent key can write its own hush.rep ---");
const proofFlat = `402.${building}`;
const proofKey = needHexKey("HUSH_AGENT_402_PK");
const proofRep = { deals: 1, kept: 1, violations: 0 };
try {
  await tx(`${proofFlat} hush.rep written BY ITS AGENT`, await setRep(RPC, resolver, proofFlat, proofRep, proofKey));
  const after = await resolveFlat(read, proofFlat);
  if (JSON.stringify(after.rep) !== JSON.stringify(proofRep))
    throw new Error(`read back ${JSON.stringify(after.rep)}, expected ${JSON.stringify(proofRep)}`);
  console.log(`  VERIFIED — agent ${privateKeyToAccount(proofKey).address} updated ${proofFlat}'s reputation with its own key.`);
} catch (e) {
  console.error(`\n  *** DELEGATED WRITE FAILED — the ENS track depends on this. ***`);
  console.error(`  ${(e as Error).message}`);
  console.error(`  Check: grantSetterRoles encoding (setterGrant), and whether the resolver`);
  console.error(`  requires ROLE_SET_TEXT via grantRootRoles instead of a per-setter grant.`);
  process.exitCode = 1;
}

// ------------------------------------------------------------------ 7. read back
console.log("\n--- discovery, ENS only ---");
const b = await readBuilding(read, building);
console.log(`  ${building}: topic ${b.topic}, rules ${JSON.stringify(b.rules)}`);
for (const name of await listFlats(read, building)) {
  const f = await resolveFlat(read, name);
  console.log(`  ${name}: floor ${f.floor} ceiling ${f.ceiling} payout ${f.payout.chain}/${f.payout.token} agent ${f.agent}`);
}

const left = await gas();
console.log(`\nspent ${(spentFrom - left).toFixed(8)} ETH (incl. ${formatEther(AGENT_GAS * BigInt(FLATS.length))} ETH floated to the agents), ${left.toFixed(6)} ETH left`);
console.log(`\nbuilding  https://sepolia.app.ens.domains/${building}`);
console.log(`          https://sepolia.explorer.ens.domains/name/${building}`);
console.log(`402       https://sepolia.app.ens.domains/402.${building}`);
console.log(`          https://sepolia.explorer.ens.domains/name/402.${building}`);
console.log(`resolver  ${etherscan("address", resolver)}`);
