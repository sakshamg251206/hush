import type { Message, Unsigned } from "@hush/protocol";
import type { BuildingProfile, FlatProfile } from "@hush/ens";
import { planHost, priceRequest, type Brain, type Request } from "../brain/index.js";
import { detectViolation, type Reading } from "../meter/index.js";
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
  /** The host broke the deal: tear up the pending schedule and write a new split. */
  | { kind: "recompute"; dealId: string; evidence: string[]; why: string }
  /** Write this flat's own `hush.rep` to ENS, with its own key. */
  | { kind: "rep"; dealId: string; kept: boolean; why: string }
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
    /**
     * Own messages come back off the topic; re-deciding on them is how loops
     * start. Three of them are not an echo but a trigger, and each is safe
     * because what it leads to is guarded by something already on the log:
     *
     *  - the host's own ACCEPT is the moment it committed, so it is the moment
     *    to check whether the deal is whole (and `hostMaybeEscrow` stops once
     *    an ESCROWED exists);
     *  - this flat's own READING is the most natural trigger there is — my
     *    meter just heard something — and one VIOLATION on the log ends it;
     *  - the host's own SETTLED is when the books close, and the reputation
     *    write is idempotent in the only way that matters: it is computed from
     *    the record on chain, not accumulated in memory.
     */
    if (msg.type === "ACCEPT" && iAmHost) return hostMaybeEscrow(ctx, msg.dealId, rows);
    if (msg.type === "READING") return neighbourWatch(ctx, msg.dealId, rows);
    if (msg.type === "SETTLED") return partyRep(ctx, msg.dealId, rows);
    return [];
  }

  if (msg.type === "REQUEST") return neighbourQuote(ctx, msg, rows);
  if (msg.type === "COUNTER" && msg.to === me) return neighbourCounter(ctx, msg, rows);
  if (msg.type === "QUOTE" && msg.to === me && iAmHost) return hostOnQuote(ctx, msg, rows);
  if (msg.type === "ACCEPT" && msg.to === me && iAmHost) return hostMaybeEscrow(ctx, msg.dealId, rows);
  if (msg.type === "DECLINE" && msg.to === me) {
    const note: Intent = { kind: "note", line: `${msg.from} declined: ${(msg.body as { reason: string }).reason}` };
    /**
     * A decline is an answer. `hostOnQuote` waits until every neighbour has
     * said something before it plans, so if the *last* flat to answer declines
     * and a decline only writes a note, the host never plans at all and the
     * deal stalls on the topic for good.
     *
     * That is not hypothetical: on the live topic 201 and 402 quoted, 302 and
     * 502 declined, 502 answered last, and deal hush-1796478689785 simply
     * stopped — four agents had spoken and the host never replied to any of
     * them. The planner already handles a shorter list of quotes; it was only
     * never reached.
     */
    return iAmHost ? [note, ...(await hostOnQuote(ctx, msg, rows))] : [note];
  }
  // Past the handshake: these three are how a funded deal reaches an end.
  if (msg.type === "READING") return neighbourWatch(ctx, msg.dealId, rows);
  if (msg.type === "VIOLATION" && iAmHost) return hostRecompute(ctx, msg, rows);
  if (msg.type === "SETTLED") return partyRep(ctx, msg.dealId, rows);
  return [];
}

/**
 * What was actually agreed, as the public log records it — not what was first
 * asked for.
 *
 * The meters judge the night against the agreed end, and the host may well have
 * shortened the window to afford it: using `REQUEST.end` would let a host buy a
 * short night and then be measured against a long one. The end therefore comes
 * from the host's own ACCEPT terms, and `affected` is only the flats that are
 * covered, because a reading from a flat that declined is not evidence about a
 * deal it is not part of.
 */
