import type { Hex } from "viem";
import { bodies, type Message, type Unsigned } from "@hush/protocol";
import { ensClient, listFlats, readBuilding, resolveFlat, type BuildingProfile, type FlatProfile } from "@hush/ens";
import type { PublicClient } from "viem";
import { react, type AgentConfig, type AgentCtx, type Intent } from "./agent/index.js";
import type { Brain } from "./brain/index.js";
import type { Bus } from "./bus/index.js";
import type { Store } from "./store/index.js";
import * as guardrails from "./guardrails/index.js";

/**
 * A deal waiting on a person. §6 says an agent that would commit more than its
 * owner's cap stops; this is where it stops. The intents it had prepared are
 * kept exactly as they were, so approving later publishes the same decision the
 * guardrail paused — not a fresh one computed from whatever the world looks like
 * by then.
 */
export type Pending = { dealId: string; flat: string; detail: string; at: number; resume: Intent[] };

export type DaemonDeps = {
  bus: Bus;
  store: Store;
  brain: Brain;
  building: string;
  /** Flats this process runs agents for, with their owners' private limits. */
  agents: { config: AgentConfig; key: Hex }[];
  /** Fund an agreed deal. Separate because it is the only step that moves money. */
  escrow?: (args: { dealId: string; host: string; prices: { flat: string; price: number }[] }) => Promise<void>;
  /**
   * Replace a funded deal's pending settlement after a proven violation, and
   * pay out whatever the new split says. Separate from `escrow` for the same
   * reason: it is the second and last place in the process that moves money.
   */
  recompute?: (args: { dealId: string; host: string; evidence: string[] }) => Promise<void>;
  /** Write one flat's `hush.rep` to ENS with that flat's own agent key. */
  rep?: (args: { flat: string; dealId: string; kept: boolean }) => Promise<void>;
  log?: (line: string) => void;
  now?: () => number;
};

/**
 * The process that makes agents live. It owns no judgement: `react()` decides,
 * this performs — publish, fund, hold for a human, or write a line. Keeping the
 * two apart is what lets the decisions be tested without a chain, and what makes
 * every irreversible step easy to find.
 */
