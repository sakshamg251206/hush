import type { Hex } from "viem";
import { canonical, messageId, sign, verify, type Message, type Unsigned } from "@hush/protocol";
import type { BusMessage } from "@hush/hedera";
import type { Store } from "../store/index.js";

export type DropCounts = Record<string, number>;

export type PollResult = { accepted: Message[]; drops: DropCounts };

export type PublishResult = {
  id: string;
  transactionId: string;
  sequenceNumber: number;
  hashscan: string;
};

/**
 * The two network edges are injected so the bus can be tested offline against a
 * captured mirror-node page. `liveBus()` wires the real ones.
 */
export type BusDeps = {
  topicId: string;
  store: Store;
  /** `hush.agent` for an ENS name, resolved from ENS. `null` = not a known flat. */
  agentOf: (name: string) => Promise<string | null>;
  /** Mirror-node read; `since` is exclusive. */
  fetch: (since: number) => Promise<BusMessage[]>;
  submit: (payload: string) => Promise<{ transactionId: string; sequenceNumber: number }>;
  /** This agent's own ENS name, if it has one — makes `verify` check `to`. */
  as?: string;
  now?: () => number;
  log?: (line: string) => void;
};

const hashscanTx = (id: string) => `https://hashscan.io/testnet/transaction/${id}`;

