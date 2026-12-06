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

/** One config, validated, with `where` only used to say what was wrong. */
function parseOne(value: unknown, where: string): FlatConfig {
  const parsed = FlatConfig.safeParse(value);
  if (!parsed.success)
    throw new Error(`${where}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  return parsed.data;
}

/** Two flats claiming one label would give that flat two agents on one topic. */
function noDuplicates(configs: FlatConfig[]): FlatConfig[] {
  const seen = new Set<string>();
  for (const c of configs) {
    if (seen.has(c.flat)) throw new Error(`two configs claim flat ${c.flat}`);
    seen.add(c.flat);
  }
  return configs;
}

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
  return noDuplicates(names.map((f) => parseOne(JSON.parse(readFileSync(join(dir, f), "utf8")), f)));
}

/**
 * The same configs, as one JSON array in an environment variable.
 *
 * Needed to deploy. `config/flats/*.json` is gitignored on purpose — §13, owner
 * context belongs to the person, not the repository — so a host that builds from
 * the repo has no configs at all and `loadFlatConfigs` correctly refuses to
 * start. The choice is to commit private context or to pass it the way every
 * other secret here is passed, and it is the second one.
 *
 * It stays as private as the deployment is: it is the owners' own words, so it
 * belongs in a secret store and not in a build log. Prefer the directory when
 * both exist, because a developer editing a file locally should not be silently
 * overridden by something set in their shell.
 */
export function flatConfigsFromEnv(raw: string): FlatConfig[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // Deliberately not the parser's message: V8 quotes the offending text, and
    // this variable holds the owners' private context (§13). A length is enough
    // to tell "unset" from "truncated", which is what actually goes wrong.
    throw new Error(`HUSH_FLAT_CONFIGS is not valid JSON (${raw.length} characters)`);
  }
  if (!Array.isArray(value) || !value.length)
    throw new Error("HUSH_FLAT_CONFIGS must be a non-empty JSON array of flat configs");
  return noDuplicates(value.map((v, i) => parseOne(v, `HUSH_FLAT_CONFIGS[${i}]`)));
}

/**
 * Where the daemon actually gets them: a directory if there is one, otherwise
 * the environment. Nothing silently falls back to no agents at all.
 */
export function flatConfigs(dir: string, raw: string | undefined = process.env["HUSH_FLAT_CONFIGS"]): FlatConfig[] {
  try {
    return loadFlatConfigs(dir);
  } catch (dirErr) {
    if (raw && raw.trim()) return flatConfigsFromEnv(raw);
    throw dirErr;
  }
}
