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

from transcripts import (
    bash_target, ms, RECENT, RUN_LABEL, STALE, _abs, Cache, Dirty, edited, Env, error, Harness, metrics, mtime_ms, _pend, read,
    subagent,
)

FIRST = 4 << 20  # a rollout's first line, its session_meta, carries Codex's instructions: tens of KB
TOOLS = {"CommandExecution", "FileChange", "McpToolCall", "WebSearch", "ImageGeneration"}  # items that are its work
LABELS = {"exec": RUN_LABEL, "exec_command": RUN_LABEL, "shell": RUN_LABEL, "local_shell": RUN_LABEL,
          "spawn_agent": "Starting a sub-agent", "wait_agent": "Waiting for a sub-agent", "wait": "Waiting for a sub-agent",
          "apply_patch": "Editing files"}
BACKGROUND = 50  # background commands (and the calls that may start one) remembered per rollout
SESSION = re.compile(r"^\d{1,12}$")  # Codex's exec session number: a shell's id
# the lines a shell's window reads: calls, their answers, commands' ends, Codex's session states, and where a fork's
# copy of its parent's history starts and ends
HISTORY = (b'"call_id"', b'"process_id"', b'"command_sessions"', b'"session_meta"', b'"thread_settings_applied"', b'"turn_aborted"',
           b'"task_started"')
CMD = re.compile(r"""\bcmd\s*:\s*("(?:[^"\\]|\\.)*")""")  # code mode: tools.exec_command({cmd:"…", …})
SESSION_ARG = re.compile(r"\bsession_id\s*:\s*(\d{1,12})")  # code mode: tools.write_stdin({session_id:N, …})
RUNNING = re.compile(r"Process running with session ID (\d{1,12})")  # its plain-text answer, without code mode
KEYWORDS = {"for", "while", "until", "if", "case", "select", "{", "(", "[[", "function"}  # a loop names no program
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


def exec_call(p: dict) -> dict | None:
    """A call that may start or poll a background command: {cmd, sid} (sid: the session it polls), else None."""
    name, raw = str(p.get("name") or ""), p.get("input") if isinstance(p.get("input"), str) else p.get("arguments")
    if not isinstance(raw, str):
        return None
    if name in ("exec_command", "write_stdin"):  # without code mode: JSON arguments
        try:
            args = json.loads(raw)
        except ValueError:
            return None
        args = args if isinstance(args, dict) else {}
        sid = args.get("session_id")
        return {"cmd": args.get("cmd") if isinstance(args.get("cmd"), str) else None, "sid": str(sid) if isinstance(sid, int) else None}
    if name != "exec" or not ("exec_command" in raw or "write_stdin" in raw):
        return None
    m, s = CMD.search(raw), SESSION_ARG.search(raw)
    try:
        cmd = json.loads(m.group(1)) if m and "exec_command" in raw else None
    except ValueError:
        cmd = None
    return {"cmd": cmd if isinstance(cmd, str) else None, "sid": s.group(1) if s and "write_stdin" in raw else None}


def exec_result(out) -> tuple:
    """(session, exited, output) of a call's answer: the exec session it names, whether it says the command exited, and
    the output in it."""
    texts = [out] if isinstance(out, str) else [x.get("text") for x in (out if isinstance(out, list) else []) if isinstance(x, dict) and isinstance(x.get("text"), str)]
    sid, exited, output = None, False, None
    for t in texts:
        try:
            o = json.loads(t)
        except ValueError:
            o = None
        if isinstance(o, dict):
            sid = str(o["session_id"]) if isinstance(o.get("session_id"), int) else sid
            exited = exited or "exit_code" in o
            output = o.get("output") if isinstance(o.get("output"), str) else output
        else:
            m = RUNNING.search(t)
            sid = m.group(1) if m else sid
            exited = exited or "Process exited with code" in t
    return sid, exited, output


def shell_label(cmd) -> str:
    prog = bash_target(cmd)
    return prog if prog and prog not in KEYWORDS else RUN_LABEL


