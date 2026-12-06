# HUSH — neighbours' agents negotiate noise

ETHGlobal **Agentic Markets** (Dec 3–10, 2026) · Solo build · Tracks: **Hedera**, **ENS**, **Uniswap**

> One line for judges: *Coase showed neighbours could settle noise by paying each other. Nobody does it because asking is awkward. HUSH gives every flat an agent that prices its own peace and quiet, negotiates, escrows, measures and settles — automatically.*

---

## 0. Rules for Claude Code (read first)

1. **Never invent contract addresses, chain IDs, SDK method names or ENS/Uniswap/Hedera APIs.** Before writing code that touches a protocol, open its current docs (links in §11) and copy addresses from there. If a doc contradicts this file, the doc wins — update this file and tell me.
2. **Testnets only.** Hedera testnet, Ethereum Sepolia. No mainnet keys anywhere. Keys live in `.env` (gitignored); commit `.env.example` only.
3. **Every money action goes through the guardrail layer** (§6). An LLM never signs a transaction directly.
4. **Build the demo path first** (§9). Anything not on the demo path is a stretch goal.
5. After each milestone: run it end to end, commit, and update the checklist in §10.
6. TypeScript everywhere, strict mode. pnpm workspaces. Node 20+.

---

## 1. The product

### 1.1 Problem
In apartments, PGs and hostels, noise conflicts are settled by complaints, landlords, police or silent resentment. The efficient answer — the person making noise compensates the people bothered, or the people bothered pay for quiet — never happens because negotiating with five neighbours is awkward and slow, and nobody trusts the other side to pay or keep their word.

### 1.2 Solution
Every flat has an **agent** with:
- an **ENS name** (`402.skyline.eth`) whose text records hold its owner's noise preferences;
- a **budget and limits** set by the owner;
- the ability to **quote, counter, accept, decline** noise requests from other flats' agents;
- a **phone-based noise meter** that reports readings during agreed events.

Flow: a host asks for a noise window → neighbours' agents price it from their owners' situations → host's agent accepts / reschedules / shortens → money is escrowed on Hedera → noise is measured → settlement is automatic, with penalties if the host breaks the deal.

Reverse flow (stretch): a flat pays a neighbour to **pause** noise (renovation drilling during exam week).

### 1.3 What makes it an *agentic market*
- Prices are not fixed. Each agent prices **its owner's** cost of noise from context (exam tomorrow, early flight, baby, works night shift, doesn't care).
- Agents negotiate in rounds over a public message bus (HCS).
- Settlement and enforcement are autonomous; humans only set limits and press "approve" above their cap.

---

## 2. Track fit (map every feature to a judging requirement)

> **TODO before coding:** open https://ethglobal.com/events/agenticmarkets/prizes and paste each track's exact title, amount and requirement list into `docs/TRACKS.md`. Known so far (from another team's README, unverified): Hedera "Smartest DeFi Agent" $7,000 (Hedera pool is $15,000 total — find the other Hedera tracks, one may fit HUSH better than "DeFi"), ENS "Best Integration of AI Agents with ENSv2" $5,000, Uniswap "Build with Uniswap" $3,000 (may require a `FEEDBACK.md`).

| Sponsor | What HUSH does with it | Why it's not bolted on |
|---|---|---|
| **Hedera** | HCS topic per building = agents' negotiation bus + tamper-proof noise log. HTS testnet stablecoin for payments. Escrow account + **Scheduled Transactions** (`waitForExpiry`) settle automatically at event end; schedule is deleted and recreated if a violation changes the split. Mirror Node for reading everything back. | Hedera is the coordination, evidence and settlement layer. Without it there is no trust between neighbours. |
| **ENS** | Building = `skyline.eth` (or a subname under a HUSH parent). Each flat = subname. Text records = the agent's public profile (quiet hours, price floor, do-not-disturb dates, payout preference, agent endpoint, reputation). The flat's **agent key** is delegated permission to edit its own records. Agents **discover each other** by resolving the building's subnames. | ENS is the identity, discovery and preference layer for the agents. Remove it and agents can't find or understand each other. |
| **Uniswap** | Neighbours choose their payout token in an ENS record (`hush.payout`). Settlement swaps through **Uniswap v4 on Sepolia** (v3 acceptable if v4 is impractical) so a neighbour paid in USDC can receive ETH or another token. | Real swap on the settlement path, driven by the recipient's ENS preference. |

