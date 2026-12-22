import sys,glob,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import numpy as np,pandas as pd,warnings; warnings.filterwarnings('ignore')
from feat import build,load
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import make_pipeline
from sklearn.metrics import roc_auc_score
df,fut,c=build()
fl={os.path.basename(f)[5:-4]:pd.read_csv(f) for f in glob.glob(''+os.environ.get('FLOW_DATA','flow/')+'*.csv')}
def hourly(d):
    d=d.copy(); d.index=pd.to_datetime(d.ts,unit='s',utc=True); return d.drop(columns='ts').reindex(df.index).fillna(0)
F={k:hourly(v) for k,v in fl.items()}
tot=sum(F.values()); F['ALL']=tot
if __name__=='__main__':
    print({k:(int((v['in']>0).sum()),round(v['in'].sum()/1e6),round(v['out'].sum()/1e6)) for k,v in F.items()},'M Pi')
def feats(d,p):
    # flow in the hour of candle ts is known at the candle close (same moment the prediction is made)
    o=pd.DataFrame(index=d.index); net=d['in']-d['out']; g=d['in']+d['out']
    for h in (1,4,24,72,168):
        o[f'{p}n{h}']=net.rolling(h).sum()/(g.rolling(720).sum()*h/720+1)
        o[f'{p}g{h}']=np.log1p(g.rolling(h).sum()/h)-np.log1p(g.rolling(720).mean())
    for s in ('_n','_mid','_big'):
        n=d['in'+s]-d['out'+s]; q=d['in'+s]+d['out'+s]
        for h in (4,24): o[f'{p}{s}{h}']=n.rolling(h).sum()/(q.rolling(720).sum()*h/720+1)
    return o.clip(-20,20)
def wf(X,y,H,C=.05,start='2025-08-01'):
    t=(y>0).astype(int); o=[]
    ms=pd.date_range(pd.Timestamp(start,tz='UTC'),X.index.max()+pd.Timedelta('31D'),freq='MS')
    for a,b in zip(ms[:-1],ms[1:]):
        tr=X.index<a-pd.Timedelta(hours=H); te=(X.index>=a)&(X.index<b)
        if not te.sum(): continue
        m=make_pipeline(StandardScaler(),LogisticRegression(C=C,max_iter=2000)).fit(X[tr],t[tr]); o.append(pd.DataFrame(dict(y=y[te],t=t[te],p=m.predict_proba(X[te])[:,1]),index=X.index[te]))
    return pd.concat(o)
def rep(n,R):
    h=R.index[len(R)//2]; f=lambda r:f"{((r.p>.5)==r.t).mean()*100:.2f}/{max(r.t.mean(),1-r.t.mean())*100:.2f}/{roc_auc_score(r.t,r.p):.3f}"
    print(f"{n:26s} all {f(R)} h1 {f(R[R.index<h])} h2 {f(R[R.index>=h])} sep {f(R[R.index>='2026-09-01'])} nonov {f(R[R.index.hour%4==0])}",flush=True)
if __name__=='__main__':
    keys=[k for k in F if k!='ALL']
    for H in (4,24):
        y=fut[H]; al=pd.concat([df]+[feats(F[k],k) for k in F],axis=1); ok=al.notna().all(axis=1)&y.notna(); A=al[ok]; Y=y[ok]
        print(f'--- {H}h  acc/baseline/AUC'); base=list(df.columns); rep('base 31',wf(A[base],Y,H))
        for k in F:
            fc=[x for x in A if x.startswith(k) and x not in base]
            if k=='ALL' and len(keys)==1: continue
            rep(f'{k} flow only',wf(A[fc],Y,H)); rep(f'base+{k}',wf(A[base+fc],Y,H)); rep(f'base+{k} net only',wf(A[base+[x for x in fc if x.startswith(k+"n")]],Y,H))
        if len(keys)>1:
            fc=[x for x in A if x not in base]; rep('base+every exchange',wf(A[base+fc],Y,H,C=.01))
