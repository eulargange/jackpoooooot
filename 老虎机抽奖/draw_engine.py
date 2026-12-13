"""Deterministic show reducer. The HTTP layer owns the lock and atomic file swap."""
from collections import Counter
from datetime import datetime, timezone
from hashlib import sha256
import json
import secrets


class DrawError(Exception):
    def __init__(self, message, status=400):
        self.status = status
        super().__init__(message)


def require(ok, message, status=400):
    if not ok:
        raise DrawError(message, status)


def digest(value):
    data = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return sha256(data.encode()).hexdigest()


def now():
    return datetime.now(timezone.utc).isoformat()


def code_for(identifier):
    if identifier.isascii() and identifier.isdigit() and len(identifier) <= 8:
        return identifier.zfill(8)
    # Same integer operations as api_client.js, including for non-ASCII identifiers.
    code = 0
    for char in identifier:
        code = (code * 131 + ord(char)) % 100000000
    return str(code).zfill(8)


def eligible(people, prize, excluded):
    groups = set(map(str, prize["excludedGroups"]))
    ids = set(prize["excludedIds"]) | excluded
    return [p for p in people if p["id"] not in ids and str(p["group"]) not in groups]


def inspect(config):
    people, prizes = config["participants"], config["prizes"]
    require(people and prizes and any(p["totalCount"] for p in prizes), "请导入人员并设置有效奖项")
    require(len({p["id"] for p in people}) == len(people), "名单工号重复")
    require(len({p["reelCode"] for p in people}) == len(people), "名单的八位数字码冲突")
    require(len({p["id"] for p in prizes}) == len(prizes), "奖项编号重复")
    require(all(p["name"] and p["drawCount"] for p in prizes), "奖项名称和每轮人数不能为空")
    pools = {p["id"]: {w["id"] for w in eligible(people, p, set())} for p in prizes}
    order = sorted(prizes, key=lambda p: (len(pools[p["id"]]), -int(p["isGrand"])))
    nested = all(pools[a["id"]] <= pools[b["id"]] for a,b in zip(order,order[1:]))
    total = sum(p["totalCount"] for p in prizes)
    repeat = config["allowRepeatWinner"]
    require(repeat or total <= len(people), "不可重复中奖时，总人数少于奖品数")
    warnings, rows = [], []
    used = 0
    for p in prizes:
        n = len(pools[p["id"]])
        count = p["totalCount"]
        need = min(count, p["drawCount"]) if repeat else count
        require(n >= need, f'{p["name"]} 仅 {n} 人符合资格，至少需要 {need} 人')
        if not repeat and count and n < used + count:
            warnings.append(f'{p["name"]} 可能被前序奖项抽空')
        rows.append({"name": p["name"], "size": n, "count": count})
        used += count
    if not repeat:
        if nested:
            used = 0
            for p in order:
                used += p["totalCount"]
                require(used <= len(pools[p["id"]]), f'{p["name"]} 及更严格的奖项合计需 {used} 人，资格不足')
        else:
            # Capacity matching for overlapping, non-nested pools. Search augmenting
            # paths through prize groups, not individual seats (bounded by #prizes).
            owners = {}
            def place(pid, visited):
                if pid in visited:
                    return False
                visited.add(pid)
                for candidate in pools[pid]:
                    if candidate not in owners or place(owners[candidate], visited):
                        owners[candidate] = pid
                        return True
                return False
            for p in order:
                for _ in range(p["totalCount"]):
                    require(place(p["id"], set()), "多个奖项共用候选人，无法分配全部名额")
    if config["sealed"]:
        require(nested and not repeat, "优先封存要求资格池逐层包含且不重复中奖")
        warnings = []
    return dict(total=total, pools=rows, warnings=warnings, nested=nested,
                order=[p["id"] for p in order], fingerprint=digest(config))


def sample(pool, count, seed, label):
    # Rejection sampling on independent digest blocks; replay uses the recorded seed.
    require(0 < count <= len(pool), "当前奖池人数不足，无法完成本轮", 409)
    pool = list(pool)
    chosen = []
    i = 0
    while len(chosen) < count:
        word = int(digest([seed, label, i]), 16)
        i += 1
        if word >= (1 << 256) - ((1 << 256) % len(pool)):
            continue
        chosen.append(pool.pop(word % len(pool)))
    return chosen