function agreed(rows: readonly MessageRow[]): { host: string; end: string; maxDb: number; affected: string[] } | null {
  const req = ofType(rows, "REQUEST")[0];
  if (!req) return null;
  const host = String(req.sender);
  const request = body<Request>(req);
  const hostCounters = ofType(rows, "COUNTER").filter((r) => r.sender === host);
  const hostAccepts = ofType(rows, "ACCEPT").filter((r) => r.sender === host);

  /**
   * Both ways a flat ends up covered, because the escrow pays both.
   *
   * A flat the host simply accepted is bound by the host's own ACCEPT. A flat
   * the host *countered* is bound by its own ACCEPT of that counter — and
   * reading only the host's ACCEPTs missed exactly those flats. On the live
   * topic 502 countered 402 down to its floor, 402 accepted, 402 was paid 225
   * hUSDC, and yet 402 was not "affected": its meter was not evidence, it
   * could not report a breach of a deal it was party to, and it never wrote
   * its own reputation. Had 402 been the only flat charging, the night could
   * not have been policed at all.
   *
   * The reply has to match the offer, exactly as `hostMaybeEscrow` demands
   * before it funds anything: an ACCEPT at some other number is not an
   * acceptance, and treating it as one would let a flat write itself into a
   * deal the host never agreed to.
   */
  const acceptedCounter = ofType(rows, "ACCEPT").filter((r) => {
    if (r.recipient !== host) return false;
    const offer = hostCounters.filter((c) => c.recipient === r.sender).at(-1);
    return offer !== undefined && body<{ price: number }>(r).price === (body<{ price?: number }>(offer).price ?? 0);
  });
  const affected = [
    ...new Set([
      ...hostAccepts.map((r) => String(r.recipient)),
      ...acceptedCounter.map((r) => String(r.sender)),
    ]).values(),
  ].filter(Boolean);
  if (!affected.length) return null;

  /**
   * Terms come only from what the host signed.
   *
   * Membership and terms are different questions, and answering both from the
   * same pile of ACCEPTs let a neighbour set the end of the night: its own
   * ACCEPT carries a `terms.endBy`, and the latest end wins, so one flat could
   * push the agreed end far enough into the future that the past-end rule
   * could never fire and the host could play music until morning. A
   * counterparty does not get to write the contract. The end is the host's own
   * ACCEPT terms, or the `end` on a COUNTER the host signed; the neighbour's
   * reply only decides whether it is covered.
   *
   * The latest of those wins: if the host's own terms disagree, it is held to
   * the longest quiet it promised rather than the most convenient.
   */
  const ends = [
    ...hostAccepts.map((r) => body<{ terms?: { endBy?: string } }>(r).terms?.endBy),
    ...hostCounters.map((r) => body<{ end?: string }>(r).end),
  ].filter((e): e is string => typeof e === "string");
  const counters = hostCounters
    .map((r) => body<{ maxDb?: number }>(r).maxDb)
    .filter((d): d is number => typeof d === "number");
  return {
    host,
    end: ends.sort().at(-1) ?? request.end,
    maxDb: Math.min(request.maxDb, ...counters),
    affected,
  };
}

/**
 * The readings on this topic, as evidence — and the verdict they support.
 *
 * One function because three different agents ask the same question and must
 * get the same answer: the neighbour deciding whether to report, the host
 * deciding whether to forfeit its bond, and every agent deciding what its
 * reputation should say. Two copies of this would be two verdicts.
 *
 * The timestamp filter is the part that is not obvious. A READING's `ts` is
 * checked against consensus time by the protocol (§4.2), but `windowStart` is
 * just a number in the body — so a flat with its own key can sign a reading
 * *now* that claims to describe 3am, and have the host penalised for a window
 * that never happened. A window cannot start after the message that reports it
 * was written, and a meter reports what it just heard; anything else is not
 * late evidence, it is invented evidence.
 */
const EVIDENCE_AGE_MS = 60 * 60_000;

function verdict(
  rows: readonly MessageRow[],
  terms: { end: string; maxDb: number; affected: string[] },
): { violation: ReturnType<typeof detectViolation>; readings: Reading[] } {
  const readings: Reading[] = [];
  for (const r of ofType(rows, "READING")) {
    if (r.id === null) continue;
    const b = body<{ windowStart: string; maxDb: number }>(r);
    const signedAt = Date.parse(r.msg_ts ?? "");
    const start = Date.parse(b.windowStart);
    if (!Number.isFinite(signedAt) || !Number.isFinite(start)) continue;
    if (start > signedAt + 30_000 || start < signedAt - EVIDENCE_AGE_MS) continue;
    readings.push({ id: r.id, flat: String(r.sender), windowStart: b.windowStart, maxDb: b.maxDb });
  }
  return { violation: detectViolation(readings, terms), readings };
}

