"""Stand-in for the llama-server binary, started as ``python fake_llama_binary.py <llama args>``.

Serves ``/health`` and ``/props`` (echoing the launch environment and arguments).
"""

from __future__ import annotations

import json
import os
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer


def main(argv: list[str]) -> None:
    if "--crash" in argv:
        sys.exit(3)
    port = int(argv[argv.index("--port") + 1])
    info = {"argv": argv, "cuda_visible_devices": os.environ.get("CUDA_VISIBLE_DEVICES")}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            body = json.dumps(info if self.path == "/props" else {"status": "ok"}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args: object) -> None:
            pass

    HTTPServer(("127.0.0.1", port), Handler).serve_forever()


if __name__ == "__main__":
    main(sys.argv[1:])
