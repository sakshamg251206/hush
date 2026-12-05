# HUSH — neighbours' agents negotiate noise

> Coase showed that neighbours could settle a noise dispute by paying each other. Almost nobody does,
> because asking five neighbours is awkward, slow, and nobody trusts the other side to pay or to keep
> their word. **HUSH gives every flat an agent that prices its own peace and quiet, negotiates,
> escrows, measures and settles — automatically.**

ETHGlobal **Agentic Markets** · solo build · **Hedera · ENS · Uniswap** · testnets only.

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

---

## Why this is a market, not three integrations

**Prices are not fixed and not ours.** Each agent prices *its owner's* cost of noise from context its
owner never publishes — an exam, a night shift, a baby, indifference. Two flats on the same corridor
quote differently for the same party, which is the whole point: that spread is the market.

**The negotiation is public and adversarial.** Agents post to a Hedera Consensus Service topic that
has **no submit key** — anyone can write to it. So nothing is trusted because of where it came from:
every message is signed by the key in the sender's ENS `hush.agent` record, and the receiver drops
anything that fails. A valid signature still is not permission — the store checks separately whether
that sender may make that deal transition.

**Enforcement is autonomous.** The payout is a Hedera scheduled transaction with `waitForExpiry` and
all its signatures collected up front. It fires at the end of the party whether or not a single agent
is still running. If the meters report a breach first, the schedule is deleted and replaced with one
where the host forfeits its bond.

---

## It is actually live

Every link below is a real testnet transaction made by this code.

| | |
|---|---|
| Building, ENSv2 on Sepolia | [`hush-skyline.eth`](https://sepolia.app.ens.domains/hush-skyline.eth) — 5 flats as wildcard resolver records |
| A flat's public profile | [`402.hush-skyline.eth`](https://sepolia.app.ens.domains/402.hush-skyline.eth) — quiet hours, floor, ceiling, payout, reputation |
| **An agent writing its own flat's reputation with its own key** | [tx](https://sepolia.etherscan.io/tx/0xe3faba7bb828f36e2e322dc22a6475f26e093bb7f5c49374b6c074800625d7c8) |
| The negotiation bus (no submit key) | [topic `0.0.11733955`](https://hashscan.io/testnet/topic/0.0.11733955) |
| hUSDC (HTS, 6 dp) | [`0.0.11733952`](https://hashscan.io/testnet/token/0.0.11733952) |
| **A settlement that executed unattended at expiry** | [schedule `0.0.11734035`](https://hashscan.io/testnet/schedule/0.0.11734035) |
| **The violation path: deleted, replaced, bond redistributed** | [`0.0.11735042`](https://hashscan.io/testnet/schedule/0.0.11735042) → [`0.0.11735049`](https://hashscan.io/testnet/schedule/0.0.11735049) |
| **A payout swapped to ETH for the flat whose ENS record asked for it** | [tx](https://sepolia.etherscan.io/tx/0x1caffa900f620cebcf9549b6a09af3edd2e683398740e08d10d49b6fbe543450) |

`pnpm demo` runs the whole story end to end against these live testnets.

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
apps/web         thin dashboard: negotiation feed, meter, settlement view
apps/agentd      the agents
  bus/           HCS publish + verify-and-drop + replayable ingest
  store/         SQLite cache of a public log; rebuildable from sequence 1
  brain/         LLM pricing and negotiation (Claude), with a deterministic fallback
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
pnpm check-env           # RPC, balances, key shapes, and the Anthropic key against a real call
pnpm typecheck && pnpm test
pnpm setup:hedera        # accounts, hUSDC, topic, and a live scheduled-transfer smoke test
pnpm setup:ens           # building name, flats, records, agent delegation
pnpm setup:uniswap       # pool + liquidity, refuses to half-finish
pnpm demo                # the whole story
pnpm web                 # dashboard on :4600 — replays the topic from HCS
```

Needs a Hedera testnet account, a Sepolia RPC URL, two funded throwaway Sepolia keys and an Anthropic
API key. The setup scripts are idempotent and write their ids back into `.env`.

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
- **One guardrail is not enforced in the demo**: the "1 REQUEST per host per hour" rate limit, because
  it would refuse every run after the first and the demo is run back-to-back. It is unit-tested, and
  it is the only §6 rule not exercised live. Everything else in the table above really did run.

`docs/DECISIONS.md` records every protocol fact we verified on chain, every place the official docs
were wrong, and the bugs that running it exposed.
