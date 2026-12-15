"""Antigravity (agy): a running agy holds ~/.gemini/antigravity-cli/presence/<id>.lock and
conversations/<id>.db open, and writes its transcript to brain/<id>/.system_generated/logs/transcript.jsonl.
A side chat starts a fresh read-only `agy --mode plan` session with -i pointing at a private background.md
digest of the conversation so far."""
from __future__ import annotations

import json
import os
import re
import sqlite3

from .chat import carried, write_chat

CONV_ID = re.compile(r"^[0-9A-Za-z][0-9A-Za-z_-]{0,127}$")
MODEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$")
CARRY = ("--model", "--effort")
CONV_FLAGS = ("-r", "--resume", "--conversation")


def _is_agy(proc) -> bool:
    return bool(proc.args and os.path.basename(proc.args[0]) in ("agy", "antigravity"))


def _conv_arg(args: list[str]) -> str | None:
    for i, a in enumerate(args):
        if a in CONV_FLAGS and i + 1 < len(args) and CONV_ID.match(args[i + 1]):
            return args[i + 1]
        for flag in ("--resume=", "--conversation="):
            if a.startswith(flag):
                val = a.split("=", 1)[1]
                if CONV_ID.match(val):
                    return val
    return None


def _transcript(root: str, cid: str) -> str:
    return os.path.join(root, "brain", cid, ".system_generated", "logs", "transcript.jsonl")


def _id_from_path(path: str, root: str) -> str | None:
    real = os.path.realpath(path)
    real_root = os.path.realpath(root)
    pres = os.path.join(real_root, "presence") + os.sep
    conv = os.path.join(real_root, "conversations") + os.sep
    if real.startswith(pres) and real.endswith(".lock"):
        cid = os.path.basename(real)[:-5]
        return cid if CONV_ID.match(cid) else None
    if real.startswith(conv) and real.endswith(".db"):
        cid = os.path.basename(real)[:-3]
        return cid if CONV_ID.match(cid) else None
    return None


def _open_ids(pids: list[str], root: str, env) -> list[str]:
    if not pids:
        return []
    paths: list[str] = []
    for pid in pids:
        fd_dir = f"/proc/{pid}/fd"
        if os.path.isdir(fd_dir):
            try:
                for name in os.listdir(fd_dir):
                    try:
                        paths.append(os.readlink(os.path.join(fd_dir, name)))
                    except OSError:
                        pass
            except OSError:
                pass
    if not paths:
        _code, out = env.run(["lsof", "-nP", "-Fn", "-p", ",".join(pids)])
        paths = [line[1:] for line in (out or "").splitlines() if line.startswith("n/")]
    ids = {cid for p in paths for cid in [_id_from_path(p, root)] if cid}
    return sorted(ids)


def _norm_cwd(path: str) -> str:
    s = (path or "").strip()
    if s.startswith("file://"):
        s = s[7:]
    s = s.replace("\\", "/")
    if len(s) >= 3 and s[1] == ":" and s[2] == "/":
        s = f"/mnt/{s[0].lower()}/{s[3:]}"
    return s.rstrip("/")


def _parse_uris(raw: str) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(x) for x in parsed if x]
    except ValueError:
        pass
    return [part.strip() for part in re.split(r"[\n,]+", raw) if part.strip()]


def _guess_from_db(cwd: str, root: str) -> str | None:
    target = _norm_cwd(cwd)
    db = os.path.join(root, "conversation_summaries.db")
    if not target or not os.path.isfile(db):
        return None
    con = None
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        rows = con.execute(
            "SELECT conversation_id, workspace_uris FROM conversation_summaries "
            "WHERE parent_conversation_id = '' ORDER BY last_modified_time DESC"
        )
        for cid, raw_uris in rows:
            if not cid or not CONV_ID.match(cid):
                continue
            uris = [_norm_cwd(u) for u in _parse_uris(raw_uris)]
            if target in uris and os.path.isfile(_transcript(root, cid)):
                return cid
    except sqlite3.Error:
        return None
    finally:
        if con is not None:
            con.close()
    return None


