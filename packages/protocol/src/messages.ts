import { z } from "zod";

/** ISO-8601 instant. Agents always talk in UTC; the UI localises. */
export const Instant = z.string().datetime();
export const EnsName = z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "ens name");
/** Prices are integer minor units of hUSDC (6 decimals), never floats. */
export const Amount = z.number().int().nonnegative();
export const Db = z.number().min(0).max(140);

export const Conditions = z
  .object({ endBy: Instant.optional(), maxDb: Db.optional() })
  .strict();

export const bodies = {
  REQUEST: z
    .object({
      start: Instant,
      end: Instant,
      maxDb: Db,
      kind: z.enum(["party", "renovation", "music"]),
      budget: Amount.optional(),
    })
    .strict()
    .refine((b) => b.end > b.start, "end must be after start"),
  QUOTE: z
    .object({
      price: Amount,
      currency: z.literal("USDC"),
      conditions: Conditions.optional(),
      /** Shareable one-liner. Must not leak the owner's private context. */
      reason: z.string().min(1).max(140),
    })
    .strict(),
  COUNTER: z
    .object({
      price: Amount.optional(),
      start: Instant.optional(),
      end: Instant.optional(),
      maxDb: Db.optional(),
    })
    .strict(),
  ACCEPT: z.object({ price: Amount, terms: Conditions }).strict(),
  DECLINE: z.object({ reason: z.string().min(1).max(140) }).strict(),
  ESCROWED: z
    .object({
      escrowAccount: z.string(),
      amount: Amount,
      bond: Amount,
      scheduleId: z.string(),
    })
    .strict(),
  READING: z
    .object({
      windowStart: Instant,
      windowEnd: Instant,
      avgDb: Db,
      maxDb: Db,
      n: z.number().int().positive(),
      /** sha256 of the raw per-second samples, so a reading can be audited later. */
      hash: z.string().regex(/^0x[0-9a-f]{64}$/),
    })
    .strict(),
  VIOLATION: z
    .object({
      rule: z.string(),
      evidence: z.array(z.string()).min(1),
      penalty: Amount,
    })
    .strict(),
  SETTLED: z
    .object({
      payouts: z.array(
        z
          .object({
            to: EnsName,
            amount: Amount,
            chain: z.enum(["hedera", "sepolia"]),
            token: z.string(),
            tx: z.string(),
          })
          .strict(),
      ),
      refund: Amount,
    })
    .strict(),
  /** Guardrail decisions are public too — §6 says every allow/deny hits the log. */
  GUARDRAIL: z
    .object({
      rule: z.string(),
      decision: z.enum(["allow", "deny", "needs-human"]),
      detail: z.string().max(280).optional(),
    })
    .strict(),
} as const;

export type MessageType = keyof typeof bodies;

const envelope = {
  v: z.literal(1),
  dealId: z.string().min(1),
  from: EnsName,
  to: EnsName.optional(),
  ts: Instant,
  /** EIP-191 signature over canonical(message minus sig), by the `hush.agent` key. */
  sig: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
};

/**
 * Negotiation messages are addressed to one peer. Requiring `to` means a quote
 * cannot be lifted off the public topic and replayed as if it were addressed to
 * a different host — the recipient checks `to` against its own name.
 */
export const DIRECTED = new Set<MessageType>(["QUOTE", "COUNTER", "ACCEPT", "DECLINE"]);

/** One zod schema per message type, each with its own literal `type`. */
export const Message = z.discriminatedUnion(
  "type",
  Object.entries(bodies).map(([type, body]) =>
    z
      .object({
        ...envelope,
        to: DIRECTED.has(type as MessageType) ? EnsName : EnsName.optional(),
        type: z.literal(type),
        body,
      })
      .strict(),
  ) as unknown as [z.ZodObject<never>, ...z.ZodObject<never>[]],
);

export type Message = {
  [T in MessageType]: {
    v: 1;
    type: T;
    dealId: string;
    from: string;
    to?: string;
    ts: string;
    body: z.infer<(typeof bodies)[T]>;
    sig: `0x${string}`;
  };
}[MessageType];

/** Message without the signature — what gets signed, and what callers build. */
export type Unsigned<M extends Message = Message> = Omit<M, "sig">;
