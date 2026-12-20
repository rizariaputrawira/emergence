"""The focused agent's context, for the status bar: the tokens its last request held, and where it compacts.

`python3 context.py --json '{"harness", "pid", "cwd"}'` prints one line: {harness, model, name, effort, used, point,
window, estimate, source, set_by} or {harness, error}. Claude Code, omp, Codex and pi (set_by: Claude Code and omp
only). The session is found exactly or not at all: Claude Code's by ~/.claude/sessions/<pid>.json, omp's and pi's by
side's adapters (mods/side), and Codex's by the rollout its process holds open. Its file is read backwards from the
end, at most LIMIT bytes. From it, the settings files and the agent's own environment (one variable, ENV_KEY) only
numbers, the model id and name, the effort and the deciding key's name leave this file.
`--sessions '[{address, harness, session, cwd, pid}]'`: the same for the Agents list (agent-graph), by the sessions its
scan found, as {address: answer} (Claude Code and omp; cwd and pid as the bar sends them, so the points agree).
"""
from __future__ import annotations  # stock macOS python3 is 3.9

import glob
import json
import os
import re
import shutil
import sqlite3
import sys
import urllib.request

from claude_runtime import claude_dir, claude_glob, read_object, valid_session_id

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "side"))
import side  # noqa: E402

CHUNK = 256 << 10
LIMIT = 4 << 20  # the last usage record has been seen 380 KB from the end; single lines run past 1 MB
BUFFER = 33_000  # Claude Code compacts this far below its window
ENV_KEY = "CLAUDE_CODE_AUTO_COMPACT_WINDOW"  # beats every settings file
DEFAULT_AUTO = 400_000  # Claude Code's documented default: a 1M window compacts near 400K, a 200K one at 200K
CLAUDE_USAGE = ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")
KEYS = {"claude": (b'"usage"', b"compact_boundary"), "omp": (b'"usage"', b'"compaction"'), "pi": (b'"usage"',),
        "codex": (b"token_count", b"turn_context")}
PI_RESERVE = 16384  # pi's default compaction.reserveTokens
SETTINGS_MAX = 1 << 20  # a settings file is read this far at most: a project's could be anything
JOB_ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")  # a background job's (its form isn't documented): only ever compared


def backwards(path: str, chunk: int = CHUNK, limit: int = LIMIT):
    """The file's complete lines, last first, from at most `limit` bytes before its end."""
    with open(path, "rb") as f:
        end = pos = f.seek(0, 2)
        tail = b""
        while pos > 0 and end - pos < limit:
            step = min(chunk, pos)
            pos -= step
            f.seek(pos)
            lines = (f.read(step) + tail).split(b"\n")
            tail = lines[0]
            yield from reversed(lines[1:])
        if pos == 0:
            yield tail


def _dict(o, key) -> dict:
    v = o.get(key)
    return v if isinstance(v, dict) else {}


def claude_record(o: dict):
    if o.get("isSidechain"):
        return None
    if o.get("type") == "system" and o.get("subtype") == "compact_boundary":
        return "compaction", _dict(o, "compactMetadata").get("postTokens"), None, None
    m = _dict(o, "message")
    u = _dict(m, "usage")
    n = sum(u[k] for k in CLAUDE_USAGE if isinstance(u.get(k), int))
    effort = o.get("effort") if isinstance(o.get("effort"), str) else None
    return ("request", n, m.get("model"), effort) if o.get("type") == "assistant" and n > 0 else None  # errors carry zeros


def omp_record(o: dict):
    if o.get("type") == "compaction":
        return "compaction", o.get("tokensAfter"), None, None
    m = _dict(o, "message")
    if o.get("type") != "message" or m.get("role") != "assistant":
        return None
    n = _dict(m, "contextSnapshot").get("promptTokens") or _dict(m, "usage").get("totalTokens")
    return ("request", n, [m.get("provider"), m.get("model")], None) if isinstance(n, int) and n > 0 else None


def pi_record(o: dict):
    """pi's compaction entry has no size after it, so it's passed over: the last request's figure stands until the next."""
    m = _dict(o, "message")
    if o.get("type") != "message" or m.get("role") != "assistant" or m.get("stopReason") in ("aborted", "error"):
        return None
    n = _dict(m, "usage").get("totalTokens")
    return ("request", n, [m.get("provider"), m.get("model")], None) if isinstance(n, int) and n > 0 else None


