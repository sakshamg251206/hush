# HUSH — neighbours' agents negotiate noise

![testnets only](https://img.shields.io/badge/chains-Hedera%20testnet%20%C2%B7%20Sepolia-blue)
[![CI](https://github.com/sakshamg251206/hush/actions/workflows/ci.yml/badge.svg)](https://github.com/sakshamg251206/hush/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![no mainnet keys](https://img.shields.io/badge/mainnet%20keys-none-lightgrey)

> **Answer-first:** HUSH gives every flat in a building an AI agent with its own ENS name, its own
> price for peace and quiet, and its own wallet limits. The agents negotiate a noise window with
> each other over a public Hedera topic, escrow the money, measure the noise, and settle
> automatically — paying each neighbour in the token its ENS record asks for.

> **Judges — the four strongest clicks, in order:**
>
> 1. **[The proof page →](https://sakshamg251206.github.io/hush/)** — static, no server, no keys.
>    *Your* browser resolves the flats from ENS, reads the Hedera topic, and verifies every
>    signature against the `hush.agent` key ENS publishes. Nothing of ours is in the way.
> 2. **[One night, start to finish](#one-night-start-to-finish-on-6-dec-2026)** — a real deal with
>    every transaction linked: two flats pricing the same hour at **510 and 60**, a counter down to
>    a published floor, escrow, a violation, and an unattended payout.
> 3. **[The 5-minute demo video](https://drive.google.com/file/d/10BiC-kX2HSQpz-9ug9yP2q7VakW38CmA/view?usp=sharing)**
>    — the whole night, on camera, nothing sped up.
> 4. **[The Uniswap v4 leg](https://sepolia.etherscan.io/tx/0xf91cfe08afffd5562c66cbd40802bbf19d5e3110d5d8bbec5db912c1f62b240c)**
>    — 225 hUSDC became ETH because one neighbour's ENS text record asked for it.

**Built for:** [ETHGlobal Agentic Markets](https://ethglobal.com/events/agenticmarkets) — Dec 2026
· solo build
**Tracks:** Hedera · ENS · Uniswap · **testnets only, no mainnet keys anywhere**
**Demo video (5 min, nothing sped up):** https://drive.google.com/file/d/10BiC-kX2HSQpz-9ug9yP2q7VakW38CmA/view?usp=sharing
(also in this repo: [`ETH_demovideo.mp4`](ETH_demovideo.mp4))
**Live, keyless proof page:** **https://sakshamg251206.github.io/hush/**
**Interactive app:** `pnpm agentd` → `http://localhost:4600` (needs keys; see [Run it](#run-it))
**Decisions log:** [`docs/DECISIONS.md`](docs/DECISIONS.md) — every protocol fact verified on chain,
and every place the official docs were wrong

**Live artifacts you can open right now**

| | |
|---|---|
| Building (ENSv2, Sepolia) | [`hush-skyline.eth`](https://sepolia.app.ens.domains/hush-skyline.eth) |
| A flat's public profile | [`402.hush-skyline.eth`](https://sepolia.app.ens.domains/402.hush-skyline.eth) |
| Negotiation bus (HCS, no submit key) | [`0.0.11733955`](https://hashscan.io/testnet/topic/0.0.11733955) |
| hUSDC (HTS, 6 dp) | [`0.0.11733952`](https://hashscan.io/testnet/token/0.0.11733952) |
| Escrow account, 2-of-3 threshold | [`0.0.11751390`](https://hashscan.io/testnet/account/0.0.11751390) |
| Scheduled settlement, HIP-423 | [`0.0.11751391`](https://hashscan.io/testnet/schedule/0.0.11751391) |
| Uniswap v4 payout | [`0xf91cfe08…`](https://sepolia.etherscan.io/tx/0xf91cfe08afffd5562c66cbd40802bbf19d5e3110d5d8bbec5db912c1f62b240c) |
| An agent writing its own reputation | [`0xe6cb8e33…`](https://sepolia.etherscan.io/tx/0xe6cb8e331044bb03927de0903bb94c72d19b3b6011ac35702b819ed1057f92f2) |

### Why the proof page is the strongest thing here

That page has **no server and no keys**. When you open it, your own browser resolves all five flats'
preferences from ENS on Sepolia, reads the building's negotiation history from the Hedera mirror
node, and then recovers the signer of every one of the most recent 400 messages and checks it
against the `hush.agent` record it just resolved. The topic has no submit key, so anybody can post
to it — that signature check is the only reason to believe any of it, and on that page **you** run
the check rather than taking our dashboard's word for it. Reload and you are reading the chains
again, not a cache of ours.

---

## 30-second read (technical)

Five flats. Each one is an **ENS name** whose text records are its agent's public position — quiet
hours, price floor, approval ceiling, payout token, agent key, reputation. There is no neighbour
list in the code: a host agent discovers the others by resolving ENS.

A resident signs one sentence with the wallet ENS names in `hush.owner` and asks for a night. Their
agent publishes a signed `REQUEST` to the building's **Hedera HCS** topic. The other four price it
from their owner's private context — which never leaves the host — and answer with `QUOTE` or
`DECLINE`. The host counters inside a budget its **guardrails** enforce; an LLM proposes, and only
deterministic code may sign.

On agreement the host funds a per-deal **Hedera escrow** under a 2-of-3 threshold key and creates a
**HIP-423 long-term scheduled transaction** that pays everyone at the end of the window, with every
signature attached up front — so it executes with nobody online. Meters publish signed 30-second
readings. Too loud for three consecutive windows and the kept-awake neighbour publishes a
`VIOLATION` from its own evidence; the pending schedule is deleted and replaced with the bond
redistributed. At expiry it fires itself. A neighbour whose `hush.payout` asks for ETH is paid
through **Uniswap v4 on Sepolia**, delivered straight to the address ENS resolved. Each agent then
writes its own reputation back to its own ENS record with its own key.

One product. One deal. **Three sponsor integrations on the critical path** — remove any one and the
thing stops working.

---

## Sponsor integrations

| Sponsor | What it does here | Code entrypoint | Proof on chain |
|---|---|---|---|
| **Hedera** | HCS topic is the agents' only channel *and* the tamper-evident record; HTS hUSDC is the money; per-deal escrow under a 2-of-3 threshold key; HIP-423 scheduled settlement with `waitForExpiry`, deleted and recreated when a violation changes the split | `packages/hedera/`, `apps/agentd/src/settle/`, `apps/agentd/src/bus/` | [topic](https://hashscan.io/testnet/topic/0.0.11733955) · [escrow](https://hashscan.io/testnet/account/0.0.11751390) · [schedule](https://hashscan.io/testnet/schedule/0.0.11751391) |
| **ENS** (v2, Sepolia) | Identity, discovery and preference. Flats are ENSIP-10 wildcard records under one building name. `hush.agent` may *speak* for a flat; `hush.owner` is the wallet that may *tell it to spend*. Agents write `hush.rep` with their own key under a resolver role scoped to exactly one `setText` | `packages/ens/`, `scripts/claim-flat.ts`, `apps/web/server.ts` (sign-in) | [building](https://sepolia.app.ens.domains/hush-skyline.eth) · [a flat](https://sepolia.app.ens.domains/402.hush-skyline.eth) · [agent-key write](https://sepolia.etherscan.io/tx/0xe6cb8e331044bb03927de0903bb94c72d19b3b6011ac35702b819ed1057f92f2) |
| **Uniswap** (v4, Sepolia) | The settlement path itself. A neighbour's `hush.payout` record chooses the token; settlement quotes and swaps hUSDC → ETH through PoolManager via Universal Router + Permit2, with `TAKE(currencyOut, recipient, OPEN_DELTA)` delivering to the ENS-resolved address directly | `packages/uniswap/`, `scripts/setup-uniswap.ts` | [swap](https://sepolia.etherscan.io/tx/0xf91cfe08afffd5562c66cbd40802bbf19d5e3110d5d8bbec5db912c1f62b240c) · [`FEEDBACK.md`](FEEDBACK.md) |

Detail on *why each is load-bearing rather than bolted on* is
[further down](#how-the-sponsors-are-load-bearing).

---

## Tracks targeted

- **Hedera** — the coordination, evidence and enforcement layer. HCS as an agent bus with
  signature-checked readers, HTS for payment, threshold-key escrow, and HIP-423 long-term scheduled
  transactions proven to execute unattended *and* proven to be deletable before expiry so a
  violation can rewrite the split. The docs do not say which signatures a scheduled HTS transfer out
  of a threshold account needs; we established it empirically and wrote it down
  ([`docs/DECISIONS.md`](docs/DECISIONS.md) §3).
- **ENS — AI agents with ENSv2.** Names as agent identity, text records as the preference layer,
  discovery purely by resolution, role-scoped delegation so an agent holds one drawer of its own
  name, and `hush.owner` as an on-chain authorisation check at sign-in. Plus a **keyless live demo**
  that verifies agent signatures against ENS in the visitor's own browser.
- **Uniswap — Build with Uniswap.** A real v4 swap on the settlement path, chosen by the recipient's
  published preference. [`FEEDBACK.md`](FEEDBACK.md) covers the developer feedback, including a
  deployed-router struct change the official SDK's default encoder still gets wrong.

[`docs/TRACKS.md`](docs/TRACKS.md) maps each requirement to where it is met and the transaction that
proves it.

---

## What we built, in plain English

### What problem is this?

In apartments, PGs and hostels, noise conflicts get settled by complaints, landlords, police, or
silent resentment. The efficient answer — whoever values that hour more pays the other — never
happens, because negotiating with five neighbours is awkward and slow and nobody trusts the other
side to pay or keep their word. Coase described the economics in 1960. The missing piece was never
the theory; it was somebody willing to do the asking.

### What actually happens

```
Flat 302 wants to throw a party, 23:30–01:00. Its budget is 300 hUSDC.
  402's agent  — exam at 9am       → 225 hUSDC, "this runs into my quiet hours"
  301's agent  — works nights      → 0,        "outside my quiet hours, so this one is easy"
  502's agent  — light sleeper     → 120 hUSDC
That is 345, and 302's own guardrail refuses to commit money it does not have.
So 302's agent counters 402 down to 150 — exactly the floor 402 publishes on ENS.
402's own rule checks the offer against that floor and takes it. 270 total.
Which is over the owner's approval cap, so a human is asked before anything moves.
302 escrows 270 + a 135 bond on Hedera and schedules the payout before the party starts.
The party runs loud past 01:00. 402's own signed meter windows are the evidence,
and 402 — not the host — reports the breach.
The pending settlement is torn up; the host's bond goes to the neighbours instead.
402 is paid in ETH on Sepolia, because that is what its ENS record asks for.
Every agent updates its own reputation, with its own key.
```

Nobody was online for the settlement. The only human decision was one approval above a cap the
owner set themselves. Nobody had to knock on a door.

### Why this is a market, not three integrations

Prices are not configured anywhere. Each agent prices **its owner's** cost of a disturbed night from
context only it can read — an exam, a night shift, a newborn, indifference — and the spread between
two flats on the same corridor is the whole product. The negotiation runs in rounds on a public bus,
the limits are the owner's, and the enforcement is autonomous. A human sets a budget and, once,
presses approve.

### Is this production?

No, and the [What we are not claiming](#what-we-are-not-claiming) section is blunt about exactly
where it is not. Testnets only. Phone microphones are relative, not certified. The cross-chain hop
goes through our own treasury rather than a bridge.

---

## It is actually live

Every link below is a real testnet transaction made by this code.

### One night, start to finish, on 6 Dec 2026

Deal **`hush-1796502437673`** on [topic `0.0.11733955`](https://hashscan.io/testnet/topic/0.0.11733955).
Nobody drove it but the person who asked for the night. Read down the sequence numbers.

| seq | what happened |
|---|---|
| 3620 | `0xb963…186c` signed in — ENS says that wallet is `hush.owner` of 502 — and **asked for 02:03–02:11** |
| 3621, 3622 | 201 and 301 **declined**: the window is outside the quiet hours they publish |
| 3623 | 302 **quoted 60 hUSDC** |
| 3624 | 402 **quoted 510 hUSDC** — priced by the model, from an owner context nobody else can read |
| 3625 | the host **accepted 302** at its asking price |
| 3626 | the host **countered 402** down to 150: 660 did not fit a 300 budget |
| 3627 | 402 **accepted 150** — exactly the floor its own ENS record publishes |
| 3628 | **escrow [`0.0.11751390`](https://hashscan.io/testnet/account/0.0.11751390)** funded with 315 hUSDC (210 prices + 105 bond), and **schedule [`0.0.11751391`](https://hashscan.io/testnet/schedule/0.0.11751391)** created to pay it out at the end of the window, `waitForExpiry` |
| 3629–3634, 3636, 3637 | eight **signed readings**, from 402's and 302's meters, 97 dB against the 70 agreed |
| 3635 | **402 and 302 both tried to report it; one VIOLATION went on the log**, published by 302, citing three consecutive windows of its own evidence |
| — | the host **deleted `0.0.11751391`** and created **[`0.0.11751457`](https://hashscan.io/testnet/schedule/0.0.11751457)** with the bond redistributed: 402 → 225 hUSDC, 302 → 90 |
| — | **the schedule executed on its own.** Nobody signed anything at expiry |
| — | 402's `hush.payout` asks for ETH, so 225 hUSDC was quoted and **[swapped on Uniswap v4](https://sepolia.etherscan.io/tx/0xf91cfe08afffd5562c66cbd40802bbf19d5e3110d5d8bbec5db912c1f62b240c)** to 0.002235 ETH, sent to the address resolved from 402's own name |
| 3638 | **SETTLED**, with both legs and both transaction ids |
| — | the agents wrote their own reputations with their own keys: [302](https://sepolia.etherscan.io/tx/0xe6cb8e331044bb03927de0903bb94c72d19b3b6011ac35702b819ed1057f92f2), [502](https://sepolia.etherscan.io/tx/0x4eaef938b8479aee8f7e468680baf80d2c3d6392120d1c32cef9ac4f17bd66bb) — the host's now records a broken deal |

Two flats on the same corridor priced the same hour at 510 and 60, and the host haggled one of them
to its published floor. That spread is the product.

**What that run got wrong, and the run that fixed it.** 402 never wrote its reputation, because a
flat that accepted the host's *counter* was not counted as party to its own deal. Fixed, and then
proven on a second live night — deal `hush-1796509657781`, 04:34 IST: 201 and 302 declined, 301 and
402 quoted, 502 accepted both at 150 hUSDC total, escrow
[`0.0.11752712`](https://hashscan.io/testnet/account/0.0.11752712) held 225 with the bond, schedule
[`0.0.11752714`](https://hashscan.io/testnet/schedule/0.0.11752714) executed 15 minutes later with
nobody signing, 150 hUSDC became ETH on
[Uniswap v4](https://sepolia.etherscan.io/tx/0x1e7210936da6380aad59b9b2dd9ae16ce939982117aa9d8c57b5cd8085f523de),
and all three flats wrote their own reputations —
[301](https://sepolia.etherscan.io/tx/0xbbfbbf3ce9284d0c25e55443cbeb010b30b508784725ee91b613b6311e3ee9f4),
[402](https://sepolia.etherscan.io/tx/0x5569eb427883688f9405ea78c4d370c46a982b7a8348cb717092973f8d28f5cf),
[502](https://sepolia.etherscan.io/tx/0x06e543f022038d4392f6d2efc4ff77251d9b7e29c5ae146c2b67775015098c5c),
whose record still carries the violation from the night before. Nobody made noise during that one, so
it is the kept-deal path; the 02:03 run is the broken-deal path. Between them they cover both.

The **above-cap approval hold** appears in neither, because 210 and 150 hUSDC both fit under 502's
250 cap. It is proven separately, below.

### The pieces, each on its own

| | |
|---|---|
| Building, ENSv2 on Sepolia | [`hush-skyline.eth`](https://sepolia.app.ens.domains/hush-skyline.eth) — 5 flats as wildcard resolver records |
| A flat's public profile | [`402.hush-skyline.eth`](https://sepolia.app.ens.domains/402.hush-skyline.eth) — quiet hours, floor, ceiling, payout, reputation |
| A flat's owner, on chain | `hush.owner` on each flat — the wallet that may *instruct* its agent, distinct from `hush.agent`, which may *speak* for it |
| An agent writing its own flat's reputation with its own key | [tx](https://sepolia.etherscan.io/tx/0xe3faba7bb828f36e2e322dc22a6475f26e093bb7f5c49374b6c074800625d7c8) |
| The negotiation bus (no submit key) | [topic `0.0.11733955`](https://hashscan.io/testnet/topic/0.0.11733955) |
| hUSDC (HTS, 6 dp) | [`0.0.11733952`](https://hashscan.io/testnet/token/0.0.11733952) |
| An earlier unattended settlement | [schedule `0.0.11734035`](https://hashscan.io/testnet/schedule/0.0.11734035) |
| An earlier violation path | [`0.0.11735042`](https://hashscan.io/testnet/schedule/0.0.11735042) → [`0.0.11735049`](https://hashscan.io/testnet/schedule/0.0.11735049) |
| An earlier Uniswap payout | [tx](https://sepolia.etherscan.io/tx/0x1caffa900f620cebcf9549b6a09af3edd2e683398740e08d10d49b6fbe543450) |
| A night asked for through the browser | [deal `hush-1796476191344`](https://hashscan.io/testnet/topic/0.0.11733955) → escrow [`0.0.11745946`](https://hashscan.io/testnet/account/0.0.11745946), schedule [`0.0.11745947`](https://hashscan.io/testnet/schedule/0.0.11745947) |
| **The above-cap hold, refusing to spend without its owner** | deal `hush-1796479461552`: 270 hUSDC agreed against a 300 budget and a 250 cap — the host agent prepared the commitment, published nothing, and waited. It was never approved, so nothing moved. That is the whole point of it |

`pnpm agentd` runs the agents against these live testnets and serves the page that drives them.
`pnpm demo` runs the same story top-to-bottom as a script.

---

## How the sponsors are load-bearing

### Hedera — coordination, evidence and enforcement

The HCS topic is the agents' only channel and the tamper-evident record of what was agreed, what the
meters heard, and what every guardrail decided. hUSDC is an HTS token. Escrow is a per-deal account
whose key is a **2-of-3 threshold** (host, HUSH settlement, building admin), so no single party —
including us — can move the money alone.

The part that makes autonomy real is the **Schedule Service**. The default settlement is created the
moment escrow is funded, with `waitForExpiry = true` and every required signature attached at
creation, so it executes on its own. The Hedera docs do not say which signatures a scheduled HTS
transfer out of a threshold account needs; we established it empirically and wrote it down
(`docs/DECISIONS.md` §3): **two of the escrow's three threshold keys plus the operator** — whose one
signature covers create-fee payer, execution-fee payer *and* admin key. The recipient never signs.

Remove Hedera and there is no reason for either neighbour to believe the other.

### ENS — identity, discovery and preference

A flat *is* its ENS name. Its text records are the public half of its position: `hush.quiet`,
`hush.floor`, `hush.ceiling`, `hush.dnd`, `hush.payout`, `hush.agent`, `hush.rep`. Discovery is
ENS-only — the host agent learns who its neighbours are by reading the building's `hush.flats`
record and resolving each one. There is no neighbour list in the code.

Delegation is the piece we most wanted to show. ENSv2 has no `setApprovalForAll` for records, so the
flat's **agent key** is granted exactly one capability on the resolver —
`grantSetterRoles(setText(…, "hush.rep"), agent)` — and the agent then writes its own reputation
after a deal with its own key, never the owner's. The owner keeps the name; the agent gets one
drawer.

Verification also depends on ENS at the point it matters: the bus resolves `hush.agent` **from
Sepolia** to decide whether a message on the Hedera topic is genuine. A forged message is rejected
because of what ENS says, not because of anything local.

### Uniswap — the payout actually crosses

A neighbour states its payout preference in ENS (`hush.payout`). 402 asks for ETH, so settlement
swaps hUSDC → ETH through **Uniswap v4 on Sepolia** and the router delivers the output **directly to
the address resolved from that flat's ENS record** — `SWAP_EXACT_IN_SINGLE → SETTLE_ALL →
TAKE(currencyOut, recipient, OPEN_DELTA)`. One transaction, and the money never rests in our
treasury where it could be mis-sent. The slippage bound is computed from a fresh quote, enforced on
chain, and cannot be zero.

See `FEEDBACK.md` — integrating v4 produced real feedback, including a deployed-router struct change
that the official SDK's default encoder still gets wrong.

---

## Architecture

```
apps/web         the app: organise a party, wallet sign-in, live feed, approvals, meter
                 (served from inside the daemon — one process, one cache, one set of keys)
apps/agentd      the agents
  bus/           HCS publish + verify-and-drop + replayable ingest
  store/         SQLite cache of a public log; rebuildable from sequence 1
  brain/         LLM pricing and negotiation (any OpenAI-compatible provider, or
                 Anthropic), with a deterministic fallback — and a boot probe that
                 refuses to call a provider "configured" until it answers
  guardrails/    deterministic limits — the only path to signing
  settle/        escrow, scheduled payout, violation recompute, cross-chain leg
  meter/         30s windows, signed readings, the violation rule
packages/protocol  zod schema per message, canonical JSON, sign/verify, messageId
packages/hedera    HCS, HTS, threshold keys, long-term schedules
packages/ens       ENSv2 records, discovery, role-based delegation
packages/uniswap   v4 quote/swap/liquidity
```

**An LLM never signs anything.** `brain/` returns a decision; `guardrails/` decides whether it is
allowed; only then does a key get used. `requireAllow` throws, so a missed check is a crash rather
than a payment. Every guardrail decision is itself published to the topic with its rule name.

You can watch the rules do real work in one run, because they are what drives the negotiation rather
than commenting on it:

| | |
|---|---|
| `host.budget` **deny** | 345 asked against a 300 budget — this refusal is *why* the host counters |
| `rate.rounds` **allow** | round 2 of 4; it is what stops a model haggling forever |
| `neighbour.counter-floor` **allow** | 150 offered against the 150 floor 402 publishes on ENS |
| `host.cap` **needs-human** | 270 is over the owner's own cap, so a person is asked before escrow |
| `settle.sums` **allow** | the payouts must equal the escrow to the unit, or nothing is signed |
| `settle.recipient` **allow** | every address re-resolved from ENS at settlement time |
| `rate.request` **deny** | one night per flat per hour, counted off the topic — so a restart does not hand anybody a fresh hour |

The last one earned its place: it was written, unit-tested, and then never called on the live path.
Switching it on failed a run immediately — every flat's `hush.hedera` record said `0.0.0`, because
the two setup scripts disagreed about an environment variable name and the fallback was a
placeholder. Settlement had been using a local `.env` instead of the record it is supposed to be
driven by. Both are fixed, and `pnpm check-env` now compares the two before a run rather than three
minutes into one.

**The brain degrades instead of failing.** If the model returns invalid JSON it is retried once, then
a deterministic formula (§5.1) prices the request. The demo therefore runs with the API down — it
says so in its output rather than pretending.

**Reasons are shareable, context is not.** A neighbour publishes "early start tomorrow", never "final
exam Sunday 9am". A model reason that echoes the private context is rejected as invalid output and
replaced by a vetted one. This is enforced, not just documented — and its limits are below.

---

## Run it

```bash
pnpm install
cp .env.example .env     # fill it in; every value is explained there
pnpm check-env           # RPC, balances, key shapes, and every LLM provider against a real completion
pnpm typecheck && pnpm test
pnpm setup:hedera        # accounts, hUSDC, topic, and a live scheduled-transfer smoke test
pnpm setup:ens           # building name, flats, records, agent delegation
pnpm setup:uniswap       # pool + liquidity, refuses to half-finish
pnpm claim 302 0xYou     # tell ENS which wallet owns a flat — see below
pnpm agentd              # the agents, and the app on :4600
pnpm web:preview         # the app alone, on sample data from two live nights — no keys needed
```

`pnpm agentd` is HUSH. It runs the five flats' agents against the live topic *and* serves the page, in
one process, because the browser needs the same cache the agents decide from and the only code that
may move money is already there. `pnpm web` is an alias for the same command.

### Showing it on two devices, or on a link

```bash
pnpm share       # the same daemon, plus one HTTPS URL you can open on a phone
```

`pnpm share` opens a Cloudflare quick tunnel, then starts the daemon with that tunnel's hostname in
its CSRF allowlist — in that order, because the hostname is random and the daemon needs it at boot.
The keys never move: the socket stays on loopback and Cloudflare forwards to it. Being HTTPS is also
what lets a phone's browser give `/meter` its microphone, which a LAN address over plain http never
will. The URL changes each run and dies with the process.

For a link that outlives your laptop, see **[docs/DEPLOY.md](docs/DEPLOY.md)** — it is a container
deploy, and it means a third party holds about nineteen testnet keys, which that document is blunt
about.

`pnpm demo` still exists and runs the whole story top-to-bottom as a script. It is useful when you
want the narrative in one terminal with no clicking; it is not a second implementation — every step
it performs, the daemon now performs on its own.

### Organising a party

1. `pnpm claim <flat> <wallet>` writes `hush.owner` on that flat's ENS record. This is the wallet —
   a person, not an agent — that may instruct the flat's agent. A flat with no `hush.owner` cannot be
   hosted from at all; the server refuses rather than trusting whoever reached the port.
2. Open `http://localhost:4600` and **Connect wallet**. You sign one sentence; no gas, no
   transaction. The server recovers the address and compares it against `hush.owner` as published on
   Sepolia, so who may spend a flat's budget is a fact on chain rather than a row in a database here.
3. Fill in the night and press **Ask the building**. From here nothing is scripted: the REQUEST goes
   on the topic signed by your flat's agent, and the other four agents answer it because it arrived,
   not because a demo told them to.
4. If the bill lands above the cap in your flat's private config, the deal **stops** and the page asks
   you. Approving publishes exactly the commitment the guardrail held back — not a fresh one computed
   from whatever the world looks like by then. Declining moves no money at all.
5. Open `/meter` during the window to measure it for real, or leave it and let the night pass quietly.

**A night has to land inside somebody's quiet hours to cost anything.** Every agent correctly quoting
zero for a Tuesday afternoon looks exactly like a broken negotiation and is not one — the hours are in
each flat's `hush.quiet` record, in the building's own time zone. On the demo building the interesting
window is around 01:15, which touches three flats including the one that asks to be paid in ETH.

Needs a Hedera testnet account, a Sepolia RPC URL, two funded throwaway Sepolia keys, a browser wallet
and an LLM key (any OpenAI-compatible provider, or Anthropic). The setup scripts are idempotent and
write their ids back into `.env`.

---

## What we are not claiming

Honesty here is cheap and the alternative is embarrassing.

- **Phone-mic readings are relative, not certified.** We report dB above a calibrated baseline. A
  neighbour could make noise next to their own phone. Mitigations shown: multiple meters must agree,
  readings are signed and public, windows are hashed. Not solved: hardware attestation. For the demo
  the levels are **simulated** through the identical pipeline — the violation rule cannot tell the
  difference, which is exactly why that is acceptable. The real microphone is at `/meter`: it
  measures in the browser and posts per-second samples to the host, which windows, signs and
  publishes them exactly as the demo does. A browser is never given an agent key. That host
  endpoint signs, so it binds to loopback, refuses cross-origin requests, caps the body and the
  sample count, and rejects any timestamp outside the last two minutes — evidence a flat's agent
  signs should not be something another page, or a backdated one, can mint. Serving it to a phone
  on your LAN (`HUSH_WEB_HOST=0.0.0.0`) opens a signing oracle to that network, deliberately.

  **What it still does not do is demand a wallet session for the flat it signs for**, and that is
  the honest gap here. On loopback it is defensible — whoever is at the keyboard already has every
  agent key in `.env`, so a session would be ceremony. It stops being defensible the moment the
  daemon is reachable from the internet, because a reading is the *oracle* the violation rule reads,
  and a violation moves the host's bond to the neighbours: anyone who found the URL could make a
  flat's own agent sign 120 dB onto the public topic and point somebody else's money at themselves.
  Network position was the only thing holding that shut.

  So `pnpm share` mints a per-run token, puts it in the `/meter` link it prints, and the server
  refuses a reading that arrives over a public host without it. A token in a link is a **demo-grade
  secret, not an identity** — it is in your shell history and anyone you send the link to can post
  readings for the rest of the run. The principled fix is a wallet session per reading, bound to the
  flat the way `/api/request` already binds one; that is not built. Loopback behaviour is unchanged.
- **The cross-chain leg trusts our treasury.** A Hedera payout owed in a Sepolia token is paid to the
  HUSH treasury on Hedera and forwarded on Sepolia. Both legs are logged under one `dealId`. This is
  a hackathon simplification, not a bridge.
- **Escrow is 2-of-3, which cuts both ways.** No single party can take the money; any *two* can.
- **All flats share one ENS resolver.** A name has exactly one resolver and flats are wildcard records
  under the building name, so an agent's `hush.rep` grant lets it write *another* flat's reputation —
  though not any price, quiet hour, payout address or agent key. Closing it means tokenised subnames
  (UserRegistry + per-flat resolver), which is the documented upgrade path.
- **The privacy check catches echoes, not paraphrase.** "Final exam Sunday 9am" leaking as "exam
  tomorrow" is caught. Leaking as "something important I can't miss" is not — a token check cannot
  see meaning. The prompt forbids it and the fallback can only emit human-written strings.
- **hUSDC's pool price is arbitrary** (1 ETH = 1,000,000 hUSDC) because hUSDC is our own faucet
  token. It keeps a thin test pool deep enough to fill a demo payout inside the 1% bound.
- **One building, five flats, one deal.** No reverse flow (paying for quiet), no recurring deals, no
  reputation-weighted pricing yet.
- **A restart mid-party loses the receipt, not the money.** The settlement schedule fires on Hedera
  whether or not we are running — that is the whole point of `waitForExpiry`. But the cross-chain leg
  and the `SETTLED` message are owed by the daemon that funded the deal, and are not re-derived from
  the topic on boot. The daemon says which deals are in that state when it starts rather than
  pretending otherwise. A deal **held for owner approval** dies with the process too, and that
  direction is at least the safe one: the commitment was never published, so nothing was spent
  and the owner is asked again next time rather than having an old decision executed later on
  their behalf.
- **An accusation can suppress a later one.** A flat that is a party to a deal can publish one
  `VIOLATION`, and the store then refuses a second on the same deal. The host already refuses to
  forfeit its bond on a claim the readings do not support, and reputation is computed from the
  readings too — so a false claim costs nobody anything. What it can do is use up the single
  violation slot before a real breach happens. Fixing it properly means ranking claims by the
  evidence rather than taking the first; it is not done.

`docs/DECISIONS.md` records every protocol fact we verified on chain, every place the official docs
were wrong, and the bugs that running it exposed.


---

## License

MIT — see [LICENSE](LICENSE).
