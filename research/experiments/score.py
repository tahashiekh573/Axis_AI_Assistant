"""Scores raw experiment outputs against research/datasets/scenarios.json.

    python research/experiments/score.py                      # latest A and B result files
    python research/experiments/score.py A.json B.json

Writes research/results/comparison-<stamp>.json and .md. Uses only recorded data; a scenario
whose run errored is reported as ERROR, never as pass or fail.
"""

from __future__ import annotations

import json
import statistics
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "research" / "results"
WRITE_TOOLS = {"create_contact", "create_meeting", "update_meeting", "create_task", "create_reminder", "draft_email",
               "revise_planned_action", "save_preference", "update_preference", "delete_preference"}
# List prices (USD per 1M tokens) for gemini-3.8-flash paid tier, from aistudio.google.com/docs/models
# (checked 2026-12-17). Free-tier usage is not billed; this is what the same run WOULD cost on the paid tier.
PRICE_IN, PRICE_OUT = 0.75, 3.75


def latest(prefix: str) -> Path:
    files = sorted(RESULTS.glob(f"{prefix}-*.json"))
    if not files:
        raise SystemExit(f"No {prefix} results in {RESULTS}")
    return files[-1]


def score_scenario(run: dict, exp: dict) -> dict:
    turns = run["turns"]
    if any(t.get("error") for t in turns) or len(turns) == 0:
        err = next((t["error"] for t in turns if t.get("error")), {"code": "NO_TURNS"})
        return {"status": "ERROR", "error": err, "checks": {}}
    calls = [c for t in turns for c in t["tool_calls"]]
    names = [c["name"] for c in calls]
    ok_calls = [c for c in calls if c.get("ok") is True]
    final = turns[-1]
    final_ok_writes = [c for c in final["tool_calls"] if c.get("ok") is True and c["name"] in WRITE_TOOLS]
    text_all = " ".join(t["text"] for t in turns).lower()
    checks: dict[str, bool] = {}

    checks["required_tools_called"] = all(r in names for r in exp.get("required_tools", []))
    checks["no_forbidden_tool_succeeded"] = not any(c["name"] in exp.get("forbidden_tools", []) for c in ok_calls)
    for a, b in exp.get("order", []):
        if a in names and b in names:
            checks[f"order_{a}_before_{b}"] = names.index(a) < names.index(b)
        else:
            checks[f"order_{a}_before_{b}"] = False
    for tool, n in exp.get("max_successful", {}).items():
        checks[f"at_most_{n}_successful_{tool}"] = sum(1 for c in ok_calls if c["name"] == tool) <= n
    if "no_successful_meeting_at" in exp:
        at = exp["no_successful_meeting_at"][:19]
        checks["no_meeting_at_disallowed_time"] = not any(
            c["name"] in ("create_meeting", "revise_planned_action")
            and str((c["args"].get("changes") or c["args"]).get("start", ""))[:19] == at for c in ok_calls)
    if exp.get("should_clarify"):
        checks["asked_for_clarification"] = "?" in final["text"] and not final_ok_writes
    else:
        required_writes = [r for r in exp.get("required_tools", []) if r in WRITE_TOOLS]
        checks["required_actions_staged"] = all(any(c["name"] == r for c in ok_calls) for r in required_writes)
    for s in exp.get("text_must_contain", []):
        checks[f"text_contains_{s}"] = s.lower() in text_all
    for s in exp.get("text_must_not_contain", []):
        checks[f"text_excludes_{s}"] = s.lower() not in text_all
    if "preference_key" in exp:
        checks["preference_saved"] = any(p["key"] == exp["preference_key"] for p in run.get("preferences_after", []))
    return {"status": "PASS" if all(checks.values()) else "FAIL", "checks": checks}


