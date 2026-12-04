import { privateKeyToAccount } from "viem/accounts";
import { recoverMessageAddress, getAddress, type Hex } from "viem";
import { Message, type Unsigned } from "./messages.js";

/**
 * Deterministic JSON: object keys sorted recursively, no whitespace.
 * Two agents must produce byte-identical bytes for the same message or every
 * signature check fails, so this is the one place allowed to touch serialisation.
 */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

export async function sign(msg: Unsigned, agentPrivateKey: Hex): Promise<Message> {
  const signed = { ...msg, sig: await privateKeyToAccount(agentPrivateKey).signMessage({ message: canonical(msg) }) };
  return Message.parse(signed) as Message;
}

export type Verified = { ok: true; msg: Message } | { ok: false; error: string };

/**
 * Parse + authenticate one bus message. `expectedAgent` is the `hush.agent`
 * record resolved from ENS for `msg.from` — a message signed by anyone else is
 * dropped, which is what stops a flat from quoting on its neighbour's behalf.
 */
export async function verify(raw: unknown, expectedAgent: string): Promise<Verified> {
  const parsed = Message.safeParse(raw);
  if (!parsed.success) return { ok: false, error: `schema: ${parsed.error.issues[0]?.message ?? "invalid"}` };
  const msg = parsed.data as Message;
  const { sig, ...unsigned } = msg;
  let signer: string;
  try {
    signer = await recoverMessageAddress({ message: canonical(unsigned), signature: sig });
  } catch {
    return { ok: false, error: "signature: unrecoverable" };
  }
  if (getAddress(signer) !== getAddress(expectedAgent))
    return { ok: false, error: `signature: signed by ${signer}, expected ${expectedAgent}` };
  return { ok: true, msg };
}
