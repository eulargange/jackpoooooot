"""Serve the lottery app and store its state on the local machine."""

import argparse
import secrets
import draw_engine as draw
from datetime import datetime, timezone
import errno
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import re
import shutil
import tempfile
from threading import Lock
from urllib.parse import quote, unquote
import webbrowser


ROOT = Path(__file__).resolve().parent
VERSION = "5.0.0"
JSON_TYPE = "application/json; charset=utf-8"
MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": JSON_TYPE,
    ".webmanifest": "application/manifest+json",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
}
PHOTO_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp"}
ROUND_ACTION = re.compile(r"/api/rounds/([^/]+)/(attendance|redraw)")
WRITE_ENDPOINTS = {"/api/prizes", "/api/state", "/api/backups", "/api/stage", "/api/rounds/commit"}
ATTENDANCE_STATUSES = ("pending", "present", "proxy", "absent")
PRIVATE_KEYS = {
    "participant", "participants", "participantlist", "allparticipants", "roster", "rosterlist",
    "candidates", "candidate", "candidatelist", "eligibleparticipants", "excludedids",
    "phone", "rawphone", "mobile", "phonenumber", "mobilephone", "mobilenumber", "telephone",
    "手机号", "手机", "电话", "名单", "参与者",
}


class RequestError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def utc_now():
    return datetime.now(timezone.utc)


def decode_json(payload):
    def reject_constant(value):
        raise ValueError(f"Invalid JSON constant: {value}")

    def finite_float(value):
        number = float(value)
        if not math.isfinite(number):
            raise ValueError("JSON number is out of range")
        return number

    return json.loads(payload, parse_constant=reject_constant, parse_float=finite_float)


def read_json(path, default):
    try:
        return decode_json(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return default


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, delete=False
        ) as temporary:
            temporary_path = Path(temporary.name)
            json.dump(payload, temporary, ensure_ascii=False, indent=2, allow_nan=False)
            temporary.write("\n")
            temporary.flush()
            os.fsync(temporary.fileno())
        os.replace(temporary_path, path)
        if os.name == "posix":
            directory = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


def integer(value, default):
    if type(value) is int:
        return value
    if isinstance(value, str):
        value = value.strip()
        if not re.fullmatch(r"[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", value):
            return default
        try:
            return int(value)
        except ValueError:
            value = float(value)
    if isinstance(value, float) and math.isfinite(value):
        return int(value)
    return default


def text(value):
    return str(value).strip() if value is not None else ""


def normalize_prizes(payload):
    if not isinstance(payload, list):
        raise RequestError(400, "Prizes must be a JSON array")
    prizes = []
    for index, prize in enumerate(payload, start=1):
        if not isinstance(prize, dict):
            raise RequestError(400, "Each prize must be a JSON object")
        groups = prize.get("excludedGroups", prize.get("blacklist", []))
        ids = prize.get("excludedIds", [])
        if not isinstance(groups, list) or any(
            type(entry) not in (int, str) for entry in groups
        ):
            raise RequestError(400, "Excluded groups must be an array of integers and strings")
        if not isinstance(ids, list) or any(not isinstance(entry, str) for entry in ids):
            raise RequestError(400, "Excluded IDs must be an array of strings")
        has_total = "totalCount" in prize
        issued = max(0, integer(prize.get("issuedCount"), 0)) if has_total else 0
        total = integer(prize.get("totalCount", prize.get("count")), 0)
        if has_total and total < issued:
            raise RequestError(400, "totalCount cannot be less than issuedCount")
        total = max(0, total)
        preset = prize.get("preset")
        prizes.append({
            "id": integer(prize.get("id"), index),
            "name": text(prize.get("name")),
            "totalCount": total,
            "issuedCount": issued,
            "count": total - issued,
            "drawCount": max(0, min(5, integer(prize.get("drawCount"), 3))),
            "preset": preset if preset in ("warmup", "standard", "finale") else "standard",
            "isGrand": prize.get("isGrand") is True,
            "posterUrl": text(prize.get("posterUrl")),
            "excludedGroups": groups,
            "excludedIds": ids,
            "blacklist": groups,
        })
    return prizes


