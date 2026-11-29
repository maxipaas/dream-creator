"""Woche-1-Test: 10 Traumsätze durch den Parser, misst Zeit und zeigt das Ergebnis."""
from dotenv import load_dotenv

load_dotenv(__import__("pathlib").Path(__file__).parent.parent / ".env")
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
from dream_parser import parse_dream  # noqa: E402
from sentences import SENTENCES  # noqa: E402

out = []
for s in SENTENCES:
    t = time.time()
    result = parse_dream(s)
    dt = time.time() - t
    out.append({"text": s, "seconds": round(dt, 2), "result": result})
    objs = ", ".join(o["name"] for o in result["objects"]) or "–"
    sc = {k: v for k, v in result["scene"].items() if v is not None}
    print(f"[{dt:4.1f}s] {s}\n        Objekte: {objs}\n        Szene:   {sc}\n        Mood:    {result['mood']}")

Path(__file__).parent.parent.joinpath("out", "parser_test.json").write_text(
    json.dumps(out, ensure_ascii=False, indent=2)
)
print(f"\nMittel: {sum(o['seconds'] for o in out) / len(out):.1f}s pro Satz")
