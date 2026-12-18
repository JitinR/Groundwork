"""A small synthetic GAN for geometry regression input, never a user-acceptance predictor.

python3 scripts/generate-acceptance-cases.py | node --import tsx scripts/verify-acceptance-cases.mjs
Requires NumPy. No model files, external services or participant data are used.
"""
import json
import sys
import numpy as np

SEED = 20261219
rng = np.random.default_rng(SEED)
DIMS = 8


class Network:
    """Two dense layers with a tanh hidden layer and Adam updates."""

    def __init__(self, inputs, outputs):
        self.params = [rng.normal(0, 0.22, (inputs, 32)), np.zeros(32),
                       rng.normal(0, 0.19, (32, outputs)), np.zeros(outputs)]
        self.first = [np.zeros_like(p) for p in self.params]
        self.second = [np.zeros_like(p) for p in self.params]
        self.steps = 0

    def forward(self, x):
        a, b, c, d = self.params
        self.x = x
        self.hidden = np.tanh(x @ a + b)
        return self.hidden @ c + d

    def backward(self, gradient, update=True):
        g = (gradient @ self.params[2].T) * (1 - self.hidden**2)
        dx = g @ self.params[0].T
        if update:
            self.steps += 1
            derivatives = [self.x.T @ g, g.sum(0), self.hidden.T @ gradient, gradient.sum(0)]
            for i, grad in enumerate(derivatives):
                self.first[i] = 0.9 * self.first[i] + 0.1 * grad
                self.second[i] = 0.999 * self.second[i] + 0.001 * grad**2
                m = self.first[i] / (1 - 0.9**self.steps)
                v = self.second[i] / (1 - 0.999**self.steps)
                self.params[i] -= 0.001 * m / (np.sqrt(v) + 1e-8)
        return dx


def sigmoid(x):
    return 1 / (1 + np.exp(-np.clip(x, -40, 40)))


generator = Network(12, DIMS)
discriminator = Network(DIMS, 1)
batch = 64
# The synthetic reference distribution emphasizes values close to input bounds.
for step in range(1200):
    reference = 2 * rng.beta(0.72, 0.72, (batch, DIMS)) - 1
    generated = np.tanh(generator.forward(rng.normal(size=(batch, 12))))
    logits = discriminator.forward(np.vstack((reference, generated)))
    target = np.vstack((np.ones((batch, 1)), np.zeros((batch, 1))))
    discriminator.backward((sigmoid(logits) - target) / (2 * batch))

    generated = np.tanh(generator.forward(rng.normal(size=(batch, 12))))
    predictions = discriminator.forward(generated)
    gradient = discriminator.backward((sigmoid(predictions) - 1) / batch, update=False)
    generator.backward(gradient * (1 - generated**2))

samples = (1 + np.tanh(generator.forward(rng.normal(size=(512, 12))))) / 2
if not np.isfinite(samples).all() or np.min(np.ptp(samples, axis=0)) < 0.25:
    raise ValueError("Generator collapsed. Do not treat repeated examples as coverage.")
json.dump(dict(seed=SEED, steps=generator.steps, samples=samples.tolist()), sys.stdout, allow_nan=False)
