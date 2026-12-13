"""Codex (0.172 and later): its rollout, the one its process holds open under ~/.codex/sessions, and its sub-agents
(spawn_agent), each a rollout of its own, nested ones too. What it did comes from its item_completed records (a
command, a file change, a sub-agent started or done); its token totals from its last token_count. It records no cost,
and it encrypts the task it gives a sub-agent."""
from __future__ import annotations  # stock macOS python3 is 3.9: `str | None` must not evaluate at import

import glob
import json
import os
import re
import shlex
import sys

from transcripts import RECENT, RUN_LABEL, STALE, _abs, Cache, Dirty, edited, Env, error, Harness, metrics, mtime_ms, _pend, read, subagent

FIRST = 4 << 20  # a rollout's first line, its session_meta, carries Codex's instructions: tens of KB
TOOLS = {"CommandExecution", "FileChange", "McpToolCall", "WebSearch", "ImageGeneration"}  # items that are its work
LABELS = {"exec": RUN_LABEL, "exec_command": RUN_LABEL, "shell": RUN_LABEL, "local_shell": RUN_LABEL,
          "spawn_agent": "Starting a sub-agent", "wait_agent": "Waiting for a sub-agent", "wait": "Waiting for a sub-agent",
          "apply_patch": "Editing files"}
THREAD = re.compile(r"^[A-Za-z0-9-]{1,64}$")  # a thread id (a UUID): the end of its rollout's name, never a glob or path


def _payload(o: dict) -> dict:
    return o["payload"] if isinstance(o.get("payload"), dict) else {}


def _words(content) -> str | None:
    """A Codex message's text parts (text / Text / input_text) joined."""
    texts = [p.get("text") for p in (content if isinstance(content, list) else [])
             if isinstance(p, dict) and str(p.get("type")).lower() in ("text", "input_text", "output_text") and isinstance(p.get("text"), str)]
    return "\n\n".join(texts) if texts else None


def _command(c) -> str | None:
    """A CommandExecution's command: [shell, -lc, text] -> text."""
    if isinstance(c, str):
        return c
    if isinstance(c, list) and all(isinstance(x, str) for x in c):
        return c[2] if len(c) == 3 and c[1] in ("-c", "-lc") else " ".join(shlex.quote(x) for x in c)
    return None


def _name(agent_path) -> str:
    """/root/inspect_hello/check -> inspect_hello/check: a sub-agent's id, its place under the agent."""
    return agent_path[len("/root/"):] if isinstance(agent_path, str) and agent_path.startswith("/root/") else ""


def parse_codex(o: dict, st: dict, at: int) -> None:
    """One rollout line: its id and folder (its first session_meta: a fork's copy of its parent's comes after), files
    changed, calls in flight (a new or ended turn has none: a fork's copied calls never got their output), token
    totals, turns started and done, and the sub-agents it started."""
    t, p = o.get("type"), _payload(o)
    if t == "session_meta" and not st.get("id"):
        st["id"], st["cwd"] = p.get("id"), p.get("cwd") or st.get("cwd")
    elif t == "turn_context" and isinstance(p.get("model"), str):
        st["model"] = p["model"]
    elif t == "response_item":
        pt = str(p.get("type") or "")
        cid = p.get("call_id") if isinstance(p.get("call_id"), str) else None
        if pt.endswith("_output"):
            st["pending"].pop(cid, None)
        elif pt in ("function_call", "custom_tool_call", "local_shell_call"):
            name = str(p.get("name") or pt[:-5])
            _pend(st, cid, LABELS.get(name, name))
    elif t == "event_msg":
        _event(p, st, at)


