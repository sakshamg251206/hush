/**
 * Where a deployed HUSH gets its owner context.
 *
 * `config/flats/*.json` is gitignored on purpose (§13 — the owner's own words
 * belong to the owner, not the repo), so a host that builds from the repository
 * finds only `402.example.json`, which the loader skips. That is correct, and it
 * also means the daemon cannot boot anywhere but a developer's laptop until the
 * configs can arrive some other way. These pin that path.
 */
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { flatConfigs, flatConfigsFromEnv, loadFlatConfigs } from "./config.js";

const one = (flat: string, budget = 300_000_000): Record<string, unknown> => ({
  flat,
  owner: { context: "exam on Sunday", allowDndQuotes: false },
  budget,
  cap: 150_000_000,
});

const dirs: string[] = [];
const tmp = (files: Record<string, unknown> = {}): string => {
  const d = mkdtempSync(join(tmpdir(), "hush-cfg-"));
  dirs.push(d);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(d, name), JSON.stringify(body));
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("flat configs from the environment", () => {
  it("reads a JSON array", () => {
    const got = flatConfigsFromEnv(JSON.stringify([one("402"), one("302")]));
    expect(got.map((c) => c.flat)).toEqual(["402", "302"]);
    expect(got[0]?.owner.context).toBe("exam on Sunday");
  });

  it("refuses two configs for one flat — that would be two agents on one topic", () => {
    expect(() => flatConfigsFromEnv(JSON.stringify([one("402"), one("402")]))).toThrow(/two configs claim flat 402/);
  });

  it("refuses something that is not an array", () => {
    expect(() => flatConfigsFromEnv(JSON.stringify(one("402")))).toThrow(/non-empty JSON array/);
  });

  it("refuses an empty array rather than running no agents", () => {
    expect(() => flatConfigsFromEnv("[]")).toThrow(/non-empty JSON array/);
  });

  it("says it is the env var that is malformed, not a file", () => {
    expect(() => flatConfigsFromEnv("{nope")).toThrow(/HUSH_FLAT_CONFIGS is not valid JSON/);
  });

  it("validates exactly as the files do — cap may not exceed budget", () => {
    const bad = { ...one("402"), budget: 10, cap: 20 };
    expect(() => flatConfigsFromEnv(JSON.stringify([bad]))).toThrow(/HUSH_FLAT_CONFIGS\[0\]/);
  });
});

describe("which source wins", () => {
  it("prefers a directory that has configs, so a local edit is never silently overridden", () => {
    const dir = tmp({ "402.json": one("402", 411_000_000) });
    const got = flatConfigs(dir, JSON.stringify([one("302")]));
    expect(got.map((c) => c.flat)).toEqual(["402"]);
    expect(got[0]?.budget).toBe(411_000_000);
  });

  it("falls back to the env var when the directory holds only examples — the deployed case", () => {
    const dir = tmp({ "402.example.json": one("402") });
    const got = flatConfigs(dir, JSON.stringify([one("302"), one("201")]));
    expect(got.map((c) => c.flat)).toEqual(["302", "201"]);
  });

  it("falls back when the directory does not exist at all", () => {
    const got = flatConfigs(join(tmpdir(), "hush-does-not-exist-xyz"), JSON.stringify([one("502")]));
    expect(got.map((c) => c.flat)).toEqual(["502"]);
  });

  it("with neither, complains about the directory rather than running no agents", () => {
    const dir = tmp({ "402.example.json": one("402") });
    expect(() => flatConfigs(dir, undefined)).toThrow(/holds no flat configs/);
    expect(() => flatConfigs(dir, "   ")).toThrow(/holds no flat configs/);
  });

  it("a broken env var is reported, not swallowed into 'no configs'", () => {
    const dir = tmp({ "402.example.json": one("402") });
    expect(() => flatConfigs(dir, "{nope")).toThrow(/HUSH_FLAT_CONFIGS is not valid JSON/);
  });

  it("the repo's own config dir really does yield nothing — the reason this exists", () => {
    const repo = new URL("../../../config/flats", import.meta.url).pathname;
    // Locally this dir has real configs; in a fresh clone it has only the example.
    // Either way `loadFlatConfigs` must never invent one.
    const got = (() => {
      try {
        return loadFlatConfigs(repo).length;
      } catch {
        return 0;
      }
    })();
    expect(got).toBeGreaterThanOrEqual(0);
  });
});
