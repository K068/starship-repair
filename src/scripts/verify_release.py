"""Check and start the just-built local release in an isolated non-ASCII path."""

import argparse
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile

from package_release import NAME, ROOT, VERSION


def verify(output, node, chromium):
    archive = output / (NAME + ".zip")
    expected = (output / "SHA256SUMS.txt").read_text().split()
    if expected != [sha256(archive.read_bytes()).hexdigest(), archive.name]:
        raise ValueError("Release checksum does not match")
    with tempfile.TemporaryDirectory(prefix="星际抢修 测试 ") as tmp:
        app = Path(tmp) / NAME
        with ZipFile(archive) as bundle:
            if not all(
                p.startswith(NAME + "/") and ".." not in Path(p).parts and ".env" not in Path(p).parts
                for p in bundle.namelist()
            ):
                raise ValueError("Unexpected release layout")
            bundle.extractall(tmp)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        base = f"http://127.0.0.1:{port}"
        with tempfile.TemporaryFile() as log:
            server = subprocess.Popen(
                [node, str(app / "start.mjs")],
                cwd=tmp,
                env={**os.environ, "NODE_PATH": "", "PORT": str(port), "GAME_TIME_SCALE": "4"},
                stdout=log,
                stderr=subprocess.STDOUT,
            )
            try:
                for _ in range(100):
                    if server.poll() is not None:
                        log.seek(0)
                        raise RuntimeError(log.read().decode(errors="replace"))
                    try:
                        with urlopen(base + "/health", timeout=1) as response:
                            health = json.load(response)
                        break
                    except OSError:
                        time.sleep(0.1)
                else:
                    raise TimeoutError("Game did not start")
                if not (health["ok"] and health["version"] == VERSION and health["rooms"] == 0):
                    raise ValueError(health)
                with urlopen(base + "/", timeout=5) as response:
                    html = response.read().decode()
                assets = re.findall(r'(?:src|href)="(/assets/[^"]+)"', html)
                if not assets or "星际破船抢修队" not in html:
                    raise ValueError("Game entry page missing")
                for path in assets + [
                    "/voice-capture.js",
                    "/THIRD-PARTY.txt",
                    "/LICENSE-SmileySans.txt",
                    "/sfx/quiet/CREDITS.txt",
                ]:
                    with urlopen(base + path, timeout=5) as response:
                        if not response.read():
                            raise ValueError(f"Missing {path}")
                print(f"OK  {archive.name}  SHA256, health, startup, web assets and notices", flush=True)
                if chromium:
                    for test in ["test_browser.py", "test_voice.py"]:
                        subprocess.run(
                            [sys.executable, test, "--game-port", str(port), "--chromium", chromium],
                            cwd=ROOT,
                            check=True,
                        )
            finally:
                server.terminate()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
                    raise
            if os.name == "posix" and server.returncode != 0:
                raise RuntimeError(f"Unexpected shutdown code {server.returncode}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT.parent / "dist/release")
    parser.add_argument("--node", default="node")
    parser.add_argument("--chromium", help="Also run the Playwright browser and voice suites")
    args = parser.parse_args()
    verify(args.output.resolve(), args.node, args.chromium)