def copied(o: dict, st: dict) -> bool:
    """Whether a rollout line is a fork's copy of its parent's history: from its second session_meta until its own turn
    begins (thread_settings_applied, or the task_started after the copy's turn_aborted). The copy carries the
    parent's calls but not their ends, which only the parent's rollout records."""
    t, pt = o.get("type"), _payload(o).get("type")
    if t == "session_meta":
        st["metas"] = st.get("metas", 0) + 1
        st["copy"] = st["metas"] > 1
    elif t == "event_msg" and st.get("copy"):
        if pt == "thread_settings_applied" or (pt == "task_started" and st["copy"] == "end"):
            st["copy"] = False
        elif pt == "turn_aborted":
            st["copy"] = "end"
    return bool(st.get("copy"))


def sessions_state(o: dict) -> dict:
    """Codex's own record of its exec sessions (a world_state line): {session: "Running" | "Exited" | None}, {} if the
    line isn't one. None: collected, so ended."""
    state = _payload(o).get("state") if o.get("type") == "world_state" else None
    cs = state.get("command_sessions") if isinstance(state, dict) else None
    got = cs.get("sessions") if isinstance(cs, dict) else None
    return {str(k): (v.get("status") if isinstance(v, dict) else None) for k, v in got.items()} if isinstance(got, dict) else {}


def _states(o: dict, st: dict, at: int) -> None:
    """Codex's word on which sessions run, whatever the script printed: a session it says runs that no answer named
    takes the latest command started; one it says ended or collected goes."""
    bg = st.setdefault("bg", {})
    for sid, status in sessions_state(o).items():
        if status != "Running":
            bg.pop(sid, None)
        elif sid not in bg:
            bg[sid] = {"label": st.get("lastLabel") or RUN_LABEL, "at": at, "out": at}
            while len(bg) > BACKGROUND:
                bg.pop(next(iter(bg)))


def _background(p: dict, st: dict, at: int, cid) -> None:
    """A call that started a command that is still running (its answer names an exec session and no exit), a poll of
    one, or its end: st["bg"] {session: {label, at, out}}, the calls that may start one in st["execs"]."""
    pt, execs, bg = str(p.get("type") or ""), st.setdefault("execs", {}), st.setdefault("bg", {})
    if not pt.endswith("_output"):
        call = exec_call(p)
        if call and cid:
            execs[cid] = {"label": shell_label(call["cmd"]) if call["cmd"] else None, "sid": call["sid"]}
            if call["cmd"] and not call["sid"]:
                st["lastLabel"] = execs[cid]["label"]
            while len(execs) > BACKGROUND:
                execs.pop(next(iter(execs)))
        return
    call = execs.pop(cid, None)
    if not call:
        return
    sid, exited, output = exec_result(p.get("output"))
    sid = sid or call["sid"]
    if not sid:
        return
    if exited:
        bg.pop(sid, None)
    elif call["label"] and not call["sid"]:  # started, still running
        bg[sid] = {"label": call["label"], "at": at, "out": at}
        while len(bg) > BACKGROUND:
            bg.pop(next(iter(bg)))
    elif sid in bg and output:  # a poll that read more of it
        bg[sid] = {**bg[sid], "out": at}


def parse_codex(o: dict, st: dict, at: int) -> None:
    """One rollout line: its id and folder (its first session_meta: a fork's copy of its parent's comes after), files
    changed, calls in flight (a new or ended turn has none: a fork's copied calls never got their output), token
    totals, turns started and done, and the sub-agents it started."""
    t, p = o.get("type"), _payload(o)
    copy = copied(o, st)
    if t == "session_meta" and not st.get("id"):
        st["id"], st["cwd"] = p.get("id"), p.get("cwd") or st.get("cwd")
    elif t == "turn_context" and isinstance(p.get("model"), str):
        st["model"] = p["model"]
    elif t == "response_item":
        pt = str(p.get("type") or "")
        cid = p.get("call_id") if isinstance(p.get("call_id"), str) else None
        if not copy:
            _background(p, st, at, cid)
        if pt.endswith("_output"):
            st["pending"].pop(cid, None)
        elif pt in ("function_call", "custom_tool_call", "local_shell_call"):
            name = str(p.get("name") or pt[:-5])
            _pend(st, cid, LABELS.get(name, name))
    elif t == "event_msg":
        _event(p, st, at)
    elif t == "world_state" and not copy:  # a fork's copy holds its parent's states too
        _states(o, st, at)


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
        if ty == "CommandExecution" and isinstance(it.get("process_id"), str):
            st.setdefault("bg", {}).pop(it["process_id"], None)  # it ended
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
    out = {"edited": [], "subagents": [], "shells": [], **metrics(None, None)}
    if not session:
        return out
    top = a.get("top")
    st = read(session, cache, parse_codex, mtime_ms(session))
    out = {**out, "session": session, "edited": edited(st, top, dirty, env.now - RECENT), **metrics(st, "recorded")}
    shells = [_shell(k, v, None, False) for k, v in (st.get("bg") or {}).items()]
    try:
        for sid, title, log, sub, done in _subs(session, env, cache):
            mt = mtime_ms(log)
            running = not (done or sub.get("done")) and env.now - mt < STALE
            out["subagents"].append(subagent(sid, title, sub, running, None, top, mt, dirty, "recorded"))
            shells += [_shell(k, v, title, not running) for k, v in (sub.get("bg") or {}).items()]
    except (OSError, ValueError) as ex:
        print(f"subagents: {session}: {type(ex).__name__}: {ex}", file=sys.stderr)
    # a live Codex's only: its commands end with it
    return {**out, "shells": sorted(shells, key=lambda x: x["startedAt"]) if a.get("pid") else []}


