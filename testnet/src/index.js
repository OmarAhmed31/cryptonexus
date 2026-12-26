// CryptoNexus backend (runs on the cryptonexus-test worker)
// 1) Test-Pi rewards (App-to-User) for the Pi Testnet app checklist.
// 2) User tracking for BOTH apps (main + test) + admin stats.
// Secrets (Cloudflare dashboard, never in code):
//   PI_API_KEY  -> API key of the Testnet app
//   WALLET_SEED -> secret seed (starts with S) of the Testnet app wallet
//   PI_API_KEY_MAIN -> API key of the Mainnet app (only for the owner's dev test payment)
import { DurableObject } from "cloudflare:workers";
import LAB_MODEL from "./model4h.json";
import {
  Keypair, TransactionBuilder, Operation, Asset, Memo, Account,
} from "@stellar/stellar-base";

const PI_API = "https://api.minepi.com/v2";
const HORIZON = "https://api.testnet.minepi.com";
const NETWORK_PASSPHRASE = "Pi Testnet";
const REWARD_AMOUNT = 0.01;
const ADMINS = ["oahmed11"]; // Pi usernames allowed to see the admin page

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "7200", // let browsers reuse the preflight answer (Chrome caps at 2h)
};
// serve a public GET from Cloudflare's edge cache for `ttl` seconds; `make` builds the fresh Response
async function edgeCached(key, ttl, make) {
  const cache = caches.default, k = new Request(`https://cache.local/${key}`);
  const hit = await cache.match(k); if (hit) return hit;
  const res = await make();
  if (res.ok) { res.headers.set("cache-control", `public, max-age=${ttl}`); await cache.put(k, res.clone()); }
  return res;
}

// 💱 Pi chart in my money (idea 49, Dec 22): daily USD→<cur> rates for the chart's range, from the free
// fawazahmed0 currency-api (jsDelivr; one file per day, past days never change). CoinGecko has no EGP history,
// so the page multiplies the USD Pi chart by these rates. Nothing about the visitor is sent or stored.
const FX_CURS = new Set(["egp", "sar", "aed", "kwd", "eur", "gbp", "try", "vnd", "idr", "php", "krw", "cny", "inr", "ngn", "bdt", "pkr"]);
async function fxRate(date, cur) {
  const r = await fetch(`https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/usd.min.json`,
    { cf: { cacheTtl: date === "latest" ? 3600 : 2592000, cacheEverything: true } });
  if (!r.ok) return null;
  const d = await r.json(), v = d && d.usd && d.usd[cur];
  return v > 0 ? [Date.parse(d.date + "T12:00:00Z"), v] : null;
}
async function fxHist(cur, days) {
  if (!FX_CURS.has(cur) || ![1, 7, 30, 365].includes(days)) return json({ ok: false, error: "bad" }, 400);
  const step = days === 365 ? 8 : 1, n = days === 1 ? 2 : Math.floor(days / step) + 1, now = Date.now(), dates = ["latest"];
  for (let i = 1; i <= n; i++) dates.push(new Date(now - i * step * 86400000).toISOString().slice(0, 10));
  const got = await Promise.all(dates.map(d => fxRate(d, cur).catch(() => null)));
  const seen = new Set(), pts = [];
  for (const g of got) if (g && !seen.has(g[0])) { seen.add(g[0]); pts.push(g); }
  pts.sort((a, b) => a[0] - b[0]);
  if (pts.length < 2) return json({ ok: false, error: "no data" }, 502);
  return json({ ok: true, cur, src: "fawazahmed0/currency-api", rates: pts });
}
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS },
  });
const today = () => new Date().toISOString().slice(0, 10);

