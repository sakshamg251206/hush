import type { Message, Unsigned } from "@hush/protocol";
import type { BuildingProfile, FlatProfile } from "@hush/ens";
import { planHost, priceRequest, type Brain, type Request } from "../brain/index.js";
import { DEFAULT_TZ, quietMinutes, type Owner } from "../brain/fallback.js";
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
  rules: BuildingProfile["rules"];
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
 * What this host may spend on *this* night.
 *
 * `config.budget` is the owner's standing limit, set once in their private
 * config. A person organising one party also says what that party is worth to
 * them, and §4.2 already puts that number in the REQUEST body — so the binding
 * limit is the lower of the two. Reading it back off the host's own REQUEST
 * rather than holding it in memory means a restarted daemon, or any neighbour
 * replaying the topic, computes the same limit: the budget is part of the public
 * record of what was asked for, not process state that a crash can lose.
 */
function effectiveBudget(ctx: AgentCtx, rows: readonly MessageRow[]): number {
  const req = ofType(rows, "REQUEST")[0];
  const asked = req ? body<{ budget?: number }>(req).budget : undefined;
  return asked === undefined ? ctx.config.budget : Math.min(ctx.config.budget, asked);
}

/**
 * Decide what this flat's agent does about one message. Returns an empty list
 * when the message is none of its business, which is the common case: every
 * agent sees every message on a public topic, and most of them are other
 * people's negotiations.
 */
export async function react(ctx: AgentCtx, msg: Message): Promise<Intent[]> {
  const me = ctx.config.name;
  const rows = ctx.history(msg.dealId);
  /**
   * Being addressed is not the same as being in charge. A deal belongs to
   * whoever opened it, so an agent only wears the host's hat on a deal whose
   * REQUEST it signed itself — otherwise anyone could post a QUOTE naming me and
   * have my agent start spending my money on a party I never asked for.
   */
  const iAmHost = ofType(rows, "REQUEST")[0]?.sender === me;

  if (msg.from === me) {
    // Own messages come back off the topic; re-deciding on them is how loops
    // start. The one exception is the host's own ACCEPT, which is the moment it
    // committed — and therefore the moment to check whether the deal is whole.
    if (msg.type === "ACCEPT" && iAmHost) return hostMaybeEscrow(ctx, msg.dealId, rows);
    return [];
  }

  if (msg.type === "REQUEST") return neighbourQuote(ctx, msg, rows);
  if (msg.type === "COUNTER" && msg.to === me) return neighbourCounter(ctx, msg, rows);
  if (msg.type === "QUOTE" && msg.to === me && iAmHost) return hostOnQuote(ctx, msg, rows);
  if (msg.type === "ACCEPT" && msg.to === me && iAmHost) return hostMaybeEscrow(ctx, msg.dealId, rows);
  if (msg.type === "DECLINE" && msg.to === me)
    return [{ kind: "note", line: `${msg.from} declined: ${(msg.body as { reason: string }).reason}` }];
  return [];
}

/**
 * Quotes this host may act on: addressed to it, from a flat ENS says is in this
 * building, and one per flat. Without the first two a stranger's message counts
 * toward "everyone has answered"; without the third a neighbour can quote twice
 * and be paid twice.
 */
