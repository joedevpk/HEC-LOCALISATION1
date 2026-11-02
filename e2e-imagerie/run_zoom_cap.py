"""
Comparaison AVANT / APRÈS dans l'application réelle (vrai MapLibre, Chromium) avec une imagerie SYNTHÉTIQUE
de limites connues : tuiles de 256 px, maxzoom 17, damier d'1 pixel (tout agrandissement est mesurable).
Mesure : combien de fois on peut zoomer, et la netteté du damier au zoom maximal atteint.
"""
import os, subprocess, shutil, sys, io, json, time
import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright
from harness import LAUNCH
from mockserver import MockServer

PORT = 5311; BASE = f"http://127.0.0.1:{PORT}"
OLD = os.environ.get("HEC_OLD_PROJECT")   # chemin du projet AVANT correctif (optionnel)
NEW = os.environ.get("HEC_PROJECT", os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

def build(project, dist):
    env = dict(os.environ, VITE_SUPABASE_URL=BASE, VITE_SUPABASE_ANON_KEY="test-anon-key", VITE_MAP_PROVIDER="custom",
               VITE_MAP_STYLE_URL=f"{BASE}/__test/style_sat.json", VITE_ROUTING_PROVIDER="proxy")
    shutil.rmtree(dist, ignore_errors=True)
    r = subprocess.run(["npx", "vite", "build", "--outDir", dist], cwd=project, env=env, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr[-400:]

def sharpness(page):
    page.add_style_tag(content="*{visibility:hidden!important;transition:none!important;animation:none!important} canvas.maplibregl-canvas{visibility:visible!important}")
    page.wait_for_timeout(300)
    a = np.array(Image.open(io.BytesIO(page.screenshot())).convert("L"), dtype=np.float32)
    h, w = a.shape; c = a[h//2-150:h//2+150, w//2-150:w//2+150]
    return float(np.abs(np.diff(c, axis=1)).mean() / 255)

def run(label, dist, dpr=1, device=None, p=None):
    srv = MockServer(dist, PORT, tile_size=256, tile_maxzoom=17)
    try:
        b = p.chromium.launch(**LAUNCH)
        kw = p.devices[device] if device else dict(viewport={"width": 1440, "height": 900}, device_scale_factor=dpr)
        ctx = b.new_context(**kw, service_workers="block"); page = ctx.new_page()
        page.goto(f"{BASE}/#/map"); page.wait_for_selector("canvas.maplibregl-canvas", timeout=30000); page.wait_for_timeout(2500)
        sat = page.get_by_role("button", name="Satellite")
        if sat.count(): sat.first.click(); page.wait_for_timeout(1500)
        zin = page.locator(".maplibregl-ctrl-zoom-in"); clicks = 0
        while clicks < 10 and zin.first.is_enabled():
            zin.first.click(); page.wait_for_timeout(700); clicks += 1
        page.wait_for_timeout(1500)
        sh = sharpness(page)
        b.close()
        return dict(version=label, clics_zoom_avant_possibles=clicks, tuile_max_demandee=max(srv.tile_requests or [0]), nettete=round(sh, 3))
    finally:
        srv.stop()

res = []
with sync_playwright() as p:
    for label, project, dist in [x for x in (("AVANT (code d'origine)", OLD, "/tmp/dist_zoom_old"), ("APRÈS (correctif)", NEW, "/tmp/dist_zoom_new")) if x[1]]:
        build(project, dist)
        res.append(run(label, dist, dpr=1, p=p) | {"écran": "desktop 1×"})
        res.append(run(label, dist, device="iPhone 13", p=p) | {"écran": "iPhone 13 (3×)"})
print(f"{'version':<24}{'écran':<18}{'zoom tuile max':>16}{'netteté (1 = pixel net)':>26}")
for r in res: print(f"{r['version']:<24}{r['écran']:<18}{r['tuile_max_demandee']:>16}{r['nettete']:>26}")
os.makedirs("shots", exist_ok=True); json.dump(res, open("shots/zoom_cap_results.json", "w"), ensure_ascii=False, indent=1)
