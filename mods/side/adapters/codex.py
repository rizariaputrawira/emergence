"""Codex: each thread is a rollout, ~/.codex/sessions/<y>/<m>/<d>/rollout-<time>-<thread id>.jsonl, whose first line
(session_meta) names its id and, for a sub-agent's, its parent. A running Codex holds its own rollout and its
sub-agents' open, so its session is the one of its own (no sub-agent's) that its codex process holds open: two of
its own is no answer, never a guess. A side chat is `codex fork <thread id>`, Codex's own copy of the conversation,
in its read-only sandbox: a command that would write stops and asks you first (checked live)."""
from __future__ import annotations  # stock macOS python3 is 3.9: `str | None` must not evaluate at import

import json
import os
import re

THREAD = re.compile(r"^[0-9A-Za-z][0-9A-Za-z-]{0,63}$")  # a thread id (a UUID): never an option in argv
FIRST = 4 << 20  # a rollout's first line carries Codex's instructions: tens of KB
TAIL = 4 << 20  # its model: from the last turn_context in this much of its end
MODEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$")  # a model name: never an option in argv


def meta(path: str) -> dict:
    """A rollout's own session_meta (its first line), {} if it isn't one."""
    try:
        with open(path, "rb") as f:
            o = json.loads(f.readline(FIRST))
    except (OSError, ValueError):
        return {}
    p = o.get("payload") if isinstance(o, dict) and o.get("type") == "session_meta" else None
    return p if isinstance(p, dict) else {}


def _own(path: str, root: str) -> dict:
    """Its session_meta when the file is a top-level rollout under ~/.codex/sessions, else {}."""
    if not (os.path.basename(path).startswith("rollout-") and path.endswith(".jsonl") and os.path.realpath(path).startswith(root)):
        return {}
    m = meta(path)
    source = m.get("source")
    return m if THREAD.match(str(m.get("id") or "")) and not (isinstance(source, dict) and "subagent" in source) else {}


def locate(req: dict, env) -> dict:
    cwd = req.get("cwd") or ""
    pids = [str(p.pid) for p in env.procs(int(req["pid"])) if p.args and os.path.basename(p.args[0]) == "codex"]
    code, out = env.run(["lsof", "-nP", "-Fn", "-p", ",".join(pids)]) if pids else (1, "")
    root = os.path.realpath(os.path.join(env.home, ".codex", "sessions")) + os.sep
    files = sorted({line[1:] for line in (out or "").splitlines() if line.startswith("n/")})
    own = [(f, m) for f in files for m in [_own(f, root)] if m]
    if len(own) != 1:  # lsof lists the rest when one pid has exited, so its output counts whatever its exit code
        return {"error": {"code": "not-found", "message": "several Codex sessions open in this pane" if own else
                          "no Codex session open in this pane"}}
    f, m = own[0]
    return {"session": {"harness": "codex", "id": m["id"], "file": f, "cwd": cwd}, "confidence": "exact"}


def model(path: str) -> str | None:
    """The model its last turn used (its last turn_context), so the copy talks to the same one."""
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            f.seek(max(0, size - TAIL))
            lines = f.read().splitlines()
    except OSError:
        return None
    for line in reversed(lines):
        if b'"turn_context"' not in line:
            continue
        try:
            o = json.loads(line)
        except ValueError:
            continue
        m = (o.get("payload") or {}).get("model") if isinstance(o, dict) and isinstance(o.get("payload"), dict) else None
        if isinstance(m, str) and MODEL.match(m):
            return m
    return None


def copy(req: dict, env) -> dict:
    s = req["session"]
    if not THREAD.match(str(s.get("id") or "")):
        return {"error": {"code": "bad-request", "message": "expected a Codex thread id"}}
    cwd, m = s.get("cwd") or "", model(s["file"]) if isinstance(s.get("file"), str) else None
    return {"launch": {"argv": ["codex", "fork", "--sandbox", "read-only", *(["-m", m] if m else []), *(["-C", cwd] if cwd else []), s["id"]],
                       "cwd": cwd}}
