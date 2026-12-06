# Tracks — what each sponsor asks for, and where HUSH meets it

> **Re-checked 2026-12-06, 12:40 IST.** The prizes page still **403s every non-browser client**, so
> none of the text below is quoted verbatim from ETHGlobal. What changed today is that the *sponsor
> pool totals* are now confirmed from the indexed prizes page, and the per-track splits are
> corroborated by three independent participant repos that agree with each other and sum exactly to
> the confirmed pools. Marked accordingly: **confirmed**, **corroborated** or **unverified**.
>
> **Confirmed** (indexed ETHGlobal prizes page, plus the ENS DAO newsletter #125 of 1 Dec 2026):
> total prize pool **$50,000**; **Hedera $15,000**; **Uniswap Foundation $5,000**; **ENS $5,000**;
> a finalist track for the top 10 teams, solo hackers receiving **250 USDC**. Tachi is also listed as
> a backer.
>
> **Corroborated** (three participant repos, mutually consistent, exact sum to pool):
> Hedera splits into **Smartest DeFi Agent $7,000** (1st $4,000 / 2nd $2,000 / 3rd $1,000),
> **Most Profitable Agent $7,000**, and **Built on Hedera / Continuity $1,000** — $15,000 exactly.
> ENS splits into **two sub-prizes of $2,500**: *Best ENS Integration for AI Agents* and
> *Most Creative Use of ENS*. A Tachi track of **$1,750** on Bitcoin Signet (out of scope for HUSH).
>
> **Corrected from CLAUDE.md §2:** Uniswap is **$5,000**, not $3,000. ENS $5,000 is **two prizes**,
> not one, so HUSH should be argued for both.
>
> ### Requirements that changed what we built
>
> 1. **ENS makes a working live demo link mandatory**, not optional — a video alone is enough for the
>    other tracks but not this one, and the demo must not hard-code values. `localhost:4601` is not a
>    link a judge can click. **Met 6 Dec:** <https://sakshamg251206.github.io/hush/> — a static page
>    with no server and no keys that resolves all five flats' ENS records live through the ENSv2
>    UniversalResolver and verifies all 400 most recent HCS messages against the `hush.agent` records
>    it just resolved, in the judge's own browser.
> 2. **All three tracks require a public repo.** The repo was **private** until 6 Dec; it is public now.
>    Git history was scanned first — `.env` was never committed and every 64-hex string in the docs is
>    a public transaction hash.
> 3. **Smartest DeFi Agent is judged on "intelligence and usefulness, not profit"**, and asks for a
>    decision plus *a real DeFi action on Hedera testnet* — not specifically a DEX trade. That is a
>    materially softer bar than the §"Hedera" section below feared, and it means the missing
>    SaucerSwap leg is a lost bonus rather than a disqualification. Judges' stated bonus points:
>    **live data · guardrails · HCS audit trail · multi-agent coordination · x402 · ERC-8004/HCS-14
>    identity.** HUSH has the first four outright, and multi-agent coordination is its rarest card.
>    It has neither x402 nor ERC-8004/HCS-14 — not attempted, and not claimed.
> 4. **The video must be 2–4 minutes and must not be sped up.** CLAUDE.md §12's shot list runs to
>    about 4:20, so it needed recutting rather than trimming at the end. See `docs/VIDEO.md`.
> 5. **Submission deadline is 7 Dec 00:00 ICT = 6 Dec 22:30 IST**, per two participant repos, not the
>    10:00 IST in CLAUDE.md §10. Treat the earlier figure as the safe one and this as the real one.
>    ETHGlobal returns the 0.0025 ETH deposit for *any* submission before the deadline, complete or not
>    — so submit early and update, rather than polishing up to the wire.

---

## Hedera

**Pool $15,000 confirmed.** Corroborated split: **Smartest DeFi Agent $7,000**
(1st $4,000 / 2nd $2,000 / 3rd $1,000) · **Most Profitable Agent $7,000** · **Built on Hedera /
Continuity $1,000**. There is **no agents/coordination track** in the pool, so the earlier note to
go looking for one is closed: *Smartest DeFi Agent* is the one to enter, and the Most Profitable
section below explains why we are not entering the other.

**What it asks for:** the agent must **decide and then execute a real DeFi action on Hedera**
(testnet fine) at least once, and it is judged on **intelligence and usefulness, explicitly not
profit**. A mock does not qualify; a verifiable receipt does. Public repo, README, and a demo video
of **2–4 minutes, not sped up**, showing the agent deciding and then acting.

**Stated bonus points:** live data · guardrails · HCS audit trail · multi-agent coordination ·
x402 · identity (ERC-8004 / HCS-14). HUSH has **four of the six**, and multi-agent coordination —
five agents negotiating with each other over a public bus — is the rarest of them in this field.
It has **no x402 and no ERC-8004/HCS-14**; neither was attempted and neither is claimed.

| What the sponsor would want to see | What HUSH does | Evidence |
|---|---|---|
| Hedera services used for something structural, not a logo | HCS is the agents' **only** channel. No agent can reach another except by posting to the building topic. | [topic `0.0.11733955`](https://hashscan.io/testnet/topic/0.0.11733955) |
| HTS | `hUSDC`, 6 dp, is the unit every quote, escrow and payout is denominated in | [token `0.0.11733952`](https://hashscan.io/testnet/token/0.0.11733952) |
| Autonomy — the agent does something without a human in the loop | A long-term scheduled transaction (HIP-423, `waitForExpiry`) **executed at expiry with nobody online and no signature sent after creation** | [schedule `0.0.11734035`](https://hashscan.io/testnet/schedule/0.0.11734035) |
| Enforcement, not just payment | On a measured violation the pending schedule is **deleted and replaced** with a penalty split, bond redistributed pro rata to the flats that were disturbed | [`0.0.11735042`](https://hashscan.io/testnet/schedule/0.0.11735042) → [`0.0.11735049`](https://hashscan.io/testnet/schedule/0.0.11735049) |
| Trust model stated honestly | Escrow is a 2-of-3 threshold key (host, HUSH settlement, building admin); disclosed in README §"What we are not claiming" | `scripts/setup-hedera.ts` |
| Mirror Node | The SQLite cache is **rebuilt** from the Mirror Node, never authoritative; the dashboard replays the topic from sequence 1 on boot | `apps/agentd/src/bus/index.ts` → `rebuild()` |

**The argument to make:** Hedera is not the payment rail bolted onto an agent demo — it is the
coordination, evidence and enforcement layer. Remove HCS and the agents have no way to find or
answer each other; remove scheduled transactions and settlement needs somebody awake at 1am.

---

## ENS

**$5,000, as two $2,500 sub-prizes** (corroborated): *Best ENS Integration for AI Agents* and
*Most Creative Use of ENS*. HUSH should be argued for **both** — they reward different things and
HUSH has a distinct claim on each.

**Hard requirements, both sub-prizes:** deep **ENSv2** (not v1 name resolution), ENS must visibly
improve the product rather than decorate it, **nothing hard-coded**, and a **working live demo link
is mandatory** — unlike the other tracks, a video alone does not satisfy this one.

**Live demo:** <https://sakshamg251206.github.io/hush/> — static, no server, no keys. It resolves
`hush.flats` off the building name and then 10 text records for each of the 5 flats through the
ENSv2 UniversalResolver, in the judge's browser, and prints the resolver address and RPC it used so
the judge can repeat it against their own node. The one thing it hard-codes is the building name.

### Which sub-prize gets which argument

**Best ENS Integration for AI Agents** — ENS is the *authorisation* layer, not a label. Two
different permissions are two different published records, and both are checked before anything
happens: `hush.owner` is the wallet that may **instruct** a flat (sign in, ask for a night, approve
a held deal), and `hush.agent` is the key that may **speak** for it (every message on the Hedera
topic is verified against it). Discovery is ENS too — an agent has no neighbour list anywhere in the
code; it reads `hush.flats` and resolves each flat, so deleting one record takes a flat off the
market. And the agents **write back**: each one updates its own `hush.rep` with its own key after a
settlement, under a role grant narrowed to `setText(…, "hush.rep")`.

**Most Creative Use of ENS** — the track explicitly invites *subnames as access tokens* and
*records as credentials*. HUSH's flats are not a directory, they are a **price list that agents
negotiate against**: `hush.floor` and `hush.ceiling` bound what an agent may accept, `hush.dnd` is
dates the owner will not sell at all, `hush.quiet` defines when noise even has a price, and
`hush.payout` decides **which chain and token** a neighbour is paid in — so an ENS text record
written by a resident is what triggers a Uniswap v4 swap on a different chain at settlement time.
An ENS record moves money, in a specific token, on a chain of the record-holder's choosing. That is
the creative claim, and it is on the live settlement path rather than in a slide.

| What the sponsor would want to see | What HUSH does | Evidence |
|---|---|---|
| ENSv2, not v1 | v1's Sepolia contracts are marked "no longer in use"; HUSH registered through the **ENSv2** ETHRegistrar (commit-reveal, fee in MockUSDC) | `docs/DECISIONS.md` §1 |
| A name that means something | Building = [`hush-skyline.eth`](https://sepolia.app.ens.domains/hush-skyline.eth); each flat is a subname, resolved as ENSIP-10 wildcard records | `packages/ens` |
| Text records as agent-readable state | A flat's quiet hours, price floor, ceiling, do-not-disturb dates, payout preference, agent address and reputation are **all** ENS text records | [`402.hush-skyline.eth`](https://sepolia.app.ens.domains/402.hush-skyline.eth) |
| **Discovery** through ENS | The host agent has no neighbour list. It reads `hush.flats` off the building name, resolves each flat, and that is the only way it learns who exists | `apps/agentd/src/bus/live.ts` — `agentOf` refuses any name outside the building |
| ENS driving behaviour, not just display | `hush.floor` / `hush.ceiling` set what an agent may accept; `hush.payout` decides which **chain and token** a neighbour is paid in; `hush.agent` is what a message signature is checked against | `apps/agentd/src/guardrails/` |
| **Agents writing to ENS with their own keys** | Each flat's agent is granted `ROLE_SET_TEXT` on the building's Permissioned Resolver and updates its own `hush.rep` after settlement — signed by the **agent** key, not the owner's | `setRep()`; four txs per demo run |
| Honesty about the limits | All flats share one resolver (a name has exactly one), so a grant narrowed to `setText(…, "hush.rep")` still lets an agent write *another* flat's reputation — it cannot touch any price, quiet hour, payout address or agent key. Closing it means tokenised subnames. | README + `docs/DECISIONS.md` §1 |

**The argument to make:** ENS is the identity, discovery and preference layer. The agents are
strangers to each other; a name and its records are the entire basis on which one agent decides
another is real, what it wants, and how to pay it.

---

## Uniswap

**$5,000** (confirmed as the Uniswap Foundation pool — **not $3,000**, which CLAUDE.md §2 carried
over from another team's README). Testnet is explicitly fine. A developer feedback submission is
expected; `FEEDBACK.md` is in the repo, and the **form is still owed by a human** — see the bottom
of this file.

| What the sponsor would want to see | What HUSH does | Evidence |
|---|---|---|
| A real swap on a real path | Every settlement where a neighbour's `hush.payout` asks for a Sepolia token swaps **hUSDC → ETH** on Uniswap v4 and sends it to the ENS-resolved address | one tx per demo run; `packages/uniswap` |
| v4 specifically | v3 is **not deployed on Sepolia at all**. HUSH initialises its own hookless hUSDC/ETH v4 pool on PoolManager, seeds liquidity via PositionManager, swaps via Universal Router + Permit2, and asserts depth via StateView before each run | `docs/DECISIONS.md` §2, `scripts/setup-uniswap.ts` |
| The swap is *motivated*, not decorative | Which neighbours get a swap is not configured — it is read from each flat's ENS `hush.payout` record at settlement time. 402 wants ETH, so 402 gets a swap; the others are paid in hUSDC on Hedera. | `apps/agentd/src/settle/` |
| Slippage handled | 1% bound, quoted against the live `sqrtPriceX96` rather than a configured constant — a quote that is *too good* is treated as an error, because it means we are reading the wrong pool | `packages/uniswap/src/v4.ts` |
| Feedback | `FEEDBACK.md`: v4 doc 404s, an SDK/router struct version mismatch, a silent mis-decode when native ETH is `currency0`, the revert-based quoter, and an EIP-55 checksum ordering trap — all found by hitting them | `FEEDBACK.md` |
| Honesty about the pool | hUSDC is our own faucet token, so its pool price (1 ETH = 1,000,000 hUSDC) is **arbitrary**. Stated in the README rather than presented as a market. | README |

**The argument to make:** the swap sits on the settlement path and is triggered by a preference
the recipient wrote into ENS — not a button on a page.

---

## Cross-cutting claims worth making once

- **The guardrail layer, not the LLM, signs.** An LLM proposes a price; `guardrails/` decides
  whether the money may move, and every allow/deny is published to HCS with its rule name.
  30 unit tests, one per rule.
- **A valid signature is not permission.** The bus authenticates (does this match the sender's
  `hush.agent` record?) and the store authorises separately (may this sender make this deal
  transition?). Five rounds of adversarial review went into replay, malleability, recipient
  binding and cache-amplification defences.
- **It runs headless.** `pnpm demo` walks the whole story on two live testnets and prints an
  explorer link for every transaction, so a judge can verify the claims without trusting the
  video.

---

## Submission checklist

**Deadline: 7 Dec 00:00 ICT = Sat 6 Dec 22:30 IST.** ETHGlobal refunds the 0.0025 ETH deposit for
any submission filed before the deadline even if incomplete, so **file early and edit**.

- [x] Sponsor pool totals confirmed; per-track splits corroborated and sums checked
- [x] Hedera track chosen — *Smartest DeFi Agent*; *Most Profitable Agent* deliberately not entered
- [x] Repo public (was private; history scanned for secrets first)
- [x] **Live demo link** — <https://sakshamg251206.github.io/hush/>, mandatory for ENS
- [x] Default branch `master` carries the work (it was 39 commits behind `agentd`)
- [x] README links all resolve from a cold browser — **all 13 HashScan links 404 to `curl`, and so
      does hashscan.io's own root, because it is a client-side app.** Every entity was checked
      against the mirror node (all 200) and three were loaded in a real browser: the topic, the
      token, and schedule `0.0.11752714`, which renders **EXECUTED**. Do not "fix" these links.
- [x] Video recorded and submitted (6 Dec) — script in `docs/SCRIPT-5MIN.md`
- [ ] Uniswap Developer Feedback **form** (separate from `FEEDBACK.md`)
- [ ] Submitted on ETHGlobal, entered for: Hedera *Smartest DeFi Agent*, ENS *both* sub-prizes,
      Uniswap *Build with Uniswap*


---

## Eligibility matrix — honest version

What this table is: for each sponsor, the requirement as best we can infer it, whether HUSH
actually meets it **on chain** rather than in a README, and what is missing. The inference is the
weak link — see the status note at the top of this file.

A row is **met** only if the live path does it. "The script does it" is not met; that distinction
is the single most important thing in this document, because for most of this project's life the
scripted demo and the running agents were different products and only one of them did the whole
story.

### ENS

| Requirement (inferred) | Met? | Evidence | Gap |
|---|---|---|---|
| ENSv2 on Sepolia, centrally | **yes** | `hush-skyline.eth` + 5 flats as ENSIP-10 wildcard resolver records; no NameWrapper, no PublicResolver v1 (`docs/DECISIONS.md` §1) | — |
| Dynamic identity / subname resolution | **yes** | `resolveFlat()` reads 10 text records per flat in one multicall; flats exist only as records | Not tokenised subnames — a deliberate, documented choice |
| Agent **discovery** through ENS | **yes** | `listFlats()` reads the building's `hush.flats`; there is no neighbour list anywhere in the code. Delete the record and the building goes dark | — |
| Owner-controlled preferences driving behaviour | **yes** | `hush.quiet`, `hush.floor`, `hush.ceiling`, `hush.dnd` are *inputs to pricing*, and `hush.payout` chooses the settlement chain and token | — |
| Agent permissions / delegation | **yes** | `grantSetterRoles(setText(…,"hush.rep"), agent)` — the agent holds one drawer of the owner's name | All flats share one resolver, so the grant is wider than ideal (README) |
| Agent identity and reputation updates | **yes** | each agent writes its own `hush.rep` with its own key, on the live path, after a settlement | — |
| ENS as **authorisation**, not decoration | **yes** | `hush.owner` gates the front door: you may only organise a night for a flat if you sign as the wallet that flat publishes. And `hush.agent` is what verifies every message on the Hedera topic | — |

**Strongest claim:** ENS is not a name on a dashboard here, it is the authorisation layer. Two
different permissions — who may *instruct* a flat (`hush.owner`) and who may *speak* for it
(`hush.agent`) — are both published records, and both are checked before anything happens.

### Uniswap

| Requirement (inferred) | Met? | Evidence | Gap |
|---|---|---|---|
| Genuine integration, real swap | **yes** | v4 on Sepolia, `0x1caffa90…543450`, receipt `status: 0x1`, `Swap` event on PoolManager `0xe03a…543`. Re-verified against the RPC on 2026-12-05 | — |
| Recipient's preference drives the swap | **yes** | `hush.payout` on the recipient's ENS record decides whether a payout is swapped at all, and into what | — |
| Correct slippage protection | **yes** | `amountOutMinimum` from a fresh quote, enforced on chain, refuses a zero quote outright (`packages/uniswap/src/v4.ts`) | — |
| Recipient verification before paying | **yes** | address re-resolved from ENS at settlement time, not from the cached award | — |
| Public repo + `FEEDBACK.md` | **yes** | `FEEDBACK.md` — includes the deployed-router struct change the official SDK's default encoder still gets wrong | — |
| Official Developer Feedback Form | **NOT DONE** | — | **Owed by a human.** Needs the form URL from the prize page, which 403s. This is the cheapest unclaimed point in the whole submission |
| README links to implementation + txs | **yes** | README "It is actually live" table | — |

**The daemon's own swap has now fired on the live path.** Deal `hush-1796502437673`, 6 Dec 2026:
the penalty settlement executed at expiry with nobody online, `paySepolia` in `scripts/agentd.ts`
quoted 225 hUSDC, swapped it on Uniswap v4 and sent 0.002235 ETH to the address re-resolved from
`402.hush-skyline.eth` — [tx `0xf91cfe08`](https://sepolia.etherscan.io/tx/0xf91cfe08afffd5562c66cbd40802bbf19d5e3110d5d8bbec5db912c1f62b240c),
receipt on the topic at seq 3638. Nothing about the swap is scripted any more: it was reached by a
person asking for a night in a browser.

The honest limits still worth saying out loud: it is **one pool we deployed ourselves**, hUSDC is our
own faucet token so its price (1 ETH = 1,000,000 hUSDC) is arbitrary, and the cross-chain hop goes
through the HUSH treasury rather than a bridge.

### Hedera — "Smartest DeFi Agent" (title unverified)

| Requirement (inferred) | Met? | Evidence | Gap |
|---|---|---|---|
| An AI agent **decides** something | **yes** | prices, counters, accepts and declines come from a model, validated by zod, with a deterministic fallback; `pnpm smoke:brain` shows ten model decisions and the reasoning behind each | — |
| …and **executes** on Hedera | **yes** | the same agent's key funds a 2-of-3 threshold escrow account and creates the settlement schedule | — |
| Autonomy without a human | **yes** | HIP-423 `waitForExpiry` schedule executed with nobody online and no signature sent after creation | — |
| Is it **DeFi**? | **honestly: partly** | escrow + bonded conditional settlement + scheduled conditional payout + a cross-chain token conversion driven by a published preference. That is a derivative-shaped contract on a real asset, settled by oracle (the meters) | **The DEX leg is on Sepolia, not Hedera.** A judge reading "DeFi *on Hedera*" strictly may not count a Uniswap swap towards it |
| A Hedera-native DEX action | **no** | — | Would need SaucerSwap or similar: new SDK, new addresses, liquidity to verify, and a reason for HUSH to swap on Hedera at all. **Not attempted** — fabricating a swap to tick a box is worse than not ticking it |

**The argument to make, and its limit.** HUSH's Hedera story is strongest as *coordination,
evidence and enforcement*: a public topic with no submit key, signed messages, bonded escrow, and a
settlement that reprices itself when the oracle says the deal was broken. If the track genuinely
requires a Hedera-native DeFi *trade*, say plainly that HUSH does not do one rather than relabelling
a token transfer. If there is a Hedera agents/coordination track in the same pool, it fits far
better — **check the pool before choosing**.

### Hedera — "Most Profitable Agent" (title unverified)

**Not eligible, and we should not claim it.**

The inferred requirement is an agent earning external revenue and paying its own operating costs.
HUSH moves money *between neighbours*: a host pays, neighbours receive, and the sum is conserved
minus fees. No agent here has revenue, none pays for its own inputs — the LLM calls and the Hedera
fees are paid by the operator's keys, not out of an agent's balance — and nothing accrues to an
agent treasury.

It would not be hard to make true (take a basis-point protocol fee on settlement into an agent-owned
account, and have that account pay the Hedera fees), but it is not implemented and would be a
transparently bolted-on metric. Claiming this track on the strength of "neighbours received
compensation" would be the kind of stretch a judge notices.

### What is owed by a human, not by the code

Paste-ready text for every one of these is in **`docs/SUBMISSION.md`**.

1. **Read the prize page in a signed-in browser** and replace every `TODO(prize text)` and every
   unverified amount in this file. This file is for us, not for judges — lowest priority.
2. **Submit the Uniswap Developer Feedback Form.** `FEEDBACK.md` exists; the form is a separate
   requirement and is unticked.
3. **Decide the Hedera track** against the actual pool, using the two sections above.
