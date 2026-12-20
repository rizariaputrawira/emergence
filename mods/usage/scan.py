#!/usr/bin/env python3
"""Scan local coding-agent session data (omp, Claude Code, Codex, OpenCode, pi)
and print one JSON document of per-session usage records to stdout.

Only counters, model ids, timestamps, repo paths and folder names leave this script: never
prompt text or titles. For `git commit` and `gh pr create` calls only, the command's
message and the call's output are read, and the commit's subject, SHA, branch, folder
and PR links are kept. Local `git log` runs in the folders agents committed in, to pin SHAs.
Parsed records are cached per source file so warm runs only re-read files that changed, and records whose
source file disappeared (Claude prunes history after ~30 days) stay cached.
"""
import argparse
import json
import ntpath
import os
import posixpath
import re
import shutil
import sqlite3
import subprocess
import sys
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import datetime
from urllib.parse import unquote

from claude_runtime import claude_dir
from commits import Log, commit_calls
from pin import carry, pin_cache
import repos as repo_memory

CACHE_VERSION = 9  # 5: skills per session; 6: commits from the transcript; 7: not mentions of one; 8: commit logs;
# 9: Codex code mode's commands, failures and commits
EFFORTS = {"off", "minimal", "low", "medium", "high", "xhigh", "max"}
# Envelope timestamp. JSON escapes quotes inside strings, so this only matches structural keys.
TS = re.compile(rb'"timestamp":"(\d{4}-[^"]+)"')
# A session's commits are the `git commit` calls its agent ran (see commits.py): read from the transcript, so they
# survive a removed worktree and never include another session's work.
TOOL_CATS = {
    **dict.fromkeys(("edit", "write", "multiedit", "notebookedit", "apply_patch", "patch", "ast_edit",
                     "create_file", "replace_file_content", "multi_replace_file_content",
                     "write_to_file", "edit_file", "write_file"), "edit"),
    **dict.fromkeys(("read", "grep", "glob", "find", "ls", "list", "search", "lsp", "view",
                     "view_file", "read_file", "list_dir", "grep_search", "find_by_name",
                     "view_file_outline", "view_code_item"), "read"),
    **dict.fromkeys(("bash", "shell", "exec_command", "local_shell", "eval", "python", "run", "terminal",
                     "debug", "run_command"), "bash"),
    **dict.fromkeys(("webfetch", "websearch", "web_search", "fetch", "browser",
                     "search_web", "read_url_content"), "web"),
    **dict.fromkeys(("task", "agent", "subagent", "invoke_subagent", "define_subagent",
                     "manage_subagents", "send_message", "run_workflow"), "agent"),
}
TOOL_PREFIXES = (("str_replace", "edit"), ("web_", "web"), ("spawn", "agent"), ("dispatch", "agent"))


def norm_effort(v):
    v = str(v or "").lower()
    v = {"none": "off", "x-high": "xhigh"}.get(v, v)
    return v if v in EFFORTS else None


def ms(s):
    """Epoch ms of an ISO timestamp, 0 when absent or unreadable."""
    try:
        return iso_ms(s)
    except (TypeError, ValueError, AttributeError):
        return 0


def iso_ms(s):
    if isinstance(s, bytes):
        s = s.decode()
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)


def tool_cat(name):
    n = str(name or "").lower()
    return TOOL_CATS.get(n) or next((c for p, c in TOOL_PREFIXES if n.startswith(p)), "other")


# A skill is used when Claude calls its Skill tool, or another harness's agent reads the skill's SKILL.md. A skill
# named in a prompt's listing, searched for (glob) or written isn't a use. A plugin prefix is dropped.
SKILL_FILE = re.compile(r"/skills/([^/\s\"']+)/SKILL\.md$")
READ_TOOLS = {"read", "view", "read_file", "view_file"}


def skill_name(name):
    n = str(name or "").split(":")[-1].strip()
    return n or None


def skill_read(tool, path):
    """The skill a read tool call opens (its SKILL.md), else None."""
    m = SKILL_FILE.search(str(path or "")) if str(tool or "").lower() in READ_TOOLS else None
    return m and skill_name(m.group(1))


def text_of(content):
    """The text of a tool result's content: a string, or a list of {"text"} blocks."""
    if isinstance(content, list):
        return "\n".join(str(c.get("text") or "") for c in content if isinstance(c, dict))
    return str(content or "")


def add_skill(r, name):
    if name:
        r["skills"][name] = r["skills"].get(name, 0) + 1


def git_commits(cmd):
    """How many `git commit`s a shell command runs (a Codex command comes as an argv list)."""
    return len(commit_calls(cmd, None))


