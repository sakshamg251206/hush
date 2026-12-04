import { describe, expect, it } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { canonical, messageId, sign, verify, MAX_SKEW_MS } from "./sign.js";
import type { Unsigned } from "./messages.js";

const pk = generatePrivateKey();
const agent = privateKeyToAccount(pk).address;
const NOW_ISO = "2026-12-05T16:30:00.000Z";
const NOW = Date.parse(NOW_ISO);

const quote = (): Unsigned => ({
  v: 1,
  type: "QUOTE",
  dealId: "deal-1",
  from: "402.skyline.eth",
  to: "302.skyline.eth",
  ts: NOW_ISO,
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
    const res = await verify(await sign(quote(), pk), agent, { now: NOW });
    expect(res.ok).toBe(true);
  });

  it("rejects a signature from another key", async () => {
    const res = await verify(await sign(quote(), generatePrivateKey()), agent, { now: NOW });
    expect(res).toMatchObject({ ok: false });
    expect(res.ok === false && res.error).toContain("signature");
  });

  it("rejects a tampered price even though the signature is well-formed", async () => {
    const signed = await sign(quote(), pk);
    const res = await verify({ ...signed, body: { ...signed.body, price: 1 } }, agent, { now: NOW });
    expect(res.ok).toBe(false);
  });

  it("rejects unsigned and unknown-type messages", async () => {
    const { sig, ...unsigned } = await sign(quote(), pk);
    expect((await verify(unsigned, agent, { now: NOW })).ok).toBe(false);
    expect((await verify({ ...(await sign(quote(), pk)), type: "NONSENSE" }, agent, { now: NOW })).ok).toBe(false);
  });

  it("rejects a stale message, so a replay off the public topic dies", async () => {
    const signed = await sign(quote(), pk);
    const res = await verify(signed, agent, { now: NOW + MAX_SKEW_MS + 1_000 });
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toContain("freshness");
    expect((await verify(signed, agent, { now: NOW + MAX_SKEW_MS - 1_000 })).ok).toBe(true);
  });

  it("rejects a future-dated message too", async () => {
    expect((await verify(await sign(quote(), pk), agent, { now: NOW - MAX_SKEW_MS - 1_000 })).ok).toBe(false);
  });

  it("requires `to` on a directed message but not on a broadcast", async () => {
    const { to, ...noTo } = quote();
    await expect(sign(noTo as Unsigned, pk)).rejects.toThrow();
    const request: Unsigned = {
      ...noTo,
      type: "REQUEST",
      body: { start: "2026-12-05T22:00:00.000Z", end: "2026-12-06T01:00:00.000Z", maxDb: 85, kind: "party" },
    } as Unsigned;
    expect((await verify(await sign(request, pk), agent, { now: NOW })).ok).toBe(true);
  });

  it("rejects a directed message addressed to another flat", async () => {
    const signed = await sign(quote(), pk);
    expect((await verify(signed, agent, { now: NOW, as: "302.skyline.eth" })).ok).toBe(true);
    const res = await verify(signed, agent, { now: NOW, as: "502.skyline.eth" });
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toContain("recipient");
  });

  it("messageId ignores the signature, so a malleable re-sign can't dodge dedupe", async () => {
    const unsigned = quote();
    const a = await sign(unsigned, pk);
    expect(messageId(a)).toBe(messageId(unsigned));
    // same content, signature bytes mangled: still the same id
    expect(messageId({ ...a, sig: `0x${"ab".repeat(65)}` as const })).toBe(messageId(a));
    expect(messageId({ ...unsigned, dealId: "deal-2" })).not.toBe(messageId(a));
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