def _event(p: dict, st: dict, at: int) -> None:
    pt = p.get("type")
    if pt in ("task_started", "task_complete", "turn_aborted"):
        st["pending"].clear()
        st["done"] = pt == "task_complete"
        if pt == "task_started":
            st["turnAt"] = at  # its latest turn: a finished mark from its parent before this is out of date
    elif pt == "token_count":
        info = p.get("info") if isinstance(p.get("info"), dict) else {}
        usage = info.get("total_token_usage") if isinstance(info.get("total_token_usage"), dict) else {}
        total = usage.get("total_tokens")
        if isinstance(total, int):
            st["n"]["tokens"] = total  # Codex's totals are the whole thread's so far
    elif pt == "item_completed" and isinstance(p.get("item"), dict):
        it, ty = p["item"], p["item"].get("type")
        st["n"]["tools"] += ty in TOOLS or (ty == "SubAgentActivity" and it.get("kind") == "started")
        if ty == "FileChange" and isinstance(it.get("changes"), dict):
            for path, ch in it["changes"].items():
                for f in (path, (ch or {}).get("move_path") if isinstance(ch, dict) else None):
                    if _abs(f, st.get("cwd")):
                        st["edits"][_abs(f, st.get("cwd"))] = at
        elif ty == "SubAgentActivity" and isinstance(it.get("agent_thread_id"), str) and _name(it.get("agent_path")):
            subs = st.setdefault("subs", {})
            sub = subs.get(it["agent_thread_id"]) or {"path": it["agent_path"], "doneAt": None}
            subs[it["agent_thread_id"]] = {**sub, "doneAt": at if it.get("kind") == "completed" else None if it.get("kind") == "started" else sub.get("doneAt")}


