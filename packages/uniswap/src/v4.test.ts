import { describe, expect, it } from "vitest";
import { decodeAbiParameters, encodeAbiParameters, getAddress, keccak256, zeroAddress } from "viem";
import {
  DEFAULT_FEE,
  DEFAULT_TICK_SPACING,
  fullRange,
  MAX_SLIPPAGE_BPS,
  NATIVE,
  amountOutMinimum,
  encodeExactInSingle,
  isZeroForOne,
  isqrt,
  poolId,
  poolKey,
  sqrtPriceX96,
} from "./v4.js";

// Two Sepolia addresses that happen to sort the "wrong" way under a naive
// checksummed-string comparison: 0x240b... is numerically lower than 0xA0b8...,
// but EIP-55 checksumming puts 'A' (0x41) below '2'... no — it puts uppercase
// letters below digits' successors in ways that flip pairs like this one.
const USDC = getAddress("0x240b0316df57887dbbe58b586508b19e633a14aa");
const AAVE_USDC = getAddress("0x1c7d4b196cb0c7b01d743fbc6116a902379c7238");

describe("poolKey currency ordering", () => {
  it("sorts the pair numerically, whichever way it is handed in", () => {
    const a = poolKey(USDC, AAVE_USDC);
    const b = poolKey(AAVE_USDC, USDC);
    expect(a).toEqual(b);
    expect(BigInt(a.currency0)).toBeLessThan(BigInt(a.currency1));
  });

  it("always makes native ETH currency0, because address(0) is numerically smallest", () => {
    const k = poolKey(USDC, NATIVE);
    expect(k.currency0).toBe(zeroAddress);
    expect(k.currency1).toBe(USDC);
  });

  it("sorts on raw value, not on the checksummed string", () => {
    // The bug this guards against, with a pair that actually triggers it.
    // EIP-55 checksumming mixes case, and ASCII puts every uppercase letter
    // (0x41-0x5a) below every lowercase one (0x61-0x7a). So comparing the
    // checksummed strings orders these two backwards.
    const lower = getAddress("0x0a00000000000000000000000000000000001234");
    const higher = getAddress("0x0B00000000000000000000000000000000005678");
    expect(BigInt(lower)).toBeLessThan(BigInt(higher));
    expect(lower > higher).toBe(true); // <- the naive comparison, and it is wrong

    for (const [x, y] of [
      [lower, higher],
      [higher, lower],
    ] as const) {
      const k = poolKey(x, y);
      expect(k.currency0).toBe(lower);
      expect(k.currency1).toBe(higher);
      expect(BigInt(k.currency0)).toBeLessThan(BigInt(k.currency1));
    }
  });

  it("refuses a pool of one currency with itself", () => {
    expect(() => poolKey(USDC, USDC)).toThrow(/two different currencies/);
  });

  it("rejects nonsense fee and tickSpacing", () => {
    expect(() => poolKey(USDC, NATIVE, { fee: 1_000_001 })).toThrow(/fee/);
    expect(() => poolKey(USDC, NATIVE, { fee: 3000.5 })).toThrow(/fee/);
    expect(() => poolKey(USDC, NATIVE, { tickSpacing: 0 })).toThrow(/tickSpacing/);
  });

  it("defaults to the hookless 0.30% / 60 pool HUSH uses", () => {
    const k = poolKey(USDC, NATIVE);
    expect(k.fee).toBe(DEFAULT_FEE);
    expect(k.tickSpacing).toBe(DEFAULT_TICK_SPACING);
    expect(k.hooks).toBe(zeroAddress);
  });
});

describe("poolId", () => {
  const key = poolKey(USDC, NATIVE);

  it("is keccak256(abi.encode(poolKey)) — v4-core PoolId.sol toId()", () => {
    // Independent re-derivation: 5 words of the struct, hashed. If the ABI
    // param list in v4.ts ever drifts (an extra field, a wrong width) this
    // breaks, which is the point.
    const manual = keccak256(
      encodeAbiParameters(
        [
          { type: "address" },
          { type: "address" },
          { type: "uint24" },
          { type: "int24" },
          { type: "address" },
        ],
        [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
      ),
    );
    expect(poolId(key)).toBe(manual);
  });

  it("hashes a 5-word (160 byte) encoding — PoolKey is fully static", () => {
    const encoded = encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "uint24" },
        { type: "int24" },
        { type: "address" },
      ],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
    );
    expect((encoded.length - 2) / 2).toBe(160);
  });

  it("changes when any field changes, so a wrong fee cannot hit the right pool", () => {
    // Explicit values on both sides: comparing against the defaults would stop
    // testing anything the day a default changes to one of these.
    const base = poolId(poolKey(USDC, NATIVE, { fee: 500, tickSpacing: 10 }));
    expect(poolId(poolKey(USDC, NATIVE, { fee: 3000, tickSpacing: 10 }))).not.toBe(base);
    expect(poolId(poolKey(USDC, NATIVE, { fee: 500, tickSpacing: 60 }))).not.toBe(base);
    expect(poolId(poolKey(USDC, NATIVE, { fee: 500, tickSpacing: 10, hooks: USDC }))).not.toBe(base);
  });

  it("is order-independent only because poolKey sorts first", () => {
    expect(poolId(poolKey(NATIVE, USDC))).toBe(poolId(key));
  });
});

