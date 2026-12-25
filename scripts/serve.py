#!/usr/bin/env python3
"""Local development server for rjWebApp frontend.

Serves the frontend/ directory and transparently resolves extensionless routes
(/ucl, /worldcup, /arcade, /cron, /crypto, /json, /diff) to their respective
.html files, mirroring Apache rewrite rule 3 in frontend/.htaccess.

Quant (ADR-038) is mirrored too: /quant.html and /quant 301 to /quant/
(frontend/.htaccess rule 1), and /quant/* is served from apps/quant/dist/ with
an index.html fallback for deep links (apps/quant/public/.htaccess). Build it
first with `npm --prefix apps/quant run build`. There is no /api proxy here, so
Quant's API calls need the Vite dev server (`npm --prefix apps/quant run dev`).

Usage:
    python scripts/serve.py [port]
"""

from __future__ import annotations

import http.server
import os
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT / "frontend"
QUANT_DIST_DIR = ROOT / "apps" / "quant" / "dist"
QUANT_PREFIX = "/quant/"
QUANT_REDIRECTS = frozenset({"/quant", "/quant.html"})


class ExtensionlessHandler(http.server.SimpleHTTPRequestHandler):
    """Serves frontend/ and resolves extensionless HTML requests to .html files."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FRONTEND_DIR), **kwargs)

    def send_head(self):
        parsed = urlparse(self.path)
        if parsed.path in QUANT_REDIRECTS:
            self.send_response(301)
            self.send_header("Location", QUANT_PREFIX + (f"?{parsed.query}" if parsed.query else ""))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        if parsed.path.startswith(QUANT_PREFIX) and not (QUANT_DIST_DIR / "index.html").is_file():
            self.send_error(404, "Quant is not built: run `npm --prefix apps/quant run build`")
            return None
        return super().send_head()

    def translate_path(self, path: str) -> str:
        # Strip query and fragment before path translation
        parsed = urlparse(path)
        clean_path = parsed.path

        if clean_path.startswith(QUANT_PREFIX):
            return self._translate_quant_path(clean_path[len(QUANT_PREFIX) - 1 :])

        translated = super().translate_path(clean_path)

        # If the requested path does not exist and doesn't end with a slash,
        # check if appending .html matches a static file.
        if not os.path.exists(translated) and not clean_path.endswith("/"):
            candidate = translated + ".html"
            if os.path.isfile(candidate):
                return candidate

        return translated

    def _translate_quant_path(self, sub_path: str) -> str:
        # Resolve against apps/quant/dist/ with the base class's traversal-safe logic.
        frontend_dir = self.directory
        self.directory = str(QUANT_DIST_DIR)
        try:
            translated = super().translate_path(sub_path)
        finally:
            self.directory = frontend_dir
        # SPA fallback: anything that is not a real file or directory is a client route.
        if not os.path.exists(translated):
            return str(QUANT_DIST_DIR / "index.html")
        return translated


def run(port: int = 8080, host: str = "127.0.0.1") -> None:
    server_address = (host, port)
    httpd = http.server.HTTPServer(server_address, ExtensionlessHandler)
    print(f"Serving frontend/ at http://{host}:{port}/")
    print("Extensionless routes (/ucl, /cron, etc.) automatically mapped to .html")
    print("Quant: /quant.html -> /quant/, served from apps/quant/dist/")
    print("Press Ctrl+C to stop.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        httpd.server_close()


if __name__ == "__main__":
    port_arg = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 8080
    run(port=port_arg)
