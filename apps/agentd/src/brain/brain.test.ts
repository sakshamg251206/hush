import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anthropicLlm, openaiLlm } from "./llm.js";
import {
  BUILDING_RULES,
  extractJson,
  FALLBACK_REASONS,
  leaksContext,
  persona,
  planHost,
  priceRequest,
  privateTokens,
  type Brain,
  type Llm,
  type Request,
} from "./index.js";

// No test in this file touches the network: the LLM boundary is one injected
// function, so every path (good output, bad output, leak, outage) is a stub.
const stub = (...replies: (string | Error)[]): { brain: Brain; calls: number } => {
  let i = 0;
  const llm: Llm = async () => {
    const r = replies[Math.min(i++, replies.length - 1)];
    if (r instanceof Error) throw r;
    return r ?? "";
  };
  return {
    brain: { llm },
    get calls() {
      return i;
    },
  };
};

const saturdayNight: Request = {
  start: "2026-12-05T22:00:00.000Z",
  end: "2026-12-06T01:00:00.000Z",
  maxDb: 70,
  kind: "party",
};

const f402 = persona("402");
const input = { request: saturdayNight, flat: f402.profile, rules: BUILDING_RULES, owner: f402.owner };

describe("priceRequest", () => {
  it("takes a valid model quote as-is", async () => {
    const { brain } = stub('{"action":"QUOTE","price":400000,"reason":"early start tomorrow"}');
    const out = await priceRequest(brain, input);
    expect(out.source).toBe("llm");
    expect(out.decision).toEqual({
      action: "QUOTE",
      price: 400_000,
      conditions: {},
      reason: "early start tomorrow",
    });
  });

  it("keeps conditions the model asked for", async () => {
    const { brain } = stub(
      '{"action":"QUOTE","price":300000,"conditions":{"endBy":"2026-12-06T00:00:00.000Z"},"reason":"fine if it ends earlier"}',
    );
    const out = await priceRequest(brain, input);
    if (out.decision.action !== "QUOTE") throw new Error("expected a quote");
    expect(out.decision.conditions).toEqual({ endBy: "2026-12-06T00:00:00.000Z" });
  });

  it("retries once, then falls back", async () => {
    const s = stub("not json at all");
    const out = await priceRequest(s.brain, input);
    expect(s.calls).toBe(2);
    expect(out.source).toBe("fallback");
    expect(out.notes).toHaveLength(2);
    expect(out.decision).toHaveProperty("price", 562_500);
  });

  it("accepts a good answer on the second attempt", async () => {
    const s = stub("sorry, I can't do that", '{"action":"QUOTE","price":600000,"reason":"bad night for me"}');
    const out = await priceRequest(s.brain, input);
    expect(s.calls).toBe(2);
    expect(out.source).toBe("llm");
    expect(out.decision).toHaveProperty("price", 600_000);
  });

  it("falls back when there is no API key at all, without ever calling out", async () => {
    const out = await priceRequest({ llm: null }, input);
    expect(out.source).toBe("fallback");
    expect(out.notes).toEqual(["no LLM configured"]);
  });

  it("falls back when the API itself fails", async () => {
    const out = await priceRequest(stub(new Error("529 overloaded")).brain, input);
    expect(out.source).toBe("fallback");
    expect(out.notes.join(" ")).toContain("529");
  });

  it("rejects a float price — money is integer minor units", async () => {
    const out = await priceRequest(stub('{"action":"QUOTE","price":400000.5,"reason":"ok"}').brain, input);
    expect(out.source).toBe("fallback");
  });

  it("rejects a quote below the flat's own ENS floor", async () => {
    const out = await priceRequest(stub('{"action":"QUOTE","price":1,"reason":"ok"}').brain, input);
    expect(out.source).toBe("fallback");
    expect(out.notes.join(" ")).toContain("below floor");
  });

  it("rejects a quote on a date the owner blocked and does not allow quotes on", async () => {
    const out = await priceRequest(stub('{"action":"QUOTE","price":900000,"reason":"ok"}').brain, {
      ...input,
      request: { ...saturdayNight, start: "2026-12-07T22:00:00.000Z", end: "2026-12-08T01:00:00.000Z" },
      owner: { ...f402.owner, allowDndQuotes: false },
    });
    expect(out.source).toBe("fallback");
    expect(out.decision).toEqual({ action: "DECLINE", reason: FALLBACK_REASONS.dndRefuse });
  });

  it("rejects an unknown action or an extra key", async () => {
    expect((await priceRequest(stub('{"action":"MAYBE","price":1}').brain, input)).source).toBe("fallback");
    expect(
      (await priceRequest(stub('{"action":"DECLINE","reason":"no","price":5}').brain, input)).source,
    ).toBe("fallback");
  });
});

