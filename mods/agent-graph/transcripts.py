"""What every harness's reader shares: the machine as it's seen (Env: processes, git, the time, so tests need none),
a log read from a byte offset kept between runs (read, Cache), the state a transcript's lines add up to (blank), what
comes out of it (edited, metrics, subagent), and the record a harness is (Harness; the table is adapters/). Imports
nothing of ours: the adapters import this, and subagents.py imports both (it runs as __main__, so nothing may import
it back: that would load a second copy)."""
from __future__ import annotations  # stock macOS python3 is 3.9: `str | None` must not evaluate at import

import json
import os
import re
import shlex
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime
from typing import Callable, NamedTuple

V = 1
MIN = 60_000
RECENT = 30 * MIN  # the agent's own edits shown this long
STALE = 10 * MIN  # a sub-agent silent this long isn't running, finished or not
TAIL = 8 << 20  # before this far from its end, an agent's own transcript's first read takes only usage lines
PENDING = 20  # calls in flight remembered per log (an interrupted one never gets its result)


@dataclass(frozen=True)
class Proc:
    pid: int
    tty: str | None = None


@dataclass(frozen=True)
class Env:
    home: str
    app: str  # Herdr's app home
    now: int  # ms
    procs: Callable[[int], list]  # pid -> that pid, then its descendants, breadth-first
    git_status: Callable[[str], "str | None"]  # worktree top -> `git status --porcelain -z` stdout, None on failure
    penv: Callable[[int], str] = lambda pid: ""  # pid -> `ps eww` text (its command, then its environment)
    shells: Callable[[int], list] = lambda pid: []  # a Claude session's pid -> its background shells (shells_from)
    started: Callable[[int], "int | None"] = lambda pid: None  # pid -> when it started (ms), None if unknown
    files: Callable[[int], list] = lambda pid: []  # pid -> the files it and its descendants hold open (lsof)


@dataclass(frozen=True)
class Shell:
    pid: int
    task: str  # Claude Code's task id: its output is <session>/tasks/<task>.output
    started: int  # ms
    out: str  # that output file


def lstart_ms(text: str) -> int | None:
    """`LC_ALL=C ps -o lstart` ("Sat Dec 12 03:18:40 2026", local time) -> epoch ms. A fixed start, unlike etime,
    so a scan's answer doesn't change between runs."""
    try:
        return int(time.mktime(time.strptime(" ".join(text.split()), "%a %b %d %H:%M:%S %Y")) * 1000)
    except (ValueError, OverflowError):
        return None


SNAPSHOT_SHELL = "/.claude/shell-snapshots/"  # how Claude Code starts every Bash call: <shell> -c source <snapshot> … eval '<cmd>'
SHELL_CALL = re.compile(r"^\S*/(?:ba|z)?sh -c ")  # the person's own shell: zsh, bash or sh, wherever it lives
TASK_FILE = re.compile(r"/tasks/([A-Za-z0-9]{1,32})\.output$")


def shell_candidates(ps: str, pid: int) -> dict:
    """`LC_ALL=C ps -axo pid=,ppid=,lstart=,command=` text -> {pid: start ms} of pid's own children that are a Claude Code
    Bash call (a snapshot shell); only these are worth an lsof."""
    starts = {}
    for line in ps.splitlines():
        parts = line.split(None, 7)
        if len(parts) < 8 or not parts[0].isdigit() or parts[1] != str(pid):
            continue
        if SHELL_CALL.match(parts[7]) and SNAPSHOT_SHELL in parts[7]:
            at = lstart_ms(" ".join(parts[2:7]))
            if at is not None:
                starts[int(parts[0])] = at
    return starts


