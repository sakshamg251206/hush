import {
  AccountId,
  PrivateKey,
  TokenId,
  TopicId,
  associate,
  createAccount,
  createToken,
  createTopic,
  fetchMessages,
  hederaClient,
  operatorKey,
  privateKey,
  scheduleState,
  scheduleTransaction,
  submit,
  thresholdKey,
  tokenTransfer,
  transfer,
} from "@hush/hedera";
import { hashscan, need, persist } from "./env.js";

/**
 * Day-1 Hedera setup (CLAUDE.md §7.1) plus the live smoke test §7 demands:
 * does a long-term scheduled HTS transfer really execute on its own, and which
 * signatures does it need? Everything else in the project's money path depends
 * on the answer, so this script ends by proving it on testnet.
 *
 *   pnpm setup:hedera            reuse whatever .env already has
 *   pnpm setup:hedera --fresh    create new accounts, token and topic
 */
const FRESH = process.argv.includes("--fresh");
/**
 * Every flat that needs a Hedera account. `201` is here because the ENS side
 * (`setup-ens.ts`, and §12's cast) has always had five flats including 201 while
 * this list had 501 — so 201 existed on Sepolia with no account to be paid into,
 * and `demo-run.ts` had to work around "the fifth flat" by excluding it. 501
 * stays so the accounts already created and funded are not orphaned.
 */
const FLATS = ["301", "302", "402", "501", "502", "201"] as const;
const DECIMALS = 6;
const UNIT = 10 ** DECIMALS;
const AIRDROP = 5_000 * UNIT; // 5,000 hUSDC per flat — plenty for the demo's prices

const client = hederaClient();
const operator = operatorKey();
const step = (s: string) => console.log(`\n── ${s}`);

/** persist() echoes what it writes; private keys must never reach stdout. */
function persistSecret(key: string, value: string): void {
  const log = console.log;
  console.log = () => {};
  try {
    persist(key, value);
  } finally {
    console.log = log;
  }
  console.log(`  .env ← ${key}=<hidden>`);
}

const cached = (key: string): string | undefined =>
  FRESH ? undefined : process.env[key]?.trim() || undefined;

/** Reuse an existing account from .env, or make one and record both halves. */
async function account(label: string, hbar: number): Promise<{ id: AccountId; key: PrivateKey }> {
  const [idKey, keyKey] = [`${label}_ID`, `${label}_KEY`];
  const id = cached(idKey);
  const key = cached(keyKey);
  if (id && key) {
    console.log(`  reuse ${label} ${id}  ${hashscan("account", id)}`);
    return { id: AccountId.fromString(id), key: privateKey(key) };
  }
  const fresh = PrivateKey.generateECDSA();
  const accountId = await createAccount(client, fresh.publicKey, hbar);
  console.log(`  new   ${label} ${accountId.toString()}  ${hashscan("account", accountId.toString())}`);
  persist(idKey, accountId.toString());
  persistSecret(keyKey, `0x${fresh.toStringRaw()}`);
  return { id: accountId, key: fresh };
}

// ── accounts ────────────────────────────────────────────────────────────────
step("accounts");
console.log(`  operator ${need("HEDERA_OPERATOR_ID")}  ${hashscan("account", need("HEDERA_OPERATOR_ID"))}`);
const treasury = await account("HUSH_TREASURY", 20);
const flats = Object.fromEntries(
  await Promise.all(FLATS.map(async (n) => [n, await account(`HUSH_FLAT_${n}`, 2)] as const)),
) as Record<(typeof FLATS)[number], Awaited<ReturnType<typeof account>>>;
persist("HUSH_FLATS", FLATS.join(","));

// ── hUSDC ───────────────────────────────────────────────────────────────────
step("hUSDC token");
let tokenId: TokenId;
const cachedToken = cached("HUSH_HTS_TOKEN_ID");
if (cachedToken) {
  tokenId = TokenId.fromString(cachedToken);
  console.log(`  reuse ${tokenId.toString()}  ${hashscan("token", tokenId.toString())}  (--fresh to mint a new one)`);
} else {
  tokenId = await createToken(client, {
    name: "HUSH test dollar",
    symbol: "hUSDC",
    decimals: DECIMALS,
    initialSupply: 10_000_000 * UNIT,
    treasury: treasury.id,
    treasuryKey: treasury.key,
  });
  console.log(`  new   ${tokenId.toString()}  ${hashscan("token", tokenId.toString())}`);
  persist("HUSH_HTS_TOKEN_ID", tokenId.toString());
}

step("associate + airdrop");
for (const [n, flat] of Object.entries(flats)) {
  try {
    await associate(client, tokenId, flat.id, flat.key);
  } catch (e) {
    // Re-runs hit this; an already-associated account is the state we wanted.
    if (!String(e).includes("TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT")) throw e;
  }
  const status = await transfer(
    client,
    tokenTransfer(tokenId, treasury.id, flat.id, AIRDROP),
    [treasury.key],
  );
  console.log(`  flat ${n} ${flat.id.toString()} ← ${AIRDROP / UNIT} hUSDC (${status})`);
}