RECORDS = {"claude": claude_record, "omp": omp_record, "pi": pi_record}


def scan(path: str, harness: str, chunk: int = CHUNK, limit: int = LIMIT) -> tuple:
    """(used, model, effort): the last request's tokens, or the size after a compaction that came after it; the model
    and effort of that last request either way. (None, None, None) when neither is within the limit. Every record
    function gives (kind, tokens, model, effort)."""
    record, keys = RECORDS[harness], KEYS[harness]
    used, compacted = None, False
    for line in backwards(path, chunk, limit):
        if not any(k in line for k in keys):
            continue
        try:
            o = json.loads(line)
        except ValueError:
            continue
        kind, n, model, effort = (isinstance(o, dict) and record(o)) or (None, None, None, None)
        if kind == "request":
            return (used if compacted else n), model, effort
        if kind == "compaction" and not compacted:
            used, compacted = n, True
    return used, None, None


def _text(path: str, limit: int = -1):
    """A regular file's text, its first `limit` bytes when given; None for anything else (a device, a FIFO) or when it
    can't be read."""
    try:
        if not os.path.isfile(path):
            return None
        with open(path, "rb") as f:
            return f.read(limit).decode("utf-8", "replace")
    except OSError:
        return None


def _json(path: str, limit: int = -1) -> dict:
    try:
        o = json.loads(_text(path, limit) or "null")
    except (ValueError, RecursionError):
        return {}
    return o if isinstance(o, dict) else {}


def _settings(path: str) -> dict:
    return _json(path, SETTINGS_MAX)


def _catalog_models(home: str):
    """(surface, fetchedAt, model) for every model in Claude Code's model catalog cache (undocumented), file by file."""
    for f in sorted(claude_glob(home, "cache", "model-catalog", "*.json")):
        o = _json(f)
        c = _dict(o, "catalog")
        for m in _dict(c, "config").get("models") or []:
            if isinstance(m, dict):
                yield c.get("surface"), o.get("fetchedAt"), m


def _newest_cc(home: str, model, value):
    """value(entry) for the model from the newest of Claude Code's `cc` catalog files where it isn't None, or None. A
    newer `cc` file can list the ids without names or windows."""
    found = [(at if isinstance(at, (int, float)) else 0, v) for surface, at, m in _catalog_models(home)
             if model and surface == "cc" and m.get("id") == model and (v := value(m)) is not None]
    return max(found, key=lambda f: f[0])[1] if found else None


def claude_window(home: str, model):
    """The model's full window, from the catalog cache, or None."""
    n = lambda m: _dict(m, "runtime").get("max_input_tokens")
    return _newest_cc(home, model, lambda m: n(m) if isinstance(n(m), int) and n(m) > 0 else None)


def claude_name(home: str, model):
    """The model's short name (e.g. Opus 5.5), from the catalog cache, or None."""
    return _newest_cc(home, model, lambda m: m["name"] if isinstance(m.get("name"), str) else None)


def tokens(v):
    """A window setting -> tokens: 400000, "400000", "400k", "1M"; else None ("auto" included)."""
    if isinstance(v, int) and not isinstance(v, bool):
        return v if v > 0 else None
    m = isinstance(v, str) and re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*([kKmM]?)\s*", v)
    return int(float(m.group(1)) * {"": 1, "k": 1000, "m": 1_000_000}[m.group(2).lower()]) if m else None


def _project(home: str, cwd) -> bool:
    return bool(cwd) and os.path.realpath(cwd) != os.path.realpath(home)


