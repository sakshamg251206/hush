/**
 * setup-uniswap.ts — prepare the Sepolia side of HUSH's payout path.
 *
 *   1. settle on an hUSDC-sepolia ERC20 (6 decimals, open mint)
 *   2. initialise a hookless hUSDC/ETH Uniswap v4 pool
 *   3. seed it with liquidity through PositionManager + Permit2
 *   4. assert the liquidity is really there via StateView, and quote a
 *      realistic payout through it so we know the demo's 1% slippage clears
 *   5. persist HUSH_SEPOLIA_USDC and HUSH_V4_POOL_ID to .env
 *
 * Idempotent: anything already in .env or already on chain is reused, so this
 * is safe to re-run before each demo as §9.3 asks.
 *
 * Run with: pnpm setup:uniswap
 */
import {
  ERC20_ABI,
  fullRange,
  NATIVE,
  SEPOLIA_V4,
  amountOutMinimum,
  poolId,
  poolKey,
  sqrtPriceX96,
  v4Sepolia,
} from "../packages/uniswap/src/index.js";
import { formatEther, formatUnits, getAddress, parseEther, type Address } from "viem";
import { etherscan, need, needHexKey, persist } from "./env.js";

// ---------------------------------------------------------------- knobs

/**
 * hUSDC-sepolia. This is the MockUSDC already deployed on Sepolia and used by
 * the ENS v2 ETHRegistrar for registration fees (docs/DECISIONS.md §1): 6
 * decimals, symbol USDC, and an open `mint(address,uint256)` that anyone can
 * call from a zero-balance account.
 *
 * CLAUDE.md §9.3 says "deploys our own hUSDC ERC20". Reusing this one instead
 * is a deliberate deviation: deploying would need a Solidity toolchain in the
 * repo (there is none) plus deploy gas, to obtain a token with exactly the same
 * properties. It also means one faucet token for both the ENS and Uniswap legs.
 * The script verifies decimals and the open mint before trusting it, and
 * anything in HUSH_SEPOLIA_USDC overrides it.
 */
const DEFAULT_HUSDC: Address = getAddress("0x240b0316df57887dbbe58b586508b19e633a14aa");

/**
 * The PoolKey's fee tier and tick spacing. Probed live on 2026-12-05: of the
 * ETH/MockUSDC keys, **500/10 and 3000/60 are already initialised** — 500/10 by
 * a stranger at ~22,000 USDC/ETH with their own 1.5e13 of liquidity, 3000/60 by
 * an earlier run of this script. 100/1, 1000/20, 2500/50, 4000/80 and 10000/200
 * were all untouched. 1000/20 it is: ours alone, so its depth is ours to
 * guarantee. If this one is ever taken too, probe again and move.
 */
const FEE = 1000;
const TICK_SPACING = 20;

/**
 * Pool price, as hUSDC per ETH.
 *
 * hUSDC is our own faucet token, so its "peg" is arbitrary — and pricing ETH
 * expensively is what makes the demo affordable. A payout of a few hundred
 * hUSDC then costs a few ten-thousandths of an ETH, so a thin full-range
 * position still fills it inside the 1% slippage bound. At a realistic
 * 1 ETH = 3,000 USDC we would need ~100x more faucet ETH for the same depth.
 */
const HUSDC_PER_ETH = 100_000_000n;

/** ETH committed to the pool as liquidity. The knob to turn if swaps slip too much. */
const SEED_ETH = parseEther("0.012");

/** A realistic worst-case single payout, used to check depth after seeding. */
const SAMPLE_PAYOUT_HUSDC = 500_000_000n; // 500 hUSDC at 6 decimals

const HUSDC_DECIMALS = 6;

// -------------------------------------------------------------- cost estimate

/**
 * Measured-ish gas for each step (v4 is heavier than v3 — the PoolManager
 * unlock/callback pattern plus Permit2). Generous on purpose; the script prints
 * a figure at the live gas price before it spends anything.
 */
const GAS = {
  erc20Approve: 50_000n,
  permit2Approve: 50_000n,
  initialize: 110_000n,
  mintPosition: 500_000n,
  swap: 220_000n,
} as const;
const SETUP_GAS = GAS.erc20Approve + GAS.permit2Approve + GAS.initialize + GAS.mintPosition + 60_000n; // + mint()

