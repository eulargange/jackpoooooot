"""Regression tests exercise the same JSON API as both live consoles."""
import copy
import json
import unittest
from unittest.mock import patch

import test_server


def config(n=12):
    return dict(rosterVersion="employees", participants=[
        dict(id=f"EMP{i:05}", name=f"测试{i}", group=i % 3) for i in range(n)
    ], prizes=[dict(id=1, name="三等奖", totalCount=5, drawCount=5),
               dict(id=2, name="一等奖", totalCount=1, drawCount=1, excludedGroups=[2])])


class ShowTests(unittest.TestCase):
    setUp = test_server.ServerTests.setUp
    request = test_server.ServerTests.request
    json_request = test_server.ServerTests.json_request

    def start(self, status=200, **kw):
        return self.json_request("POST", "/api/show", dict(
            action="open", control="screenA", op="opening", config={**config(), **kw}), status=status)

    def op(self, show, action, status=200, control="screenA", **kw):
        return self.json_request("POST", "/api/show", dict(
            action=action, control=control, session=show["session"], rev=show["rev"],
            op=action+str(show["rev"]), **kw), status=status)

    def test_block_demo_duplicate_and_stale_console(self):
        self.start(status=400, rosterVersion="sample_123")
        self.start(status=400, participants=[config()["participants"][0]] * 2)
        first = self.start()
        self.op(first, "draw", 409, "screenB", prizeId=1)
        a = self.op(first, "draw", prizeId=1)
        self.assertEqual(len(a["activeRound"]["seats"]), 5)
        self.assertEqual(self.op(first, "draw", prizeId=1), a)  # lost ACK
        self.op(a, "draw", 409, prizeId=2)
        self.json_request("POST", "/api/prizes", [], status=409)
        self.json_request("POST", "/api/rounds/commit", {}, status=409)
        self.json_request("POST", "/api/stage", {"phase":"idle"}, status=409)
        b = self.op(a, "takeover", control="screenB")
        self.op(b, "finish", 409)
        b = self.op(b, "finish", control="screenB")
        c = self.op(b, "draw", control="screenB", prizeId=2)
        self.assertEqual(len({x["winner"]["id"] for x in c["winners"]}), 6)
        self.assertEqual(c["activeRound"]["prizeId"], 2)
        self.assertEqual(self.json_request("GET", "/api/state")["activeRound"], c["activeRound"])

    def test_void_and_stock(self):
        d = self.op(self.start(), "draw", prizeId=1)
        done = self.op(d, "finish")
        self.op(done, "undo", 400, roundId=d["activeRound"]["roundId"])
        undo = self.op(done, "undo", roundId=d["activeRound"]["roundId"], reason="错奖")
        self.assertEqual(undo["prizes"][0]["count"], 5)
        self.assertFalse(undo["winners"])
        self.assertFalse(self.json_request("GET", "/api/audit/public")["rounds"])
        self.assertEqual(self.json_request("GET", "/api/audit")[-1]["action"], "undo")
        self.assertEqual(self.json_request("GET", "/api/prizes"), undo["prizes"])

    def test_redraw_and_receipt(self):
        d = self.op(self.start(), "draw", prizeId=1)
        seat = dict(roundId=d["activeRound"]["roundId"], seatIndex=1)
        p = self.op(d, "seat", statusValue="absent", **seat)
        r = self.op(p, "redraw", reason="缺席", **seat)
        self.assertNotIn(r["winners"][1]["winner"], [w["winner"] for w in d["winners"]])
        self.assertEqual(r["prizes"], d["prizes"])
        self.op(r, "seat", 409, statusValue="claimed", **seat)
        for v in ("proxy", "verified", "claimed"):
            r = self.op(r, "seat", statusValue=v, **seat)
        self.op(r, "seat", 409, statusValue="absent", **seat)
        r = self.op(r, "finish")
        self.op(r, "undo", 409, roundId=seat["roundId"], reason="已领")
        self.assertNotIn("EMP", json.dumps(self.json_request("GET", "/api/audit/public")))

    def test_reboot_and_restore(self):
        d = self.op(self.start(), "draw", prizeId=1)
        bundle = self.json_request("GET", "/api/show/export", extra_headers={"X-Console":"screenA"})
        from draw_engine import verify
        self.assertTrue(verify(bundle))
        broken = copy.deepcopy(bundle)
        broken["rounds"][0]["seats"][0]["winner"]["name"] = "篡改"
        self.assertFalse(verify(broken))
        self.assertEqual(self.json_request("GET", "/api/show")["activeRound"], d["activeRound"])
        self.op(d, "close", 409)
        done = self.op(d, "finish")
        self.op(done, "close")
        self.assertFalse(self.json_request("GET", "/api/show")["exists"])
        self.json_request("POST", "/api/show", dict(action="restore", op="r", control="A", bundle=broken), status=400)
        restored = self.json_request("POST", "/api/show", dict(action="restore", op="r", control="A", bundle=bundle))
        self.assertEqual(restored["winners"], d["winners"])
        self.op(restored, "finish", 409)

    def test_backup_archive_and_wrong_session_export(self):
        from draw_engine import verify
        a = self.start(sealed=True)
        headers = {"X-Console":"screenA", "X-Show-Session":a["session"]}
        for path in ("/api/show/export","/api/audit","/api/audit/public"):
            self.json_request("GET",path,status=409,extra_headers={**headers,"X-Show-Session":"other"})
        self.json_request("POST","/api/backups",{},status=409,extra_headers={**headers,"X-Show-Session":"other"})
        self.json_request("POST","/api/backups",{},status=403,extra_headers={"X-Console":"spare"})
        name = self.json_request("POST","/api/backups",{},extra_headers=headers)["name"]
        self.assertTrue(name.startswith("backup_"))
        self.json_request("GET","/api/backups/"+name,status=403)
        snapshot = self.json_request("GET","/api/backups/"+name,extra_headers=headers)
        self.assertTrue(verify(snapshot))
        self.assertFalse(snapshot["closed"])
        self.op(a,"close")
        self.json_request("GET","/api/audit",status=409,extra_headers=headers)
        archive = next(b for b in self.json_request("GET","/api/backups") if b["name"].startswith("archive_"))
        past = self.json_request("GET","/api/backups/"+archive["name"])
        self.assertTrue(past["closed"] and verify(past))
        self.json_request("POST","/api/show",dict(action="restore",op="old",control="A",bundle=past),status=400)

    def test_sealed_stage_reload_and_owner(self):
        a = self.start(sealed=True)
        self.assertFalse(a["isOwner"])
        primary = self.json_request("GET","/api/show",extra_headers={"X-Console":"screenA"})
        self.assertTrue(primary["isOwner"])
        self.assertFalse(self.json_request("GET","/api/show",extra_headers={"X-Console":a["owner"]})["isOwner"])
        self.json_request("POST","/api/stage",dict(control="screenA",session=a["session"],rev=a["rev"],
                          stats={"sealed":True,"validPool":["hidden"]}))
        stage = self.json_request("GET","/api/stage")
        self.assertEqual(stage["stats"],{"sealed":True})
        self.assertNotIn("control",stage)

    def test_second_launcher_denied_and_release(self):
        from server import lock_service
        with lock_service(self.server):
            with self.assertRaises(SystemExit):
                lock_service(self.server)
        with lock_service(self.server) as handle:
            self.assertFalse(handle.closed)

    def test_auto_rehearsal_isolated_and_template_order(self):
        before = self.start()
        report = self.json_request("POST","/api/show", dict(action="rehearse", config=config()))
        self.assertEqual((report["rounds"],report["seats"],report["people"],report["remaining"]), (2,6,6,0))
        self.assertIn("缺席补抽",report["checks"])
        self.assertEqual(self.json_request("GET","/api/show"), before)

    def test_sealed_plan_and_allocation_check(self):
        small = config(6)
        self.start(status=400, **small)
        show = self.start(**small, sealed=True)
        self.assertNotIn("seed", json.dumps(show))
        self.assertNotIn("seed", json.dumps(self.json_request("GET","/api/audit")))
        draw = self.op(show, "draw", prizeId=1)
        final = self.op(self.op(draw, "finish"), "draw", prizeId=2)
        self.assertEqual(len({w["winner"]["id"] for w in final["winners"]}), 6)
        self.assertNotEqual(final["winners"][-1]["winner"]["group"], 2)
        from draw_engine import verify
        self.assertTrue(verify(self.json_request("GET","/api/show/export",extra_headers={"X-Console":"screenA"})))

    def test_insufficient_union_detected(self):
        cfg = config(8)
        for p in cfg["prizes"]:
            p["excludedGroups"]=[2]
        cfg["prizes"][1]["totalCount"]=2
        self.start(status=400, **cfg)
        cfg["prizes"]=[dict(id=i,name="奖",totalCount=2,excludedIds=[
            p["id"] for j,p in enumerate(cfg["participants"]) if j not in allowed])
            for i,allowed in enumerate(({1,2},{2,3},{3,4,5,6,7}))]
        self.start(status=400, **cfg)

    def test_clerk_rights_revoked_when_taken_over(self):
        a = self.op(self.start(),"draw",prizeId=1)
        desk = self.op(a,"desk")["code"]
        opts = dict(roundId=a["activeRound"]["roundId"],seatIndex=0,deskCode=desk)
        self.op(a,"draw",409,"clerk",prizeId=2,deskCode=desk)
        b = self.op(a,"seat",control="clerk",statusValue="present",**opts)
        c = self.op(b,"takeover",control="spare")
        self.op(c,"seat",409,"clerk",statusValue="verified",**opts)
        self.assertTrue(self.json_request("GET","/api/audit")[-2]["clerk"])
        self.json_request("GET","/api/show/export", status=403, extra_headers={"X-Console":"screenA"})

    def test_atomic_disk_failure(self):
        a = self.start()
        with patch("server.os.replace", side_effect=OSError("simulated disk failure")):
            self.op(a,"draw",500,prizeId=1)
        self.assertEqual(self.json_request("GET","/api/show"),a)
        self.assertEqual(len(self.op(a,"draw",prizeId=1)["winners"]),5)

    def test_concurrent_different_draw_ids_only_one_writes(self):
        from concurrent.futures import ThreadPoolExecutor
        show=self.start()
        def submit(i):
            cmd=dict(action="draw",control="screenA",op="req-"+str(i),session=show["session"],
                     rev=show["rev"],prizeId=1+i%2)
            return self.request("POST","/api/show",json.dumps(cmd))[0]
        with ThreadPoolExecutor(max_workers=5) as pool:
            codes=list(pool.map(submit,range(5)))
        self.assertEqual(sorted(codes), [200,409,409,409,409])
        self.assertEqual(len(self.json_request("GET","/api/rounds")["rounds"]),1)

    def test_stage_write_forbidden_and_official_roster_readonly(self):
        s=self.start()
        for path in ("/api/rounds/commit","/api/show","/api/state","/api/prizes","/api/backups"):
            self.json_request("POST",path,{},status=403,extra_headers={"X-Control-Role":"stage"})
        self.json_request("POST","/api/state",{"mode":"rehearsal"},status=409)
        self.assertEqual(self.json_request("GET","/api/show"),s)

    def test_imported_and_repeat(self):
        cfg = config()
        cfg["winners"] = [dict(prizeId=1,winner=p) for p in cfg["participants"][:2]]
        s = self.json_request("POST", "/api/show", dict(action="migrate",control="screenA",op="o",config=cfg))
        self.assertEqual((s["prizes"][0]["count"],len(s["winners"])), (3,2))
        d=self.op(s,"draw",prizeId=1)
        self.assertEqual(len(set(w["winner"]["id"] for w in d["winners"])),5)
        self.op(self.op(d,"finish"),"close")
        r=self.start(**config(5),allowRepeatWinner=True)
        r=self.op(self.op(self.op(r,"draw",prizeId=1),"finish"),"draw",prizeId=2)
        self.assertEqual(len(r["winners"]),6)
