import { describe, expect, it } from "vitest";
import { encodeFunctionData, namehash, toHex } from "viem";
import {
  dnsEncode,
  parseFlat,
  parseFlatList,
  setterGrant,
  FLAT_KEYS,
  Payout,
  Rep,
  ethLabelOf,
} from "./index.js";
import { resolverAbi, ROLE_SET_TEXT, ROLE_SET_ADDRESS } from "./chain.js";

// A valid set of records for 402, used as the baseline every bad case mutates.
const good = {
  agent: "0x1111111111111111111111111111111111111111",
  hedera: "0.0.123456",
  quiet: '{"weekday":"22:30-07:00","weekend":"00:30-09:00"}',
  floor: "150",
  ceiling: "800",
  dnd: '["2026-12-07","2026-12-08"]',
  payout: '{"chain":"sepolia","token":"ETH"}',
  endpoint: "hcs://0.0.789/402",
  rep: '{"deals":7,"kept":7,"violations":0}',
  // No `hush.owner`: an unclaimed flat still has to parse, so the happy-path
  // fixture is the one without it.
} satisfies Partial<Record<keyof typeof FLAT_KEYS, string>>;

const flat = (patch: Partial<typeof good> = {}) => parseFlat("402.hush-skyline.eth", { ...good, ...patch });

describe("dnsEncode", () => {
  it("length-prefixes every label and terminates with a zero byte", () => {
    // 03 "402" 03 "eth" 00
    expect(dnsEncode("402.eth")).toBe(toHex(new Uint8Array([3, 52, 48, 50, 3, 101, 116, 104, 0])));
  });

  it("encodes the real building name", () => {
    const encoded = dnsEncode("402.hush-skyline.eth");
    expect(encoded).toBe("0x03343032" + "0c" + Buffer.from("hush-skyline").toString("hex") + "03657468" + "00");
    // 1 + 3 + 1 + 12 + 1 + 3 + 1 terminator
    expect((encoded.length - 2) / 2).toBe(22);
  });

  it("is not a namehash — the two must never be confused, setters want this one", () => {
    expect(dnsEncode("402.hush-skyline.eth")).not.toBe(namehash("402.hush-skyline.eth"));
  });

  it("normalises before encoding, so a mixed-case name hits the same record", () => {
    expect(dnsEncode("402.Hush-Skyline.ETH")).toBe(dnsEncode("402.hush-skyline.eth"));
  });

  it("encodes the root name as a single zero byte (the shared-defaults slot)", () => {
    expect(dnsEncode("")).toBe("0x00");
  });

  it("rejects an empty label rather than writing to the wrong name", () => {
    expect(() => dnsEncode("402..eth")).toThrow(/empty label/);
  });

  it("rejects a label over 255 bytes instead of silently substituting a labelhash", () => {
    expect(() => dnsEncode(`${"a".repeat(256)}.eth`)).toThrow(/max 255/);
  });
});

describe("parseFlat", () => {
  it("decodes a well-formed flat", () => {
    const f = flat();
    // §4.1 writes the record in whole USDC; everything downstream is minor units.
    expect(f.floor).toBe(150_000_000);
    expect(f.quiet.weekday).toBe("22:30-07:00");
    expect(f.payout).toEqual({ chain: "sepolia", token: "ETH" });
    expect(f.dnd).toEqual(["2026-12-07", "2026-12-08"]);
  });

  it("names every missing record, so a half-configured flat is diagnosable", () => {
    const { agent, rep, ...rest } = good;
    expect(() => parseFlat("301.hush-skyline.eth", rest)).toThrow(/hush\.agent, hush\.rep/);
  });

  it("treats an empty-string record as missing (that is what a cleared record reads as)", () => {
    expect(() => flat({ agent: "" })).toThrow(/missing ENS text record\(s\) hush\.agent/);
  });

  it("rejects malformed JSON with the key that is broken", () => {
    expect(() => flat({ payout: "{not json" })).toThrow(/hush\.payout is not valid JSON/);
  });

  it("rejects an agent address that is not an address — this key authorises signatures", () => {
    expect(() => flat({ agent: "0xdeadbeef" })).toThrow(/hush\.agent: not an EVM address/);
  });

  it("rejects a Hedera id that is not 0.0.x — this is a payout destination", () => {
    expect(() => flat({ hedera: "123456" })).toThrow(/hush\.hedera/);
  });

  it("rejects an unknown payout chain rather than defaulting to one", () => {
    expect(() => flat({ payout: '{"chain":"solana","token":"SOL"}' })).toThrow(/hush\.payout/);
  });

  it("rejects a payout token the chain does not support", () => {
    expect(() => flat({ payout: '{"chain":"hedera","token":"ETH"}' })).toThrow(/hush\.payout/);
  });

  it("rejects extra keys in payout, so a stray field cannot be mistaken for an instruction", () => {
    expect(() => flat({ payout: '{"chain":"sepolia","token":"ETH","recipient":"0xattacker"}' })).toThrow(/hush\.payout/);
  });

  it("rejects a negative floor", () => {
    expect(() => flat({ floor: "-1" })).toThrow(/hush\.floor/);
  });

  it("accepts a fractional record price and converts it to whole minor units", () => {
    // 150.50 USDC is a perfectly reasonable thing to write in a public record.
    expect(flat({ floor: "150.5" }).floor).toBe(150_500_000);
    // Sub-minor-unit precision cannot survive, so it is rounded, not truncated.
    expect(flat({ floor: "0.0000004" }).floor).toBe(0);
  });

  it("rejects a non-numeric price instead of silently pricing at NaN", () => {
    expect(() => flat({ ceiling: "lots" })).toThrow(/hush\.ceiling/);
  });

  it("rejects ceiling below floor — the guardrails would otherwise have no valid band", () => {
    expect(() => flat({ floor: "800", ceiling: "150" })).toThrow(/ceiling must be >= .*floor/);
  });

  it("rejects an out-of-range quiet window", () => {
    expect(() => flat({ quiet: '{"weekday":"25:00-07:00","weekend":"00:30-09:00"}' })).toThrow(/hush\.quiet/);
  });

  it("rejects a quiet record missing a half of the week", () => {
    expect(() => flat({ quiet: '{"weekday":"22:30-07:00"}' })).toThrow(/hush\.quiet/);
  });

  it("rejects a non-ISO date in dnd", () => {
    expect(() => flat({ dnd: '["7 Dec 2026"]' })).toThrow(/hush\.dnd/);
  });

  it("accepts an empty dnd list", () => {
    expect(flat({ dnd: "[]" }).dnd).toEqual([]);
  });

  it("rejects a rep claiming more kept deals than deals", () => {
    expect(() => flat({ rep: '{"deals":2,"kept":5,"violations":0}' })).toThrow(/kept cannot exceed deals/);
  });

  it("rejects a rep that is a JSON scalar rather than an object", () => {
    expect(() => flat({ rep: "7" })).toThrow(/hush\.rep/);
  });
});