def active_rounds(book):
    return [r for r in book["rounds"] if not r.get("undone")]


def effective(book):
    for r in active_rounds(book):
        for seat in r["seats"]:
            yield r, seat


def inventory(book):
    used = Counter(r["prizeId"] for r, seat in effective(book))
    return [{**p, "issuedCount": used[p["id"]], "count": p["totalCount"] - used[p["id"]]}
            for p in book["config"]["prizes"]]


def candidate_pool(book, prize, replacement=False):
    cfg = book["config"]
    excluded = set()
    for r, seat in effective(book):
        if not cfg["allowRepeatWinner"] or (replacement and r["roundId"] == book["activeRoundId"]):
            excluded.add(seat["winner"]["id"])
        excluded.update(h["previousWinner"]["id"] for h in seat["redrawHistory"])
    if cfg["sealed"]:
        for queue in book["sealed"].values():
            excluded.update(queue)
    return eligible(cfg["participants"], prize, excluded)


def add_round(book, pid, people, rid, ts, size, imported=False):
    cfg = book["config"]
    prize = next(p for p in cfg["prizes"] if p["id"] == pid)
    summary = "允许跨轮重复" if cfg["allowRepeatWinner"] else "不可重复中奖"
    if imported:
        summary = "旧进度迁入，原始抽取未复核"
    elif cfg["sealed"]:
        summary += " · 资格严格优先封存"
    seats = [dict(seatIndex=i, winner=p, status="pending", redrawHistory=[]) for i,p in enumerate(people)]
    book["rounds"].append(dict(roundId=rid, prizeId=pid, mode="live", prizeName=prize["name"],
        timestamp=ts, isGrand=prize["isGrand"], winners=list(people), seats=seats,
        ruleSummary=summary, validPoolCount=size, imported=imported))


def record(book, event):
    book["rev"] += 1
    event = dict(event, rev=book["rev"], previous=book["head"])
    book["head"] = digest(event)
    book["events"].append(event)


def create(config, control, op, *, seed=None, timestamp=None, session=None):
    report = inspect(config)
    seed = seed or secrets.token_hex(32)
    timestamp = timestamp or now()
    book = dict(schema=5, config=config, session=session or secrets.token_hex(12), rev=0,
                activeRoundId=None, rounds=[], owner=control, events=[], sealed={},
                head=report["fingerprint"], fingerprint=report["fingerprint"], closed=False)
    people = {p["id"]:p for p in config["participants"]}
    by_id = {p["id"]:p for p in config["prizes"]}
    for i, item in enumerate(config.get("imported", [])):
        pid = item["prizeId"]
        require(pid in by_id and item["id"] in people, "旧进度中奖者或奖项无法匹配")
        p = next(p for p in inventory(book) if p["id"] == pid)
        winner = people[item["id"]]
        require(p["count"] and winner in candidate_pool(book, p), "旧进度违反资格或名额规则")
        add_round(book, pid, [winner], "legacy-"+str(i), timestamp, 0, True)
    if config["sealed"]:
        for pid in report["order"]:
            p = by_id[pid]
            if p["totalCount"]:
                pool = candidate_pool(book, p)
                chosen = sample(pool, p["totalCount"], seed, pid)
                book["sealed"][str(pid)] = [w["id"] for w in chosen]
                book.setdefault("poolSizes", {})[str(pid)] = len(pool)
    record(book, dict(action="open", control=control, op=op, timestamp=timestamp,
                      seed=seed, commitment=digest([book["session"], seed, book["fingerprint"]])))
    return book


TRANSITIONS = {"pending": ("present","proxy","absent","waived"), "absent": ("present","proxy","waived"),
               "present": ("verified","absent","proxy","waived"), "proxy": ("verified","absent","present","waived"),
               "waived": (),
               "verified": ("claimed","present"), "claimed": ()}


