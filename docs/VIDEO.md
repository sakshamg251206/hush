# The video — shot list

**Hard limit 4:00. Target 3:45. Do not speed any of it up.**

> **This changed on 6 Dec.** The submission rule is a **2–4 minute** video and ETHGlobal's rules say
> it must not be sped up. The old plan here was 5:00 with a 4:00 target and the beats below ran to
> 4:15 — that is over, and "we'll trim at the end" does not work on a narrated single take. The
> timings below are recut to land at **3:50** with ten seconds of slack. If you are at 2:10 when the
> escrow funds, you are on time; if you are at 2:40, drop the real-microphone shot (it is marked
> optional) and go straight to the violation.

CLAUDE.md §12 is the story; this is how to actually record it.

Judges watch dozens of these. The two things that win the minute are: *the agents disagree about
money and settle it themselves*, and *nobody was online when the money moved*. Everything else is
supporting evidence.

---

## The story changed: you organise a party, you do not run a script

Until the evening of Dec 5 this video was a narrated terminal run. It does not have to be any more.
`pnpm agentd` runs the five agents *and* serves the page, so the recording is now: **connect a
wallet, fill in a form, and watch five independent agents argue about your Saturday night.** That is
a product demo. A script scrolling past is a code walkthrough.

`pnpm demo` still exists and is the safety net. If the live run misbehaves on camera, say so and
switch to it — it performs the same story deterministically. Do not pretend a scripted run is a live
one; a judge who spots that has stopped listening.

---

## Before you hit record

```bash
pgrep -fl "scripts/agentd"   # MUST be empty. See the warning below — this is the one that bites.
pnpm check-env               # must print a brain that "answered a real completion"
pnpm claim --list            # every flat must show an owner, or you cannot sign in
pnpm agentd                  # :4600 by default — wait for "watching hush-skyline.eth"
```

> **Two daemons on one topic is the failure that ruins a take, and it does not look like an error.**
> `pnpm agentd` defaults to **:4600**, but `PORT=4601 pnpm agentd` is how it has usually been run
> during testing, so `lsof -ti:4600` comes back empty and a *second* daemon boots happily beside the
> first. Both sets of five agents then see your REQUEST on the shared HCS topic and both answer it.
> On camera that reads as every flat quoting twice, counters landing against stale rounds, and the
> host's budget guardrail tripping on a bill that is double what the page shows. Nothing throws, so
> you will not know why until you are watching the recording.
>
> So: check for the **process**, not the port, and if one is running either record against that one
> (note which port it is actually on, and open that URL — not whatever this file says) or kill it:
>
> ```bash
> pgrep -fl "scripts/agentd"              # anything here is a live set of five agents
> lsof -ti:4600 -ti:4601                  # whichever it answers on is the URL you must open
> pkill -f "scripts/agentd"               # then start exactly one
> ```
>
> Confirm you have exactly one and know its port before you open a tab:
> `curl -s localhost:<port>/api/context` must print the building, `"live":true`, and all five
> signable flats.

**Recording from a phone, or showing it on two screens: `pnpm share`.** It opens a Cloudflare quick
tunnel, reads the hostname it was given, and starts the daemon with that name in its CSRF allowlist
— in that order, because the daemon needs the name at boot and the name does not exist until the
tunnel is up. It prints one HTTPS URL to open on both devices, and refuses to start if a daemon is
already running. Ctrl-C stops both.

Two reasons to prefer it over a LAN address: the tunnel is **HTTPS**, so the phone will actually let
`/meter` use its microphone (`getUserMedia` is refused on a plain-http origin that is not localhost
— a LAN IP never qualifies), and the agent keys never leave this machine, because the socket is
still on loopback and Cloudflare forwards to it.

The URL is different every run and dies with the process, so generate it *before* you start
recording and do not put it in the video description — use the GitHub Pages link there instead.

**Timing is not optional.** A window must land inside a flat's published quiet hours to cost
anything; outside them every agent correctly quotes zero and there is nothing to escrow, violate or
settle. On this building, **record after 23:00 IST** (402 charges, and 402 is the flat paid in ETH,
so it is the one that drives Uniswap), or **after 01:15** for the biggest bill — 402, 502 and 302 all
charge. `docs/RUNBOOK.md` has the per-flat table.

**The rate limit will bite you.** One REQUEST per flat per hour, counted off the topic — rehearsing
burns it. Rotate the host flat between takes, never using 402, which is the flat that must *charge*
for the Uniswap leg to fire.

