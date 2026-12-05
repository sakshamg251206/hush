# Tracks — what each sponsor asks for, and where HUSH meets it

> **Re-checked 2026-12-05, 18:45 IST.** <https://ethglobal.com/events/agenticmarkets/prizes>
> still returns **403 to every non-browser client**, and so does the event page. Hedera's own
> events listing confirms only this much: *"ETHGlobal Agentic Markets — Hedera is sponsoring
> and participating with a bounty. December 3, 2026 – December 10, 2026 | Virtual."* No track
> titles, no amounts, no judging criteria from any official source. **Every track title and
> figure in this file is therefore unverified** and must not be quoted in the submission until
> somebody reads the prize page in a signed-in browser. The eligibility matrix at the bottom is
> written against requirements we have *inferred*, and says so.
>
> **Status.** The requirement columns below are written from HUSH's side: for each sponsor,
> what the project actually does and the on-chain artefact that proves it. The **verbatim
> prize text is still missing** — <https://ethglobal.com/events/agenticmarkets/prizes>
> returns **403** to any non-browser client, so it needs a logged-in browser to read.
> Paste the page text in and the `TODO(prize text)` blocks get filled; nothing else here
> depends on it.
>
> Amounts repeated below are **unverified**, carried over from CLAUDE.md §2 where they were
> noted as coming from another team's README. Do not quote them in the submission until the
> prize page confirms them.

---

## Hedera

**TODO(prize text):** exact track title, amount, split, qualification requirements.
CLAUDE.md §2 notes a $15,000 Hedera pool with a "Smartest DeFi Agent" track at $7,000 —
**unverified**, and quite possibly not the best-fitting Hedera track for HUSH. Check the pool
for an agents/coordination track before choosing.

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

**TODO(prize text):** exact track title, amount, split, qualification requirements.
CLAUDE.md §2 notes "Best Integration of AI Agents with ENSv2" at $5,000 — **unverified**.
Check specifically whether the track *requires* ENSv2 (we are on v2) and whether it names
particular contracts.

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

**TODO(prize text):** exact track title, amount, split, qualification requirements.
CLAUDE.md §2 notes "Build with Uniswap" at $3,000 and that it **may require a `FEEDBACK.md`** —
`FEEDBACK.md` is written and in the repo either way. Confirm whether the track requires v4
specifically, and whether feedback must be submitted through a form rather than a file.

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

- [ ] Fill the three `TODO(prize text)` blocks from the prize page (needs a browser login)
- [ ] Confirm which Hedera track in the pool actually fits best
- [ ] Confirm whether Uniswap wants `FEEDBACK.md` in-repo or through a form
- [ ] README links all resolve from a cold browser
- [ ] Video < 5 min, follows CLAUDE.md §12
- [ ] Submitted on ETHGlobal — **before Sat 6 Dec 10:00 IST**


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

1. **Read the prize page in a signed-in browser** and replace every `TODO(prize text)` and every
   unverified amount in this file.
2. **Submit the Uniswap Developer Feedback Form.** `FEEDBACK.md` exists; the form is a separate
   requirement and is unticked.
3. **Decide the Hedera track** against the actual pool, using the two sections above.
