import type { Hex } from "viem";
import type { Message, Unsigned } from "@hush/protocol";
import { ensClient, listFlats, readBuilding, resolveFlat, type BuildingProfile, type FlatProfile } from "@hush/ens";
import type { PublicClient } from "viem";
import { react, type AgentConfig, type AgentCtx, type Intent } from "./agent/index.js";
import type { Brain } from "./brain/index.js";
import type { Bus } from "./bus/index.js";
import type { Store } from "./store/index.js";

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

  const perform = async (agent: { config: AgentConfig; key: Hex }, intents: Intent[]): Promise<void> => {
    for (const intent of intents) {
      if (intent.kind === "note") {
        log(`${agent.config.name}: ${intent.line}`);
      } else if (intent.kind === "publish") {
        const res = await deps.bus.publish(intent.msg as Unsigned, agent.key);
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
      } else {
        if (!deps.escrow) {
          log(`${agent.config.name}: would escrow ${intent.dealId} but this process cannot move money`);
          continue;
        }
        log(`${agent.config.name}: funding ${intent.dealId} (${intent.why})`);
        await deps.escrow({ dealId: intent.dealId, host: agent.config.name, prices: intent.prices });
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
    pending: (): Pending[] => [...pending.values()],

    /** A person said yes. Publish exactly what the guardrail held back. */
    async approve(dealId: string, flat: string): Promise<boolean> {
      const key = `${dealId}:${flat}`;
      const held = pending.get(key);
      const agent = deps.agents.find((a) => a.config.name === flat);
      if (!held || !agent) return false;
      pending.delete(key);
      log(`${flat}: owner approved ${dealId}`);
      await perform(agent, held.resume);
      return true;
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
      let busy = Promise.resolve();
      return deps.bus.subscribe((msg) => {
        // Serialised: two messages arriving in one poll must not both decide
        // "nobody has answered yet" and publish two quotes for one request.
        busy = busy.then(() => onMessage(ctxOf, msg)).catch((e) => log(`daemon: ${String(e)}`));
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