def claude_setting(home: str, cwd, model, environ) -> tuple:
    """(tokens or None, set_by): Claude Code's auto-compact window and what decided it. The env var first, then in
    the settings files (the project's settings.local.json, its settings.json, then ~/.claude/settings.json) an `env`
    entry for it, then modelSettings.<model>.autoCompactWindow, then autoCompactWindow. "auto" is the default."""
    if tokens(environ.get(ENV_KEY)):
        return tokens(environ[ENV_KEY]), ENV_KEY
    names = [".claude/settings.local.json", ".claude/settings.json"] if _project(home, cwd) else []
    files = [(f"the project's {n}", _settings(os.path.join(cwd, n))) for n in names]
    root = claude_dir(home)
    label = "$CLAUDE_CONFIG_DIR" if os.environ.get("CLAUDE_CONFIG_DIR") else "~/.claude"
    files.append((f"{label}/settings.json", _settings(os.path.join(root, "settings.json"))))
    keys = ((f"env.{ENV_KEY}", lambda s: _dict(s, "env").get(ENV_KEY)),
            (f"modelSettings.{model}.autoCompactWindow", lambda s: _dict(_dict(s, "modelSettings"), model).get("autoCompactWindow")),
            ("autoCompactWindow", lambda s: s.get("autoCompactWindow")))
    for key, get in keys:
        for label, s in files:
            v = get(s)
            if tokens(v):
                return tokens(v), f"{key} in {label}"
            if v == "auto":
                return None, f"{key} auto in {label}"
    return None, "Claude Code's default"


def claude_point(auto, used: int, window) -> tuple:
    """(point, source): an estimate of where Claude Code compacts. Its auto-compact window, at most the model's, less
    the buffer: a set point stays put, so past it reads as past it. Without one, the documented default less the
    buffer; once used is past that, the model's full window less the buffer. (None, why) with neither."""
    capped = bool(auto) and isinstance(window, int) and auto > window
    why = f"autoCompactWindow {auto // 1000}k{', capped at the window' if capped else ''}, less {BUFFER // 1000}k" if auto else None
    if why:
        return (window if capped else auto) - BUFFER, why
    if not isinstance(window, int):
        return None, "no window known for this model"
    auto = min(window, DEFAULT_AUTO)
    if used > auto - BUFFER and window > auto:
        return window - BUFFER, f"the model's full window, less {BUFFER // 1000}k"
    return auto - BUFFER, f"Claude Code's default, less {BUFFER // 1000}k"


def omp_window(home: str, provider, model):
    db = os.path.join(home, ".omp", "agent", "models.db")
    try:
        con = sqlite3.connect(f"file:{urllib.request.pathname2url(db)}?mode=ro", uri=True, timeout=1)
        try:
            row = con.execute("select json_extract(m.value, '$.contextWindow') from model_cache, json_each(model_cache.models) m"
                              " where (provider_id = ? or provider_id like ? || ':%') and json_extract(m.value, '$.id') = ?"
                              " order by updated_at desc limit 1", (provider, provider, model)).fetchone()
        finally:
            con.close()
    except sqlite3.Error:
        return None
    return row[0] if row and isinstance(row[0], int) else None


def omp_value(path: str, key: str):
    """compaction.<key>'s number in an omp config.yml, or None: the block's own keys (two spaces in), never one nested
    deeper (modelThresholds); a blank line doesn't end the block."""
    block = re.search(r"^compaction:[^\n]*\n((?:[ \t]*\n|[ \t]+[^\n]*\n?)*)", _text(path, SETTINGS_MAX) or "", re.M)
    m = block and re.search(rf"^  {key}:[ \t]*(-?\d+(?:\.\d+)?)", block.group(1), re.M)
    return float(m.group(1)) if m else None


def omp_setting(home: str, cwd) -> tuple:
    """(key, value, set_by): compaction.thresholdTokens, then thresholdPercent, each in the project's .omp/config.yml
    then ~/.omp/agent/config.yml, the first positive number. (None, None, "omp's default")."""
    files = ([("the project's .omp/config.yml", os.path.join(cwd, ".omp", "config.yml"))] if _project(home, cwd) else [])
    files.append(("~/.omp/agent/config.yml", os.path.join(home, ".omp", "agent", "config.yml")))
    for key in ("thresholdTokens", "thresholdPercent"):
        for label, path in files:
            v = omp_value(path, key)
            if v is not None and v > 0:
                return key, v, f"compaction.{key} in {label}"
    return None, None, "omp's default"