---

## 3. Architecture

```
┌──────────────────────── apps/web (Next.js PWA) ────────────────────────┐
│ Flat dashboard · "Request noise window" · live negotiation feed ·       │
│ approve-above-cap prompt · noise meter (Web Audio) · settlement view    │
└───────────────┬───────────────────────────────────────────┬────────────┘
                │ REST/WebSocket                            │ signed readings
┌───────────────▼────────────── apps/agentd (Node) ─────────▼────────────┐
│ One process hosts N flat agents for the demo (each with its own keys).  │
│  ├─ brain/      LLM pricing + negotiation (Claude API)                  │
│  ├─ guardrails/ deterministic limits — the ONLY path to signing          │
│  ├─ bus/        HCS publish/subscribe (Mirror Node)                      │
│  ├─ settle/     escrow, scheduled payouts, violation recompute           │
│  └─ meter/      reading ingestion, violation detection                  │
└──────┬──────────────────────┬────────────────────────┬─────────────────┘
       │                      │                        │
┌──────▼──────┐      ┌────────▼────────┐      ┌────────▼────────┐
│ packages/   │      │ packages/ens    │      │ packages/uniswap│
│ hedera      │      │ Sepolia: names, │      │ Sepolia: quote, │
│ HCS/HTS/    │      │ records,        │      │ swap, payout    │
│ Schedule    │      │ delegation      │      │                 │
└─────────────┘      └─────────────────┘      └─────────────────┘
packages/protocol  — zod schemas for every bus message + shared types
```

### 3.1 Repo layout
```
hush/
  CLAUDE.md
  README.md                 # judge-facing; written on day 6
  FEEDBACK.md               # Uniswap feedback (if required)
  docs/TRACKS.md            # exact prize requirements + where each is met
  .env.example
  apps/web/
  apps/agentd/
  packages/protocol/
  packages/hedera/
  packages/ens/
  packages/uniswap/
  scripts/
    setup-hedera.ts         # accounts, HTS token, HCS topic, escrow account
    setup-ens.ts            # building name, flat subnames, records, delegation
    setup-uniswap.ts        # verify/seed a Sepolia pool for the payout pair
    demo-seed.ts            # 5 flats with personas
    demo-run.ts             # scripted demo for the video
```

### 3.2 Chains
- **Hedera testnet** — negotiation bus, escrow, settlement, evidence.
- **Ethereum Sepolia** — ENS names/records; Uniswap payout swaps.
- **Bridge between them (hackathon simplification, disclose in README):** the HUSH settlement treasury holds testnet USDC on both sides. When a Hedera payout is owed to a neighbour whose `hush.payout` asks for a Sepolia token, the Hedera amount goes to the treasury and the treasury pays the neighbour on Sepolia via a Uniswap swap. Log both legs, linked by `dealId`, in HCS.

---

## 4. Data model

### 4.1 ENS records (per flat, e.g. `402.skyline.eth`)
Use namespaced keys. Values are strings; JSON where noted.

