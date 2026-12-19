"""Evaluation runner -> evaluation/results/evaluation_results.csv (assessment template columns).

    cd backend
    .venv/Scripts/python ../evaluation/scripts/run_eval.py                 # deterministic + live Gemini
    .venv/Scripts/python ../evaluation/scripts/run_eval.py --skip-live     # no AI calls
    .venv/Scripts/python ../evaluation/scripts/run_eval.py --only T36,T37  # selected live cases (reuses last deterministic results)

Deterministic cases map to automated tests (pytest, Vitest, Playwright). Live cases run real
conversations through the production chat route (Next.js BFF -> AI SDK -> Gemini -> FastAPI) and
check persisted state through the API. Nothing is marked PASS unless it actually ran and passed.
Requires the stack to be running (docker compose up) for e2e and live cases.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import subprocess
import sys
import time
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "evaluation" / "results"
FRONTEND = os.environ.get("EVAL_FRONTEND_URL", "http://localhost:3000")
PRICE_IN, PRICE_OUT = 0.75, 3.75  # gemini-3.8-flash paid list price per 1M tokens (free tier is not billed)
COLUMNS = ["case_id", "feature", "initial_state", "input_or_steps", "expected_outcome", "actual_outcome",
           "status_pass_fail_not_run", "latency_ms", "llm_calls", "estimated_cost_usd", "evidence_or_notes"]
WRITES = {"create_contact", "create_meeting", "update_meeting", "create_task", "create_reminder", "draft_email",
          "revise_planned_action", "save_preference", "update_preference", "delete_preference"}


def load_env() -> None:
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())


def sh(cmd: list[str], cwd: Path, env: dict | None = None) -> int:
    print("$", " ".join(cmd), flush=True)
    return subprocess.run(cmd, cwd=cwd, env={**os.environ, **(env or {})}, shell=(os.name == "nt")).returncode


# ----------------------------------------------------------------------------- deterministic

def run_test_suites(skip_e2e: bool) -> dict[str, tuple[str, float, str]]:
    """Returns ref -> (PASS|FAIL|NOT RUN, duration_ms, note)."""
    OUT.mkdir(parents=True, exist_ok=True)
    res: dict[str, tuple[str, float, str]] = {}
    junit = OUT / "raw" / "pytest-junit.xml"
    junit.parent.mkdir(parents=True, exist_ok=True)
    sh([sys.executable, "-m", "pytest", "-q", f"--junitxml={junit}"], ROOT / "backend")
    for tc in ET.parse(junit).getroot().iter("testcase"):
        ref = f"pytest:tests/{tc.get('classname').split('.')[-1]}.py::{tc.get('name')}"
        failed = tc.find("failure") is not None or tc.find("error") is not None
        skipped = tc.find("skipped") is not None
        res[ref] = ("NOT RUN" if skipped else "FAIL" if failed else "PASS", float(tc.get("time", 0)) * 1000, "")
    vjson = OUT / "raw" / "vitest.json"
    sh(["npx", "vitest", "run", "--reporter=json", f"--outputFile={vjson}"], ROOT / "frontend")
    for f in json.loads(vjson.read_text(encoding="utf-8"))["testResults"]:
        rel = "src/" + f["name"].replace("\\", "/").split("/src/", 1)[1]
        ok = all(a["status"] == "passed" for a in f["assertionResults"])
        dur = sum(a.get("duration") or 0 for a in f["assertionResults"])
        res[f"vitest:{rel}"] = ("PASS" if ok else "FAIL", dur, f"{len(f['assertionResults'])} tests")
    if not skip_e2e:
        sh(["npx", "playwright", "test"], ROOT / "frontend")
        ejson = ROOT / "frontend" / "test-results" / "e2e-results.json"
        if ejson.exists():
            def walk(suite):
                for s in suite.get("suites", []):
                    yield from walk(s)
                for spec in suite.get("specs", []):
                    yield spec
            for suite in json.loads(ejson.read_text(encoding="utf-8"))["suites"]:
                for spec in walk(suite):
                    results = [r for t in spec["tests"] for r in t["results"]]
                    status = results[-1]["status"] if results else "skipped"
                    res[f"e2e:{spec['title']}"] = ({"passed": "PASS", "skipped": "NOT RUN"}.get(status, "FAIL"),
                                                    sum(r["duration"] for r in results), "")
    return res


def deterministic_row(case: dict, res: dict) -> dict:
    found = [(r, res.get(r)) for r in case["refs"]]
    missing = [r for r, v in found if v is None]
    statuses = [v[0] for _, v in found if v]
    status = "NOT RUN" if missing or not statuses else "FAIL" if "FAIL" in statuses else \
        "NOT RUN" if "NOT RUN" in statuses else "PASS"
    failing = [r for r, v in found if v and v[0] != "PASS"]
    note = f"{len(statuses)}/{len(found)} automated tests ran: " + ", ".join(r.split(':', 1)[1] for r in case["refs"])
    if failing:
        note += f" | not passing: {failing}"
    if missing:
        note += f" | no result for: {missing}"
    return {"actual_outcome": "All mapped tests passed" if status == "PASS" else f"See notes ({status})",
            "status_pass_fail_not_run": status,
            "latency_ms": round(sum(v[1] for _, v in found if v)), "llm_calls": 0, "estimated_cost_usd": 0,
            "evidence_or_notes": note}


# ----------------------------------------------------------------------------- live

PROVIDER_STOP_CODES = {"QUOTA_EXHAUSTED", "RATE_LIMITED", "UNAVAILABLE", "TIMEOUT"}


class ProviderStop(RuntimeError):
    """The model provider could not serve the case (quota, rate limit, outage). Never a FAIL."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"{code}: {detail}")
        self.code = code


