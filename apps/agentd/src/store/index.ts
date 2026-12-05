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

-- Deals this host has begun to fund. Written **before** any money moves, so a
-- crash between opening an escrow and announcing it cannot lead to a second
-- escrow on restart: the money is already gone and HCS does not know, which is
-- exactly the case a replay of the topic cannot tell us about.
--
-- Deliberately not cleared by rebuild(), for the same reason 'publications' is
-- not: it records our own irreversible acts, not the public record.
CREATE TABLE IF NOT EXISTS escrows (
  deal_id    TEXT PRIMARY KEY,
  account    TEXT,
  started_ts TEXT NOT NULL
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
  const dealHost = db.prepare(`SELECT host, status FROM deals WHERE deal_id = ?`);

  /**
   * Who may move a deal's state, and from where.
   *
   * A valid signature proves only that *some* flat's agent wrote the message —
   * every flat in the building can post to the topic, and the topic has no submit
   * key by design (§7.1). So authority has to be checked separately, or flat 301
   * could post `SETTLED` for a deal it is not part of, or a second `REQUEST`
   * that rewrites the host and the agreed window of a deal already escrowed.
   *
   * - `REQUEST` creates a deal and the first one wins. A later `REQUEST` for the
   *   same `dealId` is only allowed to be a no-op re-ingest by the same host
   *   (replay of history during `rebuild()`); from anyone else it is rejected.
   * - `ESCROWED` / `SETTLED` are the host's settlement path (§7.2–7.5).
   * - `VIOLATION` may come from the host's settlement module or from an affected
   *   neighbour reporting it — but never from a flat with nothing to do with the
   *   deal.
   * - Transitions only ever move forward: once `settled`, nothing reopens it,
   *   which is also the "one settlement per dealId" rule of §6 at the cache level.
   */
  /**
   * Explicit transitions, not a rank. A rank made a pre-escrow `VIOLATION` (which
   * is itself refused now) outrank `escrowed` and block the real escrow from ever
   * being recorded. Spelling the edges out also documents the lifecycle.
   */
  const ALLOWED_FROM: Record<string, readonly string[]> = {
    escrowed: ["open"],
    violated: ["escrowed"],
    settled: ["escrowed", "violated"],
  };

  function authorise(msg: Message): string | null {
    // Negotiation carries no state transition: the `to` binding and the signature
    // are the whole check. Neither do READING and GUARDRAIL — and a READING must
    // be kept even when its deal is not in the cache yet, because dropping
    // evidence over message ordering is the one failure this store must not have.
    if (msg.type !== "REQUEST" && msg.type !== "ESCROWED" && msg.type !== "VIOLATION" && msg.type !== "SETTLED")
      return null;
    const row = dealHost.get(msg.dealId) as { host: string; status: string } | undefined;

    if (msg.type === "REQUEST")
      return row === undefined || row.host === msg.from
        ? null
        : `authorisation: ${msg.from} re-requested deal ${msg.dealId}, which belongs to ${row.host}`;

    if (row === undefined) return `authorisation: ${msg.type} for unknown deal ${msg.dealId}`;

    if (msg.type === "VIOLATION") {
      if (msg.from !== row.host && !isParty(msg.dealId, msg.from, row.host))
        return `authorisation: ${msg.from} is not a party to ${msg.dealId}`;
    } else if (msg.from !== row.host) {
      return `authorisation: ${msg.from} posted ${msg.type} for ${msg.dealId}, whose host is ${row.host}`;
    }

    const to = msg.type === "ESCROWED" ? "escrowed" : msg.type === "VIOLATION" ? "violated" : "settled";
    if (!(ALLOWED_FROM[to] ?? []).includes(row.status))
      return `authorisation: ${msg.dealId} is ${row.status}, which cannot become ${to}`;
    return null;
  }

  /**
   * A flat is a party to a deal only if **the host** addressed it — a `COUNTER`
   * or an `ACCEPT` sent by the host to that flat.
   *
   * Deriving this from the claimant's own `QUOTE` was still wrong: any flat may
   * post to the topic, so a flat could quote into a negotiation nobody invited it
   * to and thereby make itself a party. The host's outbound messages are state
   * the host controls, which is the only kind worth trusting here. The cost is
   * that a neighbour the host ignored entirely cannot report a violation — which
   * is correct: it is not covered by the deal and has nothing at stake in it.
   *
   * A `READING` deliberately does not confer party status either: metering is
   * open (more meters is §13's mitigation for a gamed one), so counting it would
   * hand anyone a vote on a deal they are not in.
   */
  function isParty(dealId: string, flat: string, host: string): boolean {
    return (
      db
        .prepare(
          `SELECT 1 FROM messages WHERE deal_id = ? AND sender = ? AND recipient = ?
             AND drop_reason IS NULL AND type IN ('COUNTER','ACCEPT') LIMIT 1`,
        )
        .get(dealId, host, flat) !== undefined
    );
  }

  function derive(msg: Message): void {
    const id = messageId(msg);
    if (msg.type === "REQUEST") {
      // First REQUEST wins; a repeat from the same host is an idempotent re-ingest.
      db.prepare(
        `INSERT INTO deals (deal_id, host, start, end_ts, max_db, kind, status) VALUES (?, ?, ?, ?, ?, ?, 'open')
         ON CONFLICT(deal_id) DO NOTHING`,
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

  /**
   * Claim the exclusive right to fund this deal. Returns false if anybody —
   * another message in the same poll batch, an owner approving twice, or this
   * process before it last died — already claimed it.
   *
   * The guard is the primary key, so the check and the claim are one atomic
   * statement. A `SELECT` followed by an `INSERT` would leave exactly the gap
   * this exists to close, and the cost of losing that race is a second escrow
   * account funded with real money that nothing will ever pay out.
   */
  function claimEscrow(dealId: string): boolean {
    const res = db
      .prepare(`INSERT OR IGNORE INTO escrows (deal_id, started_ts) VALUES (?, ?)`)
      .run(dealId, new Date().toISOString());
    return res.changes === 1;
  }

  /** Record where the money went, once it has. */
  function noteEscrow(dealId: string, account: string): void {
    db.prepare(`UPDATE escrows SET account = ? WHERE deal_id = ?`).run(account, dealId);
  }

  /** Give the claim back when funding failed before anything moved. */
  function releaseEscrow(dealId: string): void {
    db.prepare(`DELETE FROM escrows WHERE deal_id = ? AND account IS NULL`).run(dealId);
  }

  function setStatus(dealId: string, status: string): void {
    db.prepare(`UPDATE deals SET status = ? WHERE deal_id = ?`).run(status, dealId);
  }

  return {
    /** Exclusive cursor for the next mirror-node fetch. 0 means a cold cache. */
    claimEscrow,
    noteEscrow,
    releaseEscrow,
    /** What this host has funded, for operators and for recovery after a crash. */
    escrows(): { deal_id: string; account: string | null; started_ts: string }[] {
      return db.prepare(`SELECT deal_id, account, started_ts FROM escrows ORDER BY started_ts`).all() as {
        deal_id: string;
        account: string | null;
        started_ts: string;
      }[];
    },

    lastSeq(): number {
      return (db.prepare(`SELECT max(seq) AS s FROM messages`).get() as { s: number | null }).s ?? 0;
    },

    /** Dedupe check. Accepted messages only — a dropped one carries no authority. */
    seen(id: string): boolean {
      return db.prepare(`SELECT 1 FROM messages WHERE id = ? AND drop_reason IS NULL`).get(id) !== undefined;
    },

    /**
     * Store a verified message and fold it into derived state — unless its sender
     * has no authority for the transition it claims, in which case it is recorded
     * as a drop (bytes kept, as ever) and changes nothing. Returns the drop reason,
     * or `null` when accepted, so the caller can count it like any other drop.
     */
    accept(seq: number, consensusTs: string, raw: string, msg: Message): string | null {
      const refusal = authorise(msg);
      if (refusal !== null) {
        insertMsg.run(seq, consensusTs, null, null, null, null, null, null, raw, refusal);
        return refusal;
      }
      const id = messageId(msg);
      insertMsg.run(seq, consensusTs, id, msg.type, msg.dealId, msg.from, msg.to ?? null, msg.ts, raw, null);
      derive(msg);
      return null;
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