| Key | Example | Meaning |
|---|---|---|
| `hush.agent` | `0xAgentAddr` | Agent's EVM address (delegated record editor) |
| `hush.hedera` | `0.0.123456` | Flat's Hedera account for payouts |
| `hush.quiet` | `{"weekday":"22:30-07:00","weekend":"00:30-09:00"}` | Default quiet hours |
| `hush.floor` | `150` | Minimum price per hour of noise during quiet hours (USDC) |
| `hush.ceiling` | `800` | Price above which the agent asks its owner |
| `hush.dnd` | `["2026-12-07","2026-12-08"]` | Dates the owner won't sell at all (agent may still quote a very high price only if owner allows) |
| `hush.payout` | `{"chain":"sepolia","token":"ETH"}` or `{"chain":"hedera","token":"USDC"}` | Payout preference — drives Uniswap |
| `hush.endpoint` | `hcs://0.0.789/402` | Where to reach this agent |
| `hush.rep` | `{"deals":7,"kept":7,"violations":0}` | Updated by the agent after each settlement |
| `hush.owner` | `0xOwnerWallet` | **Optional.** The wallet that may *instruct* this agent — ask for a night, approve a held deal. Distinct from `hush.agent`, which may *speak* for the flat. A flat without one cannot be hosted from; there is no fallback to network position. Written by `pnpm claim <flat> <wallet>` with the building owner's key, so an agent cannot appoint its own owner |
| `description`, `avatar` | — | Standard records for a human-friendly profile |

Building name records (live: **`hush-skyline.eth`**): `hush.topic` (HCS topic ID), `hush.rules` (building defaults: max dB, hard curfew), `hush.flats` = comma-separated **bare labels**, e.g. `"402,302,301,502,201"`, validated as ENS labels on read so a tampered record cannot point an agent outside the building.

**Delegation (decided — see `docs/DECISIONS.md` §1c):** ENSv2 has no `setApprovalForAll` for records. Each flat gets its **own Permissioned Resolver proxy** (deployed via VerifiableFactory), and the agent address is granted write access with `grantSetterRoles(abiEncode(setText('0x','hush.rep','')), agentAddr)`, or `grantRootRoles(ROLE_SET_TEXT = 1<<4, agentAddr)` for all records. `grantRoles()` always reverts. The demo must show the agent updating `hush.rep` with its own key.

**Flat subnames (decided — `docs/DECISIONS.md` §1d):** subnames are **resolver records** (ENSIP-10 wildcard) under one registered building name, not tokenised subnames. Record setters take a DNS-encoded name (`toHex(packetToBytes(normalize(name)))`), not a namehash; batch with `multicall(bytes[])`.

### 4.2 Bus messages (HCS topic per building) — `packages/protocol`
All messages: `{ v:1, type, dealId, from, to?, ts, body, sig }`. `from` is an ENS name; `sig` is the agent's EVM signature over the canonical JSON (verify against `hush.agent`). Reject unsigned or mismatched messages. **Anti-replay:** `to` is required on the directed types (`QUOTE`/`COUNTER`/`ACCEPT`/`DECLINE`) and `verify(raw, agent, { as })` rejects one addressed to anybody but `as`; `verify` rejects any `ts` more than 5 minutes from the **consensus timestamp** of the message that carried it — not the local clock, or §4.3's replay-from-sequence-1 rebuild would reject all history; a replayed old message still arrives with a fresh consensus time and is still dropped; and `bus/` drops a message whose `messageId()` (keccak of the signed content, **not** of the malleable `sig` bytes) it has already stored (HCS is public and append-only, so a valid old message can always be re-submitted).

| type | from → to | body |
|---|---|---|
| `REQUEST` | host → all | `{start, end, maxDb, kind:"party"|"renovation"|"music", budget?}` |
| `QUOTE` | neighbour → host | `{price, currency:"USDC", conditions?:{endBy?, maxDb?}, reason}` (`reason` is a short human-readable line, no private details) |
| `COUNTER` | host → neighbour | `{price?, start?, end?, maxDb?}` |
| `ACCEPT` / `DECLINE` | either | `{price, terms}` / `{reason}` |
| `ESCROWED` | settlement → all | `{escrowAccount, amount, bond, scheduleId}` |
| `READING` | neighbour meter → all | `{windowStart, windowEnd, avgDb, maxDb, n, hash}` |
| `VIOLATION` | settlement → all | `{rule, evidence:[readingIds], penalty}` |
| `SETTLED` | settlement → all | `{payouts:[{to, amount, chain, token, tx}], refund}` |

