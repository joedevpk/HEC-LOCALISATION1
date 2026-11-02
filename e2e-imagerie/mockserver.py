"""Petit serveur HTTP local : build statique + fixtures Supabase + source imagerie SYNTHÉTIQUE (damier d'1 pixel)."""
import http.server, socketserver, threading, mimetypes, json, os, io
import numpy as np
from PIL import Image
from harness import TABLES, ORS_OK

def checker_png(ts):
    a = (np.indices((ts, ts)).sum(axis=0) % 2 * 255).astype(np.uint8)
    b = io.BytesIO(); Image.fromarray(a, "L").convert("RGB").save(b, "PNG"); return b.getvalue()

class MockServer:
    def __init__(self, dist, port, tile_size=256, tile_maxzoom=17):
        self.dist, self.port, self.ts, self.maxz = dist, port, tile_size, tile_maxzoom
        self.tile_requests = []              # (z) des tuiles servies en 200
        self.tile = checker_png(tile_size)
        outer = self
        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def _send(self, code, body, ctype="application/json"):
                b = body if isinstance(body, bytes) else body.encode()
                self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(b)))
                self.send_header("Cache-Control", "no-cache"); self.send_header("Access-Control-Allow-Origin", "*"); self.end_headers(); self.wfile.write(b)
            def do_OPTIONS(self): self._send(204, b"")
            def do_POST(self):
                self.rfile.read(int(self.headers.get("Content-Length") or 0)); self._send(200, json.dumps(ORS_OK))
            def do_GET(self):
                path = self.path.split("?")[0]
                if path.startswith("/t/"):
                    z = int(path.split("/")[3])
                    if z > outer.maxz: return self._send(404, b"", "image/png")
                    outer.tile_requests.append(z); return self._send(200, outer.tile, "image/png")
                if path == "/__test/style_sat.json":
                    return self._send(200, json.dumps({"version": 8, "name": "sat-synth",
                        "sources": {"base": {"type": "raster", "tiles": [f"http://127.0.0.1:{outer.port}/t/{outer.ts}/{{z}}/{{x}}/{{y}}.png"],
                                             "tileSize": outer.ts, "maxzoom": outer.maxz}},
                        "layers": [{"id": "bg", "type": "raster", "source": "base", "paint": {"raster-resampling": "nearest", "raster-fade-duration": 0}}]}))
                if "/rest/v1/" in path:
                    rows = TABLES.get(path.split("/rest/v1/")[1], [])
                    one = "vnd.pgrst.object" in (self.headers.get("Accept") or "")
                    return self._send(200, json.dumps(rows[0] if (one and rows) else rows))
                if path.startswith("/auth/v1/"): return self._send(200, "{}")
                f = os.path.join(outer.dist, path.lstrip("/")) if path != "/" else os.path.join(outer.dist, "index.html")
                if not os.path.isfile(f): f = os.path.join(outer.dist, "index.html")
                self._send(200, open(f, "rb").read(), mimetypes.guess_type(f)[0] or "application/octet-stream")
        class S(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True; allow_reuse_address = True
        self.srv = S(("127.0.0.1", port), H); threading.Thread(target=self.srv.serve_forever, daemon=True).start()
    def stop(self): self.srv.shutdown(); self.srv.server_close()
