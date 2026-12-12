# CryptoNexus — project notes (read first)

Owner: Omar (speaks Egyptian Arabic — every message to him must be in Egyptian Arabic, never English).
Goal: a useful, daily-use Pi Network app linked to the .pi domain **cryptonexus.pi** (claim deadline **2026-12-19**),
then grow real users and, later, income.

## Live URLs
- Main app (Pi **Mainnet** app "CryptoNexus"): https://cryptonexus.omar-ahmed151000.workers.dev  ← repo root (`index.html`, `privacy.html`, `terms.html`, `validation-key.txt`)
- Backend + test page (Pi **Testnet** app "Cryptonexus"): https://cryptonexus-test.omar-ahmed151000.workers.dev ← `testnet/` (Cloudflare Worker `cryptonexus-test`, Path `/testnet`)
- Admin dashboard (only Pi user `oahmed11`): `/admin.html` on the test worker
- Both Cloudflare projects auto-deploy on every push to `main`.

## Domain claim conditions (Pi .pi Domains app)
1. App setup checklist complete — the Mainnet app wallet must be approved. Pi requires the paired **Testnet** app to make App-to-User payments to **5 unique wallets** first (public counter: `GET /api/stats` on the test worker).
2. At least **5 unique KYC'd Pioneers** engage with the Mainnet app (sign-in counts; tracked in admin `main.total`, Pi counts KYC'd only).
3. Utility + compliance (no trading recommendations, privacy/terms pages present).

## Architecture
- `index.html` (main): single file, no build. 8 languages (ar, en, vi, id, fil, ko, zh, hi) via the `T` dictionary — every visible string must exist in ALL 8. Auto language from the phone, RTL for Arabic. Local currencies (`CUR`). Data: CoinGecko public API (Pi price, tickers, market_chart, markets). Layout: bottom tab bar — Home (summaries), Markets, Wallet, News (All/Pi chips, 10 at a time), More (leaderboard, language, currency, links). Eye-comfort theme: soft dark colors, no pure white. Features: Pi price, price chart (1d/7d/30d/1y), My wallet (localStorage `cn_amt`) + daily history (`cn_hist_<cur>`), since-last-visit (`cn_last`), exchanges with highest/lowest, converter, market top/gainers/losers, news, streak, leaderboard. Auto Pi sign-in on open, then `POST /api/track` to the backend.
- `testnet/src/index.js` (backend worker): SQLite Durable Object `Stats` (users, daily, rewards). Routes: `/api/reward` (one-time 0.01 Test-Pi A2U per uid), `/api/track`, `/api/admin` (Pi token must belong to `oahmed11`), `/api/stats`, `/api/news?lang=<8 langs>&topic=all|pi` (Bing News RSS per language — one search per keyword, native language first, English only if <3; Google News and ar.cointelegraph are blocked from Workers; headlines+links only; fast indexOf parser because the free plan allows ~10ms CPU; cached 20 min — bump the cache key `news-vN` after changing news code), `/api/newsdiag` (tests each candidate source), `/api/leaderboard` (masked names), `/api/health`, `/api/tx?q=<hash|G-address>` (transfer tracker).
- Secrets (Cloudflare only, never in code or chat): `PI_API_KEY`, `WALLET_SEED` (Testnet app wallet). The Mainnet wallet key is Omar's only — never ask for it.

