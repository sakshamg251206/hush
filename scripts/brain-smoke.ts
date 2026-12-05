/**
 * One runnable check for the agent brain: price a realistic REQUEST for all five
 * demo flats, twice — once against the real Anthropic API, once with the key
 * removed so the deterministic §5.1 fallback has to carry the demo on its own.
 *
 * Asserts, not just prints: every decision validates against the zod schema, and
 * no published `reason` leaks its owner's private context.
 *
 *   pnpm smoke:brain
 */
import "dotenv/config";
import {
  pickWorkingLlm,
  BUILDING_RULES,
  FALLBACK_REASONS,
  HOST,
  leaksContext,
  PERSONAS,
  planHost,
  priceRequest,
  quietMinutes,
  QuoteDecision,
  type Brain,
  type Request,
} from "../apps/agentd/src/brain/index.js";
import { hostCommitment, neighbourAccept } from "../apps/agentd/src/guardrails/index.js";

/** The demo window from CLAUDE.md §12: Saturday 22:00 → Sunday 01:00, 70 dB party. */
const request: Request = {
  start: "2026-12-05T22:00:00.000Z",
  end: "2026-12-06T01:00:00.000Z",
  maxDb: 70,
  kind: "party",
  budget: 1_200_000,
};

let sawLlm = false;

const usdc = (n: number) => `${(n / 1e6).toFixed(2)} hUSDC`;

async function round(label: string, brain: Brain) {
  console.log(`\n=== ${label} ===`);
  const quotes: { flat: string; price: number; floor: number }[] = [];

  for (const p of PERSONAS) {
    const out = await priceRequest(brain, {
      request,
      flat: p.profile,
      rules: BUILDING_RULES,
      owner: p.owner,
    });
    const d = QuoteDecision.parse(out.decision); // assert: valid schema
    if (leaksContext(d.reason, p.owner.context))
      throw new Error(`PRIVACY FAIL — ${p.flat} published "${d.reason}" from "${p.owner.context}"`);

    const price = d.action === "QUOTE" ? d.price : null;
    if (out.source === "llm") sawLlm = true;
    const tag = out.source === "llm" ? "llm" : `fallback(${out.notes.join("; ") || "-"})`;
    console.log(
      `${p.flat}${p.flat === HOST ? " (host)" : ""}  ${d.action.padEnd(7)} ` +
        `${price === null ? "—".padStart(11) : usdc(price).padStart(11)}  "${d.reason}"  [${tag}]`,
    );
    if (d.action === "QUOTE") {
      const g = neighbourAccept({
        price: d.price,
        floor: p.profile.floor,
        ceiling: p.profile.ceiling,
        quietMinutes: quietMinutes(request.start, request.end, p.profile.quiet),
      });
      if (g.decision !== "allow") throw new Error(`GUARDRAIL FAIL — ${p.flat}: ${g.detail}`);
      if (p.flat !== HOST) quotes.push({ flat: p.profile.name, price: d.price, floor: p.profile.floor });
    }
    if (out.source === "fallback" && !(Object.values(FALLBACK_REASONS) as string[]).includes(d.reason))
      throw new Error(`FALLBACK FAIL — ${p.flat} published an unvetted reason`);
  }

  const host = PERSONAS.find((p) => p.flat === HOST)!;
  const plan = await planHost(brain, { request, budget: request.budget!, quotes, owner: host.owner });
  if (leaksContext(plan.decision.reason, host.owner.context))
    throw new Error(`PRIVACY FAIL — host published "${plan.decision.reason}"`);
  const total = quotes.reduce((a, q) => a + q.price, 0);
  console.log(
    `host plan: ${plan.decision.action} — "${plan.decision.reason}" [${plan.source}]\n` +
      `  neighbour total ${usdc(total)} vs budget ${usdc(request.budget!)} → ` +
      `${hostCommitment({ prices: quotes.map((q) => q.price), budget: request.budget!, cap: 900_000 }).decision}`,
  );
  if (plan.decision.action === "COUNTER") {
    for (const c of plan.decision.counters) console.log(`  counter ${c.flat} at ${usdc(c.price)}`);
  }
}

const picked = await pickWorkingLlm();
if (!picked.llm)
  throw new Error(
    "no LLM key set — the live half of this smoke cannot run. Set ANTHROPIC_API_KEY, or " +
      "HUSH_LLM_BASE_URL + HUSH_LLM_KEY + HUSH_LLM_MODEL for a free provider (see .env.example).",
  );
await round(`live API (${picked.source})`, { llm: picked.llm });

// Prove the demo survives the API being gone: same request, no keys at all.
for (const k of ["ANTHROPIC_API_KEY", "HUSH_LLM_KEY", "HUSH_LLM_BASE_URL", "HUSH_LLM_MODEL"])
  delete process.env[k];
await round("deterministic fallback (§5.1), no key set", { llm: (await pickWorkingLlm()).llm });

if (!sawLlm) console.log("\nWARNING: no decision came from the API this run — check the notes above.");
console.log("\nOK — schemas valid, floors respected, no reason leaked owner context.");