def blank(h, sid, sub):
    return {"h": h, "id": sid, "start": None, "end": None, "cwd": None, "sub": sub,
            "models": {}, "effort": None, "tok": 0, "tin": 0, "tout": 0, "tcr": 0, "tcw": 0,
            "cost": 0.0, "req": 0, "tools": 0, "toolErr": 0,
            "tc": dict.fromkeys(("edit", "read", "bash", "web", "agent", "other"), 0),
            "aborts": 0, "apiErr": 0, "compactions": 0, "skills": {}, "commits": 0,
            "commitLog": [], "prs": [], "logComplete": True}


def add_tool(r, name):
    r["tools"] += 1
    r["tc"][tool_cat(name)] += 1


def add_usage(r, model, tin, tout, tcr, tcw, cost=0):
    tin, tout, tcr, tcw = tin or 0, tout or 0, tcr or 0, tcw or 0
    t = tin + tout + tcr + tcw
    r["tin"] += tin
    r["tout"] += tout
    r["tcr"] += tcr
    r["tcw"] += tcw
    r["tok"] += t
    r["cost"] += cost or 0
    if model and t:
        r["models"][model] = r["models"].get(model, 0) + t


def finish(r, efforts):
    r["effort"] = efforts.most_common(1)[0][0] if efforts else None
    r["cost"] = round(r["cost"], 6) or None  # 0 = nothing recorded (e.g. subscription auth)
    return r


def span(r, lo, hi):
    if lo:
        r["start"], r["end"] = iso_ms(lo), iso_ms(hi)


# ---------- omp / pi ----------

def parse_pi(path, h, sub):
    """omp and pi share the pi session format; pi just records fewer fields."""
    r = blank(h, os.path.basename(path)[:-6], sub)
    eff, level, lo, hi, log = Counter(), None, None, None, Log()
    with open(path, "rb") as f:
        for line in f:
            m = TS.search(line, 0, 400)
            if m:
                ts = m.group(1)
                lo = ts if lo is None or ts < lo else lo
                hi = ts if hi is None or ts > hi else hi
            head = line[:400]
            try:
                if line.startswith(b'{"type":"message"'):
                    if b'"role":"assistant"' in head:
                        o = json.loads(line)
                        msg = o.get("message") or {}
                        u = msg.get("usage") or {}
                        add_usage(r, msg.get("model"), u.get("input"), u.get("output"),
                                  u.get("cacheRead"), u.get("cacheWrite"), (u.get("cost") or {}).get("total"))
                        r["req"] += 1
                        stop = msg.get("stopReason")
                        r["aborts"] += stop == "aborted"
                        r["apiErr"] += stop == "error"
                        e = norm_effort(((msg.get("requestControls") or {}).get("effort") or {}).get("topLevel")) or level
                        if e:
                            eff[e] += 1
                        for c in msg.get("content") or ():
                            if isinstance(c, dict) and c.get("type") == "toolCall":
                                add_tool(r, c.get("name"))
                                args = c.get("arguments") if isinstance(c.get("arguments"), dict) else {}
                                add_skill(r, skill_read(c.get("name"), args.get("path") or args.get("file_path")))
                                r["commits"] += git_commits(args.get("command"))
                                log.call(c.get("id"), args.get("command"), args.get("cwd") or r["cwd"], ms(o.get("timestamp")))
                    elif b'"role":"toolResult"' in head:
                        # isError sits after content/details, near the end of the line
                        r["toolErr"] += b'"isError":true' in line[-300:]
                        if log.waits(line):
                            msg = json.loads(line).get("message") or {}
                            log.result(msg.get("toolCallId"), text_of(msg.get("content")), msg.get("isError"))
                elif b'"type":"session"' in head[:40]:
                    o = json.loads(line)
                    r["id"] = o.get("id") or r["id"]
                    r["cwd"] = o.get("cwd")
                elif b'"type":"thinking_level_change"' in head[:60]:
                    level = norm_effort(json.loads(line).get("thinkingLevel"))
                elif b'"type":"compaction"' in head[:40]:
                    r["compactions"] += 1
                elif b'"type":"model_usage"' in head[:40]:  # side requests (titles, probes): spend, not turns
                    o = json.loads(line)
                    u = o.get("usage") or {}
                    add_usage(r, o.get("model"), u.get("input"), u.get("output"),
                              u.get("cacheRead"), u.get("cacheWrite"), (u.get("cost") or {}).get("total"))
            except ValueError:
                continue
    log.into(r)
    span(r, lo, hi)
    return [finish(r, eff)]


# ---------- Claude Code ----------

CLAUDE_KEYS = (b'"type":"assistant"', b'"is_error":true', b'"interrupted":true',
               b'"text":"[Request interrupted by user', b'"subtype":"api_error"',
               b'"subtype":"compact_boundary"', b'"type":"cost-state"')
INTERRUPT = "[Request interrupted by user"  # fixed marker Claude writes on Esc; not user prose