def apply(book, cmd, *, seed=None, timestamp=None):
    """Apply a command to a private, disposable copy. Persist only on success."""
    action, control, op = cmd["action"], cmd["control"], cmd["op"]
    require(book["session"] == cmd.get("session") and not book["closed"], "活动已变更", 409)
    require(action == "takeover" or book["owner"] == control, "备用控台只读，请先接管", 409)
    previous = next((e for e in book["events"] if e["op"] == op), None)
    if previous:
        require(previous["action"] == action and previous["control"] == control and
                all(previous.get(key) == cmd.get(key) for key in ("prizeId","seatIndex","statusValue")) and
                (action not in ("seat","redraw","undo") or previous["roundId"] == cmd.get("roundId")),
                "同一操作编号不能用来提交其他操作", 409)
        return
    require(cmd.get("rev") == book["rev"], "场次已有更新，请核对最新进度", 409)
    ts = timestamp or now()
    event = dict(action=action, op=op, control=control, timestamp=ts)
    active = book["activeRoundId"]
    if action == "takeover":
        book["owner"] = control
    elif action == "finish":
        require(active, "没有进行中的轮次", 409)
        event["roundId"] = active
        book["activeRoundId"] = None
    elif action == "close":
        require(not active, "请先结束当前轮次", 409)
        book["closed"] = True
    elif action == "draw":
        require(not active, "请先结束当前轮次", 409)
        pid = cmd.get("prizeId")
        p = next((p for p in inventory(book) if p["id"] == pid), None)
        require(p and p["count"], "奖项不存在或名额已用完", 409)
        count = min(p["drawCount"], p["count"])
        key = str(pid)
        seed = seed or secrets.token_hex(32)
        if book["config"]["sealed"]:
            queue = book["sealed"][key]
            size = book["poolSizes"][key] - p["issuedCount"]
            people = {p["id"]:p for p in book["config"]["participants"]}
            chosen = [people[i] for i in queue[:count]]
            require(len(chosen) == count, "封存数据不完整", 409)
            del queue[:count]
        else:
            pool = candidate_pool(book, p)
            size = len(pool)
            chosen = sample(pool, count, seed, pid)
        add_round(book, pid, chosen, op, ts, size)
        book["activeRoundId"] = op
        event.update(prizeId=pid, roundId=op, seed=seed, selected=[p["id"] for p in chosen], pool=size)
    else:
        rid = cmd.get("roundId")
        r = next((r for r in active_rounds(book) if r["roundId"] == rid), None)
        require(r, "轮次不存在或已撤销", 409)
        event["roundId"] = rid
        if action == "undo":
            reason = str(cmd.get("reason", "")).strip()
            require(reason, "撤销需要填写原因")
            require(not active and all(s["status"] not in ("claimed","verified") for s in r["seats"]),
                    "进行中或已核验的轮次不能撤销", 409)
            r["undone"] = True
            if book["config"]["sealed"]:
                book["sealed"][str(r["prizeId"])][:0] = [s["winner"]["id"] for s in r["seats"]]
            event.update(reason=reason)
        else:
            i = cmd.get("seatIndex")
            require(type(i) is int and 0 <= i < len(r["seats"]), "无效席位")
            s = r["seats"][i]
            event.update(seatIndex=i, previousStatus=s["status"])
            if action == "seat":
                status = cmd.get("statusValue")
                require(status in TRANSITIONS[s["status"]], "该席位状态已变化或操作顺序不正确", 409)
                s["status"] = status
                event.update(statusValue=status, winnerId=s["winner"]["id"])
                if cmd.get("clerk"):
                    event["clerk"] = cmd["clerk"]
            elif action == "redraw":
                require(rid == active and s["status"] in ("absent","waived"), "仅可补抽本轮缺席或放弃的席位", 409)
                p = next(p for p in inventory(book) if p["id"] == r["prizeId"])
                seed = seed or secrets.token_hex(32)
                pool = candidate_pool(book, p, True)
                winner = sample(pool, 1, seed, rid)[0]
                reason = str(cmd.get("reason") or "现场缺席")
                event.update(seed=seed, reason=reason, previousId=s["winner"]["id"], winnerId=winner["id"])
                s["redrawHistory"].append(dict(replacedAt=ts, previousWinner=s["winner"], reason=reason))
                s.update(status="pending", winner=winner)
                r["winners"][i] = winner
            else:
                raise DrawError("不支持的操作")
    record(book, event)


