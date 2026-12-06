# Submission — paste-ready

Deadline **Sat 6 Dec, 22:30 IST**. ETHGlobal refunds the deposit for anything filed before the
deadline even if incomplete, so **file first and edit after**.

---

## 1. Links (fill these into every field that asks)

| Field | Value |
|---|---|
| Source code | `https://github.com/sakshamg251206/hush` |
| Live demo | `https://sakshamg251206.github.io/hush/` |
| Demo video | *(paste yours)* |
| FEEDBACK.md | `https://github.com/sakshamg251206/hush/blob/master/FEEDBACK.md` |

---

## 2. Short description / tagline

> Every flat gets an agent with an ENS name that prices its own peace and quiet, negotiates a noise
> window with the neighbours on Hedera, escrows the money, measures the noise, and settles itself —
> paying each neighbour in the token their ENS record asks for.

---

## 3. "Describe what your project does"

> In apartments, PGs and hostels, noise gets settled by complaints, landlords, police, or silent
> resentment. The efficient answer — whoever values that hour more pays the other — never happens,
> because negotiating with five neighbours is awkward and nobody trusts the other side to pay or to
> keep their word. Coase described the economics in 1960; the missing piece was never the theory, it
> was somebody willing to do the asking.
>
> HUSH gives every flat an agent. The agent *is* an ENS name: its text records hold the flat's quiet
> hours, its price floor, the cap above which it must ask a human, and the token it wants to be paid
> in. There is no neighbour list in the code — a host agent discovers the others by resolving ENS.
>
> A resident signs one sentence with the wallet ENS names in `hush.owner` and asks for a night.
> Their agent publishes a signed REQUEST to the building's Hedera topic. The other four price it
> from their owner's private context — an exam, a night shift, indifference — which never leaves the
> agent host, and answer with a quote or a decline. On one real run two flats on the same corridor
> priced the same hour at 510 and 60. That spread is the product.
>
> The host counters inside a budget its guardrails enforce, money goes into a 2-of-3 threshold
> escrow on Hedera, and a scheduled transaction is created that pays everyone at the end of the
> window with nobody online. Meters publish signed 30-second readings. Too loud for three
> consecutive windows and the neighbour who was kept awake publishes the violation from its own
> evidence; the pending payout is deleted and replaced with the host's bond redistributed. At expiry
> it fires itself. A neighbour whose ENS record asks for ETH is paid through a Uniswap v4 swap
> delivered straight to the address ENS resolved. Each agent then writes its own reputation back to
> its own ENS record with its own key.
>
> An LLM never signs anything. It proposes; deterministic guardrails decide; only then is a key
> used. Every guardrail decision is itself published to the public topic with its rule name.

---

## 4. "How it's made"

> TypeScript throughout, pnpm workspaces, strict mode, 366 tests. One process (`pnpm agentd`) hosts
> all five flats' agents and serves the web app, because the browser needs the same cache the agents
> decide from and the only code allowed to move money is already there.
>
> **Hedera** (`@hashgraph/sdk`) is the coordination, evidence and enforcement layer. One HCS topic
> per building is the agents' only channel and the tamper-evident record. The topic has **no submit
> key** — anyone can post — so every reader verifies the EIP-191 signature on each message against
> the `hush.agent` address resolved from ENS, and drops anything unsigned, stale, misaddressed or
> replayed. hUSDC is an HTS token. Escrow is a per-deal account under a 2-of-3 threshold key. The
> autonomy comes from HIP-423 long-term scheduled transactions: the payout is created the moment
> escrow is funded, with `waitForExpiry` and every required signature attached up front. The docs do
> not say which signatures a scheduled HTS transfer out of a threshold account needs — we
> established it empirically (two of the three threshold keys plus the operator, whose one signature
> covers create-fee payer, execution-fee payer and admin key; the recipient never signs) and wrote
> it down in `docs/DECISIONS.md`.
>
> **ENS v2 on Sepolia** is identity, discovery and preference. Flats are ENSIP-10 wildcard records
> under one building name, so record setters take a DNS-encoded name rather than a namehash. ENSv2
> has no `setApprovalForAll` for records, so each agent key is granted exactly one capability on the
> resolver — `grantSetterRoles(setText(…, "hush.rep"), agent)` — and writes its own reputation with
> its own key, never the owner's. Two permissions are deliberately distinct: `hush.agent` may
> *speak* for a flat, `hush.owner` is the wallet that may *tell it to spend*. Sign-in recovers the
> address from a `personal_sign` and checks it against `hush.owner` on Sepolia, so who may spend a
> flat's budget is a fact on chain rather than a row in a database.
>
> **Uniswap v4 on Sepolia** (v3 is not deployed there at all) is on the settlement path. We deploy
> our own hUSDC ERC-20, initialise a hookless hUSDC/ETH pool on PoolManager, seed liquidity via
> PositionManager and assert it via StateView before each run. Settlement quotes, applies a 1%
> slippage bound computed from a fresh quote and enforced on chain, and swaps via Universal Router +
> Permit2 with `SWAP_EXACT_IN_SINGLE → SETTLE_ALL → TAKE(currencyOut, recipient, OPEN_DELTA)` so the
> output goes directly to the ENS-resolved address and never rests in our treasury.
>
> **The hardest part** was proving a scheduled transaction could be deleted *before* expiry and
> replaced with a different split — that is what makes a violation enforceable, and it is the one
> behaviour that could have forced a redesign. It works; it needed an explicit admin key at creation
> or deletion is impossible.
>
> **What we would flag honestly:** phone microphones are relative, not certified; the cross-chain
> hop goes through our own treasury rather than a bridge; and all flats share one resolver, so an
> agent's narrowed grant can write another flat's reputation though not any price, payout or key.
> All of it is in the README under "What we are not claiming".

---

## 5. Prizes to enter

- **Hedera — Smartest DeFi Agent.** (*Most Profitable Agent* deliberately **not** entered: no agent
  here has revenue or pays its own costs, and claiming it would be a stretch a judge notices.)
- **ENS — Best Integration of AI Agents with ENSv2**, and any second ENS sub-prize offered.
- **Uniswap — Build with Uniswap.**

## 6. Uniswap's extra requirement — do not skip

The Uniswap prize needs **three** things, not one:

1. a public repo — done;
2. a `FEEDBACK.md` — done;
3. **a completed submission to the Uniswap Developer Feedback Form at
   <https://developers.uniswap.org/hackathon-feedback>, including the link to your `FEEDBACK.md`.**

Step 3 is a separate form. Without it the other two do not qualify. It is the cheapest point
available today.

## 7. Last

- Paste the video URL into `README.md` — into the "Built for" block near the top and as a fourth
  item in the judges' block.
- Optional: replace the `TODO(prize text)` blocks in `docs/TRACKS.md` from the signed-in prizes
  page. That file is for us, not the judges.
