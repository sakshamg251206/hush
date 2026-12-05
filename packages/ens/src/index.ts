import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getEnsText, normalize } from "viem/ens";
import { sepolia } from "viem/chains";
import { ENS, registryAbi, resolverAbi } from "./chain.js";
import { dnsEncode, FLAT_KEYS, parseFlat, parseFlatList, BuildingProfile, Rep, type FlatProfile } from "./records.js";

export * from "./chain.js";
export * from "./records.js";

/**
 * `batch: { multicall: true }` is why `resolveFlat` is one round trip and not nine:
 * viem coalesces the concurrent `eth_call`s into a single Multicall3 call. The
 * 16ms window is long enough for a `Promise.all` in the same tick.
 */
export function ensClient(rpcUrl: string): PublicClient {
  return createPublicClient({
    chain: sepolia,
    transport: http(rpcUrl),
    batch: { multicall: { wait: 16 } },
  }) as PublicClient;
}

/** `null` is viem's "no such record"; the parsers treat it the same as absent. */
const text = (client: PublicClient, name: string, key: string): Promise<string | null> =>
  getEnsText(client, {
    name,
    key,
    universalResolverAddress: ENS.universalResolver,
  });

/** Every HUSH text record of one flat, decoded and validated. Throws on a bad record. */
export async function resolveFlat(client: PublicClient, name: string): Promise<FlatProfile> {
  const fields = Object.keys(FLAT_KEYS) as (keyof typeof FLAT_KEYS)[];
  const values = await Promise.all(fields.map((f) => text(client, name, FLAT_KEYS[f])));
  const raw: Partial<Record<keyof typeof FLAT_KEYS, string>> = {};
  fields.forEach((f, i) => {
    const v = values[i];
    if (v) raw[f] = v;
  });
  return parseFlat(name, raw);
}

/**
 * Discovery (CLAUDE.md §9.2): the only way an agent learns who its neighbours are.
 * Flats are resolver records under the building name (ENSIP-10 wildcard), not
 * tokenised subnames, so there is nothing to enumerate on chain — the building's
 * own `hush.flats` record is the index.
 */
export async function listFlats(client: PublicClient, building: string): Promise<string[]> {
  return parseFlatList(building, (await text(client, building, "hush.flats")) ?? undefined);
}

export async function readBuilding(client: PublicClient, name: string): Promise<BuildingProfile> {
  const [topic, rules] = await Promise.all([text(client, name, "hush.topic"), text(client, name, "hush.rules")]);
  let parsedRules: unknown;
  try {
    parsedRules = JSON.parse(rules ?? "");
  } catch {
    throw new Error(`${name}: hush.rules is not valid JSON: ${String(rules).slice(0, 80)}`);
  }
  const parsed = BuildingProfile.safeParse({ name, topic: topic ?? "", rules: parsedRules });
  if (!parsed.success)
    throw new Error(`${name}: bad building records — ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return parsed.data;
}

/**
 * Which Permissioned Resolver instance serves the building. Writes need it; reads
 * don't (the UniversalResolver finds it for us).
 *
 * Takes the registered `<label>.eth` building name, not a flat name: the flats are
 * wildcard records on the building's single resolver, so they have no resolver of
 * their own to look up.
 */
export async function resolverOf(client: PublicClient, building: string): Promise<Address> {
  const resolver = await client.readContract({
    address: ENS.ethRegistry,
    abi: registryAbi,
    functionName: "getResolver",
    args: [ethLabelOf(building)],
  });
  if (resolver === "0x0000000000000000000000000000000000000000")
    throw new Error(`${building} has no resolver set on the .eth registry`);
  return resolver;
}

/**
 * Write several text records in one transaction.
 *
 * Note the asymmetry with reads: setters take the name DNS-wire-encoded as `bytes`,
 * not as a namehash, because the resolver checks permissions per label.
 */
/**
 * The second-level label of a `<label>.eth` name. The .eth registry is keyed by
 * label, so passing it a full name (or a flat name) would silently look up the
 * wrong entry — hence the explicit shape check rather than a `split(".")[0]`.
 */
export function ethLabelOf(building: string): string {
  const parts = normalize(building).split(".");
  if (parts.length !== 2 || parts[1] !== "eth" || !parts[0])
    throw new Error(`expected a registered "<label>.eth" building name, got "${building}"`);
  return parts[0];
}

export async function setRecords(
  rpcUrl: string,
  resolver: Address,
  name: string,
  records: Record<string, string>,
  walletKey: Hex,
): Promise<Hex> {
  const entries = Object.entries(records);
  if (!entries.length) throw new Error("setRecords called with no records");
  const wallet = createWalletClient({
    account: privateKeyToAccount(walletKey),
    chain: sepolia,
    transport: http(rpcUrl),
  });
  const dnsName = dnsEncode(name);
  const calls = entries.map(([key, value]) =>
    encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dnsName, key, value] }),
  );
  const hash =
    entries.length === 1
      ? await wallet.writeContract({ address: resolver, abi: resolverAbi, functionName: "setText", args: [dnsName, entries[0]![0], entries[0]![1]] })
      : await wallet.writeContract({ address: resolver, abi: resolverAbi, functionName: "multicall", args: [calls] });

  /**
   * Wait for the receipt and refuse to return a hash that reverted.
   *
   * `writeContract` resolves as soon as the node accepts the transaction, so
   * without this a caller gets a plausible-looking hash for a write that never
   * happened — and the demo printed "rep updated" with an explorer link to a
   * failed transaction. A missing role grant is exactly the failure that would
   * hide here, and it is the one the ENS track is being shown.
   */
  const receipt = await createPublicClient({ chain: sepolia, transport: http(rpcUrl) }).waitForTransactionReceipt({ hash });
  if (receipt.status !== "success")
    throw new Error(`setRecords: ${name} write reverted (tx ${hash}) — is this key granted ROLE_SET_TEXT on ${resolver}?`);
  return hash;
}

/**
 * The flat's own agent updates its reputation after a settlement, signing with the
 * **agent key**, not the owner's. That is the whole point of the role grant: the
 * owner never has to be online for their agent to keep its public record current.
 */
export async function setRep(
  rpcUrl: string,
  resolver: Address,
  name: string,
  rep: unknown,
  agentKey: Hex,
): Promise<Hex> {
  // Validate before signing: a malformed rep would otherwise be written to a public
  // chain and then fail to parse for every agent that reads it, including us.
  const checked = Rep.parse(rep);
  return setRecords(rpcUrl, resolver, name, { "hush.rep": JSON.stringify(checked) }, agentKey);
}
