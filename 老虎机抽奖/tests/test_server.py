"""Run with python3 -B -m unittest discover -s tests -v from the app directory."""

from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.parse import quote


APP_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP_ROOT))
from server import LotteryServer, open_server, write_json  # noqa: E402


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

    def json_request(self, method, path, payload=None, status=200, extra_headers=None):
        body = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        actual, headers, response = self.request(method, path, body, {
            "Content-Type": "application/json", **(extra_headers or {}),
        })
        self.assertEqual(actual, status, response)
        self.assertEqual(headers["Content-Type"], "application/json; charset=utf-8")
        self.assertEqual(headers["Cache-Control"], "no-store")
        return json.loads(response)

    def test_health(self):
        health = self.json_request("GET", "/api/health")
        self.assertEqual(
            {key: health[key] for key in ("ok", "version", "server")},
            {"ok": True, "version": "5.0.0", "server": "python"},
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
        defaults = {"issuedCount": 0, "preset": "standard", "isGrand": False, "posterUrl": "", "excludedIds": []}
        normalized = [
            {**defaults, "id": 12, "name": "三等奖", "totalCount": 6, "count": 6, "drawCount": 5,
             "blacklist": blacklist, "excludedGroups": blacklist},
            {**defaults, "id": 2, "name": "特等奖", "totalCount": 0, "count": 0, "drawCount": 0,
             "blacklist": [], "excludedGroups": []},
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
            "mode": "live", "liveLocked": True, "activeRoundId": "draw-1", "rosterVersion": "roster-1",
            "rehearsalState": {"winners": []},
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

    def test_prize_totals_are_authoritative(self):
        legacy = [{"id": 6, "count": 4, "blacklist": [3]}]
        write_json(self.root / "prizes.json", legacy)
        [prize] = self.json_request("GET", "/api/prizes")
        self.assertEqual((prize["totalCount"], prize["issuedCount"], prize["count"]), (4, 0, 4))
        payload = [{"id": 6, "totalCount": 8, "issuedCount": 3, "count": 999, "preset": "finale",
                    "isGrand": True, "posterUrl": "poster.png", "excludedIds": ["000123"],
                    "excludedGroups": [2, "行政"], "blacklist": [8]}]
        self.json_request("POST", "/api/prizes", payload)
        [prize] = self.json_request("GET", "/api/prizes")
        self.assertEqual(prize, {**payload[0], "name": "", "drawCount": 3, "count": 5, "blacklist": [2, "行政"]})
        self.json_request("POST", "/api/prizes", [{**payload[0], "totalCount": 2}], status=400)
        self.assertEqual(self.json_request("GET", "/api/prizes"), [prize])

    def seed_round(self, **changes):
        self.json_request("POST", "/api/prizes", [{"id": 1, "name": "三等奖", "count": 3}])
        return {
            "roundId": "draw-1", "mode": "live", "prizeId": 1, "prizeName": "三等奖",
            "winners": [
                {"id": "EMP00001", "name": "陈思远", "department": "研发部", "group": 2,
                 "phone": "13812345678", "phoneMasked": "138****5678"},
                {"id": "EMP00002", "name": "顾明", "department": "财务部", "group": 3},
            ],
            "allowRepeatWinner": False, "ruleSummary": "已排除往届中奖者",
            "rosterVersion": "r1", "validPoolCount": 25, **changes,
        }

    def test_concurrent_round_commit_is_idempotent(self):
        self.assertEqual(self.json_request("GET", "/api/rounds"), {"rounds": [], "activeRoundId": None})
        self.assertEqual(self.json_request("GET", "/api/audit"), [])
        payload = self.seed_round()
        with ThreadPoolExecutor(max_workers=5) as workers:
            responses = list(workers.map(
                lambda _: self.json_request("POST", "/api/rounds/commit", payload), range(5)
            ))
        self.assertEqual(sum(not response["duplicate"] for response in responses), 1)
        entry = responses[0]["round"]
        self.assertTrue(all(response["round"] == entry for response in responses))
        self.assertEqual([seat["seatIndex"] for seat in entry["seats"]], [0, 1])
        self.assertTrue(all(seat["status"] == "pending" and not seat["redrawHistory"] for seat in entry["seats"]))
        self.assertEqual(self.json_request("GET", "/api/rounds"), {"rounds": [entry], "activeRoundId": "draw-1"})
        [prize] = self.json_request("GET", "/api/prizes")
        self.assertEqual((prize["totalCount"], prize["issuedCount"], prize["count"]), (3, 2, 1))
        self.assertEqual([event["action"] for event in self.json_request("GET", "/api/audit")], ["commit"])
        self.json_request("POST", "/api/rounds/commit", {**payload, "roundId": "too-many"}, status=400)
        self.assertEqual(self.json_request("GET", "/api/prizes"), [prize])

    def test_rehearsal_does_not_charge_live_inventory(self):
        payload = self.seed_round(mode="rehearsal")
        self.json_request("POST", "/api/rounds/commit", payload)
        [prize] = self.json_request("GET", "/api/prizes")
        self.assertEqual((prize["issuedCount"], prize["count"]), (0, 3))

    def test_attendance_and_single_seat_redraw(self):
        payload = self.seed_round()
        original = self.json_request("POST", "/api/rounds/commit", payload)["round"]
        stock = self.json_request("GET", "/api/prizes")
        path = "/api/rounds/draw-1/"
        for invalid in ({"seatIndex": "0", "status": "present"}, {"seatIndex": 2, "status": "present"},
                        {"seatIndex": False, "status": "present"}, {"seatIndex": 0, "status": "invalid"}):
            self.json_request("POST", path + "attendance", invalid, status=400)
        self.json_request("POST", "/api/rounds/missing/attendance", {"seatIndex": 0, "status": "absent"}, status=404)
        absent = self.json_request("POST", path + "attendance", {"seatIndex": 0, "status": "absent"})["round"]
        self.assertEqual(absent["seats"][0]["status"], "absent")
        replacement = {"id": "EMP00003", "name": "陈思远", "department": "设计部", "group": "A"}
        self.json_request("POST", path + "redraw", {"seatIndex": 0, "replacementWinner": payload["winners"][1]}, status=400)
        redrawn = self.json_request("POST", path + "redraw", {
            "seatIndex": 0, "replacementWinner": replacement, "reason": "现场缺席",
        })["round"]
        self.assertEqual(redrawn["seats"][1], original["seats"][1])
        self.assertEqual(redrawn["seats"][0]["status"], "pending")
        self.assertEqual(redrawn["winners"][0], {**replacement, "phoneMasked": ""})
        [change] = redrawn["seats"][0]["redrawHistory"]
        self.assertEqual(change["previousWinner"], original["seats"][0]["winner"])
        self.assertEqual(change["reason"], "现场缺席")
        self.assertIsNotNone(datetime.fromisoformat(change["replacedAt"]).tzinfo)
        self.assertEqual(self.json_request("GET", "/api/rounds")["rounds"], [redrawn])
        self.assertEqual(self.json_request("GET", "/api/prizes"), stock)
        self.assertEqual([entry["action"] for entry in self.json_request("GET", "/api/audit")],
                         ["commit", "attendance", "redraw"])

    def test_round_transaction_recovers_from_interrupted_audit(self):
        payload = self.seed_round()
        self.json_request("POST", "/api/rounds/commit", {**payload, "roundId": "rehearsal-0", "mode": "rehearsal"})
        [first_event] = self.json_request("GET", "/api/audit")
        recover = self.server.recover_round_transaction
        journal = self.root / "data" / "round-transaction.json"

        def interrupted():
            if journal.exists():
                with (journal.parent / "audit.jsonl").open("ab") as audit:
                    audit.write(b'{"incomplete":')
                raise OSError("Simulated interruption")
            return recover()

        with patch.object(self.server, "recover_round_transaction", side_effect=interrupted):
            self.json_request("POST", "/api/rounds/commit", payload, status=500)
        self.assertTrue(journal.exists())
        status, headers, body = self.request("GET", "/prizes.json")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(json.loads(body)[0]["issuedCount"], 2)
        self.assertFalse(journal.exists())
        self.assertTrue(self.json_request("POST", "/api/rounds/commit", payload)["duplicate"])
        events = self.json_request("GET", "/api/audit")
        self.assertEqual(len(events), 2)
        self.assertEqual(events[0], first_event)
        self.assertEqual(events[1]["roundId"], "draw-1")
        self.assertEqual(self.json_request("GET", "/api/prizes")[0]["issuedCount"], 2)

    def test_stage_role_is_blocked_on_every_mutation(self):
        for path in ("/api/prizes", "/api/state", "/api/backups", "/api/stage", "/api/rounds/commit",
                     "/api/rounds/any/attendance", "/api/rounds/any/redraw", "/api/rounds/future"):
            with self.subTest(path=path):
                self.assertEqual(self.json_request("POST", path, status=403, extra_headers={
                    "x-CoNtRoL-rOlE": "StAgE",
                }), {"ok": False, "error": "Read-only stage cannot mutate state"})
        self.assertFalse((self.root / "data").exists())
        self.assertFalse((self.root / "prizes.json").exists())

    def test_stage_snapshot_is_sanitized_persisted_and_sequenced(self):
        self.assertEqual(self.json_request("GET", "/api/stage"), {"seq": 0, "phase": "idle"})
        payload = {"seq": 999, "phase": "revealing", "participants": [{"name": "候选"}],
                   "stats": {"validPool": 22}, "seats": [{"winner": {
                       "name": "公开姓名", "Phone": "13812345678", "phoneMasked": "138****5678",
                       "department": "设计", "nested": {"raw_phone": "13812345678", "roster": ["其他候选"]},
                   }}]}
        self.assertEqual(self.json_request("POST", "/api/stage", payload), {"ok": True, "seq": 1})
        snap = self.json_request("GET", "/api/stage")
        disk = json.loads((self.root / "data" / "stage.json").read_text(encoding="utf-8"))
        self.assertEqual(disk, snap)
        self.assertEqual(snap, {
            "seq": 1, "phase": "revealing", "updatedAt": snap["updatedAt"], "stats": {"validPool": 22},
            "seats": [{"winner": {"name": "公开姓名", "department": "设计", "phoneMasked": "138****5678", "nested": {}}}],
        })
        with LotteryServer(("127.0.0.1", 0), self.root) as fresh:
            self.assertEqual(fresh.stage_state(), snap)
        self.assertEqual(self.json_request("POST", "/api/stage", {"phase": "idle"}), {"ok": True, "seq": 2})
        self.assertEqual(self.request("GET", "/data/stage.json")[0], 403)

    def test_public_audit_has_only_masked_current_winners(self):
        payload = self.seed_round(ruleSummary={
            "rule": "排除已开奖 EMP00001 / 13812345678 / +86 138-1234-5678",
            "excludedIds": ["SECRET-USER"], "participants": [{"name": "未中奖人员"}],
        })
        self.json_request("POST", "/api/rounds/commit", payload)
        self.json_request("POST", "/api/rounds/draw-1/redraw", {
            "seatIndex": 0, "replacementWinner": {"id": "EMP00003", "name": "陈思远", "department": "设计部"},
        })
        public = self.json_request("GET", "/api/audit/public")
        self.assertEqual(set(public), {"rounds"})
        [entry] = public["rounds"]
        self.assertEqual(set(entry), {"roundId", "timestamp", "mode", "prizeName", "ruleSummary",
                                     "validPoolCount", "winnerCount", "winners"})
        self.assertEqual(entry["winnerCount"], 2)
        self.assertEqual(entry["winners"][0], {"name": "陈思远", "department": "设计部", "idMasked": "****0003"})
        self.assertEqual(entry["ruleSummary"], {"rule": "排除已开奖 **** / **** / ****"})
        serialized = json.dumps(public, ensure_ascii=False)
        for secret in ("EMP00001", "EMP00002", "EMP00003", "13812345678", "138****5678", "未中奖人员", "SECRET-USER"):
            self.assertNotIn(secret, serialized)
        self.assertEqual(self.request("GET", "/data/audit.jsonl")[0], 403)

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