// ── bus topic ───────────────────────────────────────────────────────────────
step("HCS topic (no submit key — readers check per-message signatures instead)");
let topicId: TopicId;
const cachedTopic = cached("HUSH_HCS_TOPIC_ID");
if (cachedTopic) {
  topicId = TopicId.fromString(cachedTopic);
  console.log(`  reuse ${topicId.toString()}  ${hashscan("topic", topicId.toString())}  (--fresh for a new one)`);
} else {
  topicId = await createTopic(client, "HUSH building bus — skyline.eth");
  console.log(`  new   ${topicId.toString()}  ${hashscan("topic", topicId.toString())}`);
  persist("HUSH_HCS_TOPIC_ID", topicId.toString());
}
const ping = await submit(client, topicId, JSON.stringify({ v: 1, type: "SETUP", ts: new Date().toISOString() }));
console.log(`  submitted seq ${ping.sequenceNumber}  ${hashscan("transaction", ping.transactionId)}`);

// ── the smoke test ──────────────────────────────────────────────────────────
step("SMOKE TEST — long-term scheduled hUSDC transfer (HIP-423)");
// Same shape as a real deal escrow (CLAUDE.md §7.2): host flat, HUSH settlement
// (operator), building admin (treasury). Two of the three must sign to move money.
const escrowKeys = [flats["302"].key, operator, treasury.key];
const escrowThreshold = thresholdKey(escrowKeys.map((k) => k.publicKey), 2);
const escrowAccount = await createAccount(client, escrowThreshold, 2);
console.log(`  escrow ${escrowAccount.toString()}  ${hashscan("account", escrowAccount.toString())}`);

const payee = flats["402"];
let scheduleId: string | undefined;
try {
  // A threshold-keyed account signs with any 2 of its 3 keys.
  await associate(client, tokenId, escrowAccount, flats["302"].key /* +operator, auto */);
  await transfer(client, tokenTransfer(tokenId, treasury.id, escrowAccount, 1 * UNIT), [treasury.key]);
  console.log("  escrow funded with 1 hUSDC");

  const id = await scheduleTransaction(
    client,
    tokenTransfer(tokenId, escrowAccount, payee.id, 1 * UNIT),
    {
      expiresInSeconds: 90,
      // Mandatory: without an admin key the violation path can never delete this.
      adminKey: operator.publicKey,
      // Signatures collected up front, so nobody has to be online at expiry:
      // 2 of the escrow's 3 keys (operator is the second, signed automatically).
      signers: [flats["302"].key, treasury.key],
      memo: "HUSH setup smoke test",
    },
  );
  scheduleId = id.toString();
  console.log(`  schedule ${scheduleId}  ${hashscan("schedule", scheduleId)}`);
} catch (e) {
  console.error(`\n  !! SMOKE TEST FAILED while creating the schedule.`);
  console.error(`  !! The network said: ${describe(e)}`);
  console.error(`  !! CLAUDE.md §7.3's autonomous settlement does NOT work as designed — fix this first.`);
  process.exit(1);
}

console.log("  polling the mirror node for up to 180s — nobody signs or submits anything from here on");
const deadline = Date.now() + 180_000;
let state = await scheduleState(scheduleId);
let announced = false;
while (Date.now() < deadline && !state?.executedTimestamp && !state?.deleted) {
  await new Promise((r) => setTimeout(r, 10_000));
  state = await scheduleState(scheduleId);
  if (state && !announced) {
    announced = true;
    console.log(`\n  indexed: waitForExpiry=${state.waitForExpiry}, signatures registered=${state.signatureCount}, expiry=${state.expirationTime}`);
    if (!state.waitForExpiry) console.error("  !! waitForExpiry is false — it would fire on signatures, not at expiry.");
  }
  process.stdout.write(".");
}
console.log();

if (state?.executedTimestamp) {
  console.log(`  PASS — the schedule executed by itself at ${state.executedTimestamp}, nobody online.`);
  // The answer CLAUDE.md §7 said we had to find out on testnet, not from the docs:
  console.log(`  Signatures registered at create time: ${state.signatureCount} —`);
  console.log("    · 2 of the escrow account's 3 threshold keys (satisfies the inner hUSDC transfer)");
  console.log("    · the operator, which is at once the create-fee payer, the scheduled-execution payer and the admin key");
  console.log("  Nothing else was needed: the recipient does not sign, and no ScheduleSignTransaction was sent.");
  console.log(`  ${hashscan("schedule", scheduleId)}`);
} else {
  console.error(`\n  !! SMOKE TEST FAILED — the schedule did not execute on its own.`);
  console.error(`  !! state: ${JSON.stringify(state)} ${state ? "" : "(mirror node never indexed it)"}`);
  console.error(`  !! ${hashscan("schedule", scheduleId)} — check the schedule's own page for the failing status.`);
  console.error(`  !! Most likely cause: a required signature for the inner transfer was not registered.`);
  process.exit(1);
}

step("bus read-back via the mirror node");
const messages = await fetchMessages(topicId);
console.log(`  ${messages.length} message(s) on ${topicId.toString()}; last = ${messages.at(-1)?.contents ?? "(none)"}`);

client.close();
console.log("\nDone. Escrow/flat keys are in .env (gitignored); none were printed.");

function describe(e: unknown): string {
  const status = (e as { status?: { toString(): string } }).status;
  return `${status ? `${status.toString()} — ` : ""}${e instanceof Error ? e.message : String(e)}`;
}
