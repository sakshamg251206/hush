/**
 * The three things HUSH's settlement path needs from Uniswap, over RPC:
 * quote a payout, pay it, and check before the demo that the pool can.
 *
 * Context (CLAUDE.md §3.2, §9.3): a neighbour whose ENS `hush.payout` record
 * asks for a Sepolia token is paid by the HUSH treasury on Sepolia rather than
 * in hUSDC on Hedera. The treasury holds hUSDC-sepolia and swaps it to whatever
 * the neighbour asked for, sending the output directly to the address resolved
 * from their ENS name.
 */
import {
  createPublicClient,
  createWalletClient,
  http,
  getAddress,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import {
  DEFAULT_SLIPPAGE_BPS,
  ERC20_ABI,
  NATIVE,
  PERMIT2_ABI,
  POOL_MANAGER_ABI,
  POSITION_MANAGER_ABI,
  QUOTER_ABI,
  SEPOLIA_V4,
  STATE_VIEW_ABI,
  UNIVERSAL_ROUTER_ABI,
  amountOutMinimum,
  encodeExactInSingle,
  encodeMintPosition,
  isZeroForOne,
  poolId,
  poolKey,
  type PoolKey,
} from "./v4.js";

const MAX_UINT160 = (1n << 160n) - 1n;
const MAX_UINT48 = (1n << 48n) - 1n;
const MAX_UINT256 = (1n << 256n) - 1n;

export type Quote = { amountOut: bigint; gasEstimate: bigint; key: PoolKey; zeroForOne: boolean };

export type SwapResult = {
  hash: Hex;
  amountIn: bigint;
  /** What the quoter promised just before we signed. */
  quotedOut: bigint;
  /** The floor we enforced on chain. */
  amountOutMinimum: bigint;
  /** What the recipient's balance actually went up by. */
  amountOut: bigint;
};

export type PoolParams = { fee?: number; tickSpacing?: number; hooks?: Address };

export type SwapOptions = { maxSlippageBps?: number; deadlineSeconds?: number; pool?: PoolParams };

export type Slot0 = {
  sqrtPriceX96: bigint;
  tick: number;
  protocolFee: number;
  lpFee: number;
  initialised: boolean;
};

export type MintPositionArgs = {
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  amount0Max: bigint;
  amount1Max: bigint;
};

/**
 * Written out rather than inferred: with `declaration: true`, TypeScript cannot
 * name viem's internal client types in a .d.ts and refuses to emit (TS2742).
 */
export interface V4Sepolia {
  publicClient: PublicClient;
  /** undefined when no treasury key was supplied — reads only. */
  account: PrivateKeyAccount | undefined;
  addresses: typeof SEPOLIA_V4;
  balanceOf(token: Address, who: Address): Promise<bigint>;
  quote(tokenIn: Address, tokenOut: Address, amountIn: bigint, pool?: PoolParams): Promise<Quote>;
  swapTo(
    recipient: Address,
    tokenIn: Address,
    tokenOut: Address,
    amountIn: bigint,
    opts?: SwapOptions,
  ): Promise<SwapResult>;
  poolLiquidity(key: PoolKey): Promise<bigint>;
  poolSlot0(key: PoolKey): Promise<Slot0>;
  ensureAllowance(token: Address, spender: Address, amount: bigint): Promise<Hex[]>;
  mintFaucet(token: Address, to: Address, amount: bigint): Promise<Hex>;
  initializePool(key: PoolKey, sqrtPrice: bigint): Promise<Hex>;
  mintPosition(args: MintPositionArgs): Promise<Hex>;
}

/**
 * Bind the v4 Sepolia deployment to an RPC endpoint, and optionally to the
 * treasury key that pays. Reads work without a key; `swapTo` and the setup
 * helpers need one.
 */
export function v4Sepolia(rpcUrl: string, treasuryKey?: Hex): V4Sepolia {
  const transport = http(rpcUrl);
  const publicClient: PublicClient = createPublicClient({ chain: sepolia, transport });
  const account = treasuryKey ? privateKeyToAccount(treasuryKey) : undefined;
  const wallet = account ? createWalletClient({ account, chain: sepolia, transport }) : undefined;

  const signer = () => {
    if (!wallet || !account) throw new Error("this call needs a treasury private key — pass one to v4Sepolia()");
    return { wallet, account };
  };

  const balanceOf = async (token: Address, who: Address): Promise<bigint> =>
    getAddress(token) === NATIVE
      ? publicClient.getBalance({ address: who })
      : publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: "balanceOf", args: [who] });

  /** Liquidity currently in the pool. 0 means "not initialised, or nobody has provided any". */
  async function poolLiquidity(key: PoolKey): Promise<bigint> {
    return publicClient.readContract({
      address: SEPOLIA_V4.stateView,
      abi: STATE_VIEW_ABI,
      functionName: "getLiquidity",
      args: [poolId(key)],
    });
  }

  /** Spot price and tick, or sqrtPriceX96 === 0n if the pool was never initialised. */
  async function poolSlot0(key: PoolKey): Promise<Slot0> {
    const [sqrtPriceX96, tick, protocolFee, lpFee] = await publicClient.readContract({
      address: SEPOLIA_V4.stateView,
      abi: STATE_VIEW_ABI,
      functionName: "getSlot0",
      args: [poolId(key)],
    });
    return { sqrtPriceX96, tick, protocolFee, lpFee, initialised: sqrtPriceX96 !== 0n };
  }

  /**
   * Expected output for `amountIn` of `tokenIn`.
   *
   * `quoteExactInputSingle` is nonpayable, not view: it actually performs the
   * swap inside the call and reverts to hand back the number. So this is a
   * simulation, never a `readContract`, and it is only valid for the block it
   * ran against — re-quote immediately before swapping.
   */
  async function quote(
    tokenIn: Address,
    tokenOut: Address,
    amountIn: bigint,
    pool: PoolParams = {},
  ): Promise<Quote> {
    if (amountIn <= 0n) throw new Error(`quote: amountIn must be positive, got ${amountIn}`);
    if (amountIn > MAX_UINT256) throw new Error("quote: amountIn overflows");
    const key = poolKey(tokenIn, tokenOut, pool);
    const zeroForOne = isZeroForOne(key, tokenIn);
    const { result } = await publicClient.simulateContract({
      address: SEPOLIA_V4.quoter,
      abi: QUOTER_ABI,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey: key, zeroForOne, exactAmount: amountIn, hookData: "0x" }],
    });
    const [amountOut, gasEstimate] = result;
    return { amountOut, gasEstimate, key, zeroForOne };
  }

  /**
   * One-time approvals so the Universal Router (or PositionManager) can pull an
   * ERC20 from the treasury. v4 pulls through Permit2, which means two hops:
   * token -> Permit2 (plain ERC20 approve), then Permit2 -> spender.
   * No-ops when the allowances are already in place, so it is safe to call on
   * every swap. Native ETH needs neither.
   */
  async function ensureAllowance(token: Address, spender: Address, amount: bigint): Promise<Hex[]> {
    if (getAddress(token) === NATIVE) return [];
    const { wallet, account } = signer();
    const sent: Hex[] = [];

    const erc20 = await publicClient.readContract({
      address: token,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [account.address, SEPOLIA_V4.permit2],
    });
    if (erc20 < amount)
      sent.push(
        await wallet.writeContract({
          address: token,
          abi: ERC20_ABI,
          functionName: "approve",
          args: [SEPOLIA_V4.permit2, MAX_UINT256],
        }),
      );

    const [allowed, expiration] = await publicClient.readContract({
      address: SEPOLIA_V4.permit2,
      abi: PERMIT2_ABI,
      functionName: "allowance",
      args: [account.address, token, spender],
    });
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (allowed < amount || BigInt(expiration) <= now)
      sent.push(
        await wallet.writeContract({
          address: SEPOLIA_V4.permit2,
          abi: PERMIT2_ABI,
          functionName: "approve",
          // Permit2 stores expiration literally and rejects a past one; 0 would
          // expire immediately, so set it to the far future rather than "now".
          args: [token, spender, MAX_UINT160, Number(MAX_UINT48)],
        }),
      );

    for (const hash of sent) await publicClient.waitForTransactionReceipt({ hash });
    return sent;
  }

  /**
   * Swap `amountIn` of `tokenIn` into `tokenOut` and pay the result **directly
   * to `recipient`** — the neighbour's address as resolved from their ENS
   * record, which the caller must have resolved at settlement time (§6: no
   * payout to an address not resolved from ENS).
   *
   * The slippage bound is real: it comes from a quote taken in this function,
   * one block before signing, and is enforced on chain by the router. There is
   * no code path here that can pass 0.
   */
  async function swapTo(
    recipient: Address,
    tokenIn: Address,
    tokenOut: Address,
    amountIn: bigint,
    opts: SwapOptions = {},
  ): Promise<SwapResult> {
    const { wallet, account } = signer();
    const to = getAddress(recipient);
    if (to === zeroAddress) throw new Error("swapTo: refusing to pay the zero address");
    if (to === account.address)
      throw new Error("swapTo: recipient is the treasury itself — a payout must leave the treasury");
    if (amountIn <= 0n) throw new Error(`swapTo: amountIn must be positive, got ${amountIn}`);

    const have = await balanceOf(tokenIn, account.address);
    if (have < amountIn)
      throw new Error(`swapTo: treasury holds ${have} of ${tokenIn}, needs ${amountIn}`);

    const q = await quote(tokenIn, tokenOut, amountIn, opts.pool ?? {});
    const minOut = amountOutMinimum(q.amountOut, opts.maxSlippageBps ?? DEFAULT_SLIPPAGE_BPS);

    await ensureAllowance(tokenIn, SEPOLIA_V4.universalRouter, amountIn);

    const deadline = BigInt(Math.floor(Date.now() / 1000) + (opts.deadlineSeconds ?? 600));
    const call = encodeExactInSingle({
      key: q.key,
      zeroForOne: q.zeroForOne,
      amountIn,
      amountOutMinimum: minOut,
      recipient: to,
      deadline,
    });

    const before = await balanceOf(tokenOut, to);
    const hash = await wallet.writeContract({
      address: SEPOLIA_V4.universalRouter,
      abi: UNIVERSAL_ROUTER_ABI,
      functionName: "execute",
      args: [call.commands, [...call.inputs], call.deadline],
      // Native input is paid as msg.value — v4 has no WETH wrapping step.
      value: getAddress(tokenIn) === NATIVE ? amountIn : 0n,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`swapTo: tx ${hash} reverted`);

    const amountOut = (await balanceOf(tokenOut, to)) - before;
    // The router already enforced this; re-check so a wrong recipient or a
    // fee-on-transfer token cannot be reported as a successful payout.
    if (amountOut < minOut)
      throw new Error(`swapTo: ${to} received ${amountOut}, below the ${minOut} floor (tx ${hash})`);

    return { hash, amountIn, quotedOut: q.amountOut, amountOutMinimum: minOut, amountOut };
  }

  // ---- setup-only helpers (used by scripts/setup-uniswap.ts) ----

  /** Mint from a testnet faucet token with an open `mint`. Testnet only, obviously. */
  async function mintFaucet(token: Address, to: Address, amount: bigint): Promise<Hex> {
    const { wallet } = signer();
    return wallet.writeContract({ address: token, abi: ERC20_ABI, functionName: "mint", args: [to, amount] });
  }

  async function initializePool(key: PoolKey, sqrtPrice: bigint): Promise<Hex> {
    const { wallet } = signer();
    return wallet.writeContract({
      address: SEPOLIA_V4.poolManager,
      abi: POOL_MANAGER_ABI,
      functionName: "initialize",
      args: [key, sqrtPrice],
    });
  }

  async function mintPosition(args: MintPositionArgs): Promise<Hex> {
    const { wallet, account } = signer();
    const unlockData = encodeMintPosition({ ...args, owner: account.address });
    return wallet.writeContract({
      address: SEPOLIA_V4.positionManager,
      abi: POSITION_MANAGER_ABI,
      functionName: "modifyLiquidities",
      args: [unlockData, BigInt(Math.floor(Date.now() / 1000) + 600)],
      // currency0 is native ETH for the hUSDC/ETH pool; SWEEP returns the excess.
      value: args.key.currency0 === NATIVE ? args.amount0Max : 0n,
    });
  }

  return {
    publicClient,
    account,
    addresses: SEPOLIA_V4,
    balanceOf,
    quote,
    swapTo,
    poolLiquidity,
    poolSlot0,
    ensureAllowance,
    mintFaucet,
    initializePool,
    mintPosition,
  };
}

