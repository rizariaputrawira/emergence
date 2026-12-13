"""Claude Code: its sessions and Task/Agent sub-agents, what its transcript lines mean, and what they cost (list
prices: its transcripts hold tokens, not money)."""
from __future__ import annotations  # stock macOS python3 is 3.9: `str | None` must not evaluate at import

import glob
import json
import os
import re
import sys
from functools import partial

from transcripts import (
    output_at, output_tail, RECENT, RUN_LABEL, STALE, _abs, bash_target, Dirty, edited, Env, error, first_line, Harness, load, metrics, mtime_ms, _parts,
    _pend, PENDING, read, subagent, _text,
)

CLAUDE_EDITS = ("Edit", "MultiEdit", "Write", "NotebookEdit")
TASK_ID = re.compile(r"^[A-Za-z0-9]{1,32}$")  # Claude Code's background task ids ("bf9bt0la5")
BACKGROUND = 200  # background calls remembered per log, the newest
UNNAMED = 10 * 60_000  # a shell no transcript line names counts once it's this old (a foreground call times out sooner)

# Claude API list prices, $ per million tokens: (input, output, cache-read multiplier of input). Cache writes are
# input x1.25 (5 min) or x2 (1 h); "fast" speed doubles everything. From the Claude API reference, 2026-11-03. This is
# what Claude Code itself computes (its cost-state totalCostUSD), even on a subscription. Bedrock, Vertex and
# negotiated prices differ. A model not listed gets no price, never a guess.
PRICES = {
    "claude-fable-5-2": (8, 40, 0.025), "claude-fable-5-1": (10, 50, 0.025), "claude-fable-5": (10, 50, 0.1),
    "claude-mythos-5-2": (8, 40, 0.025), "claude-mythos-5-1": (10, 50, 0.025),
    "claude-opus-5-5": (4, 20, 0.05), "claude-opus-5": (5, 25, 0.1),
    "claude-opus-4-8": (5, 25, 0.1), "claude-opus-4-7": (5, 25, 0.1), "claude-opus-4-6": (5, 25, 0.1),
    "claude-sonnet-5-5": (2, 10, 0.05), "claude-sonnet-5": (2, 10, 0.1), "claude-sonnet-4-6": (3, 15, 0.1),
    "claude-haiku-5-5": (0.10, 0.50, 0.1), "claude-haiku-4-5": (1, 5, 0.1),
}


def price(model) -> tuple | None:
    """The longest listed prefix that ends at a boundary: "claude-fable-5-20261101" is fable-5 dated, not fable-5-2."""
    if not isinstance(model, str):
        return None
    hits = [k for k in PRICES if model == k or (model.startswith(k) and model[len(k)] in "-@[")]
    return PRICES[max(hits, key=len)] if hits else None


def claude_cost(model, u: dict) -> float | None:
    """One assistant message's USD at list prices, from its usage."""
    p = price(model)
    if not p:
        return None
    n = lambda k, d=u: d.get(k) if isinstance(d.get(k), (int, float)) else 0
    i, o, read = p
    cc = u.get("cache_creation") if isinstance(u.get("cache_creation"), dict) else None
    write = n("ephemeral_5m_input_tokens", cc) * 1.25 + n("ephemeral_1h_input_tokens", cc) * 2 if cc \
        else n("cache_creation_input_tokens") * 1.25
    usd = (n("input_tokens") * i + n("output_tokens") * o + write * i + n("cache_read_input_tokens") * i * read) / 1e6
    return usd * 2 if u.get("speed") == "fast" else usd


def claude_tokens(u: dict) -> int:
    return sum(u.get(k) for k in ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")
               if isinstance(u.get(k), int))


def claude_label(name: str, inp: dict) -> str:
    """What a Claude tool call is doing, for people: a Bash call's own description, else the tool and file."""
    base = os.path.basename(str(inp.get("file_path") or inp.get("notebook_path") or ""))
    if name == "Bash":
        return first_line(inp.get("description")) or RUN_LABEL
    if name in ("Edit", "MultiEdit", "NotebookEdit", "Write", "Read") and base:
        return f"{'Write' if name == 'Write' else 'Read' if name == 'Read' else 'Edit'} {base}"
    if name in ("Grep", "Glob"):
        return "Search"
    if name in ("Task", "Agent"):
        return "Starting a sub-agent"
    if name.startswith("Web"):
        return "Reading the web"
    return name.split("__")[-1]


