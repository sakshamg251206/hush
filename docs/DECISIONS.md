# HUSH — protocol decisions (verified 2026-12-04)

All addresses copied verbatim from the official docs listed under each section. Re-check before mainnet (there is no mainnet).

## 1. ENS — use **ENSv2 on Sepolia**

ENSv2 is deployed on Sepolia and is the test deployment the ENS app/explorer resolve through
(https://sepolia.app.ens.domains, https://sepolia.explorer.ens.domains). The old v1 Sepolia
contracts are labelled "Sepolia (Legacy) — no longer in use". So: **v2, no fallback needed.**
Source: https://docs.ens.domains/learn/deployments/ , https://docs.ens.domains/ensv2/tutorial-app-developers/
(contracts repo commit 5026725d2a927f84de3a3a34b5bfe6cb92ae7cbb). Sepolia v2 has been redeployed
several times in 2026 — treat these as "as of today" and re-read the Deployments page if a call reverts.

| Contract | Sepolia address |
|---|---|
| UpgradableUniversalResolverProxy (read path; same addr as mainnet) | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` |
| UniversalResolverV2 | `0x24e1d8e068620b647ca097f961a61055f4f42d72` |
| ETHRegistrar | `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3` |
| ETHRegistry (.eth PermissionedRegistry) | `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4` |
| PermissionedResolverImpl | `0x115eb53f0c60696633855f90b138178fb40b2b2c` |
| VerifiableFactory (deploys per-account resolver proxies) | `0xda70306c98e97ece36f997a21368e53298572991` |
| UserRegistryImpl (for tokenised subnames) | `0x0822d199699f0a9d378617817a1439663234a126` |
| MockUSDC (registration fee token, open `mint`) | `0x240b0316df57887dbbe58b586508b19e633a14aa` |
| RootRegistry | `0xb458d6a3a77919449d03e7a6903c26827c1ec43f` |

### What changes in CLAUDE.md because of this

**a) Registration is commit-reveal and paid in an ERC20, not ETH.**
`isAvailable(label)` → `getRegisterPrice(label, duration, paymentToken)` → MockUSDC `mint` + `approve`
→ `makeCommitment(label, owner, secret, subregistry, resolver, duration, referrer)` → `commit(hash)`
→ wait `MIN_COMMITMENT_AGE` (60s) → `register(label, owner, secret, subregistry, resolver, duration, paymentToken, referrer)`.

**b) Record setters take a DNS-encoded name, not a namehash.**
`setText(bytes name, string key, string value)` on a Permissioned Resolver;
build the name with viem: `toHex(packetToBytes(normalize('402.skyline.eth')))`. `multicall(bytes[])` exists —
use it to set all of a flat's records in one tx.

**c) There is no `setApprovalForAll` for records. Delegation = role grants (Enhanced Access Control).**
CLAUDE.md §4.1 "PublicResolver delegate approval" is wrong for v2. The agent key gets write access via
`grantSetterRoles(setter, account)` where `setter` is ABI-encoded calldata of the setter, e.g.
`setText('0x', 'hush.rep', '')` — only the selector and the key matter. Root-wide alternative:
`grantRootRoles(roleBitmap, account)` with `ROLE_SET_TEXT = 1 << 4`. `grantRoles()` always reverts.
**Caveat for the demo narrative:** a role holder can write that record type on *every* name served by
that resolver instance. Since each account deploys its own resolver proxy via VerifiableFactory, give
**each flat its own resolver proxy** — then "agent 402 can only edit 402's records" is actually true.
Key-scoped `grantSetterRoles` for `hush.rep` is the tight version and is what the demo shows.

**d) Flat subnames: use "subnames as resolver records" (wildcard / ENSIP-10), not tokenised subnames.**
One registered name (`skyline.eth` or whatever is free), a Permissioned Resolver on it, and records
written for `402.skyline.eth` etc. No per-flat registration, no per-flat gas, no UserRegistry wiring.
Cost: flats aren't owned tokens, so "the flat owner owns the subname" is a simplification — disclose in
README §13. Upgrade path if time allows: UserRegistry + `setSubregistry()`.
Discovery (§9.2) then reads the building's `hush.flats` record rather than enumerating tokens.

**e) Library:** viem directly against the resolver ABI. `@ensdomains/ensjs` >= 5.2.5 has
`@ensdomains/ensjs/wallet/v2` `setRecords` if raw ABI calls get tedious. Reads (`getEnsText`) unchanged in viem.

## 2. Uniswap — **v4 on Sepolia**, no v3 fallback

v4 is deployed on Ethereum Sepolia (11155111). v3 is *not* documented on Sepolia at all, so v4 is
the only option, which conveniently is also what the track wants.
Source: https://developers.uniswap.org/docs/protocols/v4/deployments (deployments.json generatedAt 2026-11-09).

| Contract | Sepolia address |
|---|---|
| PoolManager | `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543` |
| PositionManager | `0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4` |
| Universal Router (2.1.2, newest listed) | `0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3` |
| V4Quoter | `0x68aFa8b853cAa7a2D40B0F6AEE5C4DbC147C8244` |
| StateView | `0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |

Plan: `setup-uniswap.ts` deploys our own `hUSDC-sepolia` ERC20, initialises a hUSDC/ETH v4 pool
(no hook, 0x0) via PoolManager, seeds liquidity via PositionManager, and checks liquidity with StateView
before every demo run. Swaps go through Universal Router with Permit2. Not relying on a stranger's
Sepolia USDC pool having liquidity on demo day.

## 3. Hedera — long-term scheduled transactions: **yes, use them**

HIP-423 (long-term scheduled transactions: `expirationTime` + `waitForExpiry`) shipped in consensus
node **v0.57**, mainnet March 2025; testnet runs ahead of mainnet, so testnet has it. Max expiration
window: **62 days (5356800 s)**. `ScheduleCreateTransaction` methods confirmed in the docs:
`setScheduledTransaction`, `setAdminKey`, `setPayerAccountId`, `setExpirationTime(Instant)`,
`setWaitForExpiry()`, `setScheduleMemo`, `setHighVolume`.
`ScheduleDeleteTransaction.setScheduleId(id)` works **only if an admin key was set at creation**
(else `SCHEDULE_IS_IMMUTABLE`), signed by the admin key, and only before execution/expiration.
Sources: https://hips.hedera.com/hip/hip-423 , https://hedera.com/blog/introducing-hip-423-long-term-scheduled-transactions ,
https://docs.hedera.com/hedera/core-concepts/scheduled-transaction , .../schedule-transaction/create-a-schedule-transaction

Consequences: CLAUDE.md §7.3's design stands. Always `setAdminKey` (the settlement key) or the
violation path in §7.4 is impossible. The docs don't enumerate which keys a scheduled HTS transfer
needs beyond "all required signatures" + the fee payer's signature, so **`setup-hedera.ts` ends with a
live smoke test**: schedule a 1-hUSDC transfer out of a throwaway escrow with `waitForExpiry` and
expiry at +90s, collect signatures, and assert via Mirror Node that it executed on its own. If that
test fails the whole settlement story is wrong, and better to find out on day 1.

SDK: `@hashgraph/sdk` **2.81.0**, confirmed working — no need for `@hiero-ledger/sdk`.

### CONFIRMED ON TESTNET 2026-12-05 (`pnpm setup:hedera`, ran 3×)

A long-term scheduled HTS transfer **executed by itself at expiry with nothing online**
(schedule `0.0.11734035`: created `1796414532.33`, `executed_timestamp` `1796414622.0998`, expiry
`1796414622.12`, `wait_for_expiry: true`, no `ScheduleSignTransaction` sent after creation). Money
really moved: escrow `0.0.11734034` hUSDC balance 0, flat 402 `0.0.11733949` holds 15003.000000.

**The signature question §3 said the docs don't answer:** mirror node shows exactly **3 signatures,
all registered at the create timestamp**, for a transfer out of a 2-of-3 threshold escrow:
1. + 2. two of the escrow's three threshold keys (host flat + treasury);
3. the operator — one signature covering create-fee payer, execution-fee payer (`payer_account_id`
   defaults to the creator when `setPayerAccountId` is omitted) **and** the admin key.

**The recipient never signs.** You attach the inner transfer's signatures by `freezeWith(client)` on
the `ScheduleCreateTransaction` and `.sign(k)` per key — signing the *create* registers the signature
against the schedule. Same trick works for `TokenAssociateTransaction` on a threshold account.

### JS SDK corrections (the docs' tables are Java-flavoured)
- `setExpirationTime` takes a **`Timestamp`** (`Timestamp.fromDate(d)`), not an `Instant`.
- `setWaitForExpiry(boolean)` **does** take an argument, contrary to the docs page's signature.
- `ScheduleInfo` JS fields are `signers`, `scheduleMemo`, `executed`, `deleted`, `expirationTime` —
  the docs' table says `signatories`, `memo`, `deletedAt`, `expirationAt`. Side-stepped: schedule
  state is read from the Mirror Node instead, which Hedera's own docs recommend.
- `AccountCreateTransaction.setKey()` is **deprecated** in 2.81 — use `setKeyWithoutAlias()`.

### Mirror Node gotchas (both are silent-evidence-loss traps)
- `GET /topics/{id}/messages?sequencenumber=gt:0` returns **400**, despite the OpenAPI spec declaring
  `minimum: 0`. `gt:1` is fine; from a cold cache omit the parameter entirely.
- A just-created schedule **404s for a second or two** before it is indexed. Treat 404 as "not yet",
  not as an error.

### Still unproven (Day 4)
`ScheduleDeleteTransaction` has not been exercised live. `SCHEDULE_IS_IMMUTABLE` won't bite — the admin
key is confirmed set and confirmed to be one of the registered signatures — but §7.4's
delete-then-recreate-with-penalty-split needs its own live check.

## 4. Nothing here blocks the core idea.