def parse_claude(path, sub):
    sid = os.path.basename(path)[:-6]
    r = blank("claude", sid, sub)
    msgs, tools, skills, commits, cost, lo, hi, log = {}, {}, {}, {}, None, None, None, Log()
    # resuming copies earlier records (keeping their old sessionId) into the new session file;
    # those belong to the original session, so a top-level file only counts its own records
    own = None if sub else f'"sessionId":"{sid}"'.encode()
    with open(path, "rb") as f:
        for line in f:
            if own and own not in line and b'"sessionId":"' in line:
                continue
            m = TS.search(line)
            if m:
                ts = m.group(1)
                lo = ts if lo is None or ts < lo else lo
                hi = ts if hi is None or ts > hi else hi
            if not any(k in line for k in CLAUDE_KEYS) and not (b'"tool_result"' in line and log.waits(line)):
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            t = o.get("type")
            if t == "assistant":
                r["cwd"] = r["cwd"] or o.get("cwd")
                msg = o.get("message") or {}
                # streamed responses repeat one message id across records; last usage wins
                msgs[msg.get("id") or o.get("uuid")] = (msg.get("model"), msg.get("usage") or {},
                                                        o.get("perTurnEffort") or o.get("effort"))
                for c in msg.get("content") or ():
                    if isinstance(c, dict) and c.get("type") == "tool_use":
                        tools[c.get("id")] = c.get("name")
                        if c.get("name") == "Skill":  # keyed by call id: a streamed repeat counts once
                            skills[c.get("id")] = skill_name((c.get("input") or {}).get("skill"))
                        commits[c.get("id")] = git_commits((c.get("input") or {}).get("command"))
                        log.call(c.get("id"), (c.get("input") or {}).get("command"), o.get("cwd"), ms(o.get("timestamp")))
            elif t == "user":
                content = (o.get("message") or {}).get("content")
                content = content if isinstance(content, list) else ()
                r["toolErr"] += sum(1 for c in content if isinstance(c, dict)
                                    and c.get("type") == "tool_result" and c.get("is_error") is True)
                tur = o.get("toolUseResult")
                for c in content:
                    if isinstance(c, dict) and c.get("type") == "tool_result":
                        log.result(c.get("tool_use_id"), text_of(c.get("content")), c.get("is_error") is True,
                                   tur.get("gitOperation") if isinstance(tur, dict) else None)
                r["aborts"] += (isinstance(tur, dict) and tur.get("interrupted") is True) or any(
                    isinstance(c, dict) and c.get("type") == "text" and str(c.get("text")).startswith(INTERRUPT)
                    for c in content)
            elif t == "system":
                r["apiErr"] += o.get("subtype") == "api_error"
                r["compactions"] += o.get("subtype") == "compact_boundary"
            elif t == "cost-state":
                cost = o.get("totalCostUSD")
    eff = Counter()
    for model, u, e in msgs.values():
        add_usage(r, model, u.get("input_tokens"), u.get("output_tokens"),
                  u.get("cache_read_input_tokens"), u.get("cache_creation_input_tokens"))
        e = norm_effort(e)
        if e:
            eff[e] += 1
    for name in tools.values():
        add_tool(r, name)
    for name in skills.values():
        add_skill(r, name)
    r["req"], r["cost"], r["commits"] = len(msgs), cost or 0, sum(commits.values())
    log.into(r)
    span(r, lo, hi)
    return [finish(r, eff)]


# ---------- Codex ----------

CODEX_KEYS = (b'"type":"token_count"', b'"type":"function_call"', b'"type":"custom_tool_call"',
              b'"type":"local_shell_call"', b'"type":"web_search_call"', b'"type":"turn_aborted"',
              b'"type":"compacted"', b'"type":"item_completed"')
CODEX_WRAPPER = "exec"  # Codex 0.172+ code mode: one call runs a script of tool calls; its item_completed records say what ran
CODEX_SHELL = {"shell", "exec_command", "local_shell", "apply_patch"}  # without code mode, these calls are the commands themselves
CODEX_EXIT = re.compile(r"(?:exit code:?|exited with code) (-?\d+)", re.I)
CODEX_TOOLS = ("function_call", "custom_tool_call", "local_shell_call", "web_search_call")


def rollout_lines(path):
    if path.endswith(".zst"):
        if not shutil.which("zstd"):
            return None
        p = subprocess.run(["zstd", "-dcq", path], capture_output=True)
        return p.stdout.splitlines() if p.returncode == 0 else None  # corrupt: fall back to the db row
    with open(path, "rb") as f:
        return f.read().splitlines()