def scrub(value, public=False, redact=lambda value: value):
    """Remove private fields at every depth before returning projection data."""
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            normalized = re.sub(r"[\W_]", "", key.casefold())
            if normalized in PRIVATE_KEYS or (
                normalized in ("pool", "eligiblepool", "validpool") and type(item) is not int
            ):
                continue
            if normalized == "phonemasked" and not (
                isinstance(item, str) and re.fullmatch(r"\d{0,3}\*+\d{0,4}", item)
            ):
                continue
            if public and (normalized.endswith("id") or normalized.endswith("ids")
                           or normalized in ("phonemasked", "reelcode", "工号")):
                continue
            result[redact(key)] = scrub(item, public, redact)
        return result
    if isinstance(value, list):
        return [scrub(item, public, redact) for item in value]
    if isinstance(value, str):
        return redact(value)
    if public and type(value) in (int, float) and abs(value) >= 100000:
        return "****"
    return value


def winner_record(value):
    if not isinstance(value, dict) or not text(value.get("id")) or not text(value.get("name")):
        raise RequestError(400, "Winner must have an ID and name")
    group = value.get("group", 0)
    if type(group) not in (int, str):
        raise RequestError(400, "Winner group must be an integer or string")
    phone_masked = text(value.get("phoneMasked"))
    if not re.fullmatch(r"\d{0,3}\*+\d{0,4}", phone_masked):
        phone_masked = ""
    return {
        "id": text(value["id"]), "name": text(value["name"]),
        "department": text(value.get("department")), "group": group,
        "phoneMasked": phone_masked,
    }


def public_rounds(store):
    private_ids = set()
    for entry in store["rounds"]:
        for seat in entry["seats"]:
            private_ids.add(seat["winner"]["id"])
            private_ids.update(item["previousWinner"]["id"] for item in seat["redrawHistory"])
    pattern = "|".join(re.escape(value) for value in sorted(private_ids - {""}, key=lambda v: (-len(v), v)))
    identifiers = re.compile(r"(?<![A-Za-z0-9])(?:" + pattern + r")(?![A-Za-z0-9])") if pattern else None

    def redact(value):
        value = re.sub(r"(?<!\d)(?:\+?86[\s.-]*)?1[3-9]\d[\s.-]*\d{4}[\s.-]*\d{4}(?!\d)|\d{6,}",
                       "****", value)
        return identifiers.sub("****", value) if identifiers else value

    rounds = []
    for entry in store["rounds"]:
        winners = []
        for seat in entry["seats"]:
            winner = seat["winner"]
            identifier = winner["id"]
            winners.append({
                "name": redact(winner["name"]), "department": redact(winner["department"]),
                "idMasked": "****" + identifier[max(1, len(identifier) - 4):],
            })
        rounds.append({
            "roundId": entry["roundId"], "timestamp": entry["timestamp"], "mode": entry["mode"],
            "prizeName": redact(entry["prizeName"]),
            "ruleSummary": scrub(entry["ruleSummary"], public=True, redact=redact),
            "validPoolCount": entry["validPoolCount"], "winnerCount": len(winners), "winners": winners,
        })
    return {"rounds": rounds}


