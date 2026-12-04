import Database from "better-sqlite3";
import { messageId, type Message } from "@hush/protocol";

/**
 * The SQLite cache (CLAUDE.md §4.3). HCS is the source of truth; everything here
 * is derived from the topic, so `rebuild()` can wipe it and replay from sequence 1.
 *
 * Two consequences of "rebuildable" that shape the schema:
 *  - `messages.raw` keeps the exact bytes that were on the topic, so a replay can
 *    re-verify the signature rather than trust the parsed columns.
 *  - dropped messages get a row too (`drop_reason`), because a dropped message is
 *    evidence, and because the poll cursor is `max(seq)`: forgetting a dropped
 *    sequence number would make every poll re-fetch and re-drop it forever.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS messages (
  seq          INTEGER PRIMARY KEY,
  consensus_ts TEXT NOT NULL,
  id           TEXT,
  type         TEXT,
  deal_id      TEXT,
  sender       TEXT,
  recipient    TEXT,
  msg_ts       TEXT,
  raw          TEXT NOT NULL,
  drop_reason  TEXT
);
-- Dedupe is on messageId() — keccak of the signed content, not of 'sig'. HCS is
-- public and append-only and ECDSA signatures are malleable, so the same message
-- can legitimately reappear under a fresh sequence number and a different 'sig'.
-- Partial index: dropped rows may share an id (or have none) and must still store.
CREATE UNIQUE INDEX IF NOT EXISTS messages_id ON messages(id) WHERE drop_reason IS NULL;
CREATE INDEX IF NOT EXISTS messages_deal ON messages(deal_id);

CREATE TABLE IF NOT EXISTS deals (
  deal_id TEXT PRIMARY KEY,
  host    TEXT NOT NULL,
  start   TEXT NOT NULL,
  end_ts  TEXT NOT NULL,
  max_db  REAL NOT NULL,
  kind    TEXT NOT NULL,
  status  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS readings (
  id           TEXT PRIMARY KEY,
  deal_id      TEXT NOT NULL,
  flat         TEXT NOT NULL,
  window_start TEXT NOT NULL,
  window_end   TEXT NOT NULL,
  avg_db       REAL NOT NULL,
  max_db       REAL NOT NULL,
  n            INTEGER NOT NULL,
  hash         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schedules (
  schedule_id TEXT PRIMARY KEY,
  deal_id     TEXT NOT NULL,
  amount      INTEGER NOT NULL,
  bond        INTEGER NOT NULL,
  created_ts  TEXT NOT NULL
);

-- Our own submissions. Kept apart from 'messages' so it never moves the poll
-- cursor: the published message is still ingested from the mirror node like
-- everybody else's. The Hedera tx id lives only here (it is not in the payload).
CREATE TABLE IF NOT EXISTS publications (
  id      TEXT PRIMARY KEY,
  deal_id TEXT NOT NULL,
  tx_id   TEXT NOT NULL,
  seq     INTEGER NOT NULL
);
`;

export type DealRow = {
  deal_id: string;
  host: string;
  start: string;
  end_ts: string;
  max_db: number;
  kind: string;
  status: string;
};

export type ReadingRow = {
  id: string;
  deal_id: string;
  flat: string;
  window_start: string;
  window_end: string;
  avg_db: number;
  max_db: number;
  n: number;
  hash: string;
};

export type MessageRow = {
  seq: number;
  consensus_ts: string;
  id: string | null;
  type: string | null;
  deal_id: string | null;
  sender: string | null;
  recipient: string | null;
  msg_ts: string | null;
  raw: string;
  drop_reason: string | null;
};

export type Store = ReturnType<typeof openStore>;

export function openStore(file = ":memory:") {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.exec(SCHEMA);

  const insertMsg = db.prepare(
    `INSERT INTO messages (seq, consensus_ts, id, type, deal_id, sender, recipient, msg_ts, raw, drop_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertReading = db.prepare(
    `INSERT OR REPLACE INTO readings (id, deal_id, flat, window_start, window_end, avg_db, max_db, n, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  /**
   * Derived state. Only the fields the transport half needs; the money columns
   * stay deliberately thin because `settle/` owns the deal lifecycle.
   */
  function derive(msg: Message): void {
    const id = messageId(msg);
    if (msg.type === "REQUEST") {
      db.prepare(
        `INSERT INTO deals (deal_id, host, start, end_ts, max_db, kind, status) VALUES (?, ?, ?, ?, ?, ?, 'open')
         ON CONFLICT(deal_id) DO UPDATE SET host=excluded.host, start=excluded.start, end_ts=excluded.end_ts,
           max_db=excluded.max_db, kind=excluded.kind`,
      ).run(msg.dealId, msg.from, msg.body.start, msg.body.end, msg.body.maxDb, msg.body.kind);
    } else if (msg.type === "READING") {
      insertReading.run(
        id,
        msg.dealId,
        msg.from,
        msg.body.windowStart,
        msg.body.windowEnd,
        msg.body.avgDb,
        msg.body.maxDb,
        msg.body.n,
        msg.body.hash,
      );
    } else if (msg.type === "ESCROWED") {
      db.prepare(
        `INSERT OR REPLACE INTO schedules (schedule_id, deal_id, amount, bond, created_ts) VALUES (?, ?, ?, ?, ?)`,
      ).run(msg.body.scheduleId, msg.dealId, msg.body.amount, msg.body.bond, msg.ts);
      setStatus(msg.dealId, "escrowed");
    } else if (msg.type === "VIOLATION") {
      setStatus(msg.dealId, "violated");
    } else if (msg.type === "SETTLED") {
      setStatus(msg.dealId, "settled");
    }
  }

  function setStatus(dealId: string, status: string): void {
    db.prepare(`UPDATE deals SET status = ? WHERE deal_id = ?`).run(status, dealId);
  }

  return {
    /** Exclusive cursor for the next mirror-node fetch. 0 means a cold cache. */
    lastSeq(): number {
      return (db.prepare(`SELECT max(seq) AS s FROM messages`).get() as { s: number | null }).s ?? 0;
    },

    /** Dedupe check. Accepted messages only — a dropped one carries no authority. */
    seen(id: string): boolean {
      return db.prepare(`SELECT 1 FROM messages WHERE id = ? AND drop_reason IS NULL`).get(id) !== undefined;
    },

    accept(seq: number, consensusTs: string, raw: string, msg: Message): string {
      const id = messageId(msg);
      insertMsg.run(seq, consensusTs, id, msg.type, msg.dealId, msg.from, msg.to ?? null, msg.ts, raw, null);
      derive(msg);
      return id;
    },

    /** A dropped message never vanishes: the bytes and the reason are kept. */
    drop(seq: number, consensusTs: string, raw: string, reason: string): void {
      insertMsg.run(seq, consensusTs, null, null, null, null, null, null, raw, reason);
    },

    /** All-time drop counts, keyed by the reason's prefix (`signature`, `schema`, …). */
    dropCounts(): Record<string, number> {
      const rows = db
        .prepare(
          `SELECT substr(drop_reason, 1, instr(drop_reason || ':', ':') - 1) AS k, count(*) AS n
           FROM messages WHERE drop_reason IS NOT NULL GROUP BY k`,
        )
        .all() as { k: string; n: number }[];
      return Object.fromEntries(rows.map((r) => [r.k, r.n]));
    },

    publication(id: string, dealId: string, txId: string, seq: number): void {
      db.prepare(`INSERT OR REPLACE INTO publications (id, deal_id, tx_id, seq) VALUES (?, ?, ?, ?)`).run(
        id,
        dealId,
        txId,
        seq,
      );
    },

    deal(dealId: string): DealRow | undefined {
      return db.prepare(`SELECT * FROM deals WHERE deal_id = ?`).get(dealId) as DealRow | undefined;
    },

    readings(dealId: string): ReadingRow[] {
      return db
        .prepare(`SELECT * FROM readings WHERE deal_id = ? ORDER BY window_start, flat`)
        .all(dealId) as ReadingRow[];
    },

    messages(dealId?: string): MessageRow[] {
      return (
        dealId === undefined
          ? db.prepare(`SELECT * FROM messages WHERE drop_reason IS NULL ORDER BY seq`).all()
          : db.prepare(`SELECT * FROM messages WHERE drop_reason IS NULL AND deal_id = ? ORDER BY seq`).all(dealId)
      ) as MessageRow[];
    },

    dropped(): MessageRow[] {
      return db.prepare(`SELECT * FROM messages WHERE drop_reason IS NOT NULL ORDER BY seq`).all() as MessageRow[];
    },

    /**
     * Forget everything derived from the topic so the next `poll()` replays from
     * sequence 1. Publications survive: they are local receipts, not topic state.
     */
    rebuild(): void {
      db.exec(`DELETE FROM messages; DELETE FROM deals; DELETE FROM readings; DELETE FROM schedules;`);
    },

    close(): void {
      db.close();
    },
  };
}
