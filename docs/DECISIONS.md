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

### CONFIRMED ON SEPOLIA 2026-12-05 (`pnpm setup:ens`, ran twice, idempotent)

Building **`hush-skyline.eth`** registered (first choice, was available). Resolver proxy
`0x6488D41D19490EEf18C3473D32c679F16b0bc5Be`. All 5 flats (402, 302, 301, 502, 201) have their full
§4.1 record set. All 10 addresses in §1 still current; `ROLE_SET_TEXT = 1<<4` and admin `= role<<128`
confirmed; the commit-reveal flow and argument order are exactly as §1a describes.

**The ENS track's money shot works:** agent `0x3BAAE535CA4c2B5b47Db42f29b968e2bA933c3B4` wrote
`402.hush-skyline.eth`'s `hush.rep` **with its own key** (tx
`0xe3faba7bb828f36e2e322dc22a6475f26e093bb7f5c49374b6c074800625d7c8`, 59,284 gas). Read back
independently: 402 is `{"deals":1,"kept":1,"violations":0}` while every other flat still reads
`{0,0,0}`. The building's `hush.topic` resolves to `0.0.11733955`, the Hedera topic — the two chains
are already wired through ENS. Spent 0.001 of 0.05 ETH, nearly all of it a deliberate float to the
agent wallets; Sepolia base fee is ~0.0000001 gwei, so gas never constrained anything.

### §1c and §1d were mutually exclusive — RESOLVED, with a disclosed hole

A name has exactly **one** resolver. §1c asked for a resolver proxy *per flat*; §1d makes flats
wildcard records under *one* registered name. Both cannot hold. This is structural, not a gas
problem. **Shipped:** one resolver for the building, with each agent's grant narrowed to the single
setter+key `setText(…, "hush.rep")`.

**Residual hole:** agent 402 could write *another* flat's `hush.rep`. It cannot touch any price,
quiet hour, payout address or agent key — reputation only. Disclose in README §13. Closing it
properly is §1d's stated upgrade path: UserRegistry + `setSubregistry` + per-flat `setResolver`.

### Corrections to §1a/§1b (each cost real debugging time)
- **`getResolver` takes a label string, not a namehash.** `getResolver("hush-skyline")` works;
  namehash, labelhash and tokenId all **revert**. Each v2 registry knows only its direct children,
  so the ENSv1 instinct is wrong.
- **`getRegisterPrice` returns `(uint256 base, uint256 premium)`** — two values, not one.
- **`MIN_REGISTER_DURATION = 2419200 s` (28 days)** — you cannot register for less. Also
  `MIN_COMMITMENT_AGE = 60 s`, `MAX_COMMITMENT_AGE = 86400 s`. A 5+ char name costs 8.000021
  MockUSDC/yr, and MockUSDC's `mint` is open, so registration costs only gas.
- **viem 2.58 does not export `packetToBytes`** (neither `viem` nor `viem/utils`; it is internal), so
  §1b's instruction cannot be followed as written. `packages/ens/src/records.ts` has a 12-line
  `dnsEncode` instead, which additionally **throws** on a >255-byte label where viem's silently
  substitutes a labelhash — i.e. writes records to a different name than you asked for.
- **Agent keys need their own Sepolia ETH.** Nowhere in the spec, and the failure is
  `insufficient funds for gas * price + value: have 0`, which reads exactly like a permissions
  failure. `setup-ens.ts` funds each agent before granting.
- The deployments page lists the legacy ENSv1 UniversalResolver at the **same** address as the v2
  `UpgradableUniversalResolverProxy` (`0xeEeE…EeEe`). Not a typo — the proxy was repointed. Don't
  "fix" it.

### `hush.flats` encoding — PINNED
Comma-separated **bare labels**: `"402,302,301,502,201"`. De-duplicated on read and validated as ENS
labels, so a dot in a label is rejected and a tampered record cannot point the host agent at a name
outside the building.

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

### CONFIRMED ON SEPOLIA 2026-12-05 (read-only; treasury was unfunded)

All six addresses above have code (PoolManager 24009 bytes, UniversalRouter 24380, V4Quoter 6118,
StateView 3531, PositionManager 23877, Permit2 9152). StateView's `getLiquidity`/`getSlot0` answer
correctly; V4Quoter's ABI is confirmed live. Nothing in §2 was wrong.

**The finding that would have cost us demo day.** The deployed Sepolia Universal Router (2.1.2)
requires a **six-field** `IV4Router.ExactInputSingleParams` including `minHopPriceX36` — but
`@uniswap/v4-sdk@2.4.7` *defaults to the five-field V2.0 struct*, as does nearly every tutorial.
Reproduced twice, independently, with `eth_call` against `0x7E4f…43f3` using an ERC20/ERC20 key:

| encoding | revert |
|---|---|
| 5-field | `0x` (empty — decode failed) |
| 6-field | `0x486aa307` = `PoolNotInitialized()` (decoded, reached PoolManager) |

With **native ETH as `currency0` both layouts appear to work**, because the word the decoder reads
as an offset is zero and a five-field encoding accidentally self-aligns. That false positive is why
the check must use two ERC20s. There is a regression test pinning the six-field layout and a comment
telling the next reader not to "simplify" the field away. See `FEEDBACK.md` §2–3.

**Therefore: hand-rolled with viem, not the Uniswap SDKs.** The SDK's default encoder is wrong for
this deployment, `universal-router-sdk` drags ethers-v5 + JSBI into a `verbatimModuleSyntax` /
NodeNext / `exactOptionalPropertyTypes` repo, and viem was already a dependency.

Other things only the source says: `quoteExactInputSingle` is **nonpayable and revert-based**, so it
must be simulated, not `readContract`-ed; `minHopPriceX36 = 0` disables the per-hop price check (our
bound is `amountOutMinimum`); `currency0 < currency1` is the caller's job, and comparing **EIP-55
checksummed** strings orders them wrongly because ASCII puts uppercase below lowercase.