def prepare(payload, *, demo=False, migrate=False):
    if not isinstance(payload, dict):
        raise RequestError(400, "缺少开场配置")
    roster = payload.get("participants")
    version = text(payload.get("rosterVersion"))
    if not demo and (version.startswith("sample_") or version in ("", "v0") or payload.get("demo")):
        raise RequestError(400, "演示或来源不明的名单不能开正式场，请重新导入")
    if not isinstance(roster, list) or not roster or payload.get("invalid"):
        raise RequestError(400, "名单为空或存在未处理的错误")
    participants = [winner_record(item) for item in roster]
    for person in participants:
        person["reelCode"] = draw.code_for(person["id"])
    prizes = normalize_prizes(payload.get("prizes"))
    for p in prizes:
        p.update(issuedCount=0, count=p["totalCount"])
    if len(prizes) > 300 or sum(p["totalCount"] for p in prizes) > 20000:
        raise RequestError(400, "一次活动最多支持 300 个奖项和 20000 个席位")
    settings = payload.get("settings", {})
    if not isinstance(settings, dict):
        raise RequestError(400, "设置格式有误")
    settings["allowRepeatWinner"] = payload.get("allowRepeatWinner") is True
    imported = []
    if migrate:
        if not isinstance(payload.get("winners"), list):
            raise RequestError(400, "迁移需要完整中奖记录")
        for w in payload["winners"]:
            if not isinstance(w, dict) or not isinstance(w.get("winner"), dict):
                raise RequestError(400, "旧中奖记录格式有误")
            if type(w.get("prizeId")) is not int:
                raise RequestError(400, "旧奖项编号格式有误")
            imported.append({"prizeId": w.get("prizeId"), "id": text(w["winner"].get("id"))})
    return dict(participants=participants, rosterVersion=version, prizes=prizes,
                settings=settings, allowRepeatWinner=settings["allowRepeatWinner"],
                sealed=payload.get("sealed") is True and not migrate, imported=imported)


