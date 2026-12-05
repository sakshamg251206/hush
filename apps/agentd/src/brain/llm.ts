import Anthropic from "@anthropic-ai/sdk";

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
      max_tokens: 512,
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
export function openaiLlm(
  opts: { apiKey?: string | undefined; baseUrl?: string | undefined; model?: string | undefined } = {},
): Llm | null {
  const apiKey = opts.apiKey ?? process.env["HUSH_LLM_KEY"];
  const baseUrl = (opts.baseUrl ?? process.env["HUSH_LLM_BASE_URL"] ?? "").replace(/\/$/, "");
  const model = opts.model ?? process.env["HUSH_LLM_MODEL"];
  if (!apiKey || !baseUrl || !model) return null;
  return async ({ system, user }) => {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        max_tokens: 512,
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
 * Whichever brain this machine is actually configured for. Anthropic wins when
 * its key is present because the prompts were written against it; otherwise any
 * OpenAI-compatible provider; otherwise `null` and the deterministic fallback
 * (§5.1) prices every quote. The demo prints which of the three it got, so a
 * judge is never told an agent reasoned when a formula did the work.
 */
export function pickLlm(): { llm: Llm | null; source: string } {
  const anthropic = anthropicLlm();
  if (anthropic) return { llm: anthropic, source: `Anthropic ${DEFAULT_MODEL}` };
  const openai = openaiLlm();
  if (openai) return { llm: openai, source: `${process.env["HUSH_LLM_BASE_URL"]} ${process.env["HUSH_LLM_MODEL"]}` };
  return { llm: null, source: "deterministic fallback (§5.1) — no LLM key set" };
}

/**
 * Pull the JSON object out of a model reply. Models wrap JSON in fences or a
 * sentence often enough that failing on it would waste the one retry we allow.
 */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error(`no JSON object in reply: ${text.slice(0, 120)}`);
  return JSON.parse(text.slice(start, end + 1));
}
