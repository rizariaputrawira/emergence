"""pi: its session and its pi-subagents sub-agents. pi writes omp's transcript shape (omp began as pi's fork), so its
lines are read with omp's parser; it records its own cost.

Its session is ~/.pi/agent/sessions/--<cwd, / as ->--/<time>_<id>.jsonl, named nowhere but pi's argv (--session).
Without that, it's the one file in its folder written since this pi started, and only while no other pi in Herdr
shares the folder: never a guess. pi-subagents runs each sub-agent as <session without .jsonl>/<runId>/run-<n>/
session.jsonl, n its task's place in a parallel or chain run; the parent's `subagent` call carries each task's agent
and label, its result the runId (at once, empty, for a run sent to the background). Finished: that task's entry in the
result, or its own last answer (pi-subagents' _meta.json is optional and swept after a week). Titles never take the
task's text: agent and label only."""
from __future__ import annotations  # stock macOS python3 is 3.9: `str | None` must not evaluate at import

import glob
import os
import re
import sys

from adapters.omp import count_omp, omp_events, parse_omp
from transcripts import RECENT, STALE, Cache, Dirty, edited, Env, error, Harness, metrics, mtime_ms, _parts, read, subagent

RUN = re.compile(r"^[\w-]+$")  # a runId: one folder name
SLACK = 2000  # ms: a session file is created just after its pi starts; mtimes are whole seconds on some disks


def folder(env: Env, cwd: str) -> str:
    """pi's own naming (session-manager.js), as mods/side/adapters/pi.py."""
    return os.path.join(env.home, ".pi", "agent", "sessions", "--" + re.sub(r"[/\\:]", "-", re.sub(r"^[/\\]", "", cwd)) + "--")


def _session_arg(cmd: str) -> str | None:
    words = cmd.split()
    for i, w in enumerate(words):
        if w == "--session" and i + 1 < len(words):
            return words[i + 1]
        if w.startswith("--session="):
            return w.split("=", 1)[1]
    return None


def pi_session(a: dict, env: Env) -> str | None:
    """A remembered session (only one under ~/.pi/agent), else the live pi's: by --session, else the newest file in its
    folder written since it started, if it's the only pi there (a["shared"]: another pi in the folder) and no other
    pane's session, running or ended (a["taken"]: the one a pi that quit wrote may be newer than this one's)."""
    root = os.path.realpath(os.path.join(env.home, ".pi", "agent")) + os.sep
    given = a.get("session")
    if isinstance(given, str) and given.endswith(".jsonl") and os.path.realpath(given).startswith(root) and os.path.isfile(given):
        return given
    cwd = a.get("cwd")
    if not a.get("pid") or not isinstance(cwd, str) or not cwd.startswith("/"):
        return None
    pid = int(a["pid"])
    s = _session_arg(env.penv(pid).split("\n")[0])
    if s:
        path = s if os.path.isabs(s) else os.path.join(cwd, s)
        hits = [path] if path.endswith(".jsonl") and os.path.isfile(path) else glob.glob(os.path.join(folder(env, cwd), f"*_{glob.escape(s)}*.jsonl"))
        hits = [h for h in hits if os.path.realpath(h).startswith(root)]
        if len(hits) == 1:
            return hits[0]
        if hits:
            return None  # an id prefix naming several: none of them
    started = env.started(pid)
    if a.get("shared") or started is None:
        return None
    taken = set(a.get("taken") or []) if isinstance(a.get("taken"), list) else set()
    since = [f for f in glob.glob(os.path.join(glob.escape(folder(env, cwd)), "*.jsonl"))
             if f not in taken and mtime_ms(f) >= started - SLACK]
    return max(since, key=mtime_ms) if since else None  # pi's /new writes a newer one: the newest is the one it's on


def _titles(args: dict) -> list:
    """A subagent call's titles, one per task: "agent: label", or the agent alone (never its task's text)."""
    inner = args.get("args") if isinstance(args.get("args"), dict) else args  # a workflow call nests its tasks in args
    tasks = next((inner[k] for k in ("tasks", "chain") if isinstance(inner.get(k), list)), [args])
    out = []
    for t in tasks:
        t = t if isinstance(t, dict) else {}
        agent = t.get("agent") if isinstance(t.get("agent"), str) else "Sub-agent"
        out.append(f"{agent}: {t['label']}" if isinstance(t.get("label"), str) and t["label"].strip() else agent)
    return out