def codex_output(out):
    """(text, failed) of a function_call_output: plain text, or JSON {"output", "metadata": {"exit_code"}}."""
    code = None
    if isinstance(out, str) and out.startswith("{"):
        try:
            o = json.loads(out)
            out, code = o.get("output"), (o.get("metadata") or {}).get("exit_code")
        except (ValueError, AttributeError):
            pass
    text = text_of(out)
    m = CODEX_EXIT.search(text) if code is None else None  # the exit code, when given, beats the text
    return text, bool(code) or (m is not None and m.group(1) != "0")


def codex_record(row, path):
    tid, start, end, source, model, effort, tokens, cwd = row
    sub = "subagent" in (source or "")
    r = blank("codex", tid, sub)
    r.update(start=int(start), end=int(end), cwd=cwd, tok=tokens or 0,
             tin=None, tout=None, tcr=None, tcw=None, cost=None, effort=norm_effort(effort), commits=None)
    if model and tokens:
        r["models"] = {model: tokens}
    lines = rollout_lines(path) if path and os.path.exists(path) else None
    if lines is None:
        r["logComplete"] = False  # no rollout, so no results to read
        return [r]
    usage, r["commits"], log, items, shell = None, 0, Log(), 0, []
    for line in lines:
        if not any(k in line for k in CODEX_KEYS) and not log.waits(line):
            continue
        try:
            o = json.loads(line)
        except ValueError:
            continue
        p = o.get("payload") if isinstance(o.get("payload"), dict) else {}
        pt = p.get("type") if o.get("type") in ("event_msg", "response_item") else o.get("type")
        if pt == "token_count" and p.get("info"):
            u = p["info"].get("total_token_usage")
            if u and u != usage:  # token_count repeats between requests; a change = one request
                r["req"] += 1
                usage = u
        elif pt == "item_completed" and isinstance(p.get("item"), dict):
            items += codex_item(r, None if shell else log, p["item"], cwd, ms(o.get("timestamp")))
        elif pt in CODEX_TOOLS:
            name = p.get("name") or pt[:-5]  # local_shell_call -> local_shell, web_search_call -> web_search
            if name == CODEX_WRAPPER and pt == "custom_tool_call":
                continue
            if name in CODEX_SHELL:
                shell.append(name)  # counted at the end, unless item records counted the commands already
            else:
                add_tool(r, name)
            try:
                args = json.loads(p.get("arguments") or "{}")
            except (TypeError, ValueError):
                args = {}
            args = args if isinstance(args, dict) else {}
            add_skill(r, skill_read(p.get("name"), args.get("path") or args.get("file_path")))
            cmd = args.get("command") or args.get("cmd") or (p.get("action") or {}).get("command")
            r["commits"] += git_commits(cmd)
            log.call(p.get("call_id"), cmd, args.get("workdir") or cwd, ms(o.get("timestamp")))
        elif pt == "function_call_output":
            log.result(p.get("call_id"), *codex_output(p.get("output")))
        elif pt == "turn_aborted":
            r["aborts"] += 1
        elif pt == "compacted":
            r["compactions"] += 1
    for name in shell if not items else []:
        add_tool(r, name)
    log.into(r)
    if usage:
        cached, cw = usage.get("cached_input_tokens") or 0, usage.get("cache_write_input_tokens") or 0
        r.update(tin=max((usage.get("input_tokens") or 0) - cached - cw, 0), tout=usage.get("output_tokens") or 0,
                 tcr=cached, tcw=cw)
        r["tok"] = r["tin"] + r["tout"] + r["tcr"] + r["tcw"]
        if model:
            r["models"] = {model: r["tok"]}
    return [r]


def codex_item(r, log, it, cwd, t):
    """One item_completed record: a command (its exit code, and its commits), a file change, an MCP call or a web
    search counts as a tool call. 1 when it was a command or a file change (the work the calls' records then leave
    out), else 0. log None: the commands' own calls were read already (no code mode), so their commits were too."""
    ty, cid = it.get("type"), it.get("id") if isinstance(it.get("id"), str) else None
    if ty == "CommandExecution":
        add_tool(r, "exec_command")
        code = it.get("exit_code")
        r["toolErr"] += isinstance(code, int) and code != 0
        where = it.get("cwd") if isinstance(it.get("cwd"), str) else None
        where = where[len("file://"):] if where and where.startswith("file://") else where or cwd
        if log is not None:
            r["commits"] += git_commits(it.get("command"))
            log.call(cid, it.get("command"), where, t)
            log.result(cid, it.get("aggregated_output") if isinstance(it.get("aggregated_output"), str) else "",
                       isinstance(code, int) and code != 0)
        return 1
    if ty == "FileChange":
        add_tool(r, "apply_patch")
        r["toolErr"] += it.get("status") == "failed"
        return 1
    if ty in ("McpToolCall", "WebSearch"):
        add_tool(r, "web_search" if ty == "WebSearch" else str(it.get("tool") or "mcp"))
    return 0


