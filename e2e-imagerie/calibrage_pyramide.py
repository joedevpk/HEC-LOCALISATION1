"""Reproduit le calibrage des seuils de la sonde (src/lib/imagery-probe.ts) sur une pyramide synthétique à spectre naturel.
Part d'énergie au-delà de 0,25 cycle/pixel, tuiles 256 px en JPEG q85, centile 75 sur 9 tuiles par niveau.
Attendu : niveaux réels 0,77 / 0,72 / 0,50 / 0,17 (rapports 0,93 / 0,69 / 0,34) puis agrandis 0,021 / 0,0011 / 0,0004 (rapport 0,12 / 0,05)."""
import io, numpy as np, cv2
from PIL import Image
def share(g, cutoff=0.25):
    n = 2**int(np.log2(min(g.shape))); g = g[:n,:n].astype(np.float64); g = g - g.mean()
    w = np.outer(np.hanning(n), np.hanning(n)); F = np.abs(np.fft.fft2(g*w))**2
    f = np.fft.fftfreq(n); r = np.sqrt(f[:,None]**2 + f[None,:]**2); F[0,0] = 0
    return F[r > cutoff].sum() / F.sum()
def jpeg(g, q=85):
    b = io.BytesIO(); Image.fromarray(np.clip(g,0,255).astype(np.uint8)).save(b, "JPEG", quality=q); return np.array(Image.open(b).convert("L"), dtype=np.float64)
def natural(n, seed, decay=0.3, octaves=8):
    rs = np.random.RandomState(seed); out = np.zeros((n, n))
    for k in range(octaves):
        cell = 2**k; m = n//cell + 3
        out += (decay**k) * cv2.resize(rs.rand(m, m)*255, None, fx=cell, fy=cell, interpolation=cv2.INTER_LINEAR)[:n,:n]
    return cv2.blur(out, (3,3))
G = natural(2048, 1); prev = None
print("niveau  part HF (centile 75)  rapport au précédent")
for d in (-3, -2, -1, 0, 1, 2, 3):
    L = cv2.resize(G, None, fx=2.0**d, fy=2.0**d, interpolation=cv2.INTER_AREA if d <= 0 else cv2.INTER_CUBIC)
    if L.shape[0] > 2048: L = L[:2048, :2048]
    ts = [jpeg(L[y:y+256, x:x+256]) for y in range(0, L.shape[0]-255, 256) for x in range(0, L.shape[1]-255, 256)][:9]
    s = float(np.percentile([share(t) for t in ts], 75))
    print(f"N{d:+d}     {s:8.4f}              {'' if prev is None else f'{s/prev:.2f}'}"); prev = s
