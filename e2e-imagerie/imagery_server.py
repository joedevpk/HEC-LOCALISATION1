"""Fournisseurs d'imagerie FICTIFS de résolution native CONNUE (pour valider la sonde de bout en bout).
Textures à spectre naturel (JPEG q85) ; au-delà du niveau natif : agrandissement bicubique du niveau natif."""
import http.server, socketserver, threading, io, math, sys
import numpy as np, cv2
from PIL import Image
LNG, LAT = 15.3, -4.38
def tile_xy(z):
    n = 2**z; x = int((LNG+180)/360*n); y = int((1-math.log(math.tan(math.radians(LAT))+1/math.cos(math.radians(LAT)))/math.pi)/2*n); return x, y
def natural(n, seed, decay=0.3, octaves=8):
    rs = np.random.RandomState(seed); out = np.zeros((n, n))
    for k in range(octaves):
        cell = 2**k; m = n//cell + 3
        out += (decay**k) * cv2.resize(rs.rand(m, m)*255, None, fx=cell, fy=cell, interpolation=cv2.INTER_LINEAR)[:n,:n]
    return cv2.blur(out, (3,3))
class Provider:
    def __init__(self, native, ts, seed): self.native, self.ts = native, ts; self.G = natural(8*ts, seed)   # bloc 8×8 tuiles au niveau natif
    def tile(self, z, x, y):
        ts, N, G = self.ts, self.native, self.G; cx, cy = tile_xy(N); ox, oy = (cx-4)*ts, (cy-4)*ts
        if z <= N:
            s = 2**(N-z); x0, y0, size = x*ts*s - ox, y*ts*s - oy, ts*s
            ii = (np.arange(size)+y0) % G.shape[0]; jj = (np.arange(size)+x0) % G.shape[1]
            crop = G[np.ix_(ii, jj)]; return cv2.resize(crop, (ts, ts), interpolation=cv2.INTER_AREA) if size != ts else crop
        s = 2**(z-N); size = ts//s; x0, y0 = int(x*ts/s) - ox, int(y*ts/s) - oy
        ii = (np.arange(max(size,1))+y0) % G.shape[0]; jj = (np.arange(max(size,1))+x0) % G.shape[1]
        return cv2.resize(G[np.ix_(ii, jj)], (ts, ts), interpolation=cv2.INTER_CUBIC)
PROV = {"a": Provider(18, 256, 1), "b": Provider(19, 256, 2), "c": Provider(18, 512, 3)}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        parts = self.path.split("?")[0].strip("/").replace(".jpg", "").split("/")
        name = parts[0]
        if name == "d": self.send_response(403); self.end_headers(); return
        if name not in PROV: self.send_response(404); self.end_headers(); return
        z, x, y = map(int, parts[1:4]); t = PROV[name].tile(z, x, y)
        b = io.BytesIO(); Image.fromarray(np.clip(t, 0, 255).astype(np.uint8)).convert("RGB").save(b, "JPEG", quality=85)
        body = b.getvalue(); self.send_response(200); self.send_header("Content-Type", "image/jpeg"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
class S(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True; allow_reuse_address = True
if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5320
    print("ok", port, flush=True); S(("127.0.0.1", port), H).serve_forever()