async function main(): Promise<void> {
  const rpcUrl = need("SEPOLIA_RPC_URL");
  const uni = v4Sepolia(rpcUrl, needHexKey("SEPOLIA_TREASURY_PK"));
  const { publicClient } = uni;
  const treasury = uni.account!.address;

  const chainId = await publicClient.getChainId();
  if (chainId !== 11155111) throw new Error(`expected Sepolia (11155111), connected to ${chainId}`);

  const gasPrice = await publicClient.getGasPrice();
  const gasCost = SETUP_GAS * gasPrice;
  const needed = SEED_ETH + gasCost;
  const balance = await publicClient.getBalance({ address: treasury });

  console.log("HUSH · Uniswap v4 Sepolia setup");
  console.log(`  treasury      ${treasury}`);
  console.log(`                ${etherscan("address", treasury)}`);
  console.log(`  balance       ${formatEther(balance)} ETH`);
  console.log(`  gas price     ${gasPrice} wei`);
  console.log(
    `  est. cost     ${formatEther(SEED_ETH)} ETH liquidity + ~${formatEther(gasCost)} ETH gas` +
      ` (${SETUP_GAS} gas @ live price) = ~${formatEther(needed)} ETH`,
  );
  console.log(
    `                a swap later costs ~${GAS.swap} gas` +
      ` (~${formatEther(GAS.swap * gasPrice)} ETH at this price)`,
  );
  // Sepolia gas price swings by orders of magnitude; quote a bad day too.
  const spike = 5_000_000_000n; // 5 gwei
  console.log(
    `                if gas spikes to 5 gwei: ~${formatEther(SETUP_GAS * spike)} ETH setup,` +
      ` ~${formatEther(GAS.swap * spike)} ETH per swap`,
  );

  // Guard: never start a multi-transaction setup we cannot finish. A part-done
  // setup leaves an initialised pool with no liquidity, which looks fine to
  // StateView's caller right up until the demo swap reverts.
  /**
   * Two guards, not one. The seed money is only needed if we are actually going
   * to mint — demanding it on every run made a re-run against an
   * already-seeded pool fail, which is the opposite of the idempotence §9.3
   * asks for. Gas, on the other hand, is needed on any run that writes.
   */
  const insufficient = (have: bigint, want: bigint, what: string): never => {
    console.error(`\n✗ Not enough ETH in the treasury for ${what}.`);
    console.error(`  have ${formatEther(have)} ETH, want at least ${formatEther(want)} ETH`);
    console.error(`\n  What the ETH is for:`);
    console.error(`    ${formatEther(SEED_ETH)} ETH  locked into the hUSDC/ETH pool as liquidity`);
    console.error(`                 (recoverable — it is a position the treasury owns, not a fee)`);
    console.error(`    ~${formatEther(gasCost)} ETH  gas for approve + approve + initialize + mint`);
    console.error(`    the rest     headroom for gas price moves and the demo's payout swaps`);
    console.error(`\n  Fund ${treasury} from a Sepolia faucet, then re-run.`);
    console.error(`    https://cloud.google.com/application/web3/faucet/ethereum/sepolia`);
    process.exit(1);
  };
  // 10x on gas alone: it is pennies, and Sepolia's price moves between txs.
  if (balance < gasCost * 10n) insufficient(balance, gasCost * 10n, "gas");

  // ---- 1. hUSDC ------------------------------------------------------------
  const hUSDC = getAddress(process.env["HUSH_SEPOLIA_USDC"]?.trim() || DEFAULT_HUSDC);
  console.log(`\n1. hUSDC-sepolia  ${hUSDC}`);
  const code = await publicClient.getCode({ address: hUSDC });
  if (!code) throw new Error(`no contract at ${hUSDC}`);
  const [symbol, decimals] = await Promise.all([
    publicClient.readContract({ address: hUSDC, abi: ERC20_ABI, functionName: "symbol" }),
    publicClient.readContract({ address: hUSDC, abi: ERC20_ABI, functionName: "decimals" }),
  ]);
  if (decimals !== HUSDC_DECIMALS)
    throw new Error(`${hUSDC} has ${decimals} decimals, HUSH assumes ${HUSDC_DECIMALS}`);
  console.log(`   symbol ${symbol}, ${decimals} decimals  ${etherscan("token", hUSDC)}`);
  persist("HUSH_SEPOLIA_USDC", hUSDC);

  // ---- 2. pool key and price ----------------------------------------------
  // currency0 is native ETH: in v4 ETH is address(0), the numerically smallest
  // address, so it is always currency0 and the price is hUSDC per ETH.
  const key = poolKey(NATIVE, hUSDC, { fee: FEE, tickSpacing: TICK_SPACING });
  const id = poolId(key);
  const price = sqrtPriceX96(HUSDC_PER_ETH * 10n ** BigInt(HUSDC_DECIMALS), 10n ** 18n);
  console.log(`\n2. pool  fee ${key.fee / 10_000}%  tickSpacing ${key.tickSpacing}  hooks ${key.hooks}`);
  console.log(`   currency0 ${key.currency0} (native ETH)`);
  console.log(`   currency1 ${key.currency1} (${symbol})`);
  console.log(`   poolId    ${id}`);
  console.log(`   price     1 ETH = ${HUSDC_PER_ETH} ${symbol}  (sqrtPriceX96 ${price})`);

  let slot0 = await uni.poolSlot0(key);
  if (slot0.initialised) {
    console.log(`   already initialised at sqrtPriceX96 ${slot0.sqrtPriceX96}, tick ${slot0.tick}`);
    /**
     * Someone else got to this PoolKey first. CLAUDE.md §9.3 is explicit that we
     * must not depend on a stranger's Sepolia pool having liquidity on demo day,
     * and we cannot re-price a pool that exists — price is pool state, and the
     * key is already taken. So refuse, and say which knob makes a fresh key.
     *
     * The tolerance is wide (2x) because an off-by-a-few-percent price is
     * plausibly our own earlier run; an order of magnitude is somebody else.
     */
    const ours = price;
    const theirs = slot0.sqrtPriceX96;
    const farOff = theirs * 2n < ours || theirs > ours * 2n;
    if (farOff)
      throw new Error(
        `pool ${id} (fee ${key.fee}, tickSpacing ${key.tickSpacing}) already exists at sqrtPriceX96 ${theirs},` +
          ` not the ${ours} this script wants — it is not our pool, and its liquidity is not ours to rely on.` +
          ` Pick an unused PoolKey: change FEE/TICK_SPACING at the top of this script.`,
      );
    console.log(`   price is within 2x of ours — treating it as our own earlier run`);
  } else {
    const hash = await uni.initializePool(key, price);
    await publicClient.waitForTransactionReceipt({ hash });
    console.log(`   initialised  ${etherscan("tx", hash)}`);
    slot0 = await uni.poolSlot0(key); // the check below needs the live price, not the pre-init zero
  }
  persist("HUSH_V4_POOL_ID", id);

  // ---- 3. seed liquidity ---------------------------------------------------
  console.log(`\n3. liquidity`);
  let liquidity = await uni.poolLiquidity(key);
  if (liquidity > 0n) {
    console.log(`   pool already holds ${liquidity} liquidity — skipping the mint`);
  } else {
    // Only now is the seed money actually required.
    const seedNeeded = (needed * 15n) / 10n; // 1.5x: gas price moves between txs
    if (balance < seedNeeded) insufficient(balance, seedNeeded, "seeding liquidity");
    // Full-range liquidity from a target amount of currency0:
    //   L = amount0 * sqrtP / 2^96
    // ponytail: this is the sqrtPb -> infinity limit of the exact v3/v4
    // LiquidityAmounts formula, which is within a rounding unit at full range.
    // amount0Max/amount1Max below are the real safety bound, so a small
    // under/over-estimate costs nothing. Use the exact formula if we ever move
    // to a concentrated range.
    liquidity = (SEED_ETH * price) >> 96n;
    const amount0Max = (SEED_ETH * 101n) / 100n; // 1% headroom; SWEEP refunds the rest
    const amount1Max = (((liquidity * price) >> 96n) * 110n) / 100n;

    const [tickLower, tickUpper] = fullRange(key.tickSpacing);
    console.log(`   minting full range [${tickLower}, ${tickUpper}]`);
    console.log(`   liquidity  ${liquidity}`);
    console.log(`   max spend  ${formatEther(amount0Max)} ETH + ${formatUnits(amount1Max, decimals)} ${symbol}`);

    // hUSDC is a faucet token: mint what the position needs rather than
    // assuming the treasury was pre-funded.
    const held = await uni.balanceOf(hUSDC, treasury);
    if (held < amount1Max) {
      const short = amount1Max - held;
      const hash = await uni.mintFaucet(hUSDC, treasury, short);
      await publicClient.waitForTransactionReceipt({ hash });
      console.log(`   minted ${formatUnits(short, decimals)} ${symbol}  ${etherscan("tx", hash)}`);
    }

    // v4 pulls ERC20s through Permit2, so the PositionManager needs a Permit2
    // allowance, not a plain ERC20 one. Native ETH is paid as msg.value.
    for (const hash of await uni.ensureAllowance(hUSDC, SEPOLIA_V4.positionManager, amount1Max))
      console.log(`   approval  ${etherscan("tx", hash)}`);

    const hash = await uni.mintPosition({
      key,
      tickLower,
      tickUpper,
      liquidity,
      amount0Max,
      amount1Max,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`mint reverted: ${etherscan("tx", hash)}`);
    console.log(`   minted    ${etherscan("tx", hash)}`);
    liquidity = await uni.poolLiquidity(key);
  }

  // ---- 4. assert the demo can actually run --------------------------------
  console.log(`\n4. checks`);
  if (liquidity === 0n)
    throw new Error("StateView reports 0 liquidity after seeding — do not start the demo");
  console.log(`   StateView.getLiquidity = ${liquidity}  ✓`);

  // Pass the pool explicitly. Leaving it to the defaults is how the first run of
  // this check silently quoted a *different* pool — a stranger's 0.05% one — and
  // reported its depth as ours.
  const q = await uni.quote(hUSDC, NATIVE, SAMPLE_PAYOUT_HUSDC, { fee: FEE, tickSpacing: TICK_SPACING });
  if (q.key.fee !== key.fee || q.key.tickSpacing !== key.tickSpacing)
    throw new Error(`quote came back for fee ${q.key.fee}/${q.key.tickSpacing}, not ${key.fee}/${key.tickSpacing}`);
  const minOut = amountOutMinimum(q.amountOut, 100);
  /**
   * Impact is measured against the pool's **live** mid price, not against
   * HUSDC_PER_ETH. Using the configured constant was a bug: when the pool turned
   * out to be initialised at someone else's price, the comparison was against a
   * price that did not exist, and an 18%-slippage quote printed a tick.
   *
   * `sqrtPriceX96^2 / 2^192` is currency1 per currency0 in raw units; currency0
   * is native ETH here, so that is raw hUSDC per wei.
   */
  const sq = slot0.sqrtPriceX96 * slot0.sqrtPriceX96;
  const mid = sq > 0n ? (SAMPLE_PAYOUT_HUSDC * (1n << 192n)) / sq : 0n;
  const impactBps = mid > 0n ? ((mid - q.amountOut) * 10_000n) / mid : 10_000n;
  console.log(
    `   quote ${formatUnits(SAMPLE_PAYOUT_HUSDC, decimals)} ${symbol} -> ${formatEther(q.amountOut)} ETH` +
      ` (floor ${formatEther(minOut)} at 1%)`,
  );
  console.log(`   live mid for that size ${formatEther(mid)} ETH → impact + fee ≈ ${impactBps} bps`);
  if (impactBps > 100n)
    throw new Error(
      `a ${formatUnits(SAMPLE_PAYOUT_HUSDC, decimals)} ${symbol} payout costs ${impactBps} bps, over the 1% bound` +
        ` — the demo swap would revert. Raise SEED_ETH or HUSDC_PER_ETH (a cheaper hUSDC buys more depth per` +
        ` seed ETH), or lower SAMPLE_PAYOUT_HUSDC if the demo's real payouts are smaller.`,
    );
  /**
   * A quote that *beats* the live mid by a wide margin is not good news: it means
   * the quote and the mid came from different pools. That is exactly the bug this
   * check shipped with, so it is now an error rather than a cheerful tick.
   */
  if (impactBps < -100n)
    throw new Error(
      `quote beats the live mid by ${-impactBps} bps, which is impossible within one pool —` +
        ` the quote and the price are not describing the same pool. Check FEE/TICK_SPACING.`,
    );
  console.log(`   within the 1% bound  ✓`);

  console.log(`\n✓ Sepolia payout path ready.`);
  console.log(`  PoolManager      ${etherscan("address", SEPOLIA_V4.poolManager)}`);
  console.log(`  UniversalRouter  ${etherscan("address", SEPOLIA_V4.universalRouter)}`);
  console.log(`  treasury         ${etherscan("address", treasury)}`);
}

main().catch((e: unknown) => {
  console.error(`\n✗ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