describe("the arithmetic is handed over, not asked for (§5)", () => {
  /**
   * A live window of 23:05-23:55 IST on 2026-12-06. 402 blocks 12-07 and 12-08,
   * so this night is *not* blocked — but it is in UTC on the 6th at 17:35, and
   * three of four agents got the conversion wrong on the real topic.
   */
  const sundayLate: Request = {
    start: "2026-12-06T17:35:00.000Z",
    end: "2026-12-06T18:25:00.000Z",
    maxDb: 75,
    kind: "party",
  };
  const kolkata = { ...BUILDING_RULES, tz: "Asia/Kolkata" };

  it("tells the model the local time, the dates spanned and whether any is blocked", async () => {
    let seen = "";
    const brain: Brain = {
      llm: async ({ user }) => {
        seen = user;
        return '{"action":"QUOTE","price":150000000,"reason":"ok"}';
      },
    };
    await priceRequest(brain, { request: sundayLate, flat: f402.profile, rules: kolkata, owner: f402.owner });
    const facts = JSON.parse(seen).facts;
    expect(facts.datesSpanned).toEqual(["2026-12-06"]);
    expect(facts.onBlockedDate).toBe(false);
    expect(facts.localStart).toContain("2026-12-06 23:05");
    expect(typeof facts.minutesInsideYourQuietHours).toBe("number");
  });

  it("a flat whose quiet hours the night never touches is told it costs nothing", async () => {
    let seen = "";
    const brain: Brain = {
      llm: async ({ user }) => {
        seen = user;
        return '{"action":"QUOTE","price":0,"reason":"fine by me"}';
      },
    };
    // A flat that sleeps from 00:30: 23:05-23:55 never touches its quiet hours,
    // however late the UTC timestamp makes the night look.
    const f502 = persona("502");
    const lateSleeper = { ...f502.profile, quiet: { weekday: "00:30-09:00", weekend: "00:30-09:00" } };
    await priceRequest(brain, { request: sundayLate, flat: lateSleeper, rules: kolkata, owner: f502.owner });
    expect(JSON.parse(seen).facts.minutesInsideYourQuietHours).toBe(0);
  });

  it("refuses a DECLINE on a date the owner never blocked, and prices it instead", async () => {
    const s = stub('{"action":"DECLINE","reason":"this night will not work for me"}');
    const out = await priceRequest(s.brain, { request: sundayLate, flat: f402.profile, rules: kolkata, owner: f402.owner });
    expect(s.calls).toBe(2); // tried once, retried once, then gave up on the model
    expect(out.source).toBe("fallback");
    expect(out.decision.action).toBe("QUOTE");
  });

  it("still lets a flat decline a date its owner did block", async () => {
    const blocked: Request = { ...sundayLate, start: "2026-12-07T17:35:00.000Z", end: "2026-12-07T18:25:00.000Z" };
    const { brain } = stub('{"action":"DECLINE","reason":"that date is blocked for me"}');
    const out = await priceRequest(brain, {
      request: blocked,
      flat: f402.profile,
      rules: kolkata,
      owner: { ...f402.owner, allowDndQuotes: false },
    });
    expect(out.source).toBe("llm");
    expect(out.decision.action).toBe("DECLINE");
  });
});

describe("the privacy boundary (§5, §13)", () => {
  it("tokenises only the identifying parts of the private context", () => {
    expect(privateTokens("Final exam Sunday 9am, needs to be asleep by 23:00 Saturday.")).toEqual(
      expect.arrayContaining(["final", "exam", "sunday", "9am", "asleep", "23:00", "saturday"]),
    );
    // Words that identify nothing are not worth blocking.
    expect(privateTokens("works nights")).not.toContain("work");
  });

  it("flags a reason that restates the owner context", () => {
    const ctx = f402.owner.context;
    expect(leaksContext("I have an exam in the morning", ctx)).toBe(true);
    expect(leaksContext("Need to be asleep by 23:00", ctx)).toBe(true);
    expect(leaksContext("Sunday is impossible", ctx)).toBe(true);
    expect(leaksContext("early start tomorrow", ctx)).toBe(false);
    expect(leaksContext("bad night for me, happy to help if it ends earlier", ctx)).toBe(false);
  });

  it("is case- and substring-insensitive, so partial echoes are caught too", () => {
    expect(leaksContext("EXAMS all week", "exam Sunday 9am")).toBe(true);
  });

  it("drops a leaking model reason and publishes the vetted fallback instead", async () => {
    const leak = JSON.stringify({
      action: "QUOTE",
      price: 500_000,
      reason: "I have a final exam Sunday 9am",
    });
    const out = await priceRequest(stub(leak).brain, input);
    expect(out.source).toBe("fallback");
    expect(out.notes.every((n) => n.includes("leaks private owner context"))).toBe(true);
    // What actually goes on the public topic:
    expect(Object.values(FALLBACK_REASONS) as string[]).toContain(out.decision.reason);
    expect(leaksContext(out.decision.reason, f402.owner.context)).toBe(false);
  });

  it("holds for the host side too", async () => {
    const host = persona("302");
    const out = await planHost(
      stub(
        JSON.stringify({ action: "CANCEL", reason: "it was a birthday party for a flatmate" }),
      ).brain,
      { request: saturdayNight, budget: 1_000_000, quotes: [], owner: host.owner },
    );
    expect(out.source).toBe("fallback");
    expect(leaksContext(out.decision.reason, host.owner.context)).toBe(false);
  });

  it("never publishes a fallback reason that leaks its own owner's context", () => {
    // The whole point of the fixed reason set: it is written once, by a human, and
    // cannot interpolate anything private.
    for (const p of ["402", "302", "301", "502", "201"].map(persona)) {
      for (const reason of Object.values(FALLBACK_REASONS)) {
        expect(leaksContext(reason, p.owner.context)).toBe(false);
      }
    }
  });
});

