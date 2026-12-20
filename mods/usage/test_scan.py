import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
from datetime import datetime, timezone

# Git started here, by a test or by the code it tests, reads only this config: none of the machine's, and no
# background maintenance (a commit can start it, and on a Mac it can crash in a folder a test has already deleted).
GITCONFIG = os.path.join(tempfile.mkdtemp(), "gitconfig")
with open(GITCONFIG, "w") as f: f.write("[maintenance]\n auto = false\n[gc]\n auto = 0\n[init]\n defaultBranch = main\n")
for k in [k for k in os.environ if k.startswith("GIT_")]: del os.environ[k]
os.environ.update(GIT_CONFIG_GLOBAL=GITCONFIG, GIT_CONFIG_NOSYSTEM="1")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scan  # noqa: E402
import repos  # noqa: E402
sys.path.insert(1, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "shared"))
from hostile_repo import ABSENT, programs_run  # noqa: E402

T = 1_790_000_000  # session start, epoch seconds


def iso(sec):
    return datetime.fromtimestamp(sec, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def jsonl(path, entries):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write("not json\n")  # malformed lines are skipped
        for e in entries:
            f.write(json.dumps(e, separators=(",", ":")) + "\n")


def git_repo(path):
    os.makedirs(path)
    g = ["git", "-C", path, "-c", "commit.gpgsign=false"]
    subprocess.run(g + ["init", "-q"], check=True)


def omp_entries(cwd, sid):
    def msg(sec, m):
        return {"type": "message", "id": "x", "parentId": None, "timestamp": iso(sec), "message": m}
    usage = {"input": 10, "output": 5, "cacheRead": 100, "cacheWrite": 1, "totalTokens": 116, "cost": {"total": 0.5}}
    return [
        {"type": "title", "title": "secret"},
        {"type": "session", "version": 3, "id": sid, "timestamp": iso(T), "cwd": cwd},
        {"type": "thinking_level_change", "id": "x", "timestamp": iso(T), "thinkingLevel": "high"},
        msg(T + 60, {"role": "assistant", "model": "m1", "usage": usage, "stopReason": "toolUse",
                     "content": [{"type": "toolCall", "name": "bash", "arguments": {"command": "git add . && git commit -qm x"}},
                                 {"type": "toolCall", "name": "Edit"}]}),
        msg(T + 61, {"role": "toolResult", "toolName": "bash", "content": [{"type": "text", "text": "\"isError\":true"}],
                     "isError": False}),
        msg(T + 62, {"role": "toolResult", "toolName": "bash", "content": [], "isError": True}),
        msg(T + 63, {"role": "assistant", "model": "m1", "usage": usage, "stopReason": "aborted",
                     "requestControls": {"effort": {"topLevel": "MAX"}},
                     "content": [{"type": "toolCall", "name": n} for n in ("read", "web_fetch", "task", "todo_write")]}),
        msg(T + 64, {"role": "assistant", "model": "m2", "usage": usage, "stopReason": "error"}),
        {"type": "compaction", "id": "x", "timestamp": iso(T + 65), "summary": "s"},
        {"type": "model_usage", "id": "x", "timestamp": iso(T + 66), "model": "m3", "usage": usage},
        msg(T + 3600, {"role": "user", "content": "hi"}),
    ]


class ScanTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = os.path.realpath(self.tmp.name)
        os.environ["HERDR_APP_HOME"] = os.path.join(self.home, "app")
        self.repo = os.path.join(self.home, "repo")
        git_repo(self.repo)
        h = self.home

        # omp: top-level session + nested sub-agent
        omp = os.path.join(h, ".omp/agent/sessions/-slug-")
        jsonl(f"{omp}/2026_ompmain.jsonl", omp_entries(self.repo, "omp-main"))
        jsonl(f"{omp}/2026_ompmain/Sub.jsonl", omp_entries(self.repo, "omp-sub"))

        # pi: cwd that no longer exists
        jsonl(os.path.join(h, ".pi/agent/sessions/--x--/2026_pi.jsonl"), omp_entries("/nonexistent/dir", "pi-1"))

        # Claude: streamed duplicates share a message id; sub-agent under <uuid>/subagents/
        def a(sec, mid, out, effort="High", content=()):
            return {"type": "assistant", "timestamp": iso(sec), "cwd": self.repo, "effort": effort,
                    "message": {"id": mid, "model": "opus", "content": list(content),
                                "usage": {"input_tokens": 1, "output_tokens": out, "cache_read_input_tokens": 10,
                                          "cache_creation_input_tokens": 2}}}
        claude = [
            {"type": "last-prompt", "lastPrompt": "secret"},
            {"type": "user", "timestamp": iso(T), "message": {"role": "user", "content": "hi"}},
            a(T + 1, "m1", 3, content=[{"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "git commit -m a"}}]),
            a(T + 2, "m1", 7, content=[{"type": "tool_use", "id": "t2", "name": "MultiEdit"}]),
            {"type": "user", "timestamp": iso(T + 3), "toolUseResult": {"interrupted": True},
             "message": {"content": [{"type": "tool_result", "is_error": True}, {"type": "tool_result", "is_error": False}]}},
            {"type": "user", "timestamp": iso(T + 4),
             "message": {"content": [{"type": "text", "text": "[Request interrupted by user]"}]}},
            {"type": "api-request-blob", "message": {"content": [{"type": "tool_result", "is_error": True}]}},
            a(T + 5, "m2", 1, effort="medium", content=[{"type": "tool_use", "id": f"t{n}", "name": n} for n in (
                "WebFetch", "Agent", "str_replace_based_edit_tool", "TodoWrite", "Grep")]),
            a(T + 6, "m3", 1, effort="xhigh"),
            a(T + 7, "m4", 1, effort="xhigh"),
            {"type": "system", "subtype": "api_error", "timestamp": iso(T + 8)},
            {"type": "system", "subtype": "compact_boundary", "timestamp": iso(T + 9)},
            {"type": "cost-state", "totalCostUSD": 1.25},
        ]
        self.claude_main = os.path.join(h, ".claude/projects/-slug/uuid-1.jsonl")
        jsonl(self.claude_main, claude)
        jsonl(os.path.join(h, ".claude/projects/-slug/uuid-1/subagents/agent-a1.jsonl"), claude[:4])

        # Codex: threads table + plain rollout
        os.makedirs(os.path.join(h, ".codex"))
        rollout = self.rollout = os.path.join(h, ".codex/rollout-1.jsonl")
        tc = lambda i, o: {"type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {
            "input_tokens": i, "cached_input_tokens": 50, "cache_write_input_tokens": 5, "output_tokens": o,
            "total_tokens": i + o}}}}
        jsonl(rollout, [tc(80, 10), tc(80, 10), tc(100, 20),
                        {"type": "response_item", "payload": {"type": "function_call", "name": "shell",
                                                              "arguments": json.dumps({"command": ["bash", "-lc", "git commit -m x"]})}},
                        {"type": "response_item", "payload": {"type": "function_call_output", "output": "x"}},
                        {"type": "event_msg", "payload": {"type": "turn_aborted"}},
                        {"type": "compacted", "payload": {"message": ""}}])
        con = sqlite3.connect(os.path.join(h, ".codex/state_5.sqlite"))
        con.execute("create table threads (id, rollout_path, created_at, updated_at, source, model,"
                    " reasoning_effort, tokens_used, cwd, title)")
        con.executemany("insert into threads values (?,?,?,?,?,?,?,?,?,?)", [
            ("c1", rollout, T, T + 3600, "cli", "gpt", "XHigh", 120, self.repo, "secret"),
            ("c2", None, T, T + 60, '{"subagent":"review"}', "gpt", "none", 7, None, "secret"),
            ("c3", None, T, T + 20 * 3600, "cli", "gpt", "high", 9, self.repo, "secret"),  # resumed for 20 h
        ])
        con.commit()
        con.close()

        # OpenCode
        db = os.path.join(h, ".local/share/opencode/opencode.db")
        os.makedirs(os.path.dirname(db))
        con = sqlite3.connect(db)
        con.execute("create table session (id, parent_id, directory, time_created, time_updated, title)")
        con.execute("create table message (id, session_id, data)")
        con.execute("create table part (id, session_id, data)")
        con.executemany("insert into session values (?,?,?,?,?,?)", [
            ("s1", None, self.repo, T * 1000, (T + 100) * 1000, "secret"),
            ("s2", "s1", self.repo, T * 1000, (T + 50) * 1000, "secret")])
        tok = {"input": 1, "output": 2, "reasoning": 3, "cache": {"read": 4, "write": 5}}
        msgs = [("s1", {"role": "user", "variant": "max"}),
                ("s1", {"role": "assistant", "modelID": "glm", "variant": "max", "tokens": tok, "cost": 0}),
                ("s1", {"role": "assistant", "modelID": "glm", "tokens": tok, "error": {"name": "MessageAbortedError"}}),
                ("s2", {"role": "assistant", "modelID": "glm", "tokens": tok, "error": {"name": "APIError"}})]
        con.executemany("insert into message values (?,?,?)", [(str(i), s, json.dumps(d)) for i, (s, d) in enumerate(msgs)])
        parts = [{"type": "tool", "state": {"status": "completed"}}, {"type": "tool", "state": {"status": "error"}},
                 {"type": "compaction", "auto": True}, {"type": "text", "text": "secret"}]
        con.executemany("insert into part values (?,?,?)", [(str(i), "s1", json.dumps(d)) for i, d in enumerate(parts)])
        con.execute("insert into part values ('9', 's2', ?)", (json.dumps(
            {"type": "tool", "tool": "bash", "state": {"status": "completed", "input": {"command": "git commit -m x"}}}),))
        con.commit()
        con.close()

    def tearDown(self):
        os.environ.pop("HERDR_APP_HOME", None)
        self.tmp.cleanup()

    def by_id(self):
        out = scan.scan(self.home)
        self.assertNotIn("secret", json.dumps(out))
        return {r["id"]: r for r in out["sessions"]}

    def test_omp(self):
        r = self.by_id()
        m = r["omp-main"]
        self.assertEqual((m["h"], m["sub"], r["omp-sub"]["sub"]), ("omp", False, True))
        self.assertEqual((m["start"], m["end"]), (T * 1000, (T + 3600) * 1000))
        self.assertEqual(m["repo"], self.repo)
        self.assertEqual((m["commits"], r["omp-sub"]["commits"]), (2, 1))  # its own, plus its sub-agent's
        self.assertEqual((m["req"], m["tools"], m["toolErr"], m["aborts"], m["apiErr"], m["compactions"]),
                         (3, 6, 1, 1, 1, 1))
        self.assertEqual(m["tc"], {"edit": 1, "read": 1, "bash": 1, "web": 1, "agent": 1, "other": 1})
        self.assertEqual((m["tok"], m["tin"], m["tout"], m["tcr"], m["tcw"]), (464, 40, 20, 400, 4))
        self.assertEqual(m["models"], {"m1": 232, "m2": 116, "m3": 116})
        self.assertEqual(m["cost"], 2.0)
        self.assertEqual(m["effort"], "high")  # thinkingLevel high x2 beats requestControls MAX x1

    def test_pi_missing_cwd(self):
        p = self.by_id()["pi-1"]
        self.assertEqual((p["h"], p["repo"], p["commits"], p["sub"]), ("pi", None, 1, False))  # the transcript knows, even with the folder gone

    def test_claude_custom_config_root_only(self):
        custom = os.path.join(self.home, "Claude Data [test]")
        shutil.copytree(os.path.join(self.home, ".claude"), custom)
        with mock.patch.dict(os.environ, {"CLAUDE_CONFIG_DIR": custom}):
            rows = [r for r in scan.scan(self.home)["sessions"] if r["h"] == "claude"]
        self.assertEqual(sorted(r["sub"] for r in rows), [False, True])
        with tempfile.TemporaryDirectory() as empty, mock.patch.dict(os.environ):
            os.environ.pop("CLAUDE_CONFIG_DIR", None)
            self.assertFalse(any(r["h"] == "claude" for r in scan.scan(empty)["sessions"]))

    def test_claude(self):
        r = self.by_id()
        c, s = r["uuid-1"], r["agent-a1"]
        self.assertEqual((c["sub"], s["sub"]), (False, True))
        self.assertEqual(c["req"], 4)  # m1 streamed twice counts once
        self.assertEqual((c["tok"], c["tout"]), (7 + 3 * 1 + 4 * 13, 10))  # m1 keeps its last usage
        self.assertEqual((c["tools"], c["toolErr"], c["aborts"], c["apiErr"], c["compactions"]), (7, 1, 2, 1, 1))
        self.assertEqual(c["tc"], {"edit": 2, "read": 1, "bash": 1, "web": 1, "agent": 1, "other": 1})
        self.assertEqual(s["tc"], {"edit": 1, "read": 0, "bash": 1, "web": 0, "agent": 0, "other": 0})
        self.assertEqual((c["effort"], c["cost"], s["cost"]), ("xhigh", 1.25, None))
        self.assertEqual((c["commits"], s["commits"]), (2, 1))  # the sub-agent's commit is the session's too

    def test_codex(self):
        r = self.by_id()
        c, sub = r["c1"], r["c2"]
        self.assertEqual((c["sub"], sub["sub"]), (False, True))
        self.assertEqual((c["tin"], c["tcr"], c["tcw"], c["tout"], c["tok"]), (45, 50, 5, 20, 120))
        self.assertEqual((c["req"], c["tools"], c["aborts"], c["compactions"]), (2, 1, 1, 1))
        self.assertEqual(c["tc"]["bash"], 1)  # function_call "shell"
        self.assertEqual((c["effort"], c["models"], c["cost"], c["commits"]), ("xhigh", {"gpt": 120}, None, 1))
        self.assertEqual(r["c3"]["commits"], None)  # no rollout: no transcript to read
        self.assertEqual((sub["tok"], sub["tin"], sub["effort"], sub["repo"]), (7, None, "off", None))

    def test_opencode(self):
        r = self.by_id()
        s1, s2 = r["s1"], r["s2"]
        self.assertEqual((s1["sub"], s2["sub"]), (False, True))
        self.assertEqual((s1["req"], s1["tok"], s1["tout"], s1["models"]), (2, 30, 10, {"glm": 30}))
        self.assertEqual((s1["tools"], s1["toolErr"], s1["compactions"], s1["aborts"]), (2, 1, 1, 1))
        self.assertEqual((s1["effort"], s1["cost"], s2["apiErr"]), ("max", None, 1))
        self.assertEqual((s1["commits"], s2["commits"]), (1, 1))  # s2 is s1's sub-agent

    def test_cache_keeps_vanished_and_reparses_changed(self):
        self.by_id()
        os.remove(self.claude_main)
        os.remove(os.path.join(self.home, ".pi/agent/sessions/--x--/2026_pi.jsonl"))
        jsonl(os.path.join(self.home, ".omp/agent/sessions/-slug-/2026_ompmain.jsonl"), omp_entries(self.repo, "omp-new"))
        r = self.by_id()
        self.assertIn("uuid-1", r)
        self.assertIn("pi-1", r)
        self.assertIn("omp-new", r)
        self.assertNotIn("omp-main", r)

    def v7_cache(self):
        """The scan's cache as v7 wrote it (no commit logs), plus a pruned session's: its path and the pruned record."""
        self.by_id()
        path = os.path.join(os.environ["HERDR_APP_HOME"], "data", "usage", "cache.json")
        with open(path) as f:
            files = json.load(f)["files"]
        self.assertTrue(any("#" in k for k in files))  # a Codex db#tid key is among them
        for e in files.values():
            for r in e["r"]:
                for f in ("commitLog", "prs", "logComplete"):
                    r.pop(f, None)
        ghost = json.loads(json.dumps(files[self.claude_main]))
        ghost["r"][0]["id"] = "ghost"
        files["/gone/ghost.jsonl"] = ghost
        with open(path, "w") as f:
            json.dump({"v": 7, "files": files}, f)
        return path, ghost

    def saved(self, path):
        with open(path) as f:
            return json.load(f)

    def test_v7_cache_migrates(self):
        path, ghost = self.v7_cache()
        r = self.by_id()
        self.assertEqual(r["ghost"]["req"], ghost["r"][0]["req"])  # pruned session kept, old counts
        saved = self.saved(path)
        self.assertEqual(saved["v"], scan.CACHE_VERSION)
        for k, e in saved["files"].items():
            self.assertEqual(e["st"] is None, k == "/gone/ghost.jsonl", k)  # every live source was re-parsed
            for rec in e["r"]:
                self.assertEqual("commitLog" in rec, k != "/gone/ghost.jsonl", k)

    def test_v7_session_kept_when_its_reparse_fails(self):  # I4
        path, _ = self.v7_cache()
        with mock.patch.object(scan, "parse_claude", side_effect=RuntimeError("boom")), mock.patch("sys.stderr"):
            r = self.by_id()
        self.assertIn("uuid-1", r)
        self.assertNotIn("commitLog", self.saved(path)["files"][self.claude_main]["r"][0])  # the v7 record, kept
        self.by_id()  # parsing works again: re-parsed this time
        self.assertIn("commitLog", self.saved(path)["files"][self.claude_main]["r"][0])

    def test_parallel_parse_matches_sequential(self):
        cache = os.path.join(os.environ["HERDR_APP_HOME"], "data", "usage", "cache.json")
        runs = []
        for floor in (10**9, 0):  # never parallel, then always (a first scan of a long history)
            if os.path.exists(cache):
                os.remove(cache)
            with mock.patch.object(scan, "PARALLEL_MIN", floor):
                runs.append(sorted(scan.scan(self.home)["sessions"], key=lambda r: (r["h"], r["id"])))
        self.assertEqual(runs[0], runs[1])
        self.assertGreater(len(runs[0]), 3)

    def test_codex_compressed_rollout_replaces_entry(self):
        self.by_id()
        os.remove(self.rollout)
        with open(self.rollout + ".zst", "wb") as f:
            f.write(b"corrupt")  # unreadable .zst falls back to the db row
        ids = [s["id"] for s in scan.scan(self.home)["sessions"]]
        self.assertEqual(ids.count("c1"), 1)
        c = self.by_id()["c1"]
        self.assertEqual((c["tok"], c["tin"], c["req"]), (120, None, 0))

    def test_failing_pin_keeps_the_scan(self):  # I2
        with mock.patch.object(scan, "pin_cache", side_effect=RuntimeError("boom")), mock.patch("sys.stderr") as err:
            r = self.by_id()
        self.assertIn("uuid-1", r)
        self.assertIn("usage scan: pin: RuntimeError: boom", "".join(str(c.args[0]) for c in err.write.call_args_list))

    def test_failing_harness_keeps_cached_sessions(self):
        self.by_id()
        boom = mock.Mock(side_effect=RuntimeError("boom"))
        with mock.patch.dict(scan.HARNESSES, claude=boom), mock.patch("sys.stderr"):
            r = self.by_id()
        self.assertIn("uuid-1", r)
        self.assertIn("agent-a1", r)

    def test_claude_resume_copies_not_double_counted(self):
        proj = os.path.join(self.home, ".claude/projects/-slug")
        rec = lambda sid, mid, sec: {"type": "assistant", "sessionId": sid, "timestamp": iso(sec), "cwd": self.repo,
                                     "message": {"id": mid, "model": "opus", "usage": {"output_tokens": 5}}}
        jsonl(f"{proj}/uuid-2.jsonl", [rec("uuid-1", "old1", T - 9000), rec("uuid-2", "new1", T)])
        with open(os.path.join(proj, "uuid-1/subagents/agent-a1.jsonl")) as src:
            os.makedirs(f"{proj}/uuid-2/subagents")
            with open(f"{proj}/uuid-2/subagents/agent-a1.jsonl", "w") as dst:
                dst.write(src.read())
        out = scan.scan(self.home)["sessions"]
        self.assertEqual([s["id"] for s in out].count("agent-a1"), 1)
        r = {s["id"]: s for s in out}["uuid-2"]
        self.assertEqual((r["tok"], r["req"], r["start"]), (5, 1, T * 1000))


class SkillsTest(unittest.TestCase):
    """A skill counts when it's used (Claude's Skill tool; a read of its SKILL.md elsewhere), never when it's only
    listed in a prompt, searched for or written. A plugin prefix is dropped: one skill, whoever ships it."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def test_names_drop_the_plugin_prefix(self):
        self.assertEqual(scan.skill_name("superpowers:writing-plans"), "writing-plans")
        self.assertEqual(scan.skill_name(" brainstorming "), "brainstorming")
        self.assertEqual(scan.skill_name(""), None)

    def test_claude_counts_skill_calls_once_each(self):
        def a(mid, content):
            return {"type": "assistant", "timestamp": iso(T), "cwd": "/w", "sessionId": "s",
                    "message": {"id": mid, "model": "opus", "content": content, "usage": {"output_tokens": 1}}}
        call = lambda i, name: {"type": "tool_use", "id": i, "name": "Skill", "input": {"skill": name}}
        p = os.path.join(self.dir, "s.jsonl")
        jsonl(p, [a("m1", [call("t1", "superpowers:writing-plans")]),
                  a("m1", [call("t1", "superpowers:writing-plans")]),  # the same call, streamed again
                  a("m2", [call("t2", "writing-plans"), call("t3", "brainstorming"),
                           {"type": "tool_use", "id": "t4", "name": "Read", "input": {"file_path": "/x/skills/tdd/SKILL.md"}}])])
        self.assertEqual(scan.parse_claude(p, False)[0]["skills"], {"writing-plans": 2, "brainstorming": 1})

    def test_omp_counts_reads_of_a_skill_file_only(self):
        def m(content):
            return {"type": "message", "id": "x", "timestamp": iso(T + 1),
                    "message": {"role": "assistant", "model": "m", "usage": {"totalTokens": 1}, "content": content}}
        tc = lambda name, path: {"type": "toolCall", "name": name, "arguments": {"path": path}}
        p = os.path.join(self.dir, "o.jsonl")
        jsonl(p, [{"type": "session", "id": "o", "timestamp": iso(T), "cwd": "/w",
                   "systemPrompt": "Skills: /u/.claude/skills/listed/SKILL.md"},  # a listing, not a use
                  m([tc("read", "/u/.claude/skills/brainstorming/SKILL.md"), tc("read", "/u/notes.md"),
                     tc("glob", "/u/.claude/skills/**/SKILL.md"), tc("write", "/u/.claude/skills/new/SKILL.md")]),
                  m([tc("read", "/u/.claude/skills/brainstorming/SKILL.md")])])
        self.assertEqual(scan.parse_pi(p, "omp", False)[0]["skills"], {"brainstorming": 2})

    def test_opencode_counts_skill_reads(self):
        db = os.path.join(self.dir, "opencode.db")
        con = sqlite3.connect(db)
        con.execute("create table session (id, parent_id, directory, time_created, time_updated, title)")
        con.execute("create table message (id, session_id, data)")
        con.execute("create table part (id, session_id, data)")
        con.execute("insert into session values ('s1', null, '/w', ?, ?, 't')", (T * 1000, (T + 9) * 1000))
        con.execute("insert into message values ('1', 's1', ?)", (json.dumps({"role": "assistant", "modelID": "glm", "tokens": {"input": 1}}),))
        parts = [{"type": "tool", "tool": "read", "state": {"status": "completed", "input": {"filePath": "/u/.opencode/skills/today-note/SKILL.md"}}},
                 {"type": "tool", "tool": "write", "state": {"status": "completed", "input": {"filePath": "/u/.opencode/skills/new/SKILL.md"}}}]
        con.executemany("insert into part values (?, 's1', ?)", [(str(i), json.dumps(d)) for i, d in enumerate(parts)])
        con.commit()
        con.close()
        self.assertEqual(scan.parse_opencode(db)[0]["skills"], {"today-note": 1})


class PlaceTest(unittest.TestCase):
    """A session's project, for display: its repo's name, else the folder it ran in (a removed worktree's repo)."""

    def test_place(self):
        self.assertEqual(scan.place_of("/u/code/app", "/u/code/app/src"), "app")
        self.assertEqual(scan.place_of(None, "/u/code/rembr/.claude/worktrees/notes-nav-9b5e93"), "rembr")
        self.assertEqual(scan.place_of(None, "/u/code/rembr/spikes"), "spikes")
        self.assertEqual(scan.place_of(None, None), None)
        for tmp in ("/tmp", "/private/tmp/x", "/var/folders/ab/T/y"):
            self.assertEqual(scan.place_of(None, tmp), "temporary folder")
        self.assertEqual(scan.place_of(None, os.path.expanduser("~")), "home folder")

    def test_windows_worktree_place_keeps_original_repo_prefix(self):
        for folder, expected in [(r"C:\Code\App\.claude\worktrees\topic", r"C:\Code\App"),
                                 (r"C:/Code\App/.claude\worktrees/topic", r"C:/Code\App")]:
            self.assertEqual(repos.worktree_root(folder), expected)
            self.assertEqual(scan.place_of(None, folder), "App")
        self.assertEqual(scan.place_of("C:\\Code\\App\\", None), "App")
        self.assertEqual(scan.place_of(None, r"/code/name\with\.claude\worktrees\topic"), r"name\with\.claude\worktrees\topic")


class GitCommitsTest(unittest.TestCase):
    """A session's commits are the `git commit` calls its agent ran, read from the transcript."""

    def test_counts_commit_commands(self):
        n = scan.git_commits
        self.assertEqual(n("git commit -qm x"), 1)
        self.assertEqual(n("git -C /r -c commit.gpgsign=false commit -m a && git commit --amend --no-edit"), 2)
        self.assertEqual(n(["bash", "-lc", "cd r; git commit -m x"]), 1)
        for none in ("git log --format=commit", "git commit-tree abc", "echo hi", "", None, "git show HEAD~1"):
            self.assertEqual(n(none), 0, none)
        # text that only mentions a commit isn't one: heredoc bodies and quoted strings are ignored
        self.assertEqual(n("python3 - <<'EOF'\nrun('git commit -qm x')\nEOF"), 0)
        self.assertEqual(n('echo "then git commit"; grep -n "git commit" f'), 0)
        self.assertEqual(n('git add . && git commit -m "fix: git commit counting"'), 1)
        self.assertEqual(n("git commit -q -F - <<'EOF'\nfeat: x\n\ngit commit in the body\nEOF"), 1)


import commits  # noqa: E402


class CommitCallsTest(unittest.TestCase):
    """One tool call's `git commit`s, and what its result says became of each."""

    def subjects(self, cmd):
        return [(c["s"], c["amend"]) for c in commits.commit_calls(cmd, "/r/a")]

    def test_subjects(self):
        sub = self.subjects
        self.assertEqual(sub('git commit -m "feat: add x"'), [("feat: add x", False)])
        self.assertEqual(sub("git commit -am 'fix: y' -m body"), [("fix: y", False)])
        self.assertEqual(sub("git commit --message=chore:z"), [("chore:z", False)])
        self.assertEqual(sub('git commit -m "$(cat <<\'EOF\'\nfeat: heredoc\n\nbody\nEOF\n)"'), [("feat: heredoc", False)])
        self.assertEqual(sub("git commit -q -F - <<'EOF'\nfeat: from stdin\n\nbody\nEOF"), [("feat: from stdin", False)])
        self.assertEqual(sub("git commit -F msg.txt"), [(None, False)])
        self.assertEqual(sub("git commit --amend --no-edit"), [(None, True)])
        self.assertEqual(sub(["bash", "-lc", "git add . && git commit -m a; git commit -m b"]), [("a", False), ("b", False)])
        self.assertEqual(sub("git log --oneline -1"), [])

    def test_dir_follows_cd_and_git_C(self):
        d = lambda cmd, cwd="/r/a": [c["dir"] for c in commits.commit_calls(cmd, cwd)]
        self.assertEqual(d("cd /r/b && git commit -m x"), ["/r/b"])
        self.assertEqual(d("git -C sub commit -m x"), ["/r/a/sub"])
        self.assertEqual(d("cd ../c; git commit -m x"), ["/r/c"])
        self.assertEqual(d("git commit -m x"), ["/r/a"])
        self.assertEqual(d("git commit -m x", None), [None])
        self.assertEqual(d("cd ~/x && git commit -m x"), [None])

    def test_read_result(self):
        r = commits.read_result
        one = [{"s": "feat: add x", "amend": False, "dir": "/r"}]
        self.assertEqual(r(one, "", False, {"sha": "1a2b3c4d", "branch": "feat/x", "kind": "commit"})[0],
                         {**one[0], "sha": "1a2b3c4d", "branch": "feat/x", "ok": True, "err": False})
        self.assertEqual(r(one, "[main 1a2b3c4] feat: add x\n 1 file changed", False, None)[0]["branch"], "main")
        self.assertEqual(r(one, "OK\n1a2b3c4 feat: add x\n", False, None)[0]["sha"], "1a2b3c4")
        self.assertIsNone(r(one, "9f9f9f9 other\n", False, None)[0]["sha"])
        self.assertTrue(r(one, "hook failed\n[main 1a2b3c4] feat: add x", True, None)[0]["ok"])  # evidence wins
        self.assertFalse(r(one, "nothing to commit, working tree clean", False, None)[0]["ok"])
        self.assertFalse(r(one, "Permission denied by classifier", True, None)[0]["ok"])
        self.assertIsNone(r(one, "Command running in background with ID: b1", False, None)[0]["ok"])
        self.assertIsNone(r(one, None, None, None)[0]["ok"])
        self.assertEqual(one, [{"s": "feat: add x", "amend": False, "dir": "/r"}])  # input untouched

    def test_two_calls_take_git_lines_in_order(self):
        calls = commits.commit_calls("git commit -m a && git commit -m b", "/r")
        out = "[main (root-commit) aaaaaaa] a\n[feat/x bbbbbbb] b\n"
        self.assertEqual([(c["sha"], c["branch"]) for c in commits.read_result(calls, out, False, None)],
                         [("aaaaaaa", "main"), ("bbbbbbb", "feat/x")])

    def test_ok_is_judged_per_call(self):
        calls = commits.commit_calls("git commit -m a && git commit -m b", "/r")
        out = "[main aaaaaaa] a\n 1 file changed\nnothing to commit, working tree clean"
        got = commits.read_result(calls, out, False, None)
        self.assertEqual([(c["sha"], c["ok"]) for c in got], [("aaaaaaa", True), (None, False)])
        got = commits.read_result(calls, "[main aaaaaaa] a\n 1 file changed", False, None)
        self.assertEqual([c["ok"] for c in got], [True, None])
        one = commits.commit_calls("git commit -m a", "/r")
        self.assertTrue(commits.read_result(one, " 2 files changed, 3 insertions(+)", False, None)[0]["ok"])

    def test_git_op_sha_goes_to_the_last_call_only(self):
        calls = commits.commit_calls("git commit -m a && git commit -m b", "/r")
        got = commits.read_result(calls, "", False, {"sha": "bbbbbbb", "branch": "main", "kind": "commit"})
        self.assertEqual([c["sha"] for c in got], [None, "bbbbbbb"])

    def test_brackets_pair_only_when_counts_agree(self):  # a line with the same subject from another command
        r = lambda cmd, out: [(c["s"], c["amend"], c["sha"]) for c in
                              commits.read_result(commits.commit_calls(cmd, "/r"), out, False, None)]
        self.assertEqual(r("git commit --amend --no-edit && git commit -m wip", "[main aaaaaaa] wip\n[main bbbbbbb] wip\n"),
                         [(None, True, "aaaaaaa"), ("wip", False, None)])  # the amend by order; two "wip" lines, one -m
        self.assertEqual(r("git cherry-pick abc && git commit -m wip", "[main aaaaaaa] wip\n[main bbbbbbb] wip\n"),
                         [("wip", False, None)])
        self.assertEqual(r("git commit -m a || git commit --amend -m a", "hook failed\n[main aaaaaaa] a\n"),
                         [("a", False, None), ("a", True, None)])  # can't tell which made it: neither gets it

    def test_git_op_commit_line_goes_to_no_other_call(self):  # a hook stopped the first try; the retry landed
        calls = commits.commit_calls("git commit -m a; git add . && git commit -m a", "/r")
        got = commits.read_result(calls, "hook failed\n[main 1111111] a\n", False, {"sha": "1111111abc", "branch": "main"})
        self.assertEqual([c["sha"] for c in got], [None, "1111111abc"])

    def test_detached_head_has_no_branch(self):
        one = commits.commit_calls("git commit -m a", "/r")
        got = commits.read_result(one, "[detached HEAD abc1234] a", False, None)[0]
        self.assertEqual((got["sha"], got["branch"]), ("abc1234", None))

    def test_each_harness_shape(self):
        one = commits.commit_calls("git commit -m 'feat: x'", "/r")
        r = lambda out: commits.read_result(one, out, False, None)[0]
        # Codex function_call_output text, pi/omp plain text with git's summary, OpenCode state.output
        codex = r("Chunk ID: 1\nOutput:\n[feat/x 1a2b3c4] feat: x\n 1 file changed, 2 insertions(+)\n")
        self.assertEqual((codex["sha"], codex["branch"], codex["ok"]), ("1a2b3c4", "feat/x", True))
        pi = r("[main 2b3c4d5] feat: x\n 2 files changed, 4 insertions(+), 1 deletion(-)\n create mode 100644 a.py")
        self.assertEqual((pi["sha"], pi["branch"]), ("2b3c4d5", "main"))
        opencode = r("[main 3c4d5e6] feat: x\n 1 file changed, 1 insertion(+)\n3c4d5e6 feat: x\n")
        self.assertEqual((opencode["sha"], opencode["ok"]), ("3c4d5e6", True))

    def test_oneline_takes_only_a_single_match(self):  # C1: git log lists newest first; a repeat is ambiguous
        one = commits.commit_calls("git commit -m wip && git log --oneline -3", "/r")
        got = commits.read_result(one, "2222222 wip\n1111111 wip\n0000000 base\n", False, None)[0]
        self.assertIsNone(got["sha"])
        got = commits.read_result(one, "1111111 wip\n0000000 base\n1111111 wip\n", False, None)[0]
        self.assertEqual(got["sha"], "1111111")  # the same commit listed twice is still one
        got = commits.read_result(one, "nothing to commit, working tree clean\n1111111 wip\n", False, None)[0]
        self.assertEqual((got["sha"], got["ok"]), (None, False))

    def test_brackets_go_by_subject(self):  # C2: cherry-pick and revert print the same `[branch sha]` line
        r = lambda cmd, out: [c["sha"] for c in commits.read_result(commits.commit_calls(cmd, "/r"), out, False, None)]
        self.assertEqual(r('git cherry-pick abc && git commit --amend -m "feat: mine"',
                           "[main 1111111] picked\n 1 file changed\n[main 2222222] feat: mine\n 1 file changed"), ["2222222"])
        self.assertEqual(r('git revert --no-edit abc && git commit -m "feat: mine"',
                           '[main 1111111] Revert "x"\n[main 2222222] feat: mine\n'), ["2222222"])
        self.assertEqual(r('git commit -m "feat: one\ntwo  \n\nbody"', "[main 3333333] feat: one two\n"), ["3333333"])
        self.assertEqual(r("git cherry-pick abc && git commit --amend --no-edit", "[main 1111111] a\n[main 2222222] a\n"), [None])
        self.assertEqual(r("git commit -F msg.txt", "[main 4444444] from a file\n"), ["4444444"])
        self.assertEqual(r("git commit -m x && git commit --no-edit", "[main 1111111] picked\n[main 2222222] x\n"),
                         ["2222222", None])  # its place-in-order bracket is taken: one SHA never goes to two calls

    def test_heredoc_message_with_quotes(self):  # I1: Claude Code's default commit form
        cmd = ("git add . && git commit -m \"$(cat <<'EOF'\nfix: keep \"clean run\" it's\n\n"
               "Renames \"clean run\" to smooth run.\n\nCo-Authored-By: x\nEOF\n)\"")
        self.assertEqual(self.subjects(cmd), [("fix: keep \"clean run\" it's", False)])
        self.assertEqual(scan.git_commits(cmd), 1)
        self.assertEqual(self.subjects('git commit -m "$(cat <<-EOF\n\tfeat: tabs\n\tEOF\n)"'), [("feat: tabs", False)])
        self.assertEqual(self.subjects('git commit -m "$(cat <<"EOF"\nfeat: dq\nEOF\n)" && git commit -m b'),
                         [("feat: dq", False), ("b", False)])

    def test_head_is_no_branch(self):  # S1
        one = commits.commit_calls("git commit -m a", "/r")
        for op, out in (({"sha": "abc1234", "branch": "HEAD"}, ""), ({"sha": "abc1234", "branch": "detached HEAD"}, ""),
                        (None, "[HEAD abc1234] a")):
            self.assertIsNone(commits.read_result(one, out, False, op)[0]["branch"], (op, out))

    def test_pr_links(self):
        p = commits.pr_links
        url = "https://github.com/o/r/pull/12"
        self.assertEqual(p("", {"number": 12, "url": url}), [{"n": 12, "url": url}])
        self.assertEqual(p("Creating pull request\n" + url + "\n", None), [{"n": 12, "url": url}])
        self.assertEqual(p("see " + url + " for more", None), [])
        self.assertEqual(p(None, None), [])


import output  # noqa: E402


# git reads a small @-number (like @0) as a date near now, not the epoch: a real timestamp keeps both commits listed.
SINCE = 1_000_000_000_000  # Sep 2001, in ms


class CommitLogTest(unittest.TestCase):
    """Each harness's parser keeps one entry per commit call, with what its result said."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = os.path.realpath(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_claude(self):
        use = lambda sec, i, cmd, **kw: {"type": "assistant", "timestamp": iso(sec), "cwd": "/w", "message": {
            "id": f"m{i}", "model": "o", "content": [{"type": "tool_use", "id": i, "name": "Bash",
                                                       "input": {"command": cmd, **kw}}]}}
        res = lambda sec, i, text, tur=None, err=False: {"type": "user", "timestamp": iso(sec), "toolUseResult": tur, "message": {
            "content": [{"type": "tool_result", "tool_use_id": i, "content": text, "is_error": err}]}}
        path = os.path.join(self.d, "sess-1.jsonl")
        jsonl(path, [
            use(T + 1, "a", "cd sub && git commit -m first"), use(T + 1, "a", "cd sub && git commit -m first"),
            res(T + 2, "a", "[main 1111111] first\n 1 file changed", {"gitOperation": {"commit": {"sha": "1111111aaa", "branch": "main"}}}),
            use(T + 3, "b", "git commit -m bg", run_in_background=True),
            res(T + 4, "b", "Command running in background with ID: x"),
            use(T + 5, "c", "git commit -m c"),
            res(T + 6, "c", "hook said no\n[main 3333333] c", err=True),
            use(T + 7, "p", "gh pr create --fill"),
            res(T + 8, "p", "https://github.com/o/r/pull/12", {"gitOperation": {"pr": {"number": 12, "url": "https://github.com/o/r/pull/12"}}}),
            use(T + 9, "q", "ls"), res(T + 10, "q", "x"),
        ])
        r = scan.parse_claude(path, False)[0]
        log = r["commitLog"]
        self.assertEqual([(e["s"], e["sha"], e["branch"], e["ok"], e["err"], e["dir"], e["t"]) for e in log], [
            ("first", "1111111aaa", "main", True, False, "/w/sub", (T + 1) * 1000),
            ("bg", None, None, None, False, "/w", (T + 3) * 1000),
            ("c", "3333333", "main", True, True, "/w", (T + 5) * 1000)])
        self.assertEqual(r["prs"], [{"n": 12, "url": "https://github.com/o/r/pull/12"}])
        self.assertEqual((r["commits"], r["logComplete"]), (3, True))

    def test_odd_call_ids_are_skipped(self):
        log = scan.Log()
        for cid in (None, "", ["a"], {"a": 1}, 5):
            log.call(cid, "git commit -m x", "/w", 1)
            log.result(cid, "[main 1111111] x", False)
        r = {}
        log.into(r)
        self.assertEqual((r["commitLog"], r["prs"]), ([], []))

    def test_odd_cwd_is_no_folder(self):  # I2: a malformed cwd or workdir must not crash the scan
        for cwd in ({"a": 1}, ["/w"], 5):
            log = scan.Log()
            log.call("c", "cd sub && git commit -m x", cwd, 1)
            log.call("d", "git commit -m y", cwd, 2)
            r = {}
            log.into(r)
            self.assertEqual([e["dir"] for e in r["commitLog"]], [None, None], cwd)
        self.assertIsNone(commits._cd({"a": 1}, "sub"))
        path = os.path.join(self.d, "r.jsonl")
        jsonl(path, [{"timestamp": iso(T + 1), "type": "response_item", "payload": {"type": "function_call", "name": "shell", "call_id": "c1",
                      "arguments": json.dumps({"command": ["bash", "-lc", "cd sub && git commit -m x"], "workdir": {"a": 1}})}}])
        r = scan.codex_record(("c9", T * 1000, (T + 9) * 1000, "cli", "gpt", None, 5, "/cwd"), path)[0]
        self.assertEqual(([e["dir"] for e in r["commitLog"]], r["commits"]), ([None], 1))

    def test_pi(self):
        m = lambda sec, x: {"type": "message", "id": "x", "timestamp": iso(sec), "message": x}
        path = os.path.join(self.d, "s.jsonl")
        jsonl(path, [{"type": "session", "id": "pi1", "timestamp": iso(T), "cwd": "/w"},
                     m(T + 1, {"role": "assistant", "content": [{"type": "toolCall", "id": "k1", "name": "bash", "arguments": {
                         "command": "git commit -m a && git commit --amend -m b", "cwd": "/other"}}]}),
                     m(T + 2, {"role": "toolResult", "toolCallId": "k1", "content": [{"type": "text", "text": "[dev aaaaaaa] a\n[dev bbbbbbb] b"}], "isError": False})])
        r = scan.parse_pi(path, "pi", False)[0]
        self.assertEqual([(e["s"], e["amend"], e["sha"], e["branch"], e["dir"]) for e in r["commitLog"]],
                         [("a", False, "aaaaaaa", "dev", "/other"), ("b", True, "bbbbbbb", "dev", "/other")])
        self.assertEqual(r["commits"], 2)

    def test_codex(self):
        path = os.path.join(self.d, "r.jsonl")
        out = lambda sec, i, o: {"timestamp": iso(sec), "type": "response_item", "payload": {"type": "function_call_output", "call_id": i, "output": o}}
        jsonl(path, [{"timestamp": iso(T + 1), "type": "response_item", "payload": {"type": "function_call", "name": "shell", "call_id": "c1",
                      "arguments": json.dumps({"command": ["bash", "-lc", "git commit -m x"], "workdir": "/wd"})}},
                     out(T + 2, "c1", "[feat/x 1a2b3c4] x\n 1 file changed"),
                     {"timestamp": iso(T + 3), "type": "response_item", "payload": {"type": "function_call", "name": "shell", "call_id": "c2",
                      "arguments": json.dumps({"command": ["bash", "-lc", "git commit -m y"]})}},
                     out(T + 4, "c2", "nothing to commit, working tree clean")])
        row = ("c9", T * 1000, (T + 9) * 1000, "cli", "gpt", None, 5, "/cwd")
        r = scan.codex_record(row, path)[0]
        self.assertEqual([(e["sha"], e["branch"], e["ok"], e["dir"], e["t"]) for e in r["commitLog"]],
                         [("1a2b3c4", "feat/x", True, "/wd", (T + 1) * 1000), (None, None, False, "/cwd", (T + 3) * 1000)])
        self.assertTrue(r["logComplete"])
        self.assertFalse(scan.codex_record(row, None)[0]["logComplete"])

    def test_codex_code_mode_counts_its_commands_failures_and_commits(self):
        """Codex 0.172+: every command goes through one `exec` code-mode call; what ran is its item_completed records."""
        path = os.path.join(self.d, "cm.jsonl")
        item = lambda sec, it: {"timestamp": iso(sec), "type": "event_msg", "payload": {"type": "item_completed", "item": it}}
        run = lambda sec, i, cmd, code, out="": item(sec, {"type": "CommandExecution", "id": i, "command": ["/bin/zsh", "-lc", cmd],
                                                           "cwd": "file:///wd", "status": "completed", "exit_code": code, "aggregated_output": out})
        wrap = lambda sec, i: {"timestamp": iso(sec), "type": "response_item", "payload": {"type": "custom_tool_call", "name": "exec", "call_id": i,
                                                                                         "input": "await tools.exec_command({cmd:\"x\"})"}}
        jsonl(path, [wrap(T + 1, "x1"), run(T + 1, "e1", "pwd", 0),
                     wrap(T + 2, "x2"), run(T + 2, "e2", "python3 -c 'import sys; sys.exit(3)'", 3),
                     wrap(T + 3, "x3"), run(T + 3, "e3", "git commit -m x", 0, "[feat/x 1a2b3c4] x\n 1 file changed"),
                     item(T + 4, {"type": "FileChange", "id": "f1", "status": "completed", "changes": {"/wd/a.md": {"type": "update"}}}),
                     {"timestamp": iso(T + 5), "type": "response_item", "payload": {"type": "function_call", "name": "spawn_agent", "call_id": "s1", "arguments": "{}"}}])
        r = scan.codex_record(("c9", T * 1000, (T + 9) * 1000, "cli", "gpt", None, 5, "/cwd"), path)[0]
        self.assertEqual((r["tools"], r["toolErr"], r["commits"]), (5, 1, 1))  # 3 commands, a patch, a spawn: never the exec wrapper
        self.assertEqual((r["tc"]["bash"], r["tc"]["edit"], r["tc"]["agent"], r["tc"]["other"]), (3, 1, 1, 0))
        self.assertEqual([(e["sha"], e["ok"]) for e in r["commitLog"]], [("1a2b3c4", True)])

    def test_codex_exit_code_wins_over_its_text(self):  # S2
        out = json.dumps({"output": "hook: exited with code 1 once\n[main 1a2b3c4] x", "metadata": {"exit_code": 0}})
        self.assertFalse(scan.codex_output(out)[1])
        self.assertTrue(scan.codex_output(json.dumps({"output": "x", "metadata": {"exit_code": 1}}))[1])
        self.assertTrue(scan.codex_output("Exit code: 1\nOutput: x")[1])  # plain text: read from the text

    def test_opencode(self):
        db = os.path.join(self.d, "o.db")
        con = sqlite3.connect(db)
        con.execute("create table session (id, parent_id, directory, time_created, time_updated, title)")
        con.execute("create table message (id, session_id, data)")
        con.execute("create table part (id, session_id, data)")
        con.execute("insert into session values ('s',NULL,'/w',1,2,'t')")
        tool = lambda cmd, out, start, exit=0: json.dumps({"type": "tool", "tool": "bash", "state": {
            "status": "completed", "input": {"command": cmd}, "output": out, "metadata": {"exit": exit}, "time": {"start": start, "end": start + 5}}})
        con.executemany("insert into part values (?,?,?)", [
            ("p2", "s", tool("git commit -m y", "no changes added to commit", 2000, 1)),
            ("p1", "s", tool("git commit -m x", "[main 5555555] x", 1000)),
            ("p3", "s", tool("gh pr create", "https://github.com/o/r/pull/7\n", 3000))])
        con.commit()
        con.close()
        r = scan.parse_opencode(db)[0]
        self.assertEqual([(e["s"], e["sha"], e["ok"], e["t"], e["dir"]) for e in r["commitLog"]],
                         [("x", "5555555", True, 1000, "/w"), ("y", None, False, 2000, "/w")])
        self.assertEqual(r["prs"], [{"n": 7, "url": "https://github.com/o/r/pull/7"}])
        self.assertEqual(r["commits"], 2)


class OutputTest(unittest.TestCase):
    """Commit line counts: listed cheaply, diffed once per commit (a commit's diff never changes), lockfiles skipped."""

    def setUp(self):
        self.repo = tempfile.mkdtemp()
        g = lambda *a: subprocess.run(["git", *a], cwd=self.repo, check=True, capture_output=True)
        g("init", "-q"); g("config", "user.email", "me@example.com"); g("config", "user.name", "me")
        g("config", "maintenance.auto", "false"); g("config", "gc.auto", "0")  # a commit starts nothing in the background
        with open(os.path.join(self.repo, "a.txt"), "w") as f: f.write("1\n2\n3\n")
        g("add", "."); g("commit", "-qm", "one")
        with open(os.path.join(self.repo, "b.txt"), "w") as f: f.write("x\ny\n")
        with open(os.path.join(self.repo, "package-lock.json"), "w") as f: f.write("{}\n" * 50)
        g("add", "."); g("commit", "-qm", "two")

    def test_counts_commits_once_and_skips_lockfiles(self):
        commits, kept = output.commit_counts(self.repo, "me@example.com", SINCE, {"stale": [9, 9]})
        self.assertEqual(sorted((c["add"], c["del"]) for c in commits), [(2, 0), (3, 0)])  # the lockfile's 50 lines don't count
        self.assertEqual(sorted(kept.values()), [[2, 0], [3, 0]])  # only the commits listed: "stale" is dropped
        with mock.patch.object(output, "run", wraps=output.run) as run:
            again, kept2 = output.commit_counts(self.repo, "me@example.com", SINCE, kept)
        self.assertEqual(sorted((c["add"], c["del"]) for c in again), [(2, 0), (3, 0)])
        self.assertEqual(kept2, kept)
        self.assertFalse(any("show" in call.args[0] for call in run.call_args_list))  # nothing diffed the second time


class GitSettingsTest(unittest.TestCase):
    def test_git_here_starts_no_background_maintenance_and_reads_no_outside_config(self):
        get = lambda key: subprocess.run(["git", "config", "--get", key], cwd=tempfile.gettempdir(), capture_output=True, text=True).stdout.strip()
        self.assertEqual([get("maintenance.auto"), get("gc.auto")], ["false", "0"])
        self.assertEqual(sorted(k for k in os.environ if k.startswith("GIT_")), ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"])
        self.assertEqual(os.environ["GIT_CONFIG_NOSYSTEM"], "1")


class CommittedGitFolderTest(unittest.TestCase):
    """Output in a folder whose committed files also make it a Git folder (shared/hostile_repo.py): none of its programs
    run. Each would without the option (the True runs)."""

    def test_output_lists_commits_without_running_its_programs(self) -> None:
        def read(kit: str) -> None:
            self.assertEqual(repos.repo_of(kit), kit)  # so Output is given it
            output.repo_facts(kit, SINCE, {})
        self.assertEqual(programs_run(read, True), {"ran": ["log"], "refused": []})
        self.assertEqual(programs_run(read), {"ran": [], "refused": ["log"]})

    def test_output_counts_lines_without_running_its_programs(self) -> None:
        def read(kit: str) -> None:  # a commit the list named, whose contents aren't there
            real = output.run
            listed = lambda args, cwd: f"{ABSENT} 1700000000\n" if "log" in args else real(args, cwd)
            with mock.patch.object(output, "run", listed):
                output.commit_counts(kit, "me@example.com", SINCE, {})
        self.assertEqual(programs_run(read, True), {"ran": ["show"], "refused": []})
        self.assertEqual(programs_run(read), {"ran": [], "refused": ["show"]})

    def test_pin_lists_commits_without_running_its_programs(self) -> None:
        now = int(time.time() * 1000)
        read = lambda kit: pin.pin({kit: [{"s": "one", "dir": kit, "t": now, "sha": None, "ok": True}]})
        self.assertEqual(programs_run(read, True), {"ran": ["log"], "refused": []})
        self.assertEqual(programs_run(read), {"ran": [], "refused": ["log"]})

    def test_pin_expands_short_shas_without_running_its_programs(self) -> None:
        read = lambda kit: pin.expand(kit, [ABSENT[:12]])
        self.assertEqual(programs_run(read), {"ran": [], "refused": ["cat-file"]})


import pin  # noqa: E402


class PinTest(unittest.TestCase):
    T0 = 1_700_000_000  # seconds

    def setUp(self):
        self.d = os.path.realpath(tempfile.mkdtemp())
        self.env = {**os.environ, "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_AUTHOR_NAME": "a", "GIT_AUTHOR_EMAIL": "a@x", "GIT_COMMITTER_NAME": "a",
                    "GIT_COMMITTER_EMAIL": "a@x"}
        self.git("init", "-q", "-b", "main")

    def git(self, *a, **env):
        return subprocess.run(["git", *a], cwd=self.d, env={**self.env, **env}, check=True,
                              capture_output=True, text=True).stdout.strip()

    def commit(self, subject, dt=0):
        when = f"{self.T0 + dt} +0000"
        self.git("commit", "-q", "--allow-empty", "-m", subject, GIT_AUTHOR_DATE=when, GIT_COMMITTER_DATE=when)
        return self.git("rev-parse", "HEAD")

    def entry(self, **kw):
        return {"s": None, "amend": False, "dir": self.d, "t": self.T0 * 1000, "sha": None,
                "branch": None, "ok": True, "err": None, **kw}

    def run_pin(self, *entries):
        return pin.pin({self.d: list(entries)})[self.d]

    def test_short_sha_expands(self):
        full = self.commit("one")
        [e] = self.run_pin(self.entry(sha=full[:7]))
        self.assertEqual((e["sha"], e["resolved"]), (full, True))

    def test_odd_sha_is_no_sha(self):  # I2
        full = self.commit("one")
        a, b = self.run_pin(self.entry(sha=1234567, s="one"), self.entry(sha=["x"] * 40))
        self.assertEqual((a["sha"], a["resolved"], b["resolved"]), (full, True, True))

    def test_unknown_short_sha_kept(self):
        self.commit("one")
        [e] = self.run_pin(self.entry(sha="deadbee"))
        self.assertEqual((e["sha"], e["resolved"]), ("deadbee", True))

    def test_subject_match_in_span(self):
        full = self.commit("fix: x")
        self.commit("other", 10)
        [e] = self.run_pin(self.entry(s="fix: x", t=(self.T0 + 600) * 1000))
        self.assertEqual((e["sha"], e["resolved"]), (full, True))

    def test_entry_without_a_time_leaves_the_rest(self):  # S3
        full = self.commit("fix: x")
        zero, real = self.run_pin(self.entry(s="other", t=0), self.entry(s="fix: x"))
        self.assertEqual((real["sha"], real["resolved"], zero["resolved"]), (full, True, False))

    def test_subject_outside_hour_not_pinned(self):
        self.commit("fix: x")
        [e] = self.run_pin(self.entry(s="fix: x", t=(self.T0 + 7200) * 1000))
        self.assertEqual((e["sha"], e["resolved"]), (None, True))

    def test_same_subject_twice_stays_none(self):
        self.commit("fix: x")
        self.commit("fix: x", 60)
        [e] = self.run_pin(self.entry(s="fix: x"))
        self.assertEqual((e["sha"], e["resolved"]), (None, True))

    def test_deleted_branch_still_pinned(self):
        self.commit("base")
        self.git("checkout", "-q", "-b", "tmp")
        full = self.commit("on tmp", 5)
        self.git("checkout", "-q", "main")
        self.git("branch", "-D", "tmp")
        by_sha, by_subject = self.run_pin(self.entry(sha=full[:7]), self.entry(s="on tmp"))
        self.assertEqual((by_sha["sha"], by_subject["sha"]), (full, full))

    def test_not_ok_entry_never_pinned(self):
        self.commit("fix: x")
        [e] = self.run_pin(self.entry(s="fix: x", ok=False))
        self.assertEqual((e["sha"], e["resolved"]), (None, True))

    def test_folder_gone_unchanged(self):
        gone = os.path.join(self.d, "nope")
        with mock.patch("pin.subprocess.run") as run:
            [e] = pin.pin({gone: [self.entry(dir=gone, s="x")]})[gone]
        run.assert_not_called()
        self.assertEqual((e["sha"], e["resolved"]), (None, False))

    def test_gone_folder_expands_a_short_sha_in_its_repo(self):  # worktrees share their repo's commits
        self.commit("base")
        self.git("checkout", "-q", "-b", "side")
        full = self.commit("feat: side")
        self.git("checkout", "-q", "main")
        self.git("branch", "-q", "-D", "side")  # its branch deleted too: the commit is still in the repo
        gone = os.path.join(self.d, ".claude/worktrees/x")
        [e] = pin.pin({gone: [self.entry(dir=gone, sha=full[:9])]}, {gone: self.d})[gone]
        self.assertEqual((e["sha"], e["resolved"]), (full, True))

    def test_gone_folder_rejects_a_tag_and_a_far_commit(self):
        old = self.commit("old", dt=-5 * 86400)  # its prefix asked for a call five days later
        self.commit("near")
        self.git("tag", "-a", "v1", "-m", "v1")
        tag = self.git("rev-parse", "v1")  # peels to the commit, whose sha doesn't start with the tag's
        gone = os.path.join(self.d, ".claude/worktrees/x")
        got = pin.pin({gone: [self.entry(dir=gone, sha=old[:9]), self.entry(dir=gone, sha=tag[:9])]}, {gone: self.d})
        self.assertEqual([(e["sha"], e["resolved"]) for e in got[gone]], [(old[:9], True), (tag[:9], True)])

    def test_scan_pins_a_removed_worktrees_commit_in_its_repo(self):
        self.commit("base")
        wt = os.path.join(self.d, ".claude/worktrees/w")
        self.git("worktree", "add", "-q", "-b", "w", wt)
        when = f"{self.T0} +0000"
        subprocess.run(["git", "commit", "-q", "--allow-empty", "-m", "feat: w"], cwd=wt, check=True,
                       env={**self.env, "GIT_AUTHOR_DATE": when, "GIT_COMMITTER_DATE": when})
        full = self.git("rev-parse", "w")
        shutil.rmtree(wt)  # removed before Usage ever scanned it
        self.git("worktree", "prune")
        self.git("branch", "-q", "-D", "w")
        home = os.path.realpath(tempfile.mkdtemp())
        path = os.path.join(home, ".claude/projects/-s/sess.jsonl")
        at = iso(self.T0 + 30)
        jsonl(path, [
            {"type": "assistant", "timestamp": at, "cwd": wt, "message": {"id": "m", "model": "o", "content": [
                {"type": "tool_use", "id": "a", "name": "Bash", "input": {"command": "git commit -m 'feat: w'"}}]}},
            {"type": "user", "timestamp": at, "message": {"content": [
                {"type": "tool_result", "tool_use_id": "a", "content": f"[w {full[:7]}] feat: w\n"}]}}])
        app = os.path.join(home, "app")
        with mock.patch.dict(os.environ, HERDR_APP_HOME=app):
            [s] = scan.scan(home)["sessions"]
            with open(os.path.join(app, "data/usage/cache.json")) as f:
                [e] = json.load(f)["files"][path]["r"][0]["commitLog"]
        self.assertEqual(s["repo"], self.d)
        self.assertEqual((e["sha"], e["resolved"]), (full, True))

    def test_gone_folder_never_matches_by_subject(self):  # main may hold a rebased copy with the same subject
        self.commit("feat: x")
        gone = os.path.join(self.d, ".claude/worktrees/x")
        with mock.patch("pin.subprocess.run") as run:
            [e] = pin.pin({gone: [self.entry(dir=gone, s="feat: x")]}, {gone: self.d})[gone]
        run.assert_not_called()
        self.assertEqual((e["sha"], e["resolved"]), (None, False))

    def test_gone_folder_unknown_short_sha_asked_once(self):
        self.commit("one")
        gone = os.path.join(self.d, ".claude/worktrees/x")
        [e] = pin.pin({gone: [self.entry(dir=gone, sha="abcdef1")]}, {gone: self.d})[gone]
        self.assertEqual((e["sha"], e["resolved"]), ("abcdef1", True))  # git answered: kept as recorded
        with mock.patch("pin.subprocess.run") as run:
            pin.pin({gone: [e]}, {gone: self.d})
        run.assert_not_called()

    def test_gone_folder_git_failure_tried_again(self):
        gone = os.path.join(self.d, ".claude/worktrees/x")
        with mock.patch("pin.subprocess.run", side_effect=OSError):
            [e] = pin.pin({gone: [self.entry(dir=gone, sha="abcdef1")]}, {gone: self.d})[gone]
        self.assertEqual(e["resolved"], False)

    def test_not_a_repo_unchanged(self):
        plain = tempfile.mkdtemp()
        [e] = pin.pin({plain: [self.entry(dir=plain, s="x")]})[plain]
        self.assertEqual((e["sha"], e["resolved"]), (None, False))

    def test_resolved_entries_cost_no_git_call(self):
        full = self.commit("one")
        first = self.run_pin(self.entry(sha=full[:7]))
        with mock.patch("pin.subprocess.run") as run:
            again = self.run_pin(*first)
        run.assert_not_called()
        self.assertEqual(again, first)

    def test_command_without_commit_gives_no_calls(self):
        from commits import commit_calls
        self.assertEqual(commit_calls("git status && ls", "/x"), [])
        self.assertEqual(len(commit_calls("git commit -m x", "/x")), 1)

    def test_second_run_costs_no_git_call_even_when_sha_stayed_none(self):
        self.commit("fix: x")
        first = self.run_pin(self.entry(s="no such subject"))
        self.assertEqual((first[0]["sha"], first[0]["resolved"]), (None, True))
        with mock.patch("pin.subprocess.run") as run:
            self.run_pin(*first)
        run.assert_not_called()

    def test_one_git_call_per_folder_and_inputs_untouched(self):
        self.commit("a")
        es = [self.entry(s="a"), self.entry(s="b")]
        before = [dict(e) for e in es]
        with mock.patch("pin.subprocess.run", wraps=subprocess.run) as run:
            self.run_pin(*es)
        self.assertEqual(run.call_count, 1)
        self.assertEqual(es, before)

    def test_rescan_keeps_a_pinned_sha_when_the_folder_is_gone(self):  # I3
        full = self.commit("feat: x")
        home = os.path.realpath(tempfile.mkdtemp())
        path = os.path.join(home, ".claude/projects/-s/sess.jsonl")
        at = iso(self.T0 + 30)  # near the commit: pin lists commits around the call's time
        jsonl(path, [
            {"type": "assistant", "timestamp": at, "cwd": self.d, "message": {"id": "m", "model": "o", "content": [
                {"type": "tool_use", "id": "a", "name": "Bash", "input": {"command": "git commit -m 'feat: x'"}}]}},
            {"type": "user", "timestamp": at, "message": {"content": [
                {"type": "tool_result", "tool_use_id": "a", "content": f"[main {full[:7]}] feat: x\n"}]}}])
        app = os.path.join(home, "app")

        def log():
            with open(os.path.join(app, "data/usage/cache.json")) as f:
                return json.load(f)["files"][path]["r"][0]["commitLog"]
        with mock.patch.dict(os.environ, HERDR_APP_HOME=app):
            scan.scan(home)
            self.assertEqual(log()[0]["sha"], full)
            shutil.rmtree(self.d)  # the worktree is removed, then the session goes on
            with open(path, "a") as f:
                f.write("unrelated\n")
            scan.scan(home)
            self.assertEqual((log()[0]["sha"], log()[0]["resolved"]), (full, True))

    def test_carry_keeps_only_what_agrees(self):
        e = lambda s, **kw: {"s": s, "amend": False, "dir": "/d", "t": 1, "sha": None, "ok": True, **kw}
        old = {"r": [{"id": "s", "commitLog": [
            e("a", sha="a" * 40, resolved=True), e("b", sha="b" * 40, resolved=True), e("c", sha="c" * 40, resolved=True),
            e("c", sha="d" * 40, resolved=True), e("d", sha="e" * 40, resolved=True), e("e", resolved=True),
            e("f", ok=None, resolved=True), e("g", sha="f" * 40, resolved=False)]}]}
        new = [{"id": "s", "commitLog": [
            e("a", sha="aaaaaaa"), e("b", sha="1234567"), e("c"), e("c"), e("d", ok=False), e("e"), e("f"), e("g")]}]
        got = [(x["sha"], x.get("resolved")) for x in pin.carry(old, new)[0]["commitLog"]]
        self.assertEqual(got, [
            ("a" * 40, True),  # the short sha it was pinned from
            ("1234567", None),  # a different commit's: never overwritten
            (None, None), (None, None),  # the same key twice: can't tell which is which
            (None, None),  # didn't land this time
            (None, True),  # git was asked already
            (None, None),  # asked before its result came: ask again
            (None, None)])  # never pinned
        self.assertEqual(pin.carry(None, new), new)
        self.assertIsNone(new[0]["commitLog"][0].get("resolved"))  # input untouched

    def test_pin_cache_puts_entries_back(self):
        full = self.commit("one")
        rec = {"id": "s", "commitLog": [self.entry(sha=full[:7])]}
        cache = {"k": {"r": [rec]}}
        new = pin.pin_cache(cache)
        self.assertEqual(new["k"]["r"][0]["commitLog"][0]["sha"], full)
        self.assertIsNone(cache["k"]["r"][0]["commitLog"][0].get("resolved"))


class RepoMemoryTest(unittest.TestCase):
    """A folder's repo, from git while the folder is there, remembered after (a removed worktree's sessions keep it)."""

    def setUp(self):
        self.home = os.path.realpath(tempfile.mkdtemp())
        self.repo = os.path.join(self.home, "code/app")
        git_repo(self.repo)
        self.mem = os.path.join(self.home, "repos.json")

    def tearDown(self):
        shutil.rmtree(self.home, ignore_errors=True)

    def test_live_then_remembered(self):
        wt = os.path.join(self.home, "app-wt")
        subprocess.run(["git", "-C", self.repo, "commit", "-q", "--allow-empty", "-m", "a"], check=True,
                       env={**os.environ, "GIT_AUTHOR_NAME": "a", "GIT_AUTHOR_EMAIL": "a@x",
                            "GIT_COMMITTER_NAME": "a", "GIT_COMMITTER_EMAIL": "a@x"})
        subprocess.run(["git", "-C", self.repo, "worktree", "add", "-q", wt], check=True)
        got, learned = repos.resolve({wt, self.repo}, {})
        self.assertEqual(got, {wt: self.repo, self.repo: self.repo})  # a worktree is its main checkout's
        self.assertEqual(learned, got)
        shutil.rmtree(wt)
        self.assertEqual(repos.resolve({wt}, learned), ({wt: self.repo}, learned))

    def test_memory_only_for_a_folder_that_is_gone(self):
        plain = os.path.join(self.home, "plain")  # a removed worktree's path, made again as a plain folder
        os.makedirs(plain)
        self.assertEqual(repos.resolve({plain}, {plain: self.repo})[0], {plain: None})
        gone = os.path.join(self.repo, ".claude/worktrees/x")  # memory before the path rule
        self.assertEqual(repos.resolve({gone}, {gone: "/remembered"})[0], {gone: "/remembered"})

    def test_live_beats_a_changed_memory(self):  # a moved repo: the dead path is never kept over git's answer
        got, learned = repos.resolve({self.repo}, {self.repo: "/old/place"})
        self.assertEqual((got, learned), ({self.repo: self.repo}, {self.repo: self.repo}))

    def test_not_a_repo_is_not_remembered(self):  # so a later `git init` is picked up
        plain = os.path.join(self.home, "plain")
        os.makedirs(plain)
        self.assertEqual(repos.resolve({plain}, {}), ({plain: None}, {}))
        subprocess.run(["git", "-C", plain, "init", "-q"], check=True)
        self.assertEqual(repos.resolve({plain}, {})[0], {plain: plain})

    def test_removed_claude_worktree_finds_its_repo(self):
        gone = os.path.join(self.repo, ".claude/worktrees/feat-x")
        nested = os.path.join(gone, "src/.claude/worktrees/y")
        got, learned = repos.resolve({gone, nested}, {})
        self.assertEqual(got, {gone: self.repo, nested: self.repo})
        self.assertEqual(learned, {})  # worked out from the path, not said by git: never saved

    def test_worktree_rule_needs_the_repo_itself(self):
        outer = os.path.join(self.home, "dots")
        git_repo(outer)
        lost = os.path.join(outer, "proj")  # lost its .git; the folder git answers for is the outer repo
        os.makedirs(lost)
        gone_repo = os.path.join(self.home, "gone")
        herdr = os.path.join(self.home, ".herdr/worktrees/app/wt")
        got, _ = repos.resolve({f"{lost}/.claude/worktrees/a", f"{gone_repo}/.claude/worktrees/a", herdr}, {})
        self.assertEqual(set(got.values()), {None})  # unknown, never guessed

    def test_load_and_save(self):
        self.assertEqual(repos.load(self.mem), {})
        repos.save(self.mem, {"/a": "/r"})
        self.assertEqual(repos.load(self.mem), {"/a": "/r"})
        for bad in ("not json", "[1]", '{"/a": null, "/b": 3, "/c": "/r"}'):
            with open(self.mem, "w") as f:
                f.write(bad)
            self.assertEqual(repos.load(self.mem), {"/c": "/r"} if "/c" in bad else {})

    def test_scan_keeps_a_removed_folders_repo(self):
        wt = os.path.join(self.home, "app-wt")
        os.makedirs(wt)
        subprocess.run(["git", "-C", wt, "init", "-q"], check=True)
        jsonl(os.path.join(self.home, ".pi/agent/sessions/--x--/2026_pi.jsonl"), omp_entries(wt, "pi-1"))
        app = os.path.join(self.home, "app")
        with mock.patch.dict(os.environ, HERDR_APP_HOME=app):
            first = scan.scan(self.home)["sessions"][0]
            shutil.rmtree(wt)
            again = scan.scan(self.home)["sessions"][0]
        self.assertEqual((again["repo"], again["where"]), (wt, first["where"]))
        self.assertEqual(first["repo"], wt)

    def test_a_failed_save_keeps_the_scan(self):
        jsonl(os.path.join(self.home, ".pi/agent/sessions/--x--/2026_pi.jsonl"), omp_entries(self.repo, "pi-1"))
        with mock.patch.dict(os.environ, HERDR_APP_HOME=os.path.join(self.home, "app")), \
                mock.patch.object(repos, "save", side_effect=OSError("disk full")), \
                mock.patch("sys.stderr", new=__import__("io").StringIO()):
            self.assertEqual(scan.scan(self.home)["sessions"][0]["repo"], self.repo)


if __name__ == "__main__":
    unittest.main()
