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

def okx(inst, stop=0):
    rows, after = {}, None
    for _ in range(400):
        u = f"https://www.okx.com/api/v5/market/history-candles?instId={inst}&bar=1H&limit=100" + (f"&after={after}" if after else "")
        d = get(u).get("data", [])
        if not d: break
        for k in d:   # [ts ms, o, h, l, c, vol, volCcy, volCcyQuote, confirm]
            ts = int(k[0]) // 1000
            rows[ts] = (ts, float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5]), float(k[7]))
        after = d[-1][0]
        if int(after) // 1000 < stop: break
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

def merge(name, header, rows):
    """futures history is short on the exchanges, so keep what earlier runs saved and add the new rows"""
    old = {}
    path = f"data/{name}"
    if os.path.exists(path):
        with open(path) as f:
            r = csv.reader(f); next(r, None)
            for row in r:
                if row: old[int(row[0])] = row
    for row in rows: old[int(row[0])] = row
    os.makedirs("data", exist_ok=True)
    with open(path, "w", newline="") as f:
        w = csv.writer(f); w.writerow(header); w.writerows(old[k] for k in sorted(old))
    print(name, len(old), "rows (", len(rows), "fetched now )")

def gate_funding():
    # funding settles every few hours; [{t, r}]
    rows, to = {}, int(time.time())
    for _ in range(50):
        d = get(f"https://api.gateio.ws/api/v4/futures/usdt/funding_rate?contract=PI_USDT&limit=1000&to={to}")
        if not d: break
        for x in d: rows[int(x["t"])] = (int(x["t"]), float(x["r"]))
        new_to = min(int(x["t"]) for x in d) - 1
        if new_to >= to or len(d) < 2: break
        to = new_to; time.sleep(0.25)
    return [rows[k] for k in sorted(rows)]

def gate_stats(start):
    # hourly open interest, long/short account ratio, taker volumes, liquidations
    keys = ["open_interest", "open_interest_usd", "lsr_account", "lsr_taker", "long_taker_size", "short_taker_size", "long_liq_size", "short_liq_size", "mark_price"]
    rows, t, now = {}, start, int(time.time())
    while t < now:
        try:
            d = get(f"https://api.gateio.ws/api/v4/futures/usdt/contract_stats?contract=PI_USDT&interval=1h&from={t}&limit=100")
        except Exception:
            d = []
        if d:
            for x in d: rows[int(x["time"])] = [int(x["time"])] + [x.get(k) for k in keys]
            t = max(int(x["time"]) for x in d) + 3600
        else:
            t += 100 * 3600
        time.sleep(0.2)
    return ["ts"] + keys, [rows[k] for k in sorted(rows)]

def okx_funding():
    rows, after = {}, None
    for _ in range(100):
        u = "https://www.okx.com/api/v5/public/funding-rate-history?instId=PI-USDT-SWAP&limit=100" + (f"&after={after}" if after else "")
        d = get(u).get("data", [])
        if not d: break
        for x in d:
            ts = int(x["fundingTime"]) // 1000
            rows[ts] = (ts, float(x["realizedRate"] or x["fundingRate"]))
        after = d[-1]["fundingTime"]; time.sleep(0.15)
    return [rows[k] for k in sorted(rows)]

START = 1740000000  # 2025-02-19, just before Pi listed (2025-02-20)
for name, fn in [("pi_1h_mexc.csv", lambda: mexc("PIUSDT", START)), ("btc_1h_mexc.csv", lambda: mexc("BTCUSDT", START)),
                 ("pi_1h_okx.csv", lambda: okx("PI-USDT")), ("btc_1h_okx.csv", lambda: okx("BTC-USDT")), ("pi_1h_gate.csv", lambda: gate("PI_USDT", START)),
                 ("btc_1h_gate.csv", lambda: gate("BTC_USDT", START))]:
    try:
        save(name, fn())
    except Exception as e:
        print(name, "failed:", e)

# other large coins over the same period: lets the lab test "pooled" training (learn short-term patterns from many coins, apply to Pi)
for sym in ["ETH", "SOL", "XRP", "DOGE", "ADA", "TRX", "TON", "SUI", "LINK", "AVAX", "BNB", "LTC"]:
    try:
        save(f"alt_{sym.lower()}_1h_okx.csv", okx(f"{sym}-USDT", START))
    except Exception as e:
        print(sym, "failed:", e)

def fear_greed():
    # crypto Fear & Greed index (alternative.me), daily since 2018; ts = start of the UTC day it describes
    d = get("https://api.alternative.me/fng/?limit=0&format=json").get("data", [])
    return [(int(x["timestamp"]), int(x["value"])) for x in d]

for name, fn in [("fear_greed.csv", lambda: (["ts", "value"], fear_greed())), ("pi_funding_gate.csv", lambda: (["ts", "rate"], gate_funding())), ("pi_stats_gate.csv", lambda: gate_stats(START)),
                 ("pi_funding_okx.csv", lambda: (["ts", "rate"], okx_funding()))]:
    try:
        header, rows = fn()
        merge(name, header, rows)
    except Exception as e:
        print(name, "failed:", e)
