import "dotenv/config";

/**
 * Read a required env var. Setup scripts call this at the top so a missing value
 * fails before anything touches a chain, rather than half way through.
 */
export function need(key: string): string {
  const v = process.env[key]?.trim();
  if (!v) throw new Error(`${key} is missing from .env — see .env.example`);
  return v;
}

export function needHexKey(key: string): `0x${string}` {
  const v = need(key);
  if (!/^0x[0-9a-fA-F]{64}$/.test(v))
    throw new Error(`${key} must be 0x + 64 hex chars (32 bytes); got ${v.length} chars`);
  return v as `0x${string}`;
}

/** Values the setup scripts write back, so later scripts and the app can read them. */
export function persist(key: string, value: string): void {
  const fs = require("node:fs") as typeof import("node:fs");
  const path = ".env";
  const line = `${key}=${value}`;
  const txt = fs.readFileSync(path, "utf8");
  fs.writeFileSync(
    path,
    new RegExp(`^${key}=.*$`, "m").test(txt)
      ? txt.replace(new RegExp(`^${key}=.*$`, "m"), line)
      : `${txt.trimEnd()}\n${line}\n`,
  );
  process.env[key] = value;
  console.log(`  .env ← ${line}`);
}

export const hashscan = (kind: "transaction" | "token" | "topic" | "account" | "schedule", id: string) =>
  `https://hashscan.io/testnet/${kind}/${id}`;
export const etherscan = (kind: "tx" | "address" | "token", id: string) =>
  `https://sepolia.etherscan.io/${kind}/${id}`;