class LotteryServer(ThreadingHTTPServer):
    def __init__(self, address, root=ROOT):
        self.root = Path(root).resolve()
        self.write_lock = Lock()
        self.stage = None
        self.desk_pair = None
        self.link_key = secrets.token_urlsafe(18) if address[0] != "127.0.0.1" else None
        super().__init__(address, LotteryHandler)

    def contained_path(self, *parts):
        path = self.root.joinpath(*parts).resolve()
        if not path.is_relative_to(self.root):
            raise RequestError(403, "Forbidden path")
        return path

    def backups(self):
        directory = self.contained_path("data", "backups")
        entries = [
            (path, path.stat()) for path in directory.glob("*.json")
            if not path.is_symlink() and path.is_file()
        ]
        return sorted(entries, key=lambda entry: (entry[1].st_mtime_ns, entry[0].name), reverse=True)

    def create_backup(self, payload):
        directory = self.contained_path("data", "backups")
        archived = isinstance(payload, dict) and payload.get("schema") == 5 and payload.get("closed")
        stem = ("archive_" if archived else "backup_") + utc_now().strftime("%Y%m%d_%H%M%S")
        path = directory / f"{stem}.json"
        suffix = 1
        while path.exists() or path.is_symlink():
            path = directory / f"{stem}_{suffix:02d}.json"
            suffix += 1
        write_json(path, payload)
        for old_path, _ in self.backups()[30:]:
            old_path.unlink(missing_ok=True)
        return path.name

    def prizes(self):
        return normalize_prizes(read_json(self.contained_path("prizes.json"), []))

    def rounds(self):
        return read_json(self.contained_path("data", "rounds.json"), {"rounds": [], "activeRoundId": None})

    def stage_state(self):
        if self.stage is None:
            self.stage = scrub(read_json(self.contained_path("data", "stage.json"), {"seq": 0, "phase": "idle"}))
        return self.stage

    def audit(self):
        path = self.contained_path("data", "audit.jsonl")
        try:
            with path.open(encoding="utf-8-sig") as source:
                return [decode_json(line) for line in source if line.strip()]
        except FileNotFoundError:
            return []

    def recover_round_transaction(self):
        journal = self.contained_path("data", "round-transaction.json")
        pending = read_json(journal, None)
        if pending is None:
            return
        if pending["prizes"] is not None:
            write_json(self.contained_path("prizes.json"), pending["prizes"])
        write_json(self.contained_path("data", "rounds.json"), pending["store"])
        audit = self.contained_path("data", "audit.jsonl")
        line = (json.dumps(pending["event"], ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")
        with audit.open("a+b") as destination:
            # Replace only the uncommitted suffix if a previous attempt was interrupted.
            destination.truncate(pending["auditOffset"])
            destination.write(line)
            destination.flush()
            os.fsync(destination.fileno())
        journal.unlink()

    def save_round_transaction(self, store, event, prizes=None):
        audit = self.contained_path("data", "audit.jsonl")
        write_json(self.contained_path("data", "round-transaction.json"), {
            "store": store, "event": event, "prizes": prizes,
            "auditOffset": audit.stat().st_size if audit.exists() else 0,
        })
        self.recover_round_transaction()

    def book(self):
        book = read_json(self.contained_path("data", "show.json"), None)
        return book if book and not book["closed"] else None

    def show_command(self, cmd):
        if not isinstance(cmd, dict):
            raise RequestError(400, "无效请求")
        action, op, control = (cmd.get(k) for k in ("action", "op", "control"))
        if action in ("check", "rehearse"):
            config = prepare(cmd.get("config"), demo=action == "rehearse")
            return draw.inspect(config) if action == "check" else draw.rehearse(config)
        if not all(isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,100}", v)
                   for v in (op,control,action)):
            raise RequestError(400, "缺少操作编号或控台标识")
        control = draw.digest(control)
        cmd["control"] = control
        book = self.book()
        cmd.pop("clerk", None)
        if action == "desk":
            if not book or control != book["owner"] or cmd.get("session") != book["session"]:
                raise RequestError(409, "仅主控可授权核销")
            self.desk_pair = (book["session"], secrets.token_hex(5))
            return {"code": self.desk_pair[1]}
        if action == "verify":
            return {"valid": bool(book and draw.verify(book))}
        if action in ("open", "restore", "migrate"):
            if book:
                if book["owner"] == control and any(e["op"] == op for e in book["events"]):
                    return draw.view(book)
                raise RequestError(409, "已经有正式活动在进行，请刷新并核对")
            if action == "restore":
                book = cmd.get("bundle")
                if not draw.verify(book) or book["closed"]:
                    raise RequestError(400, "核验失败或场次已归档")
                draw.apply(book, dict(cmd, action="takeover", session=book["session"], rev=book["rev"]))
            else:
                config = prepare(cmd.get("config"), migrate=action == "migrate")
                report = draw.inspect(config)
                if report["warnings"] and not cmd.get("ackRisk") and action == "open":
                    raise RequestError(400, "请确认资格池风险或调整抽取方式")
                book = draw.create(config, control, op)
        else:
            if not book:
                raise RequestError(409, "没有进行中的正式活动")
            if (action == "seat" and self.desk_pair and self.desk_pair == (book["session"],cmd.get("deskCode"))
                    and cmd.get("statusValue") in ("present","verified","claimed","proxy")):
                cmd = dict(cmd, control=book["owner"], clerk=control)
            draw.apply(book, cmd)
        if action in ("takeover", "open", "close", "restore", "migrate"):
            self.desk_pair = None
        # One durable, atomic replacement contains roster, inventory sources, audit
        # chain, reservations, revision and the active round. No delayed dual write.
        if book["closed"]:
            self.create_backup(book)
        write_json(self.contained_path("data", "show.json"), book)
        if book["closed"]:
            self.stage = {"seq": self.stage_state().get("seq", 0) + 1, "phase": "idle"}
            write_json(self.contained_path("data", "stage.json"), self.stage)
            return {"exists": False}
        return draw.view(book)

    def write_round(self, action, round_id, payload):
        if not isinstance(payload, dict):
            raise RequestError(400, "Round payload must be a JSON object")
        store = self.rounds()
        timestamp = utc_now().isoformat()
        if action == "commit":
            round_id = payload.get("roundId")
            if (not isinstance(round_id, str) or not round_id.strip() or round_id in (".", "..")
                    or "/" in round_id or "\\" in round_id or "\x00" in round_id):
                raise RequestError(400, "Invalid roundId")
        entry = next((item for item in store["rounds"] if item["roundId"] == round_id), None)
        event = {"action": action, "roundId": round_id, "timestamp": timestamp}
        if action == "commit":
            if entry is not None:
                return {"ok": True, "duplicate": True, "round": entry}
            mode = payload.get("mode")
            winners = payload.get("winners")
            prize_id = integer(payload.get("prizeId"), None)
            if mode not in ("live", "rehearsal") or prize_id is None or not isinstance(winners, list) or not winners:
                raise RequestError(400, "Commit requires mode, prizeId and winners")
            winners = [winner_record(winner) for winner in winners]
            if len({winner["id"] for winner in winners}) != len(winners):
                raise RequestError(400, "A winner may only occupy one seat per round")
            prizes = None
            if mode == "live":
                prizes = self.prizes()
                prize = next((item for item in prizes if item["id"] == prize_id), None)
                if prize is None:
                    raise RequestError(404, "Prize not found")
                if prize["count"] < len(winners):
                    raise RequestError(400, "Not enough remaining prizes")
                past = {w["id"] for r in store["rounds"] if r["mode"] == "live" for w in r["winners"]}
                if payload.get("allowRepeatWinner") is not True and any(w["id"] in past for w in winners):
                    raise RequestError(409, "该人员已中奖")
                if len(draw.eligible(winners, prize, set())) != len(winners):
                    raise RequestError(400, "中奖者不符合奖项资格")
                prize["issuedCount"] += len(winners)
                prize["count"] -= len(winners)
            entry = {
                "roundId": round_id, "timestamp": timestamp, "mode": mode, "prizeId": prize_id,
                "prizeName": text(payload.get("prizeName")), "winners": winners,
                "allowRepeatWinner": payload.get("allowRepeatWinner") is True,
                "ruleSummary": payload.get("ruleSummary", ""),
                "rosterVersion": payload.get("rosterVersion"),
                "validPoolCount": max(0, integer(payload.get("validPoolCount"), 0)),
                "seats": [{"seatIndex": index, "winner": winner, "status": "pending", "redrawHistory": []}
                          for index, winner in enumerate(winners)],
            }
            store["rounds"].append(entry)
            store["activeRoundId"] = round_id
            self.save_round_transaction(store, {**event, "round": entry}, prizes)
            return {"ok": True, "duplicate": False, "round": entry}

        if entry is None:
            raise RequestError(404, "Round not found")
        index = payload.get("seatIndex")
        if type(index) is not int or not 0 <= index < len(entry["seats"]):
            raise RequestError(400, "Invalid seatIndex")
        seat = entry["seats"][index]
        event["seatIndex"] = index
        if action == "attendance":
            status = payload.get("status")
            if status not in ATTENDANCE_STATUSES:
                raise RequestError(400, "Invalid attendance status")
            event.update(previousStatus=seat["status"], status=status)
            seat["status"] = status
        else:
            winner = winner_record(payload.get("replacementWinner"))
            if any(winner["id"] == other["winner"]["id"] for other in entry["seats"]):
                raise RequestError(400, "Replacement winner already occupies a seat")
            change = {"replacedAt": timestamp, "reason": text(payload.get("reason")), "previousWinner": seat["winner"]}
            seat["redrawHistory"].append(change)
            seat.update(winner=winner, status="pending")
            entry["winners"][index] = winner
            event.update(change, replacementWinner=winner)
        self.save_round_transaction(store, event)
        return {"ok": True, "round": entry}


class LotteryHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.handle_request()

    def do_HEAD(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request()

    def handle_request(self):
        try:
            path = unquote(self.path.split("?", 1)[0], errors="strict")
            if not path.startswith("/") or "\\" in path or "\x00" in path or ".." in path.split("/"):
                raise RequestError(403, "Forbidden path")
            if self.server.link_key and self.client_address[0] != "127.0.0.1":
                key = self.server.link_key
                if not any(secrets.compare_digest(item.strip(), "lottery=" + key)
                           for item in self.headers.get("Cookie", "").split(";") if item.isascii()):
                    if self.command == "POST" and path == "/pair":
                        from urllib.parse import parse_qs
                        payload = self.rfile.read(min(1024, max(0, int(self.headers.get("Content-Length","0")))))
                        supplied = parse_qs(payload.decode()).get("key", [""])[0]
                        if supplied.isascii() and secrets.compare_digest(supplied, key):
                            self.send_response(303)
                            self.send_header("Set-Cookie", "lottery=" + key + "; HttpOnly; SameSite=Strict; Path=/")
                            self.send_header("Location", "/")
                            self.end_headers()
                            return
                    if self.command == "GET" and path == "/":
                        page = ('<meta charset="utf-8"><form method="post" action="/pair"><label>输入服务终端配对码 '
                                '<input type="password" name="key" autofocus></label><button>连接控台</button></form>').encode()
                        self.send_headers(200, "text/html; charset=utf-8", len(page), True)
                        self.wfile.write(page)
                        return
                    raise RequestError(403, "请先配对")
            if self.command == "POST":
                roles = self.headers.get_all("X-Control-Role", [])
                if path.startswith("/api/") and any(
                    role.strip().casefold() == "stage" for header in roles for role in header.split(",")
                ):
                    raise RequestError(403, "Read-only stage cannot mutate state")
                origin = self.headers.get("Origin")
                if origin and origin != f'http://{self.headers.get("Host")}':
                    raise RequestError(403, "Forbidden origin")
            if path.startswith("/api/"):
                result = self.api(path)
                if path == "/api/show" and isinstance(result,dict) and result.get("owner"):
                    result["isOwner"] = self.is_owner(result)
                self.send_json(200, result)
            elif self.command == "POST":
                raise RequestError(405, "Method not allowed")
            else:
                self.serve_static(path)
        except (RequestError, draw.DrawError) as error:
            self.send_json(error.status, {"ok": False, "error": str(error)})
        except UnicodeDecodeError:
            self.send_json(400, {"error": "Invalid path encoding"})
        except (BrokenPipeError, ConnectionResetError):
            return
        except (ValueError, OSError, RecursionError) as error:
            self.log_error("%s", error)
            self.send_json(500, {"error": "Unable to complete request"})

    def is_owner(self, book):
        raw = self.headers.get("X-Console", "")
        return bool(raw) and draw.digest(raw) == book["owner"]

    def json_body(self, empty_default=None):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if size > 128 * 1024 * 1024:
                raise RequestError(413, "文件超过 128 MB")
            if size < 0:
                raise ValueError("Negative length")
            if size == 0:
                return empty_default
            body = self.rfile.read(size)
            if len(body) != size:
                raise ValueError("Incomplete request body")
            payload = decode_json(body.decode("utf-8-sig"))
            json.dumps(payload, ensure_ascii=False).encode("utf-8")
            return payload
        except (ValueError, RecursionError):
            raise RequestError(400, "Invalid JSON body") from None

    def api(self, path):
        server = self.server
        if self.command == "POST":
            return self.write_api(path)
        if path == "/api/health":
            return {"ok": True, "version": VERSION, "server": "python", "time": utc_now().isoformat()}
        if path in ("/api/prizes", "/api/rounds", "/api/stage", "/api/audit", "/api/audit/public",
                    "/api/show", "/api/show/export", "/api/state", "/api/show/status"):
            with server.write_lock:
                server.recover_round_transaction()
                book = server.book()
                if path in ("/api/audit", "/api/audit/public", "/api/show/export"):
                    expected = self.headers.get("X-Show-Session")
                    if expected and (not book or expected != book["session"]):
                        raise RequestError(409, "场次已变化，请重新核对后导出")
                if path == "/api/show/status":
                    return {k: book[k] for k in ("session", "rev", "owner")} if book else {}
                if path == "/api/show/export":
                    if book and not self.is_owner(book):
                        raise RequestError(403,"仅主控可导出完整恢复包")
                    return book or {"exists": False}
                if path == "/api/show":
                    return draw.view(book) if book else {"exists": False}
                if path == "/api/state":
                    return draw.view(book) if book else read_json(server.contained_path("data", "state.json"), {"exists": False})
                if book and path != "/api/stage":
                    if path == "/api/prizes":
                        return draw.inventory(book)
                    if path == "/api/audit":
                        return [{k:v for k,v in e.items() if k != "seed"} for e in book["events"]]
                    store = dict(rounds=draw.active_rounds(book), activeRoundId=book["activeRoundId"])
                    return store if path == "/api/rounds" else public_rounds(store)
                if path == "/api/prizes":
                    return server.prizes()
                if path == "/api/rounds":
                    return server.rounds()
                if path == "/api/stage":
                    stage = server.stage_state()
                    if (book and stage.get("session") != book["session"]) or (not book and stage.get("session")):
                        return {"seq":stage.get("seq",0),"phase":"idle"}
                    return stage
                if path == "/api/audit":
                    return server.audit()
                return public_rounds(server.rounds())
        if path == "/api/backups":
            with server.write_lock:
                return [
                    {
                        "name": file.name,
                        "size": stat.st_size,
                        "updatedAt": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
                    }
                    for file, stat in server.backups()
                ]
        if path.startswith("/api/backups/"):
            name = path[len("/api/backups/"):]
            if "/" in name or ":" in name or not name.endswith(".json"):
                raise RequestError(400, "Invalid backup name")
            with server.write_lock:
                live = server.book()
                if live and not self.is_owner(live):
                    raise RequestError(403, "正式活动中只有主控可读取备份")
                file = server.contained_path("data", "backups") / name
                if file.is_symlink() or not file.is_file():
                    raise RequestError(404, "Backup not found")
                return read_json(file, None)
        if path == "/api/photowall":
            directory = server.contained_path("photowall")
            if not directory.is_dir():
                return []
            return [
                "/photowall/" + quote(file.name, safe="")
                for file in sorted(directory.iterdir(), key=lambda file: file.name)
                if file.suffix.lower() in PHOTO_EXTENSIONS
                and not file.is_symlink() and file.is_file()
            ]
        raise RequestError(404, "API endpoint not found")

    def write_api(self, path):
        round_action = ROUND_ACTION.fullmatch(path)
        if path != "/api/show" and path not in WRITE_ENDPOINTS and round_action is None:
            if path in ("/api/health", "/api/photowall", "/api/rounds", "/api/audit", "/api/audit/public") or path.startswith("/api/backups/"):
                raise RequestError(405, "Method not allowed")
            raise RequestError(404, "API endpoint not found")
        empty = object()
        payload = self.json_body(empty)
        server = self.server
        if path == "/api/show" and isinstance(payload,dict) and payload.get("action") in ("check","rehearse"):
            return server.show_command(payload)
        with server.write_lock:
            server.recover_round_transaction()
            if path == "/api/show":
                return server.show_command(payload)
            live = server.book()
            if path == "/api/backups" and self.headers.get("X-Show-Session"):
                if not live or self.headers["X-Show-Session"] != live["session"]:
                    raise RequestError(409, "场次已变化，请重新核对后备份")
            if not live and path == "/api/stage" and isinstance(payload, dict) and payload.get("session"):
                raise RequestError(409, "活动已结束")
            if live and path != "/api/backups":
                if (path != "/api/stage" or not isinstance(payload, dict)
                        or draw.digest(payload.pop("control", None)) != live["owner"]
                        or payload.get("session") != live["session"] or payload.get("rev") != live["rev"]):
                    raise RequestError(409, "正式场已锁定，请使用当前主控台")
            if path == "/api/rounds/commit":
                return server.write_round("commit", None, payload)
            if round_action is not None:
                round_id, action = round_action.groups()
                return server.write_round(action, round_id, payload)
            if path == "/api/stage":
                if not isinstance(payload, dict):
                    raise RequestError(400, "Stage must be a JSON object")
                payload.pop("control", None)
                seq = integer(server.stage_state().get("seq"), 0) + 1
                snapshot = {**scrub(payload), "seq": seq, "updatedAt": utc_now().isoformat()}
                write_json(server.contained_path("data", "stage.json"), snapshot)
                server.stage = snapshot
                return {"ok": True, "seq": seq}
            if path == "/api/prizes":
                prizes = normalize_prizes(payload)
                write_json(server.contained_path("prizes.json"), prizes)
                return {"ok": True, "count": len(prizes)}
            if path == "/api/state":
                if not isinstance(payload, dict):
                    raise RequestError(400, "State must be a JSON object")
                updated_at = utc_now().isoformat()
                write_json(server.contained_path("data", "state.json"), {**payload, "updatedAt": updated_at})
                return {"ok": True, "updatedAt": updated_at}
            if live:
                if not self.is_owner(live):
                    raise RequestError(403,"仅主控可创建备份")
                payload = live
            elif payload is empty:
                payload = {
                    "state": read_json(server.contained_path("data", "state.json"), {"exists": False}),
                    "prizes": server.prizes(),
                }
            return {"ok": True, "name": server.create_backup(payload)}

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_headers(status, JSON_TYPE, len(body), no_store=True)
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_headers(self, status, content_type, size, no_store=False):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("X-Content-Type-Options", "nosniff")
        if no_store:
            self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def serve_static(self, request_path):
        if ":" in request_path:
            raise RequestError(403, "Forbidden path")
        parts = [part for part in request_path.split("/") if part and part != "."]
        if parts and parts[0].casefold() == "data":
            raise RequestError(403, "Forbidden path")
        path = self.server.contained_path(*parts)
        if path.is_dir():
            path = self.server.contained_path(*parts, "index.html")
        resolved_parts = path.relative_to(self.server.root).parts
        if resolved_parts and resolved_parts[0].casefold() == "data":
            raise RequestError(403, "Forbidden path")
        if resolved_parts == ("prizes.json",):
            with self.server.write_lock:
                self.server.recover_round_transaction()
                if not path.is_file():
                    raise RequestError(404, "File not found")
                body = path.read_bytes()
            self.send_headers(200, JSON_TYPE, len(body), no_store=True)
            if self.command != "HEAD":
                self.wfile.write(body)
            return
        if not path.is_file():
            raise RequestError(404, "File not found")
        with path.open("rb") as source:
            size = os.fstat(source.fileno()).st_size
            mime_type = MIME_TYPES.get(path.suffix.lower(), "application/octet-stream")
            self.send_headers(200, mime_type, size)
            if self.command != "HEAD":
                shutil.copyfileobj(source, self.wfile)


def open_server(host, port):
    for candidate in range(port, min(port + 50, 65535) + 1):
        try:
            return LotteryServer((host, candidate))
        except OSError as error:
            if error.errno not in (errno.EADDRINUSE, 10048):
                raise
    raise OSError(f"No available port in range {port}-{min(port + 50, 65535)}")


def lock_service(server):
    """Prevent two launchers using different ports from sharing one writable ledger."""
    lock_path = server.contained_path("data", "service.lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    handle = lock_path.open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return handle
    except OSError:
        handle.close()
        raise SystemExit("当前目录已有服务占用，或无法锁定活动数据。请使用原服务或先退出。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8099)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("--port must be in the range 0-65535")
    try:
        server = open_server(args.host, args.port)
    except OSError as error:
        parser.exit(1, f"{error}\n")
    with server, lock_service(server):
        browser_host = "127.0.0.1" if args.host == "0.0.0.0" else args.host
        url = f"http://{browser_host}:{server.server_port}/"
        print(f"Server running at: {url}", flush=True)
        if server.link_key:
            print("仅限可信隔离局域网。控台配对码", server.link_key, flush=True)
        if not args.no_browser:
            try:
                webbrowser.open(url)
            except (OSError, webbrowser.Error):
                pass
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
