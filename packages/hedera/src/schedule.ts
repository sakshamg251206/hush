import {
  AccountId,
  Client,
  PrivateKey,
  ScheduleDeleteTransaction,
  ScheduleId,
  ScheduleSignTransaction,
  ScheduleCreateTransaction,
  Timestamp,
  type Key,
  type Transaction,
} from "@hashgraph/sdk";
import { mirrorUrl, run } from "./client.js";

/** HIP-423 caps a long-term schedule's expiry window at 62 days. */
export const MAX_SCHEDULE_WINDOW_S = 5_356_800;

export function scheduleExpiry(secondsFromNow: number, now: number = Date.now()): Timestamp {
  if (!Number.isFinite(secondsFromNow) || secondsFromNow <= 0)
    throw new Error(`schedule expiry must be in the future, got +${secondsFromNow}s`);
  if (secondsFromNow > MAX_SCHEDULE_WINDOW_S)
    throw new Error(
      `schedule expiry +${secondsFromNow}s exceeds HIP-423's 62-day window (${MAX_SCHEDULE_WINDOW_S}s)`,
    );
  return Timestamp.fromDate(new Date(now + secondsFromNow * 1000));
}

/**
 * Schedule `tx` to execute on its own at expiry (CLAUDE.md §7.3). Do **not**
 * freeze `tx` — ScheduleCreateTransaction wraps the unfrozen body.
 *
 * `adminKey` is mandatory, not optional: without it the schedule is immutable and
 * the violation path (§7.4, delete + recreate with the penalty split) fails with
 * SCHEDULE_IS_IMMUTABLE.
 *
 * `signers` are the keys the *inner* transfer needs (e.g. the escrow account's
 * threshold key members) plus the admin key — signing the create transaction
 * registers them against the schedule, so it can execute with nobody online.
 */
export async function scheduleTransaction(
  client: Client,
  tx: Transaction,
  opts: {
    expiresInSeconds: number;
    adminKey: Key;
    signers: PrivateKey[];
    payerAccountId?: AccountId;
    memo?: string;
  },
): Promise<ScheduleId> {
  const create = new ScheduleCreateTransaction()
    .setScheduledTransaction(tx)
    .setAdminKey(opts.adminKey)
    .setExpirationTime(scheduleExpiry(opts.expiresInSeconds))
    .setWaitForExpiry(true);
  if (opts.payerAccountId) create.setPayerAccountId(opts.payerAccountId);
  if (opts.memo) create.setScheduleMemo(opts.memo);

  const receipt = await run(client, create, opts.signers);
  if (!receipt.scheduleId)
    throw new Error(`schedule create returned no scheduleId (status ${receipt.status})`);
  return receipt.scheduleId;
}

/** Add a signature after creation (a neighbour approving late). */
export async function signSchedule(
  client: Client,
  scheduleId: ScheduleId | string,
  key: PrivateKey,
): Promise<string> {
  const receipt = await run(
    client,
    new ScheduleSignTransaction().setScheduleId(scheduleId),
    [key],
  );
  return receipt.status.toString();
}

/** Only possible if the schedule was created with an admin key, and only before it fires. */
export async function deleteSchedule(
  client: Client,
  scheduleId: ScheduleId | string,
  adminKey: PrivateKey,
): Promise<string> {
  const receipt = await run(
    client,
    new ScheduleDeleteTransaction().setScheduleId(scheduleId),
    [adminKey],
  );
  return receipt.status.toString();
}

export type ScheduleState = {
  executedTimestamp: string | null;
  deleted: boolean;
  expirationTime: string | null;
  waitForExpiry: boolean;
  signatureCount: number;
};

/** Shape of `GET /api/v1/schedules/{id}` (Mirror Node OpenAPI 0.168.0). */
export function decodeScheduleState(body: unknown): ScheduleState {
  const s = body as {
    executed_timestamp?: string | null;
    deleted?: boolean;
    expiration_time?: string | null;
    wait_for_expiry?: boolean;
    signatures?: unknown[];
  };
  return {
    executedTimestamp: s.executed_timestamp ?? null,
    deleted: s.deleted === true,
    expirationTime: s.expiration_time ?? null,
    waitForExpiry: s.wait_for_expiry === true,
    signatureCount: s.signatures?.length ?? 0,
  };
}

/**
 * Read via the mirror node, so a schedule that already executed still answers.
 * `null` means the mirror node has not indexed it yet — it lags consensus by a
 * second or two, so a freshly created schedule 404s briefly. Poll, don't panic.
 */
export async function scheduleState(scheduleId: ScheduleId | string): Promise<ScheduleState | null> {
  const url = `${mirrorUrl()}/api/v1/schedules/${scheduleId}`;
  const res = await fetch(url);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`mirror node ${res.status} for ${url}`);
  return decodeScheduleState(await res.json());
}
