"""Locate the exact Pi or OMP session belonging to a pane."""
from __future__ import annotations  # stock macOS python3 is 3.9: `str | None` must not evaluate at import

import glob
import os
import re
import subprocess
import sys
from collections import deque
from dataclasses import dataclass, field
from typing import Callable

from claude_runtime import descendants, windows_processes

@dataclass(frozen=True)
class Proc:
    pid: int
    args: list[str] = field(default_factory=list)
    tty: str | None = None


@dataclass(frozen=True)
class Env:
    home: str
    run: Callable[[list[str]], tuple[int, str]]  # argv -> (exit code, stdout; stderr's last line on failure)
    procs: Callable[[int], list[Proc]]  # pid -> that pid, then its descendants, breadth-first
    native_windows: bool = False


def procs_from(ps: str, pid: int) -> list[Proc]:
    """`ps -axo pid=,ppid=,tty=,args=` text -> pid and its descendants, breadth-first."""
    rows, kids = {}, {}
    for line in ps.splitlines():
        parts = line.split(None, 3)
        if len(parts) < 3 or not parts[0].isdigit():
            continue
        p, pp, tty = int(parts[0]), int(parts[1]), parts[2]
        rows[p] = Proc(p, parts[3].split() if len(parts) > 3 else [], None if tty in ("?", "??", "-") else tty)
        kids.setdefault(pp, []).append(p)
    if pid not in rows:
        return []
    out, todo, seen = [], deque([pid]), {pid}
    while todo:
        p = todo.popleft()
        out.append(rows[p])
        for child in kids.get(p, ()):
            if child not in seen:
                seen.add(child)
                todo.append(child)
    return out


def run(argv: list[str]) -> tuple[int, str]:
    try:
        r = subprocess.run(argv, capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 127, str(e)
    return r.returncode, r.stdout if r.returncode == 0 else ((r.stderr or r.stdout).strip().splitlines() or [""])[-1]


def real_env() -> Env:
    home = os.path.expanduser("~")
    if sys.platform == "win32":
        rows = None

        def procs(pid):
            nonlocal rows
            if rows is None:
                rows = windows_processes()
            return [Proc(p, [rows[p][1]]) for p in descendants(rows, pid)]

        return Env(home, run, procs, native_windows=True)
    return Env(home, run, lambda pid: procs_from(run(["ps", "-axo", "pid=,ppid=,tty=,args="])[1], pid))


def _session_arg(args: list[str]) -> str | None:
    for i, a in enumerate(args):
        if a == "--session" and i + 1 < len(args):
            return args[i + 1]
        if a.startswith("--session="):
            return a.split("=", 1)[1]
    return None


def _error(code: str, message: str) -> dict:
    return {"error": {"code": code, "message": message}}


def _exact(file: str) -> dict:
    return {"session": {"file": file}, "confidence": "exact"}


def _locate_pi(req: dict, env: Env) -> dict:
    cwd = req.get("cwd") or ""
    root = os.path.join(env.home, ".pi", "agent", "sessions")
    for p in env.procs(int(req["pid"])):
        s = _session_arg(p.args)
        if not s:
            continue
        path = s if os.path.isabs(s) else os.path.join(cwd, s)
        hits = [path] if os.path.isfile(path) else glob.glob(os.path.join(root, "*", f"*_{glob.escape(s)}*.jsonl"))
        if len(hits) > 1:
            return _error("not-found", "several pi sessions match its --session")
        if hits:
            return _exact(hits[0])
    folder = "--" + re.sub(r"[/\\:]", "-", re.sub(r"^[/\\]", "", cwd)) + "--"  # Pi's session directory naming
    if glob.glob(os.path.join(root, glob.escape(folder), "*.jsonl")):
        return {"confidence": "guess"}
    return _error("not-found", f"no pi session in {cwd}")


def _locate_omp(req: dict, env: Env) -> dict:
    for p in env.procs(int(req["pid"])):
        ptr = os.path.join(env.home, ".omp", "agent", "terminal-sessions", (p.tty or "").replace("/", "-"))
        if not p.tty or not os.path.isfile(ptr):
            continue
        with open(ptr, encoding="utf-8") as f:
            lines = f.read().splitlines()
        if len(lines) > 1 and os.path.isfile(lines[1]):
            return _exact(lines[1])
    return _error("not-found", "no ~/.omp/agent/terminal-sessions/<tty> for this pane")


_LOCATORS = {"pi": _locate_pi, "omp": _locate_omp}


def locate(harness: str, req: dict, env: Env) -> dict:
    locator = _LOCATORS.get(harness)
    if locator is None:
        return _error("unknown-harness", f"no adapter for {harness!r}")
    try:
        return locator(req, env)
    except Exception as e:
        return _error("internal", f"{type(e).__name__}: {e}")