### Two deviations from CLAUDE.md §9.3, approved 2026-12-05

1. **No bespoke hUSDC on Sepolia.** We reuse ENS's **MockUSDC**
   `0x240b0316df57887dbbe58b586508b19e633a14aa` — verified live: symbol `USDC`, **6 decimals**, open
   `mint(address,uint256)`. Deploying our own would mean adding a Solidity toolchain (the repo has
   none) and deploy gas, to obtain a token with identical properties; this way one faucet token
   serves both the ENS registration fee and the Uniswap leg. `HUSH_SEPOLIA_USDC` in `.env`
   overrides it, and the script re-verifies decimals and the open mint before trusting it.
2. **Pool price is 1 ETH = 1,000,000 hUSDC**, not a realistic ~3,000. hUSDC is our own faucet token,
   so its peg is arbitrary, and pricing ETH expensively is what keeps the demo affordable: a 500
   hUSDC payout then costs ~0.0005 ETH, so a thin full-range position fills it inside the 1% bound.
   At 3,000 the same depth would need ~100× more faucet ETH. **Disclose in the README** alongside
   the other simplifications. Both this and `SEED_ETH` are documented knobs at the top of the script,
   and after seeding it quotes a 500 hUSDC payout and warns if price impact exceeds the bound.

### Pool parameters and cost
Fee **3000 (0.30%) / tickSpacing 60**, hookless, liquidity full-range (`±887220`, the widest
multiple of 60 inside v4's `±887272`) so the position cannot fall out of range mid-demo.
`swapTo` pays the neighbour directly: `SWAP_EXACT_IN_SINGLE → SETTLE_ALL → TAKE(currencyOut,
recipient, OPEN_DELTA)` — one tx, and the payout never rests in the treasury.

**Treasury needs 0.1 Sepolia ETH**: 0.02 into the pool as liquidity (recoverable — it is a position
the treasury owns, not a fee), ~770k gas for setup, ~220k per payout swap. At Sepolia's current
83 wei gas price the gas is nil; at 5 gwei it is ~0.0039 ETH setup and ~0.0011 per swap. The script
refuses to start below 1.5× the requirement, because a half-finished setup leaves an initialised
pool with no liquidity — which looks healthy right up until the demo swap reverts.

### CONFIRMED ON SEPOLIA 2026-12-05 — the payout path works end to end

Our pool: **fee 1000 / tickSpacing 20**, hookless, `poolId`
`0xe8c92ce476674868c0ec7182d5096a063830e758c2e7d0101b212b07845bae35`, price 1 ETH = 100,000,000 hUSDC,
liquidity 1.2e14 from 0.012 seed ETH. A 500 hUSDC payout quotes at **14 bps** (10 fee + 4 impact),
comfortably inside the 1% bound.

Live swap, driven by ENS: `402.hush-skyline.eth`'s `hush.payout` says `{chain:sepolia, token:ETH}`, so
500 hUSDC was swapped to ETH and delivered **directly to the address in its `hush.agent` record** —
tx `0x1caffa900f620cebcf9549b6a09af3edd2e683398740e08d10d49b6fbe543450`, amountOut
0.000004992921696343 ETH, recipient balance delta exactly equal. `modifyLiquidities` worked first try.

### Three bugs found by running it, all now fixed

1. **The depth check measured impact against the configured constant, not the pool's live price.** When
   the pool turned out to be initialised at someone else's price, the comparison was against a price
   that did not exist, and an 18%-slippage quote printed a cheerful tick. It now reads `sqrtPriceX96`
   from the pool and **throws** instead of warning.
2. **`quote()` defaulted to a fee tier that was not our pool.** `poolKey`'s defaults were 500/10 while
   the script had just created 1000/20, so the depth check quoted a **stranger's** pool. Root-cause
   fix: the library defaults now *are* our pool's parameters, so a caller who forgets still lands on
   ours, and the script also passes the key explicitly and asserts the quote came back for it. A
   quote that *beats* the live mid by >100 bps is now an error — being too good is the signature of
   quoting the wrong pool.
3. **The funding guard demanded seed money on every run**, so a re-run against an already-seeded pool
   failed — the opposite of the idempotence §9.3 asks for. Split into a gas guard (always) and a seed
   guard (only when about to mint).

### Fee tier probe, 2026-12-05
Of the ETH/MockUSDC keys: **500/10 is taken by a stranger** (~22,000 USDC/ETH, 1.5e13 liquidity) and
**3000/60 by our own first attempt** (1e6 price, 2e13 liquidity, 0.02 ETH still in it — recoverable by
burning the position, not worth doing). 100/1, 1000/20, 2500/50, 4000/80, 10000/200 were untouched.
We took 1000/20. The script now **refuses** a pool already initialised more than 2× away from our
intended price: it is not ours, and §9.3 forbids depending on a stranger's liquidity on demo day.

### Previously untested write path — now proven
`initializePool`, `mintPosition`, `ensureAllowance` and `swapTo` are code-reviewed and typechecked
but **unrun** — the treasury had 0 ETH. The biggest untested surface is
`PositionManager.modifyLiquidities` (the `MINT_POSITION`/`SETTLE_PAIR`/`SWEEP` encoding), taken from
current v4-periphery source but not confirmed against the deployed contract the way the router was.
**Expect to debug it once, on the first funded run.**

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

### §7.4 VIOLATION PATH — PROVEN ON TESTNET 2026-12-05

Escrow `0.0.11735037` funded with 150 hUSDC (100 prices + 50 bond) from a 2-of-3 threshold account:

1. default settlement scheduled — `0.0.11735042`, 70→402, 30→301, bond 50→host;
2. violation detected, `ScheduleDeleteTransaction` **before expiry** → `SUCCESS`, mirror node then
   reports `deleted: true, executed_timestamp: null`;
3. penalty settlement scheduled — `0.0.11735049`, 105→402, 45→301, host forfeits the bond;
4. it **executed on its own** at `1796419530.070008228`. Final balances: escrow 0, 402 +105 hUSDC,
   301 +45 hUSDC, host nothing.

So the whole §7.2/§7.3/§7.4 design is confirmed end to end: threshold escrow, a default schedule that
fires unattended, and a delete-and-recreate that redistributes the bond. No design change needed.

API notes for whoever writes `settle/`: `addTokenTransfer` **sums per account**, so a multi-leg split
is built by adding legs to the pair `tokenTransfer()` returns rather than constructing a transaction
from scratch (`@hashgraph/sdk` is not a root dependency, only `packages/hedera`'s). Associating a
threshold-keyed account needs one explicit member key — the operator's own signature supplies the
second of the two.

### Freshness is judged against **consensus** time, not the local clock

CLAUDE.md §4.2 said `verify` rejects any `ts` more than 5 minutes from now. Read as the *local* clock
that makes §4.3's `rebuild()` impossible: replaying the topic from sequence 1 would reject every
historical message and produce an empty cache. `bus/poll()` therefore passes the mirror node's
**consensus timestamp** as `now`. That is the better clock anyway — the network's, not ours — and it
keeps the anti-replay property: re-submitting an old valid message gets a *fresh* consensus timestamp
far from the signed `ts`, so it is still dropped as stale.

## 4. Nothing here blocks the core idea.

---

## 5. HashScan links return HTTP 404 to every non-browser client. They are not broken.

**VERIFIED (2026-12-05).** Checking the README's links with `curl` showed `404` for all five
HashScan URLs while `hashscan.io/` itself returned `200` — which looks exactly like a wrong path
format, and is not.

HashScan is a client-side SPA served as static objects from Google Cloud Storage
(`server: UploadServer`, `x-goog-*` headers). GCS has no SPA rewrite rule, so any path that is not a
stored object gets the bucket's 404 fallback — and that fallback **is** the full HashScan
`index.html`, bundle and all. The browser loads it, the client-side router reads the path and renders
the right page. A browser `User-Agent` changes nothing, because the status is about the path, not the
client.

So the status code says nothing about whether an entity exists. The Mirror Node REST API is the
authority, and it confirms every claim the README makes:

| Entity | Mirror Node says |
|---|---|
| topic `0.0.11733955` | exists, messages from sequence 1 |
| token `0.0.11733952` | `hUSDC`, 6 decimals |
| schedule `0.0.11734035` | `executed_timestamp` set, `deleted: false` — the unattended settlement |
| schedule `0.0.11735042` | `executed_timestamp: null`, `deleted: true` — torn up on violation |
| schedule `0.0.11735049` | `executed_timestamp` set — the replacement that paid the penalty split |

Check links with the Mirror Node (`/api/v1/topics/{id}/messages`, `/tokens/{id}`, `/schedules/{id}`),
never with an HTTP status against HashScan.

---

## 6. Full-project audit (2026-12-05). Seven things the demo claimed and did not do.

Read end to end from `packages/protocol` upward. Every finding below was a gap between what the
README/CLAUDE.md asserted and what the code on the live path actually executed — not a style
complaint. Recorded because each one is the kind of thing a judge could reasonably ask about.

### 6a. The host's plan was computed, printed, and discarded

`planHost` returns one of ACCEPT_ALL / COUNTER / SHORTEN / MOVE / CANCEL. The next loop in
`demo-run.ts` iterated the **original** quotes and published an ACCEPT for each at its original
price, whatever the plan said. Consequences:

- No `COUNTER` was ever published. §1.3's "agents negotiate in rounds over a public message bus" and
  §12's step 3 did not happen in any of the first five successful runs.
- The `COUNTER` message type, `planHost`'s counter validation and the `neighbourCounter` guardrail
  were dead code on the live path — written, unit-tested, never executed.
- A `CANCEL` plan would have escrowed money anyway.

Fixed with a real round loop. SHORTEN/MOVE change the window and re-price (every old quote was for a
different night), COUNTER is terminal per flat — taken or the flat leaves the deal — and `roundLimit`
bounds the loop, which *is* §6's auto-decline.

### 6b. Why a counter could never have happened anyway

Worth writing down, because it is a genuine interaction and not an oversight in one line.
`fallbackQuote` prices at `clamp(hours × floor × factors, [floor, ceiling])` and `effectiveFloor` is
`floor`. So whenever the hour count is below 1 — or the dB factor is 1 — the quote **is** the floor,
and there is nothing for a host to negotiate down to. Counter room exists only where
`hours × factors > 1`.

With the old budget (600 against 345 asked) the host accepted everything regardless. The budget is
now **300**, so `host.budget` denies, and the denial is what drives the negotiation. Only 402 (90
quiet minutes against a 150 floor → 225) has room; it is countered to exactly 150 and its own floor
rule accepts. Four tests pin these numbers, because a later budget edit would silently turn the
negotiation back into "accept everything" and nothing would fail.

### 6c. `hostCommitment` was advisory

It was computed, printed and published to HCS — and never enforced. `requireAllow` was imported into
`demo-run.ts` and called nowhere in it. CLAUDE.md §0.3 ("every money action goes through the
guardrail layer") was not true of the host's own budget. Now gated before escrow, with `needs-human`
auto-approved and announced per §10's cut.

### 6d. `settle.checkRecipients` was never called

§6's "no payout to an address not resolved from ENS at settlement time" did not run. Switching it on
failed the next live run immediately — which is how 6e was found.

### 6e. Every `hush.hedera` record on chain said `0.0.0`

`setup-ens.ts` read `HUSH_HEDERA_<label>`. Nothing has ever written that variable; `setup-hedera.ts`
writes `HUSH_FLAT_<label>_ID`. The `|| "0.0.0"` fallback turned the mismatch into a silently
published placeholder on all five flats, and settlement used `.env` instead — so the §6 recipient
rule, had it run, would have been comparing a local file against itself.

Fixed three ways: a missing id is an error in `setup-ens.ts` rather than a guess, the five records
are written with the real accounts, and `demo-run.ts` takes the payout account from `profile.hedera`
(ENS) rather than `.env`. `pnpm check-env` now compares ENS against `.env` for every flat, so this
class of bug fails before a run instead of three minutes into one, after the escrow is funded.

### 6f. The two setup scripts disagreed about the fifth flat

`setup-hedera.ts` had `501`; `setup-ens.ts` and `personas.ts` had `201`. So `201` was discoverable
through `hush.flats` with no Hedera account to be paid into, and `demo-run.ts` carried a comment
about excluding "the fifth flat". `201` now has an account (`0.0.11738624`), associated and funded;
`501` stays in the list so accounts already created are not orphaned.

### 6g. `setRecords` never waited for a receipt

`writeContract` resolves when the node *accepts* the transaction. So step 10 printed
"rep → {...}" with an explorer link for a write that may have reverted — and a missing
`ROLE_SET_TEXT` grant is exactly the failure that would hide there, on the one claim the ENS track
is being shown. Now waits and throws on a non-success receipt, naming the likely cause.

### 6h. The violation path raced the schedule it had to delete

The default settlement was scheduled 45 s out, and between creating it and deleting it the demo
publishes a dozen signed readings to HCS — about 20 s, and not under our control. A slow run would
hit `SCHEDULE_ALREADY_EXECUTED`, the host would quietly keep its bond, and step 7 would die on
camera. The default is now 180 s; the *penalty* schedule is the one that must fire fast and still
does, so the demo waits no longer than before.

### 6i. The host reported its own violation

§4.2 assigns `VIOLATION` to "settlement", and in a one-process demo that was the host's key — so the
offender reported its own offence. `store.authorise` already accepted a VIOLATION from the host *or*
from a party to the deal, so the reporter is now chosen **from the evidence**: necessarily a flat
whose own signed readings prove the case. It also exercises the `isParty` authorisation path, which
until now never ran in anger.

### 6j. `scripts/` and `apps/web/` were never typechecked

`tsconfig.json` references only the five workspace packages, so `pnpm typecheck` never looked at the
setup scripts, the dashboard, or `demo-run.ts` — **the submission**. Every type error in it had been
found by running it. `tsconfig.scripts.json` now covers them at the same strictness and `pnpm
typecheck` runs both; it caught a stale variable on the first invocation.

### 6k. One guardrail is still deliberately not on the live path

`requestRate` (§6: at most one REQUEST per host per hour) is unit-tested and **not** enforced in
`demo-run.ts`, because enforcing it would refuse every run after the first — the demo is run
back-to-back while rehearsing, and three consecutive clean runs is the bar it is held to. This is a
property of the demo harness, not of the rule, and it is the only §6 rule not exercised live. Said
here rather than left for a judge to notice: everything else in §6 now runs, and the public log shows
each decision with its rule name.

### Checked and found sound

Worth recording so it is not re-audited: `canonical`/`messageId`/`verify` (zod's `.datetime()` does
validate ranges, so no `NaN` reaches `Date.parse` and the freshness window cannot be bypassed);
`store.authorise`'s transition edges and `isParty` (the host does address every neighbour with an
ACCEPT, so neighbours really are parties); the bus's agent-cache TTL and refresh cooldown;
`detectViolation`'s two-reporter requirement; `shareBond`'s exact-remainder split; `poolKey`'s
lowercase ordering; `amountOutMinimum`'s refusal to ever return 0; `fetchMessages`' pagination; and
`claude-sonnet-5-5` being present on the configured key, so the LLM path's only blocker is credit.

---

## 7. `agentd` — the agents actually run (2026-12-05, branch `agentd`)

Until now `apps/agentd` was a library: `index.ts` was five re-exports and every behaviour the
architecture diagram attributed to "one process hosting N flat agents" actually lived in
`scripts/demo-run.ts`, top to bottom, one deal, waits compressed, approval auto-clicked, owners'
private situations hardcoded as string literals. The protocol was real; the agent was not.

**Shape.** `agent/index.ts` is a pure `react(ctx, msg) -> Intent[]`: it decides, it never acts.
`daemon.ts` performs the intents — publish, fund, hold for a human, log. Everything irreversible is
on one side of that line, which is why a whole negotiation can be tested against a list of rows with
no chain, no keys and no network (21 tests), and why a restarted agent behaves identically: the rows
come from HCS, not from memory.

**Owner context left the source tree.** `config/flats/<label>.json`, gitignored, one file per flat.
A budget and a cap are private instructions to your own agent; a floor is a public price other
agents must read before they negotiate, so it stays in ENS. `402.example.json` is committed, the
real ones never are.

### Three things only running it could find

**7a. Quiet hours had no timezone.** `quietMinutes` read UTC hours, so `hush.quiet` of
`"23:00-08:00"` on a building in India was evaluated as if 23:00 IST were 17:30. The first live run
of `agentd` priced a genuine 23:30 party at **zero for all four neighbours** — `total 0 / budget
300000000`. Not a rounding error: a whole building silently giving its nights away. `demo-run.ts`
had hidden this by deriving its window from UTC. Fixed with `zoned()` over `Intl` (stdlib, knows DST
history), a `tz` field inside `hush.rules`, validated against the runtime's zone database so a typo
fails at the record rather than becoming a free party. Written on chain:
`0xb4998817fdaea328440d4931720c73e92e7571e5d2f1f413140fd333e104102a`. Default stays `UTC` so records
written before this keep their old meaning instead of shifting under us.

**7b. Countering stalled the deal.** The host countered the expensive flats and said nothing to the
rest — who were not negotiating, so they never spoke again, and the host waited for a reply nobody
owed it. Deadlock, invisible in the scripted demo because the script moved on regardless. A counter
round now answers *every* neighbour, and the bill is re-checked against what it actually commits to.

**7c. A host trusted the price in someone else's message.** `hostMaybeEscrow` read the amount to
escrow from the neighbour's ACCEPT. A neighbour writes that field itself, so any flat could accept
at a number nobody offered and the host's agent would fund it. The host now reads its own outbound
ACCEPT or COUNTER; a neighbour's reply must agree or the deal is not funded. Found by the commit
review, with two more in the same pass: an agent would act as host on a deal it never opened, and
counted QUOTEs from names outside the building toward "everyone has answered".

### Not done yet

- `escrow` is an intent the daemon declines to perform: an agreed deal is announced and held.
  Deciding which process may spend is a separate decision from deciding what the agents conclude.
- Approvals arrive on stdin (`approve <dealId>`). The rule is what matters and it is tested; a
  phone notification is the same decision from a better place.
- Meter, violation and settlement still only run inside `demo-run.ts`.
- **One deal can hold for approval twice**, and a live run does: once on the plan (270 > cap, before
  any COUNTER or ACCEPT is sent) and once on the funding (the same 270, now agreed). They are
  genuinely different commitments — "go and agree these numbers" is not "pay this bill" — so this is
  left as it is rather than quietly collapsed into one. It is still two notifications for one night
  and an owner would resent the second. Collapse it only by making the first approval carry forward
  explicitly, never by dropping the funding check.

### Proven on the live topic (2026-12-05, deal `hush-1796464009137`)

Five agents, one process, nothing scripted. `pnpm ask 302` published a REQUEST and exited; everything
after it was the agents reading the topic. Four neighbours priced it from their own owners' nights
(seq 379–382), the host held for its owner at the cap, and on approval accepted 201, 301 and 502 at
their quotes and countered 402 (seq 383–386). 402's own guardrail took the counter at exactly its
published floor — `offer 150000000 >= floor 150000000`, seq 387 — and the host arrived at funding.

### 7d. Funding a deal exactly once, and the two attempts it took

The reactor's guard against re-funding is the ESCROWED message on the topic — which exists only
after a publish *and* a poll. In those seconds a second ACCEPT in the same batch, or an owner
typing `approve` twice, opens a **second escrow account** holding real money that nothing will ever
pay out. Fixed with `store.claimEscrow(dealId)`: one atomic `INSERT OR IGNORE` on a primary key, in
a table `rebuild()` does not clear, because it records our own irreversible acts rather than the
public record — HCS cannot tell us about a transfer whose announcement is the thing that crashed.
Approvals and bus messages now share one queue, so they cannot race.

**The first version of that fix was itself wrong.** It released the claim on any failure of
`openEscrow`, treating it as atomic. It is three chain operations — create account, associate
token, transfer — and a transfer that errors *after submission* may still have landed. From the
caller that is indistinguishable from one that never left, so releasing let a retry send the money
again: the precise failure the claim existed to prevent. Now the claim is released only for the
read-only phase (ENS resolution, `checkRecipients`); from the first chain call it stands, and
`openEscrow` reports the account id through `onAccount` the moment it exists, before any funds are
sent, so a failure mid-way still says where to look. A stuck deal is an operator's problem; a second
escrow is a lost balance.

Both versions were caught by the commit review, not by me.

---

## 8. The front door (2026-12-05 evening, branch `agentd`)

HUSH had a dashboard that could replay a night and a daemon that could hold one, and no way to get
from the first to the second. The only code that could *start* a deal was `scripts/demo-run.ts`.
Everything below came out of closing that, and most of it came out of running it rather than reading
it.

### 8a. One process, not two

`apps/web/server.ts` is now `startWeb({ store, bus, control })`, called from inside
`scripts/agentd.ts`. `pnpm web` is an alias for `pnpm agentd`.

Two processes each replayed the whole topic into their own `:memory:` cache, and only one of them
held the keys. The browser needs the same cache the agents decide from, and the only code that may
move money was already in the daemon. Keeping them apart is what produced two products — a demo and
a daemon — where the README described the union of both.

### 8b. `hush.owner` — a second ENS permission

| record | holds | may |
|---|---|---|
| `hush.agent` | an EVM key on the agent host | *speak* for the flat: sign bus messages, write `hush.rep` |
| `hush.owner` | a person's wallet | *instruct* the flat: ask for a night, approve a held deal |

Added as an **optional** record, so flats registered before it existed still parse — but a flat with
no `hush.owner` cannot be hosted from at all. There is no fallback to "you reached the port".

Sign-in is a `personal_sign` over a nonce challenge; the server recovers the address and compares it
against the record resolved from Sepolia at that moment. No gas, no transaction, no key in the
browser. `pnpm claim <flat> <wallet>` writes it, signed by the building owner's key — the agents'
grants are narrowed to `hush.rep`, so **an agent cannot appoint its own owner**, which is the point.

Written for all five flats: `pnpm claim --list` shows them.

### 8c. The published budget binds

§4.2 always had `budget` in the REQUEST body. The host's limit is now
`min(config.budget, request.budget)`, read back off the host's **own REQUEST** rather than held in
memory — so a restarted daemon and any neighbour replaying the topic compute the same limit.

Writing it exposed a bug in the first version: the planner was handed the standing budget while the
guardrail enforced the lower one, so the agent planned to accept every quote and was then refused by
its own rule. A deal that dies in a note instead of a counter-offer, for no reason the neighbours can
see. The planner is told the limit that will actually be enforced.

### 8d. §6's rate limit finally guards something

`guardrails.requestRate` was written and unit-tested months before anything could create a REQUEST.
It is enforced in `daemon.request()`, counting that host's REQUESTs **off the topic**, so a restart
does not hand anybody a fresh hour — proven by it refusing a test run across a restart tonight.

It also keeps a per-flat in-memory "asked at", because the topic lags by a poll interval: two
requests a second apart both look back at a log where neither has appeared yet, and both were
allowed. HCS stays the source of truth for history; the map closes the few seconds in which it
cannot yet have the answer.

### 8e. The tail of a deal, in the daemon

Three reactions, all decisions over rows from the public log, so the verdict a neighbour reaches, the
verdict the host re-derives and the verdict a judge replaying the topic reaches are the same verdict
by construction:

- **READING → VIOLATION**, published by a kept-awake neighbour whose *own* signed readings are part
  of the evidence. Not the host (nobody believes a host reporting its own offence) and not a
  bystander (not a witness).
- **VIOLATION → recompute**, by the host, after **re-deriving the verdict from the readings**. A
  neighbour who could make a host forfeit a bond by merely asserting a violation would be a
  neighbour worth bribing.
- **SETTLED → `hush.rep`**, each agent writing its own and only its own. The shared-resolver grant
  would let an agent write a neighbour's reputation; this declines to even though the chain allows
  it.

Plus a watcher per funded deal: wait for the schedule to execute, pay the Sepolia leg, publish
`SETTLED`. **It is in memory.** A restart mid-party loses the receipt, not the money — the schedule
fires regardless. The daemon lists deals in that state on boot rather than pretending otherwise.

### 8f. Found by running it

1. **An agent ignored its own messages off the topic.** Correct for not looping on your own quotes;
   exactly wrong for a meter, where "my microphone just heard something" is the most natural trigger
   there is. Three message types are triggers rather than echoes now, each safe because what it
   leads to is already guarded by something on the log.
2. **A night everyone prices at zero created an escrow account to hold nothing** and then failed
   `settlementSums` as "no payouts and no refund" — *after* the account creation was paid for. Every
   flat quoting zero is the right answer to a Tuesday afternoon. Nothing to hold means nothing to
   schedule and nothing to settle, and it says so.
3. **Invented evidence.** A READING's envelope `ts` is checked against consensus time by the
   protocol, but `windowStart` is just a number in the body — a flat holding its own key could sign a
   reading now describing three in the morning and have a host penalised for a window that never
   happened. A window cannot start after the message reporting it was written. Adding the filter
   broke four of my own tests, whose fixtures signed readings hours before the windows they
   described; the fixtures were what was unrealistic.
4. **Reputation answered to the accusation, not the evidence.** A party to a deal can get a
   VIOLATION onto the log, and the host already refused to re-split on one the readings did not
   support — so a neighbour could blacken a host's public record for free on a claim this same code
   declined to act on. Both now read the same `verdict()`.
5. **I leaked the private owner context.** `/api/flats` served `owner.context` — "exam Sunday",
   "works nights" — to anyone who could open the page, for one commit. §13's entire privacy claim is
   that a neighbour's situation stays private while its price is public. `pnpm smoke:web` has a
   regression check for it.
6. **I broke the meter page.** `/api/flats` changed shape and `meter.html` consumed the old one.

### 8g. A brain is only working if it answers a question

Every price in every live run came from the §5.1 formula. `check-env` said `ANTHROPIC_API_KEY
works`, and the daemon said `priced by fallback`, and both were telling the truth about different
questions: the key is valid, **the account has no credit**, and `/v1/models` does not care.
`if (apiKey)` is not a health check.

The log line now says *why* it fell back, and that one change found it in a single run. Four things
followed:

- The daemon picks a provider that **answers** — one six-token completion per candidate at boot.
- `check-env` probes a real completion, on **every** configured provider instead of stopping at the
  first key. That is why the working Groq key sitting in `.env` had never been tried.
- `max_tokens` 512 was enough for the answer and not for the thinking: `gpt-oss` returns reasoning
  separately and ran out of budget before writing content, arriving as `no JSON object in reply: `
  with nothing after the colon. The answer is ~30 tokens; the budget is 1200.
- `GROQ_API_KEY` is recognised on its own rather than copied into `HUSH_LLM_KEY`. A copied secret is
  one you can rotate in the wrong place and never notice, and the only symptom is the word
  "fallback". The endpoint was verified with a models listing *and* a chat completion; the model id
  stays explicit because ids get renamed.

**Verified brain:** `https://api.groq.com/openai/v1`, `qwen/qwen3.8-27b`. `pnpm smoke:brain` gets ten
model decisions, every reason shareable, none leaking owner context, and 301 *declining* a night the
formula would have sold for nothing.

Groq's per-model TPM limit (8,000 on `gpt-oss-120b`) is reached when five agents price the same
request in one round; the quote then falls back with the 429 printed. Not fixed — the honest display
of it is the mitigation.

### 8h. Evidence from the live run

Deal `hush-1796476191344`, asked for through the HTTP front door with a wallet signature checked
against ENS:

| | |
|---|---|
| REQUEST | seq 631, signed by `502`'s agent key |
| quotes | `402` 150 hUSDC, `302` 60 hUSDC (window inside *their* quiet hours); `301` and `201` zero |
| escrow | [`0.0.11745946`](https://hashscan.io/testnet/account/0.0.11745946), 315 hUSDC = 210 prices + 105 bond |
| schedule | [`0.0.11745947`](https://hashscan.io/testnet/schedule/0.0.11745947), `waitForExpiry`, fires at the agreed end + grace |

**Still unrun on the live path:** the daemon's own violation → re-split → Uniswap → `SETTLED` →
`hush.rep` tail. The code is there and unit-tested; the one real swap on chain was made by
`demo-run.ts`. It needs a window inside a flat's genuine quiet hours, which on this building means
after 23:00 in `Asia/Kolkata`. See `docs/RUNBOOK.md`.

---

## 9. The whole night, live, and the four bugs it found (2026-12-06, 02:03 IST)

Everything before this was proven in pieces. This is the first time the daemon carried one deal from
a person's question to a settled receipt without a script, and the first time the owed tail —
violation, re-split, cross-chain payout, reputation — ran on the live topic.

**Deal `hush-1796502437673`**, topic `0.0.11733955`, window 02:03–02:11 IST:

| | |
|---|---|
| asked by | `0xb963…186c`, the wallet `hush.owner` names for 502, via `personal_sign` — seq 3620 |
| declined | 201, 301 — the window is outside the quiet hours they publish (seq 3621, 3622) |
| quoted | 302 at 60 hUSDC (seq 3623); 402 at **510** (seq 3624), priced by the model |
| haggled | host accepted 302, **countered 402 to 150** (seq 3626), 402 accepted at exactly its published floor (seq 3627) |
| escrowed | `0.0.11751390`, 315 hUSDC = 210 prices + 105 bond; schedule `0.0.11751391`, `waitForExpiry` (seq 3628) |
| measured | eight signed readings from two meters, 97 dB against 70 agreed (seq 3629–3634, 3636, 3637) |
| accused | one VIOLATION, by 302, three consecutive windows of its own evidence (seq 3635) |
| re-split | `0.0.11751391` deleted (SUCCESS), `0.0.11751457` created: 402 → 225, 302 → 90 |
| settled | executed at `1796502931.006827304` — **nobody signed anything at expiry** |
| swapped | 225 hUSDC → 2234986557723 wei on Uniswap v4, to the address re-resolved from 402's name: `0xf91cfe08…` |
| receipted | SETTLED at seq 3638, both legs, both ids |
| reputation | 302 `0xe6cb8e33…`, 502 `0x4eaef938…` — each written by that flat's own agent key |

### Why it took three attempts

Two earlier runs that evening failed, and both failures were real bugs rather than bad luck.

**9a. A deal stalled forever when the last neighbour to answer declined.** `hostOnQuote` waits until
every neighbour has said something before it plans, and a DECLINE only wrote a log line. Deal
`hush-1796478689785`: 201 and 402 quoted, 302 and 502 declined, 502 answered last — four agents had
spoken and the host never replied to any of them. A decline is an answer; it now completes the
round. The planner already coped with a shorter list of quotes, it was simply never reached.

**9b. The same accusation was published twice.** Earlier on this topic 402 posted VIOLATION at seq
892 *and* 893. Two READINGs delivered in one mirror-node batch each decided from a cache that could
not yet show the other's VIOLATION — the same race as the request rate limit, and the same fix: a
note of what this process has sent, taken inside the serialised section, marked before the
submission and dropped again if it fails. The store had always rejected the duplicate on the read
side (`drops {authorisation: 1}` on replay), so the damage was a second public accusation rather
than a second penalty. It fired correctly during the successful run: *"VIOLATION for
hush-1796502437673 is already on the topic — not sending a second"*.

**9c. A flat that accepted the host's counter was not party to its own deal.** `agreed()` read only
the host's ACCEPTs, so a flat the host *countered* — the whole interesting branch of the negotiation
— was invisible to the evidence rule. In this very run 402 was paid 225 hUSDC and yet could not
report a breach of the night it had been paid for, its meter was not evidence, and it never wrote
its reputation. Had 402 been the only flat charging, the night could not have been policed at all.
`hostMaybeEscrow` had always had this right; who is paid and who is a witness are now read from the
same rule.

**9d. And then the counterparty could write the contract.** Fixing 9c by pooling both sides' ACCEPTs
meant the agreed `end` could come from a *neighbour's* ACCEPT, where `terms.endBy` is attacker-
controlled and the latest end wins: one flat could push the end a week out and the past-end rule
could never fire again. Membership and terms are different questions. Membership now comes from
either side's acceptance — and only when the price matches the offer, as `hostMaybeEscrow` already
demanded before funding anything — while terms come only from messages the **host** signed.

### What this run still did not show

- ~~**402 never wrote its reputation**~~, for 9c, which was found by this run and fixed after it.
  **Closed at 04:34 IST** by deal `hush-1796509657781`, a kept night on the same live path: 301 and
  402 quoted, 502 accepted both at 150 hUSDC, escrow `0.0.11752712`, schedule `0.0.11752714`
  executed unattended, 150 hUSDC swapped to ETH
  (`0x1e7210936da6380aad59b9b2dd9ae16ce939982117aa9d8c57b5cd8085f523de`), and **402 wrote its own
  `hush.rep`** (`0x5569eb427883688f9405ea78c4d370c46a982b7a8348cb717092973f8d28f5cf`) alongside 301
  and 502. No violation in that run — nobody fed the meter — so it is the kept-deal counterpart to
  §9's broken one, and the two together exercise both halves of `settle/`.
- **The above-cap hold did not appear** in either run, because 210 and 150 hUSDC both fit under
  502's 250 cap. It is proven
  separately: deal `hush-1796479461552` agreed 270 against a 300 budget and a 250 cap, the host
  prepared the commitment, published nothing, and waited for an owner who never came. Nothing moved.
  Which is the point of it — but a hold that is never released is only half the demonstration.
- **Restart recovery is still not built.** `hush-1796479461552`'s hold died with its process, and two
  older funded deals still owe a cross-chain leg that no process will now re-derive. Both are
  disclosed rather than fixed; the schedules themselves fire regardless.

### 9e. The same race, a third time, with money behind it (02:57 IST)

The re-run meant to close §9c's gap found a worse bug instead. Deal `hush-1796506038056`:

```
3643  402 → QUOTE 150                 its own published floor
3645  502 → ACCEPT 402 at 150         plan A
3647  502 → COUNTER 402 at 148        plan B, under that floor
3648  ESCROWED 225 hUSDC              funded against plan A
3649  402 → DECLINE "below what I can accept"
```

The host escrowed money for a flat that then refused the deal. `hostOnQuote` has always refused to
plan twice — it returns nothing once an ACCEPT or COUNTER is on the log — but it reads that log from
a cache the mirror node has not caught up with, and two QUOTEs arrived in one batch. Because the
model is not deterministic the two plans disagreed, and the second undercut the floor the first had
already agreed to.

This is the third appearance of one race: the request rate limit, the duplicate accusation, and now
the plan. All three are reads of a cache that cannot yet show this process's own publish, and all
three are now closed at the same seam — a claim taken inside the daemon's serialised section before
anything is signed. **The lesson worth keeping: a guard that re-reads shared state after acting is
not a guard. HCS is the source of truth for history, never for what this process did a second ago.**

The deal was allowed to settle rather than stranding its payout — it executed at expiry unattended
and paid 402 through a second live Uniswap swap, [`0xb28ac711…`](https://sepolia.etherscan.io/tx/0xb28ac711feae0514a1707f4470d531999dc435c2f9e99550d7624deca588a410).
It is an exhibit, not evidence: do not cite it as a clean negotiation, because a flat that was paid
had declined.

---

## §9f — The agents were doing arithmetic, and getting it wrong

**6 Dec, 05:35 IST.** A browser-driven night, `hush-1796514809550`: Flat 302 asked for
23:05–23:55 IST on Sunday 6 Dec, 75 dB, budget 400. Four neighbours answered and three of them
were wrong:

| flat | minutes of that night inside **its own** published quiet hours | it quoted |
|---|---|---|
| 402 | **50** — and 12-07, the date it blocks, is not in the window | **DECLINE, "unavailable on this date"** |
| 502 | **0** | **1,200 hUSDC** |
| 201 | **0** | **100 hUSDC** |
| 301 | 0 | 0 ✓ |

Total 1,300 against a 300 budget, so the host refused and the deal sat open forever.

Every one of those numbers was already computed, correctly, inside `priceRequest` — `quietMinutes`,
`datesSpanned`, `effectiveFloor` — and used **only to validate the model's answer**, never to inform
it. The model was handed UTC instants, the quiet-hour strings and the `dnd` list and asked to do the
timezone conversion, the overlap and the date-set membership itself. It is bad at all three. The
request was `2026-12-06T17:35:00Z`; 402 converted that into a blocked date it is not.

The prompt also taught the wrong order of magnitude: *"`floor: 150000` means 0.15 hUSDC per hour"*,
while every live floor is `150000000`. Nothing anchored what a correct answer looks like, so 502 —
with **zero** costly minutes — invented 1,200.

**The fix is to hand over the arithmetic, not to clamp the output.** `priceRequest` now passes a
`facts` block: the window in the building's own local time, the local dates it spans,
`onBlockedDate`, `minutesInsideYourQuietHours`, the least it may quote, and `referencePrice` — the
§5.1 formula's own answer, as an anchor to adjust rather than a number to re-derive. The model's job
is judgement; the arithmetic was never its job.

One rule was added with it: **a neighbour may only DECLINE on a date its owner blocked.** Every flat
has a price — that is the whole claim — and `floor` and `hush.dnd` are the published ways to say "not
below this" and "not at any price". A refusal off a blocked date says nothing a neighbour can act on,
and it is how private owner context comes back as a veto. It is rejected, retried once, then the
§5.1 price stands.

Re-run live at 05:46 on the same code, `hush-1796516167092`, host 502, 06:22–06:30 IST:
201 quoted 0 *because the night is outside its hours and it said so*, 301 5, 302 60, 402 150 — its
published floor. Total 215 under a 300 budget, escrow `0.0.11753921` funded with 322.5 including the
bond, schedule `0.0.11753922` created.

### And a host that gives up now says so

All three ways a host can fail to commit — over budget, over budget even after countering, and a
model CANCEL — returned a `note`, which is a line in one process's stdout and nowhere else. The
neighbours that quoted were left waiting for an answer that would never come and the page sat on
"a deal is happening now" forever. Each now publishes a `DECLINE` to every flat that answered, and
`DECLINE` joined `ACCEPT`/`COUNTER` in the daemon's one-reply-per-deal claim so it is said once.

### The same shape, twice more, within the hour

Two more came out of watching the fixed code run, and both are the same mistake in a different
place: **a fact we already hold, used to validate some outputs and not others.**

**The host haggled below numbers that are public.** `hush-1796519378354`, 06:39, host 201 with a
340 bill against a 300 budget:

```
201 → COUNTER 302 at  30M   published floor  60M
201 → COUNTER 402 at 100M   published floor 150M
201 → COUNTER 502 at 100M   published floor 120M
302 → DECLINE  "offer 30000000 is below floor 60000000"
402 → DECLINE  "offer 100000000 is below floor 150000000"
502 → DECLINE  "offer 100000000 is below floor 120000000"
```

Every floor is on that flat's own ENS record and is handed to the host's model in `quotes`. The host
prompt already said *"Countering below a flat's `floor` is wasted: they will refuse."* `planHost`
checked the counter total against the budget, checked for flats that never quoted, and checked
CANCEL's arithmetic — and never checked this one. The round was burned and the night collapsed to
the single flat that had quoted nothing. A counter under a published floor is now rejected, retried
once, then `fallbackHostPlan` counters *to* the floors, which is what the README always described.

The neighbours' half of that exchange was never broken, and it is the part worth showing: three
refusals straight from the deterministic guardrail, each quoting the exact numbers.

**The watcher gave up before the schedule it was waiting for.** `watch()` used a hardcoded
`now + 30 min` while a schedule fires at *window end + grace* — whatever that is. A window 36
minutes out produced a 48-minute schedule, so `hush-1796516167092` was abandoned eighteen minutes
early. Hedera executed the payout on time, because that needs nobody; the Uniswap leg, the `SETTLED`
receipt and every `hush.rep` write simply never happened, with one line in the log and no error.
The deadline now comes from the schedule's own expiry plus ten minutes. Proven on `hush-1796519567469`,
a deliberately long window: schedule `0.0.11754498`, `fires in 2982s`.

None of the three was in code written today. All three were found within seconds of a real run.
