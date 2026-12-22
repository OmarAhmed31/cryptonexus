"""Move-size model for the lab: chance Pi moves more than 1% (either way) in the next 4 h.
Direction is hard to forecast (AUC ~0.56); the size of the move is much easier (AUC ~0.71),
because calm and stormy hours cluster. Same honest walk-forward as the direction model."""
import pandas as pd, numpy as np
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import make_pipeline
from sklearn.metrics import roc_auc_score
from feat import load

H, BIG = 4, 0.01
GKS = [1, 2, 4, 8, 72, 720]
# Dec 22 2026: + Garman-Klass range at more window lengths + clock (3 daily harmonics, weekend, Friday, Sunday evening UTC)
FEATS = ['lv24', 'lv168', 'lgk', 'lewm', 'lv4'] + [f'gk{n}' for n in GKS] + ['s1', 'c1', 's2', 'c2', 's3', 'c3', 'we', 'fri', 'sun']
# the expected range also looks at where the price is: 24 h move, size of the last 4 h move, distance from the 7-day high / low
RFEATS = FEATS + ['r24', 'a4', 'dd7', 'up7']

def vol_features(pi):
    """pi: hourly OHLC frame. Must match labVolFeatures() in testnet/src/index.js exactly."""
    lc = np.log(pi.close); r1 = lc.diff()
    hl = np.log(pi.high) - np.log(pi.low); co = lc - np.log(pi.open)
    V = pd.DataFrame(index=pi.index)
    V['lv24'] = np.log(r1.rolling(24).std())
    V['lv168'] = np.log(r1.rolling(168).std())
    V['lgk'] = np.log(np.sqrt((0.5 * hl**2 - (2 * np.log(2) - 1) * co**2).rolling(24).mean()))
    V['lewm'] = np.log(np.sqrt((r1**2).ewm(alpha=0.06, adjust=False).mean()))
    V['lv4'] = np.log(r1.rolling(4).std() + 1e-6)
    gk = 0.5 * hl**2 - (2 * np.log(2) - 1) * co**2
    for n in GKS: V[f'gk{n}'] = np.log(np.sqrt(gk.rolling(n).mean().clip(lower=0)) + 1e-6)
    hr, dw = pi.index.hour, pi.index.dayofweek
    for k in (1, 2, 3): V[f's{k}'] = np.sin(2 * np.pi * k * hr / 24); V[f'c{k}'] = np.cos(2 * np.pi * k * hr / 24)
    V['we'] = (dw >= 5) * 1.0; V['fri'] = (dw == 4) * 1.0; V['sun'] = ((dw == 6) & (hr >= 18)) * 1.0
    V['r24'] = lc - lc.shift(24); V['a4'] = (lc - lc.shift(4)).abs() / (2 * r1.rolling(168).std())
    V['dd7'] = lc - lc.rolling(168).max(); V['up7'] = lc - lc.rolling(168).min()
    return V.replace([np.inf, -np.inf], np.nan)