def view(book):
    active = next((r for r in book["rounds"] if r["roundId"] == book["activeRoundId"]), None)
    cfg = book["config"]
    return dict(exists=True, mode="live", liveLocked=True, schemaVersion=5,
        session=book["session"], owner=book["owner"], rev=book["rev"], head=book["head"],
        fingerprint=book["fingerprint"], commitment=book["events"][0]["commitment"],
        rosterVersion=cfg["rosterVersion"], participants=cfg["participants"], settings=cfg["settings"],
        prizes=inventory(book), sealed=cfg["sealed"], activeRound=active, rounds=book["rounds"],
        winners=[dict(winner=s["winner"], prizeId=r["prizeId"], prizeName=r["prizeName"],
                      drawId=r["roundId"], timestamp=r["timestamp"], seatIndex=s["seatIndex"],
                      status=s["status"]) for r,s in effective(book)],
        corrections=[{k:e.get(k) for k in ("action","roundId","op","timestamp","seatIndex","reason","previousId","winnerId")}
                     for e in book["events"] if e["action"] in ("redraw","undo")],
        history=[dict(id=r["roundId"], type="draw", mode="live", timestamp=r["timestamp"],
                      prizeId=r["prizeId"], prizeName=r["prizeName"], winners=r["winners"],
                      winnerCount=len(r["seats"]), validPoolCount=r["validPoolCount"],
                      ruleSummary=r["ruleSummary"], undone=r.get("undone", False)) for r in book["rounds"]])


def verify(book):
    """Replay every draw and correction. Supply the originally published head separately."""
    try:
        first = book["events"][0]
        replay = create(book["config"], first["control"], first["op"], seed=first["seed"],
                        session=book["session"], timestamp=first["timestamp"])
        for event in book["events"][1:]:
            command = dict(event, session=replay["session"], rev=replay["rev"])
            apply(replay, command, seed=event.get("seed"), timestamp=event["timestamp"])
        return digest(book) == digest(replay)
    except (DrawError, LookupError, TypeError, ValueError, AttributeError, RecursionError):
        return False


def rehearse(config):
    """Exercise real reducer paths in memory without touching the live book."""
    book = create(config, "A", "init")
    played, checks = 0, []
    def send(action, **fields):
        command = dict(session=book["session"], control=fields.pop("control", book["owner"]), action=action,
                       op="test"+str(book["rev"]), rev=book["rev"], **fields)
        apply(book, command)
        return command

    for p in config["prizes"]:
        left = p["totalCount"]
        while left:
            command = send("draw", prizeId=p["id"])
            rid = book["activeRoundId"]
            left -= len(book["rounds"][-1]["seats"])
            played += 1
            if played == 1:
                book = json.loads(json.dumps(book))
                old_rev = book["rev"]
                apply(book, command)
                require(old_rev == book["rev"], "重复扣减")
                checks.extend(["重载恢复", "回执丢失重试"])
                send("takeover", control="B")
                try:
                    apply(book, dict(command, action="finish", op="stale", rev=book["rev"]))
                except DrawError:
                    checks.append("旧控台拒写")
                else:
                    raise DrawError("旧控台仍可写入")
                trial = json.loads(json.dumps(book))
                seat = dict(roundId=rid, seatIndex=0, session=trial["session"], control="B")
                apply(trial, dict(seat, action="seat", statusValue="absent", op="abs", rev=trial["rev"]))
                if candidate_pool(trial, p, True):
                    apply(trial, dict(seat, action="redraw", op="redraw", rev=trial["rev"]))
                    require(verify(trial) and inventory(trial) == inventory(book), "补抽对账失败")
                    checks.append("缺席补抽")
                else:
                    checks.append("无替补人选")
            send("finish")
    require(not any(p["count"] for p in inventory(book)), "库存不符")
    ids = [s["winner"]["id"] for r,s in effective(book)]
    require(config["allowRepeatWinner"] or len(set(ids)) == len(ids), "检测到重复中奖")
    require(verify(book), "事件重放不一致")
    return dict(rounds=played, seats=len(ids), people=len(set(ids)), remaining=0,
                checks=checks+["库存对账", "逐轮重放"])


if __name__ == "__main__":
    import argparse
    from pathlib import Path
    parser = argparse.ArgumentParser(description="离线复核 v5 完整进度")
    parser.add_argument("file", type=Path)
    parser.add_argument("--head", help="独立留存的最终摘要")
    args = parser.parse_args()
    data = json.loads(args.file.read_text(encoding="utf-8-sig"))
    if not verify(data) or (args.head and args.head != data["head"]):
        parser.exit(1, "未通过复核\n")
    print("复核通过", len(active_rounds(data)), "轮", sum(1 for _ in effective(data)), "席")
    print("名单与规则", data["fingerprint"])
    print("最终摘要", data["head"])
