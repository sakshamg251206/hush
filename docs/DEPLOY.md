# Deploying HUSH

Three ways to reach a running HUSH, in increasing order of permanence. Pick by
what you need it for; the first one needs nothing at all.

| | link lives | needs | interactive? |
|---|---|---|---|
| **GitHub Pages** (already live) | forever | nothing | no — reads chains, signs nothing |
| **`pnpm share`** | while your laptop runs it | `cloudflared` | yes, fully |
| **A container host** | forever | keys on a third party | yes, fully |

**[`https://sakshamg251206.github.io/hush/`](https://sakshamg251206.github.io/hush/)**
is permanent and needs no server, because it holds no keys: it resolves the flats
from ENS and verifies every message on the topic in the visitor's own browser.
Put *that* in a video description or a submission form. It cannot organise a
night, because doing so means signing, and signing means keys.

Everything below is for the daemon, which does hold keys.

---

## 1. `pnpm share` — a public URL in about a minute

```bash
pnpm share            # :4600 by default, or PORT=4601 pnpm share
```

It opens a Cloudflare quick tunnel, reads the hostname it is given, then starts
the daemon with that name in its CSRF allowlist — in that order, because the
hostname is random and the daemon needs it at boot. It prints one URL for both
devices and a separate `/meter?k=…` link for the phone. Ctrl-C stops both.

The keys never leave your machine: the socket stays on loopback and Cloudflare
forwards to it. The tunnel is HTTPS, which is also the only reason a phone will
give `/meter` its microphone — `getUserMedia` is refused on a plain-http origin
that is not localhost, so a LAN address never qualifies.

It refuses to start beside another daemon. Two on one topic both answer every
REQUEST, so every flat quotes twice and the host's budget guardrail trips on
double the bill — and nothing throws, so you find out from the recording.

**The URL changes every run and dies with the process.** Generate it before you
start recording, and do not put it in a video description.

---

## 2. A container host — a URL that outlives your laptop

### What you are agreeing to

The daemon holds the Hedera operator key, the treasury key, five flat agent
keys, the flat payout keys and two Sepolia keys — **about nineteen secrets**.
Deploying means a third party holds them. They are testnet-only by project rule
(CLAUDE.md §0.2) so the worst case is lost testnet funds and someone
impersonating demo agents, not real money. **Rotate them after the event** rather
than assuming nothing read them.

It also holds the owners' private context (`config/flats/*.json`), which is
gitignored on purpose. That travels as `HUSH_FLAT_CONFIGS`, a secret, never a
commit.

### Pack the variables

```bash
pnpm deploy-env
```

Writes `.env.deploy` (mode 600, gitignored) and prints **names only, never
values**, so nothing lands in a terminal transcript. It differs from your local
`.env` in four ways that each break the deploy if you skip them:

- **`HUSH_FLAT_CONFIGS`** — the gitignored owner-context files packed into one
  JSON array. Without it the daemon finds only `402.example.json`, which the
  loader skips, and refuses to boot.
- **`HUSH_WEB_HOST=0.0.0.0`** — the server defaults to loopback, and a container
  that binds loopback is unreachable by its own platform's proxy.
- **`HUSH_SHARE_TOKEN`** — generated. A deployed daemon is bound beyond loopback,
  so `/api/samples` refuses every reading without it. Skip it and the deploy
  comes up fine while the meter silently does not work.
- **`HUSH_PUBLIC_HOST`** — left blank, because only the host knows it. **Set it to
  the deployed hostname and redeploy.** Until you do, every POST is refused as
  cross-origin and sign-in fails with a bare 403 and nothing useful in the log.

### Railway

The free plan caps how much you can provision; if project creation fails with
*"resource provision limit exceeded"*, delete or pause something first, or move
to the Hobby plan.

1. New project → **Deploy from GitHub repo** → `sakshamg251206/hush`, branch
   `master`. The `Dockerfile` is detected; no build command to set.
2. Variables → paste `.env.deploy`.
3. Settings → Networking → **Generate Domain**.
4. Set `HUSH_PUBLIC_HOST` to that domain (no scheme, no trailing slash) and
   redeploy.

### Render

Free web services sleep after about 15 minutes idle. Waking takes ~1 minute and
then boot replays ~3,700 topic messages, so a cold visitor waits roughly two
minutes. Fine for a link you can send; poor for a link a judge clicks unprompted.

1. New → **Web Service** → the repo → Runtime **Docker**.
2. Paste `.env.deploy` into Environment.
3. Set `HUSH_PUBLIC_HOST` to the `onrender.com` hostname and redeploy.

### Checking it worked

```bash
H=https://your-host.example
curl -s  $H/api/context                     # building, "live":true, five signable flats
curl -si $H/api/nonce -X POST \
     -H 'content-type: application/json' \
     --data '{"flat":"302.hush-skyline.eth","address":"0xYourWallet"}' | head -1
```

`/api/context` failing means it has not finished booting — give it two minutes.
`/api/nonce` returning **403 cross-origin** means `HUSH_PUBLIC_HOST` is wrong or
unset; that is the one mistake that looks like a broken app rather than a
misconfiguration.

---

## 3. What a public deployment does and does not open

**Does not.** A visitor cannot spend anybody's money. Organising a night needs a
signature from the wallet that the flat's own `hush.owner` ENS record names, and
that key is in a browser you control, never on the server. Approving a held deal
is the same check. There is a rate limit of one request per flat per hour,
counted off the topic, so the obvious nuisance is bounded.

**Does.** Anyone with the `/meter?k=…` link can post meter readings for the life
of the deployment. That matters more than it sounds: a reading is the *oracle*
the violation rule reads, and a violation moves the host's bond to the
neighbours. The token is **a demo-grade secret in a URL, not an identity** — it
is in your shell history and in whatever app you sent it with. The principled fix
is a wallet session per reading, bound to the flat the way `/api/request` already
binds one. It is not built, and the README says so too.

Readings are also constrained regardless of who posts them: timestamps must be
within the last two minutes, 1–60 samples per request, 0–140 dB or the window is
rejected rather than clamped, and a violation needs three consecutive windows.
Those bound forged evidence; they do not authenticate it.

**Also does.** The daemon spends testnet hBar and hUSDC whenever a deal
completes. An owner with a claimed flat can drain its balances one night an hour.
