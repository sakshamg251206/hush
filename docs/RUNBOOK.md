# Runbook — proving the whole loop live, and recording it

Two things this file is for: the one run that has not happened yet, and the sequence to record.

---

## The rule that decides your evening

**A window must land inside a flat's published `hush.quiet` hours to cost anything.** Outside them
every agent correctly quotes zero, the deal is agreed for free, nothing is escrowed, and there is
nothing to settle or violate. That is right, and it looks exactly like a broken negotiation.

The hours are per flat, in the building's own time zone (`hush.rules.tz` = `Asia/Kolkata`), and
weekday/weekend differ. As published today:

| flat | weekday | weekend | floor | paid in |
|---|---|---|---|---|
| 402 | 22:00–07:00 | 23:00–08:00 | 150 | **ETH on Sepolia** ← drives Uniswap |
| 502 | 22:30–07:00 | 00:30–09:00 | 120 | hUSDC on Hedera |
| 302 | 23:00–07:00 | 01:00–09:00 | 60 | hUSDC on Hedera |
| 301 | 23:30–07:30 | 02:00–10:00 | 0 | hUSDC on Hedera |
| 201 | 08:00–16:00 | 08:00–16:00 | 200 | hUSDC on Hedera — night shift, sleeps in the day |

So:

- **Before 23:00** — nothing costs anything. Good for showing the *mechanism*, useless for money.
- **After 23:00** (weekend) — **402 charges**, and 402 is the flat whose ENS record asks for ETH. This
  is the window that exercises the Uniswap leg. Host from anybody except 402.
- **After 01:15** — 402, 502 and 302 all charge. Biggest bill, best negotiation, most counters.

`pnpm claim --list` prints the live records if you change any of this.

---

## The run that has not happened yet

The daemon's violation → re-split → Uniswap → `SETTLED` → `hush.rep` tail is written and unit-tested
but **has never fired on the live path**. Until it does, the honest sentence is "the swap is proven on
chain, by the script". This is how to fix that.

Do it after 23:00 IST. Budget 20 minutes.

```bash
# 1. One terminal. Watch this; it is the demo.
pnpm agentd
```

Check its first lines:

- `brain: https://api.groq.com/openai/v1 qwen/qwen3.8-27b` — if it says *deterministic fallback*,
  stop and fix that first; the agents are not thinking.
- `running 201…, 301…, 302…, 402…, 502…` — all five.

```bash
# 2. Another terminal. A four-minute party starting in two minutes, hosted by 502.
#    402 will charge, because 23:xx is inside its quiet hours.
HUSH_WEB_URL=http://localhost:4600 pnpm smoke:web 502 --ask --at=23:40 --mins=4
```

Or do it in the browser instead, which is what you will record: open `http://localhost:4600`,
**Connect wallet**, pick flat 502, set the window, **Ask the building**.

```bash
# 3. During the window, make noise. Either:
open http://localhost:4600/meter      # real microphone, pick 402, press record, be loud
```

The meter must run **inside** the agreed window and keep going **past** the end — the violation rule
needs three consecutive 30-second windows that are over the agreed dB or after the agreed end. So a
four-minute party needs the meter running for roughly six.

### What you should see, in order

| in the daemon log | meaning |
|---|---|
| `302.… → REQUEST (a person asked)` | your typing became a signed message |
| `402.… → QUOTE … (priced by llm)` ×4 | **if any says `priced by fallback — …` the reason is printed; read it** |
| `502.… → ACCEPT to …` | the host committed, at prices it chose |
| `escrow 0.0.…` + `schedule 0.0.…` | money held, payout scheduled before the party started |
| `402.… → VIOLATION` | the kept-awake neighbour reported it, from its own readings |
| `re-splitting …` + `penalty schedule 0.0.…` | the first schedule deleted, bond redistributed |
| `schedule … executed at …` | **nobody signed anything** — this is the autonomy claim |
| `quote … hUSDC → … wei` + `swapped on Uniswap v4` | the ENS-driven cross-chain leg |
| `402.… rep → {deals…}` | each agent writing its own reputation with its own key |

If it stops after `escrow`, the likely causes in order: the meter was not running inside the window;
fewer than three consecutive offending windows; or the schedule has not expired yet (it fires at the
agreed end plus `HUSH_GRACE_SECONDS`, default 300).

### Collect this for the submission

- the escrow account, both schedule ids, the Uniswap tx hash, and one `hush.rep` tx
- `https://hashscan.io/testnet/topic/0.0.11733955` — the whole negotiation
- paste them into README's "It is actually live" table, replacing tonight's escrow-only row

---

## Before you record

```bash
pnpm check-env        # must show a brain that answered a real completion
pnpm typecheck && pnpm test
pnpm claim --list     # every flat must show an owner, or you cannot sign in
```

Kill anything already on :4600 (`lsof -ti:4600`). One stale server there will make
`pnpm agentd` die with `EADDRINUSE` after printing every other boot line, which looks like a crash.

Rate limit: **one REQUEST per flat per hour**, counted off the topic. Rehearsing burns it. Rotate the
host flat between takes — 502, then 302, then 201 — or wait.

---

## Things to say out loud, because they are true and a judge will respect them

- The microphone gives **relative** dB above a calibrated baseline, not certified levels. A neighbour
  could make noise next to their own phone. Signed, public, multi-meter readings are the mitigation;
  hardware attestation is not solved.
- The cross-chain leg **trusts the HUSH treasury**. It is a hackathon simplification, not a bridge.
- Escrow is **2-of-3**: no single party can take the money, and any two can.
- All five flats **share one ENS resolver**, so an agent's `hush.rep` grant can write another flat's
  reputation — not any price, hour, payout address or agent key. The code declines to; the chain
  would allow it. Tokenised subnames are the documented fix.
- The five flats are **seeded demo residents**, not real users.