def parse_pi(o: dict, st: dict, at: int) -> None:
    """omp's parsing, plus what pi-subagents records: each subagent call's task titles (st["runs"]: call id -> titles),
    each sub-agent's title and whether it's over by its id (st["titles"], st["over"]: "<runId>/<n>" -> ...; a result
    entry names its log, sessionFile, and a background launch its runId at once), and the log's last answer."""
    parse_omp(o, st, at)
    if o.get("type") == "model_change" and isinstance(o.get("modelId"), str):
        st["model"] = o["modelId"]
    m = o.get("message") if isinstance(o.get("message"), dict) else {}
    if o.get("type") != "message":
        return
    if m.get("role") == "assistant":
        if not isinstance(m.get("usage"), dict) and isinstance(o.get("usage"), dict):
            count_omp(o["usage"], st)
        st["last"] = m.get("stopReason")
        for p in _parts(o):
            args = p.get("arguments") if isinstance(p.get("arguments"), dict) else {}
            if p.get("type") == "toolCall" and p.get("name") == "subagent":
                st.setdefault("runs", {})[str(p.get("id"))] = _titles(args)
    elif m.get("role") == "toolResult" and m.get("toolName") == "subagent":
        d = m.get("details") if isinstance(m.get("details"), dict) else {}
        res = [r for r in (d.get("results") if isinstance(d.get("results"), list) else []) if isinstance(r, dict)]
        titles, run_id = st.get("runs", {}).get(str(m.get("toolCallId"))) or [], d.get("runId")
        if isinstance(run_id, str) and RUN.match(run_id) and len(titles) == 1:
            st.setdefault("titles", {})[f"{run_id}/0"] = titles[0]  # a single task: launched or done, its run is known
        for i, r in enumerate(res):
            index = r["index"] if isinstance(r.get("index"), int) else i
            key = _key(r.get("sessionFile"), run_id, index)
            pos = i if len(res) == len(titles) else index  # each task in its own run says index 0: its place in the list is the call's
            if key:
                if pos < len(titles):
                    st.setdefault("titles", {})[key] = titles[pos]
                st.setdefault("over", {})[key] = True


def _key(log, run_id, index: int) -> str | None:
    """A result entry's sub-agent id: from its log's path (.../<runId>/run-<n>/session.jsonl), else runId/index."""
    if isinstance(log, str) and log.endswith("/session.jsonl"):
        run, rid = os.path.basename(os.path.dirname(log)), os.path.basename(os.path.dirname(os.path.dirname(log)))
        if RUN.match(rid) and re.match(r"^run-\d+$", run):
            return f"{rid}/{int(run[4:])}"
    if isinstance(log, str) and log.endswith(".jsonl") and os.path.basename(os.path.dirname(os.path.dirname(log))) == "forks":
        rid, files = os.path.basename(os.path.dirname(log)), _forks(os.path.dirname(log))
        if RUN.match(rid) and log in files:
            return f"{rid}/{files.index(log)}"
    return f"{run_id}/{index}" if isinstance(run_id, str) and RUN.match(run_id) else None


def pi_events(o: dict) -> list:
    if o.get("type") == "model_change":
        return [("model", o.get("modelId"))]
    return omp_events(o)


def _own(st: dict, home: str) -> dict:
    """Its edits less pi-subagents' own notes under ~/.pi (a scout's context.md is the tool's, not the work)."""
    mine = os.path.realpath(os.path.join(home, ".pi")) + os.sep
    return {**st, "edits": {p: at for p, at in st["edits"].items() if not os.path.realpath(p).startswith(mine)}}


def _forks(run_dir: str) -> list:
    """A forked run's logs, in the order pi-subagents made them (their names start with the time)."""
    return sorted(glob.glob(os.path.join(glob.escape(run_dir), "*.jsonl")))


def _runs(session: str) -> list:
    """(id, runId, index, log, forked) for each sub-agent of a session: <session>/<runId>/run-<index>/session.jsonl,
    and a forked one's <session>/forks/<runId>/<file>.jsonl (its index: its place among that run's files)."""
    out = []
    for log in sorted(glob.glob(os.path.join(glob.escape(session[:-6]), "*", "run-*", "session.jsonl"))):
        run_id, run = os.path.basename(os.path.dirname(os.path.dirname(log))), os.path.basename(os.path.dirname(log))
        if RUN.match(run_id) and re.match(r"^run-\d+$", run):
            out.append((f"{run_id}/{int(run[4:])}", run_id, int(run[4:]), log, False))
    for run_dir in sorted(glob.glob(os.path.join(glob.escape(session[:-6]), "forks", "*", ""))):
        run_id = os.path.basename(os.path.dirname(run_dir))
        if RUN.match(run_id):
            out += [(f"{run_id}/{n}", run_id, n, log, True) for n, log in enumerate(_forks(run_dir))]
    return out


