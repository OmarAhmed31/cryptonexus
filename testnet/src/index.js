// CryptoNexus Testnet worker
// Sends a small amount of TEST Pi (App-to-User) to each user who signs in,
// so the Testnet app reaches "A2U transactions to 5 unique wallets".
// Secrets (set in Cloudflare dashboard, never in code):
//   PI_API_KEY  -> API key of the Testnet app (develop.pi > API Key)
//   WALLET_SEED -> secret seed (starts with S) of the Testnet app wallet
import {
  Keypair, TransactionBuilder, Operation, Asset, Memo, Account,
} from "@stellar/stellar-base";

const PI_API = "https://api.minepi.com/v2";
const HORIZON = "https://api.testnet.minepi.com";
const NETWORK_PASSPHRASE = "Pi Testnet";
const REWARD_AMOUNT = 0.01;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

async function piApi(env, path, method = "GET", body) {
  const r = await fetch(PI_API + path, {
    method,
    headers: {
      Authorization: "Key " + env.PI_API_KEY,
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!r.ok) throw new Error(`Pi API ${method} ${path} -> ${r.status}: ${text.slice(0, 300)}`);
  return data;
}

async function getUser(accessToken) {
  const r = await fetch(PI_API + "/me", {
    headers: { Authorization: "Bearer " + accessToken },
  });
  if (!r.ok) throw new Error("Invalid Pi access token (" + r.status + ")");
  return r.json();
}

async function baseFee() {
  try {
    const r = await fetch(HORIZON + "/fee_stats");
    const d = await r.json();
    return String(d.last_ledger_base_fee || "100000");
  } catch { return "100000"; }
}

// Sign & submit the blockchain transaction for a Pi payment, then complete it.
async function sendOnChain(env, payment) {
  const keypair = Keypair.fromSecret(env.WALLET_SEED);
  const from = keypair.publicKey();

  const accRes = await fetch(`${HORIZON}/accounts/${from}`);
  if (!accRes.ok) throw new Error("App wallet not found on Pi Testnet (" + accRes.status + ")");
  const acc = await accRes.json();

  const tx = new TransactionBuilder(new Account(from, acc.sequence), {
    fee: await baseFee(),
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.payment({
      destination: payment.to_address,
      asset: Asset.native(),
      amount: String(payment.amount),
    }))
    .addMemo(Memo.text(payment.identifier))
    .setTimeout(180)
    .build();
  tx.sign(keypair);

  const sub = await fetch(HORIZON + "/transactions", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "tx=" + encodeURIComponent(tx.toXDR()),
  });
  const subData = await sub.json();
  if (!sub.ok) throw new Error("Horizon submit failed: " + JSON.stringify(subData.extras?.result_codes || subData).slice(0, 300));

  const txid = subData.hash || subData.id;
  await piApi(env, `/payments/${payment.identifier}/complete`, "POST", { txid });
  return txid;
}

// Finish or cancel any payment left half-done (otherwise new payments are blocked).
async function clearIncomplete(env) {
  const data = await piApi(env, "/payments/incomplete_server_payments");
  const list = data.incomplete_server_payments || [];
  for (const p of list) {
    try {
      const txid = p.transaction?.txid;
      if (txid) await piApi(env, `/payments/${p.identifier}/complete`, "POST", { txid });
      else await piApi(env, `/payments/${p.identifier}/cancel`, "POST");
    } catch (e) { /* keep going */ }
  }
  return list.length;
}

async function reward(env, request) {
  if (!env.PI_API_KEY || !env.WALLET_SEED) {
    return json({ ok: false, error: "السيرفر لسه ناقصه المفاتيح (PI_API_KEY / WALLET_SEED)" }, 500);
  }
  const { accessToken } = await request.json();
  if (!accessToken) return json({ ok: false, error: "missing accessToken" }, 400);

  const user = await getUser(accessToken);
  await clearIncomplete(env);

  const payment = await piApi(env, "/payments", "POST", {
    payment: {
      amount: REWARD_AMOUNT,
      memo: "CryptoNexus test reward",
      metadata: { type: "test-reward" },
      uid: user.uid,
    },
  });

  const txid = await sendOnChain(env, payment);
  return json({ ok: true, username: user.username, amount: REWARD_AMOUNT, txid });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/reward" && request.method === "POST") return await reward(env, request);
      if (url.pathname === "/api/stats") {
        const from = Keypair.fromSecret(env.WALLET_SEED).publicKey();
        const r = await fetch(`${HORIZON}/accounts/${from}/payments?limit=200&order=desc`);
        const d = await r.json();
        const sent = (d._embedded?.records || []).filter(p => p.type === "payment" && p.from === from);
        const wallets = [...new Set(sent.map(p => p.to))];
        return json({ ok: true, unique_wallets: wallets.length, needed: 5, remaining: Math.max(0, 5 - wallets.length), total_sent: sent.length });
      }
      if (url.pathname === "/api/health") {
        return json({ ok: true, hasKey: !!env.PI_API_KEY, hasSeed: !!env.WALLET_SEED });
      }
      if (url.pathname.startsWith("/api/")) return json({ ok: false, error: "not found" }, 404);
    } catch (e) {
      return json({ ok: false, error: String(e.message || e) }, 500);
    }
    return env.ASSETS.fetch(request);
  },
};
