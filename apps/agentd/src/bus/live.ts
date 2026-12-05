import { env, fetchMessages, hederaClient, submit } from "@hush/hedera";
import { ensClient, resolveFlat } from "@hush/ens";
import { createBus, type Bus } from "./index.js";
import type { Store } from "../store/index.js";

/** A live bus owns a Hedera client, so unlike `createBus` it must be closed. */
export type LiveBus = Bus & { close(): void };

/**
 * The real bus: live HCS topic, ENS-resolved agent keys. Needs `.env` loaded.
 *
 * **Close it when you are done.** The Hedera client holds open connections and
 * keeps Node's event loop alive, so a script that forgets prints its last line
 * and then hangs forever instead of exiting — which is precisely what
 * `demo-run.ts` did, leaving processes running for hours after announcing that
 * the deal was complete, and which on camera looks like a crash.
 */
export function liveBus(opts: { store: Store; as?: string }): LiveBus {
  const topicId = env("HUSH_HCS_TOPIC_ID");
  const building = env("HUSH_BUILDING_NAME");
  const client = hederaClient();
  const ens = ensClient(env("SEPOLIA_RPC_URL"));
  const bus = createBus({
    topicId,
    store: opts.store,
    ...(opts.as === undefined ? {} : { as: opts.as }),
    fetch: (since) => fetchMessages(topicId, { since }),
    submit: (payload) => submit(client, topicId, payload),
    /**
     * Discovery is ENS-only (§9.2). The suffix check is the cheap half of that:
     * a message `from` a name outside this building is not a neighbour, so we
     * never even resolve it — no hardcoded neighbour list, and no way for an
     * outsider to make us trust a `hush.agent` record it controls.
     */
    agentOf: async (name) =>
      name.endsWith(`.${building}`) ? (await resolveFlat(ens, name)).agent : null,
  });
  return {
    ...bus,
    close: () => client.close(),
  };
}
