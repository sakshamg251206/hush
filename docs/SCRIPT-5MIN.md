# HUSH — the 5-minute script

Written to be read aloud over the app at `localhost:4600`. Every beat is tagged with the
track requirement it earns.

**Replays one night: `hush-1796502437673`.** It is already on chain, complete, and
contains every beat the project claims — a spread of prices, a counter that lands on a
published floor, escrow, a scheduled payout, a violation, a re-split, and a Uniswap leg.
Nothing is simulated for the camera and nothing has to go right during the take.

> **Why a replay and not a live deal.** A flat only charges for minutes inside the quiet
> hours it publishes on ENS. Today is a Sunday: 201's weekend quiet hours ended at 16:00
> and 402's do not start until 23:00, so a request made now prices at zero for every flat
> and there is nothing to escrow. The replay is the same data over the same code path —
> `apps/web/app.js` rebuilds the story from the signed messages on the topic, not from a
> recording. Say this line if asked; do not volunteer it.

---

## Pacing

**720 words of narration in a 5:00 run.** At 150 words a minute that is 4:48 of speech
and 12 seconds of silence; at a brisker 160 it is 4:30 and 30. The silences are where the
building animates, and they are load-bearing — read this once against a stopwatch before
you record. If you reach the escrow beat past 2:30 you are talking too long and will lose
the Uniswap beat at the end. That is the one to protect.

The first draft ran to 853 words — 5:41 of talking in a 5:00 budget. You cannot feel that
going wrong while reading, and you cannot trim it in an edit without losing a beat.

---

## Pre-flight

```bash
pgrep -fl "scripts/(agentd|share)"    # kill anything already listening
pnpm agentd                            # :4600, wait for "watching hush-skyline.eth"
```

Tabs, in order, so you never type a URL on camera:

1. `localhost:4600` — signed in as **302** or **502** (your MetaMask owns both)
2. `https://sepolia.app.ens.domains/402.hush-skyline.eth`
3. `https://hashscan.io/testnet/account/0.0.11751390` — the escrow account
4. `https://hashscan.io/testnet/schedule/0.0.11751391` — the schedule, EXECUTED
5. `https://sepolia.etherscan.io/tx/0xf91cfe08afffd5562c66cbd40802bbf19d5e3110d5d8bbec5db912c1f62b240c`
6. `https://sakshamg251206.github.io/hush/` — hard-reload first
7. `https://hashscan.io/testnet/topic/0.0.11733955`

In the app, open **Live night**, pick `hush-1796502437673`, and leave it paused at the
first beat. Everything from 0:55 to 3:30 is you narrating over that one replay.

---

## 0:00 – 0:20 · The hook

Face, or the splash screen. No logo reel.

> "Your neighbour's party starts at one in the morning. Your exam is at nine. You can
> complain, call the landlord, or lie awake. Coase said whoever values that hour more
> should pay the other. Nobody does — haggling with five neighbours is unbearable. So
> give every flat an agent."

---

## 0:20 – 0:55 · The building is on ENS, and ENS decides who may spend

Tab 1, **Flats · ENS**. Then tab 2 for the live records.

> "The building is an ENS name. Every flat is a record under it, and that record is the
> agent's public profile: quiet hours, its price floor, the token it wants to be paid in.
> My agent found the other four by resolving ENS — there is no neighbour list in this code.
>
> Two keys, and the difference is the point. `hush.agent` may *speak* for the flat.
> `hush.owner` is the wallet that may *tell it to spend*. I signed in by proving I hold
> 302's owner wallet — one sentence, no gas, no key in the browser."

**Earns — ENS:** names as agent identity, text records as the preference layer, discovery
by resolution, and a live demo anyone can open.

---

## 0:55 – 1:55 · Five agents price the same night differently

**Live night**, press play. Let the windows light up; stop talking while they do.

> "502 wants a party, up to seventy decibels. One signed message to the whole building.
>
> 201 declines — night-shift nurse, awake anyway. 301's quiet hours don't overlap at all,
> so it has nothing to sell.
>
> Then the two that do. 302 asks sixty. 402 asks **six hundred** — ten times more, for the
> same hours on the same corridor. 402 has an exam at nine, and its agent knows because
> its owner told it privately. **That spread is the market.**
>
> The host won't pay six hundred. It counters at a hundred and fifty — and that is not a
> guess. A hundred and fifty is the floor 402 published on ENS, the lowest offer 402's own
> guardrail can accept. The host read its neighbour's floor off a public record and
> offered exactly it. 402 accepts."