export function createBus(deps: BusDeps) {
  const { store } = deps;
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? ((line: string) => console.warn(line));
  /**
   * One ENS lookup per sender for the life of the process, not one per message:
   * a negotiation is dozens of messages from five names. Negatives are cached
   * too, so a junk `from` cannot turn into an RPC amplifier.
   */
  /**
   * `hush.agent` lookups are cached — one ENS read per flat, not one per message.
   * Two rules keep a cache from becoming a denial of service against an honest
   * flat:
   *
   *  - **failures are never cached.** A flaky RPC call once would otherwise pin
   *    that flat to "unknown sender" for the life of the process.
   *  - **a signature mismatch invalidates the entry and is retried once.** An
   *    owner who rotates their agent key would otherwise have every message
   *    rejected until a restart, and the stale value would be the only thing
   *    saying so.
   */
  type CacheEntry = { address: string | null; at: number };
  const agents = new Map<string, CacheEntry>();
  /** Last time a signature failure made us re-read ENS for this flat. */
  const refreshed = new Map<string, number>();
  const REFRESH_COOLDOWN_MS = 30_000;
  /**
   * A "no such flat" answer expires; a positive one does not. Flats are added to
   * a building by registering ENS records, so a negative cached forever would
   * keep a newly-registered neighbour unknown until the process restarted.
   * Positive entries are corrected by the signature-failure path below instead.
   */
  const NEGATIVE_TTL_MS = 60_000;

  const fresh = (e: CacheEntry, at: number): boolean =>
    e.address !== null || at - e.at < NEGATIVE_TTL_MS;

  const agentOf = async (name: string, at: number, refresh = false): Promise<string | null> => {
    const hit = agents.get(name);
    if (!refresh && hit !== undefined && fresh(hit, at)) return hit.address;
    let resolved: string | null;
    try {
      resolved = await deps.agentOf(name);
    } catch {
      // A thrown lookup is "we do not know", not "no such flat": keep whatever we
      // had so one flaky RPC read cannot ban an honest flat, and cache nothing.
      return hit?.address ?? null;
    }
    agents.set(name, { address: resolved, at });
    return resolved;
  };

  /**
   * Re-read ENS at most once per flat per cooldown. Without the limit, a flood of
   * badly-signed messages naming one flat would turn into a flood of ENS reads —
   * the verifier paying for the forger's traffic.
   */
  const mayRefresh = (name: string, at: number): boolean => {
    const last = refreshed.get(name);
    return last === undefined || at - last >= REFRESH_COOLDOWN_MS;
  };

  async function publish(msg: Unsigned, agentKey: Hex): Promise<PublishResult> {
    const signed = await sign(msg, agentKey);
    const res = await deps.submit(canonical(signed));
    const id = messageId(signed);
    store.publication(id, signed.dealId, res.transactionId, res.sequenceNumber);
    return { id, ...res, hashscan: hashscanTx(res.transactionId) };
  }

  /**
   * Read everything new off the topic, authenticate it, store it.
   *
   * Resumes from `store.lastSeq()`. Mirror-node trap (DECISIONS.md §3): a cold
   * cache must omit `sequencenumber` entirely, because `gt:0` is a 400 — that is
   * handled inside `@hush/hedera`'s `messagesUrl`, and this is why `since` is 0
   * rather than 1 here.
   */
  async function poll(): Promise<PollResult> {
    const page = await deps.fetch(store.lastSeq());
    const accepted: Message[] = [];
    const drops: DropCounts = {};

    const drop = (m: BusMessage, reason: string): void => {
      drops[reason.split(":")[0] ?? reason] = (drops[reason.split(":")[0] ?? reason] ?? 0) + 1;
      store.drop(m.sequenceNumber, m.consensusTimestamp, m.contents, reason);
      log(`bus: dropped seq ${m.sequenceNumber} on ${deps.topicId} — ${reason}`);
    };

    for (const m of page) {
      let raw: unknown;
      try {
        raw = JSON.parse(m.contents);
      } catch {
        drop(m, "schema: not JSON");
        continue;
      }
      const from = (raw as { from?: unknown }).from;
      if (typeof from !== "string") {
        drop(m, "schema: no `from`");
        continue;
      }
      const at = Number.parseFloat(m.consensusTimestamp) * 1000;
      const clock = Number.isFinite(at) ? at : now();
      const agent = await agentOf(from, clock);
      if (agent === null) {
        drop(m, `unknown-sender: ${from} has no hush.agent record in this building`);
        continue;
      }
      /**
       * Freshness is judged against the **consensus timestamp**, not our wall
       * clock. CLAUDE.md §4.2 says `verify` rejects a `ts` more than 5 minutes
       * from "now"; taken as the local clock that makes §4.3's replay-from-
       * sequence-1 impossible — every historical message would be dropped as
       * stale and the cache could never be rebuilt. The consensus timestamp is
       * the right clock anyway: it is the network's, not ours, and a replay
       * attack (resubmitting an old valid message later) still gets a fresh
       * consensus timestamp far from the signed `ts`, so it is still rejected.
       */
      const opts = deps.as === undefined ? { now: clock } : { now: clock, as: deps.as };
      let res = await verify(raw, agent, opts);
      if (!res.ok && res.error.startsWith("signature") && agents.has(from) && mayRefresh(from, clock)) {
        // Could be a rotated agent key rather than a forgery: re-read ENS once.
        const rotated = await agentOf(from, clock, true);
        if (rotated !== null && rotated !== agent) {
          // The record really had changed, so this was not wasted work and does
          // not start the cooldown — only a refresh that found nothing new does.
          res = await verify(raw, rotated, opts);
        } else {
          refreshed.set(from, clock);
        }
      }
      if (!res.ok) {
        drop(m, res.error);
        continue;
      }
      const id = messageId(res.msg);
      if (store.seen(id)) {
        drop(m, `duplicate: ${id} already stored`);
        continue;
      }
      // A good signature is not authority: the store decides whether this sender
      // may make this deal transition, and refuses with a counted reason.
      const refusal = store.accept(m.sequenceNumber, m.consensusTimestamp, m.contents, res.msg);
      if (refusal !== null) {
        drops[refusal.split(":")[0] ?? "authorisation"] = (drops[refusal.split(":")[0] ?? "authorisation"] ?? 0) + 1;
        deps.log?.(`bus: refused seq ${m.sequenceNumber} on ${deps.topicId} — ${refusal}`);
        continue;
      }
      accepted.push(res.msg);
    }
    return { accepted, drops };
  }

  return {
    publish,
    poll,
    /** Poll on a timer; returns the stop function. */
    subscribe(onMessage: (msg: Message) => void, intervalMs = 2_000): () => void {
      let stopped = false;
      const tick = async (): Promise<void> => {
        if (stopped) return;
        try {
          for (const msg of (await poll()).accepted) onMessage(msg);
        } catch (e) {
          log(`bus: poll failed — ${String(e)}`);
        }
      };
      const timer = setInterval(() => void tick(), intervalMs);
      void tick();
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },
    /**
     * Replay the whole topic from sequence 1 into a fresh cache. HCS is the
     * source of truth, so this must land on the same state as incremental polls.
     */
    async rebuild(): Promise<PollResult> {
      store.rebuild();
      agents.clear();
      const all: Message[] = [];
      const drops: DropCounts = {};
      for (;;) {
        const before = store.lastSeq();
        const res = await poll();
        all.push(...res.accepted);
        for (const [k, v] of Object.entries(res.drops)) drops[k] = (drops[k] ?? 0) + v;
        if (store.lastSeq() === before) return { accepted: all, drops };
      }
    },
  };
}

export type Bus = ReturnType<typeof createBus>;
