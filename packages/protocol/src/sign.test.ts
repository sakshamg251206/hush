import { describe, expect, it } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { canonical, sign, verify } from "./sign.js";
import type { Unsigned } from "./messages.js";

const pk = generatePrivateKey();
const agent = privateKeyToAccount(pk).address;

const quote = (): Unsigned => ({
  v: 1,
  type: "QUOTE",
  dealId: "deal-1",
  from: "402.skyline.eth",
  to: "302.skyline.eth",
  ts: "2026-12-05T16:30:00.000Z",
  body: { price: 150_000_000, currency: "USDC", reason: "early start tomorrow" },
});

describe("canonical", () => {
  it("is key-order independent", () => {
    expect(canonical({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe('{"a":[2,{"c":4,"d":3}],"b":1}');
    expect(canonical({ a: 1, b: 2 })).toBe(canonical({ b: 2, a: 1 }));
  });
  it("drops undefined so optional fields don't change the bytes", () => {
    expect(canonical({ a: 1, to: undefined })).toBe('{"a":1}');
  });
});

describe("verify", () => {
  it("accepts a message signed by the expected agent", async () => {
    const res = await verify(await sign(quote(), pk), agent);
    expect(res.ok).toBe(true);
  });

  it("rejects a signature from another key", async () => {
    const res = await verify(await sign(quote(), generatePrivateKey()), agent);
    expect(res).toMatchObject({ ok: false });
    expect(res.ok === false && res.error).toContain("signature");
  });

  it("rejects a tampered price even though the signature is well-formed", async () => {
    const signed = await sign(quote(), pk);
    const res = await verify({ ...signed, body: { ...signed.body, price: 1 } }, agent);
    expect(res.ok).toBe(false);
  });

  it("rejects unsigned and unknown-type messages", async () => {
    const { sig, ...unsigned } = await sign(quote(), pk);
    expect((await verify(unsigned, agent)).ok).toBe(false);
    expect((await verify({ ...(await sign(quote(), pk)), type: "NONSENSE" }, agent)).ok).toBe(false);
  });

  it("rejects a REQUEST whose window ends before it starts", async () => {
    const bad: Unsigned = {
      ...quote(),
      type: "REQUEST",
      body: { start: "2026-12-05T22:00:00.000Z", end: "2026-12-05T21:00:00.000Z", maxDb: 85, kind: "party" },
    } as Unsigned;
    await expect(sign(bad, pk)).rejects.toThrow();
  });
});