def _shell(sid: str, b: dict, by, by_done: bool) -> dict:
    """A background command still running, as the panel's shells: outputAt is when Codex last read output from it (it
    keeps no output file), to the minute."""
    return {"id": sid, "label": b["label"], "by": by, "startedAt": b["at"], "outputAt": b["out"] // 60_000 * 60_000,
            "overran": False, "byDone": by_done}


def shell_detail(req: dict, env: Env, lines: int) -> dict:
    """One background command, for its window: its command and the last output Codex read from it (Codex keeps no
    output file). Read from its rollouts on demand, never cached."""
    task = req.get("task")
    if not isinstance(task, str) or not SESSION.match(task):
        return error("bad-request", "expected {pid, harness, top, task}")
    session = codex_session(req, env) if req.get("pid") else None
    if not session:
        return error("no-session", "Its agent's session isn't running any more.")
    logs = [(session, None)] + [(log, title) for _, title, log, _, _ in _subs(session, env, Cache({}))]
    for log, by in logs:
        found = _history(log, task)
        if found:
            text = "\n".join((found["output"] or "").rstrip("\n").split("\n")[-lines:])
            out = {"id": task, "startedAt": found["at"], "outputAt": found["out"] // 60_000 * 60_000, "output": text, "read": True,
                   "more": (found["output"] or "").count("\n") > lines, "bytes": len((found["output"] or "").encode())}
            return out if req.get("command") is False else {**out, "command": found["cmd"], "by": by}
    return error("gone", "This shell has ended.")


def _history(log: str, task: str) -> dict | None:
    """A background command in one rollout: {cmd, at, out, output}, None if it isn't there or has ended. Read as the
    card is: never from a fork's copy of its parent's history, and Codex's own session states win."""
    st, execs, found, last = {}, {}, None, None
    with open(log, "rb") as f:
        for line in f:
            if not any(k in line for k in HISTORY):
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            if not isinstance(o, dict):
                continue
            p, t, at = _payload(o), o.get("type"), ms(o.get("timestamp"), 0)
            if copied(o, st):
                continue
            if t == "world_state":
                states = sessions_state(o)
                if task in states and states[task] != "Running":
                    found = None
                elif states.get(task) == "Running" and not found:
                    found = {"cmd": last, "at": at, "out": at, "output": None}
                continue
            if t == "event_msg" and isinstance(p.get("item"), dict) and p["item"].get("process_id") == task:
                found = None  # it ended
            if t != "response_item" or not isinstance(p.get("call_id"), str):
                continue
            if not str(p.get("type") or "").endswith("_output"):
                call = exec_call(p)
                if call:
                    execs[p["call_id"]] = call
                    last = call["cmd"] if call["cmd"] and not call["sid"] else last
                continue
            call = execs.pop(p["call_id"], None)
            sid, exited, output = exec_result(p.get("output")) if call else (None, False, None)
            if not call or (sid or call["sid"]) != task:
                continue
            if exited:
                found = None
            elif call["cmd"] and not call["sid"]:
                found = {"cmd": call["cmd"], "at": at, "out": at, "output": output}
            elif found and output:
                found = {**found, "out": at, "output": output}
    return found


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
HARNESS = Harness(scan, locate, parse_codex, codex_events, "Its rollout is gone.", KINDS, shell_detail)