describe("isZeroForOne", () => {
  const key = poolKey(USDC, NATIVE); // currency0 = ETH, currency1 = USDC

  it("is true when selling currency0", () => {
    expect(isZeroForOne(key, NATIVE)).toBe(true);
  });
  it("is false when selling currency1", () => {
    expect(isZeroForOne(key, USDC)).toBe(false);
  });
  it("throws for a currency that is not in the pool", () => {
    expect(() => isZeroForOne(key, AAVE_USDC)).toThrow(/not in pool/);
  });
});

describe("amountOutMinimum", () => {
  it("takes the slippage off the quote", () => {
    expect(amountOutMinimum(1_000_000n, 100)).toBe(990_000n); // 1%
    expect(amountOutMinimum(1_000_000n, 50)).toBe(995_000n);
  });

  it("defaults to 1% per CLAUDE.md §9.3", () => {
    expect(amountOutMinimum(1_000_000n)).toBe(990_000n);
  });

  it("0 bps means the quote exactly", () => {
    expect(amountOutMinimum(1_000_000n, 0)).toBe(1_000_000n);
  });

  it("rounds down, never up", () => {
    // 999 * 9900 / 10000 = 989.01 -> 989
    expect(amountOutMinimum(999n, 100)).toBe(989n);
  });

  it("never returns 0 — a 0 floor authorises a swap that returns nothing", () => {
    // 1 * 9900 / 10000 floors to 0; must be clamped to a real bound.
    expect(amountOutMinimum(1n, 100)).toBe(1n);
    expect(amountOutMinimum(5n, 1000)).toBe(4n);
    for (const q of [1n, 2n, 3n, 7n, 99n]) expect(amountOutMinimum(q, MAX_SLIPPAGE_BPS)).toBeGreaterThan(0n);
  });

  it("refuses a zero or negative quote instead of swapping blind", () => {
    expect(() => amountOutMinimum(0n, 100)).toThrow(/no liquidity/);
    expect(() => amountOutMinimum(-1n, 100)).toThrow(/no liquidity/);
  });

  it("caps the slippage a caller may ask for", () => {
    expect(() => amountOutMinimum(1_000_000n, MAX_SLIPPAGE_BPS + 1)).toThrow(/maxSlippageBps/);
    expect(() => amountOutMinimum(1_000_000n, 10_000)).toThrow(/maxSlippageBps/);
    expect(() => amountOutMinimum(1_000_000n, -1)).toThrow(/maxSlippageBps/);
    expect(() => amountOutMinimum(1_000_000n, 1.5)).toThrow(/maxSlippageBps/);
  });

  it("holds at the boundary", () => {
    expect(amountOutMinimum(1_000_000n, MAX_SLIPPAGE_BPS)).toBe(900_000n);
  });
});