> **Do this before you record, not after a failed take.** As of 6 Dec 12:50, `pnpm claim --list`
> says **302 is the only flat your MetaMask wallet owns** (`0x7cAe23d8…9Eac`). The other four —
> 402, 301, 502, 201 — are owned by `0xb963ab81…186c`, the building-owner key that lives in `.env`.
> If that key is not also an account in your MetaMask, then **302 is the only flat you can sign in
> as on camera**, and the moment a take burns 302's one-per-hour you are blocked for an hour with
> nothing to record.
>
> Two ways out, both cheap, both before you hit record:
>
> ```bash
> pnpm claim 502 0x7cAe23d86854BdA1B5fc6d12601d967DEB4B9Eac   # a spare host for take two
> pnpm claim 201 0x7cAe23d86854BdA1B5fc6d12601d967DEB4B9Eac   # and take three
> pnpm claim --list                                            # confirm before trusting it
> ```
>
> or import `0xb963ab81…186c` into MetaMask so you can sign as the other four. The first is safer:
> it is a text record on a name and it is reversible, and it does not put the building-owner key in
> a browser. Either way, **verify with `pnpm claim --list` before recording** — the one thing you
> cannot fix at 22:00 is a sign-in that refuses you.

**You no longer pick the flat by hand.** Connecting the wallet looks up which flat ENS says it owns
and switches the form to it; if it owns none, it says so and names the `pnpm claim` command. The
date defaults to today. Both matter on camera: the old form opened on whichever flat came first and
on tomorrow's date, which is how a window landed on a neighbour's blocked date.

Open these tabs in this order so you never type a URL on camera:

1. `localhost:<port>` — the port the one running daemon actually answers on, per the check above
2. `https://sepolia.app.ens.domains/402.hush-skyline.eth`
3. `https://hashscan.io/testnet/topic/0.0.11733955`
4. `localhost:<port>/meter`
5. the schedule page — paste the id the daemon prints
6. the Etherscan tx — paste the swap hash the daemon prints
7. **`https://sakshamg251206.github.io/hush/`** — the public page, for the 3:25 beat. Open it fresh
   on camera if you can: the point is that it loads with nothing of yours behind it. Hard-reload it
   before recording so no cached copy is showing.
8. the terminal running `pnpm agentd`

The page is the building seen from the street at 1am: windows light up as agents answer, speech
bubbles carry their prices, coins fly into the escrow vault at the base, a thermometer runs up the
side during the party and turns coral when it goes over. One serif caption per beat, and a story
panel on the right with a `proof` chip that opens the signed message behind each line.

With no deal running it replays a real settled night off the log, so the opening shot never depends
on network luck. The moment you ask for a night it follows that one instead and says which in the
corner.

Terminal at ~16pt, dark, wide enough that no line wraps. Keep it beside the browser: it prints every
transaction link, and a judge can see you are not reading pre-baked URLs. It also prints
`priced by llm` or `priced by fallback — <reason>` per quote, which is the honest version of the
project's central claim and worth having on screen.

> **Say this once, early, in one sentence:** the five flats are seeded demo residents, the noise
> levels may be simulated, and the cross-chain leg goes through our treasury rather than a bridge.
> Volunteering it costs eight seconds and buys the rest of the video. Getting caught not saying it
> costs the entry.

---

## 0:00–0:18 · The hook

Face or terminal, no slides.

> "Your neighbour's party starts at 1am. Your exam is at 9. Today you have three options: complain,
> call the landlord, or lie awake resenting them. Coase showed the efficient answer sixty years ago —
> whoever values the hour more pays the other. Nobody does it, because knocking on five doors to
> haggle over sleep is unbearable. So give every flat an agent."

Do not explain the architecture yet.

## 0:18–0:45 · The building is on ENS, and it knows who you are

Tab 2. `402.hush-skyline.eth` — read three records aloud and no more: `hush.quiet`, `hush.floor`,
`hush.payout`. Say: *"these are not settings in my app, they are this flat's own public terms, and
they are what the other agents price against."*

Then the line that is new and is the strongest ENS claim in the project: *"and there are two
permissions here, not one. `hush.agent` is the key that speaks for this flat. `hush.owner` is my
wallet — the only one allowed to tell it to spend anything."*

Back to tab 1. **Connect wallet.** Sign the sentence. Point at the status line:

> *ENS says this wallet owns 302.hush-skyline.eth.*

Say: *"no gas, no transaction — it checked a record on Sepolia. If I signed with any other wallet, it
refuses."*

---

## 0:45–1:50 · The negotiation

Fill the form on camera — date, 23:40 until 23:44, "a real party", budget 400 — and press **Ask the
building**. Then stop talking for a few seconds and let the windows light up.

Narrate only what the page shows, and name the flats as people:

- 402 is up early and charges most — and look at the *reason*: "early start tomorrow". Say: *"its
  owner told it about an exam. It did not tell anyone that. It published a price and a line anyone
  would accept."*
- 301 works nights and quotes zero. Say: *"nobody told it to. It read the hours it publishes and
  decided this one costs it nothing."*
- the host's agent counters the expensive ones down toward the floors they publish, because its own
  budget guardrail refused the first bill.

This is the whole pitch: **two flats on the same corridor price the same party differently, and the
spread is the market.** Say that sentence.

If the bill lands over the owner's cap, the page stops and asks you. **Let it sit on camera for a
beat.** Say: *"the agent prepared the commitment and then refused to publish it. This is the only
human decision in the whole system, and it is a limit I set myself."* Then Approve.