def count_claude(o: dict, st: dict) -> None:
    """An assistant record's usage and calls into the log's totals. Claude writes a message once per content block,
    each with the message's usage (the last one wins), and may repeat it far down the log: messages count once by id,
    calls by their own id."""
    m, n = o["message"], st["n"]
    if m.get("model") == "<synthetic>" or not m.get("id"):
        return
    u = m.get("usage") if isinstance(m.get("usage"), dict) else {}
    # The advisor's requests ride in the message's usage.iterations, each with its own model.
    parts = [(m.get("model"), u)] + [(x.get("model"), x) for x in u.get("iterations") or ()
                                     if isinstance(x, dict) and x.get("type") == "advisor_message"]
    costs = [claude_cost(model, x) for model, x in parts]
    now = [sum(claude_tokens(x) for _, x in parts), None if None in costs else sum(costs)]
    was = n["msgs"].get(m["id"])
    for (tok, usd), sign in ((was, -1), (now, 1)) if was else ((now, 1),):
        n["tokens"] += sign * tok
        if usd is None:
            n["unpriced"] += sign
        else:
            n["cost"] += sign * usd
            n["priced"] += sign
    n["msgs"][m["id"]] = now
    for p in _parts(o):
        if p.get("type") == "tool_use" and p.get("id") and p["id"] not in n["calls"]:
            n["calls"][p["id"]] = 1
            n["tools"] += 1


def parse_claude(o: dict, st: dict, at: int, own: str | None = None) -> None:
    """One Claude transcript line into the log's state: edits (Edit/Write paths and the files a Bash command changed),
    calls still waiting for their result, and usage. own: an agent's own transcript counts only its session's records
    (a resume copies the earlier session's in)."""
    kind = o.get("type")
    if kind not in ("assistant", "user"):
        return
    if kind == "assistant" and isinstance(o.get("message"), dict) and (not own or o.get("sessionId") in (None, own)):
        count_claude(o, st)
    cwd = o.get("cwd") or st.get("cwd")
    st["cwd"] = cwd
    for p in _parts(o):
        if kind == "assistant" and p.get("type") == "tool_use":
            name, inp = str(p.get("name") or ""), p.get("input") if isinstance(p.get("input"), dict) else {}
            if name in CLAUDE_EDITS:
                path = _abs(inp.get("file_path") or inp.get("notebook_path"), cwd)
                if path:
                    st["edits"][path] = at
            _pend(st, p.get("id"), claude_label(name, inp))
            if name == "Bash" and not first_line(inp.get("description")):  # a shell's name if it goes to the background
                prog = bash_target(inp.get("command"))
                if prog and p.get("id"):
                    progs = st.setdefault("progs", {})
                    progs[p["id"]] = f"Run {prog}"
                    while len(progs) > PENDING:
                        progs.pop(next(iter(progs)))
        elif kind == "user" and p.get("type") == "tool_result":
            label = st["pending"].pop(p.get("tool_use_id"), None)
            _background(st, o, st.get("progs", {}).pop(p.get("tool_use_id"), None) or label)
    diff = o.get("toolUseResult", {}).get("bashEditDiff") if isinstance(o.get("toolUseResult"), dict) else None
    if isinstance(diff, dict):
        files = [f.get("filePath") for f in diff.get("files") or [] if isinstance(f, dict)]
        for f in files + list(diff.get("changedFiles") or []):
            path = _abs(f, cwd)
            if path:
                st["edits"][path] = at


