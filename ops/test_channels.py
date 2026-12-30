import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import Mock

from channels import Controller, DATABASE, read_request


class ChannelTests(unittest.TestCase):
    """Exercise real on-disk transitions with a fake container runtime."""

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.host = Controller(Path(directory.name).resolve())
        self.data = self.host.data
        (self.data / "uploads").mkdir(parents=True)
        (self.data / "uploads" / "asset").write_bytes(b"original")
        (self.data / "athena.config.json").write_text("{}")
        self.write("CREATE TABLE moments(id TEXT PRIMARY KEY)")
        self.stable = dict(id="stable-id", version="v1", format="1", channel="stable")
        self.preview = dict(id="preview-id", version="v2-exp", format="1", channel="experimental")
        self.host.save(active=self.stable, paused=False)
        self.host.container = lambda: {"Image": self.host.current["active"]["id"]}
        self.host.docker = Mock(return_value="container-id")
        self.host.ensure_image = Mock()
        self.host.image = Mock(return_value=self.preview)
        self.host.start = Mock()

    def write(self, sql):
        connection = sqlite3.connect(self.data / DATABASE)
        try:
            with connection:
                connection.execute(sql)
        finally:
            connection.close()

    def test_rollback_keeps_writes_and_pins_exact_stable_image(self):
        self.host.change({"action": "experimental"})
        self.assertTrue(self.host.publish()["canRollback"])
        self.write("INSERT INTO moments VALUES ('recent')")
        self.host.change({"action": "rollback"})
        self.host.start.assert_called_with(self.stable)
        self.assertTrue(self.host.publish()["paused"])
        with self.assertRaises(sqlite3.IntegrityError):
            self.write("INSERT INTO moments VALUES ('recent')")

    def test_preview_must_have_something_new_before_stopping_stable(self):
        self.host.save(active=dict(self.stable, version="v2.40.0", source="app", revision="current"))
        for preview in [
            dict(self.preview, version="v2.39.1-exp.1.2"),
            dict(self.preview, version="v2.40.0-exp.1.2", source="app"),
            dict(self.preview, version="v2.40.0-exp.1.2", revision="current"),
            dict(self.preview, version="2.40.0"),
        ]:
            self.host.image.return_value = preview
            self.host.refresh_preview()
            self.assertFalse(self.host.publish()["experimentalAvailable"])
            self.host.change({"action": "experimental"})
            self.host.start.assert_not_called()
            self.host.ensure_image.assert_not_called()
            self.assertNotIn(("stop", "athena-server"), [call.args for call in self.host.docker.mock_calls])
        self.host.image.return_value = dict(self.preview, version="v2.40.0-exp.3.1", source="new")
        self.host.refresh_preview()
        self.assertTrue(self.host.publish()["experimentalAvailable"])
        self.host.change({"action": "experimental"})
        self.host.start.assert_called_once()

    def test_promotion_retains_the_same_library(self):
        self.host.change({"action": "experimental"})
        self.write("INSERT INTO moments VALUES ('work')")
        promoted = dict(self.stable, version="v2", id="approved")
        self.host.image.return_value = promoted
        self.host.change({"action": "stable"})
        self.assertEqual(self.host.current["active"], promoted)
        with self.assertRaises(sqlite3.IntegrityError):
            self.write("INSERT INTO moments VALUES ('work')")

    def test_restore_checks_confirmation_then_preserves_corrupt_library(self):
        self.host.change({"action": "experimental"})
        point = self.host.publish()["recoveryAt"]
        (self.data / "uploads" / "asset").write_bytes(b"new")
        (self.data / "athena.config.json").write_text('{"backup":{}}')
        (self.data / DATABASE).write_bytes(b"unreadable")
        with self.assertRaises(ValueError):
            self.host.change({"action": "recover", "recoveryAt": "yesterday"})
        self.host.change({"action": "recover", "recoveryAt": point})
        self.assertEqual((self.data / "uploads" / "asset").read_bytes(), b"original")
        self.assertEqual((self.data / "athena.config.json").read_text(), "{}")
        emergency, = self.host.storage.glob("emergency-*")
        self.assertEqual((emergency / DATABASE).read_bytes(), b"unreadable")
        self.assertEqual((emergency / "uploads" / "asset").read_bytes(), b"new")
        self.write("INSERT INTO moments VALUES ('recovered')")

    def test_tampered_snapshot_rejected_before_stop(self):
        self.host.change({"action": "experimental"})
        point = self.host.publish()["recoveryAt"]
        (self.host.storage / point.replace(":", "") / "data" / "uploads" / "asset").unlink()
        self.host.docker.reset_mock()
        with self.assertRaises(ValueError):
            self.host.change({"action": "recover", "recoveryAt": point})
        self.assertNotIn(("stop", "athena-server"), [call.args for call in self.host.docker.mock_calls])

    def test_failed_health_check_restarts_previous_version(self):
        self.host.start.side_effect = [RuntimeError("unhealthy"), None]
        with self.assertRaises(RuntimeError):
            self.host.change({"action": "experimental"})
        self.host.start.assert_called_with(self.stable)
        self.assertTrue(self.host.publish()["paused"])
        self.assertFalse(self.host.journal.exists())

    def test_incompatible_image_leaves_library_running(self):
        self.host.image.return_value = dict(self.preview, format="2")
        with self.assertRaises(ValueError):
            self.host.change({"action": "experimental"})
        self.host.start.assert_not_called()
        self.assertFalse(self.host.journal.exists())

    @unittest.skipUnless(os.name == "posix", "Linux host controller")
    def test_stale_or_linked_requests_are_not_executed(self):
        command = self.host.control / "request.json"
        command.write_text(json.dumps({"action": "experimental"}))
        self.assertEqual(read_request(command)["action"], "experimental")
        os.utime(command, (1, 1))
        with self.assertRaises(ValueError):
            read_request(command)
        command.unlink()
        command.symlink_to(self.host.state)
        with self.assertRaises(OSError):
            read_request(command)