describe("parseFlatList", () => {
  it("expands labels into full names", () => {
    expect(parseFlatList("hush-skyline.eth", "402,302,301")).toEqual([
      "402.hush-skyline.eth",
      "302.hush-skyline.eth",
      "301.hush-skyline.eth",
    ]);
  });

  it("tolerates whitespace and trailing commas", () => {
    expect(parseFlatList("b.eth", " 402 , 302 ,")).toEqual(["402.b.eth", "302.b.eth"]);
  });

  it("de-duplicates, so a flat cannot be billed or polled twice", () => {
    expect(parseFlatList("b.eth", "402,402,302")).toEqual(["402.b.eth", "302.b.eth"]);
  });

  it("throws on an empty or unset record instead of returning no neighbours", () => {
    expect(() => parseFlatList("b.eth", "")).toThrow(/hush\.flats is empty/);
    expect(() => parseFlatList("b.eth", undefined)).toThrow(/hush\.flats is empty/);
  });

  it("rejects a label that is not a valid ENS label", () => {
    // A dot here would mean the host silently negotiates with a name outside the building.
    expect(() => parseFlatList("b.eth", "402,evil.example.com")).toThrow(/invalid label/);
    expect(() => parseFlatList("b.eth", "40 2")).toThrow(/invalid label/);
  });
});

describe("role bitmaps", () => {
  it("ROLE_SET_TEXT is bit 4", () => {
    expect(ROLE_SET_TEXT).toBe(16n);
    expect(ROLE_SET_ADDRESS).toBe(1n);
  });

  it("the grant never includes the admin counterpart (role << 128)", () => {
    // Granting ROLE_SET_TEXT_ADMIN would let an agent pass its write access on.
    expect(ROLE_SET_TEXT & (ROLE_SET_TEXT << 128n)).toBe(0n);
    expect(ROLE_SET_TEXT < 1n << 128n).toBe(true);
  });
});

describe("setterGrant", () => {
  it("is setText calldata whose key is the one being delegated", () => {
    expect(setterGrant("hush.rep")).toBe(
      encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: ["0x", "hush.rep", ""] }),
    );
  });

  it("distinguishes keys — a grant for hush.rep is not a grant for hush.floor", () => {
    // If these collided, an agent granted "update your reputation" could also
    // rewrite its owner's price floor.
    expect(setterGrant("hush.rep")).not.toBe(setterGrant("hush.floor"));
  });

  it("shares the setText selector across keys", () => {
    expect(setterGrant("hush.rep").slice(0, 10)).toBe(setterGrant("hush.floor").slice(0, 10));
  });
});

describe("Payout / Rep schemas used on the settlement path", () => {
  it("accepts the two shapes CLAUDE.md §4.1 documents", () => {
    expect(Payout.parse({ chain: "sepolia", token: "ETH" })).toEqual({ chain: "sepolia", token: "ETH" });
    expect(Payout.parse({ chain: "hedera", token: "USDC" })).toEqual({ chain: "hedera", token: "USDC" });
  });

  it("rejects a rep with a negative counter", () => {
    expect(() => Rep.parse({ deals: 1, kept: 1, violations: -1 })).toThrow();
  });
});

describe("ethLabelOf", () => {
  it("takes the second-level label, which is how the .eth registry is keyed", () => {
    expect(ethLabelOf("hush-skyline.eth")).toBe("hush-skyline");
  });

  it("normalises first", () => {
    expect(ethLabelOf("Hush-Skyline.ETH")).toBe("hush-skyline");
  });

  it("refuses a flat name — flats have no registry entry, only wildcard records", () => {
    // Returning "402" here would look up a different name's resolver entirely.
    expect(() => ethLabelOf("402.hush-skyline.eth")).toThrow(/expected a registered/);
  });

  it("refuses a bare label and a non-.eth tld", () => {
    expect(() => ethLabelOf("hush-skyline")).toThrow(/expected a registered/);
    expect(() => ethLabelOf("hush-skyline.xyz")).toThrow(/expected a registered/);
  });
});
