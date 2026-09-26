#!/usr/bin/env python3
"""Local development server for rjWebApp frontend.

Serves the frontend/ directory and transparently resolves extensionless routes
(/ucl, /worldcup, /arcade, /cron, /crypto, /json, /diff) to their respective
.html files, mirroring Apache rewrite rule 3 in frontend/.htaccess.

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


class ExtensionlessHandler(http.server.SimpleHTTPRequestHandler):
    """Serves frontend/ and resolves extensionless HTML requests to .html files."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FRONTEND_DIR), **kwargs)

    def translate_path(self, path: str) -> str:
        # Strip query and fragment before path translation
        parsed = urlparse(path)
        clean_path = parsed.path
        translated = super().translate_path(clean_path)

        # If the requested path does not exist and doesn't end with a slash,
        # check if appending .html matches a static file.
        if not os.path.exists(translated) and not clean_path.endswith("/"):
            candidate = translated + ".html"
            if os.path.isfile(candidate):
                return candidate

        return translated


def run(port: int = 8080, host: str = "127.0.0.1") -> None:
    server_address = (host, port)
    httpd = http.server.HTTPServer(server_address, ExtensionlessHandler)
    print(f"Serving frontend/ at http://{host}:{port}/")
    print("Extensionless routes (/ucl, /cron, etc.) automatically mapped to .html")
    print("Press Ctrl+C to stop.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        httpd.server_close()


if __name__ == "__main__":
    port_arg = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 8080
    run(port=port_arg)
