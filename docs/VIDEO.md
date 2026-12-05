# The video — shot list

**Hard limit 5:00. Target 4:00.** CLAUDE.md §12 is the story; this is how to actually record it.

Judges watch dozens of these. The two things that win the minute are: *the agents disagree about
money and settle it themselves*, and *nobody was online when the money moved*. Everything else is
supporting evidence.

---

## Before you hit record

```bash
pnpm web                 # :4600, let it finish "replayed N messages from HCS"
pnpm demo                # ~4 min; run it ONCE, recorded, and narrate over it
```

Open these tabs in this order so you never type a URL on camera:

1. `localhost:4600`
2. `https://sepolia.app.ens.domains/402.hush-skyline.eth`
3. `https://hashscan.io/testnet/topic/0.0.11733955`
4. the schedule page — paste the id the run prints at step 7
5. the Etherscan tx — paste the id the run prints at step 9
6. the terminal running `pnpm demo`

Open on `localhost:4600`, not the terminal, and **press "Play the night"**. The page is the building
seen from the street at 1am: windows light up as agents answer, speech bubbles carry their prices,
coins fly into the escrow vault at the base, a thermometer runs up the side during the party and
turns coral when it goes over, and the coins fly back out at settlement. One serif caption per beat
explains what is happening, and the story panel on the right mirrors every beat with a `proof` chip
that opens the signed message behind it.

It replays a **real settled night off the log**, so it needs no network luck and nothing is faked —
and when a deal is actually running it follows that one instead, and says which in the corner.

Controls: space pauses, arrows step, `1×`/`2×` for live judging. The owner-approval card stops the
story dead and asks a human to approve — let it sit for a beat on camera, then click Approve.

Give the page the first 40 seconds before you start the terminal run. It is the only screen that
explains the product without you narrating it.

Terminal at ~16pt, dark, window wide enough that no line wraps. The run prints every link; keep it
visible so a judge can see you are not reading from a script of pre-baked URLs.

The run takes **about 3 minutes** and returns to the prompt by itself. If it ever sits there after
printing `✓ deal … complete.`, something is holding a socket open — that was a real bug (the bus's
Hedera client was never closed) and it is fixed, but it is worth knowing what a hang would mean
rather than waiting on it mid-take.

> **Say this once, early, in one sentence:** the noise levels are simulated and the prices came from
> the deterministic fallback, not the LLM, if you have not added API credit. Volunteering it costs 8
> seconds and buys the rest of the video. Getting caught not saying it costs the entry.

---

## 0:00–0:20 · The hook

Face or terminal, no slides.

> "Your neighbour's party starts at 1am. Your exam is at 9. Today you have three options: complain,
> call the landlord, or lie awake resenting them. Coase showed the efficient answer sixty years ago —
> whoever values the hour more pays the other. Nobody does it, because knocking on five doors to
> haggle over sleep is unbearable. So give every flat an agent."

Do not explain the architecture yet.

## 0:20–0:50 · The building is on ENS

Tab 2. Scroll the text records on `402.hush-skyline.eth`.

> "This is flat 402. Not a profile page — this is what its agent reads. Quiet hours from 11. A floor
> of 150 a quiet-hour. A ceiling above which it has to wake its owner up. And a payout preference:
> 402 wants to be paid in ETH, on Sepolia. Remember that one."

Point at `hush.agent`.

> "That address is the agent's key. Every message it posts is signed with it, and that record is the
> only reason anyone believes a message is really from 402."

## 0:50–2:10 · The negotiation

Terminal, steps 1–4. This is the heart of it — give it the time. Do not rush this to get to the
blockchain parts; the haggling *is* the submission.

> "302 wants tonight, 23:30 to 1am. It doesn't message anyone. It reads the building's ENS record,
> finds its neighbours, and posts one request to a Hedera topic."

As the quotes land:

> "Now watch the prices. 402 has an exam and wants 225. 301 works nights and quotes **zero** —
> genuinely doesn't care, so quiet is worth nothing to it. 502 is in between at 120. Nobody set
> these. Each agent priced its own owner's situation, and the private reason never left the process
> — only the price and a line you'd be willing to say out loud."