// ---------- Storage (SQLite Durable Object, no setup needed) ----------
export class Stats extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users(
      uid TEXT, app TEXT, username TEXT, first_seen INTEGER, last_seen INTEGER, visits INTEGER,
      PRIMARY KEY(uid, app))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS daily(uid TEXT, app TEXT, day TEXT, PRIMARY KEY(uid, app, day))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS rewards(uid TEXT PRIMARY KEY, username TEXT, txid TEXT, at INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS cexsnap(ts INTEGER PRIMARY KEY, total REAL, data TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS imgs(id TEXT PRIMARY KEY, data BLOB, ts INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS moves(hash TEXT, dir TEXT, t INTEGER, amt REAL, ex TEXT, kind TEXT, PRIMARY KEY(hash, dir))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS lab_preds(ts INTEGER PRIMARY KEY, p REAL, price REAL, ver TEXT, out REAL)`);
    // pv = chance of a >1% move (either way) in the next 4 h, added Dec 12 2026 (older rows stay NULL)
    try { this.sql.exec(`ALTER TABLE lab_preds ADD COLUMN pv REAL`); } catch (e) {}
    // rng = expected price range at that hour, log moves [lo4, hi4, lo24, hi24] as JSON; out24 = the real 24 h move (Dec 22 2026)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS lab_log(id INTEGER PRIMARY KEY, at INTEGER, ok INTEGER, err TEXT)`);
    try { this.sql.exec(`ALTER TABLE lab_preds ADD COLUMN rng TEXT`); } catch (e) {}
    try { this.sql.exec(`ALTER TABLE lab_preds ADD COLUMN out24 REAL`); } catch (e) {}
    this.sql.exec(`CREATE TABLE IF NOT EXISTS lab_market(ts INTEGER PRIMARY KEY, mid REAL, spread REAL, bid1 REAL, ask1 REAL, bid2 REAL, ask2 REAL, bid5 REAL, ask5 REAL, span REAL, funding REAL, oi REAL, lsr REAL, mark REAL, okx_funding REAL)`);
    // 📋 hourly open/closed reading of each exchange's Pi deposits and withdrawals (idea 51, Dec 23 2026); a failed read leaves no row
    this.sql.exec(`CREATE TABLE IF NOT EXISTS gate_log(h INTEGER, ex TEXT, dep INTEGER, wd INTEGER, PRIMARY KEY(h, ex))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS lab_users(username TEXT PRIMARY KEY, added_by TEXT, ts INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS evs(day TEXT, name TEXT, n INTEGER, PRIMARY KEY(day, name))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS opens(day TEXT, kind TEXT, n INTEGER, PRIMARY KEY(day, kind))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS adm_users(username TEXT PRIMARY KEY, added_by TEXT, ts INTEGER)`);
    // indexes for the queries that filter by time / app (cheap now, keeps them fast as tables grow)
    this.sql.exec(`CREATE INDEX IF NOT EXISTS moves_t ON moves(t)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS daily_app_day ON daily(app, day)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS lab_open ON lab_preds(ts) WHERE out IS NULL`);
  }

  // 🔮 lab: every hourly prediction is stored, then scored when its 4 hours have passed
  labAdd(ts, p, price, ver, pv = null, rng = null) {
    this.sql.exec(`INSERT OR IGNORE INTO lab_preds(ts, p, price, ver, out, pv, rng) VALUES(?,?,?,?,NULL,?,?)`, ts, p, price, ver, pv, rng);
    return true;
  }
  labOpen() { return this.sql.exec(`SELECT ts, price FROM lab_preds WHERE out IS NULL ORDER BY ts`).toArray(); }
  // live record, computed here (not in the Worker) because it grows with every forecast
  labBoard() { const rows = this.labAll(); return { ...labStats(rows), score: labScore(rows, this.labOpen().length, this.labOpen24().length) }; }
  labHas(ts) { return this.sql.exec(`SELECT 1 FROM lab_preds WHERE ts=?`, ts).toArray().length > 0; }
  // hourly forecast, computed here because a Durable Object has seconds of CPU instead of milliseconds; the outcome is kept so a failure is visible
  async labRun() {
    let r; try { r = await labTick(this); } catch (e) { r = { ok: false, error: String(e && e.message || e).slice(0, 80) }; }
    this.sql.exec(`INSERT OR REPLACE INTO lab_log(id, at, ok, err) VALUES(1,?,?,?)`, Date.now(), r.ok ? 1 : 0, r.ok ? null : r.error);
    return r;
  }
  // second chance at :30 when the :05 run failed (e.g. Gate 429); does nothing if this hour's forecast is already stored
  async labRetry() { return this.labHas(Math.floor(Date.now() / 3600000) * 3600 - 3600) ? { ok: true, skipped: true } : await this.labRun(); }
  // health: forecasts stored for the last 24 full hours (should be 24) + the last run
  labHealth() {
    const h = Math.floor(Date.now() / 3600000) * 3600, n = this.sql.exec(`SELECT COUNT(*) AS n FROM lab_preds WHERE ts >= ? AND ts < ?`, h - 25 * 3600, h - 3600).one().n;
    return { last24: n, run: this.sql.exec(`SELECT at, ok, err FROM lab_log WHERE id=1`).toArray()[0] || null };
  }
  async gateRun() {
    const h = Math.floor(Date.now() / 3600000) * 3600, list = await gateList();
    for (const x of list) if (!x.err) this.sql.exec(`INSERT OR IGNORE INTO gate_log(h, ex, dep, wd) VALUES(?,?,?,?)`, h, x.name, x.dep ? 1 : 0, x.wd ? 1 : 0);
    this.sql.exec(`DELETE FROM gate_log WHERE h < ?`, h - 400 * 86400);
    return list.filter((x) => !x.err).length;
  }
  gateRec() { return gateRecord(this.sql.exec(`SELECT h, ex, dep, wd FROM gate_log WHERE h >= ? ORDER BY h`, Math.floor(Date.now() / 1000) - 30 * 86400).toArray()); }
  labOpen24() { return this.sql.exec(`SELECT ts, price FROM lab_preds WHERE rng IS NOT NULL AND out24 IS NULL ORDER BY ts`).toArray(); }
  labScore24(pairs) { for (const [ts, out] of pairs) this.sql.exec(`UPDATE lab_preds SET out24=? WHERE ts=?`, out, ts); return pairs.length; }
  labScore(ts, out) { this.sql.exec(`UPDATE lab_preds SET out=? WHERE ts=?`, out, ts); return true; }
  labScoreMany(pairs) { for (const [ts, out] of pairs) this.sql.exec(`UPDATE lab_preds SET out=? WHERE ts=?`, out, ts); return pairs.length; }
  labList(limit) { return this.sql.exec(`SELECT ts, p, price, ver, out, pv, rng, out24 FROM lab_preds ORDER BY ts DESC LIMIT ?`, limit).toArray(); }
  labAll() { return this.sql.exec(`SELECT ts, p, out, pv, rng, out24 FROM lab_preds WHERE out IS NOT NULL ORDER BY ts`).toArray(); }
  marketAdd(r) { this.sql.exec(`INSERT OR REPLACE INTO lab_market VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, r.ts, r.mid, r.spread, r.bid1, r.ask1, r.bid2, r.ask2, r.bid5, r.ask5, r.span, r.funding, r.oi, r.lsr, r.mark, r.okx_funding); }
  marketCount() { return this.sql.exec(`SELECT COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last FROM lab_market`).toArray()[0]; }
  marketList(n) { return this.sql.exec(`SELECT * FROM lab_market ORDER BY ts DESC LIMIT ?`, n).toArray(); }
  labCount() { return this.sql.exec(`SELECT COUNT(*) AS n, SUM(out IS NOT NULL) AS scored, MAX(ts) AS last FROM lab_preds`).toArray()[0]; }
  labUsers() { return this.sql.exec(`SELECT username, added_by, ts FROM lab_users ORDER BY ts`).toArray(); }
  // anonymous app-open counter: only a number per day and kind (pi/web, new/returning) — no user data
  addOpen(kind) { this.sql.exec(`INSERT INTO opens(day, kind, n) VALUES(?,?,1) ON CONFLICT(day, kind) DO UPDATE SET n = n + 1`, today(), kind); }
  addOpenEvents(kind, names) { if (kind) this.addOpen(kind); if (names.length) this.addEvents(names); return true; }
  addEvents(names) { for (const n of names) this.sql.exec(`INSERT INTO evs(day, name, n) VALUES(?,?,1) ON CONFLICT(day, name) DO UPDATE SET n = n + 1`, today(), n); }
  // which private pages this Pi username may open (one DO call, used at sign-in)
  access(username) {
    const has = (t) => this.sql.exec(`SELECT 1 FROM ${t} WHERE username=? LIMIT 1`, username).toArray().length > 0;
    return { lab: has("lab_users"), admin: has("adm_users") };
  }
  admUsers() { return this.sql.exec(`SELECT username, added_by, ts FROM adm_users ORDER BY ts`).toArray(); }
  admUserSet(username, by, add) {
    if (add) this.sql.exec(`INSERT OR REPLACE INTO adm_users(username, added_by, ts) VALUES(?,?,?)`, username, by, Date.now());
    else this.sql.exec(`DELETE FROM adm_users WHERE username=?`, username);
  }
  labUserSet(username, by, add) {
    if (add) this.sql.exec(`INSERT OR REPLACE INTO lab_users(username, added_by, ts) VALUES(?,?,?)`, username, by, Date.now());
    else this.sql.exec(`DELETE FROM lab_users WHERE username=?`, username);
    return true;
  }

  // every big whale move seen (kept 60 days) -> weekly report
  addMoves(list) {
    for (const m of list || []) {
      this.sql.exec(`INSERT INTO moves(hash, dir, t, amt, ex, kind) VALUES(?,?,?,?,?,?)
        ON CONFLICT(hash, dir) DO UPDATE SET kind=COALESCE(excluded.kind, moves.kind)`, m.hash, m.dir, m.t, m.amt, m.ex, m.kind || null);
    }
    this.sql.exec(`DELETE FROM moves WHERE t < ?`, Date.now() - 60 * 86400000);
    return true;
  }

  movesBetween(from, to) {
    return this.sql.exec(`SELECT hash, dir, t, amt, ex, kind FROM moves WHERE t >= ? AND t < ? ORDER BY t DESC`, from, to).toArray();
  }

  firstMove() {
    const r = this.sql.exec(`SELECT MIN(t) AS t FROM moves`).toArray()[0];
    return r && r.t ? r.t : null;
  }

  latestSnap() {
    const r = this.sql.exec(`SELECT ts, total FROM cexsnap ORDER BY ts DESC LIMIT 1`).toArray()[0];
    return r || null;
  }

  putImg(id, data) {
    const now = Date.now();
    this.sql.exec(`DELETE FROM imgs WHERE ts < ?`, now - 7 * 86400000);
    this.sql.exec(`INSERT OR REPLACE INTO imgs(id, data, ts) VALUES(?,?,?)`, id, data, now);
    return true;
  }

  getImg(id) {
    const r = this.sql.exec(`SELECT data FROM imgs WHERE id=?`, id).toArray()[0];
    return r ? r.data : null;
  }

  addSnap(total, data) {
    const now = Date.now();
    this.sql.exec(`INSERT OR REPLACE INTO cexsnap(ts, total, data) VALUES(?,?,?)`, now, total, JSON.stringify(data));
    this.sql.exec(`DELETE FROM cexsnap WHERE ts < ?`, now - 60 * 86400000);
    return true;
  }

  // snapshot closest to (now - ago), within a tolerance
  snapAgo(agoMs) {
    const target = Date.now() - agoMs;
    const r = this.sql.exec(`SELECT ts, total, data FROM cexsnap WHERE ts <= ? ORDER BY ts DESC LIMIT 1`, target + 45 * 60000).toArray()[0];
    if (!r || Math.abs(r.ts - target) > 3 * 3600000) return null;
    return { ts: r.ts, total: r.total, data: JSON.parse(r.data) };
  }

  firstSnap() {
    const r = this.sql.exec(`SELECT ts, total FROM cexsnap ORDER BY ts ASC LIMIT 1`).toArray()[0];
    return r || null;
  }

  track(app, uid, username) {
    const now = Date.now();
    this.sql.exec(
      `INSERT INTO users(uid, app, username, first_seen, last_seen, visits) VALUES(?,?,?,?,?,1)
       ON CONFLICT(uid, app) DO UPDATE SET username=excluded.username, last_seen=excluded.last_seen, visits=visits+1`,
      uid, app, username, now, now);
    this.sql.exec(`INSERT OR IGNORE INTO daily(uid, app, day) VALUES(?,?,?)`, uid, app, today());
    return true;
  }

  streak(uid, app = "main") {
    const days = this.sql.exec(`SELECT day FROM daily WHERE uid=? AND app=? ORDER BY day DESC LIMIT 400`, uid, app)
      .toArray().map((r) => r.day);
    let streak = 0;
    let cur = new Date(today() + "T00:00:00Z");
    for (const d of days) {
      const want = cur.toISOString().slice(0, 10);
      if (d === want) { streak++; cur = new Date(cur.getTime() - 86400000); }
      else if (streak === 0 && d === new Date(cur.getTime() - 86400000).toISOString().slice(0, 10)) {
        // no visit yet today: count from yesterday
        streak = 1; cur = new Date(cur.getTime() - 2 * 86400000);
      } else break;
    }
    return { streak, totalDays: days.length };
  }

  leaderboard(app = "main") {
    return this.sql.exec(
      `SELECT u.username username, COUNT(d.day) days
       FROM daily d JOIN users u ON u.uid=d.uid AND u.app=d.app
       WHERE d.app=? GROUP BY d.uid ORDER BY days DESC, MAX(u.last_seen) DESC LIMIT 10`, app
    ).toArray();
  }

  getReward(uid) {
    const rows = this.sql.exec(`SELECT txid FROM rewards WHERE uid=?`, uid).toArray();
    return rows.length ? rows[0].txid : null;
  }

  addReward(uid, username, txid) {
    this.sql.exec(`INSERT OR REPLACE INTO rewards(uid, username, txid, at) VALUES(?,?,?,?)`, uid, username, txid, Date.now());
    return true;
  }

  stats() {
    const now = Date.now(), day = 86400000;
    const one = (q, ...a) => this.sql.exec(q, ...a).toArray()[0];
    const perApp = (app) => ({
      total: one(`SELECT COUNT(*) c FROM users WHERE app=?`, app).c,
      active24h: one(`SELECT COUNT(*) c FROM users WHERE app=? AND last_seen>=?`, app, now - day).c,
      active7d: one(`SELECT COUNT(*) c FROM users WHERE app=? AND last_seen>=?`, app, now - 7 * day).c,
      newToday: one(`SELECT COUNT(*) c FROM users WHERE app=? AND first_seen>=?`, app, now - day).c,
      visits: one(`SELECT COALESCE(SUM(visits),0) c FROM users WHERE app=?`, app).c,
    });
    const daily = this.sql.exec(
      `SELECT day, SUM(app='main') main, SUM(app='test') test FROM daily GROUP BY day ORDER BY day DESC LIMIT 14`
    ).toArray();
    const users = this.sql.exec(
      `SELECT username,
              MAX(app='main') main, MAX(app='test') test,
              MIN(first_seen) first_seen, MAX(last_seen) last_seen, SUM(visits) visits
       FROM users GROUP BY uid ORDER BY last_seen DESC LIMIT 300`
    ).toArray();
    const rewarded = one(`SELECT COUNT(*) c FROM rewards`).c;
    const opens = this.sql.exec(`SELECT day, kind, n FROM opens WHERE day >= ? ORDER BY day DESC`, new Date(now - 13 * day).toISOString().slice(0, 10)).toArray();
    const openTotals = this.sql.exec(`SELECT kind, SUM(n) n, MIN(day) since FROM opens GROUP BY kind`).toArray();
    const evTotals = this.sql.exec(`SELECT name, SUM(n) n FROM evs GROUP BY name`).toArray();
    const evSince = one(`SELECT MIN(day) d FROM evs`).d;
    return { main: perApp("main"), test: perApp("test"), rewarded, daily, users, opens, openTotals, evTotals, evSince };
  }
}
const store = (env) => env.STATS.get(env.STATS.idFromName("global"));

// ---------- Pi API helpers ----------
async function piApi(env, path, method = "GET", body, key) {
  const r = await fetch(PI_API + path, {
    method,
    headers: { Authorization: "Key " + (key || env.PI_API_KEY), "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!r.ok) throw new Error(`Pi API ${method} ${path} -> ${r.status}: ${text.slice(0, 300)}`);
  return data;
}

// Verifies the token with Pi servers -> real uid/username (can't be faked)
async function getUser(accessToken) {
  if (!accessToken) throw new Error("missing accessToken");
  const r = await fetch(PI_API + "/me", { headers: { Authorization: "Bearer " + accessToken } });
  if (!r.ok) throw new Error("Invalid Pi access token (" + r.status + ")");
  return r.json();
}

async function baseFee() {
  try {
    const d = await (await fetch(HORIZON + "/fee_stats")).json();
    return String(d.last_ledger_base_fee || "100000");
  } catch { return "100000"; }
}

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

async function clearIncomplete(env) {
  const data = await piApi(env, "/payments/incomplete_server_payments");
  for (const p of data.incomplete_server_payments || []) {
    try {
      const txid = p.transaction?.txid;
      if (txid) await piApi(env, `/payments/${p.identifier}/complete`, "POST", { txid });
      else await piApi(env, `/payments/${p.identifier}/cancel`, "POST");
    } catch (e) { /* keep going */ }
  }
}

// ---------- Developer test payment (owner only, both networks) ----------
// User-to-App payment the owner makes to his own app to prove payments work.
// test: Test-Pi, refunded automatically from the Testnet app wallet. main: goes to the owner's own Mainnet app wallet.
const DEV_PAY_MAX = 1;
async function devPay(env, request) {
  const b = await request.json().catch(() => ({}));
  const net = b.net === "main" ? "main" : "test";
  const key = net === "main" ? env.PI_API_KEY_MAIN : env.PI_API_KEY;
  if (!key) return json({ ok: false, error: net === "main" ? "مفتاح تطبيق الـ Mainnet (PI_API_KEY_MAIN) لسه مش متضاف على السيرفر" : "مفتاح تطبيق التيست ناقص" }, 500);
  let user; try { user = await getUser(b.accessToken); } catch (e) { return json({ ok: false, error: "login" }, 401); }
  if (!ADMINS.includes(user.username)) return json({ ok: false, error: "للمطور بس" }, 403);
  const id = String(b.paymentId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  if (!id) return json({ ok: false, error: "paymentId" }, 400);
  const p = await piApi(env, `/payments/${id}`, "GET", null, key);
  if (p.user_uid !== user.uid || p.metadata?.type !== "dev-test" || !(Number(p.amount) > 0 && Number(p.amount) <= DEV_PAY_MAX))
    return json({ ok: false, error: "دي مش عملية تجربة المطور" }, 403);
  if (b.action === "approve") {
    await piApi(env, `/payments/${id}/approve`, "POST", null, key);
    return json({ ok: true, approved: true });
  }
  if (b.action === "cancel") {
    await piApi(env, `/payments/${id}/cancel`, "POST", null, key);
    return json({ ok: true, cancelled: true });
  }
  if (b.action === "complete") {
    const txid = String(b.txid || p.transaction?.txid || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 80);
    if (!txid) return json({ ok: false, error: "txid" }, 400);
    if (!p.status?.developer_completed) await piApi(env, `/payments/${id}/complete`, "POST", { txid }, key);
    let refund = null;
    if (net === "test" && env.WALLET_SEED) {   // give the Test-Pi back (A2U from the Testnet app wallet)
      try {
        await clearIncomplete(env);
        const rp = await piApi(env, "/payments", "POST", {
          payment: { amount: Number(p.amount), memo: "CryptoNexus dev test refund", metadata: { type: "dev-refund", of: id }, uid: user.uid },
        });
        refund = await sendOnChain(env, rp);
      } catch (e) { refund = { error: String(e.message || e).slice(0, 200) }; }
    }
    return json({ ok: true, completed: true, txid, amount: p.amount, refund });
  }
  return json({ ok: false, error: "action" }, 400);
}

// ---------- Routes ----------
async function reward(env, request) {
  if (!env.PI_API_KEY || !env.WALLET_SEED) {
    return json({ ok: false, error: "السيرفر لسه ناقصه المفاتيح (PI_API_KEY / WALLET_SEED)" }, 500);
  }
  const { accessToken } = await request.json();
  const user = await getUser(accessToken);
  const db = store(env);
  await db.track("test", user.uid, user.username);

  const already = await db.getReward(user.uid);
  if (already) return json({ ok: true, already: true, username: user.username, amount: REWARD_AMOUNT, txid: already });

  await clearIncomplete(env);
  const payment = await piApi(env, "/payments", "POST", {
    payment: { amount: REWARD_AMOUNT, memo: "CryptoNexus test reward", metadata: { type: "test-reward" }, uid: user.uid },
  });
  const txid = await sendOnChain(env, payment);
  await db.addReward(user.uid, user.username, txid);
  return json({ ok: true, username: user.username, amount: REWARD_AMOUNT, txid });
}

async function track(env, request) {
  const { accessToken, app } = await request.json();
  const user = await getUser(accessToken);
  const a = app === "test" ? "test" : "main";
  const db = store(env);
  await db.track(a, user.uid, user.username);
  const [st, acc] = await Promise.all([db.streak(user.uid, a), db.access(user.username)]);
  return json({ ok: true, username: user.username, ...st,
    lab: user.username === LAB_OWNER || acc.lab, admin: ADMINS.includes(user.username) || acc.admin });
}

async function chainCount(env) {
  try {
    const from = Keypair.fromSecret(env.WALLET_SEED).publicKey();
    const d = await (await fetch(`${HORIZON}/accounts/${from}/payments?limit=200&order=desc`)).json();
    const sent = (d._embedded?.records || []).filter((p) => p.type === "payment" && p.from === from);
    return new Set(sent.map((p) => p.to)).size;
  } catch { return null; }
}

// Status of every Test-Pi payment as Pi sees it; completes any that are on-chain but not completed at Pi
async function a2uStatus(env) {
  const from = Keypair.fromSecret(env.WALLET_SEED).publicKey();
  const d = await (await fetch(`${HORIZON}/accounts/${from}/transactions?limit=100&order=desc`)).json();
  const txs = (d._embedded?.records || []).filter((x) => x.source_account === from && x.memo_type === "text" && x.memo);
  const out = [];
  for (const tx of txs) {
    const row = { txid: tx.hash, at: Date.parse(tx.created_at), id: tx.memo, to: null, amount: null, status: "unknown" };
    try {
      const p = await piApi(env, `/payments/${tx.memo}`);
      row.to = p.to_address; row.amount = p.amount; row.user = p.user_uid;
      const st = p.status || {};
      if (st.developer_completed) row.status = "completed";
      else if (st.cancelled || st.user_cancelled) row.status = "cancelled";
      else {
        try { await piApi(env, `/payments/${tx.memo}/complete`, "POST", { txid: tx.hash }); row.status = "fixed"; }
        catch (e) { row.status = "pending"; row.err = String(e.message || e).slice(0, 120); }
      }
    } catch (e) { row.status = "not_a_pi_payment"; }
    out.push(row);
  }
  const ok = out.filter((r) => r.status === "completed" || r.status === "fixed");
  return { list: out, completedWallets: new Set(ok.map((r) => r.to)).size };
}

async function admin(env, request) {
  const body = await request.json().catch(() => ({}));
  let user; try { user = await getUser(body.accessToken); } catch (e) { return json({ ok: false, error: "login" }, 401); }
  // owner (ADMINS) can add/remove viewers; viewers only see the board
  const db = store(env), owner = ADMINS.includes(user.username);
  if (!owner && !(await db.admUsers()).some((u) => u.username === user.username)) return json({ ok: false, error: "الصفحة دي للمدير بس" }, 403);
  if (owner && body.action && body.username) {
    const u = String(body.username).trim().replace(/^@/, "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40);
    if (u && !ADMINS.includes(u)) await db.admUserSet(u, user.username, body.action === "add");
  }
  const s = await db.stats();
  s.owner = owner; if (owner) s.viewers = await db.admUsers();
  s.onChainWallets = await chainCount(env);
  try { s.a2u = await a2uStatus(env); } catch (e) { s.a2u = { error: String(e.message || e) }; }
  return json({ ok: true, admin: user.username, ...s });
}

// ---------- News (headlines + links only, cached 20 min) ----------
// Bing News RSS works from Workers in every language (Google News is blocked/times out)
const BN = {
  ar: ["ar", "EG", "بيتكوين OR العملات المشفرة OR عملات رقمية", "Pi Network OR باي نتورك OR عملة باي"],
  en: ["en-US", "US", "crypto OR bitcoin", "Pi Network"],
  vi: ["vi", "VN", "tiền điện tử OR bitcoin", "Pi Network"],
  id: ["id", "ID", "kripto OR bitcoin", "Pi Network"],
  fil: ["en-PH", "PH", "crypto OR bitcoin", "Pi Network"],
  ko: ["ko", "KR", "비트코인 OR 암호화폐", "Pi Network OR 파이코인"],
  zh: ["zh-Hant", "TW", "比特幣 OR 加密貨幣", "Pi Network OR 派幣"],
  hi: ["hi", "IN", "बिटकॉइन OR क्रिप्टो", "Pi Network"],
  bn: ["bn", "BD", "বিটকয়েন OR ক্রিপ্টো", "Pi Network OR পাই নেটওয়ার্ক"],
  ur: ["ur", "PK", "بٹ کوائن OR کرپٹو", "Pi Network OR پائی نیٹ ورک"],
};
const bnUrl = (lang, q) => {
  const g = BN[lang] || BN.en;
  return `https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss&setlang=${g[0]}&cc=${g[1]}`;
};
const bnQueries = (lang, topic) => (BN[lang] || BN.en)[topic === "pi" ? 3 : 2].split(" OR ");
const FALLBACK = ["https://cointelegraph.com/rss", "https://decrypt.co/feed", "https://www.coindesk.com/arc/outboundfeeds/rss/", "https://u.today/rss"];
const ENT = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">", "&nbsp;": " " };
const decode = (t) => {
  if (t.startsWith("<![CDATA[")) t = t.slice(9, t.lastIndexOf("]]>"));
  return t.replace(/&(amp|quot|#39|lt|gt|nbsp);/g, (m) => ENT[m]).replace(/&#(\d{2,6});/g, (m, n) => String.fromCodePoint(+n)).replace(/<[^>]+>/g, "").trim();
};
// Fast tag reader using indexOf (keeps CPU low on the free Workers plan)
function tag(it, name) {
  const a = it.indexOf("<" + name);
  if (a < 0) return "";
  const b = it.indexOf(">", a);
  const c = it.indexOf("</" + name + ">", b);
  return c < 0 ? "" : decode(it.slice(b + 1, c));
}
function parseRss(xml, fallbackSource, max = 40) {
  const items = [];
  let pos = 0;
  while (items.length < max) {
    const a = xml.indexOf("<item", pos);
    if (a < 0) break;
    const b = xml.indexOf("</item>", a);
    if (b < 0) break;
    const it = xml.slice(a, b);
    pos = b + 7;
    let title = tag(it, "title");
    const link = tag(it, "link"), date = tag(it, "pubDate");
    const source = tag(it, "source") || tag(it, "News:Source") || fallbackSource;
    if (source && title.endsWith(" - " + source)) title = title.slice(0, -(" - " + source).length);
    if (title && link) items.push({ title, link, date: date ? Date.parse(date) || 0 : 0, source });
  }
  return items;
}
async function fetchFeed(url, diag) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { "user-agent": "Mozilla/5.0 (compatible; CryptoNexus/1.0)", accept: "application/rss+xml, application/xml, text/xml" } });
    const txt = r.ok ? await r.text() : "";
    const items = r.ok ? parseRss(txt, new URL(url).hostname.replace("www.", "")) : [];
    diag.push({ url: url.slice(0, 80), status: r.status, items: items.length });
    return items;
  } catch (e) { diag.push({ url: url.slice(0, 80), error: String(e.message || e) }); return []; }
}
// Keep only fresh, on-topic headlines:
//  - "كريبتو" is also an Egyptian film title -> drop cinema stories
//  - "Pi Network" searches also return "Network International" etc. -> the title must really mention Pi
const PRICE_PAGE = /^[\w .-]+ price \([A-Z]{2,6}\)( in [\w ,&]+)?$|\([A-Z]{2,6} ?- ?[A-Z]{2,6}\)$|live price|price chart|price today|سعر .* (اليوم|الآن|مباشر)$/i;
const NOT_CRYPTO = /فيلم|فلم|سینما|সিনেমা|চলচ্চিত্র|ছবির|سينما|السينما|إيرادات|شباك التذاكر|مسلسل|العرض الأول|box office|movie|film/i;
const PROMO = /gambling|casino|plinko|promo code|bonus code|sportsbook|betting site|كازينو|قمار|مراهنات|도박|赌博|博彩|sòng bạc|cờ bạc|\bjudi\b|kasino|\bsugal\b|जुआ|कैसीनो/i; // gambling ads aren't news
// forex headlines ("the dollar rises against major currencies") match the Arabic word for currencies but aren't crypto
const FOREX = /الدولار|اليورو|الإسترليني|الين الياباني|العملات الرئيسية|سعر الصرف|أسعار الصرف|forex|dollar index|\bDXY\b|exchange rates?\b/i;
const CRYPTO_WORD = /بيتكوين|بتكوين|كريبتو|مشف|رقمي|بلوكتشين|بلوك تشين|إيثريوم|إيثيريوم|ستيبل|bitcoin|\bbtc\b|crypto|ethereum|blockchain|token|stablecoin|usdt|coin|(^|[^A-Za-z])pi([^A-Za-z]|$)/i;
const IS_PI = /(^|[^A-Za-z])pi([^A-Za-z]|$)|باي نتورك|بي نتورك|عملة باي|파이|派币|派幣|পাই নেটওয়ার্ক|پائی نیٹ ورک/i;
function newsOk(x, topic) {
  const maxAge = (topic === "pi" ? 21 : 10) * 86400000;
  if (!x.date || Date.now() - x.date > maxAge) return false;
  if (NOT_CRYPTO.test(x.title)) return false;
  if (PROMO.test(x.title)) return false;
  if (FOREX.test(x.title) && !CRYPTO_WORD.test(x.title)) return false;   // forex story, not crypto
  if (PRICE_PAGE.test(x.title.trim())) return false;      // "Pi Network Price (PI)" = a price page, not news
  if (topic === "pi" && !IS_PI.test(x.title)) return false;
  return true;
}
// 📣 Official only: Pi Core Team's own blog (minepi.com RSS), same for every language (posts are in English)
async function officialNews(ctx, debug) {
  const cache = caches.default, key = new Request("https://cache.local/news-v12-official");
  if (!debug) { const hit = await cache.match(key); if (hit) return hit; }
  const diag = [];
  const items = (await fetchFeed("https://minepi.com/feed/", diag))
    .filter((x) => x.date && /^https:\/\/minepi\.com\//.test(x.link))
    .map((x) => ({ ...x, source: "minepi.com" })).sort((a, b) => b.date - a.date).slice(0, 20);
  const res = json({ ok: items.length > 0, official: true, items, ...(debug ? { diag } : {}) });
  res.headers.set("cache-control", "public, max-age=1800");
  if (items.length && !debug) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
async function news(ctx, lang, topic, debug) {
  if (topic === "official") return officialNews(ctx, debug);
  if (!BN[lang]) lang = "en";
  topic = topic === "pi" ? "pi" : "all";
  const cache = caches.default;
  const key = new Request(`https://cache.local/news-v12-${lang}-${topic}`);
  if (!debug) { const hit = await cache.match(key); if (hit) return hit; }
  const diag = [];
  const dedupe = (arr) => {
    const seen = new Set();
    return arr.filter((x) => newsOk(x, topic)).sort((a, b) => b.date - a.date)
      .filter((x) => { const k = x.title.slice(0, 60); if (seen.has(k)) return false; seen.add(k); return true; });
  };
  // 1) news in the user's own language (one Bing search per keyword, merged)
  const native = dedupe((await Promise.all(bnQueries(lang, topic).map((q) => fetchFeed(bnUrl(lang, q), diag)))).flat());
  let items = native;
  // 2) only if there is almost nothing in that language, add English after it
  if (native.length < 3) {
    let extra = lang !== "en" ? (await Promise.all(bnQueries("en", topic).map((q) => fetchFeed(bnUrl("en", q), diag)))).flat() : [];
    if (topic === "all" && extra.length < 6) extra.push(...(await Promise.all(FALLBACK.slice(0, 2).map((f) => fetchFeed(f, diag)))).flat());
    items = native.concat(dedupe(extra));
  }
  items = items.slice(0, 40);
  const res = json({ ok: items.length > 0, items, ...(debug ? { diag } : {}) });
  res.headers.set("cache-control", "public, max-age=1200");
  if (items.length && !debug) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

const NEWS_CANDIDATES = [
  "https://news.google.com/rss/search?q=bitcoin&hl=en-US&gl=US&ceid=US:en",
  "https://www.bing.com/news/search?q=bitcoin&format=rss&setlang=en-US&cc=US",
  "https://www.bing.com/news/search?q=%D8%A8%D9%8A%D8%AA%D9%83%D9%88%D9%8A%D9%86&format=rss&setlang=ar&cc=EG",
  "https://www.bing.com/news/search?q=bitcoin&format=rss&setlang=vi&cc=VN",
  "https://cointelegraph.com/rss",
  "https://ar.cointelegraph.com/rss",
  "https://www.coindesk.com/arc/outboundfeeds/rss/",
  "https://decrypt.co/feed",
  "https://cryptopotato.com/feed/",
  "https://u.today/rss",
  "https://www.newsbtc.com/feed/",
];
async function newsDiag() {
  const diag = [];
  await Promise.all(NEWS_CANDIDATES.map((u) => fetchFeed(u, diag)));
  return new Response(diag.map((d) => `${d.status ?? "ERR"}\t${d.items ?? 0}\t${d.url}\t${d.error || ""}`).join("\n"),
    { headers: { "content-type": "text/plain; charset=utf-8", ...CORS } });
}

// ---------- 🐋 Whales: Pi on exchange wallets (Pi Mainnet blockchain) ----------
const PI_MAIN = "https://api.mainnet.minepi.com";
// Exchange wallet labels as published by the piscan.in explorer (CEX page)
const CEX = [
  ["Gate.io", "GBC6NRTTQLRCABQHIR5J4R4YDJWFWRAO4ZRQIM2SVI5GSIZ2HZ42RINW"],
  ["Bitget", "GDFNWH6ZFJVHJDLBMNOUT35X4EEKQVJAO3ZDL4NL7VQJLC4PJOQFWJ75"],
  ["OKX", "GALYJFJ5SVD45FBWN2GT4IW67SEZ3IBOFSBSPUFCWV427NBNLG3PXEQU"],
  ["OKX", "GAAVOAX7XLFJAKRMSWMJQJHJCELV6BSGK2XKPCOPMXCIVITER7NZBCPJ"],
  ["OKX", "GDIRB4VB4PRARM27S6W3J5MCJGDUPRHCUQVBQZ4NADRGAQEUZNMRZNFL"],
  ["MEXC", "GD5HGPHVL73EBDUD2Z4K2VDRLUBC4FFN7GOBLKPK6OPPXH6TED4TRK73"],
  ["Kraken", "GATOC5LCD5PVVG4IDCRRURWJMN3R7RLEUJMGAYMA5DGIJP2D46HAXCMA"],
  ["Pionex", "GD24QVE4R42E4XRDF6T5IN6UAQLD2WN7OQGUC2FBHFUUZM7GLE4KG6YA"],
  ["Pionex", "GC3DIWN4SWWQIZK6NV6CIC7PQJ2PAV4H7MI5ALRDX5CO2YD7FCKWBW3Y"],
];
const CEX_OF = Object.fromEntries(CEX.map(([n, a]) => [a, n]));
const BIG_MOVE = 100000; // Pi

async function cexBalances() {
  const per = {};
  await Promise.all(CEX.map(async ([name, addr]) => {
    try {
      const r = await fetch(`${PI_MAIN}/accounts/${addr}`, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) return;
      const d = await r.json();
      const b = (d.balances || []).find((x) => x.asset_type === "native");
      if (b) per[name] = (per[name] || 0) + parseFloat(b.balance);
    } catch (e) { /* skip */ }
  }));
  const total = Object.values(per).reduce((a, b) => a + b, 0);
  return { per, total, ok: Object.keys(per).length >= 5 };
}

async function bigMoves() {
  const moves = [];
  const since = Date.now() - 24 * 3600000;
  await Promise.all(CEX.map(async ([name, addr]) => {
    try {
      // one page (200 payments) covers 2-5 normal hours; in a burst (OKX and Gate reached 1,300-1,700 an hour) read up to
      // 2 more pages so the half-hourly recorder still reaches the previous run
      const recs = [];
      for (let k = 0, cur = ""; k < 3; k++) {
        const r = await fetch(`${PI_MAIN}/accounts/${addr}/payments?order=desc&limit=200${cur}`, { signal: AbortSignal.timeout(6000) });
        if (!r.ok) break;
        const page = (await r.json())._embedded?.records || []; recs.push(...page);
        const old = page[page.length - 1];
        if (page.length < 200 || Date.parse(old.created_at) < Date.now() - 45 * 60000) break;
        cur = "&cursor=" + encodeURIComponent(old.paging_token);
      }
      for (const p of recs) {
        const t = Date.parse(p.created_at);
        if (t < since) break;
        let amt, from, to;
        if (p.type === "payment" && p.asset_type === "native") { amt = parseFloat(p.amount); from = p.from; to = p.to; }
        else if (p.type === "create_account") { amt = parseFloat(p.starting_balance); from = p.funder; to = p.account; }
        else continue;
        if (!(amt >= BIG_MOVE)) continue;
        const fx = CEX_OF[from], tx = CEX_OF[to];
        if (fx && tx) continue; // exchange <-> exchange (internal / rebalancing)
        moves.push({ t, amt, ex: tx || fx, dir: tx ? "in" : "out", hash: p.transaction_hash, cp: tx ? from : to });
      }
    } catch (e) { /* skip */ }
  }));
  const seen = new Set();
  return moves.filter((m) => !seen.has(m.hash + m.dir) && seen.add(m.hash + m.dir)).sort((a, b) => b.t - a.t);
}

// Who is on the other side of a big move? Look at that wallet's own recent payments:
//  trader  = keeps moving Pi between exchanges (arbitrage / market maker), not holding
//  service = many customer deposit IDs (an unlabeled exchange or payment service)
//  hold    = withdrawn to a wallet that still keeps (most of) it
//  moved   = withdrawn, then passed on to other wallets
//  personal= deposit came from an ordinary wallet
async function classifyCp(m) {
  const cache = caches.default;
  const key = new Request(`https://cache.local/wcls-v1-${m.hash}-${m.dir}`);
  try { const hit = await cache.match(key); if (hit) return (await hit.json()).k; } catch (e) {}
  const r = await fetch(`${PI_MAIN}/accounts/${m.cp}/payments?order=desc&limit=100`, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) return null;
  const recs = (await r.json())._embedded?.records || [];
  const sent = new Set(), recv = new Set(), mux = new Set();
  let nSent = 0, nRecv = 0, after = 0;
  for (const p of recs) {
    if (p.type !== "payment" || p.asset_type !== "native") continue;
    if (p.from === m.cp) {
      if (CEX_OF[p.to]) { sent.add(CEX_OF[p.to]); nSent++; }
      if (Date.parse(p.created_at) > m.t) after += parseFloat(p.amount) || 0;
    } else if (p.to === m.cp) {
      if (CEX_OF[p.from]) { recv.add(CEX_OF[p.from]); nRecv++; }
      if (p.to_muxed_id) mux.add(p.to_muxed_id);
    }
  }
  let k;
  if (sent.size >= 2 || (sent.size >= 1 && recv.size >= 1 && nSent + nRecv >= 4)) k = "trader";
  else if (mux.size >= 10) k = "service";
  else if (m.dir === "out") k = after < m.amt * 0.5 ? "hold" : "moved";
  else k = "personal";
  const res = new Response(JSON.stringify({ k }), { headers: { "cache-control": `public, max-age=${k === "hold" ? 1800 : 86400}` } });
  try { await cache.put(key, res); } catch (e) {}
  return k;
}

async function labelMoves(moves) {
  await Promise.all(moves.slice(0, 8).map(async (m) => {
    try { m.kind = await classifyCp(m); } catch (e) { /* leave unlabeled */ }
  }));
  for (const m of moves) delete m.cp;
  return moves;
}

async function recordMoves(env) {
  try { const m = await labelMoves(await bigMoves()); if (m.length) await store(env).addMoves(m); } catch (e) { /* next run */ }
}

// ---------- 📊 Weekly whale report (last 7 days, compared with the 7 days before) ----------
function sumMoves(rows) {
  const r = { n: rows.length, inAmt: 0, outAmt: 0, kinds: {} };
  for (const m of rows) {
    if (m.dir === "in") r.inAmt += m.amt; else r.outAmt += m.amt;
    const k = m.kind || "unknown"; r.kinds[k] = (r.kinds[k] || 0) + 1;
  }
  return r;
}
async function weekly(env) {
  const db = store(env), now = Date.now(), W = 7 * 86400000;
  const [cur, prev, first, last, base] = await Promise.all([
    db.movesBetween(now - W, now + 60000), db.movesBetween(now - 2 * W, now - W), db.firstMove(), db.latestSnap(), db.snapAgo(W),
  ]);
  const firstSnap = base ? null : await db.firstSnap();
  const b0 = base || firstSnap;
  const res = json({
    ok: true, at: now, since: first ? Math.max(first, now - W) : null,
    full: !!first && first <= now - W,                // a full 7 days of data recorded
    week: sumMoves(cur),
    prev: first && first <= now - 2 * W ? sumMoves(prev) : null,
    top: [...cur].sort((a, b) => b.amt - a.amt).slice(0, 5).map(({ t, amt, ex, dir, kind }) => ({ t, amt, ex, dir, kind })),
    net: last && b0 ? { ch: last.total - b0.total, from: b0.ts, full7: !!base } : null,
    bigMove: BIG_MOVE,
  });
  res.headers.set("cache-control", "public, max-age=300");
  return res;
}

// ---------- 🔍 A wallet's real balance and its locked Pi unlock dates (public address only, never stored) ----------
const ADDR_RE = /^G[A-Z2-7]{55}$/;
function unlockDate(pred) {
  if (!pred || pred.unconditional) return 0;                      // claimable now
  if (pred.not && pred.not.abs_before) return Date.parse(pred.not.abs_before) || 0;
  if (pred.not && pred.not.abs_before_epoch) return Number(pred.not.abs_before_epoch) * 1000;
  const parts = [].concat(pred.and || [], pred.or || []);       // rare combined rules -> latest date found
  return parts.reduce((mx, p) => Math.max(mx, unlockDate(p)), 0);
}
async function walletInfo(url) {
  const addr = (url.searchParams.get("addr") || "").trim().toUpperCase();
  if (!ADDR_RE.test(addr)) return json({ ok: false, error: "bad_address" }, 400);
  const cache = caches.default, key = new Request(`https://cache.local/wallet-v1-${addr}`);
  const hit = await cache.match(key); if (hit) return hit;
  const ar = await fetch(`${PI_MAIN}/accounts/${addr}`, { signal: AbortSignal.timeout(7000) });
  if (ar.status === 404) return json({ ok: false, error: "not_found" }, 404);
  if (!ar.ok) return json({ ok: false, error: "chain_unavailable" }, 502);
  const acc = await ar.json();
  const nat = (acc.balances || []).find((x) => x.asset_type === "native");
  const now = Date.now(), byDay = {};
  let locked = 0, claimNow = 0, next = `${PI_MAIN}/claimable_balances?claimant=${addr}&limit=200&order=asc`, pages = 0, more = false;
  while (next && pages < 4) {
    const r = await fetch(next, { signal: AbortSignal.timeout(7000) });
    if (!r.ok) break;
    const d = await r.json(), recs = d._embedded?.records || [];
    for (const cb of recs) {
      if ((cb.asset || "native") !== "native") continue;
      const me = (cb.claimants || []).find((c) => c.destination === addr);
      if (!me) continue;
      const amt = parseFloat(cb.amount) || 0, at = unlockDate(me.predicate);
      if (at <= now) { claimNow += amt; continue; }
      locked += amt;
      const day = new Date(at).toISOString().slice(0, 10);
      byDay[day] = (byDay[day] || 0) + amt;
    }
    pages++;
    if (recs.length < 200) { next = null; break; }
    next = d._links?.next?.href || null;
  }
  if (next && pages >= 4) more = true;
  const unlocks = Object.entries(byDay).sort((a, b) => a[0].localeCompare(b[0])).map(([date, amt]) => ({ date, amt }));
  const res = json({ ok: true, addr, balance: nat ? parseFloat(nat.balance) : 0, locked, claimNow, unlocks: unlocks.slice(0, 60), unlockCount: unlocks.length, more, at: now });
  res.headers.set("cache-control", "public, max-age=600");
  await cache.put(key, res.clone());
  return res;
}

// ---------- StrKey (Stellar/Pi addresses): base32 + CRC16-XModem checksum, G = account, M = muxed (account + id) ----------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32dec(s) {
  let bits = 0, val = 0; const out = [];
  for (const ch of s) {
    const i = B32.indexOf(ch); if (i < 0) return null;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Uint8Array.from(out);
}
function b32enc(bytes) {
  let bits = 0, val = 0, out = "";
  for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function crc16(bytes) {
  let crc = 0;
  for (const b of bytes) { crc ^= b << 8; for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff; }
  return crc;
}
// returns {kind:"G"|"M", base:"G...", id:"123"|null} or null when the address is invalid (typo, wrong length, bad checksum)
function parseAddr(addr) {
  addr = (addr || "").trim().toUpperCase();
  const kind = addr[0], len = kind === "G" ? 56 : kind === "M" ? 69 : 0;
  if (!len || addr.length !== len) return null;
  const raw = b32dec(addr); if (!raw) return null;
  const body = raw.slice(0, raw.length - 2), sum = raw[raw.length - 2] | (raw[raw.length - 1] << 8);
  if (crc16(body) !== sum) return null;
  if (kind === "G") { if (body[0] !== 6 << 3 || body.length !== 33) return null; return { kind, base: addr, id: null }; }
  if (body[0] !== 12 << 3 || body.length !== 41) return null;
  const key = body.slice(1, 33); let id = 0n;
  for (const b of body.slice(33, 41)) id = (id << 8n) | BigInt(b);
  const g = new Uint8Array(33); g[0] = 6 << 3; g.set(key, 1);
  const c = crc16(g), full = new Uint8Array(35); full.set(g); full[33] = c & 255; full[34] = c >> 8;
  return { kind, base: b32enc(full), id: id.toString() };
}

// ---------- 🛡️ Check an address before sending Pi ----------
// Reads the destination's public history and explains it: exchange (memo needed or not), unknown/invalid, or risk signs.
async function checkAddr(url) {
  const raw = (url.searchParams.get("addr") || "").replace(/\s/g, "").toUpperCase();
  const p = parseAddr(raw);
  if (!p) return json({ ok: true, verdict: "bad" });
  const cache = caches.default, key = new Request(`https://cache.local/check-v1-${raw}`);
  const hit = await cache.match(key); if (hit) return hit;
  const base = p.base, ex = CEX_OF[base] || null;
  const ar = await fetch(`${PI_MAIN}/accounts/${base}`, { signal: AbortSignal.timeout(7000) });
  if (ar.status === 404) return json({ ok: true, verdict: "notfound", kind: p.kind });
  if (!ar.ok) return json({ ok: false, error: "chain_unavailable" }, 502);
  const acc = await ar.json();
  const nat = (acc.balances || []).find((x) => x.asset_type === "native");
  const balance = nat ? parseFloat(nat.balance) : 0;
  const [opsR, payR] = await Promise.all([
    fetch(`${PI_MAIN}/accounts/${base}/operations?order=asc&limit=1`, { signal: AbortSignal.timeout(7000) }),
    fetch(`${PI_MAIN}/accounts/${base}/payments?order=desc&limit=200`, { signal: AbortSignal.timeout(7000) }),
  ]);
  const first = opsR.ok ? ((await opsR.json())._embedded?.records || [])[0] : null;
  const created = first ? Date.parse(first.created_at) : null;
  const recs = payR.ok ? ((await payR.json())._embedded?.records || []) : [];
  const senders = new Set(), mux = new Set(), cexTo = new Set();
  let inSum = 0, outSum = 0, nIn = 0, nOut = 0, toCex = 0, last = null;
  for (const x of recs) {
    if (x.type !== "payment" || x.asset_type !== "native") continue;
    const t = Date.parse(x.created_at); if (!last || t > last) last = t;
    const a = parseFloat(x.amount) || 0;
    if (x.to === base) { nIn++; inSum += a; senders.add(x.from); if (x.to_muxed_id) mux.add(x.to_muxed_id); }
    else if (x.from === base) { nOut++; outSum += a; if (CEX_OF[x.to]) { toCex++; cexTo.add(CEX_OF[x.to]); } }
  }
  const ageDays = created ? Math.floor((Date.now() - created) / 86400000) : null;
  const facts = { ageDays, nPay: nIn + nOut, nIn, nOut, senders: senders.size, inSum, outSum, balance, toCex, last, window: recs.length >= 200 };
  let verdict, flags = [];
  if (ex) verdict = p.kind === "M" ? "exMux" : "exShared";
  else if (mux.size >= 10) verdict = p.kind === "M" ? "svcMux" : "svcShared";
  else {
    const young = ageDays != null && ageDays < 30;
    const crowd = senders.size >= 20;
    const drains = inSum > 0 && balance < inSum * 0.2 && outSum >= inSum * 0.5;
    if (young) flags.push("young");
    if (crowd) flags.push("crowd");
    if (drains) flags.push("drain");
    if (toCex >= 3) flags.push("sells");
    verdict = young && crowd && drains ? "danger" : (young && drains) || (crowd && drains) || (young && crowd) ? "warn" : "ok";
  }
  const res = json({ ok: true, verdict, kind: p.kind, ex, flags, facts, drainPct: facts.inSum > 0 ? Math.round(balance / facts.inSum * 100) : null });
  res.headers.set("cache-control", "public, max-age=600");
  await cache.put(key, res.clone());
  return res;
}


// ---------- 📦 Where is my transfer? (tx hash or sender address → what the Pi Mainnet says; nothing stored) ----------
const HASH_RE = /^[0-9a-f]{64}$/;
function payRow(op, txMemo) {
  // payment / create_account operation → one transfer line; memo comes from the transaction, muxed id from the M address
  const pay = op.type === "payment" && op.asset_type === "native", cre = op.type === "create_account";
  if (!pay && !cre) return null;
  const from = pay ? op.from : op.funder, to = pay ? op.to : op.account, amt = parseFloat(pay ? op.amount : op.starting_balance) || 0;
  return { t: Date.parse(op.created_at), from, to, amt, fromEx: CEX_OF[from] || null, toEx: CEX_OF[to] || null,
           mux: !!op.to_muxed_id, memo: txMemo || null, hash: op.transaction_hash };
}
function txMemo(tx) { return tx && tx.memo_type && tx.memo_type !== "none" && tx.memo != null ? String(tx.memo).slice(0, 64) : null; }
async function trackTx(url) {
  const q = (url.searchParams.get("q") || "").replace(/\s/g, "");
  const cache = caches.default;
  if (HASH_RE.test(q.toLowerCase())) {
    const h = q.toLowerCase(), key = new Request(`https://cache.local/tx-v1-${h}`);
    const hit = await cache.match(key); if (hit) return hit;
    const tr = await fetch(`${PI_MAIN}/transactions/${h}`, { signal: AbortSignal.timeout(7000) });
    if (tr.status === 404) return json({ ok: true, kind: "tx", found: false });     // not cached: it may appear in a few seconds
    if (!tr.ok) return json({ ok: false, error: "chain_unavailable" }, 502);
    const tx = await tr.json(), memo = txMemo(tx);
    let pays = [], other = 0;
    if (tx.successful) {
      const or = await fetch(`${PI_MAIN}/transactions/${h}/operations?limit=20`, { signal: AbortSignal.timeout(7000) });
      const ops = or.ok ? ((await or.json())._embedded?.records || []) : [];
      for (const op of ops) { const r = payRow(op, memo); if (r) pays.push(r); else other++; }
    }
    const res = json({ ok: true, kind: "tx", found: true, success: !!tx.successful, t: Date.parse(tx.created_at),
                       memo, pays: pays.slice(0, 5), more: Math.max(0, pays.length - 5), other });
    res.headers.set("cache-control", "public, max-age=86400");                       // a recorded transaction never changes
    await cache.put(key, res.clone());
    return res;
  }
  const p = parseAddr(q.toUpperCase());
  if (!p) return json({ ok: true, kind: "bad" });
  const base = p.base, key = new Request(`https://cache.local/txa-v1-${base}`);
  const hit = await cache.match(key); if (hit) return hit;
  const r = await fetch(`${PI_MAIN}/accounts/${base}/payments?order=desc&limit=15&join=transactions`, { signal: AbortSignal.timeout(7000) });
  if (r.status === 404) return json({ ok: true, kind: "addr", found: false });
  if (!r.ok) return json({ ok: false, error: "chain_unavailable" }, 502);
  const recs = (await r.json())._embedded?.records || [];
  const pays = [];
  for (const op of recs) {
    const row = payRow(op, txMemo(op.transaction));
    if (!row || (row.from !== base && row.to !== base)) continue;
    row.dir = row.from === base ? "out" : "in";
    pays.push(row); if (pays.length >= 5) break;
  }
  const res = json({ ok: true, kind: "addr", found: recs.length > 0, pays });   // every funded account has at least its create_account
  res.headers.set("cache-control", "public, max-age=60");
  await cache.put(key, res.clone());
  return res;
}

// ---------- ⚡ Live Pi price straight from the exchanges (CoinGecko lags a few minutes) ----------
async function livePrice() {
  const cache = caches.default, key = new Request("https://cache.local/live-v1");
  const hit = await cache.match(key); if (hit) return hit;
  const tries = [
    async () => {
      const d = await (await fetch("https://www.okx.com/api/v5/market/ticker?instId=PI-USDT", { signal: AbortSignal.timeout(4000) })).json();
      const x = d.data && d.data[0]; const last = parseFloat(x.last), open = parseFloat(x.open24h);
      return { ex: "OKX", last, chg: open > 0 ? (last / open - 1) * 100 : null, ts: Number(x.ts) || Date.now() };
    },
    async () => {
      const d = await (await fetch("https://api.gateio.ws/api/v4/spot/tickers?currency_pair=PI_USDT", { signal: AbortSignal.timeout(4000) })).json();
      const x = d[0]; return { ex: "Gate", last: parseFloat(x.last), chg: parseFloat(x.change_percentage), ts: Date.now() };
    },
    async () => {
      const d = await (await fetch("https://api.bitget.com/api/v2/spot/market/tickers?symbol=PIUSDT", { signal: AbortSignal.timeout(4000) })).json();
      const x = d.data[0]; const last = parseFloat(x.lastPr), open = parseFloat(x.open);
      return { ex: "Bitget", last, chg: open > 0 ? (last / open - 1) * 100 : null, ts: Number(x.ts) || Date.now() };
    },
  ];
  for (const f of tries) {
    try {
      const r = await f();
      if (r.last > 0) {
        const res = json({ ok: true, ...r, at: Date.now() });
        res.headers.set("cache-control", "public, max-age=5");
        await cache.put(key, res.clone());
        return res;
      }
    } catch (e) { /* next exchange */ }
  }
  return json({ ok: false }, 502);
}


// ---------- ⚡ Live Pi price on every exchange, read from each exchange's own public API ----------
// (CoinGecko's ticker list lags by minutes to hours, so it showed old, lower prices next to the live main price)
const EX_FEEDS = {
  OKX: async () => { const x = (await gj("https://www.okx.com/api/v5/market/ticker?instId=PI-USDT")).data[0];
    return { price: +x.last, vol: +x.volCcy24h, ts: +x.ts }; },
  Gate: async () => { const x = (await gj("https://api.gateio.ws/api/v4/spot/tickers?currency_pair=PI_USDT"))[0];
    return { price: +x.last, vol: +x.quote_volume }; },
  Bitget: async () => { const x = (await gj("https://api.bitget.com/api/v2/spot/market/tickers?symbol=PIUSDT")).data[0];
    return { price: +x.lastPr, vol: +x.usdtVolume, ts: +x.ts }; },
  MEXC: async () => { const x = await gj("https://api.mexc.com/api/v3/ticker/24hr?symbol=PIUSDT");
    return { price: +x.lastPrice, vol: +x.quoteVolume, ts: +x.closeTime }; },
  LBank: async () => { const x = (await gj("https://api.lbkex.com/v2/ticker.do?symbol=pi_usdt")).data[0];
    return { price: +x.ticker.latest, vol: +x.ticker.turnover, ts: +x.timestamp }; },
  "XT.COM": async () => { const x = (await gj("https://sapi.xt.com/v4/public/ticker/24h?symbol=pi_usdt")).result[0];
    return { price: +x.c, vol: +x.v, ts: +x.t }; },
  DigiFinex: async () => { const x = (await gj("https://openapi.digifinex.com/v3/ticker?symbol=pi_usdt")).ticker[0];
    return { price: +x.last, vol: +x.base_vol }; },   // base_vol is already in USDT
};
async function gj(u) { const r = await fetch(u, { signal: AbortSignal.timeout(4000), headers: { "user-agent": "CryptoNexus/1.0" } }); if (!r.ok) throw new Error(r.status); return r.json(); }
async function liveTickers(url) {
  const cache = caches.default, key = new Request("https://cache.local/tickers-v1");
  if (!url.searchParams.get("diag")) { const hit = await cache.match(key); if (hit) return hit; }
  const names = Object.keys(EX_FEEDS), diag = {};
  const got = await Promise.all(names.map(async (n) => {
    try { const r = await EX_FEEDS[n](); if (r.price > 0) return { name: n, price: r.price, vol: r.vol > 0 ? r.vol : null }; diag[n] = "no price"; }
    catch (e) { diag[n] = String(e.message || e); }
    return null;
  }));
  const list = got.filter(Boolean).sort((a, b) => (b.vol || 0) - (a.vol || 0));
  const res = json({ ok: list.length > 0, at: Date.now(), list, ...(url.searchParams.get("diag") ? { diag } : {}) });
  res.headers.set("cache-control", "public, max-age=15");
  if (list.length && !url.searchParams.get("diag")) await cache.put(key, res.clone());
  return res;
}

// ---------- 💸 Sell calculator: live bids from each exchange's public order book (client walks them for the amount) ----------
// Exchanges that refuse our server (OKX 429, Bitget 403) are reported in `fail` and shown as unknown — never guessed.
// each feed returns the raw {bids, asks} of the exchange (bids for "how much would I get", asks too for the buy/sell walls picture)
const BOOK_FEEDS = {
  Gate: async () => await gj("https://api.gateio.ws/api/v4/spot/order_book?currency_pair=PI_USDT&limit=100"),
  MEXC: async () => await gj("https://api.mexc.com/api/v3/depth?symbol=PIUSDT&limit=500"),
  LBank: async () => (await gj("https://api.lbkex.com/v2/depth.do?symbol=pi_usdt&size=200")).data,
  "XT.COM": async () => (await gj("https://sapi.xt.com/v4/public/depth?symbol=pi_usdt&limit=500")).result,
  DigiFinex: async () => await gj("https://openapi.digifinex.com/v3/order_book?symbol=pi_usdt&limit=150"),
  OKX: async () => (await gj("https://www.okx.com/api/v5/market/books?instId=PI-USDT&sz=400")).data[0],
  Bitget: async () => (await gj("https://api.bitget.com/api/v2/spot/market/orderbook?symbol=PIUSDT&type=step0&limit=150")).data,
};
async function books(url) {
  const cache = caches.default, key = new Request("https://cache.local/books-v2");
  const diag = url.searchParams.get("diag");
  if (!diag) { const hit = await cache.match(key); if (hit) return hit; }
  const names = Object.keys(BOOK_FEEDS), fail = [], why = {};
  const side = (arr, desc) => (Array.isArray(arr) ? arr : []).map((x) => [+x[0], +x[1]]).filter((x) => x[0] > 0 && x[1] > 0)
    .sort((a, b) => (desc ? b[0] - a[0] : a[0] - b[0])).slice(0, 500);
  const got = await Promise.all(names.map(async (n) => {
    try {
      const raw = await BOOK_FEEDS[n]();
      const bids = side(raw.bids, true), asks = side(raw.asks, false);
      if (bids.length) return { name: n, bids, asks };
      why[n] = "empty";
    } catch (e) { why[n] = String(e.message || e); }
    fail.push(n); return null;
  }));
  const list = got.filter(Boolean);
  const res = json({ ok: list.length > 0, at: Date.now(), books: list, fail, ...(diag ? { why } : {}) });
  res.headers.set("cache-control", "public, max-age=10");
  if (list.length && !diag) await cache.put(key, res.clone());
  return res;
}

// ---------- 🔮 Lab: Pi 4h direction model (logistic regression trained offline, features computed here exactly like training) ----------
function labFeatures(pi, btc) {
  // pi, btc: arrays of {ts (sec), o, h, l, c, vq} sorted by ts, hourly. Returns features for the LAST closed candle of pi.
  const n = pi.length, bmap = new Map(btc.map((x) => [x.ts, x.c]));
  const lc = pi.map((x) => Math.log(x.c));
  let last = null; const bc = pi.map((x) => { const v = bmap.get(x.ts); if (v) last = v; return last != null ? Math.log(last) : NaN; });
  const i = n - 1, f = {};
  for (const h of [1, 4, 12, 24, 72, 168]) { f["r" + h] = lc[i] - lc[i - h]; f["b" + h] = bc[i] - bc[i - h]; }
  const std = (arr, end, w) => { let s = 0, s2 = 0; for (let k = end - w + 1; k <= end; k++) { s += arr[k]; s2 += arr[k] * arr[k]; } const m = s / w; return Math.sqrt(Math.max(0, (s2 - w * m * m) / (w - 1))); };
  const r1 = lc.map((v, k) => (k ? v - lc[k - 1] : NaN)), br1 = bc.map((v, k) => (k ? v - bc[k - 1] : NaN));
  f.vol24 = std(r1, i, 24); f.vol168 = std(r1, i, 168); f.volr = f.vol24 / f.vol168; f.bvol24 = std(br1, i, 24);
  const meanC = (w) => { let s = 0; for (let k = i - w + 1; k <= i; k++) s += pi[k].c; return s / w; };
  for (const w of [24, 168, 720]) f["ma" + w] = lc[i] - Math.log(meanC(w));
  const rsi = (w) => { let up = null, dn = null; const a = 1 / w;
    for (let k = 1; k <= i; k++) { const d = pi[k].c - pi[k - 1].c, u = Math.max(d, 0), dd = Math.max(-d, 0);
      if (up === null) { up = u; dn = dd; } else { up = a * u + (1 - a) * up; dn = a * dd + (1 - a) * dn; } }
    return 100 - 100 / (1 + up / dn); };
  f.rsi14 = rsi(14); f.rsi4h = rsi(56);
  const q = pi.map((x) => Math.log1p(x.vq));
  const meanQ = (end, w) => { let s = 0; for (let k = end - w + 1; k <= end; k++) s += q[k]; return s / w; };
  f.vz = (meanQ(i, 24) - meanQ(i, 720)) / std(q, i, 720);
  let mx = -Infinity, mn = Infinity; for (let k = i - 719; k <= i; k++) { mx = Math.max(mx, pi[k].c); mn = Math.min(mn, pi[k].c); }
  f.dd30 = lc[i] - Math.log(mx); f.up30 = lc[i] - Math.log(mn);
  let hh = -Infinity, ll = Infinity; for (let k = i - 167; k <= i; k++) { hh = Math.max(hh, pi[k].h); ll = Math.min(ll, pi[k].l); }
  f.pos7 = (pi[i].c - ll) / (hh - ll);
  f.rel24 = f.r24 - f.b24; f.rel168 = f.r168 - f.b168;
  const d = new Date(pi[i].ts * 1000), hr = d.getUTCHours(), dw = (d.getUTCDay() + 6) % 7;   // Monday = 0 like pandas
  f.hs = Math.sin(2 * Math.PI * hr / 24); f.hc = Math.cos(2 * Math.PI * hr / 24); f.dws = Math.sin(2 * Math.PI * dw / 7); f.dwc = Math.cos(2 * Math.PI * dw / 7);
  return f;
}
// move-size features — must match vol_features() in tools/lab/volmodel.py
function labVolFeatures(pi) {
  const n = pi.length, i = n - 1, lc = pi.map((x) => Math.log(x.c)), r1 = lc.map((v, k) => (k ? v - lc[k - 1] : NaN));
  const std = (end, w) => { let s = 0, s2 = 0; for (let k = end - w + 1; k <= end; k++) { s += r1[k]; s2 += r1[k] * r1[k]; } const m = s / w; return Math.sqrt(Math.max(0, (s2 - w * m * m) / (w - 1))); };
  const g = pi.map((x, k) => { const hl = Math.log(x.h / x.l), co = lc[k] - Math.log(x.o); return 0.5 * hl * hl - (2 * Math.log(2) - 1) * co * co; });
  const gk = (w) => { let v = 0; for (let k = i - w + 1; k <= i; k++) v += g[k]; return Math.sqrt(Math.max(0, v / w)); };
  let ew = null; for (let k = 1; k <= i; k++) { const v = r1[k] * r1[k]; ew = ew === null ? v : 0.06 * v + 0.94 * ew; }
  const f = { lv24: Math.log(std(i, 24)), lv168: Math.log(std(i, 168)), lgk: Math.log(gk(24)), lewm: Math.log(Math.sqrt(ew)), lv4: Math.log(std(i, 4) + 1e-6) };
  for (const w of [1, 2, 4, 8, 72, 720]) f["gk" + w] = Math.log(gk(w) + 1e-6);
  const d = new Date(pi[i].ts * 1000), hr = d.getUTCHours(), dw = (d.getUTCDay() + 6) % 7;   // Monday = 0, like pandas
  for (const k of [1, 2, 3]) { f["s" + k] = Math.sin(2 * Math.PI * k * hr / 24); f["c" + k] = Math.cos(2 * Math.PI * k * hr / 24); }
  f.we = dw >= 5 ? 1 : 0; f.fri = dw === 4 ? 1 : 0; f.sun = dw === 6 && hr >= 18 ? 1 : 0;
  const w7 = lc.slice(i - 167, i + 1);
  f.r24 = lc[i] - lc[i - 24]; f.a4 = Math.abs(lc[i] - lc[i - 4]) / (2 * std(i, 168)); f.dd7 = lc[i] - Math.max(...w7); f.up7 = lc[i] - Math.min(...w7);
  return f;
}
// expected range for the next H hours (log moves), meant to hold ~80% of the time: forecast volatility x fixed quantiles
function labRange(m, f) {
  let z = m.intercept; m.features.forEach((k, j) => { z += m.coef[j] * ((f[k] - m.mean[j]) / m.scale[j]); });
  const s = Math.exp(z); return [m.zlo * s, m.zhi * s];
}
function labPredict(model, f) {
  let z = model.intercept;
  model.features.forEach((k, j) => { z += model.coef[j] * ((f[k] - model.mean[j]) / model.scale[j]); });
  return 1 / (1 + Math.exp(-z));
}

async function gateCandles(pair, limit = 1000) {
  let d, err;
  for (let k = 0; k < 4 && !d; k++) {   // only used by the hourly job, so it can wait out a rate limit (429)
    if (k) await new Promise((r) => setTimeout(r, 3000 * k));
    try {
      const r = await fetch(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${pair}&interval=1h&limit=${limit}`, { signal: AbortSignal.timeout(8000), headers: { "user-agent": "CryptoNexus/1.0" } });
      if (!r.ok) throw new Error("Gate " + r.status);
      d = await r.json();
    } catch (e) { err = e; }
  }
  if (!d) throw err;
  // [ts, quote_vol, close, high, low, open, base_vol, closed] -> keep closed candles only
  return d.filter((k) => String(k[7]) === "true").map((k) => ({ ts: +k[0], o: +k[5], h: +k[3], l: +k[4], c: +k[2], vq: +k[1] }));
}
// ---------- 🚦 Can I send Pi to this exchange right now? (idea 28 + 44, Dec 22 2026) ----------
// Read only from each exchange's own public API, and only for the real Pi network (some exchanges also list wrapped "PI" on
// other chains — ignored here). dep/wd: true = open, false = closed. OKX and MEXC need an account key → never guessed.
const GATES = {
  Gate: async () => { const x = (await gj("https://api.gateio.ws/api/v4/wallet/currency_chains?currency=PI")).find((c) => c.chain === "PI");
    return { dep: !+x.is_disabled && !+x.is_deposit_disabled, wd: !+x.is_disabled && !+x.is_withdraw_disabled }; },
  Bitget: async () => { const x = (await gj("https://api.bitget.com/api/v2/spot/public/coins?coin=PI")).data[0].chains.find((c) => /^PI/i.test(c.chain));
    return { dep: String(x.rechargeable) === "true", wd: String(x.withdrawable) === "true", fee: +x.withdrawFee, min: +x.minWithdrawAmount }; },
  LBank: async () => { const d = (await gj("https://api.lbkex.com/v2/assetConfigs.do?assetCode=pi")).data, x = (Array.isArray(d) ? d : [d]).find((c) => String(c.chainName || c.chain).toLowerCase() === "pi");
    return { dep: x.canDeposit === true, wd: x.canDraw === true, min: +x.minAmt || undefined }; },
  "XT.COM": async () => { const x = (await gj("https://sapi.xt.com/v4/public/wallet/support/currency")).result.find((c) => c.currency === "pi").supportChains.find((c) => /^pi( network)?$/i.test(c.chain));
    return { dep: x.depositEnabled === true, wd: x.withdrawEnabled === true, fee: +x.withdrawFeeAmount || undefined, min: +x.withdrawMinAmount || undefined }; },
  DigiFinex: async () => { const x = (await gj("https://openapi.digifinex.com/v3/currencies?currency=pi")).data.find((c) => c.currency === "PI");
    return { dep: +x.deposit_status === 1, wd: +x.withdraw_status === 1 }; },
  Kraken: async () => { const x = (await gj("https://api.kraken.com/0/public/Assets?asset=PI")).result.PI, st = x.status;
    if (!["enabled", "deposit_only", "withdrawal_only", "funding_temporarily_disabled"].includes(st)) throw new Error("status " + st);
    return { dep: st === "enabled" || st === "deposit_only", wd: st === "enabled" || st === "withdrawal_only" }; },
};
const GATES_HIDDEN = ["OKX", "MEXC"];   // status is only visible with an account
// official exchange announcements that name PI exactly (not "API", "PIXEL"…), last 45 days
const PI_TITLE = /(^|[^A-Za-z0-9])(PI|PIUSDT|PI\/USDT|Pi Network)(?![A-Za-z0-9])/;
async function gateNotices() {
  const src = [
    ["OKX", ["announcements-delistings", "announcements-deposit-withdrawal-suspension-resumption"].map((k) => async () =>
      ((await gj(`https://www.okx.com/api/v5/support/announcements?annType=${k}&page=1`)).data[0].details || []).map((x) => ({ title: x.title, url: x.url, t: +x.pTime })))],
    ["Bitget", ["symbol_delisting", "maintenance_system_updates"].map((k) => async () =>
      ((await gj(`https://api.bitget.com/api/v2/public/annoucements?language=en_US&annType=${k}&limit=20`)).data || []).map((x) => ({ title: x.annTitle, url: x.annUrl, t: +x.cTime })))],
  ];
  const out = [];
  await Promise.all(src.flatMap(([ex, fs]) => fs.map(async (f) => { try { for (const n of await f())
    if (PI_TITLE.test(n.title) && Date.now() - n.t < 45 * 86400000 && /^https:\/\/(www\.)?(okx|bitget)\.com\//.test(n.url)) out.push({ ex, title: String(n.title).slice(0, 160), url: n.url, t: n.t }); } catch (e) { /* unreadable → nothing shown */ } })));
  return out.sort((a, b) => b.t - a.t).slice(0, 4);
}
const gateList = () => Promise.all(Object.keys(GATES).map(async (name) => {
  try { return { name, ...(await GATES[name]()) }; } catch (e) { return { name, err: String(e.message || e).slice(0, 80) }; } }));
// last 30 days per exchange: n = hours read, off = hours found closed, p = times it closed (already closed at the first reading counts once)
function gateRecord(rows) {
  const out = {}, last = {};
  for (const r of rows) {
    const o = out[r.ex] = out[r.ex] || { since: r.h * 1000, n: 0, dep: { off: 0, p: 0 }, wd: { off: 0, p: 0 } }, l = last[r.ex];
    o.n++;
    for (const k of ["dep", "wd"]) {
      if (!r[k]) { o[k].off++; if (!l || l[k]) o[k].p++; }
      if (l && !l[k] !== !r[k]) o[k].ch = r.h * 1000;   // first hourly reading after the latest open/close change (idea 56)
    }
    last[r.ex] = r;
  }
  return out;
}
async function gates(env) {
  const [list, notices, rec] = await Promise.all([gateList(), gateNotices(), store(env).gateRec().catch(() => ({}))]);
  return json({ ok: list.some((x) => !x.err), at: Date.now(), list, hidden: GATES_HIDDEN, notices, rec });
}
// Pi price history from exchange candles, used by the page only when CoinGecko refuses (its free API limits each network):
// same shape as CoinGecko's market_chart ({prices: [[ms, usd]]}); each point = candle close at the candle's end
async function piChart(days) {
  const [iv, sec, limit] = { 1: ["5m", 300, 289], 7: ["1h", 3600, 169], 30: ["1h", 3600, 721], 365: ["1d", 86400, 366] }[days] || [];
  if (!iv) return json({ ok: false, error: "bad" }, 400);
  try {
    const d = await gj(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=PI_USDT&interval=${iv}&limit=${limit}`);
    const prices = d.map((k) => [Math.min(Date.now(), (+k[0] + sec) * 1000), +k[2]]).filter((x) => x[1] > 0);
    if (prices.length < 2) throw new Error("no data");
    return json({ ok: true, src: "Gate", prices });
  } catch (e) { return json({ ok: false, error: "no data" }, 502); }
}
// hourly (from the cron): predict the next 4 h from the last closed candle, and score predictions whose 4 h have passed
// Runs inside the Durable Object (labRun): a cron Worker on the free plan gets ~10 ms of CPU, which this work no longer fits (Dec 23 2026)
async function labTick(db) {
  const [all, btc] = await Promise.all([gateCandles("PI_USDT"), gateCandles("BTC_USDT")]);
  if (all.length < 900) throw new Error("not enough candles");
  let pi = all, p; const last = all[all.length - 1];
  // this hour + any of the 3 hours before it that were missed: their 4 h result isn't known yet, so they are still real forecasts
  for (let back = 3; back >= 0; back--) {
    pi = back ? all.slice(0, -back) : all; const x = pi[pi.length - 1];
    if (back && await db.labHas(x.ts)) continue;
    p = labPredict(LAB_MODEL, labFeatures(pi, btc));
    const vf = labVolFeatures(pi), pv = LAB_MODEL.vol ? labPredict(LAB_MODEL.vol, vf) : NaN;
    const rg = LAB_MODEL.ranges ? LAB_MODEL.ranges.flatMap((m) => labRange(m, vf)) : [], rng = rg.length === 4 && rg.every(Number.isFinite) ? JSON.stringify(rg.map((v) => +v.toFixed(6))) : null;
    if (Number.isFinite(p)) await db.labAdd(x.ts, p, x.c, LAB_MODEL.version, Number.isFinite(pv) ? pv : null, rng);
  }
  const byTs = new Map(pi.map((x) => [x.ts, x.c])), H = LAB_MODEL.horizon * 3600;
  const done = [];
  for (const o of await db.labOpen()) {
    const later = byTs.get(o.ts + H);
    if (later) done.push([o.ts, Math.log(later / o.price)]);
  }
  if (done.length) await db.labScoreMany(done);   // one DO call instead of one per prediction
  const d24 = []; for (const o of await db.labOpen24()) { const later = byTs.get(o.ts + 86400); if (later) d24.push([o.ts, Math.log(later / o.price)]); }
  if (d24.length) await db.labScore24(d24);
  return { ok: true, ts: last.ts, p };
}
// hourly (from the cron): order-book depth and futures positioning, stored so the model can be tested on them later
// depth = USDT resting within 1/2/5% of the mid; span = how far (in %) the fetched book reaches, so we know if 5% was covered
async function labSnapshot(env) {
  const num = (x) => { const v = parseFloat(x); return Number.isFinite(v) ? v : null; };
  const [ob, ct, st, ok] = await Promise.allSettled([
    gj("https://api.gateio.ws/api/v4/spot/order_book?currency_pair=PI_USDT&limit=100"),
    gj("https://api.gateio.ws/api/v4/futures/usdt/contracts/PI_USDT"),
    gj("https://api.gateio.ws/api/v4/futures/usdt/contract_stats?contract=PI_USDT&interval=1h&limit=1"),
    gj("https://www.okx.com/api/v5/public/funding-rate?instId=PI-USDT-SWAP")]);
  const r = { ts: Math.floor(Date.now() / 3600000) * 3600, mid: null, spread: null, bid1: null, ask1: null, bid2: null, ask2: null, bid5: null, ask5: null, span: null, funding: null, oi: null, lsr: null, mark: null, okx_funding: null };
  if (ob.status === "fulfilled" && ob.value.bids?.length && ob.value.asks?.length) {
    const b = ob.value.bids.map(([p, q]) => [+p, +q]), a = ob.value.asks.map(([p, q]) => [+p, +q]);
    const mid = (b[0][0] + a[0][0]) / 2, sum = (side, lim, below) => side.filter(([p]) => (below ? p >= mid * (1 - lim) : p <= mid * (1 + lim))).reduce((t, [p, q]) => t + p * q, 0);
    Object.assign(r, { mid, spread: (a[0][0] - b[0][0]) / mid, bid1: sum(b, 0.01, 1), ask1: sum(a, 0.01, 0), bid2: sum(b, 0.02, 1), ask2: sum(a, 0.02, 0), bid5: sum(b, 0.05, 1), ask5: sum(a, 0.05, 0),
      span: Math.min(1 - b[b.length - 1][0] / mid, a[a.length - 1][0] / mid - 1) * 100 });
  }
  if (ct.status === "fulfilled") { r.funding = num(ct.value.funding_rate); r.mark = num(ct.value.mark_price); }
  if (st.status === "fulfilled" && st.value[0]) { r.oi = num(st.value[0].open_interest_usd); r.lsr = num(st.value[0].lsr_account); }
  if (ok.status === "fulfilled" && ok.value.data?.[0]) r.okx_funding = num(ok.value.data[0].fundingRate);
  if (r.mid == null && r.funding == null && r.oi == null) return { ok: false };
  await store(env).marketAdd(r);
  return { ok: true, r };
}
const LAB_OWNER = "oahmed11";
function labStats(rows) {
  const s = (rs) => { if (!rs.length) return null; const up = rs.filter((r) => r.out > 0).length / rs.length;
    return { n: rs.length, acc: rs.filter((r) => (r.p > 0.5) === (r.out > 0)).length / rs.length, base: Math.max(up, 1 - up), upAll: up }; };
  const hi = rows.filter((r) => r.p >= LAB_MODEL.q80), lo = rows.filter((r) => r.p <= LAB_MODEL.q20);
  // live record of the move-size reading (only rows that have it)
  const V = LAB_MODEL.vol, vr = V ? rows.filter((r) => r.pv != null) : [];
  const vb = (rs) => rs.length ? { n: rs.length, big: rs.filter((r) => Math.abs(r.out) > 0.01).length / rs.length } : null;   // same target as training (log move)
  const vol = vr.length ? { all: vb(vr), calm: vb(vr.filter((r) => r.pv <= V.q20)), mid: vb(vr.filter((r) => r.pv > V.q20 && r.pv < V.q80)), wild: vb(vr.filter((r) => r.pv >= V.q80)) } : null;
  // live record of the expected range: how often the real move stayed inside it
  const rr = rows.filter((r) => r.rng).map((r) => ({ ...r, g: JSON.parse(r.rng) })), cov = (rs, k, o) => rs.length ? { n: rs.length, cover: rs.filter((r) => r[o] >= r.g[k] && r[o] <= r.g[k + 1]).length / rs.length } : null;
  const range = { h4: cov(rr, 0, "out"), h24: cov(rr.filter((r) => r.out24 != null), 2, "out24") };
  return { vol, range, all: s(rows), hi: hi.length ? { n: hi.length, up: hi.filter((r) => r.out > 0).length / hi.length } : null,
           lo: lo.length ? { n: lo.length, up: lo.filter((r) => r.out > 0).length / lo.length } : null };
}
// 🏁 success / failure counter: every settled forecast is counted once, nothing is left out (Omar 23/12)
// dir = up/down call; r4 / r24 = did the price end inside the expected range (lo = ended below it, hi = above it)
const cairoDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });
function labScore(rows, wait4, wait24) {
  const mk = () => ({ ok: 0, bad: 0 }), dir = mk(), r4 = { ...mk(), lo: 0, hi: 0 }, r24 = { ...mk(), lo: 0, hi: 0 }, days = new Map();
  const from = Date.now() / 1000 - 7 * 86400;
  for (const r of rows) {
    let D = null; if (r.ts + 3600 >= from) { const d = cairoDay.format((r.ts + 3600) * 1000); if (!days.has(d)) days.set(d, { d, dir: mk(), r4: mk(), r24: mk() }); D = days.get(d); }
    const hit = (k, tot, ok) => { tot[ok ? "ok" : "bad"]++; if (D) D[k][ok ? "ok" : "bad"]++; };
    if (r.out != null) hit("dir", dir, (r.p > 0.5) === (r.out > 0));
    if (!r.rng) continue;
    const g = JSON.parse(r.rng);
    if (r.out != null) { hit("r4", r4, r.out >= g[0] && r.out <= g[1]); if (r.out < g[0]) r4.lo++; if (r.out > g[1]) r4.hi++; }
    if (r.out24 != null) { hit("r24", r24, r.out24 >= g[2] && r.out24 <= g[3]); if (r.out24 < g[2]) r24.lo++; if (r.out24 > g[3]) r24.hi++; }
  }
  return { dir: { ...dir, wait: wait4 }, r4: { ...r4, wait: wait4 }, r24: { ...r24, wait: wait24 }, days: [...days.values()].sort((a, b) => b.d.localeCompare(a.d)).slice(0, 7) };
}
async function lab(env, request) {
  const body = await request.json().catch(() => ({}));
  let user; try { user = await getUser(body.accessToken); } catch (e) { return json({ ok: false, error: "login" }, 401); }
  const db = store(env), uname = user.username, owner = uname === LAB_OWNER;
  const users = await db.labUsers();
  if (!owner && !users.some((u) => u.username === uname)) return json({ ok: false, error: "denied" }, 403);
  if (owner && body.action && body.username) {
    const u = String(body.username).trim().replace(/^@/, "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40);
    if (u && u !== LAB_OWNER) await db.labUserSet(u, uname, body.action === "add");
  }
  let list = await db.labList(48);
  if (!list.length || Date.now() / 1000 - list[0].ts > 3 * 3600) { try { await db.labRun(); list = await db.labList(48); } catch (e) {} }
  const m = LAB_MODEL;
  return json({ ok: true, user: uname, owner, users: owner ? await db.labUsers() : undefined,
    model: { version: m.version, horizon: m.horizon, q20: m.q20, q80: m.q80, trainedTo: m.trainedTo, nTrain: m.nTrain, backtest: m.backtest, nFeat: m.features.length,
      vol: m.vol ? { nFeat: m.vol.features.length, q20: m.vol.q20, q80: m.vol.q80, backtest: m.vol.backtest } : undefined,
      ranges: m.ranges ? m.ranges.map((r) => ({ H: r.H, cover: r.cover, backtest: r.backtest })) : undefined },
    now: list[0] || null, recent: list, live: await db.labBoard(), market: await db.marketCount() });
}

async function snapshotCex(env) {
  const b = await cexBalances();
  if (b.ok) await store(env).addSnap(b.total, b.per);
  return b;
}

async function whales(env, ctx) {
  const cache = caches.default;
  const key = new Request("https://cache.local/whales-v4");
  const hit = await cache.match(key);
  if (hit) return hit;
  const [b, live] = await Promise.all([cexBalances(), bigMoves().then(labelMoves)]);
  const db = store(env);
  // busy wallets push a transfer off the newest page within hours, so the last 24 h come from what the recorder stored (Dec 23 2026)
  if (live.length) await db.addMoves(live);
  const all = await db.movesBetween(Date.now() - 24 * 3600000, Date.now() + 60000);
  const moves = all.slice(0, 15);
  if (b.ok) ctx.waitUntil(db.addSnap(b.total, b.per));
  const d24 = await db.snapAgo(24 * 3600000);
  const d7 = await db.snapAgo(7 * 86400000);
  const first = await db.firstSnap();
  const per = Object.entries(b.per).map(([name, bal]) => ({
    name, bal, ch24: d24 && d24.data[name] != null ? bal - d24.data[name] : null,
  })).sort((x, y) => y.bal - x.bal);
  const res = json({
    ok: b.ok, at: Date.now(), total: b.total, per,
    ch24: d24 ? b.total - d24.total : null, ch7: d7 ? b.total - d7.total : null,
    since: first ? first.ts : null, moves, n24: all.length, allLabeled: all.length <= 15 && all.every((m) => m.kind), bigMove: BIG_MOVE,
  });
  res.headers.set("cache-control", "public, max-age=300");
  if (b.ok) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// ---------- Share images, share page with preview, calendar files ----------
// (Pi Browser blocks downloads / Web Share, so the app opens these https links in the phone's browser)
const MAIN_APP = "https://cryptonexus.omar-ahmed151000.workers.dev";
const rid = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
const escH = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function imgUpload(env, request, origin) {
  const type = request.headers.get("content-type") || "";
  if (!/^image\/(jpeg|png)$/.test(type)) return json({ ok: false, error: "bad type" }, 400);
  const buf = await request.arrayBuffer();
  if (buf.byteLength < 1000 || buf.byteLength > 900000) return json({ ok: false, error: "bad size" }, 400);
  const id = rid();
  await store(env).putImg(id, buf);
  return json({ ok: true, id, img: `${origin}/api/img/${id}`, page: `${origin}/s/${id}` });
}

async function imgGet(env, id) {
  const data = await store(env).getImg(id);
  if (!data) return new Response("not found", { status: 404 });
  const b = new Uint8Array(data);
  const type = b[0] === 0x89 ? "image/png" : "image/jpeg";
  return new Response(b, { headers: { "content-type": type, "cache-control": "public, max-age=604800", ...CORS } });
}

function sharePage(id, origin, url) {
  const img = `${origin}/api/img/${id}`;
  const title = url.searchParams.get("t") || "CryptoNexus — Pi";
  const desc = url.searchParams.get("d") || "Pi price on every exchange, whale moves and news";
  const msg = (url.searchParams.get("m") || "").slice(0, 600);
  return new Response(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escH(title)}</title>
<meta property="og:title" content="${escH(title)}"><meta property="og:description" content="${escH(desc)}">
<meta property="og:image" content="${img}"><meta property="og:image:width" content="1080"><meta property="og:image:height" content="1080">
<meta property="og:url" content="${origin}/s/${id}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${img}">
<style>body{margin:0;background:#100e17;color:#e7e3ef;font-family:Tahoma,sans-serif;text-align:center;padding:16px}
img{width:100%;max-width:540px;border-radius:16px}a{display:inline-block;margin-top:14px;background:#e3a63f;color:#1a1300;padding:12px 22px;border-radius:24px;font-weight:bold;text-decoration:none}
p{color:#9a93ab;font-size:14px}</style></head><body>
<img src="${img}" alt="CryptoNexus">
<button id="sh" style="display:none;margin-top:14px;background:#2aa3e0;color:#04192a;border:0;padding:13px 26px;border-radius:24px;font-weight:bold;font-size:16px;font-family:inherit">📤 شارك الصورة · Share image</button>
<p>📥 اضغط مطوّلًا على الصورة واختار حفظ · Long-press the image to save it</p>
<a href="${MAIN_APP}">CryptoNexus ↗</a>
<p>افتحه من تطبيق Pi Browser · Open it in Pi Browser</p>
<script>
(function(){var b=document.getElementById("sh"),m=${JSON.stringify(msg).replace(/</g, "\\u003c")};
if(!navigator.share)return;b.style.display="inline-block";
b.onclick=async function(){try{var r=await fetch("${img}"),bl=await r.blob(),f=new File([bl],"cryptonexus-pi."+(bl.type.indexOf("png")>0?"png":"jpg"),{type:bl.type});
var d={files:[f],text:m};if(navigator.canShare&&!navigator.canShare(d))d={text:m+"\\n"+location.href};await navigator.share(d);}catch(e){}};})();
</script>
</body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600" } });
}

function icsFile(url) {
  const d = (url.searchParams.get("d") || "").replace(/[^0-9]/g, "").slice(0, 8);
  if (d.length !== 8) return new Response("bad date", { status: 400 });
  const clean = (t) => (t || "").replace(/[\r\n,;]/g, " ").slice(0, 200);
  const title = clean(url.searchParams.get("title") || url.searchParams.get("t")) || "Pi";
  const note = clean(url.searchParams.get("note") || url.searchParams.get("n"));
  const start = new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T00:00:00Z`);
  const end = new Date(start.getTime() + 86400000).toISOString().slice(0, 10).replace(/-/g, "");
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//CryptoNexus//PiCalendar//EN", "METHOD:PUBLISH", "BEGIN:VEVENT",
    `UID:${d}-${rid()}@cryptonexus`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
    `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${end}`, `SUMMARY:${title}`, `DESCRIPTION:${note}`,
    "BEGIN:VALARM", "TRIGGER:-P1D", "ACTION:DISPLAY", `DESCRIPTION:${title}`, "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  return new Response(ics, { headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": `attachment; filename="pi-${d}.ics"` } });
}

const mask = (u) => (u.length <= 3 ? u[0] + "**" : u.slice(0, 3) + "*".repeat(Math.min(4, u.length - 3)));

export default {
  // every 30 min: save exchange balances so 24h / 7d changes are exact
  async scheduled(event, env, ctx) {
    // lab jobs run in their own hourly invocation (:05) so they get their own subrequest budget
    // and Gate has already closed the last hourly candle
    if (event.cron === "5 * * * *") {
      ctx.waitUntil(store(env).labRun().catch(() => {}));
      ctx.waitUntil(labSnapshot(env).catch(() => {}));
      return;
    }
    ctx.waitUntil(snapshotCex(env));
    ctx.waitUntil(recordMoves(env));
    if (new Date(event.scheduledTime).getUTCMinutes() === 30) {   // away from the :05 job so they don't compete for Gate's rate limit
      ctx.waitUntil(store(env).labRetry().catch(() => {}));
      ctx.waitUntil(store(env).gateRun().catch(() => {}));
    }
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    try {
      if (url.pathname === "/api/reward" && request.method === "POST") return await reward(env, request);
      if (url.pathname === "/api/track" && request.method === "POST") return await track(env, request);
      if (url.pathname === "/api/devpay" && request.method === "POST") return await devPay(env, request);
      if (url.pathname === "/api/open" && request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        const db = store(env);
        const kind = typeof b.pi === "boolean" ? (b.pi ? "pi" : "web") + (b.fresh ? "_new" : "") : null;
        // anonymous usage counters: only known kinds, short names, a few per call
        const evs = (Array.isArray(b.e) ? b.e : []).slice(0, 12).map(String)
          .filter((n) => /^(src|srcn|lang|hour|tab|f|share|ret):[a-z0-9_.-]{1,26}$/.test(n));
        if (kind || evs.length) await db.addOpenEvents(kind, [...new Set(evs)]);   // one DO call
        return json({ ok: true });
      }
      if (url.pathname === "/api/admin" && request.method === "POST") return await admin(env, request);
      if (url.pathname === "/api/lab" && request.method === "POST") return await lab(env, request);
      // public heartbeat for monitoring only: counts and time, never the predictions themselves
      if (url.pathname === "/api/labstatus") return await edgeCached("labstatus-v2", 60, async () => { const db = store(env), [c, m, h] = await Promise.all([db.labCount(), db.marketCount(), db.labHealth()]); return json({ ok: true, ...h, n: c.n || 0, scored: c.scored || 0, last: c.last || null, model: LAB_MODEL.version, market: { n: m.n || 0, first: m.first || null, last: m.last || null } }); });
      if (url.pathname === "/api/img" && request.method === "POST") return await imgUpload(env, request, url.origin);
      if (url.pathname.startsWith("/api/img/")) return await imgGet(env, url.pathname.slice(9).replace(/[^a-z0-9]/g, ""));
      if (url.pathname === "/api/ics") return icsFile(url);
      if (url.pathname === "/api/events") {
        const r = await env.ASSETS.fetch(new Request(new URL("/events.json", url)));
        return new Response(r.body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600", ...CORS } });
      }
      if (url.pathname === "/api/whales") return await whales(env, ctx);
      if (url.pathname === "/api/weekly") return await edgeCached("weekly-v1", 300, () => weekly(env));   // moves change only with the 30-min cron
      if (url.pathname === "/api/wallet") return await walletInfo(url);
      if (url.pathname === "/api/check") return await checkAddr(url);
      if (url.pathname === "/api/tx") return await trackTx(url);
      if (url.pathname === "/api/fxhist") {
        const cur = (url.searchParams.get("cur") || "").toLowerCase(), days = +url.searchParams.get("days");
        return await edgeCached(`fxhist-v1-${cur}-${days}`, 21600, () => fxHist(cur, days));
      }
      if (url.pathname === "/api/price") return await livePrice();
      if (url.pathname === "/api/gates") return await edgeCached("gates-v2", 300, () => gates(env));
      if (url.pathname === "/api/pichart") { const dd = +url.searchParams.get("days"); return await edgeCached(`pichart-v1-${[1, 7, 30, 365].includes(dd) ? dd : 0}`, 300, () => piChart(dd)); }
      if (url.pathname === "/api/tickers") return await liveTickers(url);
      if (url.pathname === "/api/books") return await books(url);
      if (url.pathname === "/api/newsdiag") return await newsDiag();
      if (url.pathname === "/api/news") return await news(ctx, url.searchParams.get("lang") || "ar", url.searchParams.get("topic"), url.searchParams.has("debug"));
      if (url.pathname === "/api/leaderboard") return await edgeCached("leaderboard-v1", 60, async () => {
        const rows = await store(env).leaderboard("main");
        return json({ ok: true, rows: rows.map((r) => ({ name: mask(r.username), days: r.days })) });
      });
      if (url.pathname === "/api/stats") {
        const n = await chainCount(env);
        return json({ ok: n !== null, unique_wallets: n, needed: 5, remaining: Math.max(0, 5 - (n || 0)) });
      }
      if (url.pathname === "/api/health") return json({ ok: true, hasKey: !!env.PI_API_KEY, hasSeed: !!env.WALLET_SEED, hasMainKey: !!env.PI_API_KEY_MAIN });
      if (url.pathname.startsWith("/api/")) return json({ ok: false, error: "not found" }, 404);
      if (url.pathname.startsWith("/s/")) return sharePage(url.pathname.slice(3).replace(/[^a-z0-9]/g, ""), url.origin, url);
    } catch (e) {
      return json({ ok: false, error: String(e.message || e) }, 500);
    }
    return env.ASSETS.fetch(request);
  },
};