const fromNeighbours = (rows: readonly MessageRow[], type: string, me: string, neighbours: readonly string[]): MessageRow[] => {
  const seen = new Set<string>();
  return ofType(rows, type).filter((r) => {
    const s = String(r.sender);
    if (r.recipient !== me || !neighbours.includes(s) || seen.has(s)) return false;
    seen.add(s);
    return true;
  });
};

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
  const quiet = quietMinutes(start, end, ctx.config.profile.quiet, ctx.rules.tz ?? DEFAULT_TZ);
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
  const quotes = fromNeighbours(rows, "QUOTE", me, neighbours);
  const declined = new Set(fromNeighbours(rows, "DECLINE", me, neighbours).map((r) => r.sender));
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

  /**
   * The planner is told the limit that will actually be enforced, not the
   * owner's standing one. Handing it the larger number produced an agent that
   * cheerfully planned to accept every quote and was then refused by its own
   * guardrail — a deal that dies in a note instead of a counter-offer, for no
   * reason the neighbours can see.
   */
  const limit = effectiveBudget(ctx, rows);
  const out = await planHost(ctx.brain, {
    request,
    quotes: priced,
    budget: limit,
    owner: ctx.config.owner,
  });
  const base = { v: 1 as const, dealId: msg.dealId, from: me, ts: new Date(ctx.now?.() ?? Date.now()).toISOString() };
  const budget = guardrails.hostCommitment({
    prices: priced.map((q) => q.price),
    budget: limit,
    cap: ctx.config.cap,
  });

  if (out.decision.action === "COUNTER") {
    /**
     * Countering some flats means accepting the rest, and it has to be said out
     * loud in the same breath. A plan that only sends counters leaves every
     * other neighbour with no answer at all: they are not negotiating, so they
     * never speak again, and the host waits for a reply nobody owes it. The
     * deal then cannot complete — found by running it, not by reading it.
     *
     * The bill is re-checked against the prices this actually commits to,
     * because "counter the expensive ones" is only affordable if the ones left
     * at their quoted price are counted too.
     */
    const countered = new Map(out.decision.counters.map((c) => [c.flat, c.price]));
    const bill = priced.map((q) => countered.get(q.flat) ?? q.price);
    const after = guardrails.hostCommitment({ prices: bill, budget: limit, cap: ctx.config.cap });
    if (after.decision === "deny")
      return [{ kind: "note", line: `even after countering, ${msg.dealId} is over budget: ${after.detail}` }];

    const moves: Intent[] = priced.map((q) => {
      const counter = countered.get(q.flat);
      return counter === undefined
        ? {
            kind: "publish" as const,
            msg: { ...base, type: "ACCEPT" as const, to: q.flat, body: { price: q.price, terms: { endBy: request.end } } },
            why: `${after.rule}: accepted at its quote`,
          }
        : {
            kind: "publish" as const,
            msg: { ...base, type: "COUNTER" as const, to: q.flat, body: { price: counter } },
            why: `${budget.rule}: ${budget.detail}`,
          };
    });
    // An above-cap bill waits for a person before any of it is sent, counters
    // included: asking a neighbour to drop their price is already a commitment.
    if (after.decision === "needs-human")
      return [{ kind: "needs-human", dealId: msg.dealId, detail: after.detail, resume: moves }];
    return moves;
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

/**
 * Fund the night, but only on terms this host itself set.
 *
 * The price escrowed for a flat is read from the host's **own** outbound message
 * to that flat — never from the neighbour's reply. A neighbour writes the `price`
 * field in its own ACCEPT, so trusting it would let any flat name its own fee
 * after the fact and have the host's agent pay it.
 *
 * Two ways a price becomes agreed, and both end at a number the host chose:
 *  - the host ACCEPTed the quote, so the host's ACCEPT carries the price; or
 *  - the host COUNTERed and the neighbour ACCEPTed, so the host's COUNTER
 *    carries it, and the neighbour's reply must agree or it is not a deal.
 */
function hostMaybeEscrow(ctx: AgentCtx, dealId: string, rows: readonly MessageRow[]): Intent[] {
  const me = ctx.config.name;
  const neighbours = ctx.flats.filter((f) => f !== me);
  if (ofType(rows, "ESCROWED").length > 0) return [];

  const declined = new Set(fromNeighbours(rows, "DECLINE", me, neighbours).map((r) => String(r.sender)));
  const covered = neighbours.filter((n) => !declined.has(n));
  if (!covered.length) return [{ kind: "note", line: `nobody accepted ${dealId}` }];

  const mine = (type: string, to: string): MessageRow | undefined =>
    ofType(rows, type).filter((r) => r.sender === me && r.recipient === to).at(-1);
  const theirAccept = new Map(fromNeighbours(rows, "ACCEPT", me, neighbours).map((r) => [String(r.sender), r]));

  const prices: { flat: string; price: number }[] = [];
  for (const flat of covered) {
    const accepted = mine("ACCEPT", flat);
    if (accepted) {
      prices.push({ flat, price: body<{ price: number }>(accepted).price });
      continue;
    }
    const countered = mine("COUNTER", flat);
    const reply = theirAccept.get(flat);
    if (!countered || !reply) return []; // still negotiating with somebody
    const offered = body<{ price?: number }>(countered).price ?? 0;
    if (body<{ price: number }>(reply).price !== offered)
      return [{ kind: "note", line: `${flat} accepted a different price than ${me} offered; not funding` }];
    prices.push({ flat, price: offered });
  }

  // The budget is checked again here, against the prices actually about to be
  // paid. The earlier check was on quotes; this one is on the bill.
  const budget = guardrails.hostCommitment({
    prices: prices.map((p) => p.price),
    budget: effectiveBudget(ctx, rows),
    cap: ctx.config.cap,
  });
  const escrow: Intent = { kind: "escrow", dealId, prices, why: `${budget.rule}: ${budget.detail}` };
  if (budget.decision === "deny") return [{ kind: "note", line: `host will not fund ${dealId}: ${budget.detail}` }];
  if (budget.decision === "needs-human") return [{ kind: "needs-human", dealId, detail: budget.detail, resume: [escrow] }];
  return [escrow];
}