def _background(st: dict, o: dict, label) -> None:
    """A call that went to the background (Claude Code's toolUseResult.backgroundTaskId, also when a foreground call ran
    past its time limit: timedOutAfterMs): its task id -> its label, for the session's open shells."""
    r = o.get("toolUseResult") if isinstance(o.get("toolUseResult"), dict) else {}
    task = r.get("backgroundTaskId")
    if not isinstance(task, str) or not TASK_ID.match(task):
        return
    bg = st.setdefault("bg", {})
    bg.pop(task, None)
    bg[task] = {"label": label or RUN_LABEL, "overran": bool(r.get("timedOutAfterMs"))}
    while len(bg) > BACKGROUND:
        bg.pop(next(iter(bg)))


def open_shells(live: list, named: dict, now: int) -> list:
    """The session's shells (Env.shells), each named by the transcript line that sent it to the background (named: task
    id -> {label, overran, by, byDone}). A shell no line names counts only once it's UNNAMED old: younger, it may be
    a foreground call still running."""
    out = []
    for s in live:
        n = named.get(s.task)
        if not n and now - s.started < UNNAMED:
            continue
        out.append({"id": s.task, "label": n["label"] if n else RUN_LABEL, "by": n["by"] if n else None,
                    "startedAt": s.started, "outputAt": output_at(s.out), "overran": bool(n and n["overran"]),
                    "byDone": bool(n and n["byDone"])})
    return out


def background_call(log: str, task: str) -> dict | None:
    """The Bash call's input that sent this task to the background, from its log, else None. Read a line at a time: some
    logs are hundreds of MB."""
    key, tid = task.encode(), None
    with open(log, "rb") as f:
        lines = [line for line in f if key in line and b"backgroundTaskId" in line]
    for line in lines:
            try:
                o = json.loads(line)
            except ValueError:
                continue
            r = o.get("toolUseResult") if isinstance(o, dict) else None
            if isinstance(r, dict) and r.get("backgroundTaskId") == task:
                tid = next((p.get("tool_use_id") for p in _parts(o) if p.get("type") == "tool_result"), None)
    if not isinstance(tid, str) or not tid:
        return None
    with open(log, "rb") as f:
        for line in f:
            if tid.encode() not in line or b'"tool_use"' not in line:
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            for p in _parts(o) if isinstance(o, dict) else []:
                if p.get("type") == "tool_use" and p.get("id") == tid and isinstance(p.get("input"), dict):
                    return p["input"]
    return None


def shell_detail(req: dict, env: Env, lines: int) -> dict:
    """One open shell, for its window: {id, command, by, startedAt, outputAt, output, more, bytes}. Only a shell open under
    its agent's session now (Env.shells) is read; its command comes from the line that started it (None when no
    transcript has it), and a refresh (command: false) leaves command and by out. Read on demand, printed, never cached."""
    task = req.get("task")
    if not isinstance(task, str) or not TASK_ID.match(task):
        return error("bad-request", "expected {pid, harness, top, task}")
    sid, pid = claude_session(req, env)
    if not sid or not pid:
        return error("no-session", "Its agent's session isn't running any more.")
    s = next((x for x in env.shells(pid) if x.task == task), None)
    if not s:
        return error("gone", "This shell has ended.")
    text, more, size = output_tail(s.out, lines)
    out = {"id": task, "startedAt": s.started, "outputAt": output_at(s.out), "output": text, "more": more, "bytes": size}
    if req.get("command") is False:  # a refresh: the window keeps its command (reading it means the transcripts)
        return out
    inp, by = None, None
    own = glob.glob(os.path.join(env.home, ".claude", "projects", "*", f"{sid}.jsonl"))[:1]
    subs = glob.glob(os.path.join(env.home, ".claude", "projects", "*", sid, "subagents", "agent-*.jsonl"))
    for log, sub in [(x, False) for x in own] + [(x, True) for x in subs]:
        try:
            inp = background_call(log, task)
        except OSError as ex:
            print(f"subagents: {log}: {type(ex).__name__}: {ex}", file=sys.stderr)
        if inp is not None:
            if sub:
                meta_f = log[:-6] + ".meta.json"
                meta = load(meta_f) if os.path.isfile(meta_f) else {}
                meta = meta if isinstance(meta, dict) else {}
                by = first_line(meta.get("description")) or first_line(meta.get("agentType")) or "Sub-agent"
            break
    cmd = inp.get("command") if inp else None
    return {**out, "command": cmd if isinstance(cmd, str) else None, "by": by}