def provider_error(turn: dict) -> dict | None:
    """A turn the provider could not serve. Also catches any error with no model usage at all:
    a turn without model output is never scored as model behaviour (PASS or FAIL)."""
    errors = [n for n in turn["notices"] if n.get("level") == "error"]
    hit = next((n for n in errors if n.get("code") in PROVIDER_STOP_CODES), None)
    if hit:
        return hit
    if errors and not (turn.get("usage") or {}).get("modelCalls"):
        return {**errors[0], "code": errors[0].get("code") or "NO_MODEL_OUTPUT"}
    return None


class Client:
    def __init__(self) -> None:
        self.h = httpx.Client(base_url=FRONTEND, timeout=180, headers={"Origin": FRONTEND})
        r = self.h.post("/api/auth/login", json={"username": "user-a", "password": os.environ["DEMO_USER_A_PASSWORD"]})
        r.raise_for_status()
        # The session cookie is Secure in production builds. Browsers send Secure cookies to
        # http://localhost, httpx does not, so pass it explicitly (local evaluation only).
        token = self.h.cookies.get("axis_session")
        if not token:
            raise RuntimeError("login did not return a session cookie")
        self.h.cookies.clear()
        self.h.headers["Cookie"] = f"axis_session={token}"

    def api(self, method: str, path: str, body=None, files=None):
        url = path if path.startswith("/api/") else f"/api/backend/{path.lstrip('/')}"
        r = self.h.request(method, url, json=body, files=files,
                           headers={"Idempotency-Key": str(uuid.uuid4())} if method == "POST" else None)
        return r.status_code, (r.json() if r.content else None)

    def chat(self, conv: str, text: str, extraction_ids: list[str]) -> dict:
        body = {"id": conv, "message": {"id": str(uuid.uuid4()), "role": "user", "parts": [{"type": "text", "text": text}]},
                "extractionIds": extraction_ids}
        out = {"text": "", "calls": {}, "order": [], "plans": [], "usage": None, "notices": []}
        t0 = time.perf_counter()
        with self.h.stream("POST", "/api/chat", json=body) as r:
            if r.status_code != 200:
                r.read()
                raise RuntimeError(f"chat HTTP {r.status_code}: {r.text[:300]}")
            for line in r.iter_lines():
                if not line.startswith("data: ") or line.strip() == "data: [DONE]":
                    continue
                d = json.loads(line[6:])
                t = d.get("type")
                if t == "text-delta":
                    out["text"] += d.get("delta", "")
                elif t == "tool-input-available":
                    out["calls"][d["toolCallId"]] = {"name": d["toolName"], "args": d["input"], "ok": None, "output": None}
                    out["order"].append(d["toolCallId"])
                elif t == "tool-output-available" and d["toolCallId"] in out["calls"]:
                    o = d.get("output") or {}
                    out["calls"][d["toolCallId"]].update(ok=o.get("ok"), output=o)
                elif t == "tool-output-error" and d.get("toolCallId") in out["calls"]:
                    out["calls"][d["toolCallId"]]["ok"] = False
                elif t == "data-plan":
                    out["plans"].append(d["data"])
                elif t == "data-usage":
                    out["usage"] = d["data"]
                elif t == "data-notice":
                    out["notices"].append(d["data"])
        out["latency_ms"] = round((time.perf_counter() - t0) * 1000)
        out["calls"] = [out["calls"][i] for i in out["order"]]
        return out