def shells_from(ps: str, lsof: str, pid: int) -> list:
    """`LC_ALL=C ps -axo pid=,ppid=,lstart=,command=` and `lsof -a -d 1 -Fpn -p <those>` text -> pid's own children that are a
    Claude Code Bash call (a snapshot zsh) writing to a tasks/<id>.output file. Its other children (a language server,
    an MCP server) and its calls writing elsewhere are left out."""
    starts = shell_candidates(ps, pid)
    out, cur = [], None
    for line in lsof.splitlines():
        if line.startswith("p"):
            cur = int(line[1:]) if line[1:].isdigit() else None
        elif line.startswith("n") and cur in starts:
            m = TASK_FILE.search(line[1:])
            if m:
                out.append(Shell(cur, m.group(1), starts[cur], line[1:]))
            cur = None
    return sorted(out, key=lambda s: s.started)


def procs_from(ps: str, pid: int) -> list:
    """`ps -axo pid=,ppid=,tty=` text -> pid and its descendants, breadth-first (as mods/side/side.py)."""
    rows, kids = {}, {}
    for line in ps.splitlines():
        parts = line.split()
        if len(parts) < 3 or not parts[0].isdigit() or not parts[1].isdigit():
            continue
        p = int(parts[0])
        rows[p] = Proc(p, None if parts[2] in ("?", "??", "-") else parts[2])
        kids.setdefault(int(parts[1]), []).append(p)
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


def error(code: str, message: str) -> dict:
    return {"v": V, "error": {"code": code, "message": message}}


def ms(v, default: int) -> int:
    """A log timestamp (ISO text, or epoch s / ms) -> epoch ms."""
    if isinstance(v, (int, float)) and v > 0:
        return int(v if v > 1e12 else v * 1000)
    if isinstance(v, str):
        try:
            return int(datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp() * 1000)
        except ValueError:
            pass
    return default


def first_line(s, n: int = 80) -> str:
    return (s or "").strip().split("\n")[0][:n] if isinstance(s, str) else ""


RUN_LABEL = "Running a command"  # a command call with no words of its own; its step says bare, so no reader matches this text


SUBCOMMANDS = {"git", "bun", "npm", "pnpm", "yarn", "uv", "cargo", "go", "docker", "kubectl", "make", "gh", "glab", "pip", "brew", "hc", "herdr-app"}


