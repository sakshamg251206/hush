import type { Message, Unsigned } from "@hush/protocol";
import type { FlatProfile } from "@hush/ens";
import { planHost, priceRequest, type Brain, type Request } from "../brain/index.js";
import { quietMinutes, type Owner } from "../brain/fallback.js";
import * as guardrails from "../guardrails/index.js";
import type { MessageRow } from "../store/index.js";

/**
 * What an agent wants done, never what it did. `react()` is a pure decision over
 * (message, history) and returns these; the daemon performs them.
 *
 * The split is the whole point of this module. Signing, escrow and the network
 * are the parts that cannot be undone, so none of them happen where the logic
 * lives — which is also why every case below can be tested offline against a
 * list of rows instead of a testnet.
 */
export type Intent =
  | { kind: "publish"; msg: Unsigned; why: string }
  | { kind: "escrow"; dealId: string; prices: { flat: string; price: number }[]; why: string }
  | { kind: "needs-human"; dealId: string; detail: string; resume: Intent[] }
  | { kind: "note"; line: string };

/** One flat, as this process runs it. `owner` never leaves the host (§13). */
export type AgentConfig = {
  /** Fully qualified, e.g. `402.hush-skyline.eth`. */
  name: string;
  building: string;
  profile: FlatProfile;
  owner: Owner;
  /** Host-side limits (§6). Only consulted when this flat is the one asking. */
  budget: number;
  cap: number;
};

export type AgentCtx = {
  config: AgentConfig;
  brain: Brain;
  /** Every flat in the building, from ENS — never a hardcoded list (§9.2). */
  flats: readonly string[];
  /** Public records of any flat, resolved from ENS. */
  profileOf: (name: string) => Promise<FlatProfile>;
  rules: { maxDb: number; curfew: string };
  /** Messages already accepted for a deal, oldest first. */
  history: (dealId: string) => readonly MessageRow[];
  now?: () => number;
};

const body = <T>(row: MessageRow): T => (JSON.parse(row.raw) as { body: T }).body;

/** Messages of one type in a deal, in order. */
const ofType = (rows: readonly MessageRow[], type: string): MessageRow[] =>
  rows.filter((r) => r.type === type && r.drop_reason === null);

/**
 * How many times these two have been round the loop, for §6's limit of four.
 * A round is one exchange in either direction, so the count is of the host's
 * moves: REQUEST, then each COUNTER it sent this neighbour.
 */
const roundsWith = (rows: readonly MessageRow[], neighbour: string): number =>
  1 + ofType(rows, "COUNTER").filter((r) => r.recipient === neighbour).length;

/**
 * Decide what this flat's agent does about one message. Returns an empty list
 * when the message is none of its business, which is the common case: every
 * agent sees every message on a public topic, and most of them are other
 * people's negotiations.
 */
export async function react(ctx: AgentCtx, msg: Message): Promise<Intent[]> {
  const me = ctx.config.name;
  // Own messages come back off the topic; reacting to them is how loops start.
  if (msg.from === me) return [];
  const rows = ctx.history(msg.dealId);

  if (msg.type === "REQUEST") return neighbourQuote(ctx, msg, rows);
  if (msg.type === "COUNTER" && msg.to === me) return neighbourCounter(ctx, msg, rows);
  if (msg.type === "QUOTE" && msg.to === me) return hostOnQuote(ctx, msg, rows);
  if (msg.type === "ACCEPT" && msg.to === me) return hostOnAccept(ctx, msg, rows);
  if (msg.type === "DECLINE" && msg.to === me)
    return [{ kind: "note", line: `${msg.from} declined: ${(msg.body as { reason: string }).reason}` }];
  return [];
}

/** A neighbour prices a request against its owner's own night. */
async function neighbourQuote(
  ctx: AgentCtx,
  msg: Extract<Message, { type: "REQUEST" }>,
  rows: readonly MessageRow[],
): Promise<Intent[]> {
  const me = ctx.config.name;
  // Already answered this one; a re-delivered REQUEST must not double-quote.
  if (ofType(rows, "QUOTE").some((r) => r.sender === me)) return [];

  const out = await priceRequest(ctx.brain, {
    request: msg.body,
    flat: ctx.config.profile,
    owner: ctx.config.owner,
    rules: ctx.rules,
  });
  const d = out.decision;
  const base = { v: 1 as const, dealId: msg.dealId, from: me, to: msg.from, ts: new Date(ctx.now?.() ?? Date.now()).toISOString() };
  if (d.action === "DECLINE")
    return [{ kind: "publish", msg: { ...base, type: "DECLINE", body: { reason: d.reason } }, why: `priced by ${out.source}` }];
  return [
    {
      kind: "publish",
      msg: {
        ...base,
        type: "QUOTE",
        body: { price: d.price, currency: "USDC" as const, reason: d.reason, ...(d.conditions ? { conditions: d.conditions } : {}) },
      },
      why: `priced by ${out.source}`,
    },
  ];
}

/**
 * A neighbour answers a counter-offer. The floor is not advice: an agent that
 * takes less than its owner's floor has sold something its owner said was not
 * for sale, so the guardrail decides and the model is not consulted at all.
 */