def claude_events(o: dict) -> list:
    t, m = o.get("type"), o.get("message") if isinstance(o.get("message"), dict) else {}
    if t == "user":
        out = [("task", _text(m.get("content")))] if not o.get("isMeta") else []
        return out + [("result", p.get("tool_use_id"), not p.get("is_error"), p.get("content")) for p in _parts(o) if p.get("type") == "tool_result"]
    if t != "assistant":
        return []
    out = [("model", m.get("model"))] if m.get("model") not in (None, "<synthetic>") else []
    for p in _parts(o):
        inp = p.get("input") if isinstance(p.get("input"), dict) else {}
        if p.get("type") == "text" and isinstance(p.get("text"), str) and p["text"].strip():
            out.append(("say", p["text"]))
        elif p.get("type") == "tool_use" and p.get("name") == "SubagentHandback":
            out.append(("handback", inp.get("message") if isinstance(inp.get("message"), str) else None))
        elif p.get("type") == "tool_use":
            name = str(p.get("name") or "")
            out.append(("call", p.get("id"), name, inp, claude_label(name, inp), None))
    return out


def approved_key(env: Env, pid: int) -> bool:
    """Is this Claude Code billed to an API key? It uses ANTHROPIC_API_KEY from its environment only once the person
    approved it (~/.claude.json keeps the last 20 characters of approved keys). Only the answer leaves here: the key is
    never printed, logged, cached or returned, and anything unreadable means no (a subscription)."""
    try:
        m = re.search(r"(?:^|\s)ANTHROPIC_API_KEY=(\S+)", env.penv(pid) or "")
        if not m:
            return False
        with open(os.path.join(env.home, ".claude.json"), encoding="utf-8") as f:
            approved = (json.load(f).get("customApiKeyResponses") or {}).get("approved") or []
        return m.group(1)[-20:] in approved
    except Exception:  # noqa: BLE001: whatever went wrong, it must not carry the key out in a message
        return False


SESSION_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")  # a Claude session id: a path part, never a path
JOB_ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")  # a background job's (its form isn't documented): only ever compared


def cost_kind(a: dict, env: Env, pid) -> str:
    """How a Claude agent's cost is counted: from its process's key while it runs, else as the graph last saw it."""
    if pid:
        return "api" if approved_key(env, pid) else "estimate"
    return a.get("kind") if a.get("kind") in ("api", "estimate") else "estimate"


def background_session(job, env: Env) -> tuple | None:
    """(sessionId, pid) of the background session that has this job (a record's parkedJobId), else None. Its process
    may be outside the terminal's tree. These fields are Claude Code's own, undocumented and may be left behind: only
    one "bg" record may have that jobId, under its own pid, running now."""
    if not isinstance(job, str) or not JOB_ID.fullmatch(job):
        return None
    found = []
    for f in glob.glob(os.path.join(env.home, ".claude", "sessions", "*.json")):
        try:
            r = load(f) if os.path.isfile(f) else None
        except (OSError, ValueError, RecursionError) as ex:  # damaged, or just gone
            print(f"subagents: {f}: {type(ex).__name__}", file=sys.stderr)
            continue
        if isinstance(r, dict) and r.get("kind") == "bg" and r.get("jobId") == job:
            found.append((os.path.basename(f), r.get("pid"), r.get("sessionId")))
    if len(found) != 1:
        return None
    name, pid, sid = found[0]
    good = type(pid) is int and name == f"{pid}.json" and isinstance(sid, str) and SESSION_ID.fullmatch(sid)
    return (sid, pid) if good and any(p.pid == pid for p in env.procs(pid)) else None


def claude_session(a: dict, env: Env) -> tuple:
    """(sessionId, the pid it belongs to): the remembered session of an ended agent (pid None), else the one the Claude
    Code under a's foreground pid shows (a background session it's parked on, else its own), else (None, None)."""
    given = a.get("session")
    if isinstance(given, str) and SESSION_ID.match(given):  # anything else (a path) is ignored
        return given, None
    if not a.get("pid"):
        return None, None
    for p in env.procs(int(a["pid"])):
        f = os.path.join(env.home, ".claude", "sessions", f"{p.pid}.json")
        if os.path.isfile(f):
            own = load(f) or {}
            return background_session(own.get("parkedJobId"), env) or (own.get("sessionId"), p.pid)
    return None, None