describe("encodeExactInSingle", () => {
  const key = poolKey(USDC, NATIVE);
  const RECIPIENT = getAddress("0x00000000000000000000000000000000000000de");

  const call = () =>
    encodeExactInSingle({
      key,
      zeroForOne: false, // selling USDC (currency1) for ETH (currency0)
      amountIn: 300_000_000n,
      amountOutMinimum: 123n,
      recipient: RECIPIENT,
      deadline: 1_800_000_000n,
    });

  it("uses the V4_SWAP command", () => {
    expect(call().commands).toBe("0x10");
  });

  it("encodes SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE in that order", () => {
    const [actions] = decodeAbiParameters(
      [{ type: "bytes" }, { type: "bytes[]" }],
      call().inputs[0],
    );
    expect(actions).toBe("0x060c0e");
  });

  it("encodes the 6-field ExactInputSingleParams the deployed Sepolia router requires", () => {
    // Regression guard. The 5-field struct (no minHopPriceX36) is what most
    // tutorials and @uniswap/v4-sdk's default URVersion.V2_0 emit, and the
    // Sepolia Universal Router 2.1.2 rejects it. Verified by eth_call: 5 fields
    // revert, 6 fields reach the PoolManager.
    const [, params] = decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], call().inputs[0]);
    const [swap] = decodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            {
              name: "poolKey",
              type: "tuple",
              components: [
                { name: "currency0", type: "address" },
                { name: "currency1", type: "address" },
                { name: "fee", type: "uint24" },
                { name: "tickSpacing", type: "int24" },
                { name: "hooks", type: "address" },
              ],
            },
            { name: "zeroForOne", type: "bool" },
            { name: "amountIn", type: "uint128" },
            { name: "amountOutMinimum", type: "uint128" },
            { name: "minHopPriceX36", type: "uint256" },
            { name: "hookData", type: "bytes" },
          ],
        },
      ],
      params[0]!,
    );
    expect(swap.poolKey).toEqual(key);
    expect(swap.zeroForOne).toBe(false);
    expect(swap.amountIn).toBe(300_000_000n);
    expect(swap.amountOutMinimum).toBe(123n);
    expect(swap.minHopPriceX36).toBe(0n); // disables the per-hop check
    expect(swap.hookData).toBe("0x");

    // The struct is offset-prefixed (abi.encode of one dynamic tuple), because
    // v4's CalldataDecoder locates it via `calldataload(params.offset)`.
    // 12 words: 1 offset + 5 poolKey + 4 scalars + bytes offset + bytes length.
    expect((params[0]!.length - 2) / 2).toBe(12 * 32);
  });

  it("settles the input currency capped at amountIn, and takes the output to the recipient", () => {
    const [, params] = decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], call().inputs[0]);
    const [settleCurrency, maxAmount] = decodeAbiParameters(
      [{ type: "address" }, { type: "uint256" }],
      params[1]!,
    );
    expect(settleCurrency).toBe(key.currency1); // we are paying USDC
    expect(maxAmount).toBe(300_000_000n); // a cap on what can be pulled from us

    const [takeCurrency, recipient, amount] = decodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint256" }],
      params[2]!,
    );
    expect(takeCurrency).toBe(key.currency0); // ETH out
    expect(recipient).toBe(RECIPIENT); // router pays the neighbour directly
    expect(amount).toBe(0n); // OPEN_DELTA: the whole output
  });

  it("flips the settle/take currencies with the direction", () => {
    const c = encodeExactInSingle({
      key,
      zeroForOne: true,
      amountIn: 10n ** 15n,
      amountOutMinimum: 1n,
      recipient: RECIPIENT,
      deadline: 1n,
    });
    const [, params] = decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], c.inputs[0]);
    const [settleCurrency] = decodeAbiParameters([{ type: "address" }, { type: "uint256" }], params[1]!);
    expect(settleCurrency).toBe(key.currency0);
  });

  it("refuses a zero minimum, a zero amount, or the zero recipient", () => {
    const base = { key, zeroForOne: false, amountIn: 1n, amountOutMinimum: 1n, recipient: RECIPIENT, deadline: 1n };
    expect(() => encodeExactInSingle({ ...base, amountOutMinimum: 0n })).toThrow(/amountOutMinimum/);
    expect(() => encodeExactInSingle({ ...base, amountIn: 0n })).toThrow(/amountIn/);
    expect(() => encodeExactInSingle({ ...base, recipient: zeroAddress })).toThrow(/zero address/);
  });
});

describe("price maths", () => {
  it("isqrt is the integer floor of the square root", () => {
    expect(isqrt(0n)).toBe(0n);
    expect(isqrt(1n)).toBe(1n);
    expect(isqrt(15n)).toBe(3n);
    expect(isqrt(16n)).toBe(4n);
    expect(isqrt(10n ** 36n)).toBe(10n ** 18n);
    expect(isqrt(2n ** 192n)).toBe(2n ** 96n);
  });

  it("sqrtPriceX96 is sqrt(amount1/amount0) << 96", () => {
    // 1 ETH (1e18 wei, currency0) = 1,000,000 hUSDC (1e12 raw at 6dp, currency1)
    // price = 1e-6, sqrt = 1e-3, so sqrtPriceX96 = 2^96 / 1000.
    const p = sqrtPriceX96(10n ** 12n, 10n ** 18n);
    expect(p).toBe((1n << 96n) / 1000n);
  });

  it("a 1:1 pool sits at exactly 2^96", () => {
    expect(sqrtPriceX96(10n ** 18n, 10n ** 18n)).toBe(1n << 96n);
  });

  it("rejects zero amounts rather than returning a 0 price", () => {
    expect(() => sqrtPriceX96(0n, 10n ** 18n)).toThrow();
    expect(() => sqrtPriceX96(10n ** 18n, 0n)).toThrow();
  });

  it("full-range ticks are aligned to any tickSpacing and inside v4's ±887272 limit", () => {
    // Must be a multiple of the spacing and strictly inside v4's ±887272, for
    // every spacing we might use — a position whose bounds are not aligned is
    // rejected, and one outside the tick range silently excludes the price.
    for (const spacing of [1, 10, 60, 200, DEFAULT_TICK_SPACING]) {
      const [lower, upper] = fullRange(spacing);
      expect(Math.abs(lower % spacing)).toBe(0); // abs: -0 is not +0 under Object.is
      expect(Math.abs(upper % spacing)).toBe(0);
      expect(lower).toBeGreaterThanOrEqual(-887272);
      expect(upper).toBeLessThanOrEqual(887272);
      expect(upper).toBe(-lower);
      // and the widest such multiple, not merely a safe one
      expect(upper + spacing).toBeGreaterThan(887272);
    }
    expect(() => fullRange(0)).toThrow();
  });
});
