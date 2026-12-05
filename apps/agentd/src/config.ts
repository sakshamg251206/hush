import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/**
 * What an owner tells their own agent, and nobody else.
 *
 * This lives on disk rather than in source because it is the one part of HUSH
 * that belongs to a person rather than to the system: "exam Sunday", "new baby",
 * "I work nights". `brain/personas.ts` holds five of these as literals for the
 * demo and the tests; a real flat's owner writes their own and it never reaches
 * a repository, a topic or a model that is not their own agent's (§13).
 *
 * Money limits live here too, not in ENS, for the same reason: a budget is a
 * private instruction to your own agent, while a floor is a public price other
 * agents must be able to read before they negotiate.
 */
export const FlatConfig = z
  .object({
    /** Bare label, e.g. "402". The building comes from the environment. */
    flat: z.string().regex(/^[0-9]{1,4}$/, "flat must be a numeric label like 402"),
    owner: z.object({
      context: z.string().max(2000),
      allowDndQuotes: z.boolean().default(false),
    }),
    /** Most this agent may ever commit for one night, in hUSDC minor units. */
    budget: z.number().int().nonnegative(),
    /** Above this it stops and asks a human, even inside budget (§6). */
    cap: z.number().int().nonnegative(),
  })
  .strict()
  .refine((c) => c.cap <= c.budget, { message: "cap must not exceed budget" });

export type FlatConfig = z.infer<typeof FlatConfig>;

/**
 * Read every flat this host runs an agent for. One file per flat, so adding a
 * neighbour is dropping in a file rather than editing a list someone else owns.
 */
export function loadFlatConfigs(dir: string): FlatConfig[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.endsWith(".example.json"));
  } catch {
    throw new Error(`no agent config directory at ${dir} — copy config/flats/402.example.json to start`);
  }
  if (!names.length) throw new Error(`${dir} holds no flat configs — copy one of the .example.json files`);
  const configs = names.map((f) => {
    const parsed = FlatConfig.safeParse(JSON.parse(readFileSync(join(dir, f), "utf8")));
    if (!parsed.success) throw new Error(`${f}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    return parsed.data;
  });
  const seen = new Set<string>();
  for (const c of configs) {
    if (seen.has(c.flat)) throw new Error(`two configs claim flat ${c.flat}`);
    seen.add(c.flat);
  }
  return configs;
}