def scan_codex(home, cache, seen):
    db = os.path.join(home, ".codex", "state_5.sqlite")
    if not os.path.exists(db):
        return
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        rows = con.execute("select id, rollout_path, created_at*1000, updated_at*1000, source, model,"
                           " reasoning_effort, tokens_used, cwd from threads").fetchall()
    finally:
        con.close()
    has_zstd = bool(shutil.which("zstd"))  # installing zstd later re-parses compressed rollouts
    for tid, path, *rest in rows:
        row = (tid, *rest)
        if path and not os.path.exists(path) and os.path.exists(path + ".zst"):
            path += ".zst"  # Codex compresses old rollouts in place without updating the row
        # keyed per thread, so compressing a rollout replaces its entry instead of duplicating it;
        # the row changes with the thread, so it is part of the freshness stamp
        cached(cache, seen, f"{db}#{tid}",
               lambda: [stamp(path) if path and os.path.exists(path) else None, rest[1], rest[5], has_zstd],
               lambda: codex_record(row, path))


# ---------- OpenCode ----------

def parse_opencode(db):
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        sessions = con.execute("select id, parent_id, directory, time_created, time_updated from session").fetchall()
        msgs = con.execute(
            "select session_id, json_extract(data,'$.role'), json_extract(data,'$.modelID'),"
            " json_extract(data,'$.variant'), json_extract(data,'$.error.name'),"
            " json_extract(data,'$.tokens.input'), json_extract(data,'$.tokens.output'),"
            " json_extract(data,'$.tokens.reasoning'), json_extract(data,'$.tokens.cache.read'),"
            " json_extract(data,'$.tokens.cache.write'), json_extract(data,'$.cost') from message").fetchall()
        parts = con.execute(
            "select session_id, t, tool, count(*), sum(s='error') from"
            " (select session_id, json_extract(data,'$.type') t, json_extract(data,'$.tool') tool,"
            " json_extract(data,'$.state.status') s from part) where t in ('tool','compaction')"
            " group by session_id, t, tool").fetchall()
        reads = con.execute(
            "select session_id, json_extract(data,'$.tool'), json_extract(data,'$.state.input.filePath') from part"
            " where json_extract(data,'$.type') = 'tool' and data like '%SKILL.md%'").fetchall()
        shells = con.execute(
            "select session_id, id, json_extract(data,'$.state.input.command'), json_extract(data,'$.state.output'),"
            " json_extract(data,'$.state.status') = 'error' or coalesce(json_extract(data,'$.state.metadata.exit'), 0) != 0,"
            " json_extract(data,'$.state.time.start') from part"
            " where json_extract(data,'$.type') = 'tool' and (data like '%commit%' or data like '%pr%create%')").fetchall()
    finally:
        con.close()
    recs, effs = {}, {}
    for sid, parent, cwd, t0, t1 in sessions:
        r = recs[sid] = blank("opencode", sid, parent is not None)
        r.update(start=t0, end=t1, cwd=cwd, parent=parent)
        effs[sid] = Counter()
    for sid, role, model, variant, err, tin, tout, reason, tcr, tcw, cost in msgs:
        r = recs.get(sid)
        if r is None:
            continue
        e = norm_effort(variant)
        if e:
            effs[sid][e] += 1
        if role == "assistant":
            r["req"] += 1
            r["aborts"] += err == "MessageAbortedError"
            r["apiErr"] += err == "APIError"
            add_usage(r, model, tin, (tout or 0) + (reason or 0), tcr, tcw, cost)
    for sid, t, tool, n, err in parts:
        r = recs.get(sid)
        if r is None:
            continue
        if t == "compaction":
            r["compactions"] += n
        else:
            r["tools"] += n
            r["tc"][tool_cat(tool)] += n
            r["toolErr"] += err or 0
    for sid, tool, path in reads:
        if sid in recs:
            add_skill(recs[sid], skill_read(tool, path))
    logs = {sid: Log() for sid in recs}
    for sid, pid, cmd, out, failed, t0 in shells:
        if sid in recs:
            recs[sid]["commits"] += git_commits(cmd)
            logs[sid].call(pid, cmd, recs[sid]["cwd"], t0 or 0)
            logs[sid].result(pid, out, failed)
    for sid, log in logs.items():
        log.into(recs[sid])
    return [finish(r, effs[sid]) for sid, r in recs.items()]


# ---------- cache + discovery ----------

def stamp(path):
    s = os.stat(path)
    return [s.st_mtime_ns, s.st_size]


def cached(cache, seen, key, st, parse):
    """st and parse are callables so a file vanishing mid-walk only skips that file."""
    seen.add(key)
    try:
        st = st()
        e = cache.get(key)
        if not e or e["st"] != st:
            cache[key] = {"st": st, "r": carry(e, parse())}
    except Exception as ex:  # one bad file must not drop the rest
        print(f"usage scan: {key}: {type(ex).__name__}: {ex}", file=sys.stderr)


