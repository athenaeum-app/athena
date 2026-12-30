"""Host-side Athena channel controller. See docs/release-channels.md."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time


REPOSITORY = "ghcr.io/athenaeum-app/athena"
TAGS = {"stable": "latest", "experimental": "experimental"}
SERVER = "athena-server"
DATABASE = "athenaeum.db"


def write_json(path, value):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as output:
        json.dump(value, output)
        output.flush()
        os.fsync(output.fileno())
    os.replace(output.name, path)


def read_request(path):
    # The web process can write here. Never follow a link, block on a pipe
    # or let a request supply a path, image name, URL or Docker argument.
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, flags), "rb") as request:
        info = os.fstat(request.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 <= time.time() - info.st_mtime <= 120:
            raise ValueError("Stale or invalid channel request")
        data = request.read(4097)
        if len(data) > 4096:
            raise ValueError("Channel request too large")
        return json.loads(data)


def check_library(data):
    database = data / DATABASE
    if not database.is_file() or (data / "RESTORE_PENDING").exists():
        raise ValueError("Expected a complete library without a pending restore")
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as connection:
        if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("Database integrity check failed")
        if connection.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Broken database references")
        connection.execute("SELECT id FROM moments LIMIT 1")


def inventory(data):
    files = {}
    for path in data.rglob("*"):
        if path.is_symlink() or not (path.is_file() or path.is_dir()):
            raise ValueError("Unsupported file in data directory")
        # SQLite recreates the shared memory file and may change it on a read.
        if path.is_file() and path != data / (DATABASE + "-shm"):
            digest = hashlib.sha256()
            with path.open("rb") as source:
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(block)
            files[str(path.relative_to(data))] = digest.hexdigest()
    return files


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def distinct_preview(stable, preview):
    if not preview or preview["format"] != stable["format"]:
        return False
    for key in ("id", "revision", "source"):
        if stable.get(key) and stable[key] == preview.get(key):
            return False
    # A preview is stamped with the Stable version it branched from.
    # After promotion the registry can still point to that older branch.
    base = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)-exp\..+", preview["version"])
    current = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", stable["version"])
    if base and current:
        return tuple(map(int, base.groups())) >= tuple(map(int, current.groups()))
    return stable["version"].lstrip("v") != preview["version"].lstrip("v")


class Controller:
    def __init__(self, root):
        self.preview = None
        self.root = root
        self.control = root / "channel-control"
        self.storage = root / ".athena-recovery"
        self.data = root / "data"
        self.state = self.storage / "state.json"
        self.journal = self.storage / "pending.json"
        for directory in (self.control, self.storage):
            directory.mkdir(mode=0o700, exist_ok=True)
        self.current = json.loads(self.state.read_text()) if self.state.exists() else {}

    def docker(self, *args, image=""):
        return subprocess.run(
            ["docker", *args], cwd=self.root, text=True, stdout=subprocess.PIPE,
            env={**os.environ, "ATHENA_IMAGE": image}, check=True,
        ).stdout.strip()

    def image(self, reference, channel, legacy=False):
        image = json.loads(self.docker("image", "inspect", reference))[0]
        config = image["Config"]
        labels = config.get("Labels") or {}
        # A pre-channel Stable is trusted only on adoption and when its
        # exact image is still the recorded recovery point.
        point = self.current.get("stable")
        if channel == "stable" and point and point["image"]["id"] == image["Id"]:
            legacy = True
        generation = labels.get("org.athenaeum.rollback-format", "1" if legacy else "")
        declared = next((entry.partition("=")[2] for entry in config["Env"]
                         if entry.startswith("ATHENA_RELEASE_CHANNEL=")), "stable")
        if not generation.isdecimal() or channel != declared:
            raise ValueError("Unexpected channel or missing rollback format")
        return dict(channel=channel, id=image["Id"], format=generation,
                    revision=labels.get("org.opencontainers.image.revision"),
                    source=labels.get("org.athenaeum.application"),
                    version=labels.get("org.athenaeum.version") or image["Id"][:19])

    def container(self):
        container = json.loads(self.docker("container", "inspect", SERVER))[0]
        mounts = {mount["Destination"]: mount["Source"] for mount in container["Mounts"]}
        if (mounts.get("/app/data") != str(self.data) or self.data.is_symlink()
                or any(path.startswith("/app/data/") for path in mounts)
                or "DB_PATH=/app/data/athenaeum.db" not in container["Config"]["Env"]
                or "UPLOADS_PATH=/app/data/uploads" not in container["Config"]["Env"]):
            raise ValueError("Server must use the local data directory")
        return container

    def ensure_image(self, image):
        identifier = image["id"]
        if not re.fullmatch("sha256:[a-f0-9]{64}", identifier):
            raise ValueError("Invalid image ID")
        archive = self.storage / (identifier[7:] + ".tar")
        tag = "athena-local:" + identifier[7:]
        if archive.exists():
            if self.docker("image", "ls", "--quiet", "--no-trunc", tag) == identifier:
                return tag
            self.docker("image", "load", "--input", archive)
        else:
            self.docker("image", "save", "--output", archive.with_suffix(".partial"), identifier)
            archive.with_suffix(".partial").replace(archive)
        self.docker("image", "tag", identifier, tag)
        return tag

    def start(self, image):
        if not (self.data / DATABASE).is_file():
            raise ValueError("Refusing to start an empty library")
        self.docker("compose", "-f", "docker-compose.channels.yml", "up", "-d",
                    "--wait", "--wait-timeout", "90", "athena", image=self.ensure_image(image))
        if self.container()["Image"] != image["id"]:
            raise ValueError("Unexpected running image")
        check_library(self.data)
        self.docker("exec", SERVER, "wget", "-qO", "/dev/null", "http://127.0.0.1:8080/")

    def publish(self, busy=False):
        active = self.current["active"]
        stable = self.current.get("stable")
        status = dict(channel=active["channel"], version=active["version"], busy=busy,
                      paused=self.current.get("paused", False), error=self.current.get("error", ""),
                      canRollback=bool(stable and stable["image"]["format"] == active["format"]
                                       and stable["image"]["id"] != active["id"]))
        if active["channel"] == "stable":
            status["experimentalAvailable"] = distinct_preview(active, self.preview)
        if stable:
            status.update(stableVersion=stable["image"]["version"], recoveryAt=stable["at"])
        write_json(self.control / "status.json", status)
        return status

    def save(self, **changes):
        updated = {**self.current, **changes}
        write_json(self.state, updated)
        self.current = updated

    def snapshot(self, image):
        check_library(self.data)
        at = timestamp()
        destination = self.storage / at.replace(":", "")
        files = inventory(self.data)
        # No writes while the server is stopped. This includes WAL pages,
        # runtime configuration and assets alongside the database.
        shutil.copytree(self.data, destination / "data", symlinks=True)
        if files != inventory(destination / "data"):
            raise ValueError("Incomplete recovery point")
        check_library(destination / "data")
        write_json(destination / "manifest.json", dict(image=image, files=files))
        return dict(at=at, image=image)

    def prepare_restore(self, stable, staging):
        source = self.storage / stable["at"].replace(":", "")
        manifest = json.loads((source / "manifest.json").read_text())
        if manifest["image"] != stable["image"]:
            raise ValueError("Mismatched recovery image")
        shutil.copytree(source / "data", staging, symlinks=True)
        if inventory(staging) != manifest["files"]:
            raise ValueError("Damaged recovery point")
        check_library(staging)

    def undo_interruption(self):
        (self.control / "request.json").unlink(missing_ok=True)
        interrupted = json.loads(self.journal.read_text())
        emergency = self.storage / interrupted["emergency"]
        if emergency.exists():
            if self.data.exists():
                if self.docker("ps", "--all", "--quiet", "--filter", "name=^/athena-server$"):
                    self.docker("stop", SERVER)
                self.data.rename(self.storage / ("failed-" + timestamp().replace(":", "")))
            emergency.rename(self.data)
        previous = interrupted["previous"]
        self.start(previous)
        self.save(active=previous, paused=True, error="Update interrupted. Previous software restored.")
        self.journal.unlink()

    def refresh_preview(self):
        self.preview = None
        if self.current["active"]["channel"] != "stable":
            return
        reference = REPOSITORY + ":" + TAGS["experimental"]
        try:
            self.docker("pull", reference)
            self.preview = self.image(reference, "experimental")
        except (subprocess.CalledProcessError, ValueError):
            # Missing previews must never interrupt Stable updates.
            print("Experimental unavailable. Will check again next hour.", file=sys.stderr, flush=True)

    def change(self, request, initial=False):
        action = request["action"]
        previous = self.current["active"]
        stable = self.current.get("stable")
        if initial:
            candidate = previous
        elif action in TAGS:
            reference = REPOSITORY + ":" + TAGS[action]
            self.docker("pull", reference)
            candidate = self.image(reference, action)
            if action == "experimental" and previous["channel"] == "stable":
                self.preview = candidate
                if previous["format"] != candidate["format"]:
                    raise ValueError("Incompatible rollback format")
                if not distinct_preview(previous, candidate):
                    return
            if previous["id"] == candidate["id"]:
                if previous != candidate:
                    self.save(active=candidate)
                if self.current.get("paused") or self.current.get("error"):
                    self.save(paused=False, error="")
                return
        elif action in ("rollback", "recover") and stable:
            candidate = stable["image"]
            if action == "recover" and request.get("recoveryAt") != stable["at"]:
                raise ValueError("Recovery timestamp must match the current recovery point")
        else:
            raise ValueError("Unsupported channel request")
        if action != "recover" and previous["format"] != candidate["format"]:
            raise ValueError("Incompatible rollback format")
        exists = self.docker("ps", "--all", "--quiet", "--filter", "name=^/athena-server$")
        if exists:
            running = self.container()["Image"]
            if running != previous["id"] and not (action == "recover" and self.journal.exists()):
                raise ValueError("Server changed outside the channel controller")
        self.ensure_image(previous)
        self.ensure_image(candidate)
        staging = self.storage / ("staging-" + timestamp().replace(":", ""))
        emergency = self.storage / ("emergency-" + timestamp().replace(":", ""))
        if action == "recover":
            self.prepare_restore(stable, staging)
        write_json(self.journal, dict(previous=previous, emergency=emergency.name))
        try:
            if exists:
                self.docker("stop", SERVER)
            if action == "recover":
                if self.data.exists():
                    self.data.rename(emergency)
                staging.rename(self.data)
            else:
                point = self.snapshot(previous)
                if previous["channel"] == "stable":
                    self.save(stable=point)
            self.start(candidate)
            self.save(active=candidate, paused=action in ("rollback", "recover"), error="")
            self.journal.unlink()
        except Exception:
            # Never rewind data for an automatic rollback. The format check
            # above is required for the old server to safely reopen it.
            self.undo_interruption()
            raise

    def initialize(self):
        if self.current:
            raise ValueError("Already initialized")
        container = self.container()
        if container["Config"]["Image"] != REPOSITORY + ":latest" or container["State"]["Health"]["Status"] != "healthy":
            raise ValueError("Initialize from the healthy Stable Compose server")
        if self.docker("ps", "--quiet", "--filter", "name=^/athena-watchtower$"):
            raise ValueError("Stop the existing Watchtower before initializing")
        image = self.image(container["Image"], "stable", legacy=True)
        self.save(active=image, paused=True)
        self.change({"action": "stable"}, initial=True)
        self.publish()

    def run(self):
        if self.journal.exists():
            self.undo_interruption()
        next_preview = 0
        next_check = 0
        request = self.control / "request.json"
        while True:
            manual = os.path.lexists(request)
            if manual or (time.monotonic() >= next_check and not self.current["paused"]):
                self.publish(busy=True)
                try:
                    if manual:
                        try:
                            command = read_request(request)
                        finally:
                            request.unlink(missing_ok=True)
                    else:
                        command = {"action": self.current["active"]["channel"]}
                    self.change(command)
                except Exception as error:
                    print(error, file=sys.stderr, flush=True)
                    if self.journal.exists():
                        raise
                    self.save(paused=True, error="Channel change failed. Check the host controller log.")
                next_check = time.monotonic() + 3600
                next_preview = 0
            if time.monotonic() >= next_preview:
                self.publish()
                self.refresh_preview()
                next_preview = time.monotonic() + 3600
            self.publish()
            time.sleep(5)


def main():
    import fcntl

    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["init", "run", "status", "rollback", "recover", *TAGS])
    parser.add_argument("--confirm", help="Exact recoveryAt value for full recovery")
    args = parser.parse_args()
    os.umask(0o077)
    root = Path(__file__).resolve().parents[1]
    if args.action == "status":
        print(json.dumps(Controller(root).current, indent=2))
        return
    storage = root / ".athena-recovery"
    storage.mkdir(mode=0o700, exist_ok=True)
    with (storage / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        controller = Controller(root)
        if args.action != "init" and not controller.current:
            parser.error("Run init against the existing Stable deployment first")
        if args.action == "init":
            (controller.control / "request.json").unlink(missing_ok=True)
            controller.initialize()
        elif args.action == "run":
            controller.run()
        else:
            # A corrupt live database may prevent an interrupted rollback
            # from starting the old software. Explicit recovery can still
            # replace it after verifying the selected point offline.
            if controller.journal.exists() and args.action != "recover":
                controller.undo_interruption()
            controller.publish(busy=True)
            try:
                # A manual intervention supersedes any queued web action.
                (controller.control / "request.json").unlink(missing_ok=True)
                controller.change({"action": args.action, "recoveryAt": args.confirm})
            finally:
                controller.publish()


if __name__ == "__main__":
    main()