def _title(run_id: str, index: int, sub: dict, parent: dict) -> str:
    """Its parent's title for it (agent: label); a run whose result hasn't come: the one pending single-task call for
    its agent, else its agent (from its session name, subagent-<agent>-<runId>-<n>)."""
    if parent.get("titles", {}).get(f"{run_id}/{index}"):
        return parent["titles"][f"{run_id}/{index}"]
    agent = re.match(r"^subagent-(.+)-" + re.escape(run_id) + r"-\d+$", sub.get("name") or "")
    agent = agent.group(1) if agent else None
    pending = [ts[0] for cid, ts in parent.get("runs", {}).items() if cid in parent["pending"] and len(ts) == 1 and agent and ts[0].split(":")[0] == agent]
    return pending[0] if len(pending) == 1 else agent or "Sub-agent"


def _finished(run_id: str, index: int, sub: dict, parent: dict) -> bool:
    return bool(parent.get("over", {}).get(f"{run_id}/{index}")) or (sub.get("last") not in (None, "toolUse") and not sub["pending"])


def parse_sub(o: dict, st: dict, at: int) -> None:
    parse_pi(o, st, at)
    if o.get("type") == "session_info" and isinstance(o.get("name"), str):
        st["name"] = o["name"]


def begins(o: dict) -> bool:
    """A forked sub-agent's own lines begin at its session_info: before it, a copy of its parent's history."""
    return o.get("type") == "session_info"


def parse_fork(o: dict, st: dict, at: int) -> None:
    """A forked sub-agent's log: the parent's copied history counts for nothing (its model aside)."""
    if not st.get("own"):
        if not begins(o):
            if o.get("type") == "model_change" and isinstance(o.get("modelId"), str):
                st["model"] = o["modelId"]
            return
        st["own"] = True
    parse_sub(o, st, at)


def scan(a: dict, env: Env, cache: dict, dirty: Dirty) -> dict:
    session = pi_session(a, env)
    out = {"edited": [], "subagents": [], **metrics(None, None)}
    if not session:
        return {**out, "unsure": True} if a.get("shared") else out  # unsure: not an answer that it has ended
    top = a.get("top")
    st = read(session, cache, parse_pi, mtime_ms(session), tail=True)
    out = {**out, "session": session, "edited": edited(_own(st, env.home), top, dirty, env.now - RECENT), **metrics(st, "recorded")}
    for sid, run_id, index, log, forked in _runs(session):
        try:
            mt = mtime_ms(log)
            sub = read(log, cache, parse_fork if forked else parse_sub, mt)
            running = not _finished(run_id, index, sub, st) and env.now - mt < STALE
            out["subagents"].append(subagent(sid, _title(run_id, index, sub, st), _own(sub, env.home), running, None, top, mt, dirty, "recorded"))
        except (OSError, ValueError) as ex:
            print(f"subagents: {log}: {type(ex).__name__}: {ex}", file=sys.stderr)
    return out


def locate(req: dict, sid: str, env: Env) -> dict:
    session = pi_session(req, env)
    if not session:
        return error("no-session", "Its agent's session isn't something Emergence can find.")
    run = next((r for r in _runs(session) if r[0] == sid), None)
    if not run:
        return {"log": None, "kind": "recorded", "meta": {}}
    _, run_id, index, log, forked = run
    parent = read(session, Cache({}), parse_pi, mtime_ms(session), tail=True)
    sub = read(log, Cache({}), parse_fork if forked else parse_sub, mtime_ms(log))
    return {"log": log, "kind": "recorded", "meta": {"description": _title(run_id, index, sub, parent),
            "finished": _finished(run_id, index, sub, parent), **({"begins": begins} if forked else {})}}


KINDS = {"read": "read", "edit": "edit", "write": "edit", "bash": "run", "grep": "search", "find": "search",
         "ls": "search", "subagent": "agent"}
HARNESS = Harness(scan, locate, parse_pi, pi_events, "Its transcript is gone.", KINDS)
