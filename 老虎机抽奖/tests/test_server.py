"""Run with python3 -B -m unittest discover -s tests -v from the app directory."""

from datetime import datetime
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from threading import Thread
import unittest
from urllib.parse import quote


APP_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP_ROOT))
from server import LotteryServer, open_server  # noqa: E402


class ServerTests(unittest.TestCase):
    def setUp(self):
        test_parent = os.environ.get("LOTTERY_TEST_TMP", APP_ROOT)
        temporary = tempfile.TemporaryDirectory(prefix="lottery-test-", dir=test_parent)
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        shutil.copyfile(APP_ROOT / "index.html", self.root / "index.html")
        self.server = LotteryServer(("127.0.0.1", 0), self.root)
        self.addCleanup(self.server.server_close)
        thread = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, method, path, body=None, headers=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def json_request(self, method, path, payload=None, status=200):
        body = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        actual, headers, response = self.request(method, path, body, {"Content-Type": "application/json"})
        self.assertEqual(actual, status, response)
        self.assertEqual(headers["Content-Type"], "application/json; charset=utf-8")
        self.assertEqual(headers["Cache-Control"], "no-store")
        return json.loads(response)

    def test_health(self):
        health = self.json_request("GET", "/api/health")
        self.assertEqual(
            {key: health[key] for key in ("ok", "version", "server")},
            {"ok": True, "version": "2.0.0", "server": "python"},
        )
        self.assertIsNotNone(datetime.fromisoformat(health["time"]).tzinfo)

    def test_prizes_round_trip_preserves_blacklist_and_normalizes(self):
        self.assertEqual(self.json_request("GET", "/api/prizes"), [])
        blacklist = [3, "04", "研发组", 3, -1, "", " 9 "]
        payload = [
            {"id": "12", "name": " 三等奖 ", "count": "6", "drawCount": 9, "blacklist": blacklist, "extra": True},
            {"name": "特等奖", "count": -6, "drawCount": -2},
        ]
        self.assertEqual(self.json_request("POST", "/api/prizes", payload), {"ok": True, "count": 2})
        normalized = [
            {"id": 12, "name": "三等奖", "count": 6, "drawCount": 5, "blacklist": blacklist},
            {"id": 2, "name": "特等奖", "count": 0, "drawCount": 0, "blacklist": []},
        ]
        self.assertEqual(self.json_request("GET", "/api/prizes"), normalized)
        self.assertEqual(json.loads((self.root / "prizes.json").read_text(encoding="utf-8")), normalized)
        self.assertEqual(self.json_request("POST", "/api/prizes", []), {"ok": True, "count": 0})
        self.assertEqual(self.json_request("GET", "/api/prizes"), [])

    def test_prizes_reject_invalid_json_and_types_without_changing_file(self):
        self.json_request("POST", "/api/prizes", [{"name": "奖项", "blacklist": []}])
        original = (self.root / "prizes.json").read_bytes()
        for body in (b"{broken", b"{}", b"[null]", b'[{"blacklist":[true]}]', b'[{"count":NaN}]', b"\xff"):
            with self.subTest(body=body):
                status, _, response = self.request("POST", "/api/prizes", body)
                self.assertEqual(status, 400, response)
                self.assertEqual((self.root / "prizes.json").read_bytes(), original)

    def test_state_round_trip(self):
        self.assertEqual(self.json_request("GET", "/api/state"), {"exists": False})
        self.assertFalse((self.root / "data").exists())
        snapshot = {
            "participants": [{"id": "20260001", "name": "林晓晓", "group": 2}],
            "winners": [{"id": "20260001"}],
            "history": [{"prizeId": 1}],
            "settings": {"allowRepeatWinner": False},
            "updatedAt": "old",
            "extra": {"custom": ["原值"]},
        }
        saved = self.json_request("POST", "/api/state", snapshot)
        self.assertTrue(saved["ok"])
        self.assertIsNotNone(datetime.fromisoformat(saved["updatedAt"]).tzinfo)
        expected = {**snapshot, "updatedAt": saved["updatedAt"]}
        self.assertEqual(self.json_request("GET", "/api/state"), expected)
        self.json_request("POST", "/api/state", [], status=400)
        self.assertEqual(self.json_request("GET", "/api/state"), expected)
        self.assertEqual(self.request("GET", "/data/state.json")[0], 403)

    def test_backup_round_trip_and_traversal(self):
        self.assertEqual(self.json_request("GET", "/api/backups"), [])
        payload = {"state": {"participants": []}, "prizes": [{"name": "奖品"}]}
        created = self.json_request("POST", "/api/backups", payload)
        self.assertTrue(created["ok"])
        self.assertRegex(created["name"], r"^backup_\d{8}_\d{6}(?:_\d+)?\.json$")
        listing = self.json_request("GET", "/api/backups")
        self.assertEqual([entry["name"] for entry in listing], [created["name"]])
        self.assertGreater(listing[0]["size"], 0)
        self.assertIsNotNone(datetime.fromisoformat(listing[0]["updatedAt"]).tzinfo)
        self.assertEqual(self.json_request("GET", "/api/backups/" + created["name"]), payload)
        for name in ("../state.json", "%2e%2e%2fstate.json", "nested%2Fstate.json", "a%5Cb.json", "a.txt"):
            with self.subTest(name=name):
                self.assertIn(self.request("GET", "/api/backups/" + name)[0], (400, 403, 404))
        self.json_request("GET", "/api/backups/missing.json", status=404)

    def test_automatic_backup_and_retention(self):
        state = {"participants": [], "winners": [], "history": [], "settings": {}}
        self.json_request("POST", "/api/state", state)
        self.json_request("POST", "/api/prizes", [{"name": "年会奖"}])
        names = [self.json_request("POST", "/api/backups")["name"] for _ in range(31)]
        self.assertEqual(len(set(names)), 31)
        listing = self.json_request("GET", "/api/backups")
        self.assertEqual([entry["name"] for entry in listing], list(reversed(names[1:])))
        self.assertEqual(self.json_request("GET", "/api/backups/" + names[-1]), {
            "state": self.json_request("GET", "/api/state"),
            "prizes": self.json_request("GET", "/api/prizes"),
        })
        self.json_request("GET", "/api/backups/" + names[0], status=404)

    def test_photowall_filters_sorts_and_encodes_names(self):
        self.assertEqual(self.json_request("GET", "/api/photowall"), [])
        directory = self.root / "photowall"
        directory.mkdir()
        pictures = ["A.PNG", "team #2.webp", "合照 1.jpeg", "活动.gif", "相片.jpg"]
        for name in pictures + ["notes.txt", "vector.svg"]:
            (directory / name).write_bytes(b"example")
        (directory / "directory.png").mkdir()
        self.assertEqual(self.json_request("GET", "/api/photowall"), [
            "/photowall/" + quote(name) for name in sorted(pictures)
        ])
        self.assertEqual(self.request("GET", "/photowall/" + quote(pictures[2]))[2], b"example")

    def test_static_index_mime_types_and_traversal(self):
        status, headers, body = self.request("GET", "/index.html")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "text/html; charset=utf-8")
        self.assertEqual(body, (self.root / "index.html").read_bytes())
        self.assertEqual(self.request("GET", "/")[2], body)
        status, headers, head_body = self.request("HEAD", "/index.html")
        self.assertEqual(status, 200)
        self.assertEqual(int(headers["Content-Length"]), len(body))
        self.assertEqual(head_body, b"")
        for ext, mime in {
            "css": "text/css", "js": "application/javascript", "json": "application/json",
            "webmanifest": "application/manifest+json", "mp3": "audio/mpeg", "wav": "audio/wav",
            "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif",
            "webp": "image/webp", "svg": "image/svg+xml", "ico": "image/x-icon",
        }.items():
            name = f"测试资源.{ext}"
            (self.root / name).write_bytes(b"fixture")
            actual, headers, _ = self.request("GET", "/" + quote(name))
            with self.subTest(extension=ext):
                self.assertEqual(actual, 200)
                self.assertEqual(headers["Content-Type"].split(";")[0], mime)
        for path in ("/../server.py", "/%2e%2e/server.py", "/%2e%2e%5cserver.py"):
            with self.subTest(path=path):
                self.assertEqual(self.request("GET", path)[0], 403)

    def test_static_symlink_cannot_escape_root(self):
        link = self.root / "secret.txt"
        try:
            link.symlink_to(APP_ROOT / "server.py")
        except (NotImplementedError, OSError):
            self.skipTest("Symlink creation is unavailable")
        self.assertEqual(self.request("GET", "/secret.txt")[0], 403)

    def test_port_falls_forward_when_occupied(self):
        with open_server("127.0.0.1", self.server.server_port) as fallback:
            self.assertGreater(fallback.server_port, self.server.server_port)
            self.assertLessEqual(fallback.server_port, self.server.server_port + 50)


if __name__ == "__main__":
    unittest.main()
