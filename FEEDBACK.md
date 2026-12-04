# Uniswap v4 integration feedback — HUSH (ETHGlobal Agentic Markets)

Written while building a **v4 swap on the settlement path** of HUSH: a neighbour whose ENS
`hush.payout` record asks for ETH is paid by swapping hUSDC → ETH through the Universal Router,
with the neighbour as the swap recipient. Sepolia, viem, no Foundry. Everything below is something
that cost us real time, with the evidence.

## 1. `docs.uniswap.org` is broken for v4 — this was the headline problem

Every v4 contract-reference and quickstart URL 301s to `developers.uniswap.org` and then 404s, or
dumps you on `/docs/protocols/overview`. Unreachable at the time of writing:

- `.../v4/quickstart/swap/universal-router`
- `.../v4/reference/periphery/lens/V4Quoter`
- `.../v4/reference/periphery/lens/StateView`
- `.../v4/quickstart/swap/quoting`

We built the whole integration from the `v4-core` / `v4-periphery` / `universal-router` Solidity
sources on GitHub instead. For a protocol whose integration story *is* its docs, this is the one to
fix first.

## 2. The SDK's default encoder targets an older router than the one deployed

The Universal Router deployed on Sepolia (2.1.2, `0x7E4f…43f3`) requires a **six-field**
`IV4Router.ExactInputSingleParams`:

```solidity
struct ExactInputSingleParams {
  PoolKey poolKey; bool zeroForOne; uint128 amountIn;
  uint128 amountOutMinimum; uint256 minHopPriceX36; bytes hookData;
}
```

`@uniswap/v4-sdk@2.4.7` ships both layouts and **defaults to the five-field one**, with no runtime
warning (`src/utils/v4Planner.ts`):

```ts
// V4_BASE_ACTIONS_ABI_DEFINITION uses V2.0 structs (default, without minHopPriceX36)
const SWAP_EXACT_IN_SINGLE_STRUCT = SWAP_EXACT_IN_SINGLE_STRUCT_V2_0
```

So the obvious `V4Planner` usage, and nearly every tutorial still online, produces calldata this
router rejects. Reproduced directly against the live router with `eth_call`, using an ERC20/ERC20
pool key:

| encoding | revert data |
|---|---|
| 5-field | `0x` — empty revert, the decode failed |
| 6-field | `0x486aa307` = `PoolNotInitialized()` — decoded fine, reached the PoolManager |

A deployments-aware default, or an error that names the version mismatch, would save every
integrator this. As it stands you get `SliceOutOfBounds()` or an empty revert, neither of which
says anything about struct versioning.

## 3. A wrong struct layout can silently *appear* to work

v4's `CalldataDecoder` finds the swap struct via `calldataload(params.offset)`. When
`currency0 == address(0)` — i.e. **any native-ETH pool, the common case** — the word the decoder
reads as an offset happens to be zero, so a stale five-field encoding accidentally self-aligns and
looks correct. We nearly shipped the wrong conclusion off exactly that, and only caught it by
re-running the comparison with two ERC20s.

A silent mis-decode on a swap path is the worst possible failure mode: it is a money path.

## 4. `quoteExactInputSingle` is nonpayable and revert-based, and nothing says so where you need it

`V4Quoter.quoteExactInputSingle` reverts in order to return its answer, so it must be **simulated**,
not read. `readContract` looks exactly right and silently fails. This deserves a line in the lens
reference — which is one of the 404ing pages.

## 5. Nothing states loudly that `currency0 < currency1` is the caller's job

Get the ordering wrong and nothing errors: you address a different, uninitialised pool, or create a
second empty one next to the real one. Worth a warning in the `PoolKey` docs, and arguably a
`require` in the periphery.

Sharp edge for JS/TS integrators specifically: comparing **EIP-55 checksummed** address strings
orders them wrongly, because ASCII puts uppercase below lowercase. `0x0a00…` vs `0x0B00…` is a real
pair that sorts backwards unless you lowercase or compare as integers. We have a test pinning it.

## 6. `minHopPriceX36`'s semantics exist only in source comments

That `0` disables the per-hop price check is discoverable only by reading
`V4Router._swapExactInputSingle`. If a field is required in the struct, its zero-value meaning
belongs in the reference.

## What went well

- `StateView` is a genuinely nice read surface — `getSlot0` / `getLiquidity` made "assert the pool
  has liquidity before the demo starts" a two-line precondition.
- The `SWAP_EXACT_IN_SINGLE → SETTLE_ALL → TAKE(currencyOut, recipient, OPEN_DELTA)` action
  sequence lets the router pay a third party directly. For us that is exactly right: the payout
  never sits in our treasury where it could be mis-sent, and it is one transaction instead of two.
  This composability is the best thing about v4 for a settlement use case.