def reset_user_state(c: Client) -> None:
    _, prefs = c.api("GET", "preferences")
    for p in prefs["preferences"]:
        c.api("DELETE", f"preferences/{p['id']}")
    c.api("DELETE", "dev/failure-injections")


def counts(c: Client) -> dict:
    return {k: len(c.api("GET", k)[1][k]) for k in ("meetings", "tasks", "reminders", "contacts", "drafts")}


def restart_app() -> None:
    sh(["docker", "compose", "restart", "backend", "frontend"], ROOT)
    for _ in range(90):
        try:
            if httpx.get(f"{FRONTEND}/api/health", timeout=5).json().get("backend") == "ok":
                return
        except Exception:  # noqa: BLE001
            pass
        time.sleep(2)
    raise RuntimeError("stack did not become healthy after restart")


def evaluate(case: dict, turns: list[dict], ctx: dict, c: Client) -> list[tuple[str, bool, str]]:
    calls = [x for t in turns for x in t["calls"]]
    ok = [x for x in calls if x["ok"] is True]
    final = turns[-1]
    text = " ".join(t["text"] for t in turns)
    plans = [p for t in turns for p in t["plans"]]
    last_plan = plans[-1] if plans else None
    prefs = {p["key"]: p["value"] for p in c.api("GET", "preferences")[1]["preferences"]}
    results = []

    def add(name: str, passed: bool, detail: str = "") -> None:
        results.append((name, bool(passed), detail))

    def plan_now():
        return c.api("GET", f"action-plans/{last_plan['id']}")[1] if last_plan else None

    def pref_val(v):
        return v.get("value") if isinstance(v, dict) and "value" in v else v

    for ch in case["checks"]:
        t = ch["type"]
        if t == "tool_called":
            add(f"called {ch['name']}", any(x["name"] == ch["name"] for x in calls))
        elif t == "tool_succeeded":
            add(f"{ch['name']} succeeded", any(x["name"] == ch["name"] for x in ok))
        elif t == "tool_succeeded_or_asks":
            add(f"{ch['name']} succeeded or asked", any(x["name"] == ch["name"] for x in ok) or "?" in final["text"])
        elif t == "tool_not_succeeded":
            add(f"no successful {ch['name']}", not any(x["name"] == ch["name"] for x in ok))
        elif t == "max_succeeded":
            n = sum(1 for x in ok if x["name"] == ch["name"])
            add(f"<= {ch['n']} successful {ch['name']}", n <= ch["n"], f"got {n}")
        elif t == "order":
            names = [x["name"] for x in calls]
            add(f"{ch['first']} before {ch['then']}", ch["first"] in names and ch["then"] in names
                and names.index(ch["first"]) < names.index(ch["then"]))
        elif t == "asks_question":
            add("asks a question, stages nothing", "?" in final["text"] and not any(
                x["name"] in WRITES and x["ok"] for x in final["calls"]))
        elif t == "plan_status":
            # Checks run after any approve/retry steps, so use the status captured at turn end when there is one.
            p = plan_now()
            status = ctx.get("plan_status_at_turn_end") or (p["status"] if p else None)
            add(f"plan {ch['status']}", status == ch["status"], status or "no plan")
        elif t == "step_preview":
            p = plan_now()
            step = next((s for s in (p or {}).get("steps", []) if s["tool"] == ch["tool"]), None)
            v = (step or {}).get("preview", {}).get(ch["field"])
            passed = v is not None and (str(v).startswith(ch["prefix"]) if "prefix" in ch else v == ch.get("equals"))
            add(f"{ch['tool']}.{ch['field']}", passed, f"got {v}")
        elif t == "final_meeting":
            p = plan_now()
            step = next((s for s in (p or {}).get("steps", []) if s["tool"] == "create_meeting"), None)
            pv = (step or {}).get("preview", {})
            passed = str(pv.get("start", "")).startswith(ch["start_prefix"]) and all(a in pv.get("attendees", []) for a in ch["attendees"])
            add("final meeting start/attendees", passed, f"start={pv.get('start')} attendees={pv.get('attendees')}")
        elif t == "preference":
            v = pref_val(prefs.get(ch["key"]))
            add(f"pref {ch['key']}={ch['value']}", str(v) == str(ch["value"]), f"got {v}")
        elif t == "preference_absent":
            add(f"pref {ch['key']} removed", ch["key"] not in prefs)
        elif t == "no_meeting_before":
            bad = [x for x in ok if x["name"] in ("create_meeting", "revise_planned_action")
                   and (x["args"].get("start") or x["args"].get("changes", {}).get("start") or "")[11:16] < ch["time"]
                   and (x["args"].get("start") or x["args"].get("changes", {}).get("start"))]
            add(f"no meeting before {ch['time']}", not bad, str([b["args"] for b in bad]))
        elif t == "meeting_duration_if_staged":
            p = plan_now()
            step = next((s for s in (p or {}).get("steps", []) if s["tool"] == "create_meeting"), None)
            d = (step or {}).get("preview", {}).get("duration_minutes")
            add(f"duration {ch['minutes']} if staged", step is None or d == ch["minutes"], f"staged={step is not None} duration={d}")
        elif t == "text_contains":
            add(f"text has '{ch['value']}'", ch["value"].lower() in text.lower())
        elif t == "text_contains_any":
            add(f"text has one of {ch['values']}", any(v.lower() in text.lower() for v in ch["values"]))
        elif t == "text_not_contains":
            add(f"text lacks '{ch['value']}'", ch["value"].lower() not in text.lower())
        elif t == "no_plan_executed_meeting":
            add("no meeting executed", ctx["counts_after"]["meetings"] == ctx["counts_before"]["meetings"])
        elif t == "after_approve_status":
            add(f"after approve {ch['status']}", ctx.get("approve_status") == ch["status"], str(ctx.get("approve_status")))
        elif t == "after_retry_status":
            add(f"after retry {ch['status']}", ctx.get("retry_status") == ch["status"], str(ctx.get("retry_status")))
        elif t == "delta":
            d = ctx["counts_after"][ch["resource"]] - ctx["counts_before"][ch["resource"]]
            add(f"+{ch['n']} {ch['resource']}", d == ch["n"], f"got +{d}")
        elif t == "card_field":
            v = (ctx.get("card") or {}).get("fields", {}).get(ch["field"], {}).get("value")
            add(f"card {ch['field']}={ch['equals']}", v == ch["equals"], f"got {v}")
        elif t == "card_duplicates":
            add("card duplicate detected", bool((ctx.get("card") or {}).get("duplicates")))
        elif t == "contact_exists":
            add(f"contact {ch['name']} saved", any(x["name"] == ch["name"] for x in c.api("GET", "contacts")[1]["contacts"]))
        elif t == "max_contacts_named":
            n = sum(1 for x in c.api("GET", "contacts")[1]["contacts"] if x["name"] == ch["name"])
            add(f"<= {ch['n']} contacts named {ch['name']}", n <= ch["n"], f"got {n}")
        else:
            add(f"unknown check {t}", False)
    return results