def locate(req: dict, env) -> dict:
    cwd = req.get("cwd") or ""
    root = os.path.join(env.home, ".gemini", "antigravity-cli")
    procs = env.procs(int(req["pid"])) if req.get("pid") is not None else []
    agy_procs = [p for p in procs if _is_agy(p)]
    for p in agy_procs:
        cid = _conv_arg(p.args)
        if cid:
            return {"session": {"harness": "antigravity", "id": cid, "file": _transcript(root, cid), "cwd": cwd},
                    "confidence": "exact"}
    ids = _open_ids([str(p.pid) for p in agy_procs], root, env)
    if len(ids) == 1:
        return {"session": {"harness": "antigravity", "id": ids[0], "file": _transcript(root, ids[0]), "cwd": cwd},
                "confidence": "exact"}
    if len(ids) > 1:
        return {"error": {"code": "not-found", "message": "several Antigravity sessions open in this pane"}}
    guessed = _guess_from_db(cwd, root)
    if guessed:
        return {"session": {"harness": "antigravity", "id": guessed, "file": _transcript(root, guessed), "cwd": cwd},
                "confidence": "guess"}
    return {"error": {"code": "not-found", "message": "no Antigravity session open in this pane"}}


def _strip_user_request(text: str) -> str:
    s = text.strip()
    m = re.match(r"^<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>$", s, re.DOTALL)
    return m.group(1).strip() if m else s


def entries(lines) -> tuple:
    """Transcript lines -> ([(role, text)], latest summary or None, last model or None)."""
    out, summary, last_model = [], None, None
    for line in lines:
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if not isinstance(o, dict):
            continue
        t = o.get("type")
        if t == "USER_INPUT" and o.get("source") == "USER_EXPLICIT":
            text = _strip_user_request(o.get("content") or "")
            if text:
                out.append(("user", text))
        elif t == "PLANNER_RESPONSE":
            m = o.get("model")
            if isinstance(m, str) and MODEL.match(m):
                last_model = m
            c = o.get("content")
            if isinstance(c, str) and c.strip():
                out.append(("agent", c.strip()))
            tcs = o.get("tool_calls")
            if isinstance(tcs, list):
                for tc in tcs:
                    if isinstance(tc, dict) and isinstance(tc.get("name"), str):
                        out.append(("agent", f"[used {tc['name']}]"))
        elif t == "CHECKPOINT":
            s = o.get("summary") or o.get("content")
            if isinstance(s, str) and s.strip():
                summary = s.strip()
    return out, summary, last_model


def copy(req: dict, env) -> dict:
    s = req["session"]
    sid = str(s.get("id") or "")
    if not CONV_ID.match(sid):
        return {"error": {"code": "bad-request", "message": "expected an Antigravity conversation id"}}
    root = os.path.join(env.home, ".gemini", "antigravity-cli")
    transcript = s.get("file") or _transcript(root, sid)
    try:
        with open(transcript, encoding="utf-8") as f:
            es, summary, last_model = entries(f)
    except OSError:
        es, summary, last_model = [], None, None
    if not es:
        return {"error": {"code": "not-found", "message": "this Antigravity session has no conversation yet"}}
    bg = write_chat(sid, es, summary, req["dataDir"])
    procs = env.procs(int(req["pid"])) if req.get("pid") is not None else []
    owner = next((p for p in procs if _is_agy(p)), None)
    args = owner.args if owner and owner.args else ["agy"]
    prog = args[0] if "/" not in args[0] or os.path.exists(args[0]) else "agy"
    flags = carried(args, CARRY)
    if "--model" not in flags and not any(a.startswith("--model=") for a in flags) and last_model:
        flags += ["--model", last_model]
    prompt = (
        f"Read {bg} as background for this read-only side chat. "
        "Do not edit files or exit plan mode. Reply in one short line that you are ready for questions."
    )
    return {"launch": {"argv": [prog, "--mode", "plan", *flags, "-i", prompt], "cwd": s.get("cwd") or ""}}
