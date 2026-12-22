"""Hourly Pi flows in/out of the known exchange wallets, rebuilt from Pi Mainnet history (public Horizon API).
Horizon keeps everything since 2020, so this gives the lab the whole history since the listing (Feb 2025).
usage: fetch_flows.py <NAME> <address,address> <out.csv>   (time budget in env BUDGET_MIN)
Newest days first: if the time budget ends, the most recent history is complete and `done_from` says from when."""
import sys, os, json, time, urllib.request, urllib.error, threading, csv, datetime as dt
from concurrent.futures import ThreadPoolExecutor
API = 'https://api.mainnet.minepi.com'
CEX = {'GBC6NRTTQLRCABQHIR5J4R4YDJWFWRAO4ZRQIM2SVI5GSIZ2HZ42RINW','GDFNWH6ZFJVHJDLBMNOUT35X4EEKQVJAO3ZDL4NL7VQJLC4PJOQFWJ75','GALYJFJ5SVD45FBWN2GT4IW67SEZ3IBOFSBSPUFCWV427NBNLG3PXEQU',
       'GAAVOAX7XLFJAKRMSWMJQJHJCELV6BSGK2XKPCOPMXCIVITER7NZBCPJ','GDIRB4VB4PRARM27S6W3J5MCJGDUPRHCUQVBQZ4NADRGAQEUZNMRZNFL','GD5HGPHVL73EBDUD2Z4K2VDRLUBC4FFN7GOBLKPK6OPPXH6TED4TRK73',
       'GATOC5LCD5PVVG4IDCRRURWJMN3R7RLEUJMGAYMA5DGIJP2D46HAXCMA','GD24QVE4R42E4XRDF6T5IN6UAQLD2WN7OQGUC2FBHFUUZM7GLE4KG6YA','GC3DIWN4SWWQIZK6NV6CIC7PQJ2PAV4H7MI5ALRDX5CO2YD7FCKWBW3Y'}
name, addrs, out = sys.argv[1], sys.argv[2].split(','), sys.argv[3]
T0, BUDGET = time.time(), float(os.environ.get('BUDGET_MIN', '300')) * 60
pages = [0]
def get(u):
    for k in range(8):
        try:
            r = urllib.request.urlopen(urllib.request.Request(u, headers={'user-agent': 'CryptoNexus-research/1.0'}), timeout=40)
            pages[0] += 1; return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code in (400, 404): raise
            time.sleep(min(60, (5 if e.code == 429 else 1) * 2 ** k))   # rate limited -> slow down, never go around it
        except Exception: time.sleep(min(60, 2 ** k))
    raise RuntimeError('gave up ' + u)
sec = lambda s: int(dt.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp())
def ledger_at(t):
    lo, hi = 2, get(API + '/')['history_latest_ledger']
    while lo < hi:
        m = (lo + hi) // 2
        if sec(get(f'{API}/ledgers/{m}')['closed_at']) < t: lo = m + 1
        else: hi = m
    return lo
first, last = ledger_at(1740009600), get(API + '/')['history_latest_ledger']   # 2025-02-20
STEP = 13500   # ~ one day of ledgers
chunks = [(a, max(first, b - STEP), b) for b in range(last, first, -STEP) for a in addrs]
H, lock, left = {}, threading.Lock(), []
def run(c):
    a, lo, hi = c
    if time.time() - T0 > BUDGET: left.append(c); return
    loc, cur = {}, lo << 32
    while True:
        rec = get(f'{API}/accounts/{a}/payments?order=asc&limit=200&cursor={cur}')['_embedded']['records']
        for r in rec:
            if int(r['paging_token']) >> 32 >= hi: rec = []; break
            if r['type'] == 'create_account': fr, to, amt = r['funder'], r['account'], float(r['starting_balance'])
            elif r['type'] == 'payment' and r.get('asset_type') == 'native': fr, to, amt = r['from'], r['to'], float(r['amount'])
            else: continue
            if fr in CEX and to in CEX: continue          # exchange <-> exchange is not a user flow
            d = 'in' if to == a else 'out'
            h = loc.setdefault(sec(r['created_at']) // 3600 * 3600, {})
            for k, v in ((d, amt), (d + '_n', 1), (d + '_big', amt if amt >= 100000 else 0), (d + '_mid', amt if 1000 <= amt < 100000 else 0)): h[k] = h.get(k, 0) + v
        if len(rec) < 200: break
        cur = rec[-1]['paging_token']
    with lock:
        for t, h in loc.items():
            g = H.setdefault(t, {})
            for k, v in h.items(): g[k] = g.get(k, 0) + v
def safe(c):
    try: run(c)
    except Exception as e: left.append(c); print('chunk failed', c, e, flush=True)
with ThreadPoolExecutor(4) as ex:
    for i, _ in enumerate(ex.map(safe, chunks)):
        if i % 50 == 0: print(name, i, '/', len(chunks), 'pages', pages[0], int(time.time() - T0), 's', flush=True)
K = [d + s for d in ('in', 'out') for s in ('', '_n', '_big', '_mid')]
with open(out, 'w', newline='') as f:
    w = csv.writer(f); w.writerow(['ts'] + K)
    for t in sorted(H): w.writerow([t] + [round(H[t].get(k, 0), 2) for k in K])
done_from = max([c[2] for c in left], default=first)
json.dump(dict(name=name, first=first, last=last, chunks=len(chunks), left=len(left), done_from=sec(get(f'{API}/ledgers/{done_from}')['closed_at']), pages=pages[0]), open(out.replace('.csv', '.json'), 'w'))
print(open(out.replace('.csv', '.json')).read(), len(H), 'hours')