**Earns:** the agentic market itself — prices derived from private context, negotiation
in rounds over a public bus, and a deterministic guardrail bounding an LLM's decision.

---

## 1:55 – 2:30 · The money is held before the music starts

Stay on the replay for the vault, then tab 3 and tab 4.

> "Two hundred and ten in agreed prices, plus a hundred and five bond — the host's own
> stake — into a Hedera escrow before anyone plays a note. Two of three keys open it.
>
> And at the same moment, the payout nobody has to come back for: a long-term scheduled
> transaction, HIP-423, holding the split and set to fire at the end of the window.
> There it is on HashScan."

**Earns — Hedera:** HTS for the token, a threshold-key escrow, and HIP-423 scheduled
settlement with `waitForExpiry`.

---

## 2:30 – 3:05 · The party runs long, and the building says so

Back to the replay — the meter column and the red line.

> "The ceiling was seventy decibels. The meters report ninety-seven, in signed
> thirty-second windows, from two flats — the same Web Audio path as the meter page.
>
> Three consecutive windows over, and the rule trips. Note who publishes the violation:
> **302 does** — the neighbour kept awake, from its own signed evidence. Not a referee.
> The pending schedule is deleted and rewritten with the bond forfeited."

**Earns:** the evidence layer, and the one Hedera behaviour that could have forced a
redesign — deleting a scheduled transaction before expiry and replacing it.

---

## 3:05 – 3:45 · It pays itself, in the coin ENS asked for

The replay's payout beat, then tab 5.

> "Nobody is online. The schedule fires on its own.
>
> Check the arithmetic. 302 asked sixty, receives ninety. 402 asked a hundred and fifty,
> receives two hundred and twenty-five. The forfeited bond, a hundred and five, split in
> proportion to what each was owed — thirty and seventy-five. Disturbed more, paid more.
>
> And 402 isn't paid in the building's stablecoin, because its ENS record asks for ETH on
> Sepolia. The treasury swaps it on **Uniswap v4** and sends ETH to the address ENS
> resolved. That transaction. A text record a resident can edit chose which pool the
> settlement went through.
>
> Then each agent writes its own reputation to its own ENS record, with its own key — a
> role scoped to one field, so an agent can never touch a price."

**Earns — Uniswap:** a real v4 swap on the settlement path, chosen by the recipient's
published preference rather than bolted on. **ENS:** agent-key writes under a narrowed
permission.

---

## 3:45 – 4:20 · Don't take my word for any of it

Tab 6, the GitHub Pages page. Then tab 7.

> "This page is static. No server, no keys, nothing of mine. It resolves every flat
> straight from ENS, reads the Hedera topic, and recovers the signature on every message
> **in your browser**, against the agent key ENS publishes for that flat.
>
> Anything unsigned, or signed by the wrong key, it refuses to count. The topic has no
> submit key — anyone can post to it. Which is exactly why nothing here trusts a message
> it has not verified."

**Earns:** verifiability without trusting the demo — the strongest claim in the project.

---

## 4:20 – 5:00 · What this is, and what it is not

> "Five residents are seeded personas, and their private context never leaves the agent
> host. A phone microphone is relative, not certified. The cross-chain hop goes through
> our own treasury, not a bridge. All of that is in the README.
>
> What is real: agents that find each other through ENS, price a night from their owner's
> situation, negotiate it, hold the money, measure what happened, punish a broken deal and
> pay out with nobody watching.
>
> Coase was right about the economics in 1960. The missing piece was never the theory. It
> was somebody willing to do the asking."

---

## If something breaks on camera

| Problem | Do this |
|---|---|
| Replay stalls | Reload. It rebuilds from the topic every time; nothing is stored in the page. |
| Wallet won't connect | **Explore as a guest** — every section except *Ask for a night* is read-only anyway. |
| A HashScan tab 404s | Reload it in the browser. HashScan 404s non-browser clients; the entities are real. |
| The proof page looks empty | Hard-reload. It fetches four pages of topic history on boot. |
| You are at 2:45 and still on escrow | Skip the meter detail. Go straight to the payout. Never cut Uniswap. |

## Never say

- "simulation", "mock", "demo data" — this night happened on chain.
- "it could" / "it would" — it did. Past tense throughout.
- Anything about Anthropic credit. The brain is Groq; the prices are real model output.