def codex_events(o: dict) -> list:
    t, p = o.get("type"), _payload(o)
    if t == "turn_context":
        return [("model", p.get("model"))]
    if t != "event_msg" or p.get("type") != "item_completed" or not isinstance(p.get("item"), dict):
        return []
    it, ty = p["item"], p["item"].get("type")
    cid = it.get("id") if isinstance(it.get("id"), str) else None
    if ty == "UserMessage":
        return [("task", _words(it.get("content")))]
    if ty == "AgentMessage":
        return [("say", _words(it.get("content")))]
    if ty == "CommandExecution":
        d = it.get("duration") if isinstance(it.get("duration"), dict) else {}
        secs, nanos = d.get("secs"), d.get("nanos") or 0
        took = int(secs * 1000 + nanos // 1_000_000) if isinstance(secs, (int, float)) and isinstance(nanos, (int, float)) else None
        return [("call", cid, "exec", {"command": _command(it.get("command"))}, RUN_LABEL, None),
                ("result", cid, it.get("exit_code") == 0, it.get("aggregated_output"), took)]
    if ty == "FileChange" and isinstance(it.get("changes"), dict):
        out, ok = [], it.get("status") == "completed"
        for i, path in enumerate(it["changes"]):
            k = cid if len(it["changes"]) == 1 else f"{cid}#{i}"
            out += [("call", k, "apply_patch", {"path": path}, f"Edit {os.path.basename(path)}", path),
                    ("result", k, ok, it.get("stdout") or it.get("stderr"))]
        return out
    if ty == "SubAgentActivity" and _name(it.get("agent_path")):
        k, name = f"agent:{it.get('agent_thread_id')}", _name(it["agent_path"]).split("/")[-1]
        if it.get("kind") == "started":
            return [("call", k, "spawn_agent", {"description": name.replace("_", " ")}, f"Sub-agent {name.replace('_', ' ')}", None)]
        return [("result", k, it.get("kind") == "completed", None)]
    if ty in ("McpToolCall", "WebSearch"):
        name = "web_search" if ty == "WebSearch" else str(it.get("tool") or "mcp")
        inp = {"query": it.get("query")} if ty == "WebSearch" else {}
        return [("call", cid, name, inp, "Searching the web" if ty == "WebSearch" else name, None),
                ("result", cid, it.get("status") != "failed", None)]
    return []


def first_meta(path: str) -> dict:
    """A rollout's own session_meta (its first line), {} if it isn't one."""
    try:
        with open(path, "rb") as f:
            o = json.loads(f.readline(FIRST))
    except (OSError, ValueError):
        return {}
    return _payload(o) if isinstance(o, dict) and o.get("type") == "session_meta" else {}


def _rollout(path, env: Env) -> bool:
    root = os.path.realpath(os.path.join(env.home, ".codex", "sessions")) + os.sep
    return isinstance(path, str) and os.path.basename(path).startswith("rollout-") and path.endswith(".jsonl") \
        and os.path.realpath(path).startswith(root) and os.path.isfile(path)


def _main(path: str) -> bool:
    source = first_meta(path).get("source")
    return bool(first_meta(path)) and not (isinstance(source, dict) and "subagent" in source)


def codex_session(a: dict, env: Env) -> str | None:
    """An ended Codex's remembered rollout (only one under ~/.codex/sessions), else the one rollout of its own (not a
    sub-agent's) its process holds open; two of its own: None, never a guess."""
    if _rollout(a.get("session"), env):
        return a["session"]
    if not a.get("pid"):
        return None
    mains = sorted({f for f in env.files(int(a["pid"])) if _rollout(f, env) and _main(f)})
    return mains[0] if len(mains) == 1 else None


def thread_log(tid: str, env: Env) -> str | None:
    """A thread's rollout: ~/.codex/sessions/<y>/<m>/<d>/rollout-<time>-<thread id>.jsonl."""
    if not THREAD.match(tid):
        return None
    hits = glob.glob(os.path.join(glob.escape(os.path.join(env.home, ".codex", "sessions")), "*", "*", "*", f"rollout-*-{tid}.jsonl"))
    return hits[0] if len(hits) == 1 and _rollout(hits[0], env) else None  # two: never a guess


def _nickname(meta: dict):
    """The name Codex gave a sub-agent (Bohr): its session_meta's, else its spawn record's."""
    spawn = ((meta.get("source") or {}).get("subagent") or {}).get("thread_spawn") if isinstance(meta.get("source"), dict) else None
    return meta.get("agent_nickname") or (spawn.get("agent_nickname") if isinstance(spawn, dict) else None)


# Codex's rollouts are read whole (no tail): its sub-agents and counts are records near the start that transcripts.EARLY
# doesn't keep, and a first read that skipped them would never come back for them.
def _subs(session: str, env: Env, cache) -> list:
    """(id, title, log, state, done by its parent's word) for each sub-agent under a session, nested ones too."""
    out, todo, seen = [], [read(session, cache, parse_codex, mtime_ms(session))], set()
    while todo:
        parent = todo.pop(0)
        for tid, sub in (parent.get("subs") or {}).items():
            log = thread_log(tid, env) if tid not in seen else None
            seen.add(tid)
            if not log:
                continue
            st = read(log, cache, parse_codex, mtime_ms(log))
            name, nick = _name(sub["path"]), _nickname(first_meta(log))
            title = name.split("/")[-1].replace("_", " ")
            done = sub.get("doneAt") is not None and sub["doneAt"] >= (st.get("turnAt") or 0)
            out.append((name, f"{nick}: {title}" if isinstance(nick, str) and nick else title, log, st, done))
            todo.append(st)
    return out


def scan(a: dict, env: Env, cache: dict, dirty: Dirty) -> dict:
    session = codex_session(a, env)
    out = {"edited": [], "subagents": [], **metrics(None, None)}
    if not session:
        return out
    top = a.get("top")
    st = read(session, cache, parse_codex, mtime_ms(session))
    out = {**out, "session": session, "edited": edited(st, top, dirty, env.now - RECENT), **metrics(st, "recorded")}
    try:
        for sid, title, log, sub, done in _subs(session, env, cache):
            mt = mtime_ms(log)
            running = not (done or sub.get("done")) and env.now - mt < STALE
            out["subagents"].append(subagent(sid, title, sub, running, None, top, mt, dirty, "recorded"))
    except (OSError, ValueError) as ex:
        print(f"subagents: {session}: {type(ex).__name__}: {ex}", file=sys.stderr)
    return out


def locate(req: dict, sid: str, env: Env) -> dict:
    session = codex_session(req, env)
    if not session:
        return error("no-session", "Its agent's session isn't something Emergence can find.")
    found = next((s for s in _subs(session, env, Cache({})) if s[0] == sid), None)
    if not found:
        return {"log": None, "kind": "recorded", "meta": {}}
    _, title, log, st, done = found
    return {"log": log, "kind": "recorded", "meta": {"description": title, "finished": bool(done or st.get("done"))}}


KINDS = {"exec": "run", "exec_command": "run", "shell": "run", "local_shell": "run", "apply_patch": "edit",
         "spawn_agent": "agent", "web_search": "web"}
HARNESS = Harness(scan, locate, parse_codex, codex_events, "Its rollout is gone.", KINDS)
