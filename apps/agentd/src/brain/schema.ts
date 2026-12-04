import { Conditions, Instant, bodies } from "@hush/protocol";
import { z } from "zod";

/**
 * What the LLM is allowed to return (CLAUDE.md §5). Anything else — prose, a float
 * price, an extra key — fails validation and the caller retries once, then falls
 * back to the deterministic formula. The model never gets to widen this contract.
 */

const Amount = bodies.QUOTE.shape.price; // integer minor units of hUSDC (6dp)
const Reason = bodies.QUOTE.shape.reason; // 1..140 chars, shareable

export const QuoteDecision = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("QUOTE"),
      price: Amount,
      /** Always present, possibly empty — saves every consumer an undefined check. */
      conditions: Conditions.default({}),
      reason: Reason,
    })
    .strict(),
  z.object({ action: z.literal("DECLINE"), reason: Reason }).strict(),
]);

export type QuoteDecision = z.infer<typeof QuoteDecision>;

/**
 * The host's move after it has seen every quote. One of §5's five choices; the
 * flats it is unwilling to pay are countered, and a counter that is refused ends
 * with those flats dropped from the deal (not covered — the UI has to say so).
 */
export const HostDecision = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ACCEPT_ALL"), reason: Reason }).strict(),
  z
    .object({
      action: z.literal("COUNTER"),
      counters: z
        .array(z.object({ flat: z.string().min(1), price: Amount }).strict())
        .min(1),
      reason: Reason,
    })
    .strict(),
  /** Shorten: keep the start, pull the end in. Move: shift both. */
  z.object({ action: z.literal("SHORTEN"), end: Instant, reason: Reason }).strict(),
  z
    .object({
      action: z.literal("MOVE"),
      start: Instant,
      end: Instant,
      reason: Reason,
    })
    .strict(),
  z.object({ action: z.literal("CANCEL"), reason: Reason }).strict(),
]);

export type HostDecision = z.infer<typeof HostDecision>;