/**
 * A neighbour reads the meters and says so.
 *
 * It reports only a deal it is itself covered by, and only when its **own**
 * signed readings are part of the evidence. The host reporting its own offence
 * is the one version no neighbour and no judge would believe, and a bystander
 * reporting on a night it was not part of is not a witness. The rule is the
 * deterministic one in `meter/`, over rows from the public log — so every
 * neighbour and every judge replaying the topic reaches the same verdict.
 */
function neighbourWatch(ctx: AgentCtx, dealId: string, rows: readonly MessageRow[]): Intent[] {
  const me = ctx.config.name;
  const terms = agreed(rows);
  if (!terms || terms.host === me || !terms.affected.includes(me)) return [];
  const escrowed = ofType(rows, "ESCROWED").at(-1);
  // Before the money is held there is nothing to penalise, and after a
  // VIOLATION is on the log the point is already made.
  if (!escrowed || ofType(rows, "VIOLATION").length > 0 || ofType(rows, "SETTLED").length > 0) return [];

  const { violation, readings } = verdict(rows, { end: terms.end, maxDb: terms.maxDb, affected: terms.affected });
  if (!violation) return [];
  const own = new Set(readings.filter((r) => r.flat === me).map((r) => r.id));
  if (!violation.evidence.some((id) => own.has(id))) return [];

  const { bond } = body<{ bond: number }>(escrowed);
  return [
    {
      kind: "publish",
      msg: {
        v: 1,
        type: "VIOLATION",
        dealId,
        from: me,
        ts: new Date(ctx.now?.() ?? Date.now()).toISOString(),
        body: { rule: violation.rule, evidence: violation.evidence, penalty: bond },
      },
      why: `my own meter is part of the evidence (${violation.evidence.length} windows)`,
    },
  ];
}

/**
 * The host's agent, told in public that its owner broke the deal.
 *
 * It does not get to argue. The schedule that would have returned the bond is
 * deleted and replaced with one that spreads it across the flats that were kept
 * awake — signed by the host's own key, against its own money, because the
 * alternative is an escrow that pays out as if nothing happened.
 *
 * It re-derives the verdict from the log rather than trusting the message: a
 * VIOLATION is a claim by a neighbour, and a neighbour that could make the host
 * forfeit a bond by asserting one would be a neighbour worth bribing.
 */
function hostRecompute(ctx: AgentCtx, msg: Message, rows: readonly MessageRow[]): Intent[] {
  const terms = agreed(rows);
  if (!terms) return [{ kind: "note", line: `violation on a deal with no agreed terms: ${msg.dealId}` }];
  if (!ofType(rows, "ESCROWED").length) return [{ kind: "note", line: `${msg.dealId} is not funded; nothing to re-split` }];
  if (ofType(rows, "SETTLED").length) return [{ kind: "note", line: `${msg.dealId} is already settled` }];

  /**
   * Only the first violation on the log is acted on. The store already refuses
   * a second one (a deal that is `violated` cannot become `violated` again), so
   * this is belt and braces — but the thing it braces against is re-splitting an
   * escrow twice, which is the most expensive mistake in the file.
   */
  const first = ofType(rows, "VIOLATION")[0];
  if (first && (first.sender !== msg.from || first.msg_ts !== msg.ts))
    return [{ kind: "note", line: `${msg.dealId} was already re-split on ${first.sender}'s report` }];

  const { violation: mine } = verdict(rows, { end: terms.end, maxDb: terms.maxDb, affected: terms.affected });
  if (!mine)
    return [
      {
        kind: "note",
        line: `${msg.from} reported a violation on ${msg.dealId} that the readings on this topic do not support — not re-splitting`,
      },
    ];
  return [{ kind: "recompute", dealId: msg.dealId, evidence: mine.evidence, why: `${mine.rule}, re-derived from the log` }];
}

/**
 * The night is over and paid for, so each agent writes its own record of it.
 *
 * Its own, and only its own: the grant on the shared resolver is narrowed to
 * `setText(…, "hush.rep")`, and an agent writing a neighbour's reputation —
 * which that grant unfortunately permits (README's open trust assumptions) — is
 * something this code declines to do even though the chain would allow it.
 */
