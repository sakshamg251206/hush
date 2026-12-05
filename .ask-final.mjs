// Sign in as a flat's ENS owner and ask for a night. Stands in for a wallet;
// the key never leaves this machine and the daemon only ever sees a signature.
import "dotenv/config";
import { privateKeyToAccount } from "viem/accounts";
const [, , flat, start, end, maxDb = "70", budget = "400000000"] = process.argv;
const base = `http://127.0.0.1:${process.env.PORT ?? 4601}`;
const acct = privateKeyToAccount(process.env.SEPOLIA_OWNER_PK);
const post = async (p, body, token) => {
  const r = await fetch(base + p, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${p} → ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const { nonce, message } = await post("/api/nonce", { flat, address: acct.address });
const { token } = await post("/api/signin", { nonce, signature: await acct.signMessage({ message }) });
console.log("signed in as", acct.address, "for", flat);
console.log(await post("/api/request", { flat, start, end, maxDb: Number(maxDb), kind: "party", budget: Number(budget) }, token));
