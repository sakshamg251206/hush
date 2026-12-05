/**
 * Ask your own provider what models your own key can use, and print the ids.
 *
 * Model ids change and differ per provider, so HUSH does not ship a default for
 * the OpenAI-compatible path: run this, copy an id into HUSH_LLM_MODEL. Guessing
 * one from a blog post is how you discover at 04:00 that it was renamed.
 *
 *   pnpm tsx scripts/llm-models.ts
 */
import "dotenv/config";

const baseUrl = (process.env["HUSH_LLM_BASE_URL"] ?? "").replace(/\/$/, "");
const apiKey = process.env["HUSH_LLM_KEY"];
if (!baseUrl || !apiKey) {
  console.error("set HUSH_LLM_BASE_URL and HUSH_LLM_KEY in .env first — see .env.example");
  process.exit(1);
}

const res = await fetch(`${baseUrl}/models`, { headers: { authorization: `Bearer ${apiKey}` } });
if (!res.ok) {
  console.error(`${baseUrl}/models returned HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  process.exit(1);
}
const body = (await res.json()) as { data?: { id?: unknown }[] };
const ids = (body.data ?? []).map((m) => String(m.id)).sort();
if (!ids.length) {
  console.error("the provider returned no models for this key");
  process.exit(1);
}
console.log(`${ids.length} models on this key at ${baseUrl}:\n`);
for (const id of ids) console.log(`  ${id}`);
console.log(`\nput one in .env as HUSH_LLM_MODEL, then: pnpm tsx scripts/brain-smoke.ts`);