def omp_point(window, key, value) -> tuple:
    """(point, source): where omp compacts, exactly: compaction.thresholdTokens below the window, else window ×
    thresholdPercent, else omp's default (as omp does with thresholdTokens at or past the window)."""
    if not window:
        return None, "no window for this model in ~/.omp/agent/models.db"
    if key == "thresholdTokens" and value < window:
        return int(value), f"compaction.thresholdTokens {int(value) // 1000}k"
    if key == "thresholdPercent":
        return int(window * value / 100), f"compaction.thresholdPercent {value:g}%"
    past = f" (compaction.thresholdTokens {int(value) // 1000}k is past the window)" if key else ""
    return window - max(window * 15 // 100, 16384), f"omp's default, 15% below the window{past}"


def codex_scan(path: str, chunk: int = CHUNK, limit: int = LIMIT) -> tuple:
    """(used, model, window): the last token_count that has usage (some carry only rate limits), the model of the turn
    it's in, and its window. Each None when it isn't within the limit."""
    used = window = None
    for line in backwards(path, chunk, limit):
        if not any(k in line for k in KEYS["codex"]):
            continue
        try:
            o = json.loads(line)
        except ValueError:
            continue
        p = _dict(o, "payload") if isinstance(o, dict) else {}
        if used is None and p.get("type") == "token_count":
            info = _dict(p, "info")
            n = _dict(info, "last_token_usage").get("total_tokens")
            w = info.get("model_context_window")
            used, window = (n, w if isinstance(w, int) else None) if isinstance(n, int) and n > 0 else (None, None)
        elif used is not None and o.get("type") == "turn_context":
            return used, p.get("model") if isinstance(p.get("model"), str) else None, window
    return used, None, window


def codex_window(home: str, model) -> int | None:
    """The window as Codex counts it (its share of the model's), from Codex's model list, or None."""
    for m in _json(os.path.join(home, ".codex", "models_cache.json")).get("models") or []:
        if isinstance(m, dict) and m.get("slug") == model:
            w, pct = m.get("context_window"), m.get("effective_context_window_percent")
            return w * pct // 100 if isinstance(w, int) and isinstance(pct, int) else None
    return None


def codex_limit(home: str, cwd) -> int | None:
    """model_auto_compact_token_limit from the project's .codex/config.toml, else ~/.codex/config.toml: that key only,
    and only above the file's first [table]."""
    for f in ([os.path.join(cwd, ".codex", "config.toml")] if cwd else []) + [os.path.join(home, ".codex", "config.toml")]:
        top = re.split(r"^[ \t]*\[", _text(f, SETTINGS_MAX) or "", maxsplit=1, flags=re.M)[0]
        m = re.search(r"^[ \t]*model_auto_compact_token_limit[ \t]*=[ \t]*(\d[\d_]*)[ \t]*(?:#.*)?$", top, re.M)
        if m:
            return int(m.group(1).replace("_", ""))
    return None


def codex_point(home: str, cwd, window) -> tuple:
    """(point, source): where Codex compacts, exactly: model_auto_compact_token_limit, at most 90% of the window."""
    if not window:
        return None, "no window in its session or ~/.codex/models_cache.json"
    cap, limit = window * 9 // 10, codex_limit(home, cwd)
    if limit is None:
        return cap, "Codex's default, 90% of the window"
    return min(limit, cap), f"model_auto_compact_token_limit {limit // 1000}k" + (", capped at 90% of the window" if limit > cap else "")


def codex_main(path: str) -> bool:
    """Whether a rollout is a top-level session: its session_meta's source names no sub-agent."""
    try:
        with open(path, "rb") as f:
            o = json.loads(f.readline())
    except (OSError, ValueError):
        return False
    source = _dict(o, "payload").get("source") if isinstance(o, dict) else None
    return not (isinstance(source, dict) and "subagent" in source)


def codex_locate(req: dict, env) -> dict:
    """The rollout file a Codex in this pane holds open, past its sub-agents' (side has no Codex adapter yet). lsof is
    asked only about processes an argument of which names codex: lsof -p fails whole when one pid has exited."""
    if not req.get("pid"):
        return {"error": {"code": "not-found", "message": "no process for this pane"}}
    pids = ",".join(str(p.pid) for p in env.procs(int(req["pid"])) if any("codex" in os.path.basename(a) for a in p.args))
    code, out = env.run(["lsof", "-nP", "-Fn", "-p", pids]) if pids else (1, "")
    if code != 0:
        return {"error": {"code": "not-found", "message": "couldn't list the files open in this pane"}}
    root = os.path.realpath(os.path.join(env.home, ".codex", "sessions")) + os.sep
    files = [line[1:] for line in out.splitlines() if line.startswith("n") and os.path.basename(line).startswith("rollout-")
             and line.endswith(".jsonl") and os.path.realpath(line[1:]).startswith(root)]
    mains = sorted(set(f for f in files if codex_main(f)))
    if len(mains) != 1:
        return {"error": {"code": "not-found", "message": "several Codex sessions open in this pane" if mains else
                          "no Codex session file open in this pane"}}
    return {"session": {"harness": "codex", "file": mains[0]}, "confidence": "exact", "why": "held open by its process"}


def pi_models() -> str | None:
    """pi-ai's generated model list for the pi on PATH: the copy pi loads, its own node_modules first."""
    pi = shutil.which("pi")
    pkg = pi and os.path.dirname(os.path.realpath(pi))  # <package>/dist/cli.js, or (pi 0.7x) <package>/dist/bundle/cli.js
    while pkg and not os.path.isfile(os.path.join(pkg, "package.json")) and os.path.dirname(pkg) != pkg:
        pkg = os.path.dirname(pkg)
    hits = pkg and (glob.glob(os.path.join(pkg, "node_modules", "*", "pi-ai", "dist", "models.generated.js"))
                    + glob.glob(os.path.join(os.path.dirname(pkg), "pi-ai", "dist", "models.generated.js")))
    return hits[0] if hits else None


def pi_window(path, provider, model) -> int | None:
    """contextWindow from pi-ai's generated model list, a JS file in a fixed layout: providers at 4 spaces, their
    models at 8, the models' fields at 12. None when the layout or the model isn't there."""
    if not (path and isinstance(provider, str) and isinstance(model, str)):
        return None
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except (OSError, ValueError):
        return None
    block = re.search(rf'^ {{4}}"{re.escape(provider)}": \{{\n(.*?)^ {{4}}\}}', text, re.M | re.S)
    entry = block and re.search(rf'^ {{8}}"{re.escape(model)}": \{{\n(.*?)^ {{8}}\}}', block.group(1), re.M | re.S)
    m = entry and re.search(r"^ {12}contextWindow: (\d+),", entry.group(1), re.M)
    return int(m.group(1)) if m else pi_data_window(path, provider, model)


def pi_data_window(path, provider: str, model: str) -> int | None:
    """pi-ai 0.7x keeps each provider's models as providers/data/<provider>.json beside models.generated.js:
    {api: {"chat:<id>": {id, type, contextWindow}}}. A chat model's window, else None."""
    if not re.match(r"^[A-Za-z0-9_.-]+$", provider) or provider.startswith("."):
        return None
    data = _json(os.path.join(os.path.dirname(path), "providers", "data", provider + ".json"))
    for group in data.values() if isinstance(data, dict) else []:
        for m in group.values() if isinstance(group, dict) else []:
            if isinstance(m, dict) and m.get("id") == model and m.get("type", "chat") == "chat" and isinstance(m.get("contextWindow"), int):
                return m["contextWindow"]
    return None


def pi_point(home: str, cwd, window) -> tuple:
    """(point, source): where pi compacts, exactly: window − compaction.reserveTokens, from ~/.pi/agent/settings.json
    with <project>/.pi/settings.json's keys over it. (None, why) when compaction is off."""
    files = [os.path.join(home, ".pi", "agent", "settings.json")] + ([os.path.join(cwd, ".pi", "settings.json")] if cwd else [])
    c = {k: v for f in files for k, v in _dict(_settings(f), "compaction").items()}
    if c.get("enabled") is False:
        return None, "compaction is off (compaction.enabled: false)"
    if not window:
        return None, "no window for this model in pi's model list"
    r = c.get("reserveTokens")
    if isinstance(r, int):
        return window - r, f"compaction.reserveTokens {r // 1000}k"
    return window - PI_RESERVE, f"pi's default, {PI_RESERVE // 1000}k below the window"


def background_session(job, env) -> tuple | None:
    """(sessionId, pid) of the background session that has this job (a record's parkedJobId), else None: only one
    running "bg" record with that jobId, under its own pid. Claude Code's own fields, undocumented; agent-graph's
    adapters/claude.py reads them the same way."""
    if not isinstance(job, str) or not JOB_ID.fullmatch(job):
        return None
    found = [(f, r) for f in claude_glob(env.home, "sessions", "*.json")
             if (r := read_object(f)).get("kind") == "bg" and r.get("jobId") == job]
    if len(found) != 1:
        return None
    f, r = found[0]
    pid, sid = r.get("pid"), r.get("sessionId")
    good = type(pid) is int and os.path.basename(f) == f"{pid}.json" and valid_session_id(sid)
    return (sid, pid) if good and any(p.pid == pid for p in env.procs(pid)) else None


def claude_owner(pid, env) -> tuple:
    """(session id, the pid it belongs to) the Claude Code under this pid shows: the background session it's parked on,
    else its own (~/.claude/sessions/<pid>.json); (None, None) without one."""
    root = os.path.join(claude_dir(env.home), "sessions")
    for p in env.procs(int(pid)):
        f = os.path.join(root, f"{p.pid}.json")
        if os.path.isfile(f):
            own = read_object(f)
            if valid_session_id(own.get("sessionId")) and own.get("pid", p.pid) == p.pid:
                return background_session(own.get("parkedJobId"), env) or (own["sessionId"], p.pid)
            break
    return None, None


def claude_locate(req: dict, env) -> dict:
    """The Claude Code session this pane shows, with the pid it belongs to (side's adapter has no owner)."""
    sid, owner = claude_owner(req["pid"], env) if req.get("pid") else (None, None)
    if not isinstance(sid, str):
        return {"error": {"code": "not-found", "message": "no ~/.claude/sessions/<pid>.json under this pane"}}
    path = claude_file(env.home, sid)
    if not path:
        return {"error": {"code": "not-found", "message": "this Claude session has no conversation yet"}}
    return {"session": {"harness": "claude", "file": path}, "confidence": "exact", "owner": owner}


def agent_environ(pid, env) -> dict:
    """{ENV_KEY: value} when the agent's own process environment sets it (`ps eww`, as agent-graph reads it), else {}.
    Nothing else of that environment is kept."""
    if not pid or env.native_windows:
        return {}
    code, out = env.run(["ps", "eww", "-o", "command=", "-p", str(pid)])
    m = code == 0 and re.search(rf"(?:^|\s){ENV_KEY}=(\S+)", out)
    return {ENV_KEY: m.group(1)} if m else {}


def session_file(h: str, req: dict, env) -> tuple:
    """(the pane's session file, the pid it belongs to or None, None), or (None, None, why) when it isn't found exactly."""
    found = codex_locate(req, env) if h == "codex" else claude_locate(req, env) if h == "claude" else \
        side.handle("locate", {"harness": h, "pid": req.get("pid"), "cwd": req.get("cwd")}, env)
    err = found.get("error")
    if err:
        return None, None, "couldn't look up its session" if err.get("code") == "internal" else err.get("message")
    if found.get("confidence") != "exact":
        return None, None, "its session isn't certain (newest in folder): pi names it only when started with --session"  # a guess is always the folder's newest
    return found["session"].get("file"), found.get("owner"), None


def claude_file(home: str, sid):
    if not valid_session_id(sid):
        return None
    return next(iter(claude_glob(home, "projects", "*", f"{sid}.jsonl")), None)


def read(req: dict, env) -> dict:
    h = req.get("harness")
    if h not in KEYS:
        return {"harness": h, "error": "not read for this agent"}
    try:
        path, owner, err = session_file(h, req, env)
    except (OSError, TypeError, ValueError):
        return {"harness": h, "error": "couldn't read its session"}
    if err:
        return {"harness": h, "error": err}
    return numbers(req, path, env, agent_environ(owner, env))


def model_names(home: str, h: str, model) -> tuple:
    """(full id, short name) of the model a record names: Claude Code's name from its catalog; omp's and pi's
    [provider, id] as provider/id and the id's last part; Codex's id as both."""
    if h in ("claude", "codex"):
        full = model if isinstance(model, str) else None
        return full, (claude_name(home, full) if h == "claude" else None) or full
    provider, mid = (model or [None, None])[:2]
    name = mid.rsplit("/", 1)[-1] if isinstance(mid, str) else None
    return name and (f"{provider}/{mid}" if isinstance(provider, str) else mid), name


def numbers(req: dict, path, env, environ=None) -> dict:
    """The context in session file `path` of the agent req names ({harness, cwd}, as read's); environ is that agent's
    own (agent_environ's)."""
    h = req.get("harness")
    try:
        if h == "codex":
            (used, model, window), effort = codex_scan(path), None
        else:
            (used, model, effort), window = scan(path, h), None
    except (OSError, TypeError, ValueError):
        return {"harness": h, "error": "couldn't read its session"}
    if not isinstance(used, int):
        return {"harness": h, "error": f"no usage in the last {LIMIT >> 20} MB of its session"}
    cwd = req.get("cwd") if isinstance(req.get("cwd"), str) else None
    full, name = model_names(env.home, h, model)
    set_by = None
    if h == "claude":
        window = claude_window(env.home, model)
        auto, set_by = claude_setting(env.home, cwd, model, environ or {})
        point, why = claude_point(auto, used, window)
    if h == "codex":
        window = window or codex_window(env.home, model)
        point, why = codex_point(env.home, cwd, window)
    if h == "omp":
        window = omp_window(env.home, *model[:2]) if model else None
        key, value, set_by = omp_setting(env.home, cwd)
        point, why = omp_point(window, key, value)
        set_by = "omp's default" if why.startswith("omp's default") else set_by  # thresholdTokens past the window
    if h == "pi":
        window = pi_window(pi_models(), *model[:2]) if model else None
        point, why = pi_point(env.home, cwd, window)
    return {"harness": h, "model": full, "name": name, "effort": effort, "used": used, "point": point,
            "window": window, "estimate": h == "claude", "source": why, "set_by": set_by}


GIVEN_ROOTS = {"omp": (".omp", "agent"), "pi": (".pi", "agent"), "codex": (".codex", "sessions")}  # where a session path agent-graph names must be


def given_file(h, session, home: str):
    """A session as agent-graph's scan names it -> its file: Claude Code's by its id; omp's, pi's and Codex's by their
    path, only under ~/.omp/agent, ~/.pi/agent and ~/.codex/sessions. None for anything else."""
    if not isinstance(session, str):
        return None
    if h == "claude":
        return claude_file(home, session)
    if h not in GIVEN_ROOTS:
        return None
    root = os.path.realpath(os.path.join(home, *GIVEN_ROOTS[h])) + os.sep
    return session if session.endswith(".jsonl") and os.path.realpath(session).startswith(root) and os.path.isfile(session) else None


def listed_environ(r: dict, env) -> dict:
    """A listed Claude Code agent's own environment (agent_environ's), when its pid's Claude Code shows the session the
    list read."""
    if r.get("harness") != "claude" or not str(r.get("pid") or "").isdigit():
        return {}
    sid, owner = claude_owner(r["pid"], env)
    return agent_environ(owner, env) if sid == r.get("session") else {}


def batch(reqs, env) -> dict:
    """The Agents list's (agent-graph): [{address, harness, session, cwd, pid}] -> {address: read's answer}, by the
    session its scan found; nothing for an agent whose session isn't a file here, and one agent's failure is that
    agent's error."""
    out = {}
    for r in reqs:
        if not (path := given_file(r.get("harness"), r.get("session"), env.home)):
            continue
        try:
            out[r["address"]] = numbers(r, path, env, listed_environ(r, env))
        except Exception as e:  # noqa: BLE001 (a bad file is that agent's error, never the list's)
            out[r["address"]] = {"harness": r["harness"], "error": f"couldn't read its session ({type(e).__name__})"}
    return out


if __name__ == "__main__":
    if "--sessions" in sys.argv:
        print(json.dumps(batch(json.loads(sys.argv[sys.argv.index("--sessions") + 1]), side.real_env())))
    else:
        print(json.dumps(read(json.loads(sys.argv[sys.argv.index("--json") + 1]), side.real_env())))