function partyRep(ctx: AgentCtx, dealId: string, rows: readonly MessageRow[]): Intent[] {
  const me = ctx.config.name;
  const terms = agreed(rows);
  if (!terms || (terms.host !== me && !terms.affected.includes(me))) return [];
  /**
   * What the readings prove, not what somebody alleged.
   *
   * A party to the deal can get a VIOLATION onto the log, and the host already
   * refuses to re-split on one the readings do not support — so taking the
   * message's existence as the verdict would let a neighbour blacken a host's
   * public reputation for free, on an accusation the same code declined to act
   * on. Reputation and money answer to the same evidence.
   */
  const broken = verdict(rows, { end: terms.end, maxDb: terms.maxDb, affected: terms.affected }).violation !== null;
  // A neighbour kept its side of any deal it did not host. The host kept its
  // side only if nobody proved otherwise.
  return [{ kind: "rep", dealId, kept: terms.host === me ? !broken : true, why: broken ? "the deal was broken" : "the deal was kept" }];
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
    return [{ kind: "publish", msg: { ...base, type: "DECLINE", body: { reason: d.reason } }, why: priced(out) }];
  return [
    {
      kind: "publish",
      msg: {
        ...base,
        type: "QUOTE",
        body: { price: d.price, currency: "USDC" as const, reason: d.reason, ...(d.conditions ? { conditions: d.conditions } : {}) },
      },
      why: priced(out),
    },
  ];
}

/**
 * Where a price came from, and — when it did not come from the model — why.
 *
 * "priced by fallback" on its own is the least useful line in the log: it is
 * also what you see when the API key is missing, when the model returned prose
 * instead of JSON, and when it quoted below its owner's floor. Those are three
 * different problems and the demo should not make you guess which. The claim
 * being made on stage is that agents price their owner's situation, so the one
 * thing that must never be quiet is the formula standing in for them.
 */
const priced = (out: { source: string; notes: string[] }): string =>
  out.source === "llm"
    ? "priced by llm"
    : `priced by fallback — ${out.notes.join("; ") || "no reason recorded"}`;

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

  /**
   * Giving up has to be said out loud.
   *
   * All three ways a host can fail to commit used to return a `note`, which is
   * a line in this process's own log and nowhere else. Every neighbour that
   * quoted was left waiting for an answer that would never come, and the page
   * sat on "a deal is happening now" forever, because the topic — the only
   * thing either of them reads — never learned the night was off. A DECLINE to
   * each flat that answered closes the round for all of them.
   */
  const givingUp = (reason: string): Intent[] =>
    priced.map((q) => ({
      kind: "publish" as const,
      msg: { ...base, type: "DECLINE" as const, to: q.flat, body: { reason } },
      why: `host.budget: ${reason}`,
    }));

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
      return [
        { kind: "note", line: `even after countering, ${msg.dealId} is over budget: ${after.detail}` },
        ...givingUp(`even after countering, this night is over my owner's budget (${after.detail})`),
      ];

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
    return [
      { kind: "note", line: `host cancelled ${msg.dealId}: ${out.decision.reason}` },
      ...givingUp(out.decision.reason),
    ];

  const accepts: Intent[] = priced.map((q) => ({
    kind: "publish" as const,
    msg: { ...base, type: "ACCEPT" as const, to: q.flat, body: { price: q.price, terms: { endBy: request.end } } },
    why: `${budget.rule}: ${budget.detail}`,
  }));
  if (budget.decision === "deny")
    return [
      { kind: "note", line: `host will not commit: ${budget.detail}` },
      ...givingUp(`this night is over my owner's budget (${budget.detail})`),
    ];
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
  /**
   * A night nobody charges for is still a deal — it is just not a payment.
   *
   * Every flat quoting zero is the correct answer to a Tuesday afternoon, and
   * the first live run through the new front door did exactly that and then
   * created a Hedera escrow account to hold nothing, which `splitTx` rightly
   * refused as "no payouts and no refund". The account creation was spent
   * before the refusal. Nothing to hold means nothing to schedule and nothing
   * to settle, so it says so and stops.
   */
  const total = prices.reduce((s, p) => s + p.price, 0);
  if (total === 0)
    return [
      {
        kind: "note",
        line: `${dealId} is agreed at no cost — ${covered.length} flat(s) do not mind these hours, so there is nothing to escrow`,
      },
    ];

  const escrow: Intent = { kind: "escrow", dealId, prices, why: `${budget.rule}: ${budget.detail}` };
  if (budget.decision === "deny") return [{ kind: "note", line: `host will not fund ${dealId}: ${budget.detail}` }];
  if (budget.decision === "needs-human") return [{ kind: "needs-human", dealId, detail: budget.detail, resume: [escrow] }];
  return [escrow];
}