def fit_vol(start_test=pd.Timestamp('2025-08-01', tz='UTC')):
    pi = load('pi_1h_okx.csv'); lc = np.log(pi.close); y = lc.shift(-H) - lc
    X = vol_features(pi)[FEATS]; ok = X.notna().all(axis=1) & y.notna(); X, y = X[ok], y[ok]; t = (y.abs() > BIG).astype(int)
    months = pd.date_range(start_test, X.index.max() + pd.Timedelta('31D'), freq='MS', tz='UTC'); out = []
    for i in range(len(months) - 1):
        a, b = months[i], months[i + 1]; tr = X.index < a - pd.Timedelta(hours=H); te = (X.index >= a) & (X.index < b)
        if te.sum() == 0: continue
        m = make_pipeline(StandardScaler(), LogisticRegression(C=0.05, max_iter=2000)).fit(X[tr], t[tr])
        out.append(pd.DataFrame({'y': y[te], 't': t[te], 'p': m.predict_proba(X[te])[:, 1]}, index=X.index[te]))
    R = pd.concat(out); half = R.index[len(R) // 2]
    q20, q80 = float(R.p.quantile(.2)), float(R.p.quantile(.8))
    def bucket(r):
        m = (np.exp(r.y) - 1) * 100
        return dict(n=int(len(r)), big=round(float(r.t.mean()), 4), drop1=round(float((m < -1).mean()), 4), rise1=round(float((m > 1).mean()), 4),
                    drop2=round(float((m < -2).mean()), 4), q25=round(float(m.quantile(.25)), 3), q75=round(float(m.quantile(.75)), 3))
    def st(r):
        return dict(n=int(len(r)), auc=round(float(roc_auc_score(r.t, r.p)), 4), base=round(float(r.t.mean()), 4),
                    calm=bucket(r[r.p <= q20]), mid=bucket(r[(r.p > q20) & (r.p < q80)]), wild=bucket(r[r.p >= q80]))
    sc = StandardScaler().fit(X); lr = LogisticRegression(C=0.05, max_iter=3000).fit(sc.transform(X), t)
    return dict(target=f'|4h move| > {BIG*100:.0f}%', features=FEATS, mean=[float(v) for v in sc.mean_], scale=[float(v) for v in sc.scale_],
                coef=[float(v) for v in lr.coef_[0]], intercept=float(lr.intercept_[0]), q20=q20, q80=q80,
                backtest=dict(start=str(R.index.min().date()), end=str(R.index.max().date()), split=str(half.date()),
                              all=st(R), h1=st(R[R.index < half]), h2=st(R[R.index >= half])))

def fit_range(H, cover=0.8, start_test=pd.Timestamp('2025-08-01', tz='UTC'), recent=180 * 24):
    """Expected price range for the next H hours that should hold ~`cover` of the time.
    Ridge forecasts log(realised volatility of the next H hours); the band = that volatility x the 10%/90% quantiles of
    (move / forecast volatility) over the last 180 training days. Walk-forward, purged by H hours, monthly steps."""
    pi = load('pi_1h_okx.csv'); lc = np.log(pi.close); r1 = lc.diff(); y = lc.shift(-H) - lc
    v = np.log(np.sqrt((r1**2).rolling(H).sum().shift(-H)) + 1e-6)
    X = vol_features(pi)[RFEATS]; ok = X.notna().all(axis=1) & y.notna() & v.notna(); X, y, v = X[ok], y[ok], v[ok]
    mk = lambda: make_pipeline(StandardScaler(), Ridge(alpha=50)); a = (1 - cover) / 2
    months = pd.date_range(start_test, X.index.max() + pd.Timedelta('31D'), freq='MS'); out = []
    for i in range(len(months) - 1):
        lo, hi = months[i], months[i + 1]; tr = X.index < lo - pd.Timedelta(hours=H); te = (X.index >= lo) & (X.index < hi)
        if te.sum() == 0: continue
        m = mk().fit(X[tr], v[tr]); z = (y[tr] / np.exp(m.predict(X[tr])))[-recent:]; s = np.exp(m.predict(X[te]))
        z0 = y[tr]   # plain band: same width every hour
        out.append(pd.DataFrame({'y': y[te], 'lo': z.quantile(a) * s, 'hi': z.quantile(1 - a) * s, 's': s, 'l0': z0.quantile(a), 'h0': z0.quantile(1 - a)}, index=X.index[te]))
    R = pd.concat(out); half = R.index[len(R) // 2]; q = R.s.quantile([.2, .8])
    def st(r):
        return dict(n=int(len(r)), cover=round(float(((r.y >= r.lo) & (r.y <= r.hi)).mean()), 4), width=round(float((np.expm1(r.hi) - np.expm1(r.lo)).mean() * 100), 2),
                    below=round(float((r.y < r.lo).mean()), 4), above=round(float((r.y > r.hi).mean()), 4),
                    cover0=round(float(((r.y >= r.l0) & (r.y <= r.h0)).mean()), 4), width0=round(float((np.expm1(r.h0) - np.expm1(r.l0)).mean() * 100), 2))
    m = mk().fit(X, v); z = (y / np.exp(m.predict(X)))[-recent:]; sc, rg = m[0], m[1]
    return dict(H=H, cover=cover, features=RFEATS, mean=[float(x) for x in sc.mean_], scale=[float(x) for x in sc.scale_], coef=[float(x) for x in rg.coef_],
                intercept=float(rg.intercept_), zlo=float(z.quantile(a)), zhi=float(z.quantile(1 - a)),
                backtest=dict(start=str(R.index.min().date()), end=str(R.index.max().date()), split=str(half.date()), all=st(R), h1=st(R[R.index < half]), h2=st(R[R.index >= half]),
                              calm=st(R[R.s <= q[.2]]), wild=st(R[R.s >= q[.8]])))

if __name__ == '__main__':
    # add/refresh only the move-size part of an existing model file (direction model untouched)
    import json, sys
    p = sys.argv[1] if len(sys.argv) > 1 else 'testnet/src/model4h.json'
    M = json.load(open(p)); M['vol'] = fit_vol(); M['ranges'] = [fit_range(4), fit_range(24)]; json.dump(M, open(p, 'w'), indent=1)
    print(json.dumps(M['vol']['backtest'])); print(json.dumps([r['backtest'] for r in M['ranges']]))
