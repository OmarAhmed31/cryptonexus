"""Collect Pi/USDT and BTC/USDT hourly candles since listing (Gate public API; OKX as a cross-check when reachable).
Writes data/pi_1h_gate.csv, data/btc_1h_gate.csv, data/pi_1h_okx.csv into the current folder."""
import csv, json, os, time, urllib.request

def get(url):
    req = urllib.request.Request(url, headers={"user-agent": "CryptoNexus-research/1.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())

def gate(pair, start):
    rows = {}
    now = int(time.time())
    t = max(start, now - 9990 * 3600)   # Gate keeps the last 10000 points only
    while t < now:
        end = min(t + 999 * 3600, now)
        d = get(f"https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair={pair}&interval=1h&from={t}&to={end}")
        for k in d:   # [ts, quote_vol, close, high, low, open, base_vol, closed]
            rows[int(k[0])] = (int(k[0]), float(k[5]), float(k[3]), float(k[4]), float(k[2]), float(k[6]), float(k[1]))
        t = end + 3600
        time.sleep(0.25)
    return [rows[k] for k in sorted(rows)]

def okx(inst):
    rows, after = {}, None
    for _ in range(400):
        u = f"https://www.okx.com/api/v5/market/history-candles?instId={inst}&bar=1H&limit=100" + (f"&after={after}" if after else "")
        d = get(u).get("data", [])
        if not d: break
        for k in d:   # [ts ms, o, h, l, c, vol, volCcy, volCcyQuote, confirm]
            ts = int(k[0]) // 1000
            rows[ts] = (ts, float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5]), float(k[7]))
        after = d[-1][0]
        time.sleep(0.15)
    return [rows[k] for k in sorted(rows)]

def mexc(sym, start):
    rows, t = {}, start * 1000
    now = int(time.time()) * 1000
    while t < now:
        end = min(t + 999 * 3600 * 1000, now)
        d = get(f"https://api.mexc.com/api/v3/klines?symbol={sym}&interval=60m&startTime={t}&endTime={end}&limit=1000")
        for k in d:   # [openTime ms, o, h, l, c, vol, closeTime, quoteVol]
            ts = int(k[0]) // 1000
            rows[ts] = (ts, float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5]), float(k[7]))
        t = end + 3600 * 1000
        time.sleep(0.2)
    return [rows[k] for k in sorted(rows)]

def save(name, rows):
    os.makedirs("data", exist_ok=True)
    with open(f"data/{name}", "w", newline="") as f:
        w = csv.writer(f); w.writerow(["ts", "open", "high", "low", "close", "vol_base", "vol_quote"]); w.writerows(rows)
    print(name, len(rows), "rows", rows[0][0] if rows else None, rows[-1][0] if rows else None)

START = 1740000000  # 2025-02-19, just before Pi listed (2025-02-20)
for name, fn in [("pi_1h_mexc.csv", lambda: mexc("PIUSDT", START)), ("btc_1h_mexc.csv", lambda: mexc("BTCUSDT", START)),
                 ("pi_1h_okx.csv", lambda: okx("PI-USDT")), ("btc_1h_okx.csv", lambda: okx("BTC-USDT")), ("pi_1h_gate.csv", lambda: gate("PI_USDT", START)),
                 ("btc_1h_gate.csv", lambda: gate("BTC_USDT", START))]:
    try:
        save(name, fn())
    except Exception as e:
        print(name, "failed:", e)
