"""Move-size model for the lab: chance Pi moves more than 1% (either way) in the next 4 h.
Direction is hard to forecast (AUC ~0.56); the size of the move is much easier (AUC ~0.71),
because calm and stormy hours cluster. Same honest walk-forward as the direction model."""
import pandas as pd, numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import make_pipeline
from sklearn.metrics import roc_auc_score
from feat import load

H, BIG = 4, 0.01
FEATS = ['lv24', 'lv168', 'lgk', 'lewm', 'lv4']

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
    return V.replace([np.inf, -np.inf], np.nan)

def fit_vol(start_test=pd.Timestamp('2025-08-01', tz='UTC')):
    pi = load('pi_1h_okx.csv'); lc = np.log(pi.close); y = lc.shift(-H) - lc
    X = vol_features(pi); ok = X.notna().all(1) & y.notna(); X, y = X[ok], y[ok]; t = (y.abs() > BIG).astype(int)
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

if __name__ == '__main__':
    # add/refresh only the move-size part of an existing model file (direction model untouched)
    import json, sys
    p = sys.argv[1] if len(sys.argv) > 1 else 'testnet/src/model4h.json'
    M = json.load(open(p)); M['vol'] = fit_vol(); json.dump(M, open(p, 'w'), indent=1)
    print(json.dumps(M['vol']['backtest']))