# A first scan of a long history parses thousands of files: past this many new or changed ones, they're split across
# processes (parsing is pure Python, so threads wouldn't run it in parallel). A warm scan has few and stays in one.
PARALLEL_MIN = 32


def parse_file(job):
    """One session file of a tree harness ("claude", "omp", "pi", or "antigravity"): module-level so worker processes can run it."""
    h, path, sub = job
    if h == "antigravity":
        return parse_antigravity(path, sub)
    return parse_claude(path, sub) if h == "claude" else parse_pi(path, h, sub)


def scan_tree(root, cache, seen, h):
    """Session files at <root>/<slug>/<file>.jsonl; anything nested deeper is a sub-agent. Unchanged files keep their
    cached records; new or changed ones are parsed, across processes when there are many."""
    stale = []
    for d, _, files in os.walk(root):
        sub = os.path.relpath(d, root).count(os.sep) > 0
        for name in files:
            if name.endswith(".jsonl"):
                p = os.path.join(d, name)
                seen.add(p)
                try:
                    st = stamp(p)
                except OSError:
                    continue  # vanished mid-walk
                if cache.get(p, {}).get("st") != st:
                    stale.append((p, st, sub))
    jobs = [(h, p, sub) for p, _, sub in stale]
    if len(jobs) >= PARALLEL_MIN:
        with ProcessPoolExecutor() as pool:
            results = list(pool.map(safe_parse, jobs, chunksize=8))
    else:
        results = [safe_parse(j) for j in jobs]
    for (p, st, _), r in zip(stale, results):
        if r is not None:  # one bad file must not drop the rest (safe_parse said why)
            cache[p] = {"st": st, "r": carry(cache.get(p), r)}


def safe_parse(job):
    try:
        return parse_file(job)
    except Exception as ex:
        print(f"usage scan: {job[1]}: {type(ex).__name__}: {ex}", file=sys.stderr)
        return None


def scan_opencode(home, cache, seen):
    db = os.path.join(home, ".local", "share", "opencode", "opencode.db")
    if os.path.exists(db):
        wal = db + "-wal"
        cached(cache, seen, db, lambda: [stamp(db), stamp(wal) if os.path.exists(wal) else None],
               lambda: parse_opencode(db))


def _agy_unquote(v):
    if isinstance(v, str) and len(v) >= 2 and v[0] == '"' and v[-1] == '"':
        try:
            return json.loads(v)
        except ValueError:
            return v
    return v


def _agy_meta(root):
    db = os.path.join(root, "conversation_summaries.db")
    if not os.path.exists(db):
        return {}
    out = {}
    con = None
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        for cid, uris_raw, parent, depth in con.execute(
            "SELECT conversation_id, workspace_uris, parent_conversation_id, nesting_depth FROM conversation_summaries"
        ):
            cwd = None
            if uris_raw:
                try:
                    uris = json.loads(uris_raw)
                except ValueError:
                    uris = []
                if isinstance(uris, list) and uris and isinstance(uris[0], str):
                    u = unquote(uris[0])
                    if u.startswith("file://"):
                        u = u[7:]
                    if len(u) >= 3 and u[0] == "/" and u[2] == ":" and u[1].isalpha():
                        u = u[1:]
                    cwd = u or None
            p = parent or None
            out[cid] = (cwd, bool(p) or bool(depth), p)
    except Exception as ex:
        print(f"usage scan: antigravity meta: {type(ex).__name__}: {ex}", file=sys.stderr)
    finally:
        if con is not None:
            con.close()
    return out


