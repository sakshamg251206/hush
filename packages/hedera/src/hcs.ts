import { Client, TopicCreateTransaction, TopicId, TopicMessageSubmitTransaction } from "@hashgraph/sdk";
import { mirrorUrl } from "./client.js";

/**
 * Building bus topic. **No submit key** (CLAUDE.md §7.1): any agent must be able
 * to post, and authenticity comes from the per-message EVM signature that
 * `@hush/protocol` checks on read, not from a gatekeeper on write.
 */
export async function createTopic(client: Client, memo: string): Promise<TopicId> {
  const receipt = await (
    await new TopicCreateTransaction().setTopicMemo(memo).execute(client)
  ).getReceipt(client);
  if (!receipt.topicId) throw new Error(`topic create returned no topicId (status ${receipt.status})`);
  return receipt.topicId;
}

/** Moves bytes. Payload is already-canonical JSON from `@hush/protocol`. */
export async function submit(
  client: Client,
  topicId: TopicId | string,
  payload: string,
): Promise<{ transactionId: string; sequenceNumber: number }> {
  const res = await new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(payload)
    .execute(client);
  const receipt = await res.getReceipt(client);
  return {
    transactionId: res.transactionId.toString(),
    sequenceNumber: receipt.topicSequenceNumber?.toNumber() ?? 0,
  };
}

export type BusMessage = {
  sequenceNumber: number;
  /** Mirror node's `consensus_timestamp`, e.g. "1764950400.123456789". */
  consensusTimestamp: string;
  contents: string;
};

/** Shape of `GET /api/v1/topics/{id}/messages` (Mirror Node OpenAPI 0.168.0). */
type MirrorMessages = {
  messages?: { sequence_number: number; consensus_timestamp: string; message: string }[];
};

export function decodeMessages(body: unknown): BusMessage[] {
  return ((body as MirrorMessages).messages ?? []).map((m) => ({
    sequenceNumber: Number(m.sequence_number),
    consensusTimestamp: m.consensus_timestamp,
    contents: Buffer.from(m.message, "base64").toString("utf8"),
  }));
}

/**
 * `sequencenumber=gt:0` is rejected by the mirror node with
 * 400 "Invalid parameter: sequencenumber", even though the OpenAPI spec says the
 * minimum is 0 — so from a cold cache the parameter is left off entirely.
 * Getting this wrong silently returns zero messages, i.e. loses the whole log.
 */
export function messagesUrl(base: string, topicId: string, since: number, limit: number): string {
  const seq = since >= 1 ? `&sequencenumber=gt:${since}` : "";
  return `${base}/api/v1/topics/${topicId}/messages?order=asc&limit=${limit}${seq}`;
}

/**
 * Read topic history from the **Mirror Node REST API**, not a gRPC subscription:
 * both the demo and the SQLite cache rebuild want history from a known sequence
 * number, and a plain GET is trivially re-runnable when it fails.
 *
 * `since` is exclusive — pass the highest sequence number you have stored.
 */
export async function fetchMessages(
  topicId: TopicId | string,
  opts: { since?: number; limit?: number } = {},
): Promise<BusMessage[]> {
  const limit = opts.limit ?? 100;
  const out: BusMessage[] = [];
  let since = opts.since ?? 0;
  for (;;) {
    const url = messagesUrl(mirrorUrl(), String(topicId), since, limit);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`mirror node ${res.status} for ${url}`);
    const page = decodeMessages(await res.json());
    out.push(...page);
    const last = page.at(-1);
    if (page.length < limit || !last) return out;
    since = last.sequenceNumber;
  }
}
