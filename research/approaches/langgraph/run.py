"""Approach B - LangGraph (Python).

Same model (gemini-3.8-flash, thinking level "low", provider-default temperature), the same
system prompt text and the same 14 tool names/descriptions/JSON schemas (exported from the
TypeScript definitions by research/approaches/vercel-ai-sdk/export-shared.ts), calling the
same FastAPI endpoints with the same user session. Only the orchestration framework differs.

    cd backend
    .venv/Scripts/python ../research/approaches/langgraph/run.py [--only S01,S02]

Makes LIVE Gemini calls. Raw outputs: research/results/langgraph-<timestamp>.json
"""

from __future__ import annotations

import argparse
import json
import os
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Any, TypedDict

import httpx
from langchain_core.messages import AIMessage, AnyMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import StructuredTool
from langchain_google_genai import ChatGoogleGenerativeAI, GoogleGenerativeAIEmbeddings
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages

ROOT = Path(__file__).resolve().parents[3]
MAX_STEPS = 10  # same bound as Approach A (isStepCount(10))


def load_env() -> None:
    """Reads the git-ignored root .env without printing anything."""
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())


load_env()
BACKEND = os.environ.get("RESEARCH_BACKEND_URL", os.environ.get("BACKEND_URL", "http://localhost:8000")).rstrip("/")
CHAT_MODEL = os.environ.get("GEMINI_CHAT_MODEL", "gemini-3.8-flash")
EMBED_MODEL = os.environ.get("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001")
EMBED_DIMS = int(os.environ.get("GEMINI_EMBEDDING_DIMENSIONS", "768"))

READ_TOOLS = {"search_contacts", "check_calendar_availability", "get_preferences", "save_preference",
              "update_preference", "delete_preference"}
STAGE_TOOLS = {"create_contact", "create_meeting", "update_meeting", "create_task", "create_reminder", "draft_email"}


class Backend:
    def __init__(self) -> None:
        self.client = httpx.Client(base_url=BACKEND, timeout=60)
        r = self.client.post("/auth/login", json={"username": "user-a", "password": os.environ["DEMO_USER_A_PASSWORD"]})
        r.raise_for_status()
        self.client.headers["Authorization"] = f"Bearer {r.json()['access_token']}"

    def call(self, method: str, path: str, body: Any = None) -> dict:
        r = self.client.request(method, path, json=body)
        data = r.json() if r.content else {}
        if r.is_error:
            err = data.get("error", {}) if isinstance(data, dict) else {}
            return {"ok": False, "error": {"code": err.get("code", f"HTTP_{r.status_code}"),
                                           "message": err.get("message", "request failed"),
                                           "details": err.get("details", {})}}
        return {"ok": True, **data}

    def raw(self, method: str, path: str, body: Any = None) -> Any:
        r = self.client.request(method, path, json=body)
        r.raise_for_status()
        return r.json()


def build_tools(api: Backend, embedder: GoogleGenerativeAIEmbeddings, ctx: dict) -> list[StructuredTool]:
    defs = json.loads((ROOT / "research/datasets/shared/tools.json").read_text(encoding="utf-8"))

    def make(name: str):
        def run(**args: Any) -> dict:
            if name in READ_TOOLS:
                return api.call("POST", f"/tools/{name}", args)
            if name in STAGE_TOOLS:
                return api.call("POST", "/action-plans/stage",
                                {"conversation_id": ctx["conversation_id"], "turn_id": ctx["turn_id"],
                                 "tool": name, "args": args})
            if name == "search_knowledge_base":
                vec = embedder.embed_query(args["query"])
                r = api.call("POST", "/knowledge/search", {
                    "provider": "gemini", "model": EMBED_MODEL, "dimensions": EMBED_DIMS, "query_embedding": vec,
                    "query_text": args["query"], "top_k": 4,
                    "include_superseded": bool(args.get("include_superseded", False))})
                if r.get("ok"):
                    r["embedding_space"] = f"gemini/{EMBED_MODEL}"
                    for x in r.get("results", []):
                        x["excerpt"] = f"<untrusted_document_excerpt>{x['excerpt']}</untrusted_document_excerpt>"
                return r
            if name == "revise_planned_action":
                return api.call("POST", f"/action-plans/{args['plan_id']}/revise",
                                {"step_ref": args["step_ref"], "changes": args.get("changes", {}),
                                 "conversation_id": ctx["conversation_id"]})
            if name == "cancel_planned_action":
                return api.call("POST", f"/action-plans/{args['plan_id']}/cancel?conversation_id={ctx['conversation_id']}")
            return {"ok": False, "error": {"code": "UNKNOWN_TOOL", "message": name}}
        return run

    return [StructuredTool.from_function(func=make(d["name"]), name=d["name"], description=d["description"],
                                         args_schema=d["parameters"]) for d in defs]


class State(TypedDict):
    messages: Annotated[list[AnyMessage], add_messages]
    llm_calls: int