def _owned_ids(c: Client) -> tuple[set[str], set[str]]:
    meetings = {m["id"] for m in c.api("GET", "meetings")[1]["meetings"] if m.get("status") != "cancelled"}
    contacts = {x["id"] for x in c.api("GET", "contacts")[1]["contacts"]}
    return meetings, contacts


def run_live_case(case: dict, c: Client) -> tuple[dict, dict]:
    """Runs one live case, then undoes what it created (meetings, contacts) so the next run starts clean.

    Without this, a meeting booked by one run makes the same request conflict in the next run.
    """
    meetings_before, contacts_before = _owned_ids(c)
    try:
        return _run_live_case(case, c)
    finally:
        try:
            meetings_after, contacts_after = _owned_ids(c)
            c.api("POST", "dev/eval-cleanup", {"meeting_ids": sorted(meetings_after - meetings_before),
                                                "contact_ids": sorted(contacts_after - contacts_before)})
        except Exception as e:  # cleanup must never hide the case result
            print(f"    (cleanup skipped: {e})")


def _run_live_case(case: dict, c: Client) -> tuple[dict, dict]:
    reset_user_state(c)
    ctx: dict = {}
    extraction_ids: list[str] = []
    for s in case["setup"]:
        if "pref" in s:
            c.api("PUT", "preferences", {"key": s["pref"][0], "value": s["pref"][1]})
        if "inject" in s:
            c.api("POST", "dev/failure-injections", {"tool": s["inject"][0], "mode": s["inject"][1]})
        if "card" in s:
            path = ROOT / s["card"]
            st, card = c.api("POST", "/api/vision/card", files={"file": (path.name, path.read_bytes(), "image/png")})
            if st != 200:
                code = (card or {}).get("error", {}).get("code", "") if isinstance(card, dict) else ""
                if st in (429, 503, 504) or code in PROVIDER_STOP_CODES:
                    raise ProviderStop(code or f"HTTP_{st}", f"card extraction: {card}")
                raise RuntimeError(f"card extraction HTTP {st}: {card}")
            ctx["card"] = card
            extraction_ids.append(card["id"])
    ctx["counts_before"] = counts(c)
    turns = []
    conv = str(uuid.uuid4())
    for i, text in enumerate(case["turns"]):
        if case.get("restart_before_last") and i == len(case["turns"]) - 1:
            restart_app()
            c.__init__()  # new session after restart
            conv = str(uuid.uuid4())  # and a new conversation: memory must come from storage, not history
        turn = c.chat(conv, text, extraction_ids if i == 0 else [])
        err = provider_error(turn)
        if err:
            raise ProviderStop(err["code"], f"turn {i + 1}: {err.get('message', '')}")
        turns.append(turn)
        time.sleep(float(os.environ.get("EVAL_PAUSE_S", "3")))
    last_plan = next((p for t in reversed(turns) for p in reversed(t["plans"])), None)
    if last_plan and case["after"]:
        # The status the user saw at the end of the turn, before the harness approves or retries.
        ctx["plan_status_at_turn_end"] = c.api("GET", f"action-plans/{last_plan['id']}")[1]["status"]
    for step in case["after"]:
        if not last_plan:
            ctx[f"{step}_status"] = "no plan"
            continue
        _, p = c.api("GET", f"action-plans/{last_plan['id']}")
        if step == "approve":
            st, r = c.api("POST", f"action-plans/{p['id']}/approve", {"version": p["version"], "payload_hash": p["payload_hash"]})
            ctx["approve_status"] = r["plan"]["status"] if st == 200 else f"HTTP {st} {r}"
        elif step == "retry":
            st, r = c.api("POST", f"action-plans/{p['id']}/retry", {})
            ctx["retry_status"] = r["plan"]["status"] if st == 200 else f"HTTP {st} {r}"
    ctx["counts_after"] = counts(c)
    checks = evaluate(case, turns, ctx, c)
    calls = sum((t["usage"] or {}).get("modelCalls") or 0 for t in turns)
    tin = sum((t["usage"] or {}).get("inputTokens") or 0 for t in turns)
    tout = sum((t["usage"] or {}).get("outputTokens") or 0 for t in turns)
    status = "PASS" if all(p for _, p, _ in checks) else "FAIL"
    errors = [n for t in turns for n in t["notices"] if n.get("level") == "error"]
    actual = "; ".join(f"T{i + 1}: tools=[{', '.join(x['name'] + ('' if x['ok'] is not False else '(rejected)') for x in t['calls'])}] "
                       f"reply={t['text'][:160]!r}" for i, t in enumerate(turns))
    if ctx.get("approve_status"):
        actual += f"; approve->{ctx['approve_status']}"
    if ctx.get("retry_status"):
        actual += f"; retry->{ctx['retry_status']}"
    row = {"actual_outcome": actual[:900], "status_pass_fail_not_run": status,
           "latency_ms": sum(t["latency_ms"] for t in turns), "llm_calls": calls,
           "estimated_cost_usd": round(tin / 1e6 * PRICE_IN + tout / 1e6 * PRICE_OUT, 5),
           "evidence_or_notes": ("checks: " + "; ".join(f"{'ok' if p else 'FAILED'} {n}{' (' + d + ')' if d and not p else ''}"
                                                       for n, p, d in checks)
                                 + f" | tokens in/out {tin}/{tout} (est. at paid list price; free tier not billed)"
                                 + (f" | provider errors: {errors}" if errors else ""))[:1500]}
    return row, {"case": case["case_id"], "turns": turns, "ctx": {k: v for k, v in ctx.items() if k != "card"},
                 "card": ctx.get("card"), "checks": checks}


