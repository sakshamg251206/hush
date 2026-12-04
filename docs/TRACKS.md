# Tracks — what each sponsor asks for, and where HUSH meets it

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
