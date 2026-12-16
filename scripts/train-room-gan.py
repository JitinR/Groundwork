"""Generate local UI probes only. No customer data or application inference."""
from pathlib import Path
import json
import sys
import numpy as np

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
seed = int(sys.argv[2]) if len(sys.argv) > 2 else 151226
rng = np.random.default_rng(seed)
batch = 64
steps = 3000
# Condition on a width band to prevent the generator covering tablet sizes only.
# Inputs and results use CSS pixels and metres. The fixed breakpoints are
# exercised separately by the browser harness.
bands = np.array([[320,480], [740,930], [950,1280]])
bucket = rng.integers(len(bands),size=4096)
conditions = np.eye(len(bands))[bucket]
mids = bands.mean(axis=1)
radii = (bands[:,1]-bands[:,0])/2
width = np.array([[340,390],[768,899],[1024,1250]])[bucket,rng.integers(2,size=len(bucket))]
width = width + rng.normal(0,24,len(bucket))
length = rng.choice([3.1,3.76,4.0648,4.5],4096) + rng.normal(0,.14,4096)
target = np.clip(np.stack([(width-mids[bucket])/radii[bucket], (length-3.75)/1.05],axis=1),-.99,.99)

class Net:
    def __init__(self, inputs, outputs):
        self.params = [rng.normal(0,.3,(inputs,24)), np.zeros(24),
                       rng.normal(0,.25,(24,outputs)),np.zeros(outputs)]
        self.m = [np.zeros_like(p) for p in self.params]
        self.v = [np.zeros_like(p) for p in self.params]

    def forward(self, x):
        w,b,q,c = self.params
        self.x = x
        self.h = np.tanh(x@w+b)
        return self.h@q+c

    def backward(self, grad, step=None):
        w,b,q,c = self.params
        hidden = (grad@q.T)*(1-self.h**2)
        upstream = hidden@w.T
        if step is not None:
            gradients = [self.x.T@hidden,hidden.sum(0),self.h.T@grad,grad.sum(0)]
            for p,m,v,g in zip(self.params,self.m,self.v,gradients):
                m[:] = .5*m+.5*g
                v[:] = .999*v+.001*g*g
                p -= .001*(m/(1-.5**step))/(np.sqrt(v/(1-.999**step))+1e-8)
        return upstream

def sigmoid(x):
    return 1/(1+np.exp(-x))

G,D = Net(7,2), Net(5,1)
losses = []
for step in range(1,steps+1):
    ix = rng.integers(len(target),size=batch)
    condition = conditions[ix]
    real = np.hstack([target[ix],condition])
    generated = np.tanh(G.forward(np.hstack([rng.normal(size=(batch,4)),condition])))
    fake = np.hstack([generated,condition])
    logits = D.forward(np.vstack([real,fake]))
    labels = np.repeat([1.,0.],batch)[:,None]
    D.backward((sigmoid(logits)-labels)/(batch*2), step)
    # Freeze the discriminator during the non-saturating generator update.
    scores = D.forward(fake)
    feedback = D.backward((sigmoid(scores)-1)/batch)
    G.backward(feedback[:,:2]*(1-generated**2),step)
    if step % 500 == 0:
        losses.append(dict(step=step, discriminator=float((np.logaddexp(0,logits)-labels*logits).mean()),
                           generator=float(np.logaddexp(0,-scores).mean())))
band = np.tile(np.arange(3),8)
generated = np.tanh(G.forward(np.hstack([rng.normal(size=(24,4)),np.eye(3)[band]])))
samples = np.stack([mids[band]+radii[band]*generated[:,0],3.75+1.05*generated[:,1]],axis=1)
assert np.isfinite(samples).all()
cases = [dict(width=round(w), length=round(float(length),4)) for w,length in samples]
np.savez(out/'gan-weights.npz',*G.params,*D.params)
(out/'gan-cases.json').write_text(json.dumps(dict(seed=seed,steps=steps,batch=batch,numpy=np.__version__,
    synthetic=True,bands=bands.tolist(),losses=losses,cases=cases),indent=2)+'\n')
print(cases)
