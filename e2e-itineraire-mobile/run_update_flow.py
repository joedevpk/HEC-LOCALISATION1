"""
Mise à jour PWA en conditions réelles : une version A est ouverte avec un itinéraire en cours ; une version B est
« déployée » ; l'application doit passer sur B toute seule et retrouver l'itinéraire. (Service worker réel :
les données simulées sont servies par un vrai petit serveur HTTP, pas par des routes Playwright.)
"""
from harness import *
import http.server, threading, mimetypes, socketserver, shutil, sys

DIST = "/tmp/dist_pwa"
def build(commit):
    env = dict(os.environ, VITE_SUPABASE_URL=BASE, VITE_SUPABASE_ANON_KEY="test-anon-key", VITE_MAP_PROVIDER="custom",
               VITE_MAP_STYLE_URL=f"{BASE}/__test/style.json", VITE_ROUTING_PROVIDER="proxy", RENDER_GIT_COMMIT=commit)
    r = subprocess.run(["npx", "vite", "build", "--outDir", DIST, "--emptyOutDir"], cwd=PROJECT, env=env, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr[-500:]

class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, code, body, ctype="application/json"):
        b = body if isinstance(body, bytes) else body.encode()
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-cache"); self.send_header("Access-Control-Allow-Origin", "*"); self.end_headers(); self.wfile.write(b)
    def do_OPTIONS(self): self._send(204, b"")
    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if "/functions/v1/route-walking" in self.path: return self._send(200, json.dumps(ORS_OK))
        self._send(200, "{}")
    def do_GET(self):
        path = self.path.split("?")[0]
        if "/rest/v1/" in path:
            rows = TABLES.get(path.split("/rest/v1/")[1], [])
            one = "vnd.pgrst.object" in (self.headers.get("Accept") or "")
            return self._send(200, json.dumps(rows[0] if (one and rows) else rows))
        if path == "/__test/style.json": return self._send(200, json.dumps(STYLE))
        if path.startswith("/auth/v1/"): return self._send(200, "{}")
        f = os.path.join(DIST, path.lstrip("/")) if path != "/" else os.path.join(DIST, "index.html")
        if not os.path.isfile(f): f = os.path.join(DIST, "index.html")
        self._send(200, open(f, "rb").read(), mimetypes.guess_type(f)[0] or "application/octet-stream")

class Srv(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True; allow_reuse_address = True

RES = []
def check(name, ok, detail=""):
    RES.append(ok); print(f"  [{'OK ' if ok else 'ÉCHEC'}] {name}  {detail}")

build("aaaaaaa")
srv = Srv(("127.0.0.1", PORT), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(**LAUNCH)
        ctx = b.new_context(**p.devices["iPhone 13"], geolocation={"latitude": -4.3900, "longitude": 15.3100, "accuracy": 12}, permissions=["geolocation"])
        ctx.route(lambda url: not url.startswith(BASE) and not url.startswith("data:") and not url.startswith("blob:"), lambda r: r.abort())
        page = ctx.new_page()
        page.goto(f"{BASE}/#/map"); page.wait_for_selector("canvas.maplibregl-canvas", timeout=30000)
        page.evaluate("navigator.serviceWorker.ready.then(() => true)"); page.wait_for_timeout(2500)
        page.reload(); page.wait_for_selector("canvas.maplibregl-canvas", timeout=30000); page.wait_for_timeout(1500)
        check("version A chargée, service worker actif", page.evaluate("window.__HEC_BUILD__ || ''").startswith("aaaaaaa")
              and page.evaluate("!!navigator.serviceWorker.controller"), page.evaluate("window.__HEC_BUILD__"))
        # itinéraire en cours sur la version A
        page.get_by_text("Rechercher une salle", exact=False).first.click(); page.wait_for_timeout(500)
        page.locator("input:visible").first.fill("Section Info"); page.wait_for_timeout(1500)
        page.get_by_text("Section Informatique").first.click(); page.wait_for_timeout(800)
        page.get_by_role("button", name="Me guider").first.click()
        page.locator("span:visible", has_text="Distance").first.wait_for(timeout=25000); page.wait_for_timeout(2000)
        t, _ = blue_pixels(page); check("itinéraire en cours sur A (tracé rendu)", t > 300, f"({t}px)")
        # « déploiement » de la version B pendant que l'utilisateur utilise A
        build("bbbbbbb")
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")  # retour sur l'appli
        ok = False
        for _ in range(60):
            page.wait_for_timeout(500)
            try:
                if (page.evaluate("window.__HEC_BUILD__ || ''") or "").startswith("bbbbbbb"): ok = True; break
            except Exception: pass   # page en cours de rechargement
        check("l'application passe d'elle-même sur la version B, sans action de l'utilisateur", ok, page.evaluate("window.__HEC_BUILD__"))
        page.wait_for_selector("canvas.maplibregl-canvas", timeout=30000)
        try:
            page.locator("span:visible", has_text="Distance").first.wait_for(timeout=25000); page.wait_for_timeout(2500)
            t, _ = blue_pixels(page, tag="update_after")
            check("itinéraire retrouvé après la mise à jour (destination + tracé)", t > 300 and page.locator("[role=region] :visible", has_text="Section Informatique").count() > 0, f"({t}px)")
        except Exception as e:
            check("itinéraire retrouvé après la mise à jour", False, str(e)[:80])
        # l'identifiant de build est lisible par tous dans le menu « Plus »
        page.locator("nav.fixed button", has_text="Plus").first.click(); page.wait_for_timeout(700)
        txt = page.locator("[data-build-id]:visible").first.inner_text()
        check("menu « Plus » affiche l'identifiant de build", "bbbbbbb" in txt, txt)
        b.close()
finally:
    srv.shutdown()
print(f"\nTOTAL : {sum(RES)}/{len(RES)} OK"); sys.exit(0 if all(RES) else 1)