## Rules
- Push fixes straight to `main` (Omar's standing approval for CryptoNexus) — but NEW features only after Omar approves the idea in chat.
- Never break sign-in, tracking, the test reward, or the validation-key files.
- Before every push: `node --check` the worker (as ES module) and the extracted `<script>` blocks; headless test of `index.html` in several languages with no page errors.
- No trading recommendations anywhere (prices and information only).
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Privacy policy rule (Omar 8/12)
- privacy.html must always match what the app really collects/stores. Any new feature that collects or stores anything → update privacy.html (Arabic + English) in the same commit. Pi reviews these URLs; a mismatch can get the app rejected or removed.

## Accuracy rules (from the Dec 5 2026 pre-launch review — Omar: these mistakes must never happen again)
1. **Every number or date shown to users needs a source that is about the right YEAR.** Open the source and check its date. (Mistake: a "December unlock 170M" figure came from a 2025 article and was shown as December 2026.) If no reliable source exists, show no number — say it's an estimate or leave it out.
2. **Calendar (`testnet/public/events.json`):** every `src` must be opened and must state the fact. Pi publishes no official unlock schedule; never invent amounts. Re-check upcoming events weekly; remove past or changed ones.
3. **News:** after any change, fetch `/api/news?lang=ar&topic=all` and `topic=pi` live and read the titles. No film/entertainment stories ("كريبتو" is also a film), no items older than 10 days (Pi: 21), Pi topic must really be about Pi (not "Network International").
4. **Whale moves:** never call a move a "withdrawal to hold" without checking where it went. Each move is labeled by the receiving wallet's behaviour (trader between exchanges / holder / moved on / personal / unlabeled service). Before adding any wallet to the exchange list, verify it on chain — don't guess. The 💡 tip under the 24h net flow follows the labeled moves (`whMeaning()`): mostly trader → "went to traders, not holding"; mostly hold → "withdrawing to hold"; otherwise a neutral line (fixed Dec 8: it used to say "withdrawing to hold" on every outflow).
5. **Prices:** Pi price always with 5 decimals (`pxD`); small coins use `autoD` (never show $0). Highest/lowest exchange only among exchanges with ≥5% of the top volume; skip exchanges whose last trade is >1h old. The 5% is measured against the top volume of the WHOLE shown list (CoinGecko-filled exchanges included), then live exchanges are preferred (fixed Dec 8: MEXC marked 'low volume' was being picked as lowest when OKX came from CoinGecko).
6. **Arabic display:** a number next to a unit/currency inside a sentence must be isolated (`<bdi>` for the number, unit outside) so it reads "5.44 جنيه", never "جنيه 5.44". Check the Arabic screenshot after any UI change.
8. **Prices must be live and consistent:** the main price comes from `/api/price` (OKX → Gate → Bitget, every 15 s) and the exchange list from `/api/tickers` (each exchange's own API). CoinGecko ticker prices lag by minutes to hours — only use one to fill an exchange we can't read, and only if it traded in the last 10 min and is within 1.5% of the live prices. OKX (429) and Bitget (403) refuse our server — don't try to get around that.
7. **Before telling Omar something is fixed:** verify it live (endpoint or screenshot), not only locally. Re-check every number two or three times — he advertises and trades on them.

## Ideas log
Status: ✅ done · 🟡 proposed (waiting for Omar) · ⏸️ postponed by Omar · ❌ rejected. Never re-propose ✅, ❌ or ⏸️ items.

**Omar's direction (Dec 6 2026):** we are still building the base. New ideas must add real value for the user (useful information or a tool that solves a real Pi problem), not engagement games, growth tricks or marketing. Ideas 26–27 postponed for that reason.

| # | Idea | Status |
|---|------|--------|
| 1 | Pi price on all exchanges + converter + market | ✅ |
| 2 | My wallet value in local currency | ✅ |
| 3 | Highest/lowest exchange price + gap | ✅ |
| 4 | Since last visit banner | ✅ |
| 5 | Pi price chart (day/week/month/year) | ✅ |
| 6 | Wallet value history (daily, local) | ✅ |
| 7 | Crypto news (ar/en) | ✅ |
| 8 | Daily streak + most-active leaderboard | ✅ |
| 9 | 8 languages + local currencies | ✅ |
| 10 | Admin dashboard (users, active, daily) | ✅ |
| 11 | Pi Ad Network (income) — needs real users first | 🟡 |
| 12 | Paid price alert in Pi (A2U/U2A) | 🟡 |
| 13 | Tabbed layout + eye-comfort theme + news per language | ✅ |
| 14 | 🐋 Whale moves: Pi on known exchange wallets (Pi Mainnet Horizon `api.mainnet.minepi.com`), 24h/7d net flow from 30-min cron snapshots in the Durable Object, big transfers ≥100k Pi (exchange↔exchange skipped). Exchange addresses from piscan.in/cex — known wallets only (OKX keeps most Pi elsewhere). `/api/whales`, cached 5 min | ✅ |
| 17 | 📸 Share card: canvas image (Pi price, 24h, local price, whales total, optional wallet value) + share/copy/save, 8 languages | ✅ |
| 15 | Real P2P street price of Pi in local currency (user reports) — Omar: not useful, street price follows exchanges | ❌ |
| 16 | 📅 Pi calendar: `testnet/public/events.json` (served via `/api/events` with CORS) — News tab + next 2 on Home, countdown, .ics 'add to phone calendar' with 1-day alarm. Every event needs a source URL; unlock numbers are labeled as estimates (Pi publishes no official unlock schedule). Daily job should keep events.json current (remove past, add newly announced dates with sources) | ✅ |
| 18 | Whale move labels: receiving wallet's behaviour (trader between exchanges / holder / moved on / personal / unlabeled service) | ✅ |
| 19 | Smoothness: instant open from saved data, gentle first-open welcome, ? explanations, loading placeholders + retry, tappable home cards | ✅ |
| 20 | 🔍 My real balance & unlocks: public G-address (paste or from Pi sign-in `wallet_address`) → `/api/wallet` reads balance + claimable balances (lockups) from Mainnet, unlock dates + countdown; address never stored on the server | ✅ |
| 21 | ☀️ Today in brief: 3–4 lines on Home built only from live numbers (price, whales 24h, next calendar date, next personal unlock) | ✅ |
| 22 | 📊 Weekly whale report: every big move stored in the DO `moves` table (cron every 30 min) → `/api/weekly` (last 7 days vs the 7 before, top 5, exchange balance change) + share image | ✅ |
| 23 | "Profit after fees" next to the exchange price gap — Omar: not needed | ❌ |
| 24 | 🛡️ Check before you send: paste a G/M address → checksum check (typos), Mainnet existence, known exchange (shared G needs Memo / personal M address), service with many muxed IDs, scam signs (new + many senders + drains fast) from on-chain history | ✅ |
| 25 | Layout: Home = glance (price hero, today in brief, 4 quick tiles, wallet, whales, exchanges, news); new Tools tab (check address, calendar, converter); Market split into Pi price / Whales / Coins; settings behind header gear; line icons instead of emoji in the nav | ✅ |
| 26 | 🎯 Daily Pi guess: each day tap "up" or "down" for tomorrow's Pi price (no prizes, points only); next day shows if you were right, guess streak + accuracy, weekly top guessers on the leaderboard. Shown as a game, never as advice | ⏸️ |
| 27 | 📢 Telegram daily channel bot: one Telegram channel per language posts every morning the share-card image (Pi price, 24h, whales, next calendar date) + link to the app; Omar creates the bot with @BotFather and puts its token in Cloudflare himself | ⏸️ |
| 28 | 🚦 Exchange gate status: for each exchange, are Pi deposits / withdrawals open right now, plus withdrawal fee and minimum (from each exchange's public API, e.g. Gate `/spot/currencies/PI`, Bitget public coins; exchanges whose API needs a key are shown as "unknown", never guessed). Solves Pi sent to an exchange with deposits paused | 🟡 |
| 29 | 📦 Where is my transfer? (Omar approved 7/12, asked for a clean, uncluttered layout): built INSIDE the existing check card as two parts "Before you send" (address check) / "After you send" — no new card or home tile. Paste a tx hash → arrived / failed / not found, amount, from, to (exchange name), memo or M address, time; a transfer to a known exchange wallet without memo or M address gets a "contact support with this ID" warning. Paste a G-address → its last 5 Pi transfers, tap one for details. `/api/tx?q=` (Pi Mainnet Horizon; tx cached 1 day, address 60 s; nothing stored) | ✅ |
| 30 | 📏 "How much do I really get if I sell X Pi?": on the exchange list, type an amount → for each exchange with a public order book (Gate, MEXC, …; ones we can't read shown as unknown) the average fill price, total in USD + local currency and price impact %, from the live book at that second. Solves "the price says 0.048 but I got less" for big holders; information only, no advice. Built Dec 8 (Omar approved): inside the exchanges card (Market → Pi price), `GET /api/books` (worker reads Gate/MEXC/LBank/XT/DigiFinex/OKX bids — OKX books answer our server even though its ticker sometimes 429s; Bitget 403 → listed in `fail`, shown as unreadable; cached 10 s), the page walks only bids within 10% of the best bid; amounts beyond that are flagged with what was counted, never extrapolated | ✅ |
| 31 | 📶 Lite mode for slow networks: a tiny text-only page (< 30 KB, no chart/images, loads on 2G) with Pi price in local currency, 24h change, whales 24h, next calendar date and your saved wallet value; auto-offered when the phone reports a slow connection (`navigator.connection`) and switchable in settings. For Pi users in Africa/Asia on weak data. Built Dec 8 as Omar asked — **in code only, no tab/page/setting**: `LITE` turns on with 2G/data saver or when `/api/price` keeps taking > 4 s; then charts, weekly, leaderboard load 12 s later, the 100-coin list only when Coins is opened, and refresh intervals stretch (price 60 s, exchanges 5 min, whales 15 min). Turns off by itself when the network is fast again | ✅ |
| 32 | 🧾 My Pi sales log: after selling, the user logs amount, price and exchange (or taps "use the live price") → total sold, average sell price in USD + local currency, best/worst sale, and how today's live price compares with their average. Stored on the phone only (like `cn_amt`), nothing on the server. Answers "how much did I really get from my Pi so far?" | 🟡 |
| 33 | 🚨 Reported scam addresses: inside "Check before you send", a user who was scammed can report the receiving G-address with the tx hash; the server checks on chain that the tx really went from the reporter's signed-in wallet to that address, and only after ≥3 different verified reporters the check shows "reported by N Pioneers" (never a name, never a guess). Protects new Pi users in Asia/Africa from repeat scammers. Needs a privacy.html update (stores reported address + tx hash, not who reported) | 🟡 |

## 🔮 Private prediction lab (Dec 7 2026)
- Page: inside the main app (Tools / More → 🔮, shown only after Pi sign-in for allowed users). Omar (8/12): don't send him test-worker links any more; the old lab.html/admin.html still work but are not used. The backend worker keeps its name `cryptonexus-test` on purpose (it holds the secrets, the DO data and the Pi validation) — it is the real Mainnet backend.
- Visitor counts (Dec 8 2026, Omar approved): `POST /api/open` stores anonymous per-day counts only (DO tables `opens`, `evs`): Pi Browser vs normal browser opens, new vs returning, source (`?src=` on ad links, else fbclid/referrer), language, Cairo hour, pages/features tapped (once per session), shares, return rate (devices first seen after counting started: returned another day / after 7+ days). No retroactive data exists. Pi gives apps no KYC status (/me returns uid, scopes, username only).
- Admin board: also inside the main app (More → 📊), via `POST /api/admin`. Owner = ADMINS (`oahmed11`) can add/remove viewers on the board itself (DO table `adm_users`); viewers see the same numbers but cannot manage the list. `POST /api/lab` checks the Pi username: `oahmed11` (owner) + usernames he adds on the page (DO table `lab_users`). Everyone else gets "denied"; the HTML itself holds no data.
- Model: logistic regression, 31 features (Pi returns/volatility/RSI/MA distance/volume z-score, BTC returns/volatility, hour/day), target = Pi up or down over the next 4 h. File `testnet/src/model4h.json` (imported by the worker). Features are computed in the worker (`labFeatures`) exactly like `tools/lab/feat.py` (checked: same probability to 6 decimals; Gate vs OKX candles give the same signal 99%).
- Research (Dec 7, walk-forward, monthly retrain, purged 4 h, test 2025-08 → 2026-12): 4 h accuracy 55.1% vs 52.0% always-majority baseline, both halves above baseline (55.3/51.3, 55.0/52.8), non-overlapping samples agree. 24 h and 1 week did NOT beat the baseline in the recent half → not shown. 1 h/2 h beat it slightly with tiny moves. Average 4 h move after "clear up" (+0.03%) is below fees → it's a timing aid ("clear down" = don't buy now), not a trading system.
- Live: a separate hourly cron at minute :05 (`5 * * * *`, own subrequest budget, after Gate closes the candle) stores one prediction per hour (`lab_preds`) and scores it when its 4 h pass; the page shows live accuracy vs baseline.
- Data: GitHub Action `pi-data` writes OKX/Gate/MEXC hourly candles to branch `data-pi` every 6 h. Retrain: `LAB_DATA=<dir>/ python tools/lab/train.py testnet/src/model4h.json` (walk-forward + final fit). Retrain daily in the daily job (see rule below).
- Going public (Omar 9/12: free feature in the main app, never sold) only when ALL hold: (1) ≥30 days of live predictions (~180 independent 4h windows); (2) live accuracy beats the naive guess in both halves of that period; (3) the 'clear down' bucket rises clearly less often than average live (backtest ~43% vs ~48%); (4) walk-forward edge positive in at least 2 of the last 3 months. Even then it is shown as information (chance Pi rises, measured accuracy, 'not a buy/sell signal'), with its live record visible — no buy/sell wording.
- Ideas to make it stronger (not done yet): add Pi-only data once enough history exists (exchange inflow/outflow from `cexsnap`/`moves` since Dec 5, unlock amounts).
- Market data being recorded (since Dec 8 2026, Omar approved): every hour the worker cron (`labSnapshot`) stores in DO table `lab_market`: Gate spot order book (mid, spread, USDT resting within 1/2/5% on each side, `span` = % the 100-level book reaches, so 5% may be partial), Gate futures funding rate + mark, open interest USD + long/short account ratio (`contract_stats`), OKX funding (when OKX answers; no bypass). Count via `/api/labstatus` → `market`. Order book has no history anywhere → it can only be tested after weeks of recording.
- Futures history backfill: `pi-data` Action also writes `pi_funding_gate.csv`, `pi_stats_gate.csv` (hourly OI, long/short ratio, taker volumes, liquidations) and `pi_funding_okx.csv` to `data-pi`, merging with earlier runs so short exchange histories keep growing. Test them in walk-forward as extra features (same both-halves rule) when they cover enough months.
- Daily retrain fixed (Omar 7/12): retrain every day; push only if both halves beat their always-majority baseline and overall accuracy drops ≤0.3 pt vs the current model.

### Experiment log (never retry a rejected one with the same setup)
| Date | Experiment | Walk-forward 4 h acc (all / h1 / h2 / non-overlap) vs baseline | Result |
|---|---|---|---|
| 2026-12-07 | Baseline logistic regression (31 features, C=0.05) | 55.11 / 55.26 / 54.96 / 55.12 vs 52.00 / 51.25 / 52.75 / 52.11 | ✅ current model |
| 2026-12-07 | HistGradientBoosting, same features, strong regularisation (depth 2, lr 0.03, 150 iters, min leaf 400, L2 5) and (depth 3, lr 0.02, 300 iters, min leaf 800, L2 10, 50% features) | A: 55.20 / 55.48 / 54.93 / 54.92 · B: 55.15 / 55.39 / 54.91 / 54.51 | ❌ not better in the recent half, worse on non-overlapping samples |
| 2026-12-08 | + Gate funding features (last rate, 24h mean, z-score vs 30d, 24h change; all combos) | best: 55.15 / 55.40 / 54.90 / 55.50 vs 51.99 / 51.30 / 52.69 / 52.40 | ❌ no gain, recent half lower (big sample → don't retry) |
| 2026-12-08 | + futures positioning (OI change, long/short ratio, taker imbalance, liquidations), Gate data only since 2026-06-14 → train from then, test 2026-09→12 | all variants 50.3–51.3 vs 52.7 (base trained on same short window 50.8; base on full history 52.9) | ⏸ undecided: too little history; retry when ≥12 months of OI data |
| 2026-12-08 | Training window 180/365 days, recency half-life 90/180 days, C 0.01/0.2 | 54.0–55.2 overall; none better in both halves; since Sep-2026 51.9–53.2 vs 52.7 | ❌ |
| 2026-12-08 | Monthly check of the current model (walk-forward) | edge by month: +2.4 +8.2 −3.5 +2.6 +4.0 +4.3 −0.3 +6.3 +6.0 +3.5 −1.8 +5.5 +1.2 (Aug-25→Aug-26), then −0.3 +0.8 −1.8 (Sep–Nov 26), Dec-26 +4.2 so far. Since Sep-2026: 52.93 vs 52.68 | ⚠️ edge faded Sep–Nov 2026; keep tracking live, don't sell/advertise it |
| 2026-12-08 | Daily retrain (data to 2026-12-08 03:00 UTC) | 55.13 / 55.18 / 55.08 vs 52.00 / 51.30 / 52.70 | ✅ installed (both halves above baseline, overall ≥ current 55.11) |
| 2026-12-08 | + Gate perp funding rate (last rate, 24 h mean, z-score vs 30 d), same walk-forward on the same rows | 54.97 / 55.04 / 54.91 / 54.55 vs base model 55.12 / 55.29 / 54.94 / 55.23 | ❌ worse in both halves and on non-overlapping samples |
| 2026-12-12 | Daily retrain (data to 2026-12-12 07:00 UTC) | 55.08 / 55.29 / 54.87 vs 51.90 / 51.37 / 52.43 (since Sep-2026: 52.77 vs 52.16) | ✅ installed (both halves above baseline, overall −0.05 pt vs 55.13 ≤ 0.3) |
| 2026-12-12 | + BTC market regime: BTC distance to 30 d MA & drawdown from 30 d high (A), BTC 7 d vol & vol ratio (B), Pi–BTC 7 d correlation (C), bull flag × Pi 24 h return (D), all of A–C (E); same rows, same walk-forward | A 54.89/54.92/54.87/nonov 54.97 · B 54.49/54.48/54.50/54.30 · C 54.78/54.72/54.85/54.93 · D 54.70/55.10/54.30/54.77 · E 54.33/53.75/54.92/54.23 vs base 55.08/55.29/54.87/55.10 (A, E slightly better since Sep-26: 53.18/53.26 vs 52.77) | ❌ none better in both halves; don't retry these BTC-regime features |
| 2026-12-12 | Live record check (replayed with the model version in use each hour; matches the 117 scored live predictions Dec 7→12) | 50.8% vs 56.8% always-"up" (n=118; non-overlapping n=30: 50.0 vs 60.0) | ⚠️ below the naive guess so far — tiny sample, Pi rose 13% in a day; keep the lab private |
| 2026-12-12 | Skills review (signal-classification, feature-engineering, walk-forward, backtest-expert, volatility-modeling). Direction: drop neutral zone in training (|r4|<0.2%, <0.5%, <0.25·vol, <0.5·vol) | 54.64–54.73 vs base 55.08 (all), recent half lower in every variant | ❌ |
| 2026-12-12 | Short rolling train windows 30/60/90 days (skill's crypto default) | 51.25–51.90 vs 51.90 baseline (no edge at all) | ❌ clear loser — Pi needs the long history |
| 2026-12-12 | New features: Parkinson/Garman-Klass vol, vol percentile, close position, skew, momentum acceleration, volume ratio, OBV slope, vz×direction, and all together | 54.73–55.14 vs 55.08; best (all new) H1 55.60 but H2 54.68 < 54.87 | ❌ none better in both halves |
| 2026-12-12 | NEW TARGET: size of the move, not direction. P(|r4|>1%), P(r4<−1%), P(|r4|>2%), P(r4<−2%) | AUC 0.703 / 0.639 / 0.742 / 0.713, stable in both halves and since Sep-26 (0.676/0.623/0.716/0.703). |r4|>1%: lowest fifth of forecasts 12.6% vs highest 58.1% (base 33.4%). r4<−2%: 1.7% vs 15.9% | ✅ strong & stable — direction AUC is only 0.557 |
| 2026-12-12 | Small volatility model for P(|r4|>1%): log vol24, vol168, Garman-Klass 24h, EWMA vol, vol4 | AUC 0.714 (H1 0.732, H2 0.685, since Sep 0.679) vs vol24 alone 0.706 (0.728/0.675/0.668); quintiles 12.0→59.1% | ✅ candidate for a "calm / normal / big move expected" reading (needs Omar's OK) |
