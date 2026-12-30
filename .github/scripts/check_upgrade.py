"""Exercise both server builds against a disposable library, including a real restore."""

import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.error import URLError
from urllib.request import HTTPCookieProcessor, Request, build_opener


@contextmanager
def running(binary, directory):
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
    client = build_opener(HTTPCookieProcessor(CookieJar()))

    def request(path, data=None, method=None):
        payload = json.dumps(data).encode() if data is not None else None
        url = f"http://127.0.0.1:{port}/api/v1/{path}"
        with client.open(Request(url, payload, {"Content-Type": "application/json"}, method=method),
                         timeout=5) as response:
            return json.load(response)

    print(f"Starting {binary.name}", flush=True)
    environment = dict(os.environ, PORT=str(port), DB_PATH=str(directory / "library.db"),
                       UPLOADS_PATH=str(directory / "uploads"), BACKUP_INTERVAL="0")
    process = subprocess.Popen([binary], cwd=directory, env=environment)
    try:
        for _ in range(150):
            if process.poll() is not None:
                raise RuntimeError(f"{binary} exited during startup")
            try:
                if request("health")["status"] == "ok":
                    break
            except URLError:
                pass
            time.sleep(0.1)
        else:
            raise TimeoutError(f"{binary} did not become healthy")
        path = "register" if request("setup")["needs_setup"] else "login"
        request(f"auth/{path}", {"username": "owner", "password": "test-only-password"})
        yield request
    finally:
        process.terminate()
        process.wait(timeout=10)
    # A successful API response alone cannot rule out damaged indexes or
    # foreign keys after the next startup replays the SQLite journal.
    connection = sqlite3.connect(f"{(directory / 'library.db').as_uri()}?mode=rw", uri=True)
    try:
        assert connection.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
    finally:
        connection.close()


def exercise(stable, candidate, directory):
    with running(stable, directory) as request:
        archive = request("archives", {"name": "Source"})
        moment = request("moments", {"archive_id": archive["id"], "title": "Before", "content": "Keep"})
        moment_path = "moments/" + moment["id"]
        backup = request("backups", {})

    with running(candidate, directory) as request:
        assert request(moment_path)["title"] == "Before"
        destination = request("archives", {"name": "Destination"})
        request(moment_path, {"archive_id": destination["id"]}, "PATCH")
        canvas = request("canvases", {"title": "Experimental"})
        canvas_path = "canvases/" + canvas["id"]
        # The older server must preserve even the kinds it cannot create.
        request(canvas_path + "/nodes", {"kind": "moment-ref", "content": moment["id"]})
        request(canvas_path + "/nodes", {"kind": "agenda-ref", "content": "all"})

    # Older clients may not understand a new node, but editing other content
    # must leave it and the updated Moment usable when we upgrade again.
    with running(stable, directory) as request:
        assert request(moment_path)["archive_id"] == destination["id"]
        request(moment_path, {"title": "Edited on Stable"}, "PATCH")
        request(canvas_path, {"title": "Still here"}, "PATCH")

    with running(candidate, directory) as request:
        updated = request(moment_path)
        assert updated["title"] == "Edited on Stable" and updated["content"] == "Keep"
        assert updated["archive_id"] == destination["id"]
        canvas = request(canvas_path)
        assert canvas["title"] == "Still here"
        assert sorted((node["kind"], node["content"]) for node in canvas["nodes"]) == [
            ("agenda-ref", "all"), ("moment-ref", moment["id"]),
        ]
        request("backups/" + backup["name"] + "/restore", {})

    with running(stable, directory) as request:
        restored = request(moment_path)
        assert restored["archive_id"] == archive["id"] and restored["title"] == "Before"
        assert not request("canvases")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run upgrade checks without Python optimization")
    with tempfile.TemporaryDirectory(prefix="athena-check-") as temporary:
        exercise(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), Path(temporary))
