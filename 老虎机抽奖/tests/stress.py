"""Run python3 -B tests/stress.py [1000]. Uses no server, network, browser or files for output."""
from pathlib import Path
import sys
import json
from time import perf_counter
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import draw_engine
from server import prepare, ROOT


def main(repeats):
    prizes = json.loads((ROOT / "prizes.json").read_text(encoding="utf-8-sig"))
    # Exercise the actual configured prizes, plus a sparse nested case with strict-first sealing.
    configs = []
    for n, dense, sealed in [(60,True,False),(20,False,True),(1000,True,False),(60,True,True)]:
        people = [dict(id=f"EMP{i:05d}", name=f"模拟{i}",
                       group=(i % 5 if dense else (0 if i < 4 else 2))) for i in range(n)]
        configs.append(prepare(dict(participants=people, rosterVersion="synthetic", prizes=prizes, sealed=sealed)))
    total = runs = 0
    start = perf_counter()
    for i in range(repeats):
        cfg = configs[i % len(configs)]
        report = draw_engine.rehearse(cfg)
        if report["remaining"] or report["seats"] != report["people"]:
            raise RuntimeError(f"round {i} failed")
        total += report["seats"]
        runs += report["rounds"]
    print(f"PASS {repeats} shows / {runs} rounds / {total} seats / zero duplicate or stock errors in {perf_counter()-start:.2f}s")


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv)>1 else 1000)
