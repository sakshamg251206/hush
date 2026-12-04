/**
 * The privacy boundary (CLAUDE.md §5, §13).
 *
 * The owner's private context ("exam Sunday 9am", "baby, up at 5") is given to the
 * pricing model because it is the whole basis of the price — but it is never
 * published. Only the price and a *shareable* one-line reason go onto HCS, which is
 * a public append-only topic: once a reason is posted, the neighbours' schedules,
 * health and habits are public forever.
 *
 * So this is enforced, not merely tested: a model-written reason that echoes a
 * distinctive word of the private context is treated as invalid output — the call
 * is retried once and then falls back to a fixed set of pre-vetted reasons.
 */

/** Words too common to be identifying; sharing them leaks nothing. */
const STOPWORDS = new Set([
  "about", "after", "also", "been", "does", "dont", "down", "early", "from", "have",
  "here", "hour", "hours", "into", "just", "late", "like", "mind", "much", "need",
  "next", "noise", "only", "over", "quiet", "really", "some", "that", "their",
  "them", "then", "there", "they", "this", "time", "very", "want", "week", "will",
  "with", "work", "works", "your",
]);

/**
 * The tokens we refuse to see published: words of 4+ letters that are not
 * stopwords, plus anything containing a digit (dates, "9am", "5:30"), which is
 * almost always the identifying part.
 */
export function privateTokens(context: string): string[] {
  const words = context.toLowerCase().match(/[a-z0-9:]+/g) ?? [];
  const keep = words.filter((w) => (/\d/.test(w) ? w.length >= 2 : w.length >= 4 && !STOPWORDS.has(w)));
  return [...new Set(keep)];
}

/**
 * True if `reason` would put any distinctive piece of the private context on chain.
 *
 * A token matches at a word *start*, not anywhere: "exams all week" still leaks
 * "exam" (a plural or possessive echo is an echo), but "outside my quiet hours"
 * does not leak "side income". Suffix-only matches are where a naive
 * `includes()` produces false positives and sends every quote to the fallback.
 */
export function leaksContext(reason: string, context: string): boolean {
  const haystack = reason.toLowerCase();
  return privateTokens(context).some((t) =>
    new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(haystack),
  );
}
