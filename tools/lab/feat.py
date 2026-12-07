import pandas as pd, numpy as np
import os
D=os.environ.get('LAB_DATA','data/')
def load(f):
    d=pd.read_csv(D+f); d['t']=pd.to_datetime(d.ts,unit='s',utc=True); return d.set_index('t').sort_index()
def rsi(c,n):
    d=c.diff(); up=d.clip(lower=0).ewm(alpha=1/n,adjust=False).mean(); dn=(-d.clip(upper=0)).ewm(alpha=1/n,adjust=False).mean()
    return 100-100/(1+up/dn.replace(0,np.nan))
def build():
    pi=load('pi_1h_okx.csv'); btc=load('btc_1h_okx.csv')
    df=pd.DataFrame(index=pi.index)
    c=pi.close; lc=np.log(c); bc=np.log(btc.close.reindex(pi.index).ffill())
    for h in [1,4,12,24,72,168]:
        df[f'r{h}']=lc-lc.shift(h)
        df[f'b{h}']=bc-bc.shift(h)
    r1=lc.diff()
    df['vol24']=r1.rolling(24).std(); df['vol168']=r1.rolling(168).std(); df['volr']=df.vol24/df.vol168
    df['bvol24']=bc.diff().rolling(24).std()
    for n in [24,168,720]: df[f'ma{n}']=lc-np.log(c.rolling(n).mean())
    df['rsi14']=rsi(c,14); df['rsi4h']=rsi(c,56)
    q=np.log1p(pi.vol_quote); df['vz']=(q.rolling(24).mean()-q.rolling(720).mean())/q.rolling(720).std()
    df['dd30']=lc-np.log(c.rolling(720).max()); df['up30']=lc-np.log(c.rolling(720).min())
    hi=pi.high.rolling(168).max(); lo=pi.low.rolling(168).min(); df['pos7']=(c-lo)/(hi-lo)
    df['rel24']=df.r24-df.b24; df['rel168']=df.r168-df.b168
    hr=df.index.hour; dw=df.index.dayofweek
    df['hs']=np.sin(2*np.pi*hr/24); df['hc']=np.cos(2*np.pi*hr/24); df['dws']=np.sin(2*np.pi*dw/7); df['dwc']=np.cos(2*np.pi*dw/7)
    fut={}
    for H in [1,2,4,8,12,24,168]: fut[H]=lc.shift(-H)-lc
    return df, fut, c
if __name__=='__main__':
    df,fut,c=build(); print(df.dropna().shape, df.columns.tolist())
