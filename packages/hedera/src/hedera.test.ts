import { describe, expect, it } from "vitest";
import { PrivateKey, Timestamp } from "@hashgraph/sdk";
import { thresholdKey } from "./accounts.js";
import { decodeMessages, messagesUrl } from "./hcs.js";
import { MAX_SCHEDULE_WINDOW_S, decodeScheduleState, scheduleExpiry } from "./schedule.js";

const NOW = Date.parse("2026-12-05T16:30:00.000Z");

describe("scheduleExpiry", () => {
  it("is a Timestamp the given number of seconds out", () => {
    const t = scheduleExpiry(90, NOW);
    expect(t).toBeInstanceOf(Timestamp);
    expect(t.toDate().toISOString()).toBe("2026-12-05T16:31:30.000Z");
  });

  it("accepts exactly the 62-day window and rejects a second more", () => {
    expect(() => scheduleExpiry(MAX_SCHEDULE_WINDOW_S, NOW)).not.toThrow();
    // One second over and the network rejects the create; better to fail locally.
    expect(() => scheduleExpiry(MAX_SCHEDULE_WINDOW_S + 1, NOW)).toThrow(/62-day/);
  });

  it("rejects a past or nonsense expiry", () => {
    expect(() => scheduleExpiry(0, NOW)).toThrow(/future/);
    expect(() => scheduleExpiry(-30, NOW)).toThrow(/future/);
    expect(() => scheduleExpiry(Number.NaN, NOW)).toThrow(/future/);
  });
});

describe("thresholdKey", () => {
  const keys = [0, 1, 2].map(() => PrivateKey.generateECDSA().publicKey);

  it("builds the 2-of-3 escrow key", () => {
    const k = thresholdKey(keys, 2);
    expect(k.threshold).toBe(2);
    expect(k.toArray()).toHaveLength(3);
  });

  it("refuses a threshold nobody could ever meet", () => {
    // A 4-of-3 escrow would lock the money up forever.
    expect(() => thresholdKey(keys, 4)).toThrow(/impossible/);
    expect(() => thresholdKey(keys, 0)).toThrow(/impossible/);
  });
});

describe("decodeMessages", () => {
  // Captured from GET /api/v1/topics/{id}/messages on testnet.
  const page = {
    messages: [
      {
        chunk_info: null,
        consensus_timestamp: "1764950400.123456789",
        message: Buffer.from('{"type":"REQUEST"}').toString("base64"),
        payer_account_id: "0.0.11724249",
        running_hash: "0x00",
        running_hash_version: 3,
        sequence_number: 1,
        topic_id: "0.0.999",
      },
    ],
    links: { next: null },
  };

  it("base64-decodes the payload and keeps the consensus timestamp verbatim", () => {
    expect(decodeMessages(page)).toEqual([
      {
        sequenceNumber: 1,
        consensusTimestamp: "1764950400.123456789",
        contents: '{"type":"REQUEST"}',
      },
    ]);
  });

  it("survives non-ASCII payloads (a reason line with a ₹ in it)", () => {
    const text = '{"reason":"early start — ₹500"}';
    const one = { messages: [{ sequence_number: 2, consensus_timestamp: "1.0", message: Buffer.from(text).toString("base64") }] };
    expect(decodeMessages(one)[0]?.contents).toBe(text);
  });

  it("returns [] for an empty topic rather than throwing", () => {
    expect(decodeMessages({ messages: [], links: { next: null } })).toEqual([]);
    expect(decodeMessages({})).toEqual([]);
  });
});

describe("messagesUrl", () => {
  const base = "https://testnet.mirrornode.hedera.com";

  it("omits sequencenumber from a cold cache (gt:0 is a 400 at the mirror node)", () => {
    expect(messagesUrl(base, "0.0.7", 0, 100)).toBe(
      `${base}/api/v1/topics/0.0.7/messages?order=asc&limit=100`,
    );
  });

  it("asks only for what it has not seen", () => {
    expect(messagesUrl(base, "0.0.7", 42, 25)).toBe(
      `${base}/api/v1/topics/0.0.7/messages?order=asc&limit=25&sequencenumber=gt:42`,
    );
  });
});

describe("decodeScheduleState", () => {
  it("reads an executed long-term schedule", () => {
    expect(
      decodeScheduleState({
        schedule_id: "0.0.123",
        deleted: false,
        executed_timestamp: "1764950490.000000001",
        expiration_time: "1764950490.000000000",
        wait_for_expiry: true,
        signatures: [{ public_key_prefix: "aa" }, { public_key_prefix: "bb" }],
      }),
    ).toEqual({
      executedTimestamp: "1764950490.000000001",
      deleted: false,
      expirationTime: "1764950490.000000000",
      waitForExpiry: true,
      signatureCount: 2,
    });
  });

  it("reports not-yet-executed as null, not as executed", () => {
    // The smoke test and the violation path both branch on this; a truthy
    // default here would silently claim settlement happened.
    const s = decodeScheduleState({ deleted: false, executed_timestamp: null, wait_for_expiry: true });
    expect(s.executedTimestamp).toBeNull();
    expect(s.signatureCount).toBe(0);
  });
});
