import Anthropic from "@anthropic-ai/sdk";

/**
 * Room for a reply, and for whatever a reasoning model spends before it.
 *
 * 512 was enough for the answer and not for the thinking: `gpt-oss` returns its
 * reasoning separately and then ran out of budget before writing any content,
 * which arrived here as the splendidly unhelpful "no JSON object in reply: "
 * with nothing after the colon. The answer itself is about 30 tokens.
 */
const MAX_TOKENS = 1200;

/**
 * The entire LLM boundary: one function, text in / text out. Keeping it this thin
 * is what lets every test in this package run offline against a stub — no mocking
 * of the SDK, no network in CI.
 */
export type Llm = (prompt: { system: string; user: string }) => Promise<string>;

/** Verified present on this key's /v1/models (2026-12-05). Fast enough to run five agents a round. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";

/**
 * `null` when there is no API key, which is a supported state, not an error: the
 * brain then runs entirely on the deterministic fallback (§5.1).
 */
export function anthropicLlm(opts: { apiKey?: string | undefined; model?: string } = {}): Llm | null {
  const apiKey = opts.apiKey ?? process.env["ANTHROPIC_API_KEY"];
  if (!apiKey) return null;
  const client = new Anthropic({ apiKey });
  const model = opts.model ?? DEFAULT_MODEL;
  return async ({ system, user }) => {
    const res = await client.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      system,
      messages: [{ role: "user", content: user }],
    });
    return res.content
      .map((b) => (b.type === "text" ? b.text : ""))
      .join("")
      .trim();
  };
}

/**
 * Any OpenAI-compatible chat endpoint, over plain `fetch` — no SDK, no new
 * dependency. Groq, Google's Gemini compatibility layer, OpenRouter and Cerebras
 * all speak this shape, so "which provider" is a base URL rather than a client.
 *
 * Model ids differ per provider and change often, so there is no default: set
 * HUSH_LLM_MODEL to one `scripts/llm-models.ts` printed from your own key.
 *
 * `null` when no key is set — the same supported state as `anthropicLlm`.
 */
/**
 * Which OpenAI-compatible provider this machine is configured for — one lookup,
 * used by the client, by the label the demo prints, and by `check-env`.
 *
 * It is one function because it was briefly three, and a check that looks in
 * different places from the code it checks is worse than no check: this is
 * where "ANTHROPIC_API_KEY works" was printed while every quote was priced by a
 * formula.
 *
 * `GROQ_API_KEY` is recognised directly rather than needing to be copied into
 * `HUSH_LLM_KEY`, because copying a secret into a second variable means the two
 * can diverge — rotate one and the brain keeps quietly using the stale one,
 * with nothing to see but the word "fallback" in a log line. That endpoint is
 * not a guess: it was verified against this key on 2026-12-05 with both a
 * models listing and a real chat completion. A key for a provider we do not
 * recognise gets no default endpoint at all, because defaulting it would send
 * somebody else's key to Groq.
 */
export function openaiTarget(
  opts: { apiKey?: string | undefined; baseUrl?: string | undefined; model?: string | undefined } = {},
): { apiKey: string; baseUrl: string; model: string } | null {
  const groq = process.env["GROQ_API_KEY"];
  const apiKey = opts.apiKey ?? process.env["HUSH_LLM_KEY"] ?? groq;
  const known = apiKey && apiKey === groq ? "https://api.groq.com/openai/v1" : "";
  const baseUrl = (opts.baseUrl ?? process.env["HUSH_LLM_BASE_URL"] ?? known).replace(/\/$/, "");
  const model = opts.model ?? process.env["HUSH_LLM_MODEL"];
  return apiKey && baseUrl && model ? { apiKey, baseUrl, model } : null;
}

export function openaiLlm(
  opts: { apiKey?: string | undefined; baseUrl?: string | undefined; model?: string | undefined } = {},
): Llm | null {
  const target = openaiTarget(opts);
  if (!target) return null;
  const { apiKey, baseUrl, model } = target;
  return async ({ system, user }) => {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        max_tokens: MAX_TOKENS,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`${baseUrl} returned HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = body.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new Error(`no message content in reply from ${baseUrl}`);
    return text.trim();
  };
}

/**
 * Whichever brain this machine is actually configured for. Anthropic first,
 * because the prompts were written against it; then any OpenAI-compatible
 * provider; then `null` and the deterministic fallback (§5.1) prices every
 * quote. The demo prints which of the three it got, so a judge is never told an
 * agent reasoned when a formula did the work.
 *
 * Selection on key presence alone, which is what this did, picks a provider
 * that cannot answer. Every quote in three live runs came from the formula
 * because an API key with no credit on the account still passes `if (apiKey)` —
 * and still passes `/v1/models`, which is what the environment check was
 * probing. The symptom was one word, "fallback", in a log line, and the whole
 * claim that agents price their owner's situation rested on it.
 *
 * So the choice is made by asking. One tiny completion per candidate at boot:
 * a provider that will not answer a six-token question will not price a night
 * either, and knowing that at boot is worth the second it costs.
 */
export function pickLlm(): { llm: Llm | null; source: string } {
  const anthropic = anthropicLlm();
  if (anthropic) return { llm: anthropic, source: `Anthropic ${DEFAULT_MODEL}` };
  const openai = openaiLlm();
  const target = openaiTarget();
  if (openai && target) return { llm: openai, source: `${target.baseUrl} ${target.model}` };
  return { llm: null, source: "deterministic fallback (§5.1) — no LLM key set" };
}

/** Does this brain actually answer? The cheapest possible real call. */
export async function probe(llm: Llm): Promise<string | null> {
  try {
    await llm({ system: "Reply with the single character: 1", user: "ping" });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * The first configured brain that answers, with a line about each one that did
 * not. Prefer this to `pickLlm` anywhere a real negotiation is about to happen.
 */
export async function pickWorkingLlm(): Promise<{ llm: Llm | null; source: string; notes: string[] }> {
  const notes: string[] = [];
  const candidates: { llm: Llm | null; source: string }[] = [
    { llm: anthropicLlm(), source: `Anthropic ${DEFAULT_MODEL}` },
    (() => {
      const t = openaiTarget();
      return { llm: openaiLlm(), source: t ? `${t.baseUrl} ${t.model}` : "no OpenAI-compatible provider configured" };
    })(),
  ];
  for (const c of candidates) {
    if (!c.llm) continue;
    const failed = await probe(c.llm);
    if (!failed) return { llm: c.llm, source: c.source, notes };
    notes.push(`${c.source}: ${failed.slice(0, 160)}`);
  }
  return {
    llm: null,
    source: notes.length
      ? "deterministic fallback (§5.1) — every configured provider refused"
      : "deterministic fallback (§5.1) — no LLM key set",
    notes,
  };
}

/**
 * Pull the JSON object out of a model reply. Models wrap JSON in fences or a
 * sentence often enough that failing on it would waste the one retry we allow.
 */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (!text.trim()) throw new Error("the model returned an empty reply (a reasoning model may have spent the whole token budget before writing an answer)");
  if (start === -1 || end <= start) throw new Error(`no JSON object in reply: ${text.slice(0, 120)}`);
  return JSON.parse(text.slice(start, end + 1));
}