def sequential_tools(tools: list[StructuredTool]):
    """Runs the tool calls of one model response one at a time, in call order.

    Same semantics as Approach A, which serialises plan mutations: the backend numbers staged steps
    s1, s2, ... in arrival order, so a reminder staged in the same response as its meeting can say
    relative_to_step "s1". LangGraph's prebuilt ToolNode runs calls concurrently, which would make
    those refs depend on thread timing.
    """
    by_name = {t.name: t for t in tools}

    def node(state: "State") -> dict:
        last = state["messages"][-1]
        out = []
        for call in getattr(last, "tool_calls", []) or []:
            tool = by_name.get(call["name"])
            try:
                result = tool.invoke(call["args"]) if tool else {
                    "ok": False, "error": {"code": "UNKNOWN_TOOL", "message": call["name"]}}
            except Exception as err:  # noqa: BLE001 - returned to the model like any tool error
                result = {"ok": False, "error": {"code": "TOOL_ERROR", "message": str(err)[:300]}}
            out.append(ToolMessage(content=json.dumps(result, default=str), name=call["name"],
                                   tool_call_id=call["id"]))
        return {"messages": out}

    return node


def build_graph(llm: ChatGoogleGenerativeAI, tools: list[StructuredTool], system_prompt: str):
    bound = llm.bind_tools(tools)

    def agent(state: State) -> dict:
        reply = bound.invoke([SystemMessage(system_prompt), *state["messages"]])
        return {"messages": [reply], "llm_calls": state.get("llm_calls", 0) + 1}

    def route(state: State) -> str:
        last = state["messages"][-1]
        if isinstance(last, AIMessage) and last.tool_calls and state.get("llm_calls", 0) < MAX_STEPS:
            return "tools"
        return END

    g = StateGraph(State)
    g.add_node("agent", agent)
    g.add_node("tools", sequential_tools(tools))
    g.add_edge(START, "agent")
    g.add_conditional_edges("agent", route, {"tools": "tools", END: END})
    g.add_edge("tools", "agent")
    return g.compile()


def text_of(msg: AIMessage) -> str:
    c = msg.content
    if isinstance(c, str):
        return c
    return "".join(p.get("text", "") for p in c if isinstance(p, dict) and p.get("type") == "text")


STOP_CODES = {"QUOTA_EXHAUSTED", "RATE_LIMITED", "UNAVAILABLE", "TIMEOUT"}