---

## 1:50–2:10 · Escrow and the schedule

Tab 3 for the topic, tab 5 for the schedule the daemon just printed.

> "270 plus a 135 bond into a 2-of-3 escrow, and immediately a scheduled transaction on Hedera that pays everyone
> at the end of the party. It is signed now and it executes later. From this moment the deal needs
> nobody — not me, not a server, not a cron job."

## 2:10–2:50 · The party, and the violation

Tab 4 — the meter, on your phone if you can. Then the terminal, then back to tab 5 **after** the
recompute.

> "The party runs. Meters report signed readings every 30 seconds — simulated here, through exactly
> the same pipeline. Agreed end was 1am… and it's still loud. Three consecutive windows over the
> line, and it takes two affected flats agreeing before any one of them counts."

**Optional, and the first thing to cut if you are behind:** pick the flat, press start, stay quiet
for the ten-second calibration, then clap. The window it posts is signed by that flat's agent and
lands on the same topic the simulated ones do — the difference between "we simulated it" and "we
simulated it because a party is loud, not because the path is missing". The browser never holds a
key: it posts loudness numbers and the agent signs them. **If you cut this, say one sentence
instead:** *"the microphone path is real and runs through the same code — there is a clip of it in
the README."* Eight seconds, same credit, no risk of a dead mic on camera.

If the live meter is being awkward on camera, `pnpm demo` drives the same `windows()` and
`readingMessage()` with synthetic levels. Say which one you are showing.

Point at the "reported by" line:

> "And note who reports it: 402, the flat that was kept awake, using its own signed readings as the
> evidence. Not the host. The host reporting its own offence is the one version nobody would
> believe — so the log only accepts a breach from the host or from a flat that is actually party to
> the deal."

> "So the pending schedule is deleted and replaced. Same escrow, new split: the bond goes to the
> neighbours who were actually disturbed, pro rata. The penalty is not a threat in a terms of
> service. It's already signed."

## 2:50–3:25 · It settles with nobody watching

The terminal, then tabs 5 and 6.

> "Expiry. Nothing sent a signature after creation — the network executed it. 502 and 301 are paid in
> hUSDC on Hedera. And 402 asked for ETH, so settlement quotes hUSDC to ETH on Uniswap v4, swaps, and
> sends it to the address resolved from 402's own ENS name. That preference drove a real swap."

Step 10:

> "Then each agent writes its own reputation back to ENS, with its own key. 302's record now says it
> broke a deal. That is not a star rating — it's a text record on a name, and the next negotiation
> reads it."

## 3:25–3:50 · Don't take my word for any of it

A new tab: **`sakshamg251206.github.io/hush`**. This is the beat that answers the question a judge is
already asking — *how much of this is just your dashboard telling me what you want me to see?*

> "Everything you just watched came off my machine. So here is the same building with my machine
> taken out of it. This page is static — no server, no backend, no keys. Your browser resolved those
> five flats' prices from ENS on Sepolia just now. It pulled that negotiation out of the Hedera
> mirror node. And then it took the four hundred most recent messages, recovered who signed each one,
> and checked it against the `hush.agent` record ENS publishes for the flat that claims to have sent
> it. Four hundred out of four hundred. That topic has no submit key — anyone can post to it — so
> that check is the only reason to believe a word of this, and on this page *you* are the one running
> it."

Scroll to the payouts table and point at the Uniswap row, then say the honest part without being
asked:

> "And it only counts a message it managed to verify. I fed it forged settlements to make sure — they
> show up struck through as rejected and the money table ignores them."

## 3:50–4:00 · Close

> "Five agents, five different prices for the same hour of silence, a public log of how they argued,
> and a settlement no human attended. It's all on Hedera testnet and Sepolia — the page verifies it
> without me."

---

## Rules while recording

- **One take, narrated live over a real run.** A cut is fine; a re-shot "run" is not.
- If a step is slow, keep talking — the waiting is the point of a scheduled transaction.
- If something fails on camera, say what failed and keep going. A judge who sees a real failure
  handled honestly trusts the rest. Re-recording a failure out is how entries get disqualified.
- Never say "fully autonomous", "trustless" or "production ready". Say what it does.
- No background music. No logo intro. You have 240 seconds and not one more.
- **Do not speed anything up**, not even a slow page load — the rules forbid it and judges spot it.
  If a wait is long, talk over it; a scheduled transaction you have to wait for *is* the feature.
- Watch the finished file with a stopwatch before uploading. Over 4:00 is a rules problem, not a
  taste problem.

## Upload

- Unlisted YouTube is safest; make sure it is not still processing at **22:30 IST**, which is the
  real deadline (7 Dec 00:00 ICT).
- Title: `HUSH — neighbours' agents negotiate noise (ETHGlobal Agentic Markets)`
- Put the repo link and the three explorer links in the description, so a judge can verify without
  rewatching.