function neighbourCounter(
  ctx: AgentCtx,
  msg: Extract<Message, { type: "COUNTER" }>,
  rows: readonly MessageRow[],
): Intent[] {
  const me = ctx.config.name;
  const req = ofType(rows, "REQUEST")[0];
  if (!req) return [{ kind: "note", line: `counter for unknown deal ${msg.dealId}` }];
  const request = body<{ start: string; end: string }>(req);
  const start = msg.body.start ?? request.start;
  const end = msg.body.end ?? request.end;
  const quiet = quietMinutes(start, end, ctx.config.profile.quiet);
  const price = msg.body.price ?? 0;
  const rounds = roundsWith(rows, me);
  const limit = guardrails.roundLimit({ rounds });
  const base = { v: 1 as const, dealId: msg.dealId, from: me, to: msg.from, ts: new Date(ctx.now?.() ?? Date.now()).toISOString() };
  if (limit.decision !== "allow")
    return [
      { kind: "publish", msg: { ...base, type: "DECLINE", body: { reason: "We have been round this enough times." } }, why: limit.rule },
    ];

  const check = guardrails.neighbourAccept({
    price,
    floor: ctx.config.profile.floor,
    ceiling: ctx.config.profile.ceiling,
    quietMinutes: quiet,
  });
  if (check.decision !== "allow")
    return [
      {
        kind: "publish",
        msg: { ...base, type: "DECLINE", body: { reason: "That is below what I can accept for those hours." } },
        why: `${check.rule}: ${check.detail}`,
      },
    ];
  return [
    { kind: "publish", msg: { ...base, type: "ACCEPT", body: { price, terms: { endBy: end } } }, why: `${check.rule}: ${check.detail}` },
  ];
}

/**
 * The host collects quotes and only moves once every neighbour has answered —
 * or declined. Acting on a partial set would mean committing money before
 * knowing the bill, which is the mistake the budget guardrail exists to catch.
 */
async function hostOnQuote(ctx: AgentCtx, msg: Message, rows: readonly MessageRow[]): Promise<Intent[]> {
  const me = ctx.config.name;
  const neighbours = ctx.flats.filter((f) => f !== me);
  const quotes = ofType(rows, "QUOTE");
  const declined = new Set(ofType(rows, "DECLINE").map((r) => r.sender));
  const answered = new Set([...quotes.map((r) => r.sender), ...declined]);
  if (!neighbours.every((n) => answered.has(n))) return [];
  // Already past the quoting stage — a late quote does not reopen it.
  if (ofType(rows, "COUNTER").length > 0 || ofType(rows, "ACCEPT").length > 0) return [];

  const req = ofType(rows, "REQUEST")[0];
  if (!req) return [{ kind: "note", line: `quotes for unknown deal ${msg.dealId}` }];
  const request = body<Request>(req);
  // Each quoter's floor comes from its own ENS record, not from the quote: the
  // host has to know what a neighbour will actually accept before it counters,
  // and a price a neighbour sends is not evidence of its own floor.
  const priced = await Promise.all(
    quotes.map(async (r) => {
      const flat = String(r.sender);
      const q = body<{ price: number; reason?: string }>(r);
      return { flat, price: q.price, floor: (await ctx.profileOf(flat)).floor, ...(q.reason ? { reason: q.reason } : {}) };
    }),
  );

  const out = await planHost(ctx.brain, {
    request,
    quotes: priced,
    budget: ctx.config.budget,
    owner: ctx.config.owner,
  });
  const base = { v: 1 as const, dealId: msg.dealId, from: me, ts: new Date(ctx.now?.() ?? Date.now()).toISOString() };
  const budget = guardrails.hostCommitment({
    prices: priced.map((q) => q.price),
    budget: ctx.config.budget,
    cap: ctx.config.cap,
  });

  if (out.decision.action === "COUNTER") {
    return out.decision.counters.map((c) => ({
      kind: "publish" as const,
      msg: { ...base, type: "COUNTER" as const, to: c.flat, body: { price: c.price } },
      why: `${budget.rule}: ${budget.detail}`,
    }));
  }
  if (out.decision.action === "CANCEL")
    return [{ kind: "note", line: `host cancelled ${msg.dealId}: ${out.decision.reason}` }];

  const accepts: Intent[] = priced.map((q) => ({
    kind: "publish" as const,
    msg: { ...base, type: "ACCEPT" as const, to: q.flat, body: { price: q.price, terms: { endBy: request.end } } },
    why: `${budget.rule}: ${budget.detail}`,
  }));
  if (budget.decision === "deny") return [{ kind: "note", line: `host will not commit: ${budget.detail}` }];
  if (budget.decision === "needs-human")
    return [{ kind: "needs-human", dealId: msg.dealId, detail: budget.detail, resume: accepts }];
  return accepts;
}

/** Every affected flat has accepted, so the host funds it. */
function hostOnAccept(ctx: AgentCtx, msg: Message, rows: readonly MessageRow[]): Intent[] {
  const me = ctx.config.name;
  const neighbours = ctx.flats.filter((f) => f !== me);
  const accepted = ofType(rows, "ACCEPT").filter((r) => r.sender !== me);
  const declined = new Set(ofType(rows, "DECLINE").map((r) => r.sender));
  const covered = neighbours.filter((n) => !declined.has(n));
  if (!covered.every((n) => accepted.some((a) => a.sender === n))) return [];
  if (ofType(rows, "ESCROWED").length > 0) return [];

  const prices = accepted.map((r) => ({ flat: String(r.sender), price: body<{ price: number }>(r).price }));
  return [{ kind: "escrow", dealId: msg.dealId, prices, why: `${covered.length} flats accepted` }];
}