def bash_target(cmd) -> str | None:
    """A command's program ("ls", "curl"), with its subcommand for tools that have them ("git status", "bun test"),
    never its arguments: VAR=value prefixes, a leading cd and subshell brackets go; unparseable quoting: None."""
    if not isinstance(cmd, str):
        return None
    parts = [x.strip().lstrip("({ ") for x in re.split(r"&&|;|\|\|", cmd) if x.strip().lstrip("({ ")]
    while len(parts) > 1 and parts[0].split()[0] == "cd":
        parts = parts[1:]
    try:
        words = [w for w in shlex.split(parts[0] if parts else "") if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", w)]
    except ValueError:
        return None
    if not words:
        return None
    prog, sub = os.path.basename(words[0].rstrip(")}")), words[1].rstrip(")}") if len(words) > 1 else None
    return f"{prog} {sub}" if prog in SUBCOMMANDS and sub and re.match(r"^[a-z][a-z0-9-]{1,20}$", sub) else prog


def load(path: str):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def mtime_ms(p: str) -> int:
    return int(os.path.getmtime(p) * 1000)


def _abs(p, cwd) -> str | None:
    if not isinstance(p, str) or not p:
        return None
    return p if os.path.isabs(p) or not cwd else os.path.normpath(os.path.join(cwd, p))


def _parts(o: dict) -> list:
    c = (o.get("message") or {}).get("content") if isinstance(o.get("message"), dict) else None
    return [p for p in c if isinstance(p, dict)] if isinstance(c, list) else []


def _text(content) -> str | None:
    """A message's own words: a string, or its text blocks joined (None: only tool calls or results)."""
    if isinstance(content, str):
        return content
    texts = [p.get("text") for p in (content if isinstance(content, list) else []) if isinstance(p, dict) and p.get("type") == "text" and isinstance(p.get("text"), str)]
    return "\n\n".join(texts) if texts else None


def _pend(st: dict, cid, label: str) -> None:
    if cid:
        st["pending"][cid] = label
        while len(st["pending"]) > PENDING:
            st["pending"].pop(next(iter(st["pending"])))


class Cache(dict):
    """Per log: {off, st}. Remembers which logs this run visited; the rest are gone and dropped on save."""

    def __init__(self, old: dict):
        super().__init__(old)
        self.visited = set()


def blank() -> dict:
    return {"edits": {}, "pending": {}, "done": False, "cwd": None, "bg": {},
            "n": {"tools": 0, "tokens": 0, "cost": 0.0, "priced": 0, "unpriced": 0, "msgs": {}, "calls": {}}}


# Lines worth parsing: the rest (attachments, snapshots, Claude's api-request copies) are most of a log's bytes.
KEYS = (b'"usage"', b'"tool_use"', b'"toolCall"', b'"tool_result"', b"bashEditDiff", b'"toolResult"', b'"session"', b"session_exit",
        b"tool_execution_start", b"session_info", b'"modelId"',
        # Codex: its records (item_completed, token_count, turns) and its model's own calls and their outputs
        b'"session_meta"', b'"turn_context"', b'"item_completed"', b'"token_count"', b'"task_started"', b'"task_complete"',
        b'"turn_aborted"', b'"thread_settings_applied"', b'"command_sessions"', b'"function_call', b'"custom_tool_call', b'"local_shell_call')
# Before the tail cut: usage (totals), and a call sent to the background (its shell may still be open; its call's line,
# with usage, is read already, so the shell keeps its name).
EARLY = (b'"usage"', b"backgroundTaskId")


def read(path: str, cache: Cache, parse, mtime: int, tail: bool = False, final: bool = False) -> dict:
    """The log's state, after parsing only what was appended since the last run (complete lines only). A log that
    shrank is read again. An agent's own transcript (tail) is long: on a first read, only usage lines before its last
    TAIL bytes (totals need the whole session; edits and calls in flight only the end). A finished log (final) keeps
    its totals but not the ids it deduplicated by."""
    cache.visited.add(path)
    e = cache.get(path)
    size = os.path.getsize(path)
    if e and e.get("off") == size and not (final and e["st"]["n"]["msgs"]):  # all read (one just finished sheds its ids)
        return e["st"]
    fresh = not e or e.get("off", 0) > size
    if fresh:
        e = {"off": 0, "st": blank()}
    cut = size - TAIL if fresh and tail else 0
    with open(path, "rb") as f:
        f.seek(e["off"])
        chunk = f.read()
    end = chunk.rfind(b"\n") + 1
    pos = e["off"]
    for line in chunk[:end].split(b"\n"):
        at, pos = pos, pos + len(line) + 1
        if not any(k in line for k in (EARLY if at < cut else KEYS)) or line.startswith(b'{"type":"api-request'):
            continue
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if isinstance(o, dict):
            parse(o, e["st"], ms(o.get("timestamp"), mtime))
    st = e["st"]
    if final:
        st = {**st, "n": {**st["n"], "msgs": {}, "calls": {}}}
    cache[path] = {"off": e["off"] + end, "st": st}
    return st


def output_at(path: str) -> int | None:
    """When a shell last wrote: its output file's mtime, to the minute (a shell writing all the time would otherwise change
    the scan's answer, and redraw the panel, every run), None while it's empty or gone."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    return int(st.st_mtime) // 60 * 60_000 if st.st_size > 0 else None  # to the minute: what the row shows


SHELL_BYTES = 64 << 10  # an opened shell's output: read from this far before its end
CONTROL = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]|[\x00-\x08\x0b-\x1f\x7f]")


def output_tail(path: str, lines: int) -> tuple:
    """(text, more, bytes): the last `lines` lines of a shell's output as plain text: colours, titles and other terminal
    codes dropped, a line redrawn with \\r (a progress bar) as it was last drawn. more: earlier output isn't shown."""
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            f.seek(max(0, size - SHELL_BYTES))
            raw = f.read(SHELL_BYTES)
    except OSError:
        return "", False, 0
    rows = raw.decode("utf-8", errors="replace").split("\n")
    if rows and rows[-1] == "":
        rows = rows[:-1]
    if size > SHELL_BYTES and len(rows) > 1:
        rows = rows[1:]  # the first is cut (one line longer than what's read keeps its end)
    rows = [next((x for x in reversed([CONTROL.sub("", p) for p in r.split("\r")]) if x), "") for r in rows]
    return "\n".join(rows[-lines:]), size > SHELL_BYTES or len(rows) > lines, size


def porcelain(out: str) -> list:
    """`git status --porcelain -z` -> the paths it lists (a rename's new path)."""
    fields, paths, i = out.split("\0"), [], 0
    while i < len(fields):
        f = fields[i]
        if len(f) > 3:
            paths.append(f[3:])
            if f[0] in "RC":
                i += 1  # the old path follows
        i += 1
    return paths


class Dirty:
    """Which files are still uncommitted, per worktree (git asked once per run per worktree)."""

    def __init__(self, env: Env):
        self.env, self.seen = env, {}

    def of(self, top: str | None) -> set:
        if not top:
            return set()
        if top not in self.seen:
            out = self.env.git_status(top)
            real = os.path.realpath(top)
            self.seen[top] = {os.path.join(real, p) for p in porcelain(out)} if out else set()
        return self.seen[top]


def edited(st: dict, top: str | None, dirty: Dirty, since: int = 0) -> list:
    real = os.path.realpath(top) + os.sep if top else None
    out = []
    for path, at in sorted(st["edits"].items(), key=lambda kv: -kv[1]):
        if at < since:
            continue
        rp = os.path.realpath(path)
        out.append({"path": path, "rel": rp[len(real):] if real and rp.startswith(real) else None, "at": at,
                    "dirty": rp in dirty.of(top)})
    return out


def metrics(st: dict | None, kind: str) -> dict:
    """{tools, tokens, cost, costKind}: a cost only when every request had a price (kind: whose figure it is)."""
    n = st["n"] if st else blank()["n"]
    priced = n["priced"] > 0 and not n["unpriced"]
    return {"tools": n["tools"], "tokens": n["tokens"], "cost": round(n["cost"], 6) if priced else None,
            "costKind": kind if priced else None}


def subagent(sid, title, st, running, worktree, top, mtime, dirty, kind) -> dict:
    pending = list(st["pending"].values())
    return {"id": sid, "title": title, "running": running, "action": pending[-1] if running and pending else None,
            "edited": edited(st, worktree or top, dirty), "worktree": worktree, "updatedAt": mtime,
            "finishedAt": None if running else mtime, **metrics(st, kind)}


class Harness(NamedTuple):
    """All the reader knows of one harness (adapters/__init__.py says how to add one). Its transcript's lines come out
    as the same events whoever wrote them: ("task", text), ("say", text), ("call", id, name, input, label, path),
    ("result", id, ok, content[, ms: how long it took, when the log says]), ("handback", text), ("model", name)."""
    scan: Callable  # (agent, env, cache, dirty) -> the agent's part of a scan's answer
    locate: Callable  # (req, sub-agent id, env) -> {log (None: gone), kind: whose cost, meta}, or an error
    parse: Callable  # (line, state, at): a transcript line into a log's state (blank()), in place
    events: Callable  # (line) -> its events
    gone: str  # what to say when a sub-agent's transcript is gone
    kinds: dict  # its tools' names, lower-cased -> read | edit | run | search | web | agent
    shell: "Callable | None" = None  # (req, env, lines) -> one open background shell, for its window; None: it has none

    def kind(self, tool: str) -> str:
        """What a call of this tool does; one it doesn't list is web if it's named so, else other. Whatever its case:
        Claude now and then calls bash for Bash."""
        name = tool.lower()
        return self.kinds.get(name) or ("web" if name.startswith("web") else "other")
