"""Claude Code: a running claude writes ~/.claude/sessions/<pid>.json (sessionId, cwd); Herdr's foreground pid may
be a shell above it, so the process tree is walked. A side chat is a fresh session (empty screen, original untouched)
given the conversation as background: `--append-system-prompt-file` with the side-chat instruction, the latest
compaction summary and the most recent exchanges, plus the path of a plain-text digest of the whole conversation it
can read when asked about something older. Files, never argv: argv shows in `ps`. Always plan mode: a side chat never edits."""
from __future__ import annotations  # stock macOS python3 is 3.9: `str | None` must not evaluate at import

import json
import ntpath
import os
import shutil
import sys

from claude_runtime import claude_dir, claude_glob, read_object, valid_session_id
from .chat import carried, digest, recent, write_chat  # noqa: F401 (digest, recent: tests)

CARRY = ("--model", "--effort")  # the copy talks to the same model; every other flag is dropped


def _owner(req: dict, env) -> tuple:
    """(the process that owns a session file, its session json) under the pane's pid, or (None, None)."""
    pid = req.get("pid")
    if type(pid) is not int or pid <= 0:
        return None, None
    root = os.path.join(claude_dir(env.home), "sessions")
    for p in env.procs(pid):
        f = os.path.join(root, f"{p.pid}.json")
        if os.path.isfile(f):
            record = read_object(f)
            if valid_session_id(record.get("sessionId")) and record.get("pid", p.pid) == p.pid:
                return p, record
            break
    return None, None


def locate(req: dict, env) -> dict:
    _, s = _owner(req, env)
    if not s or not s.get("sessionId"):
        return {"error": {"code": "not-found", "message": "no ~/.claude/sessions/<pid>.json under this pane"}}
    return {"session": {"harness": "claude", "id": s["sessionId"], "cwd": s.get("cwd") or req.get("cwd")},
            "confidence": "exact"}


def entries(lines) -> tuple:
    """Transcript lines -> ([(role, text)], latest compaction summary or None). Only what was said: no tool results,
    meta records, sidechains, slash-command wrappers or thinking; a tool use is one "[used <name>]" line."""
    out, summary = [], None
    for line in lines:
        try:
            o = json.loads(line)
        except (ValueError, RecursionError):
            continue
        if not isinstance(o, dict) or o.get("type") not in ("user", "assistant") or o.get("isSidechain") or o.get("isMeta"):
            continue
        message = o.get("message")
        c = message.get("content") if isinstance(message, dict) else None
        parts = [{"type": "text", "text": c}] if isinstance(c, str) else c if isinstance(c, list) else []
        for p in parts:
            if not isinstance(p, dict):
                continue
            if o["type"] == "user" and p.get("type") == "text":
                text = p.get("text")
                if not isinstance(text, str):
                    continue
                if o.get("isCompactSummary"):
                    summary = text
                elif text.strip() and not text.startswith(("<command-", "<local-command-")):
                    out.append(("user", text))
            elif o["type"] == "assistant" and p.get("type") == "text" and isinstance(p.get("text"), str) and p["text"].strip():
                out.append(("agent", p["text"]))
            elif o["type"] == "assistant" and p.get("type") == "tool_use":
                out.append(("agent", f"[used {p.get('name')}]"))
    return out, summary


def launch_prefix(args: list[str], home: str) -> list[str]:
    """The Claude entry point in this runtime, never the session's shell or Node interpreter by itself."""
    local = os.path.join(home, ".local", "bin")
    if sys.platform != "win32":
        prog = args[0] if args else ""
        if os.path.isabs(prog) and os.path.basename(prog) == "claude" and os.path.isfile(prog) and os.access(prog, os.X_OK):
            return [prog]
        if prog := shutil.which("claude"):
            return [os.path.abspath(prog)]
        prog = os.path.join(local, "claude")
        return [os.path.abspath(prog)] if os.path.isfile(prog) and os.access(prog, os.X_OK) else []

    # Don't use which()/CreateProcess's search here: neither relative PATH entries nor cwd should supply a launcher.
    def absolute(path):
        drive, _ = ntpath.splitdrive(path)
        return bool(drive and ntpath.isabs(path))

    cwd = os.path.normcase(os.path.realpath(os.getcwd()))
    dirs = [d for d in os.environ.get("PATH", "").split(os.pathsep)
            if absolute(d) and os.path.normcase(os.path.realpath(d)) != cwd]

    def find(name, folders):
        return next((p for d in folders if os.path.isfile(p := os.path.join(d, name))), None)

    if prog := find("claude.exe", dirs + ([local] if absolute(local) else [])):
        return [prog]
    # Use npm's shim only to locate its package. Never run or interpret the batch file.
    for d in dirs:
        if not os.path.isfile(os.path.join(d, "claude.cmd")):
            continue
        cli = os.path.join(d, "node_modules", "@anthropic-ai", "claude-code", "cli.js")
        if os.path.isfile(cli) and (node := find("node.exe", [d, *dirs])):
            return [node, cli]
    return []


def copy(req: dict, env) -> dict:
    session = req["session"]
    sid = session.get("id")
    not_found = {"error": {"code": "not-found", "message": "this Claude session has no readable conversation"}}
    p, owned = _owner(req, env)
    if not owned or sid != owned["sessionId"]:
        return not_found
    found = claude_glob(env.home, "projects", "*", f"{sid}.jsonl")
    if len(found) != 1 or not os.path.isfile(found[0]):
        return not_found  # the pid file exists from start, the transcript only from the first prompt
    try:
        with open(found[0], encoding="utf-8") as f:
            prefix = launch_prefix(p.args, env.home)
            if not prefix:
                return {"error": {"code": "missing-cli", "message": "Claude Code isn't available here. Install Claude Code in Herdr's selected environment and restart Herdr."}}
            es, summary = entries(f)
    except (OSError, UnicodeError):
        return not_found
    bg = write_chat(sid, es, summary, req["dataDir"])
    argv = [*prefix, "--permission-mode", "plan", "--append-system-prompt-file", bg, *carried(p.args, CARRY)]
    return {"launch": {"argv": argv, "cwd": owned.get("cwd") or session.get("cwd")}}