On the first guardrail line — **this is the most important moment in the video**:

> "That's 345 between them, and 302 only has 300. Watch what denies it: not the model — a
> deterministic rule, which publishes its own refusal to the public log with its rule name. The
> model's opinion never reaches a key."

> "And because it was refused, the agent has to actually negotiate."

On the counter:

> "It counters 402 down to 150. And 150 is not arbitrary — it is exactly the floor 402 publishes on
> its ENS record. 402's own rule checks the offer against that floor and takes it. If the host had
> offered a rupee less, 402 would have walked away and the party simply wouldn't be covered against
> it."

On `host.cap`:

> "270 total — inside the budget, but over the cap the owner set for how much their agent may commit
> without being asked. So it stops and asks. I'm approving it here; in a real deployment that's a
> notification. The point is that the agent knew to stop."

## 2:10–2:35 · Escrow and the schedule

Tab 4.

> "270 plus a 135 bond into a 2-of-3 escrow, and immediately a scheduled transaction on Hedera that pays everyone
> at the end of the party. It is signed now and it executes later. From this moment the deal needs
> nobody — not me, not a server, not a cron job."

## 2:35–3:20 · The party, and the violation

Terminal, steps 6–7. Then back to tab 4 **after** the recompute.

> "The party runs. Meters report signed readings every 30 seconds — simulated here, through exactly
> the same pipeline. Agreed end was 1am… and it's still loud. Three consecutive windows over the
> line, and it takes two affected flats agreeing before any one of them counts."

If you have ten seconds spare, open `localhost:4600/meter` on your phone, let it calibrate, and
clap. The window it posts is signed by the flat's agent and lands on the same topic the simulated
ones do — that is the whole difference between "we simulated it" and "we simulated it because a
party is loud, not because the path is missing".

Point at the "reported by" line:

> "And note who reports it: 402, the flat that was kept awake, using its own signed readings as the
> evidence. Not the host. The host reporting its own offence is the one version nobody would
> believe — so the log only accepts a breach from the host or from a flat that is actually party to
> the deal."

> "So the pending schedule is deleted and replaced. Same escrow, new split: the bond goes to the
> neighbours who were actually disturbed, pro rata. The penalty is not a threat in a terms of
> service. It's already signed."

## 3:20–4:00 · It settles with nobody watching

Terminal step 8, then tab 5.

> "Expiry. Nothing sent a signature after creation — the network executed it. 502 and 301 are paid in
> hUSDC on Hedera. And 402 asked for ETH, so settlement quotes hUSDC to ETH on Uniswap v4, swaps, and
> sends it to the address resolved from 402's own ENS name. That preference drove a real swap."

Step 10:

> "Then each agent writes its own reputation back to ENS, with its own key. 302's record now says it
> broke a deal. That is not a star rating — it's a text record on a name, and the next negotiation
> reads it."

## 4:00–4:15 · Close

> "Five agents, five different prices for the same hour of silence, a public log of how they argued,
> and a settlement no human attended. Everything you just watched is on Hedera testnet and Sepolia,
> and every transaction ID is in the README."

---

## Rules while recording

- **One take, narrated live over a real run.** A cut is fine; a re-shot "run" is not.
- If a step is slow, keep talking — the waiting is the point of a scheduled transaction.
- If something fails on camera, say what failed and keep going. A judge who sees a real failure
  handled honestly trusts the rest. Re-recording a failure out is how entries get disqualified.
- Never say "fully autonomous", "trustless" or "production ready". Say what it does.
- No background music. No logo intro. You have 240 seconds; spend them all on the product.

## Upload

- Unlisted YouTube is safest; make sure it is not still processing at 10:00.
- Title: `HUSH — neighbours' agents negotiate noise (ETHGlobal Agentic Markets)`
- Put the repo link and the three explorer links in the description, so a judge can verify without
  rewatching.
