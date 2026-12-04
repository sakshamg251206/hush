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
 * Pull the JSON object out of a model reply. Models wrap JSON in fences or a
 * sentence often enough that failing on it would waste the one retry we allow.
 */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error(`no JSON object in reply: ${text.slice(0, 120)}`);
  return JSON.parse(text.slice(start, end + 1));
}