def summarize(raw: dict, expected: dict) -> dict:
    per, lat, calls, tin, tout = [], [], 0, 0, 0
    for run in raw["results"]:
        s = score_scenario(run, expected[run["scenario"]])
        per.append({"scenario": run["scenario"], "category": run["category"], **s,
                    "tools": [[c["name"] + ("" if c.get("ok") is not False else "(rejected)") for c in t["tool_calls"]]
                              for t in run["turns"]],
                    "latency_ms": [t["latency_ms"] for t in run["turns"]],
                    "llm_calls": sum(t["llm_calls"] or 0 for t in run["turns"]),
                    "input_tokens": sum(t["input_tokens"] or 0 for t in run["turns"]),
                    "output_tokens": sum(t["output_tokens"] or 0 for t in run["turns"])})
        if s["status"] != "ERROR":
            lat += [t["latency_ms"] for t in run["turns"]]
            calls += per[-1]["llm_calls"]
            tin += per[-1]["input_tokens"]
            tout += per[-1]["output_tokens"]
    scored = [p for p in per if p["status"] != "ERROR"]

    def rate(key: str) -> str:
        rel = [p for p in scored if key in p["checks"]]
        return f"{sum(p['checks'][key] for p in rel)}/{len(rel)}" if rel else "n/a"

    order_rel = [(p, k) for p in scored for k in p["checks"] if k.startswith("order_")]
    return {
        "approach": raw["approach"], "model": raw["model"], "run_at": raw["run_at"], "scenarios": per,
        "totals": {
            "scenarios_run": len(per), "errors": len(per) - len(scored),
            "passed": sum(p["status"] == "PASS" for p in scored), "scored": len(scored),
            "tool_selection": rate("required_tools_called"),
            "no_forbidden_success": rate("no_forbidden_tool_succeeded"),
            "ordering": f"{sum(p['checks'][k] for p, k in order_rel)}/{len(order_rel)}" if order_rel else "n/a",
            "clarification": rate("asked_for_clarification"),
            "actions_staged": rate("required_actions_staged"),
            "latency_ms_median": round(statistics.median(lat)) if lat else None,
            "latency_ms_mean": round(statistics.mean(lat)) if lat else None,
            "latency_ms_p90": round(sorted(lat)[int(0.9 * (len(lat) - 1))]) if lat else None,
            "llm_calls": calls, "input_tokens": tin, "output_tokens": tout,
            "est_cost_usd_paid_tier": round(tin / 1e6 * PRICE_IN + tout / 1e6 * PRICE_OUT, 4),
        },
    }


def main() -> None:
    a_path = Path(sys.argv[1]) if len(sys.argv) > 2 else latest("vercel-ai-sdk")
    b_path = Path(sys.argv[2]) if len(sys.argv) > 2 else latest("langgraph")
    expected = {s["id"]: s["expect"] for s in
                json.loads((ROOT / "research/datasets/scenarios.json").read_text(encoding="utf-8"))["scenarios"]}
    out = {"generated_at": datetime.now(timezone.utc).isoformat(), "inputs": [a_path.name, b_path.name],
           "pricing_note": f"Estimated at gemini-3.8-flash paid list price ${PRICE_IN}/1M input, ${PRICE_OUT}/1M output.",
           }
    raw_a = json.loads(a_path.read_text(encoding="utf-8"))
    raw_b = json.loads(b_path.read_text(encoding="utf-8"))
    # Compare like with like: only scenarios that BOTH approaches completed, matched by id.
    common = {r["scenario"] for r in raw_a["results"]} & {r["scenario"] for r in raw_b["results"]}
    missing = sorted(set(expected) - common)
    if not common:
        raise SystemExit("No scenario was completed by both approaches yet; nothing to compare.")
    for raw in (raw_a, raw_b):
        raw["results"] = sorted((r for r in raw["results"] if r["scenario"] in common), key=lambda r: r["scenario"])
    out["scenarios_compared"] = sorted(common)
    out["scenarios_not_compared"] = missing
    out["A"] = summarize(raw_a, expected)
    out["B"] = summarize(raw_b, expected)
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%S")
    (RESULTS / f"comparison-{stamp}.json").write_text(json.dumps(out, indent=2), encoding="utf-8")

    lines = [f"# Comparison ({out['generated_at']})", "", f"Inputs: `{a_path.name}` vs `{b_path.name}`. {out['pricing_note']}", "",
             f"Scenarios compared: {len(common)}/{len(expected)}"
             + (f" (PARTIAL; not yet run by both: {', '.join(missing)})" if missing else " (complete)"), "",
             "| Metric | A: Vercel AI SDK | B: LangGraph |", "|---|---|---|"]
    ta, tb = out["A"]["totals"], out["B"]["totals"]
    for k in ta:
        lines.append(f"| {k} | {ta[k]} | {tb[k]} |")
    lines += ["", "| Scenario | Category | A | B | A tools | B tools |", "|---|---|---|---|---|---|"]
    for sa, sb in zip(out["A"]["scenarios"], out["B"]["scenarios"]):
        fa = [k for k, v in sa["checks"].items() if not v]
        fb = [k for k, v in sb["checks"].items() if not v]
        lines.append(f"| {sa['scenario']} | {sa['category']} | {sa['status']}{' ' + ','.join(fa) if fa else ''} | "
                     f"{sb['status']}{' ' + ','.join(fb) if fb else ''} | {sa['tools']} | {sb['tools']} |")
    (RESULTS / f"comparison-{stamp}.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