describe("planHost", () => {
  const quotes = [
    { flat: "402", price: 500_000, floor: 150_000 },
    { flat: "502", price: 400_000, floor: 220_000 },
  ];
  const host = persona("302");
  const hostInput = { request: saturdayNight, budget: 600_000, quotes, owner: host.owner };

  it("takes a valid plan", async () => {
    const out = await planHost(
      stub('{"action":"SHORTEN","end":"2026-12-06T00:00:00.000Z","reason":"ending at midnight instead"}')
        .brain,
      hostInput,
    );
    expect(out.source).toBe("llm");
    expect(out.decision).toEqual({
      action: "SHORTEN",
      end: "2026-12-06T00:00:00.000Z",
      reason: "ending at midnight instead",
    });
  });

  it("rejects a counter plan that busts the budget", async () => {
    const out = await planHost(
      stub('{"action":"COUNTER","counters":[{"flat":"402","price":450000}],"reason":"a bit less please"}')
        .brain,
      hostInput,
    );
    expect(out.source).toBe("fallback");
    expect(out.notes.join(" ")).toContain("over budget");
  });

  it("rejects a counter to a flat that never quoted", async () => {
    const out = await planHost(
      stub('{"action":"COUNTER","counters":[{"flat":"999","price":1000}],"reason":"less please"}').brain,
      hostInput,
    );
    expect(out.source).toBe("fallback");
    expect(out.notes.join(" ")).toContain("never quoted");
  });

  it("rejects a shortened end outside the requested window", async () => {
    const out = await planHost(
      stub('{"action":"SHORTEN","end":"2026-12-06T03:00:00.000Z","reason":"longer actually"}').brain,
      hostInput,
    );
    expect(out.source).toBe("fallback");
    expect(out.notes.join(" ")).toContain("not inside the requested window");
  });

  it("falls back to countering down to an equal share", async () => {
    const out = await planHost({ llm: null }, hostInput);
    expect(out.decision.action).toBe("COUNTER");
  });
});

describe("a host may not haggle below a published floor", () => {
  const quotes = [
    { flat: "402.x.eth", price: 150_000_000, floor: 150_000_000 },
    { flat: "302.x.eth", price: 60_000_000, floor: 60_000_000 },
    { flat: "301.x.eth", price: 0, floor: 0 },
  ];
  const owner = { context: "", allowDndQuotes: true };
  const input = { request: saturdayNight, budget: 150_000_000, quotes, owner };

  it("rejects a counter under the flat's own floor and falls back to one that is not", async () => {
    // Exactly what happened on the live topic: 30 against a floor of 60.
    const s = stub(
      '{"action":"COUNTER","counters":[{"flat":"302.x.eth","price":30000000},{"flat":"402.x.eth","price":100000000}],"reason":"too dear"}',
    );
    const out = await planHost(s.brain, input);
    expect(s.calls).toBe(2);
    expect(out.source).toBe("fallback");
    expect(out.notes.join(" ")).toMatch(/below published floors/);
    if (out.decision.action === "COUNTER")
      for (const c of out.decision.counters) {
        const q = quotes.find((x) => x.flat === c.flat);
        expect(c.price).toBeGreaterThanOrEqual(q!.floor);
      }
  });

  it("accepts a counter that lands exactly on the floor", async () => {
    const s = stub('{"action":"COUNTER","counters":[{"flat":"402.x.eth","price":150000000},{"flat":"302.x.eth","price":0}],"reason":"ok"}');
    const out = await planHost(s.brain, { ...input, budget: 300_000_000 });
    // 302's floor is 60m, so a counter of 0 is still under it and must be refused.
    expect(out.source).toBe("fallback");
    const s2 = stub('{"action":"COUNTER","counters":[{"flat":"402.x.eth","price":150000000}],"reason":"ok"}');
    const ok = await planHost(s2.brain, { ...input, budget: 300_000_000 });
    expect(ok.source).toBe("llm");
  });
});

