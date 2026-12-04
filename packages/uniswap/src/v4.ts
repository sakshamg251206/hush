/**
 * Uniswap v4 primitives: addresses, pool identity, slippage maths and the
 * Universal Router calldata for a single-hop exact-input swap.
 *
 * Everything in this file is pure — no RPC — so the parts that can lose money
 * (currency ordering, pool id, amountOutMinimum, action encoding) are unit
 * testable offline. The RPC layer lives in `client.ts`.
 *
 * v4 is not v3. Three differences matter here:
 *  1. A pool has no address. It is identified by a `PoolKey` and the
 *     `keccak256(abi.encode(poolKey))` derived from it (`PoolId`).
 *  2. Native ETH is `address(0)`, not WETH. There is no wrapping step.
 *  3. Swaps are not a router function call. They are a byte string of v4
 *     "actions" wrapped in a Universal Router `V4_SWAP` command.
 */
import {
  encodeAbiParameters,
  keccak256,
  concatHex,
  getAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";

/** Sepolia (chain 11155111) v4 deployment — docs/DECISIONS.md §2, all verified to have code on chain. */
export const SEPOLIA_V4 = {
  poolManager: getAddress("0xE03A1074c86CFeDd5C142C4F04F1a1536e203543"),
  positionManager: getAddress("0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4"),
  universalRouter: getAddress("0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3"),
  quoter: getAddress("0x68aFa8b853cAa7a2D40B0F6AEE5C4DbC147C8244"),
  stateView: getAddress("0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C"),
  permit2: getAddress("0x000000000022D473030F116dDEE9F6B43aC78BA3"),
} as const;

/** In v4 native ETH is the zero address. Being numerically smallest, it is always `currency0`. */
export const NATIVE = zeroAddress;

/**
 * Pool parameters HUSH uses for hUSDC/ETH.
 *
 * **0.10% / tickSpacing 20**, chosen empirically, not by convention, and these
 * defaults deliberately match the pool `setup-uniswap.ts` creates: a caller who
 * forgets to pass a fee tier must still land on *our* pool. The first attempt
 * used 0.30%/60 (the conventional volatile-pair tier) and a demo-sized 500 hUSDC
 * payout came out at **272 bps** — the 1% bound of §9.3 would, correctly, have
 * reverted the demo swap. Depth for a fixed amount of seed ETH is governed by
 * the pool *price*, and price is pool state, so re-pricing needs a different
 * `PoolKey`; hence a different fee tier rather than a second go at the same one.
 * 0.05%/10 was then found to be **already initialised by a stranger** at
 * ~22,000 USDC/ETH, whose liquidity is not ours to rely on, so we moved again.
 * hUSDC is our own faucet token, so neither its peg nor the tier has any
 * real-world meaning to preserve.
 *
 * Hookless (`hooks = address(0)`) — a hook would add a second contract to
 * deploy, audit and explain for no benefit on the settlement path.
 */
export const DEFAULT_FEE = 1000;
export const DEFAULT_TICK_SPACING = 20;

/**
 * Widest tick range that is a multiple of `tickSpacing` (v4's MIN/MAX_TICK is
 * ±887272). Full range means the position can never fall out of the money
 * mid-demo; the cost is shallower depth per ETH committed, which
 * `setup-uniswap` compensates for by pricing hUSDC cheaply.
 *
 * Derived rather than hardcoded: the bound depends on the tick spacing, and a
 * stale pair of constants is exactly how you mint a position that silently
 * excludes the current price.
 */
export function fullRange(tickSpacing: number): readonly [number, number] {
  if (!Number.isInteger(tickSpacing) || tickSpacing < 1)
    throw new Error(`fullRange: tickSpacing must be a positive integer, got ${tickSpacing}`);
  const bound = Math.floor(887272 / tickSpacing) * tickSpacing;
  return [-bound, bound];
}

export type PoolKey = {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
};

/** Universal Router command (contracts/libraries/Commands.sol). */
const V4_SWAP = "0x10";

/** v4 actions (v4-periphery src/libraries/Actions.sol). */
export const Actions = {
  MINT_POSITION: "0x02",
  SWAP_EXACT_IN_SINGLE: "0x06",
  SETTLE_PAIR: "0x0d",
  TAKE: "0x0e",
  SETTLE_ALL: "0x0c",
  SWEEP: "0x14",
} as const;

/** `ActionConstants.OPEN_DELTA` — "use whatever the open balance is", i.e. take everything owed. */
export const OPEN_DELTA = 0n;

const POOL_KEY_PARAM = {
  name: "poolKey",
  type: "tuple",
  components: [
    { name: "currency0", type: "address" },
    { name: "currency1", type: "address" },
    { name: "fee", type: "uint24" },
    { name: "tickSpacing", type: "int24" },
    { name: "hooks", type: "address" },
  ],
} as const;

/**
 * `IV4Router.ExactInputSingleParams` as the **deployed Sepolia Universal Router
 * (2.1.2)** expects it: six fields, including `minHopPriceX36`.
 *
 * This is a trap. Nearly every v4 tutorial — and `@uniswap/v4-sdk`'s own
 * default `URVersion.V2_0` encoder — emits the five-field struct without
 * `minHopPriceX36`. Against this router that reverts: the decoder requires at
 * least 11 words (`SliceOutOfBounds()`). Confirmed by eth_call against
 * 0x7E4f...43f3 on Sepolia: five fields revert, six reach the PoolManager and
 * return `PoolNotInitialized()`. Do not "simplify" this field away.
 *
 * `minHopPriceX36 = 0` disables the per-hop price check; our slippage bound is
 * `amountOutMinimum`, which the router enforces with `V4TooLittleReceived`.
 */
const EXACT_IN_SINGLE_PARAM = {
  name: "params",
  type: "tuple",
  components: [
    POOL_KEY_PARAM,
    { name: "zeroForOne", type: "bool" },
    { name: "amountIn", type: "uint128" },
    { name: "amountOutMinimum", type: "uint128" },
    { name: "minHopPriceX36", type: "uint256" },
    { name: "hookData", type: "bytes" },
  ],
} as const;

const MINT_POSITION_PARAMS = [
  POOL_KEY_PARAM,
  { name: "tickLower", type: "int24" },
  { name: "tickUpper", type: "int24" },
  { name: "liquidity", type: "uint256" },
  { name: "amount0Max", type: "uint128" },
  { name: "amount1Max", type: "uint128" },
  { name: "owner", type: "address" },
  { name: "hookData", type: "bytes" },
] as const;

const CURRENCY_AND_UINT = [
  { name: "currency", type: "address" },
  { name: "amount", type: "uint256" },
] as const;
const CURRENCY_ADDRESS_UINT = [
  { name: "currency", type: "address" },
  { name: "recipient", type: "address" },
  { name: "amount", type: "uint256" },
] as const;
const CURRENCY_PAIR = [
  { name: "currency0", type: "address" },
  { name: "currency1", type: "address" },
] as const;
const CURRENCY_AND_ADDRESS = [
  { name: "currency", type: "address" },
  { name: "to", type: "address" },
] as const;

const ACTIONS_AND_PARAMS = [
  { name: "actions", type: "bytes" },
  { name: "params", type: "bytes[]" },
] as const;

export const UNIVERSAL_ROUTER_ABI = [
  {
    type: "function",
    name: "execute",
    stateMutability: "payable",
    inputs: [
      { name: "commands", type: "bytes" },
      { name: "inputs", type: "bytes[]" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

/** V4Quoter. Note `quoteExactInputSingle` is **nonpayable, not view** — it reverts to
 * return its answer, so it must be eth_call'd / simulated, never `readContract`-ed as a view. */
export const QUOTER_ABI = [
  {
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          POOL_KEY_PARAM,
          { name: "zeroForOne", type: "bool" },
          { name: "exactAmount", type: "uint128" },
          { name: "hookData", type: "bytes" },
        ],
      },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

export const STATE_VIEW_ABI = [
  {
    type: "function",
    name: "getLiquidity",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [{ name: "liquidity", type: "uint128" }],
  },
  {
    type: "function",
    name: "getSlot0",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [
      { name: "sqrtPriceX96", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "protocolFee", type: "uint24" },
      { name: "lpFee", type: "uint24" },
    ],
  },
] as const;

export const POOL_MANAGER_ABI = [
  {
    type: "function",
    name: "initialize",
    stateMutability: "nonpayable",
    inputs: [POOL_KEY_PARAM, { name: "sqrtPriceX96", type: "uint160" }],
    outputs: [{ name: "tick", type: "int24" }],
  },
] as const;

export const POSITION_MANAGER_ABI = [
  {
    type: "function",
    name: "modifyLiquidities",
    stateMutability: "payable",
    inputs: [
      { name: "unlockData", type: "bytes" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

export const PERMIT2_ABI = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "spender", type: "address" },
      { name: "amount", type: "uint160" },
      { name: "expiration", type: "uint48" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "user", type: "address" },
      { name: "token", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [
      { name: "amount", type: "uint160" },
      { name: "expiration", type: "uint48" },
      { name: "nonce", type: "uint48" },
    ],
  },
] as const;

export const ERC20_ABI = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [{ type: "address" }, { type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [{ type: "address" }, { type: "uint256" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [{ type: "address" }, { type: "uint256" }],
    outputs: [],
  },
] as const;

// ---------------------------------------------------------------- pool identity

/**
 * Build the `PoolKey` for a pair, sorting the two currencies.
 *
 * v4 requires `currency0 < currency1` **numerically**. Get it backwards and the
 * call does not fail loudly — it describes a *different*, uninitialised pool, so
 * a swap reverts with `PoolNotInitialized` and a pool creation silently makes a
 * second empty pool next to the real one. Hence: sort here, once, and never let
 * a caller hand-build a key.
 *
 * The comparison is on lowercase hex, because EIP-55 checksummed addresses mix
 * case and ASCII puts every uppercase letter below every lowercase one — sorting
 * checksummed strings gives the wrong order for roughly half of all pairs.
 */
export function poolKey(
  tokenA: Address,
  tokenB: Address,
  opts: { fee?: number; tickSpacing?: number; hooks?: Address } = {},
): PoolKey {
  const a = getAddress(tokenA);
  const b = getAddress(tokenB);
  if (a === b) throw new Error(`poolKey: a pool needs two different currencies, got ${a} twice`);
  const [currency0, currency1] = a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
  const fee = opts.fee ?? DEFAULT_FEE;
  const tickSpacing = opts.tickSpacing ?? DEFAULT_TICK_SPACING;
  if (!Number.isInteger(fee) || fee < 0 || fee > 1_000_000)
    throw new Error(`poolKey: fee must be an integer in [0, 1000000] pips, got ${fee}`);
  if (!Number.isInteger(tickSpacing) || tickSpacing < 1)
    throw new Error(`poolKey: tickSpacing must be a positive integer, got ${tickSpacing}`);
  return { currency0, currency1, fee, tickSpacing, hooks: getAddress(opts.hooks ?? zeroAddress) };
}

/** `PoolId = keccak256(abi.encode(poolKey))` (v4-core src/types/PoolId.sol). */
export function poolId(key: PoolKey): Hex {
  return keccak256(encodeAbiParameters([POOL_KEY_PARAM], [key]));
}

/**
 * Direction flag for a swap: true when the input currency is `currency0`.
 * Derived from the key rather than taken as an argument, so it cannot disagree
 * with the ordering chosen above.
 */
export function isZeroForOne(key: PoolKey, tokenIn: Address): boolean {
  const t = getAddress(tokenIn);
  if (t === key.currency0) return true;
  if (t === key.currency1) return false;
  throw new Error(`${t} is not in pool ${key.currency0}/${key.currency1}`);
}

// ------------------------------------------------------------------- slippage

/** Hard ceiling on the slippage a caller may ask for. This is a payout path: a
 * "slippage" allowance past 10% is a bug or a sandwich waiting to happen, not a
 * preference. */
export const MAX_SLIPPAGE_BPS = 1000;
/** CLAUDE.md §9.3: max slippage 1%. */
export const DEFAULT_SLIPPAGE_BPS = 100;

/**
 * Floor on what a swap may deliver, from a fresh quote and a slippage budget.
 *
 * The point of this function is that it can never return 0. v4's router only
 * checks `amountOut >= amountOutMinimum`, so a 0 minimum authorises a swap that
 * returns nothing at all — the one outcome strictly worse than a revert, because
 * the money is gone and nobody is told.
 */
export function amountOutMinimum(quotedOut: bigint, maxSlippageBps: number = DEFAULT_SLIPPAGE_BPS): bigint {
  if (!Number.isInteger(maxSlippageBps) || maxSlippageBps < 0 || maxSlippageBps > MAX_SLIPPAGE_BPS)
    throw new Error(`maxSlippageBps must be an integer in [0, ${MAX_SLIPPAGE_BPS}], got ${maxSlippageBps}`);
  if (quotedOut <= 0n)
    throw new Error(`quote returned ${quotedOut} — the pool has no liquidity for this size; refusing to swap`);
  const min = (quotedOut * BigInt(10_000 - maxSlippageBps)) / 10_000n;
  // Rounding down can reach 0 for dust quotes; 1 wei/unit is still a real bound.
  return min > 0n ? min : 1n;
}

// ------------------------------------------------------------------- encoding

/**
 * Calldata for `UniversalRouter.execute` performing one exact-input swap and
 * paying the proceeds **straight to `recipient`**.
 *
 * Three actions:
 *  - `SWAP_EXACT_IN_SINGLE` does the swap and enforces `amountOutMinimum`.
 *  - `SETTLE_ALL(currencyIn, amountIn)` pays what we now owe the PoolManager.
 *    For an ERC20 input the router pulls it through Permit2; for native input it
 *    uses the `msg.value` we attached. The second argument is a *maximum*, so
 *    `amountIn` doubles as a cap on what can be taken from us.
 *  - `TAKE(currencyOut, recipient, OPEN_DELTA)` sends the entire output to the
 *    neighbour in the same transaction. No swap-then-transfer: one tx, and the
 *    tokens never sit in the treasury where they could be mis-sent.
 */
export function encodeExactInSingle(args: {
  key: PoolKey;
  zeroForOne: boolean;
  amountIn: bigint;
  amountOutMinimum: bigint;
  recipient: Address;
  deadline: bigint;
}): { commands: Hex; inputs: readonly [Hex]; deadline: bigint } {
  const { key, zeroForOne, amountIn, amountOutMinimum: minOut, deadline } = args;
  if (amountIn <= 0n) throw new Error(`amountIn must be positive, got ${amountIn}`);
  if (minOut <= 0n) throw new Error(`amountOutMinimum must be positive, got ${minOut}`);
  const currencyIn = zeroForOne ? key.currency0 : key.currency1;
  const currencyOut = zeroForOne ? key.currency1 : key.currency0;
  const recipient = getAddress(args.recipient);
  if (recipient === zeroAddress) throw new Error("recipient must not be the zero address");

  const actions = concatHex([Actions.SWAP_EXACT_IN_SINGLE, Actions.SETTLE_ALL, Actions.TAKE]);
  const params = [
    encodeAbiParameters([EXACT_IN_SINGLE_PARAM], [
      { poolKey: key, zeroForOne, amountIn, amountOutMinimum: minOut, minHopPriceX36: 0n, hookData: "0x" },
    ]),
    encodeAbiParameters(CURRENCY_AND_UINT, [currencyIn, amountIn]),
    encodeAbiParameters(CURRENCY_ADDRESS_UINT, [currencyOut, recipient, OPEN_DELTA]),
  ] as const;

  return {
    commands: V4_SWAP,
    inputs: [encodeAbiParameters(ACTIONS_AND_PARAMS, [actions, [...params]])],
    deadline,
  };
}

/**
 * `unlockData` for `PositionManager.modifyLiquidities`: mint one position, pay
 * for it, and sweep any unspent native ETH back. `SWEEP` matters because we
 * attach `amount0Max` as `msg.value` and the mint usually needs less.
 */
export function encodeMintPosition(args: {
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  amount0Max: bigint;
  amount1Max: bigint;
  owner: Address;
}): Hex {
  const actions = concatHex([Actions.MINT_POSITION, Actions.SETTLE_PAIR, Actions.SWEEP]);
  const params = [
    encodeAbiParameters(MINT_POSITION_PARAMS, [
      args.key,
      args.tickLower,
      args.tickUpper,
      args.liquidity,
      args.amount0Max,
      args.amount1Max,
      getAddress(args.owner),
      "0x",
    ]),
    encodeAbiParameters(CURRENCY_PAIR, [args.key.currency0, args.key.currency1]),
    encodeAbiParameters(CURRENCY_AND_ADDRESS, [args.key.currency0, getAddress(args.owner)]),
  ];
  return encodeAbiParameters(ACTIONS_AND_PARAMS, [actions, params]);
}

// ---------------------------------------------------------------- price maths

/** Integer square root (Newton). Used for sqrtPriceX96, which must be exact in
 * 160-bit integer land — Math.sqrt on a Number would lose the low bits. */
export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new Error("isqrt of a negative");
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/**
 * `sqrtPriceX96 = sqrt(amount1 / amount0) * 2^96`, where the amounts are *raw*
 * units of currency1 and currency0. v4 prices are always currency1-per-currency0,
 * so the caller must pass amounts for the sorted key, not for "token/ETH".
 */
export function sqrtPriceX96(amount1: bigint, amount0: bigint): bigint {
  if (amount0 <= 0n || amount1 <= 0n) throw new Error("sqrtPriceX96 needs two positive amounts");
  return isqrt((amount1 << 192n) / amount0);
}
