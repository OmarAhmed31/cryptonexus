"""Weekly retrain of the lab's Pi 4h direction model.
1) walk-forward test (train only on the past, purged by 4 h, monthly steps) -> honest accuracy by halves
2) final fit on all data -> testnet/src/model4h.json (the worker imports it)"""
import pandas as pd, numpy as np, json, sys, os, warnings
warnings.filterwarnings('ignore')
sys.path.insert(0, os.path.dirname(__file__))
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import make_pipeline
from sklearn.metrics import roc_auc_score
from feat import build
H=4
df,fut,c=build()
start_test=pd.Timestamp('2025-08-01',tz='UTC')
X=df.copy(); y=fut[H]; ok=X.notna().all(1)&y.notna(); X=X[ok]; y=y[ok]; yb=(y>0).astype(int)
months=pd.date_range(start_test,X.index.max()+pd.Timedelta('31D'),freq='MS',tz='UTC'); out=[]
for i in range(len(months)-1):
    a,b=months[i],months[i+1]; tr=X.index< a-pd.Timedelta(hours=H); te=(X.index>=a)&(X.index<b)
    if te.sum()==0: continue
    m=make_pipeline(StandardScaler(),LogisticRegression(C=0.05,max_iter=2000)).fit(X[tr],yb[tr])
    out.append(pd.DataFrame({'y':y[te],'yb':yb[te],'logit':m.predict_proba(X[te])[:,1]},index=X.index[te]))
R=pd.concat(out); half=R.index[len(R)//2]
q20,q80=float(R.logit.quantile(.2)),float(R.logit.quantile(.8))
def st(r):
    up=r.yb.mean(); hi=r.logit>=q80; lo=r.logit<=q20
    return dict(n=int(len(r)), acc=round(float(((r.logit>0.5)==r.yb).mean()),4), base=round(float(max(up,1-up)),4),
                auc=round(float(roc_auc_score(r.yb,r.logit)),4), upHi=round(float(r.yb[hi].mean()),4), nHi=int(hi.sum()),
                upLo=round(float(r.yb[lo].mean()),4), nLo=int(lo.sum()), upAll=round(float(up),4),
                retHi=round(float(r.y[hi].mean()*100),3), retLo=round(float(r.y[lo].mean()*100),3), retAll=round(float(r.y.mean()*100),3))
# how big the 4h move was after each kind of reading (to show a typical range, not a point forecast)
def moves(r):
    m=(np.exp(r.y)-1)*100; out={}
    for k,sel in [('dn',r.logit<=q20),('mid',(r.logit>q20)&(r.logit<q80)),('up',r.logit>=q80)]:
        x=m[sel]; out[k]=dict(n=int(len(x)),mean=round(float(x.mean()),3),med=round(float(x.median()),3),q25=round(float(x.quantile(.25)),3),
                             q75=round(float(x.quantile(.75)),3),fell=round(float((x<-0.5).mean()),4),rose=round(float((x>0.5).mean()),4))
    return out
sc=StandardScaler().fit(X); lr=LogisticRegression(C=0.05,max_iter=3000).fit(sc.transform(X),yb)
model=dict(version=pd.Timestamp.utcnow().strftime('%Y-%m-%d'), horizon=H, features=list(X.columns),
           mean=[float(v) for v in sc.mean_], scale=[float(v) for v in sc.scale_], coef=[float(v) for v in lr.coef_[0]], intercept=float(lr.intercept_[0]),
           q20=q20, q80=q80, trainedTo=str(X.index.max()), nTrain=int(len(X)),
           backtest=dict(start=str(R.index.min().date()), end=str(R.index.max().date()), split=str(half.date()),
                         all=st(R), h1=st(R[R.index<half]), h2=st(R[R.index>=half]), moves=moves(R)))
from volmodel import fit_vol, fit_range
model['ranges']=[fit_range(4), fit_range(24)]   # expected price range (80% of the time) for the next 4 h / 24 h
model['vol']=fit_vol()   # move-size reading (calm / normal / big move)
json.dump(model,open(sys.argv[1] if len(sys.argv)>1 else 'testnet/src/model4h.json','w'),indent=1)
print(json.dumps(model['backtest']))