def classify(err: Exception) -> dict:
    s = f"{type(err).__name__}: {err}"
    code = ("QUOTA_EXHAUSTED" if "RESOURCE_EXHAUSTED" in s and "PerDay" in s else
            "RATE_LIMITED" if "429" in s or "RESOURCE_EXHAUSTED" in s else
            "UNAVAILABLE" if "503" in s or "UNAVAILABLE" in s else
            "TIMEOUT" if "timeout" in s.lower() else "ERROR")
    key = os.environ.get("GOOGLE_GENERATIVE_AI_API_KEY", "")
    return {"code": code, "message": (s.replace(key, "[REDACTED]") if key else s)[:300]}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default=None)
    ap.add_argument("--fresh", action="store_true", help="ignore saved progress and start again")
    args = ap.parse_args()
    only = set(args.only.split(",")) if args.only else None
    pause = float(os.environ.get("RESEARCH_PAUSE_MS", "4000")) / 1000
    if not os.environ.get("GOOGLE_GENERATIVE_AI_API_KEY"):
        raise SystemExit("Gemini is not configured; refusing to run the experiment.")

    dataset = json.loads((ROOT / "research/datasets/scenarios.json").read_text(encoding="utf-8"))
    system_prompt = (ROOT / "research/datasets/shared/system_prompt.txt").read_text(encoding="utf-8")
    api = Backend()
    llm = ChatGoogleGenerativeAI(model=CHAT_MODEL, google_api_key=os.environ["GOOGLE_GENERATIVE_AI_API_KEY"],
                                 temperature=None,  # provider default, same as Approach A
                                 thinking_config={"thinking_level": "low"}, max_retries=2, timeout=90)
    embedder = GoogleGenerativeAIEmbeddings(model=EMBED_MODEL, google_api_key=os.environ["GOOGLE_GENERATIVE_AI_API_KEY"],
                                            output_dimensionality=EMBED_DIMS, task_type="RETRIEVAL_QUERY")

    def reset_prefs() -> None:
        for p in api.raw("GET", "/preferences")["preferences"]:
            api.raw("DELETE", f"/preferences/{p['id']}")

    # Progress is saved after every scenario. A scenario stopped by the provider (quota, rate limit,
    # outage, timeout) is not saved, so the next run repeats it; the run stops at the first such stop.
    progress_file = ROOT / "research/results/progress/langgraph.json"
    progress = json.loads(progress_file.read_text(encoding="utf-8")) if progress_file.exists() and not args.fresh else {}
    if progress and progress.get("model") != f"gemini/{CHAT_MODEL}":
        raise SystemExit(f"Saved progress is for {progress.get('model')}; use --fresh to start over with {CHAT_MODEL}.")
    results = progress.get("results", [])
    done = {r["scenario"] for r in results}
    stopped = None
    for sc in dataset["scenarios"]:
        if (only and sc["id"] not in only) or sc["id"] in done:
            continue
        reset_prefs()
        ctx = {"conversation_id": str(uuid.uuid4()), "turn_id": ""}
        api.raw("POST", "/conversations", {"id": ctx["conversation_id"], "title": f"research B {sc['id']}"})
        graph = build_graph(llm, build_tools(api, embedder, ctx), system_prompt)
        history: list[AnyMessage] = []
        turns = []
        for i, user_text in enumerate(sc["turns"]):
            ctx["turn_id"] = f"{sc['id']}-t{i + 1}"
            history.append(HumanMessage(user_text))
            t0 = time.perf_counter()
            try:
                out = graph.invoke({"messages": history, "llm_calls": 0}, {"recursion_limit": 2 * MAX_STEPS + 2})
                latency = round((time.perf_counter() - t0) * 1000)
                new = out["messages"][len(history):]
                history = out["messages"]
                ai = [m for m in new if isinstance(m, AIMessage)]
                results_by_id = {m.tool_call_id: m for m in new if isinstance(m, ToolMessage)}
                calls = []
                for m in ai:
                    for c in m.tool_calls:
                        tm = results_by_id.get(c["id"])
                        try:
                            payload = json.loads(tm.content) if tm and isinstance(tm.content, str) else {}
                        except json.JSONDecodeError:
                            payload = {}
                        calls.append({"name": c["name"], "args": c["args"], "ok": payload.get("ok"),
                                      "error": payload.get("error") if payload.get("ok") is False else None})
                tin = sum((m.usage_metadata or {}).get("input_tokens", 0) for m in ai)
                tout = sum((m.usage_metadata or {}).get("output_tokens", 0) for m in ai)
                turns.append({"user": user_text, "text": text_of(ai[-1]) if ai else "", "latency_ms": latency,
                              "llm_calls": out.get("llm_calls"), "input_tokens": tin, "output_tokens": tout,
                              "finish_reason": (ai[-1].response_metadata or {}).get("finish_reason") if ai else None,
                              "tool_calls": calls, "error": None})
            except Exception as err:  # noqa: BLE001 - recorded, never hidden
                turns.append({"user": user_text, "text": "", "latency_ms": round((time.perf_counter() - t0) * 1000),
                              "llm_calls": None, "input_tokens": None, "output_tokens": None, "finish_reason": "error",
                              "tool_calls": [], "error": classify(err)})
                break
            api.raw("POST", "/action-plans/finalize", {"conversation_id": ctx["conversation_id"], "turn_id": ctx["turn_id"]})
            time.sleep(pause)
        stop = next((t["error"] for t in turns if t["error"] and t["error"]["code"] in STOP_CODES), None)
        if stop:
            stopped = stop
            print(f"{sc['id']}: stopped by the provider ({stop['code']}); not saved, will be repeated on resume.", flush=True)
            break
        plans = api.raw("GET", f"/action-plans?conversation_id={ctx['conversation_id']}")["plans"]
        prefs = api.raw("GET", "/preferences")["preferences"]
        results.append({"scenario": sc["id"], "category": sc["category"], "conversation_id": ctx["conversation_id"],
                        "turns": turns, "final_plans": plans, "preferences_after": prefs})
        summary = " || ".join(
            f"{','.join(c['name'] + ('(x)' if c['ok'] is False else '') for c in t['tool_calls']) or '-'} | {t['latency_ms']}ms"
            + (f" ERROR {t['error']['code']}" if t["error"] else "") for t in turns)
        print(f"{sc['id']}: {summary}", flush=True)
        progress_file.parent.mkdir(parents=True, exist_ok=True)
        progress_file.write_text(json.dumps({"model": f"gemini/{CHAT_MODEL}", "results": results}, indent=2, default=str),
                                 encoding="utf-8")
    reset_prefs()
    remaining = [sc["id"] for sc in dataset["scenarios"] if sc["id"] not in {r["scenario"] for r in results}]

    import importlib.metadata as md
    out_dir = ROOT / "research/results"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%S")
    path = out_dir / f"langgraph-{stamp}.json"
    path.write_text(json.dumps({
        "approach": f"B: LangGraph {md.version('langgraph')} + langchain-google-genai {md.version('langchain-google-genai')}",
        "model": f"gemini/{CHAT_MODEL}",
        "settings": {"thinkingLevel": "low", "temperature": "provider default", "maxSteps": MAX_STEPS, "maxRetries": 2},
        "run_at": datetime.now(timezone.utc).isoformat(), "complete": not remaining, "remaining": remaining,
        "stopped_by_provider": stopped, "results": results}, indent=2, default=str), encoding="utf-8")
    print(f"Raw results ({len(results)}/{len(dataset['scenarios'])} scenarios): {path}")
    if remaining:
        print(f"Not finished ({', '.join(remaining)}). After the quota resets, run the same command again to resume.")


if __name__ == "__main__":
    main()
