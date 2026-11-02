"""
Test MapLibre RÉEL (Chromium) avec une source raster SYNTHÉTIQUE de maxzoom connu (tuiles : damier de 1 pixel).
But : savoir à quel zoom de carte les pixels de tuile sont agrandis (agrandissement = flou), selon tileSize 256 / 512.
"""
import http.server, threading, socketserver, io, json, sys, os, numpy as np
PROJECT = os.environ.get("HEC_PROJECT", os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
ML = os.path.join(PROJECT, "node_modules", "maplibre-gl", "dist")
from PIL import Image
from playwright.sync_api import sync_playwright
MAXZ = 17; PORT = 5301; REQ = []
def tile_png(ts):
    a = (np.indices((ts, ts)).sum(axis=0) % 2 * 255).astype(np.uint8)    # damier d'1 pixel : sensible à tout étirement
    b = io.BytesIO(); Image.fromarray(a, "L").convert("RGB").save(b, "PNG"); return b.getvalue()
T = {256: tile_png(256), 512: tile_png(512)}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        p = self.path.split("?")[0]
        if p.startswith("/t"):
            _, _, ts, z, x, y = p.split("/")[:6] if p.count("/") >= 5 else (0,0,0,0,0,0)
            ts = int(p.split("/")[2]); z = int(p.split("/")[3]); REQ.append((ts, z))
            body = T[ts]; self.send_response(200 if z <= MAXZ else 404); self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body); return
        f = {"/": ("text/html", PAGE.encode()), "/maplibre-gl.js": ("text/javascript", open(os.path.join(ML,"maplibre-gl.js"),"rb").read()),
             "/maplibre-gl.css": ("text/css", open(os.path.join(ML,"maplibre-gl.css"),"rb").read())}.get(p)
        if not f: self.send_response(404); self.end_headers(); return
        self.send_response(200); self.send_header("Content-Type", f[0]); self.end_headers(); self.wfile.write(f[1])
PAGE = ("""<!doctype html><link rel=stylesheet href=/maplibre-gl.css><style>html,body,#m{margin:0;height:100%}</style><div id=m></div>
<script src=/maplibre-gl.js></script><script>
const q = new URLSearchParams(location.search); const ts = +q.get('ts'), z = +q.get('z');
window.map = new maplibregl.Map({container:'m', center:[15.3,-4.38], zoom:z, maxZoom:22, fadeDuration:0, attributionControl:false, style:{version:8,
 sources:{s:{type:'raster', tiles:[location.origin+'/t/'+ts+'/{z}/{x}/{y}.png'], tileSize:ts, maxzoom:__MAXZ__}}, layers:[{id:'r',type:'raster',source:'s',paint:{'raster-resampling':'nearest','raster-fade-duration':0}}]}});
map.on('idle', () => { window.__idle = true; window.__srcmax = map.getSource('s').maxzoom; });
</script>""".replace("__MAXZ__", str(MAXZ)))
class S(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True; allow_reuse_address = True
srv = S(("127.0.0.1", PORT), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
LAUNCH = dict(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"])
rows = []
with sync_playwright() as p:
    b = p.chromium.launch(**LAUNCH)
    for ts in (256, 512):
        for z in (15, 16, 17, 18, 19):
            ctx = b.new_context(viewport={"width": 512, "height": 512}, device_scale_factor=1); pg = ctx.new_page(); REQ.clear()
            pg.goto(f"http://127.0.0.1:{PORT}/?ts={ts}&z={z}"); pg.wait_for_function("window.__idle === true", timeout=30000); pg.wait_for_timeout(500)
            zs = sorted({r[1] for r in REQ if r[0] == ts and r[1] <= MAXZ})
            png = pg.screenshot(); a = np.array(Image.open(io.BytesIO(png)).convert("L"), dtype=np.float32)[100:400, 100:400]
            row = a[150]; d = np.abs(np.diff(row)); sharp = float(d.mean() / 255)       # 1,0 = damier net ; ->0 = étiré/lissé
            css_per_tilepx = 2 ** (z - (max(zs) if zs else 0)) * 512 / ts if zs else float("nan")
            rows.append(dict(tileSize=ts, zoom_carte=z, zoom_tuile_max_demande=max(zs) if zs else None, css_px_par_pixel_tuile=round(css_per_tilepx, 2), nettete_damier=round(sharp, 3)))
            ctx.close()
    b.close()
srv.shutdown()
print(f"{'tileSize':>8} {'zoom carte':>10} {'zoom tuile':>10} {'px écran / px tuile':>20} {'netteté (1=net)':>16}")
for r in rows: print(f"{r['tileSize']:>8} {r['zoom_carte']:>10} {str(r['zoom_tuile_max_demande']):>10} {r['css_px_par_pixel_tuile']:>20} {r['nettete_damier']:>16}")