def parse_antigravity(path, meta):
    sid = os.path.basename(os.path.dirname(os.path.dirname(os.path.dirname(path))))
    cwd, sub, parent = meta or (None, False, None)
    r = blank("antigravity", sid, sub)
    r["cwd"] = cwd
    if parent:
        r["parent"] = parent
    eff, lo, hi, log, pending_cmds = Counter(), None, None, Log(), []
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                o = json.loads(line)
            except ValueError:
                continue
            ts = o.get("created_at")
            if isinstance(ts, str) and ts:
                lo = ts if lo is None or ts < lo else lo
                hi = ts if hi is None or ts > hi else hi
            t = o.get("type")
            if t == "PLANNER_RESPONSE":
                r["req"] += 1
                model = o.get("model")
                add_usage(r, model, o.get("input_tokens"), o.get("output_tokens"),
                          o.get("cache_read_tokens"), o.get("cache_write_tokens"), 0)
                if isinstance(model, str) and "-" in model:
                    e = norm_effort(model.rsplit("-", 1)[-1])
                    if e:
                        eff[e] += 1
                if o.get("status") == "ERROR":
                    r["apiErr"] += 1
                elif o.get("status") == "CANCELED":
                    r["aborts"] += 1
                for idx, tc in enumerate(o.get("tool_calls") or ()):
                    if not isinstance(tc, dict):
                        continue
                    name = tc.get("name")
                    add_tool(r, name)
                    args = tc.get("args") if isinstance(tc.get("args"), dict) else {}
                    p = _agy_unquote(args.get("Path") or args.get("AbsolutePath") or args.get("path"))
                    add_skill(r, skill_read(name, p))
                    if name == "run_command":
                        cmd = _agy_unquote(args.get("CommandLine") or args.get("command"))
                        cmd_cwd = _agy_unquote(args.get("Cwd")) or r["cwd"]
                        if cmd_cwd and not r["cwd"]:
                            r["cwd"] = cmd_cwd
                        r["commits"] += git_commits(cmd)
                        cid = f"{o.get('step_index')}:{idx}"
                        log.call(cid, cmd, cmd_cwd, ms(ts))
                        pending_cmds.append(cid)
            elif t == "GENERIC":
                is_err = o.get("status") == "ERROR" or bool(o.get("error"))
                if is_err:
                    r["toolErr"] += 1
                if pending_cmds:
                    log.result(pending_cmds.pop(0), str(o.get("content") or o.get("error") or ""), is_err)
            elif t == "ERROR_MESSAGE":
                r["apiErr"] += 1
            elif t == "CHECKPOINT":
                r["compactions"] += 1
    log.into(r)
    span(r, lo, hi)
    return [finish(r, eff)]


def scan_antigravity(home, cache, seen):
    root = os.path.join(home, ".gemini", "antigravity-cli")
    brain = os.path.join(root, "brain")
    if not os.path.isdir(brain):
        return
    meta_map = _agy_meta(root)
    stale = []
    for entry in os.scandir(brain):
        if not entry.is_dir():
            continue
        p = os.path.join(entry.path, ".system_generated", "logs", "transcript.jsonl")
        if not os.path.isfile(p):
            continue
        seen.add(p)
        try:
            st = stamp(p)
        except OSError:
            continue
        if cache.get(p, {}).get("st") != st:
            stale.append((p, st, meta_map.get(entry.name)))
    jobs = [("antigravity", p, meta) for p, _, meta in stale]
    if len(jobs) >= PARALLEL_MIN:
        with ProcessPoolExecutor() as pool:
            results = list(pool.map(safe_parse, jobs, chunksize=8))
    else:
        results = [safe_parse(j) for j in jobs]
    for (p, st, _), r in zip(stale, results):
        if r is not None:
            cache[p] = {"st": st, "r": carry(cache.get(p), r)}


HARNESSES = {
    "omp": lambda home, c, s: scan_tree(os.path.join(home, ".omp", "agent", "sessions"), c, s, "omp"),
    "antigravity": scan_antigravity,
    "claude": lambda home, c, s: scan_tree(os.path.join(claude_dir(home), "projects"), c, s, "claude"),
    "codex": scan_codex,
    "opencode": scan_opencode,
    "pi": lambda home, c, s: scan_tree(os.path.join(home, ".pi", "agent", "sessions"), c, s, "pi"),
}


def load_cache(path):
    try:
        with open(path) as f:
            c = json.load(f)
        files = c["files"]
        if c.get("v") == CACHE_VERSION:
            return files
        v = c.get("v")
        if isinstance(v, int) and 7 <= v < CACHE_VERSION:  # no commit logs: no stamp makes each live source re-parse,
            return {k: {**e, "st": None} for k, e in files.items()}  # and a failed re-parse keeps the old record
        return {}
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        return {}


def save_cache(path, files):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w") as f:
        f.write(json.dumps({"v": CACHE_VERSION, "files": files}, separators=(",", ":")))
    os.replace(tmp, path)


# ---------- git ----------

def known_repos(cache, path):
    """{folder: repo} for every folder a session ran or committed in (repos.py), the memory saved when git said more."""
    recs = [r for e in cache.values() for r in e["r"]]
    folders = {r.get("cwd") for r in recs} | {c.get("dir") for r in recs for c in r.get("commitLog") or ()
                                              if isinstance(c, dict)}
    folders = {f for f in folders if isinstance(f, str) and f}
    known = repo_memory.load(path)
    got, learned = repo_memory.resolve(folders, known)
    if learned != known:
        try:
            repo_memory.save(path, learned)
        except Exception as ex:  # learned again next scan, while git can still say
            print(f"usage scan: repos: {type(ex).__name__}: {ex}", file=sys.stderr)
    return got


