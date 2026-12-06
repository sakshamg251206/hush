# HUSH — the 4-minute script

**Hard stop 4:00. Target 3:55. Nothing sped up** (ETHGlobal's rule, and judges spot it).
One cut, in the marked place. `docs/VIDEO.md` is the background; this is the thing you read.

### Pacing — this is measured, not guessed

**570 words of narration across a 3:55 run.** At 150 words a minute that is 228 seconds
of speech and 7 of silence; at a slightly brisker 160 it is 214 and 21. Aim for the
brisker one: the silence is not spare, it is **needed at 0:50**, while five agents answer
and you say nothing.

The first draft of this script ran to 924 words — 370 seconds of talking in a 235-second
budget, 58% over. You cannot trim that in the edit without cutting a beat out, and you
cannot feel it going wrong while you are reading. So: **read it aloud against a stopwatch
once before you record.** If you reach the escrow beat (2:02) at over 2:20, you are
talking too long and will lose the Uniswap beat, which is a whole track.

Four beats are within a few seconds of their budget at 150 wpm and fit comfortably at
160. They are marked *tight* nowhere in the text on purpose — just do not ad-lib in them.

---

> **Why this window works, and why it is the one chance before the deadline.**
> A night only costs money if it lands inside a flat's published quiet hours. It is
> **Sunday afternoon**, and every flat's weekend quiet hours are at night — except
> **201**, the night-shift nurse, whose `hush.quiet` is `08:00–16:00` every day. So a
> party *this afternoon* is priced by exactly one neighbour, for a reason a judge can
> read off ENS. Record **before 16:00 IST**: after that, 201 stops charging and there is
> nothing to escrow, violate or settle until 22:00, which is past your deadline.

---

## Pre-flight (15 minutes, do all of it)

**1. Let the settlement go through Uniswap.** 201 is paid in hUSDC today, so nothing
would swap. One ENS text record changes the chain it is paid on — which is also the
single best thing you say about ENS all video:

```bash
pnpm set-record 201 hush.payout '{"chain":"sepolia","token":"ETH"}'
# to undo afterwards:
# pnpm set-record 201 hush.payout '{"chain":"hedera","token":"USDC"}'
```

**2. Make the approval card certain to appear.** 302's cap is 250 and 201's floor is
200, so the deal might slip under the cap and the best guardrail beat would never fire.
In `config/flats/302.json` set `"cap": 150000000`. Leave `budget` at `300000000`.

**3. One daemon, and know its port.**

```bash
pgrep -fl "scripts/(agentd|share)"   # MUST be empty — two daemons both answer, and nothing throws
pkill -f "scripts/(agentd|share)"    # if it is not
# plain `pnpm agentd`, not `pnpm share`: one device needs no tunnel, and a tunnel
# moves the port and puts a `?k=` token in front of the meter.
pnpm check-env                # the brain must say it "answered a real completion"
pnpm claim --list             # 302 must show YOUR MetaMask wallet
pnpm agentd                   # :4600 — wait for "watching hush-skyline.eth"
```

**4. Tabs, in this order, so you never type a URL on camera.**

1. `localhost:4600`
2. `https://sepolia.app.ens.domains/201.hush-skyline.eth`
3. `https://hashscan.io/testnet/topic/0.0.11733955`
4. `localhost:4600/meter` — **a second tab on this laptop**, selected to flat **201**.
   `getUserMedia` trusts `localhost`, so the microphone works with no HTTPS and no token.
5. the schedule on HashScan — paste the id the daemon prints
6. the Etherscan tx — paste the swap hash the daemon prints
7. `https://sakshamg251206.github.io/hush/` — hard-reload it first
8. the terminal running the daemon

**5. Say the disclosure once, early, in one breath** — eight seconds that buy the rest of
the video: *the five residents are seeded demo personas, the noise is a real microphone
but a laptop mic is relative not certified, and the cross-chain hop goes through our own
treasury rather than a bridge.*

---

## 0:00 – 0:19 · The hook

Face or terminal. No slides, no logo.

> "Your neighbour's party starts at one a.m. Your exam is at nine. You can complain, call
> the landlord, or lie awake. Coase said whoever values that hour more should pay the
> other. Nobody does it — haggling with five neighbours is unbearable. So: give every
> flat an agent."

---

## 0:19 – 0:50 · The building is on ENS, and ENS says who may spend

Tab 2 — `201.hush-skyline.eth`. Point at three records. Don't read the rest.

> "Flat 201, on ENS. Not a profile — its terms. Quiet hours eight to four, because 201
> works nights. Floor: two hundred, minimum. Payout: ETH on Sepolia."

The strongest ENS sentence in the project — slow down for it:

> "And there are two permissions here, not one. `hush.agent` may *speak* for this flat.
> `hush.owner` is the wallet that may *tell it to spend*. Both are published records.
> Both get checked."

Tab 1 → **Connect wallet** → sign → point at the status line.

> "No gas, no transaction. It resolved a record on Sepolia and found this wallet owns
> 302. Any other wallet is refused."

**Earns:** ENS *Best Integration for AI Agents* — identity, discovery, and ENS as the
authorisation layer. Deep ENSv2, nothing hard-coded.

---

## 0:50 – 1:42 · Five agents, one night, five different prices

Fill the form: today, **start ~2 minutes from now, end 6 minutes after that**, a party,
85 dB, budget 400. Press **Ask the building**. Then *stop talking* for a few seconds.

> "That went out as a signed message on a Hedera topic. Nothing told these agents to
> answer. They answered because it arrived."

Let the quotes land, then name the flats as people:

> "402, zero. 301, zero. 502, zero — it's Sunday afternoon, it costs them nothing, and
> they worked that out from the hours they publish. 201 wants two hundred. Its owner told
> it: *night shift, sleeps eight till four*. It never published that. It published a
> price, and a reason anyone would accept."

Say this one slowly. It is the whole pitch:

> "Two flats on one corridor price the same party differently. **That spread is the
> market.**"

If a COUNTER appears, one line: *"and the host's agent is already pushing back toward the
floor 201 publishes."*

**Earns:** Hedera *Smartest DeFi Agent* — multi-agent coordination, context-led live
decisions, HCS audit trail. ENS — records driving behaviour, not decoration.

---

## 1:42 – 2:02 · The agent stops and asks me

The approval card is up. **Let it sit for a beat before you speak.**

> "And it stops. The bill is over a cap I set. The agent prepared the commitment, logged
> the guardrail decision, and refused to go further. This is the only human decision in
> the system. An LLM proposed that price — it has never been allowed to sign anything."

Press **Approve**.

> "That releases exactly what was held."

**Earns:** Hedera bonus — guardrails, with every allow/deny on HCS under its rule name.

---

## 2:02 – 2:22 · Escrow, and a settlement that needs nobody

Terminal → tab 3 → tab 5.

> "Two hundred, plus a fifty percent bond, into a two-of-three escrow on Hedera. And a
> scheduled transaction — HIP-423 — that pays everyone when the party ends. Signed now,
> executes later. From here, the deal needs nobody. Not me, not a server, not a cron job."

**Earns:** Hedera *Smartest DeFi Agent* — the decision **and** real on-chain execution:
HTS escrow plus a long-term scheduled transaction.

---

> ### ✂ CUT HERE
> Stop recording. Tab 4, flat **201**, press start, stay silent through the
> ten-second calibration, then make real noise for **two minutes or more**, past the
> agreed end. Three consecutive 30-second windows over 85 dB is a violation. Wait for the
> daemon to print the replacement schedule, the swap hash and `SETTLED` — roughly five
> minutes after the window ends. Then record the rest, keeping the **same deal id** on
> screen. That id is what ties the two halves together.

---

## 2:22 – 2:48 · The party, and who is allowed to report it

Tab 4 → terminal.

> "The party ran. The laptop posted signed thirty-second windows to the same topic — a real
> microphone, the same pipeline. The ceiling was 85 decibels. It went well past it, and
> past the agreed end."

Point at the reporter:

> "Note *who* reports it: 201 — the flat kept awake — using its own signed readings. Not
> the host. So the pending schedule was deleted and replaced. The bond goes to the
> neighbour who was actually disturbed."

**Earns:** Hedera — live data as the oracle, enforcement rather than payment, and
delete-and-recreate on a pending schedule.

---

## 2:48 – 3:21 · It settles with nobody watching, and ENS picks the chain

Terminal → tab 5 → tab 6.

> "Expiry. No signature was sent after that schedule was created — the network executed
> it. Nobody was online."

Tab 6, the real Etherscan tx:

> "And 201 asked for ETH. So settlement quoted hUSDC to ETH on **Uniswap v4**, swapped
> inside a one percent bound, and sent it to the address resolved from 201's ENS name at
> settlement time. A text record a resident wrote chose the chain their money arrived on."

> "Then every agent writes its own reputation back to ENS, with its own key."

**Earns:** Uniswap *Build with Uniswap* — a real v4 swap on the settlement path, chosen
by the recipient's ENS record. ENS *Most Creative Use* — a record that moves money across
chains. Hedera — autonomous settlement.

---

## 3:21 – 3:45 · Don't take my word for any of it

Tab 7 — **`sakshamg251206.github.io/hush`**.

> "That all came off my laptop. Here's the same building without it. No server, no keys —
> your browser resolved those prices from ENS, pulled the negotiation off Hedera, and
> checked four hundred signatures against the agent keys ENS publishes. That topic has no
> submit key, so that check is the only reason to believe any of this."

Point at the payouts table, and volunteer the limit:

> "And it only counts what it verified. I fed it forged settlements — they show as
> rejected."

**Earns:** ENS — the mandatory working live demo, resolving live, nothing hard-coded.

---

## 3:45 – 3:55 · Close

> "Five agents, five prices for the same hour of silence, a public log of the argument,
> and a settlement nobody attended. And that page verifies it without me."

---

## If something breaks on camera

Say what broke and keep going. A judge who watches a real failure handled honestly
trusts everything else; re-shooting a failure out is how entries get pulled.

| It breaks | Do this |
|---|---|
| All five quote **zero** | You are past 16:00 and 201 has stopped charging. Nothing to film until 22:00. |
| **Rate limited** | One night per flat per hour. Only 302 is yours — so rehearse the *words*, not the run. |
| Sign-in refused | `pnpm claim --list`; 302 must name the wallet in MetaMask. |
| Quotes come in twice | Two daemons. `pkill -f "scripts/agentd"`, start one. |
| No approval card | Pre-flight step 2 was skipped, or the daemon was not restarted after it. |
| No violation | Needs 3 consecutive windows over 85 dB from 201. Louder, longer, closer. |
| Mic refused | Grant it in the site permissions for `localhost:4600` and reload. If it still refuses, switch the meter to the simulate slider — the violation rule cannot tell the two apart. |
| Uniswap leg absent | Pre-flight step 1 was skipped, so 201 is still paid in hUSDC. |

## Never say

"Fully autonomous", "trustless", "production ready", "certified decibels", or any prize
amount. Say what it does.

## Upload

- Unlisted YouTube. Check it has finished processing well before **22:30 IST**.
- Title: `HUSH — neighbours' agents negotiate noise (ETHGlobal Agentic Markets)`
- Description: the repo, **the GitHub Pages link**, the topic, the token. Never a
  `trycloudflare.com` URL and never a `?k=` meter link — both die with the laptop.