export function createDaemon(deps: DaemonDeps) {
  const log = deps.log ?? ((l: string) => console.log(l));
  const now = deps.now ?? (() => Date.now());
  const pending = new Map<string, Pending>();
  /**
   * When each flat last asked for a night, as *this process* knows it.
   *
   * The rate limit reads the topic, and the topic lags by a poll interval: two
   * requests a second apart both look back at a log where neither has appeared
   * yet, and both are allowed. HCS stays the source of truth for history; this
   * only closes the few seconds in which it cannot yet have the answer.
   */
  const askedAt = new Map<string, number>();

  /**
   * What this process has already put on the topic, for the message types that
   * are once per deal.
   *
   * The only record that one went out is HCS, and a mirror-node poll cannot
   * show it for a few seconds. Two READINGs arriving in one batch therefore
   * each saw a log with no VIOLATION on it and each published one — seq 892 and
   * 893 on the live topic, the same accusation twice. Same shape as the
   * rate-limit race above, and the same fix: a note taken inside the serialised
   * section rather than a re-read of a cache that cannot know yet.
   *
   * Marked before the submission and dropped again if it fails, so a lost
   * publish can still be retried but a duplicate cannot be sent.
   */
  const published = new Set<string>();
  const ONCE_PER_DEAL = new Set(["ESCROWED", "VIOLATION", "SETTLED"]);
  /**
   * One thing at a time, for the whole process. Bus messages and owner
   * approvals both end in intents that can move money, so they share a queue:
   * two of them deciding at once is how one deal gets funded twice.
   */
  let queue: Promise<unknown> = Promise.resolve();
  const serialise = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  const perform = async (agent: { config: AgentConfig; key: Hex }, intents: Intent[]): Promise<void> => {
    /**
     * An agent answers a deal once.
     *
     * `hostOnQuote` already refuses to plan twice — it returns nothing once an
     * ACCEPT or COUNTER is on the log — but it reads that log from a cache the
     * mirror node has not caught up with. Two QUOTEs arriving in one batch
     * therefore produced two plans, and because the model is not deterministic
     * they disagreed: on deal hush-1796506038056 the host accepted 402 at 150
     * (seq 3645) and then countered it at 148 (seq 3647), below the floor 402
     * publishes. 402 declined the second offer — *after* the host had escrowed
     * money against the first. A funded deal that one of its flats has refused
     * is the worst outcome in the system, and it cost nothing to prevent.
     *
     * So the reply round is claimed here, in the serialised section, before
     * anything is signed — the same thing `askedAt` does for the rate limit and
     * `published` does for an accusation. A neighbour's own ACCEPT is covered
     * by the same key, and it has exactly one of those per deal too.
     *
     * DECLINE is in the set for both directions: a neighbour's refusal is its
     * one answer to the round, and a host that gives up announces it to every
     * flat that quoted — once, not on every later poll.
     */
    const ROUND = new Set(["ACCEPT", "COUNTER", "DECLINE"]);
    const reply = intents.find(
      (i): i is Extract<Intent, { kind: "publish" }> => i.kind === "publish" && ROUND.has(i.msg.type),
    );
    if (reply) {
      const round = `reply:${reply.msg.dealId}:${agent.config.name}`;
      if (published.has(round)) {
        log(`${agent.config.name}: already answered ${reply.msg.dealId} — not answering it a second time`);
        return;
      }
      published.add(round);
    }

    for (const intent of intents) {
      if (intent.kind === "note") {
        log(`${agent.config.name}: ${intent.line}`);
      } else if (intent.kind === "publish") {
        const once = `${intent.msg.type}:${intent.msg.dealId}`;
        if (ONCE_PER_DEAL.has(intent.msg.type)) {
          if (published.has(once)) {
            log(`${agent.config.name}: ${intent.msg.type} for ${intent.msg.dealId} is already on the topic — not sending a second`);
            continue;
          }
          published.add(once);
        }
        let res;
        try {
          res = await deps.bus.publish(intent.msg as Unsigned, agent.key);
        } catch (err) {
          published.delete(once);
          throw err;
        }
        const to = (intent.msg as { to?: string }).to;
        log(`${agent.config.name} → ${intent.msg.type}${to ? ` to ${to}` : ""} (${intent.why})  seq ${res.sequenceNumber}`);
      } else if (intent.kind === "needs-human") {
        const key = `${intent.dealId}:${agent.config.name}`;
        if (!pending.has(key)) {
          pending.set(key, { dealId: intent.dealId, flat: agent.config.name, detail: intent.detail, at: now(), resume: intent.resume });
          // Name the deal and the words that release it. A hold a person cannot
          // act on is just a stall: the first live run printed the amount and
          // not the id, so there was nothing to type.
          log(
            `\n${agent.config.name}: HELD for owner approval — ${intent.detail}` +
              `\n  to allow it:  approve ${intent.dealId}` +
              `\n  to refuse it: decline ${intent.dealId}\n`,
          );
        }
      } else if (intent.kind === "recompute") {
        if (!deps.recompute) {
          log(`${agent.config.name}: would re-split ${intent.dealId} but this process cannot move money`);
          continue;
        }
        /**
         * Unlike escrow there is no claim to take here, because the thing that
         * makes this idempotent is on chain: a schedule can only be deleted
         * once, so a second attempt fails at `deleteSchedule` rather than
         * paying anybody twice. The reactor also refuses once a SETTLED is on
         * the log.
         */
        log(`${agent.config.name}: re-splitting ${intent.dealId} (${intent.why})`);
        await deps.recompute({ dealId: intent.dealId, host: agent.config.name, evidence: intent.evidence });
      } else if (intent.kind === "rep") {
        if (!deps.rep) continue;
        await deps.rep({ flat: agent.config.name, dealId: intent.dealId, kept: intent.kept });
      } else {
        if (!deps.escrow) {
          log(`${agent.config.name}: would escrow ${intent.dealId} but this process cannot move money`);
          continue;
        }
        /**
         * Exactly one escrow per deal, decided here because this is the line
         * the money crosses.
         *
         * The reactor's own guard is the ESCROWED message on the topic, which
         * only exists after a publish and a poll — seconds in which a second
         * ACCEPT, or an owner approving twice, would fund a second escrow
         * account with real money that nothing will ever pay out. The claim is
         * a single atomic INSERT and it outlives the process, so a crash
         * between moving the money and announcing it cannot fund it again.
         */
        if (!deps.store.claimEscrow(intent.dealId)) {
          log(`${agent.config.name}: ${intent.dealId} is already funded or being funded — not opening a second escrow`);
          continue;
        }
        log(`${agent.config.name}: funding ${intent.dealId} (${intent.why})`);
        try {
          await deps.escrow({ dealId: intent.dealId, host: agent.config.name, prices: intent.prices });
        } catch (e) {
          // `escrow` hands the claim back itself if nothing was spent; if it
          // did not, the claim stands and this deal needs a person.
          log(`${agent.config.name}: funding ${intent.dealId} failed — ${String(e)}`);
          throw e;
        }
      }
    }
  };

  /**
   * Every hosted agent sees every message, because the topic is public and that
   * is how a real building would work: five separate machines would each read
   * the same log. Running them in one process is a deployment detail, so they
   * are stepped one at a time and none of them shares state with another.
   */
  const onMessage = async (ctxOf: (a: AgentConfig) => AgentCtx, msg: Message): Promise<void> => {
    for (const agent of deps.agents) {
      try {
        await perform(agent, await react(ctxOf(agent.config), msg));
      } catch (e) {
        // One agent failing is not the building failing. Say so and carry on,
        // because the alternative is that a bad ENS read stops every flat.
        log(`${agent.config.name}: failed on ${msg.type} ${msg.dealId} — ${String(e)}`);
      }
    }
  };

  return {
    /** Exposed for tests: the only path by which an intent becomes an action. */
    perform,
    pending: (): Pending[] => [...pending.values()],

    /**
     * A person asks for a night. This is the front door — the only way a deal
     * begins that does not come off the topic.
     *
     * It publishes a REQUEST signed by that flat's own agent key and then does
     * nothing else: the daemon's own subscription delivers the message back to
     * every agent in the building, including this one, and the negotiation that
     * follows is the same code path a request from a stranger's machine would
     * take. There is no "start a demo" branch; there is only a flat asking.
     */
    request(args: {
      flat: string;
      start: string;
      end: string;
      maxDb: number;
      kind: "party" | "renovation" | "music";
      budget?: number;
    }): Promise<{ dealId: string }> {
      return serialise(async () => {
        const agent = deps.agents.find((a) => a.config.name === args.flat);
        if (!agent) throw new Error(`this machine runs no agent for ${args.flat}`);

        // The protocol's own schema, not a second copy of the rules: it is what
        // every other agent will validate this against when it arrives.
        const parsed = bodies.REQUEST.safeParse({
          start: args.start,
          end: args.end,
          maxDb: args.maxDb,
          kind: args.kind,
          ...(args.budget === undefined ? {} : { budget: args.budget }),
        });
        if (!parsed.success)
          throw new Error(parsed.error.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; "));
        if (Date.parse(args.end) <= now())
          throw new Error("that night is already over — ask for a window that has not ended yet");

        /**
         * §6's rate limit, enforced where a REQUEST is actually born. It was
         * written and tested long before anything could create one, so until
         * now it guarded nothing. The history comes from the topic, so a
         * restart does not hand anybody a fresh hour.
         */
        const justNow = askedAt.get(args.flat);
        const rate = guardrails.requestRate({
          recent: [
            ...deps.store
              .messages()
              .filter((m) => m.type === "REQUEST" && m.sender === args.flat && m.drop_reason === null)
              .map((m) => Date.parse(m.msg_ts ?? "")),
            ...(justNow === undefined ? [] : [justNow]),
          ],
          now: now(),
        });
        if (rate.decision !== "allow") throw new Error(`${rate.rule}: ${rate.detail}`);

        const dealId = `hush-${now()}`;
        // Recorded before the publish and inside the serialised section, so a
        // second caller is refused even if the first one's submission is still
        // in flight — and even if it ultimately fails. Refusing a retry for an
        // hour is the safe direction to be wrong in.
        askedAt.set(args.flat, now());
        await perform(agent, [
          {
            kind: "publish",
            msg: { v: 1, type: "REQUEST", dealId, from: args.flat, ts: new Date(now()).toISOString(), body: parsed.data },
            why: "a person asked",
          },
        ]);
        return { dealId };
      });
    },

    /** A person said yes. Publish exactly what the guardrail held back. */
    approve(dealId: string, flat: string): Promise<boolean> {
      return serialise(async () => {
        const key = `${dealId}:${flat}`;
        const held = pending.get(key);
        const agent = deps.agents.find((a) => a.config.name === flat);
        // Deleted before the work, not after: an owner who types approve twice
        // must not have the held intents performed twice.
        if (!held || !agent) return false;
        pending.delete(key);
        log(`${flat}: owner approved ${dealId}`);
        await perform(agent, held.resume);
        return true;
      });
    },

    /** A person said no. The deal simply does not happen; nothing is published. */
    decline(dealId: string, flat: string): boolean {
      return pending.delete(`${dealId}:${flat}`);
    },

    /**
     * Catch up on the whole topic, then follow it. Replaying first matters: a
     * restarted agent must not re-answer a request it already answered, and the
     * only way it can know is the log (§4.3).
     */
    async start(ctxOf: (a: AgentConfig) => AgentCtx, intervalMs = 3_000): Promise<() => void> {
      const replayed = await deps.bus.rebuild();
      log(`replayed ${replayed.accepted.length} messages; drops ${JSON.stringify(replayed.drops)}`);
      log(`running ${deps.agents.map((a) => a.config.name).join(", ")}`);
      return deps.bus.subscribe((msg) => {
        // Serialised with approvals: two messages arriving in one poll must not
        // both decide "nobody has answered yet", and neither may run while an
        // owner's approval is mid-flight.
        void serialise(() => onMessage(ctxOf, msg)).catch((e) => log(`daemon: ${String(e)}`));
      }, intervalMs);
    },
  };
}

/**
 * ENS is the only directory (§9.2). Profiles are cached for the life of a poll
 * cycle rather than forever: records are what agents negotiate against, and a
 * neighbour who raises their floor should not be quoted at yesterday's price.
 */
export function ensDirectory(client: PublicClient, building: string, ttlMs = 60_000) {
  const cache = new Map<string, { profile: FlatProfile; at: number }>();
  let flats: { names: string[]; at: number } | null = null;
  let rules: BuildingProfile["rules"] | null = null;
  return {
    async flats(now = Date.now()): Promise<string[]> {
      if (flats && now - flats.at < ttlMs) return flats.names;
      flats = { names: await listFlats(client, building), at: now };
      return flats.names;
    },
    async rules(): Promise<BuildingProfile["rules"]> {
      rules ??= (await readBuilding(client, building)).rules;
      return rules;
    },
    async profileOf(name: string, now = Date.now()): Promise<FlatProfile> {
      const hit = cache.get(name);
      if (hit && now - hit.at < ttlMs) return hit.profile;
      const profile = await resolveFlat(client, name);
      cache.set(name, { profile, at: now });
      return profile;
    },
  };
}

export { ensClient };