def place_of(repo, cwd):
    """A session's project, for display only: its repo's name, else the name of the folder it ran in, a removed
    worktree's repo (<repo>/.claude/worktrees/<name>) when that's where it was."""
    folder = str(cwd) if cwd else None
    path = repo or (repo_memory.worktree_root(folder) or folder if folder else None)
    if not path:
        return None
    drive = repo_memory.DRIVE_PATH.match(path)
    path = path.rstrip("/\\" if drive else "/")
    if path == os.path.expanduser("~"):
        return "home folder"
    if re.match(r"^(/private)?(/tmp|/var/folders)(/|$)", path):
        return "temporary folder"  # scratch work, not a project
    basename = ntpath.basename if drive else posixpath.basename if path.startswith("/") else os.path.basename
    return basename(path) or None


def parent_of(key, r, cache):
    """A sub-agent's session, as (harness, id): OpenCode records it; a tree harness keeps a sub-agent's file in a
    folder named after the session's file (<slug>/<session>/subagents/<agent>.jsonl, <slug>/<session>/<agent>.jsonl)."""
    if r.get("parent"):
        return r["h"], r["parent"]
    d = os.path.dirname(key)
    for _ in range(2):
        e = cache.get(d + ".jsonl")
        if e and e["r"]:
            return e["r"][0]["h"], e["r"][0]["id"]
        d = os.path.dirname(d)
    return None


# ---------- main ----------

def _norm_app(p):
    return re.sub(r"^([A-Za-z]):[\\/]", lambda m: f"/mnt/{m.group(1).lower()}/", p).replace("\\", "/") if os.name == "posix" and p else p


def scan(home):
    app = _norm_app(os.environ.get("HERDR_APP_HOME")) or os.path.join(home, ".config", "herdr-app")
    cache_path = os.path.join(app, "data", "usage", "cache.json")
    cache, seen = load_cache(cache_path), set()
    for name, fn in HARNESSES.items():
        try:
            fn(home, cache, seen)
        except Exception as ex:
            print(f"usage scan: {name}: {type(ex).__name__}: {ex}", file=sys.stderr)
            seen.update(k for k, e in cache.items() if any(r["h"] == name for r in e["r"]))  # keep its sessions
    # keep vanished sources (pruned history); drop entries whose source still exists but was not seen
    cache = {k: v for k, v in cache.items() if k in seen or not os.path.exists(k.split("#")[0])}
    try:
        repos = known_repos(cache, os.path.join(app, "data", "usage", "repos.json"))
    except Exception as ex:  # sessions show without repos this time
        print(f"usage scan: repos: {type(ex).__name__}: {ex}", file=sys.stderr)
        repos = {}
    try:
        cache = pin_cache(cache, repos)  # SHAs, while git still has them
    except Exception as ex:  # unpinned entries are tried again next scan
        print(f"usage scan: pin: {type(ex).__name__}: {ex}", file=sys.stderr)
    save_cache(cache_path, cache)

    # forks copy Claude sub-agent transcripts verbatim into the new session's folder: keep one per id
    uniq_recs = {}
    for key, e in cache.items():
        for r in e["r"]:
            k = (r["h"], r["id"])
            if r["start"] is not None and (r["req"] or r["tok"]) and (
                    k not in uniq_recs or r["req"] > uniq_recs[k][0]["req"]):
                uniq_recs[k] = (r, key)
    recs = [r for r, _ in uniq_recs.values()]
    # a sub-agent's commits are its session's work too (one level: a sub-agent's own sub-agents stay with it)
    from_subs = Counter()
    for r, key in uniq_recs.values():
        p = r["sub"] and r.get("commits") and parent_of(key, r, cache)
        if p:
            from_subs[p] += r["commits"]
    out = []
    for r in recs:
        repo, commits = repos.get(r["cwd"]), r.get("commits")
        if commits is not None:
            commits += from_subs[(r["h"], r["id"])]
        out.append({"h": r["h"], "id": r["id"], "start": r["start"], "end": r["end"], "repo": repo,
                    "where": place_of(repo, r["cwd"]),
                    "sub": r["sub"], "models": r["models"], "effort": r["effort"], "tok": r["tok"],
                    "tin": r["tin"], "tout": r["tout"], "tcr": r["tcr"], "tcw": r["tcw"], "cost": r["cost"],
                    "req": r["req"], "tools": r["tools"], "toolErr": r["toolErr"], "tc": r["tc"], "aborts": r["aborts"],
                    "apiErr": r["apiErr"], "compactions": r["compactions"], "commits": commits,
                    "skills": r.get("skills") or {}})
    return {"scanned_at": int(time.time() * 1000), "sessions": out}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--home", default=os.path.expanduser("~"), help="replaces ~ for all sources (tests)")
    sys.stdout.write(json.dumps(scan(ap.parse_args().home), separators=(",", ":")))


if __name__ == "__main__":
    main()