Max 4 negotiation rounds per neighbour, then auto-decline. Deal is **on** only if every affected flat has ACCEPTed (or the host drops flats from the request — then they're not covered and the deal is narrowed to the flats that accepted; UI must make that clear).

### 4.3 Local state
SQLite (better-sqlite3) in `agentd`: deals, messages, readings, schedules. HCS is the source of truth; SQLite is a cache rebuilt from the Mirror Node.

---

## 5. Agent brain (LLM)

- Model: Claude via Anthropic API (`ANTHROPIC_API_KEY`). Keep prompts in `apps/agentd/brain/prompts/`.
- **Inputs to a neighbour agent's pricing call:** the REQUEST, the flat's ENS records, a private owner context string from local config (e.g. "exam Sunday 9am", "works nights", "doesn't mind music") — **never** published, and the building rules.
- **Output:** strict JSON validated by zod: `{action:"QUOTE"|"DECLINE", price, conditions, reason}`. On invalid output, retry once, then fall back to a deterministic formula (§5.1).
- **Host agent:** given all quotes + host budget, chooses: accept all, counter specific flats, shorten window, move date, or cancel. Same JSON discipline.
- Reasons must be shareable ("early start tomorrow") and must not leak owner context verbatim — test this.

### 5.1 Deterministic fallback price
`price = hoursInQuietTime × floor × dbFactor × dndFactor`, where `dbFactor = 1 + max(0, maxDb − ruleDb)/10`, `dndFactor = 3` if date in `dnd` and owner allows quotes on DND, else DECLINE. Clamp to `[floor, ceiling]`.

---

## 6. Guardrails (deterministic, no LLM)

`apps/agentd/guardrails/` is the only module that can call signing functions. Each check returns allow / deny / needs-human.

- Host: total commitment ≤ host budget; above `ceiling`-equivalent host cap → needs-human (UI approve).
- Neighbour: never accept below `floor`; above own `ceiling` is fine (it's income) but counters must stay ≥ floor.
- Settlement: payouts sum exactly to escrow minus refund; no payout to an address not resolved from ENS at settlement time; one settlement per `dealId`.
- Rate limits: ≤ 1 REQUEST per host per hour; ≤ 4 rounds per pair.
- Every allow/deny decision is written to HCS with the rule name.

Unit-test every rule (vitest).

---

## 7. Hedera design

Use `@hashgraph/sdk` (and Hedera Agent Kit only where it genuinely saves time). Check §11 docs for current method names.

1. **Setup script:** create (testnet) operator, HUSH treasury, one account per demo flat; create an HTS fungible token `hUSDC` (6 decimals) and associate/airdrop to flats; create one HCS topic per building (submit key = none so any agent can post, but all messages are signature-checked by readers).
2. **Escrow:** on all-ACCEPT, host agent transfers `sum(prices) + bond` (bond default = 50% of sum) to a per-deal escrow account. Escrow account key = threshold key (2-of-3: host, HUSH settlement, building admin) — document this as the trust model.
3. **Scheduled settlement:** immediately create a `ScheduleCreateTransaction` wrapping the default payout transfer (prices → neighbours, bond → host), with `waitForExpiry = true`, expiration = event end + grace (demo: 2 minutes; real: 30 min), admin key = settlement key. Collect required signatures up front so it executes at expiry without anyone online. Post `ESCROWED` with the `scheduleId`.
4. **Violation:** if §8 detects a violation before expiry, `ScheduleDeleteTransaction` the default schedule and create a new one with the penalty split (bond → affected neighbours pro rata). Post `VIOLATION` with evidence reading IDs.
5. **Payout routing:** any payout whose recipient's `hush.payout.chain == "sepolia"` goes to the treasury on Hedera instead, and `settle/` triggers the Uniswap leg (§9.3). Post `SETTLED` with both tx IDs.
6. Show HashScan links for every transaction in the UI.

> **VERIFIED (2026-12-04):** HIP-423 long-term scheduled transactions shipped in consensus node v0.57; max expiry window 62 days (5356800 s). Always `setAdminKey` or §7.4's delete+recreate is impossible (`SCHEDULE_IS_IMMUTABLE`). The docs don't enumerate which keys a scheduled HTS transfer needs, so `setup-hedera.ts` ends with a live smoke test (90-second `waitForExpiry` transfer, asserted via Mirror Node). See `docs/DECISIONS.md` §3.

---

## 8. Noise measurement

- `apps/web` meter page uses Web Audio (`getUserMedia` → `AnalyserNode`) to compute RMS → dBFS every second; **calibrate** with a 10-second quiet baseline and display "dB above baseline". Be honest in the README: phone mics give relative, not certified, levels.
- Aggregate into 30-second windows: avg, max, sample count. Hash the raw window; sign with the flat agent key; post `READING` to HCS.
- **Violation rule (demo):** after agreed `end`, or above agreed `maxDb`, for ≥ 3 consecutive windows reported by ≥ 1 affected flat (≥ 2 if available) → violation.
- **Demo mode:** a "simulate party" slider that feeds synthetic levels, so the video doesn't depend on actual noise. Keep the real mic path working too and show it briefly.

---

## 9. Sepolia side

### 9.1 ENS (`packages/ens`, viem)
- Register or use a Sepolia `.eth` name for the building; create flat subnames; set records from §4.1; approve each agent address as a record delegate.
- `resolveFlat(name)`, `listFlats(building)`, `setRep(name, rep)` (signed by the **agent** key, not the owner).
- **ENSv2: DECIDED (2026-12-04) — ENSv2 on Sepolia.** v1's Sepolia contracts are marked "no longer in use". Addresses, registration flow (commit-reveal, fee paid in MockUSDC) and the role-grant delegation model are in `docs/DECISIONS.md` §1. No NameWrapper, no PublicResolver v1.

### 9.2 Discovery
Host agent finds neighbours only via ENS: building record `hush.flats` (or subname enumeration) → each flat's `hush.endpoint`, `hush.agent`, preferences. No hardcoded neighbour list outside `demo-seed.ts`.

### 9.3 Uniswap (`packages/uniswap`, viem + Uniswap SDKs)
- Treasury holds Sepolia USDC (or a test stablecoin). For each Sepolia payout: quote USDC → target token, apply max slippage 1%, swap, transfer to the recipient address resolved from ENS (or swap with recipient = neighbour directly if the router supports it).
- **DECIDED (2026-12-04) — Uniswap v4 on Sepolia; v3 isn't deployed there at all.** Addresses in `docs/DECISIONS.md` §2. `setup-uniswap.ts` deploys our own `hUSDC` ERC20, initialises a hookless hUSDC/ETH v4 pool on PoolManager, seeds liquidity via PositionManager, and asserts liquidity via StateView before each demo run. Swaps via Universal Router + Permit2.
- Log quote, tx hash and amounts to HCS (`SETTLED`).
- Write `FEEDBACK.md` as you go (what was confusing in the docs/SDK) if the track asks for it.

---

## 10. Build plan & checklist

**DEADLINE = Sat 6 Dec 2026, 10:00 IST.** Set 05:00 IST Dec 6 as the hard freeze: nothing new after
that, only the video and the submission form. The original Dec-10 six-day plan below is void; what
follows replaces it.

### Where we actually are (05:00-ish Dec 5)

Days 1, 2 and 4 of the old plan are **done and verified on chain** — see `docs/DECISIONS.md`:
protocol + schemas + sign/verify, Hedera (HCS bus, hUSDC, threshold escrow, a scheduled settlement
that executed unattended), ENSv2 (`hush-skyline.eth`, 5 flats, agent-key record writes), Uniswap v4
(our own pool, a live payout swap to an ENS-resolved address). 98 tests, typecheck clean, pushed.

**The product does not exist yet.** Everything above is plumbing that works. What remains is the part
judges actually see.

### Status at 19:00 IST Dec 5 — the product exists

`pnpm agentd` is HUSH: five agents on the live topic, serving the page that drives them, in one
process. A person connects the wallet that ENS says owns their flat, asks for a night, and the
agents negotiate it, hold the money and schedule the payout. Proven on the live testnets tonight
(`docs/DECISIONS.md` §8). 290 tests, typecheck clean.

- [x] **Real party creation** — `daemon.request()` publishes a signed REQUEST; the agents answer it
      because it arrived. No "start the demo" branch anywhere.
- [x] **Real authorisation** — `hush.owner`, a new ENS record: the wallet that may *instruct* a
      flat, distinct from `hush.agent`, which may *speak* for it. `personal_sign`, no gas, no key in
      the browser, checked against Sepolia at sign-in.
- [x] **Real approval** — `/api/approve` releases exactly the intents the guardrail held; declining
      moves nothing. The agent cannot approve its own request: the authorising key is the owner's
      wallet and is not on this machine.
- [x] **The budget typed into the form binds** — `min(config.budget, REQUEST.budget)`, read off the
      host's own REQUEST so a restart computes the same limit.
- [x] **§6's rate limit is live** — one night per flat per hour, counted off the topic.
- [x] **The deal tail is in the daemon** — READING → VIOLATION (by the kept-awake neighbour, from
      its own evidence) → re-split (host, after re-deriving the verdict) → Uniswap leg → SETTLED →
      each agent's own `hush.rep`. This existed only in `demo-run.ts` before.
- [x] **The agents actually think** — the Anthropic account has no credit and `/v1/models` did not
      care, so every price in every earlier run came from the §5.1 formula while `check-env` said the
      key worked. Both now probe a real completion; the Groq key already in `.env` works.
- [x] **The tail has fired on the live path** (6 Dec, 02:03 IST — `docs/DECISIONS.md` §9). Deal
      `hush-1796502437673`: a wallet asked for a night, 402 quoted 510 and was countered to its 150
      floor, 315 hUSDC was escrowed, two meters reported 97 dB against 70, 302 published the
      violation, the schedule was deleted and replaced with the bond re-split, it executed at expiry
      with nobody online, and 225 hUSDC became ETH on Uniswap v4 for the flat whose ENS record asked
      for it. Finding it took three attempts and turned up four real bugs (§9a–9d), all fixed and
      tested. 402's own reputation write, which §9c was blocking, landed on a second live night at
      04:34 — deal `hush-1796509657781`, a kept deal: escrow `0.0.11752712`, schedule `0.0.11752714`
      executed unattended, the Uniswap leg fired, and all three party flats wrote their own
      `hush.rep`. Nothing is owed on the deal path now.
- [x] **UI rebuilt as an app (6 Dec).** Splash → wallet sign-in gate (or guest) → tabbed sections:
      Overview, Ask for a night, Live night, Flats·ENS, Escrow·Hedera, Payouts·Uniswap, Noise meter,
      Proof log, Prize tracks. `apps/web/{index.html,app.css,app.js}`, still no build step. Session
      survives a reload (`/api/me`), `/api/signout` added. `pnpm web:preview` serves it on sample
      data copied from §9's two live nights, labelled as such on every screen. Driven headless,
      sign-in included, desktop and phone widths.
- [ ] **The UI is unverified by a human in a browser.** Driven end to end over the DevTools Protocol
      — sign-in, the form, the meter's microphone path — but nobody has clicked it.
- [ ] **Record the video and submit.** Still the only unrecoverable item.
- [ ] **Uniswap Developer Feedback Form** — `FEEDBACK.md` exists, the form is separate and unticked.

### Earlier status at 03:30 IST Dec 5 — 1 through 4 are done

- [x] **1. `demo-run.ts`** — passes end to end on the live testnets, three runs in a row, every
      transaction linked. Fixing it found two real bugs: ENS `hush.floor` is whole USDC while every
      money path is minor units, and a party window derived from wall-clock now falls outside every
      flat's quiet hours so all five agents correctly quote zero.
- [x] **2. `settle/`** — escrow, scheduled payout, and `ScheduleDeleteTransaction` before expiry
      followed by a replacement schedule with the bond redistributed pro rata. The one unproven
      Hedera behaviour; it works, so no design change.
- [x] **3. Web UI** — `apps/web`, `node:http` + one static page, no framework and no build step. It
      owns no state: it replays the building topic from HCS on boot (§4.3) and polls after, so it can
      show a deal it never saw happen. Two defects found and fixed after committing it: it was serving
      an empty `:memory:` cache, and it built the feed with `innerHTML` from a `from` field that
      arrives off a topic with no submit key.
- [x] **4a. README** — judge-facing, with a "what we are not claiming" section.
- [x] **4b. `docs/VIDEO.md`** — shot list, narration, tab order, and the disclosures to volunteer.
- [ ] **4c. Record the video and submit.** The only thing left that cannot be recovered. Nothing
      new after 05:00.
- [x] **5. `docs/TRACKS.md`** — written from our side (requirement → what we do → on-chain evidence).
      The verbatim prize text is still missing: the prizes page 403s every non-browser client, so
      three `TODO(prize text)` blocks need a logged-in browser.

**Audited end to end on Dec 5** (`docs/DECISIONS.md` §6). Seven of the findings were things the
README claimed and the live path did not do — the host's negotiation plan was computed and then
discarded, so no COUNTER had ever been published; `hostCommitment` was published but never enforced;
`settle.checkRecipients` was never called, and switching it on revealed that every flat's
`hush.hedera` record said `0.0.0` because the two setup scripts disagreed about a variable name.
All fixed and re-proven on chain. `scripts/` and `apps/web/` were also outside `tsc -b` entirely,
which is why the submission script's type errors had always been found by running it.

**Still owed by me, not by the code:** add Anthropic credit. Every price in all three runs came from
the §5.1 deterministic fallback because the account has no balance. The demo prints the source of
each decision and warns when none came from the API, so this is visible rather than hidden — but the
"agents price their owner's situation" claim is much weaker when a formula did it.

### Original priority order — kept for the record

1. **`demo-run.ts` end to end, headless.** REQUEST → quotes → counter → accept → escrow → scheduled
   settlement → simulated violation → recompute → payout (one leg via Uniswap) → `hush.rep` updated.
   All on the live topic, all with explorer links. **This is the submission.** A working script plus
   explorer links is a defensible entry; a pretty UI with no settlement is not.
2. **`apps/agentd` settle/** — escrow, schedule, delete-and-recreate on violation. The only Hedera
   behaviour still unproven (`ScheduleDeleteTransaction` before expiry); prove it early, it is the
   one thing that could force a design change.
3. **Thin web UI** — negotiation feed + settlement view + the meter's "simulate party" slider,
   reading from the store. One page, no auth, no polish. Enough that the video shows a product.
4. **README + 4-minute video + ETHGlobal submission.** Non-negotiable: an unsubmitted project scores
   zero. Reserve the last 3 hours for this and do not spend them coding.
5. `docs/TRACKS.md` — fill from the prize page; needs the ETHGlobal login.

### Cuts, decided now rather than at 04:00

- ~~**No real microphone path.**~~ **Un-cut on Dec 5.** `apps/web/meter.html` is §8's Web Audio
  capture: `getUserMedia` → `AnalyserNode` → RMS → dBFS, a 10-second quiet baseline, "dB above
  baseline". It POSTs its per-second samples to `/api/samples`, which runs them through the *same*
  `windows()` and `readingMessage()` the demo uses and signs them with the flat's agent key — the
  browser never holds a key. Proven on the live topic (seq 351, 352 from `402.hush-skyline.eth`).
  The demo still uses simulated levels so the video needs no actual party; the violation rule cannot
  tell the two apart, which is the point.
- **No reverse flow, no recurring deals, no reputation-weighted quotes, no multi-building.** All
  stretch; all out.
- ~~**No approve-above-cap UI.**~~ **Un-cut on Dec 5 evening.** The guardrail's `needs-human` now
  stops the deal, persists the prepared intents, and the page asks the owner — who approves or
  refuses with the wallet ENS names in `hush.owner`. Approving publishes exactly what was held, not
  a fresh decision computed from whatever the world looks like by then. `demo-run.ts` still
  auto-approves with a printed line, because it is a script with nobody to ask.
- **One building, five flats, one deal** in the demo. Narrowing the story is not a weakness.
- The 0.02 ETH stranded in the abandoned 0.30% pool stays stranded.

**Stretch (only if all of the above is done):** reverse flow (pay for quiet); recurring deals ("band practice every Tuesday"); reputation-weighted quotes; multiple buildings.

---

## 11. Docs to read before touching each piece

- Hedera SDK & services: https://docs.hedera.com (HCS, HTS, Schedule Service / long-term scheduled transactions, Mirror Node REST, threshold keys)
- Hedera Agent Kit: https://github.com/hashgraph/hedera-agent-kit
- HashScan (testnet explorer): https://hashscan.io/testnet
- ENS docs (ENSv2, subnames, resolvers, delegation): https://docs.ens.domains
- Uniswap docs (v4 deployments incl. Sepolia, SDKs): https://docs.uniswap.org
- viem: https://viem.sh
- Prize page: https://ethglobal.com/events/agenticmarkets/prizes

---

## 12. Demo script (video, < 5 min)

1. **Hook (20s):** "Your neighbour's party is at 1 am. Your exam is at 9. Today you complain. With HUSH, their agent already paid you — or the party ended at midnight."
2. **The building (30s):** `skyline.eth` and five flats on the ENS app; show `402.skyline.eth`'s records (quiet hours, floor, payout = ETH).
3. **Request (60s):** Flat 302 asks for Sat 22:00–01:00. Live feed: 402 (exam) quotes ₹/USDC high with "end by midnight"; 301 quotes 0; 502 counters. Host agent shortens to 00:00 and accepts. Everything visible on HCS (HashScan).
4. **Escrow (30s):** escrow funded, scheduled settlement created — show the schedule on HashScan.
5. **Party & violation (60s):** meter running (simulated); level stays loud past 00:00 → VIOLATION posted with evidence; schedule replaced with penalty split.
6. **Settlement (45s):** schedule executes on its own; 402 receives ETH on Sepolia via Uniswap (show tx), others receive hUSDC on Hedera; agents update their `hush.rep` on ENS with their own keys.
7. **Close (15s):** "Agents with names, prices and a public log — a market for something every apartment fights about."

---

## 13. Trust assumptions to state openly in the README
- Phone-mic readings are relative and can be gamed (e.g. a neighbour making noise near their own phone). Mitigations shown: multiple meters, baseline calibration, signed readings, public log. Not solved: hardware attestation.
- The cross-chain payout leg relies on the HUSH treasury.
- Escrow uses a 2-of-3 threshold key including HUSH and a building admin.
- Owner context stays private on the agent host; only prices and shareable reasons are published.
- **All flats share one ENS resolver**, because a name has exactly one resolver and flats are wildcard records under the building name. Each agent's grant is narrowed to `setText(…, "hush.rep")`, so an agent can write *another* flat's reputation but cannot touch any price, quiet hour, payout address or agent key. Closing it means tokenised subnames (UserRegistry + per-flat resolver). See `docs/DECISIONS.md` §1.
- **hUSDC's price in the Uniswap pool is arbitrary** (1 ETH = 1,000,000 hUSDC) because hUSDC is our own faucet token. It keeps a thin test pool deep enough to fill a demo payout inside the 1% slippage bound.