describe("extractJson", () => {
  it("survives a fence and a sentence around the object", () => {
    expect(extractJson('Sure!\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it("throws when there is no object", () => {
    expect(() => extractJson("I would rather not")).toThrow(/no JSON object/);
  });
});

/**
 * Which key the brain uses is a configuration decision that is invisible when it
 * goes wrong: the only symptom is the word "fallback" in a log line, and every
 * price silently comes from a formula instead of an agent. So it gets a test.
 */
describe("finding a brain to use", () => {
  const vars = ["HUSH_LLM_KEY", "HUSH_LLM_BASE_URL", "HUSH_LLM_MODEL", "GROQ_API_KEY", "ANTHROPIC_API_KEY"] as const;
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = Object.fromEntries(vars.map((v) => [v, process.env[v]]));
    for (const v of vars) delete process.env[v];
  });
  afterEach(() => {
    for (const v of vars) {
      const was = saved[v];
      if (was === undefined) delete process.env[v];
      else process.env[v] = was;
    }
  });

  it("recognises a Groq key on its own, without it being copied anywhere", () => {
    process.env["GROQ_API_KEY"] = "gsk-test";
    process.env["HUSH_LLM_MODEL"] = "some/model";
    expect(openaiLlm()).not.toBeNull();
  });

  it("still needs a model id, because guessing one is a 404 at the worst moment", () => {
    process.env["GROQ_API_KEY"] = "gsk-test";
    expect(openaiLlm()).toBeNull();
  });

  it("does not assume Groq's endpoint for somebody else's key", () => {
    process.env["HUSH_LLM_KEY"] = "sk-somebody-else";
    process.env["HUSH_LLM_MODEL"] = "some/model";
    // No base URL: a key for an unknown provider has nowhere to go, and
    // defaulting it to Groq would send that key to the wrong company.
    expect(openaiLlm()).toBeNull();
  });

  it("an explicit base URL always wins", () => {
    process.env["GROQ_API_KEY"] = "gsk-test";
    process.env["HUSH_LLM_BASE_URL"] = "https://example.invalid/v1";
    process.env["HUSH_LLM_MODEL"] = "some/model";
    expect(openaiLlm()).not.toBeNull();
  });

  it("no key at all is a supported state, not an error", () => {
    expect(openaiLlm()).toBeNull();
    expect(anthropicLlm()).toBeNull();
  });
});

/**
 * The guardrails protect the owner's money. Nothing protected the owner's
 * *party* — and a model on the live topic cancelled a night whose floors
 * totalled 330 against a budget of 400, announcing to its neighbours that it
 * could not afford them. The prompt gives CANCEL one ground, and it is
 * arithmetic.
 */
describe("a host may not cancel a night it can afford", () => {
  const quotes = [
    { flat: "402.b.eth", price: 200_000_000, floor: 150_000_000 },
    { flat: "502.b.eth", price: 160_000_000, floor: 120_000_000 },
  ];
  const req = {
    start: "2026-12-05T23:00:00.000Z",
    end: "2026-12-06T01:00:00.000Z",
    maxDb: 80,
    kind: "party" as const,
  };
  const cancelling: Brain = { llm: async () => JSON.stringify({ action: "CANCEL", reason: "cannot afford it" }) };

  it("rejects the cancel and falls back when the floors fit", async () => {
    // Floors total 270, budget 400: a deal is reachable, so "cannot afford" is
    // not a judgement, it is wrong.
    const out = await planHost(cancelling, { request: req, quotes, budget: 400_000_000, owner: { context: "", allowDndQuotes: false } });
    expect(out.source).toBe("fallback");
    expect(out.decision.action).not.toBe("CANCEL");
    expect(out.notes.join(" ")).toMatch(/reachable deal/);
  });

  it("accepts the cancel when they genuinely do not", async () => {
    const out = await planHost(cancelling, { request: req, quotes, budget: 100_000_000, owner: { context: "", allowDndQuotes: false } });
    expect(out.source).toBe("llm");
    expect(out.decision.action).toBe("CANCEL");
  });
});