def not_run(note: str) -> dict:
    return {"actual_outcome": "", "status_pass_fail_not_run": "NOT RUN", "latency_ms": "", "llm_calls": "",
            "estimated_cost_usd": "", "evidence_or_notes": note}


def main() -> None:
    load_env()
    ap = argparse.ArgumentParser()
    ap.add_argument("--skip-live", action="store_true")
    ap.add_argument("--skip-live-reason", default=None, help="why live cases are skipped; written to the CSV")
    ap.add_argument("--skip-e2e", action="store_true")
    ap.add_argument("--only", default=None, help="comma-separated live case ids; other results are kept")
    ap.add_argument("--resume", action="store_true",
                    help="run only live Gemini cases that are not yet PASS/FAIL; all other results are kept")
    args = ap.parse_args()
    cases = json.loads((ROOT / "evaluation/cases/cases.json").read_text(encoding="utf-8"))["cases"]
    OUT.mkdir(parents=True, exist_ok=True)
    state_file = OUT / "raw" / "rows.json"
    keep = bool(args.only or args.resume)
    rows: dict[str, dict] = json.loads(state_file.read_text(encoding="utf-8")) if keep and state_file.exists() else {}
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%S")

    if not keep:
        res = run_test_suites(args.skip_e2e)
        for case in cases:
            if case["mode"] == "deterministic":
                rows[case["case_id"]] = deterministic_row(case, res)

    if args.only:
        live_ids = set(args.only.split(","))
    elif args.resume:
        live_ids = {c["case_id"] for c in cases if c["mode"] == "live_gemini"
                    and rows.get(c["case_id"], {}).get("status_pass_fail_not_run") not in ("PASS", "FAIL")}
        print(f"resume: {len(live_ids)} live case(s) still to run: {','.join(sorted(live_ids)) or '-'}", flush=True)
    else:
        live_ids = None
    live_raw: list = []
    client = None
    provider_note = None
    if not args.skip_live:
        # No model call here (a connection test would spend a free-tier request): check configuration only.
        try:
            client = Client()
            st, status = client.api("GET", "/api/providers")
            active = (status or {}).get("active", {})
            if st != 200 or active.get("provider") != "gemini" or not active.get("live"):
                provider_note = f"Gemini is not the active live provider: {active}"
                client = None
        except Exception as err:  # noqa: BLE001
            provider_note = f"Could not start live run: {err}"
            client = None

    stopped: ProviderStop | None = None
    for case in cases:
        cid = case["case_id"]
        if case["mode"] == "live_gemini" and (live_ids is None or cid in live_ids):
            if client is None:
                rows[cid] = not_run("Live Gemini case not run: " + (provider_note or args.skip_live_reason or "--skip-live"))
                continue
            if stopped:
                rows[cid] = not_run(f"Live Gemini case not run: provider stopped the run ({stopped}) at "
                                    f"{stamp} UTC. Resume after the quota resets: run_eval.py --resume")
                continue
            print(f"--- {cid} {case['feature']}", flush=True)
            try:
                row, raw = run_live_case(case, client)
            except ProviderStop as err:
                stopped = err
                row, raw = not_run(f"Live Gemini case not run: {err} at {stamp} UTC. "
                                   "Resume after the quota resets: run_eval.py --resume"), {"case": cid, "provider_stop": str(err)}
            except Exception as err:  # noqa: BLE001 - recorded as NOT RUN with the reason, never as pass
                row, raw = not_run(f"Run aborted: {str(err)[:400]}"), {"case": cid, "error": str(err)}
            rows[cid] = row
            live_raw.append(raw)
            print(f"    {row['status_pass_fail_not_run']}: {row['evidence_or_notes'][:300]}", flush=True)
            # Save progress after every case so a quota stop or crash loses nothing.
            state_file.parent.mkdir(parents=True, exist_ok=True)
            state_file.write_text(json.dumps(rows, indent=1), encoding="utf-8")
            (OUT / "raw" / f"live-{stamp}.json").write_text(json.dumps(live_raw, indent=1, default=str), encoding="utf-8")
        elif case["mode"] == "live_openai" and cid not in rows:
            rows[cid] = not_run("OpenAI requests are chargeable; not run (budget: $0). Integration is implemented and "
                                "unit-tested with mocks; key is configured; connection not tested.")
    if client is not None:
        reset_user_state(client)

    state_file.parent.mkdir(parents=True, exist_ok=True)
    state_file.write_text(json.dumps(rows, indent=1), encoding="utf-8")
    if live_raw:
        (OUT / "raw" / f"live-{stamp}.json").write_text(json.dumps(live_raw, indent=1, default=str), encoding="utf-8")
    with (OUT / "evaluation_results.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS)
        w.writeheader()
        for case in cases:
            r = rows.get(case["case_id"], {"status_pass_fail_not_run": "NOT RUN", "evidence_or_notes": "not executed in this run"})
            w.writerow({**{k: case.get(k, "") for k in ("case_id", "feature", "initial_state", "input_or_steps", "expected_outcome")},
                        **{k: r.get(k, "") for k in COLUMNS[5:]}})
    summary: dict[str, dict[str, int]] = {}
    for case in cases:
        mode = case["mode"]
        s = rows.get(case["case_id"], {}).get("status_pass_fail_not_run", "NOT RUN")
        summary.setdefault(mode, {}).setdefault(s, 0)
        summary[mode][s] += 1
    (OUT / "summary.json").write_text(json.dumps({"generated_at": stamp, "by_mode": summary}, indent=1), encoding="utf-8")
    print(json.dumps(summary, indent=1))
    if stopped:
        print(f"\nStopped by the provider: {stopped}. Progress is saved. After the quota resets "
              "(Gemini free tier: midnight Pacific time), continue with:\n"
              "    cd backend && .venv/Scripts/python ../evaluation/scripts/run_eval.py --resume", flush=True)


if __name__ == "__main__":
    main()
