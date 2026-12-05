/**
 * The dashboard's read model, shared by the live server and the static snapshot,
 * so a page served from `snapshot.json` shows exactly what `pnpm web` would.
 */
import type { Store } from "../agentd/src/store/index.js";

export type DealSummary = { dealId: string; host: string; status: string; messages: number };

export function context() {
  return {
    building: process.env["HUSH_BUILDING_NAME"] ?? null,
    topicId: process.env["HUSH_HCS_TOPIC_ID"] ?? null,
  };
}

/** Newest first: the demo always wants the run that is happening now. */
export function dealsIndex(store: Store): DealSummary[] {
  const deals = new Map<string, DealSummary>();
  for (const m of store.messages()) {
    if (!m.deal_id) continue;
    const seen = deals.get(m.deal_id);
    if (seen) {
      seen.messages += 1;
      continue;
    }
    const d = store.deal(m.deal_id);
    if (d) deals.set(m.deal_id, { dealId: d.deal_id, host: d.host, status: d.status, messages: 1 });
  }
  return [...deals.values()].reverse();
}

export function dealPayload(store: Store, dealId: string) {
  return {
    deal: store.deal(dealId) ?? null,
    messages: store.messages(dealId).map((m) => ({
      seq: m.seq,
      type: m.type,
      from: m.sender,
      to: m.recipient,
      ts: m.msg_ts,
      // The raw bytes are what was signed; the page shows the body only.
      body: safeBody(m.raw),
    })),
    readings: store.readings(dealId),
    dropped: store.dropped().map((m) => ({ seq: m.seq, reason: m.drop_reason })),
  };
}

function safeBody(raw: string): unknown {
  try {
    return (JSON.parse(raw) as { body?: unknown }).body ?? null;
  } catch {
    return null;
  }
}