def scan(a: dict, env: Env, cache: dict, dirty: Dirty) -> dict:
    """A Claude Code agent: its pid's tree -> ~/.claude/sessions/<pid>.json -> sessionId (its background
    session's while it shows one: claude_session) -> the transcript beside
    ~/.claude/projects/*/<sessionId>/subagents/agent-<id>.jsonl (+ .meta.json)."""
    sid, pid = claude_session(a, env)
    out = {"edited": [], "subagents": [], "shells": [], **metrics(None, None)}
    if not sid:
        return out
    named = {}  # background task id -> what started it
    top, kind = a.get("top"), cost_kind(a, env, pid)
    out["session"] = sid  # remembered by the graph, to read it after the agent ends
    for log in glob.glob(os.path.join(env.home, ".claude", "projects", "*", f"{sid}.jsonl"))[:1]:
        st = read(log, cache, partial(parse_claude, own=sid), mtime_ms(log), tail=True)
        out = {**out, "edited": edited(st, top, dirty, env.now - RECENT), **metrics(st, kind)}
        named.update({t: {**v, "by": None, "byDone": False} for t, v in st.get("bg", {}).items()})
    for log in glob.glob(os.path.join(env.home, ".claude", "projects", "*", sid, "subagents", "agent-*.jsonl")):
        try:
            meta_f = log[:-6] + ".meta.json"
            meta = load(meta_f) if os.path.isfile(meta_f) else {}
            meta = meta if isinstance(meta, dict) else {}
            mt = mtime_ms(log)
            running = not meta.get("finished") and env.now - mt < STALE
            st = read(log, cache, parse_claude, mt, final=bool(meta.get("finished")))
            title = first_line(meta.get("description")) or first_line(meta.get("agentType")) or "Sub-agent"
            wt = meta.get("worktreePath") if isinstance(meta.get("worktreePath"), str) else None
            out["subagents"].append(subagent(os.path.basename(log)[6:-6], title, st, running, wt, top, mt, dirty, kind))
            named.update({t: {**v, "by": title, "byDone": bool(meta.get("finished"))} for t, v in st.get("bg", {}).items()})
        except (OSError, ValueError, AttributeError, TypeError) as ex:
            print(f"subagents: {log}: {type(ex).__name__}: {ex}", file=sys.stderr)
    try:  # the shells are extra: a ps or lsof that fails never costs the agent its sub-agents
        live = env.shells(pid) if pid else []
    except Exception as ex:
        print(f"subagents: shells of {pid}: {type(ex).__name__}: {ex}", file=sys.stderr)
        live = []
    out["shells"] = open_shells(live, named, env.now)
    return out


def locate(req: dict, sid: str, env: Env) -> dict:
    if "/" in sid:
        return error("bad-request", "expected a Claude sub-agent id")
    session, pid = claude_session(req, env)
    if not session:
        return error("no-session", "Its agent's session isn't running any more.")
    logs = glob.glob(os.path.join(env.home, ".claude", "projects", "*", session, "subagents", f"agent-{sid}.jsonl"))
    meta_f = logs[0][:-6] + ".meta.json" if logs else ""
    meta = load(meta_f) if meta_f and os.path.isfile(meta_f) else {}
    return {"log": logs[0] if logs else None, "kind": cost_kind(req, env, pid), "meta": meta if isinstance(meta, dict) else {}}


KINDS = {"read": "read", "edit": "edit", "multiedit": "edit", "write": "edit", "notebookedit": "edit", "bash": "run",
         "grep": "search", "glob": "search", "ls": "search", "task": "agent", "agent": "agent"}
HARNESS = Harness(scan, locate, parse_claude, claude_events, "Its transcript is gone: Claude Code keeps them about 30 days.", KINDS,
                  shell_detail)
