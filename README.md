# HUSH — neighbours' agents negotiate noise

> Coase showed neighbours could settle noise by paying each other. Nobody does it because asking is
> awkward. HUSH gives every flat an agent that prices its own peace and quiet, negotiates, escrows,
> measures and settles — automatically.

ETHGlobal **Agentic Markets**, Dec 2026. Solo build. Hedera · ENS · Uniswap. **Testnets only.**

> The judge-facing README (architecture, trust assumptions, how to run) is written on Day 6 — see
> `CLAUDE.md` for the full spec and `docs/DECISIONS.md` for what has been verified on chain.

## Working on chain today

| | |
|---|---|
| Building ENS name (ENSv2, Sepolia) | [`hush-skyline.eth`](https://sepolia.app.ens.domains/hush-skyline.eth) with 5 flats as wildcard resolver records |
| An agent writing its own flat's reputation, with its own key | [tx](https://sepolia.etherscan.io/tx/0xe3faba7bb828f36e2e322dc22a6475f26e093bb7f5c49374b6c074800625d7c8) |
| Negotiation bus (HCS topic, no submit key) | [`0.0.11733955`](https://hashscan.io/testnet/topic/0.0.11733955) |
| hUSDC (HTS, 6 dp) | [`0.0.11733952`](https://hashscan.io/testnet/token/0.0.11733952) |
| A scheduled settlement that executed **by itself** at expiry | [`0.0.11734035`](https://hashscan.io/testnet/schedule/0.0.11734035) |
| A Uniswap v4 payout delivering ETH to a neighbour's ENS-resolved address | [tx](https://sepolia.etherscan.io/tx/0x1caffa900f620cebcf9549b6a09af3edd2e683398740e08d10d49b6fbe543450) |

## Layout

```
packages/protocol   zod schemas for every bus message, canonical JSON, sign/verify
packages/hedera     HCS, HTS, threshold-key escrow, long-term scheduled transactions
packages/ens        ENSv2 records, discovery, agent-key delegation
packages/uniswap    v4 quote/swap/liquidity on Sepolia
apps/agentd         the agents: bus, brain, guardrails, settlement, meter
scripts/            setup-* (idempotent, run against testnet), check-env, demo-*
```

## Running it

```bash
pnpm install
cp .env.example .env     # then fill it in — see .env.example for what each value is
pnpm check-env           # verifies RPC, balances, keys, and the Anthropic key against /v1/models
pnpm typecheck && pnpm test
pnpm setup:hedera && pnpm setup:ens && pnpm setup:uniswap
```

Needs a Hedera testnet account, a Sepolia RPC URL, two funded throwaway Sepolia keys and an
Anthropic API key. `.env` is gitignored; only `.env.example` is committed.

## Notes

`FEEDBACK.md` — feedback for the Uniswap track, written while integrating v4.
