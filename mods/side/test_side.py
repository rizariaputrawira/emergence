import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import host  # noqa: E402
import side  # noqa: E402
from adapters import ADAPTERS  # noqa: E402

PS = """  100     1 ttys003  -zsh
  200   100 ttys003  sh -c claude
  300   200 ttys003  /x/claude --model opus
  400     1 ??       unrelated
"""


def env(home="/nonexistent", run=None, procs=None):
    return side.Env(home=home, run=run or (lambda argv: (1, "")), procs=procs or (lambda pid: []))


class ProtocolTest(unittest.TestCase):
    def test_error_shape(self):
        r = side.handle("nope", {}, env())
        self.assertEqual(r["error"]["code"], "unknown-op")
        self.assertTrue(r["error"]["message"])
        self.assertEqual(side.handle("locate", {"harness": "zzz"}, env())["error"]["code"], "unknown-harness")

    def test_cli_roundtrip(self):
        out = subprocess.run([sys.executable, os.path.join(HERE, "side.py"), "locate", "--json", '{"harness":"zzz"}'],
                             capture_output=True, text=True)
        self.assertEqual(out.returncode, 0)  # always 0: the mod reads one shape
        self.assertEqual(json.loads(out.stdout)["error"]["code"], "unknown-harness")

    def test_procs_tree(self):
        tree = side.procs_from(PS, 100)
        self.assertEqual([p.pid for p in tree], [100, 200, 300])
        self.assertEqual(tree[2].args, ["/x/claude", "--model", "opus"])
        self.assertEqual(tree[0].tty, "ttys003")

    def test_exception_becomes_error(self):
        def boom(argv):
            raise RuntimeError("kaboom")
        orig = ADAPTERS["claude"].locate
        ADAPTERS["claude"].locate = lambda req, env: boom([])
        try:
            r = side.handle("locate", {"harness": "claude"}, env())
        finally:
            ADAPTERS["claude"].locate = orig
        self.assertEqual(r["error"]["code"], "internal")
        self.assertIn("kaboom", r["error"]["message"])


INSTR = "Answer and explain; don't edit files. Files may have changed since this point."
FIX = os.path.join(HERE, "fixtures")
TRANSCRIPT = os.path.join(FIX, "claude", "2.1.325", "transcript.jsonl")
claude = ADAPTERS["claude"]


def claude_home(tmp, pid, transcript=True):
    """A home whose ~/.claude/sessions/<pid>.json is the 2.1.325 fixture, and (unless a fresh claude that hasn't been
    asked anything yet) its transcript under ~/.claude/projects/."""
    d = os.path.join(tmp, ".claude", "sessions")
    os.makedirs(d)
    with open(os.path.join(FIX, "claude", "2.1.325", "sessions", "4242.json")) as f:
        data = json.load(f)
    with open(os.path.join(d, f"{pid}.json"), "w") as f:
        json.dump({**data, "pid": pid}, f)
    if transcript:
        proj = os.path.join(tmp, ".claude", "projects", "-w-margo")
        os.makedirs(proj)
        shutil.copy(TRANSCRIPT, os.path.join(proj, f"{data['sessionId']}.jsonl"))
    return tmp


CLAUDE_SID = "11111111-2222-3333-4444-555555555555"


class ClaudeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.bin = self.executable(Path(self.tmp, "PATH with spaces"))
        self.absolute = self.bin if os.name == "nt" else self.executable(Path(self.tmp, "another installation"))
        env_patch = patch.dict(os.environ, {"PATH": str(self.bin.parent), "CLAUDE_CONFIG_DIR": ""})
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.tree = [side.Proc(100, ["-zsh"]), side.Proc(200, ["sh", "-c", "claude"]),
                     side.Proc(300, [str(self.absolute), "--model", "opus", "--effort", "high",
                                     "--dangerously-skip-permissions", "-c"])]

    @staticmethod
    def executable(folder):
        folder.mkdir(parents=True, exist_ok=True)
        exe = folder / ("claude.exe" if os.name == "nt" else "claude")
        exe.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        exe.chmod(0o700)
        return exe

    def test_locate_walks_children(self):
        e = env(home=claude_home(self.tmp, 300), procs=lambda pid: self.tree)
        r = side.handle("locate", {"harness": "claude", "pid": 100, "cwd": "/w/margo"}, e)
        self.assertEqual(r["session"], {"harness": "claude", "id": "11111111-2222-3333-4444-555555555555",
                                        "cwd": "/w/margo"})
        self.assertEqual(r["confidence"], "exact")

    def test_copy_fresh_claude_without_transcript(self):
        # a claude writes sessions/<pid>.json at start but its transcript only at the first prompt: nothing to copy yet
        e = env(home=claude_home(self.tmp, 300, transcript=False), procs=lambda pid: self.tree)
        session = {"harness": "claude", "id": CLAUDE_SID, "cwd": "/w/margo"}
        with patch.object(claude, "launch_prefix", side_effect=AssertionError("no transcript to launch")):
            r = side.handle("copy", {"session": session, "pid": 100, "dataDir": os.path.join(self.tmp, "data")}, e)
        self.assertEqual(r["error"]["code"], "not-found")

    def test_locate_no_session_file(self):
        e = env(home=self.tmp, procs=lambda pid: self.tree)
        r = side.handle("locate", {"harness": "claude", "pid": 100, "cwd": "/w/margo"}, e)
        self.assertEqual(r["error"]["code"], "not-found")

    def copy(self):
        e = env(home=claude_home(self.tmp, 300), procs=lambda pid: self.tree)
        session = {"harness": "claude", "id": CLAUDE_SID, "cwd": "/w/margo"}
        return side.handle("copy", {"session": session, "pid": 100,
                                    "dataDir": os.path.join(self.tmp, "data")}, e)

    def test_render_skips_noise(self):
        with open(TRANSCRIPT) as f:
            es, summary = claude.entries(f)
        texts = " ".join(t for _, t in es)
        self.assertNotIn("thinking", texts)
        for noise in ("<command-name>", "META", "SIDECHAIN", "TOOL_RESULT", "SUMMARY"):
            self.assertNotIn(noise, texts)
        self.assertIn(("agent", "[used Read]"), es)
        self.assertEqual(es[0], ("user", "FIRST QUESTION about margo"))
        self.assertEqual(es[-1], ("agent", "LAST ANSWER"))
        self.assertEqual(summary, "SUMMARY of earlier work")

    def test_recent_cuts_at_user(self):
        es = [("user", "a" * 10), ("agent", "b" * 10), ("user", "c" * 10), ("agent", "d" * 10)]
        self.assertEqual(claude.recent(es, cap=25), es[2:])

    def test_background_one_huge_exchange(self):
        es = [("user", "q"), ("agent", "x" * 100)]
        self.assertEqual(claude.recent(es, cap=30), [("agent", "x" * 30)])

    def test_copy_is_a_read_only_fresh_session(self):
        r = self.copy()
        argv = r["launch"]["argv"]
        self.assertEqual(argv[:4], [str(self.absolute), "--permission-mode", "plan", "--append-system-prompt-file"])
        self.assertEqual(argv[5:], ["--model", "opus", "--effort", "high"])
        self.assertNotIn("--dangerously-skip-permissions", argv)
        self.assertNotIn("--resume", argv)
        self.assertNotIn("--fork-session", argv)
        self.assertEqual(r["launch"]["cwd"], "/w/margo")
        with open(argv[4]) as f:
            bg = f.read()
        conv = os.path.join(os.path.dirname(argv[4]), "conversation.md")
        self.assertIn(INSTR, bg)
        self.assertIn("SUMMARY of earlier work", bg)
        self.assertIn(conv, bg)
        self.assertIn("LAST QUESTION", bg)
        with open(conv) as f:
            self.assertIn("FIRST QUESTION about margo", f.read())

    def test_background_mid_work_keeps_the_question(self):
        # pressed mid-work: the last entry is a tool marker and no user-start tail fits; keep as much as fits instead
        es = [("user", "the question"), ("agent", "x" * 100), ("agent", "[used Bash]")]
        r = claude.recent(es, cap=50)
        self.assertEqual(r[-1], ("agent", "[used Bash]"))
        self.assertEqual(sum(len(t) for _, t in r), 50)
        self.assertGreater(len(r), 1)

    @unittest.skipUnless(os.name == "posix", "POSIX permission bits")
    def test_chat_files_private(self):
        argv = self.copy()["launch"]["argv"]
        d = os.path.dirname(argv[4])
        self.assertEqual(os.stat(d).st_mode & 0o777, 0o700)
        for f in ("background.md", "conversation.md"):
            self.assertEqual(os.stat(os.path.join(d, f)).st_mode & 0o777, 0o600)

    def test_old_chats_trimmed(self):
        for i in range(25):
            os.makedirs(os.path.join(self.tmp, "data", "chats", f"{1000 + i}-old"))
        self.copy()
        self.assertEqual(len(os.listdir(os.path.join(self.tmp, "data", "chats"))), 20)

    def fresh(self, tree):
        e = env(home=claude_home(self.tmp, 300), procs=lambda pid: tree)
        session = {"harness": "claude", "id": "11111111-2222-3333-4444-555555555555", "cwd": "/w"}
        return side.handle("copy", {"session": session, "pid": 100,
                                    "dataDir": os.path.join(self.tmp, "data")}, e)["launch"]["argv"]

    def test_copy_carries_equals_form(self):
        argv = self.fresh(self.tree[:2] + [side.Proc(300, ["claude", "--effort=high", "--settings", "x.json"], "ttys003")])
        self.assertEqual([argv[:4], argv[5:]], [[str(self.bin), "--permission-mode", "plan", "--append-system-prompt-file"], ["--effort=high"]])

    def test_copy_spaced_path_falls_back(self):
        # ps splits "/Users/x/Library/Application Support/Claude/claude" on its space: not a program to run
        argv = self.fresh(self.tree[:2] + [side.Proc(300, ["/no/such/Application", "Support/Claude/claude", "--model", "opus"])])
        self.assertEqual(argv[:2], [str(self.bin), "--permission-mode"])

    def test_missing_binary_leaves_no_private_copy(self):
        self.bin.unlink()
        self.tree[2] = side.Proc(300, [str(Path(sys.executable).with_name("node"))])
        result = self.copy()
        self.assertEqual(result, {"error": {"code": "missing-cli", "message":
            "Claude Code isn't available here. Install Claude Code in Herdr's selected environment and restart Herdr."}})
        self.assertFalse(Path(self.tmp, "data").exists())

    def test_node_backed_session_uses_claude_entry_point(self):
        argv = self.fresh(self.tree[:2] + [side.Proc(300, ["node", "/opt/claude/cli.js", "--model", "opus"])])
        self.assertEqual(argv[0], str(self.bin))
        self.assertEqual(argv[5:], ["--model", "opus"])

    def test_home_launcher_when_path_is_missing(self):
        self.bin.unlink()
        local = self.executable(Path(self.tmp, ".local", "bin"))
        self.assertEqual(claude.launch_prefix(["node"], self.tmp), [str(local)])
        if os.name == "posix":
            local.chmod(0o600)
            self.assertEqual(claude.launch_prefix(["node"], self.tmp), [])

    def test_copy_only_reads_the_session_still_owned_by_the_pane(self):
        home = claude_home(self.tmp, 300)
        e = env(home=home, procs=lambda pid: self.tree)
        req = {"harness": "claude", "pid": 100}
        found = side.handle("locate", req, e)
        copied = {"session": found["session"], "pid": 100, "dataDir": os.path.join(home, "data")}
        record = Path(home, ".claude", "sessions", "300.json")
        record.write_text(json.dumps({"sessionId": "other-session", "pid": 300}), encoding="utf-8")
        self.assertEqual(side.handle("copy", copied, e)["error"]["code"], "not-found")
        for sid in ("../other", CLAUDE_SID + "\n", [], None):
            record.write_text(json.dumps({"sessionId": sid, "pid": 300}), encoding="utf-8")
            self.assertEqual(side.handle("locate", req, e)["error"]["code"], "not-found")
        record.write_text(json.dumps({"sessionId": CLAUDE_SID, "pid": 301}), encoding="utf-8")
        self.assertEqual(side.handle("copy", copied, e)["error"]["code"], "not-found")
        record.write_text(json.dumps({"sessionId": CLAUDE_SID, "pid": 300}), encoding="utf-8")
        self.assertEqual(side.handle("copy", {**copied, "pid": None}, e)["error"]["code"], "not-found")
        record.unlink()
        self.assertEqual(side.handle("copy", copied, e)["error"]["code"], "not-found")
        self.assertFalse(Path(home, "data").exists())

    @unittest.skipUnless(sys.platform == "win32", "native Windows PATH and npm layout")
    def test_windows_npm_shim_is_only_a_locator(self):
        npm = self.bin.parent
        cwd = Path(self.tmp, "terminal cwd")
        self.executable(cwd)
        self.bin.unlink()
        shim = npm / "claude.cmd"
        shim.write_text("do not execute this", encoding="utf-8")
        cli = npm / "node_modules" / "@anthropic-ai" / "claude-code" / "cli.js"
        node = npm / "node.exe"
        old = os.getcwd()
        os.chdir(cwd)
        try:
            with patch.dict(os.environ, {"PATH": os.pathsep.join(("", ".", str(cwd), str(npm)))}):
                self.assertEqual(claude.launch_prefix([], self.tmp), [])
                cli.parent.mkdir(parents=True)
                cli.touch()
                self.assertEqual(claude.launch_prefix([], self.tmp), [])
                node.touch()
                self.assertEqual(claude.launch_prefix([], self.tmp), [str(node), str(cli)])
                node.unlink()
                other = Path(self.tmp, "Node install")
                other.mkdir()
                node = other / "node.exe"
                node.touch()
                os.environ["PATH"] += os.pathsep + str(other)
                self.assertEqual(claude.launch_prefix([], self.tmp), [str(node), str(cli)])
                local = self.executable(Path(self.tmp, ".local", "bin"))
                self.assertEqual(claude.launch_prefix([], self.tmp), [str(local)])
                self.executable(npm)
                self.assertEqual(claude.launch_prefix([], self.tmp), [str(self.bin)])
        finally:
            os.chdir(old)

OC = os.path.join(FIX, "opencode", "2.3.0")


def oc_fixture(name):
    with open(os.path.join(OC, name)) as f:
        return f.read()


OC_TREE = [side.Proc(100, ["-zsh"], "ttys004"), side.Proc(200, ["opencode"], "ttys004")]
OC_DIR = "/w/fastapi"


class OpenCodeTest(unittest.TestCase):
    def test_locate_exact_from_args(self):
        calls = []
        tree = [OC_TREE[0], side.Proc(200, ["opencode", "-s", "ses_abc"], "ttys004")]
        e = env(procs=lambda pid: tree, run=lambda argv: calls.append(argv) or (1, ""))
        r = side.handle("locate", {"harness": "opencode", "pid": 100, "cwd": OC_DIR}, e)
        self.assertEqual(r["session"], {"harness": "opencode", "id": "ses_abc", "cwd": OC_DIR})
        self.assertEqual(r["confidence"], "exact")
        self.assertEqual(calls, [])

    def test_locate_guess_newest(self):
        listed = json.loads(oc_fixture("session_list.json"))
        listed["data"].reverse()  # newest by time, not by position
        calls = []
        e = env(procs=lambda pid: OC_TREE, run=lambda argv: calls.append(argv) or (0, json.dumps(listed)))
        r = side.handle("locate", {"harness": "opencode", "pid": 100, "cwd": OC_DIR}, e)
        # the two newest rows are copies (their "fork" is set; a side chat makes those): the newest original wins
        self.assertEqual(r["session"]["id"], "ses_4984b977affeYyauIS5ge2WHJ8")
        self.assertEqual(r["confidence"], "guess")
        self.assertEqual(calls, [["opencode", "api", "session.list", "--param", f"directory={OC_DIR}"]])

    def test_locate_no_sessions(self):
        e = env(procs=lambda pid: OC_TREE, run=lambda argv: (0, json.dumps({"data": [], "cursor": {}})))
        r = side.handle("locate", {"harness": "opencode", "pid": 100, "cwd": OC_DIR}, e)
        self.assertEqual(r["error"]["code"], "not-found")

    def test_copy_forks_then_opens(self):
        calls = []
        e = env(run=lambda argv: calls.append(argv) or (0, oc_fixture("session_fork.json")))
        session = {"harness": "opencode", "id": "ses_4a04ddc87ffeQf2Y1N6phGn5ee", "cwd": OC_DIR}
        r = side.handle("copy", {"session": session, "pid": 100}, e)
        self.assertEqual(calls, [["opencode", "api", "session.fork", "--param",
                                  "sessionID=ses_4a04ddc87ffeQf2Y1N6phGn5ee", "-d", "{}"]])
        # always: OpenCode's read-only plan agent, which only `opencode mini` can be started with
        self.assertEqual(r["launch"], {"argv": ["opencode", "mini", "--agent", "plan", "-s", "ses_e214046b1ffe3mxz4AIx9i2lpk", "--no-replay"],
                                       "cwd": OC_DIR})
        self.assertNotIn("note", r)  # no edit mode to warn about

    def test_locate_only_copies_left(self):
        listed = {"data": [r for r in json.loads(oc_fixture("session_list.json"))["data"] if r.get("fork")], "cursor": {}}
        e = env(procs=lambda pid: OC_TREE, run=lambda argv: (0, json.dumps(listed)))
        r = side.handle("locate", {"harness": "opencode", "pid": 100, "cwd": OC_DIR}, e)
        self.assertEqual(r["session"]["id"], "ses_e216a49d7ffeg0NDXLBEctOR0x")  # better a copy than nothing

    def test_copy_fork_fails(self):
        body = json.loads(oc_fixture("session_fork_400.json"))  # what the API answers without a body
        e = env(run=lambda argv: (1, f"HTTP 400 Bad Request {body['message']}"))
        session = {"harness": "opencode", "id": "ses_x", "cwd": OC_DIR}
        r = side.handle("copy", {"session": session, "pid": 100}, e)
        self.assertEqual(r["error"]["code"], "copy-failed")
        self.assertIn("HTTP 400", r["error"]["message"])


class CodexTest(unittest.TestCase):
    """Codex: the rollout its process holds open, past its sub-agents'; a side chat is `codex fork` of that session,
    in Codex's read-only sandbox."""
    TID = "01a26bc6-7654-7d12-b207-7b0aba25a24f"

    def setUp(self):
        import tempfile
        self.home = os.path.realpath(tempfile.mkdtemp())
        day = os.path.join(self.home, ".codex", "sessions", "2026", "12", "12")
        os.makedirs(day)
        self.main = os.path.join(day, f"rollout-2026-12-12T19-41-38-{self.TID}.jsonl")
        self.sub = os.path.join(day, "rollout-2026-12-12T19-41-57-01a26bc6-c291.jsonl")
        for path, tid, source in ((self.main, self.TID, "cli"), (self.sub, "01a26bc6-c291", {"subagent": {"thread_spawn": {"parent_thread_id": self.TID}}})):
            with open(path, "w") as f:
                f.write(json.dumps({"type": "session_meta", "payload": {"id": tid, "cwd": "/w", "source": source}}) + "\n")
        self.tree = [side.Proc(100, ["-zsh"], "ttys005"), side.Proc(200, ["/opt/homebrew/bin/codex", "-m", "gpt-6-luna"], "ttys005"),
                     side.Proc(300, ["npm", "exec", "@playwright/mcp"], "ttys005")]

    def locate(self, files):
        calls = []
        out = "".join(f"p200\nn{f}\n" for f in files)
        e = env(self.home, run=lambda argv: calls.append(argv) or (0, out), procs=lambda pid: self.tree)
        return side.handle("locate", {"harness": "codex", "pid": 100, "cwd": "/w"}, e), calls

    def test_locate_the_rollout_its_process_holds_open(self):
        r, calls = self.locate([self.sub, self.main, "/dev/null"])
        self.assertEqual(r["session"], {"harness": "codex", "id": self.TID, "file": self.main, "cwd": "/w"})
        self.assertEqual(r["confidence"], "exact")
        self.assertEqual(calls, [["lsof", "-nP", "-Fn", "-p", "200"]])  # only its codex process: an MCP server's files aren't its

    def test_locate_none_or_two_of_its_own(self):
        self.assertEqual(self.locate([])[0]["error"]["code"], "not-found")
        other = self.main.replace(self.TID, "01a26bc6-0000")
        with open(other, "w") as f:
            f.write(json.dumps({"type": "session_meta", "payload": {"id": "01a26bc6-0000", "source": "cli"}}) + "\n")
        self.assertEqual(self.locate([self.main, other])[0]["error"]["code"], "not-found")  # never a guess
        self.assertEqual(self.locate([os.path.join(self.home, "rollout-x.jsonl")])[0]["error"]["code"], "not-found")

    def test_copy_forks_it_read_only(self):
        session = {"harness": "codex", "id": self.TID, "file": self.main, "cwd": "/w"}
        r = side.handle("copy", {"session": session, "pid": 100}, env(self.home))
        self.assertEqual(r["launch"], {"argv": ["codex", "fork", "--sandbox", "read-only", "-C", "/w", self.TID], "cwd": "/w"})
        with open(self.main, "a") as f:  # the model its last turn used: the copy talks to the same one
            for m in ("gpt-6.1-sol", "gpt-6-luna"):
                f.write(json.dumps({"type": "turn_context", "payload": {"model": m, "effort": "high"}}) + "\n")
            f.write(json.dumps({"type": "turn_context", "payload": {"model": "--yolo"}}) + "\n")  # not a model name: ignored
        r = side.handle("copy", {"session": session, "pid": 100}, env(self.home))
        self.assertEqual(r["launch"]["argv"], ["codex", "fork", "--sandbox", "read-only", "-m", "gpt-6-luna", "-C", "/w", self.TID])
        bad = side.handle("copy", {"session": {**session, "id": "--dangerously-bypass-approvals-and-sandbox"}, "pid": 100}, env(self.home))
        self.assertEqual(bad["error"]["code"], "bad-request")  # only a thread id goes into its argv


PI_FIX = os.path.join(FIX, "pi-format", "session.jsonl")
PI_SID = "01a1e1d5-0000-0000-0000-000000000001"
PI_NAME = f"2026-11-16T00-49-57-417Z_{PI_SID}.jsonl"


class PiFormatTest(unittest.TestCase):
    def test_entries_follow_the_active_branch(self):
        from adapters import pi_format
        with open(PI_FIX) as f:
            es, summary = pi_format.entries(f)
        self.assertEqual(es, [("user", "FIRST QUESTION about pi"), ("agent", "first answer"), ("agent", "[used read]"),
                              ("user", "LAST QUESTION"), ("agent", "LAST ANSWER")])
        self.assertEqual(summary, "SUMMARY of earlier work")

    def test_model_flags_both_formats(self):
        from adapters import pi_format
        omp = ['{"type":"model_change","id":"m","parentId":null,"model":"openai/gpt-5.5"}']
        self.assertEqual(pi_format.model_flags(omp), ["--model", "openai/gpt-5.5"])
        with open(PI_FIX) as f:
            self.assertEqual(pi_format.model_flags(f), ["--model", "anthropic/claude-opus-5-5", "--thinking", "high"])

    def test_entries_empty_file(self):
        from adapters import pi_format
        self.assertEqual(pi_format.entries([]), ([], None))


def pi_home(tmp, cwd="/w/pi"):
    d = os.path.join(tmp, ".pi", "agent", "sessions", "--" + cwd.strip("/").replace("/", "-") + "--")
    os.makedirs(d)
    shutil.copy(PI_FIX, os.path.join(d, PI_NAME))
    return d


PI_TREE = [side.Proc(100, ["-zsh"], "ttys005"),
           side.Proc(200, ["node", "/opt/homebrew/bin/pi", "--model", "sonnet", "--tools", "bash", "--thinking=high"], "ttys005")]


class PiTest(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.tmp = tempfile.mkdtemp()

    def locate(self, tree=PI_TREE, cwd="/w/pi"):
        return side.handle("locate", {"harness": "pi", "pid": 100, "cwd": cwd}, env(home=self.tmp, procs=lambda pid: tree))

    def test_locate_guess_newest_in_folder(self):
        d = pi_home(self.tmp)
        old = os.path.join(d, "2026-01-01T00-00-00-000Z_old.jsonl")
        shutil.copy(PI_FIX, old)
        os.utime(old, (1, 1))
        r = self.locate()
        self.assertEqual(r["session"], {"harness": "pi", "id": PI_SID, "file": os.path.join(d, PI_NAME), "cwd": "/w/pi"})
        self.assertEqual(r["confidence"], "guess")

    def test_locate_exact_from_session_arg(self):
        d = pi_home(self.tmp)
        os.utime(os.path.join(d, PI_NAME), (1, 1))
        shutil.copy(PI_FIX, os.path.join(d, "2026-12-01T00-00-00-000Z_newer.jsonl"))
        tree = PI_TREE[:1] + [side.Proc(200, ["pi", "--session", PI_SID[:8]], "ttys005")]
        r = self.locate(tree)
        self.assertEqual((r["session"]["file"], r["confidence"]), (os.path.join(d, PI_NAME), "exact"))

    def test_locate_a_session_prefix_that_matches_several_is_not_found(self):
        d = pi_home(self.tmp)
        shutil.copy(PI_FIX, os.path.join(d, f"2026-12-01T00-00-00-000Z_{PI_SID[:8]}-other.jsonl"))
        tree = PI_TREE[:1] + [side.Proc(200, ["pi", "--session", PI_SID[:8]], "ttys005")]
        self.assertEqual(self.locate(tree), {"error": {"code": "not-found", "message": "several pi sessions match its --session"}})

    def test_locate_nothing_in_folder(self):
        self.assertEqual(self.locate()["error"]["code"], "not-found")

    def copy(self, file=None):
        d = pi_home(self.tmp)
        session = {"harness": "pi", "id": PI_SID, "file": file or os.path.join(d, PI_NAME), "cwd": "/w/pi"}
        return side.handle("copy", {"session": session, "pid": 100,
                                    "dataDir": os.path.join(self.tmp, "data")}, env(home=self.tmp, procs=lambda pid: PI_TREE))

    def test_copy_is_read_only(self):
        r = self.copy()
        argv = r["launch"]["argv"]
        # --no-session: a side chat saves nothing, so it's never the folder's newest session (pi's locate guess)
        self.assertEqual(argv[:3], ["pi", "--no-session", "--append-system-prompt"])
        # the model from the session: a running pi shows only "pi" in ps (process.title), never its flags
        self.assertEqual(argv[4:], ["--tools", "read,grep,find,ls", "--model", "anthropic/claude-opus-5-5", "--thinking", "high"])
        self.assertEqual(r["launch"]["cwd"], "/w/pi")
        self.assertNotIn("note", r)
        with open(argv[3]) as f:
            bg = f.read()
        for want in (INSTR, "SUMMARY of earlier work", "LAST QUESTION"):
            self.assertIn(want, bg)
        self.assertNotIn("ABANDONED", bg)

    def test_copy_session_file_gone(self):
        self.assertEqual(self.copy(file=os.path.join(self.tmp, "gone.jsonl"))["error"]["code"], "not-found")


OMP_TREE = [side.Proc(100, ["-zsh"], "ttys009"), side.Proc(200, ["omp", "--model", "opus", "--profile", "work"], "ttys009")]


class OmpTest(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.tmp = tempfile.mkdtemp()
        self.file = os.path.join(self.tmp, PI_NAME)
        shutil.copy(PI_FIX, self.file)

    def pointer(self, tty, file):
        d = os.path.join(self.tmp, ".omp", "agent", "terminal-sessions")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, tty), "w") as f:
            f.write(f"/w/pi\n{file}\ncwdstat 1 2\n")

    def locate(self):
        return side.handle("locate", {"harness": "omp", "pid": 100, "cwd": "/w/pi"},
                           env(home=self.tmp, procs=lambda pid: OMP_TREE))

    def test_locate_exact_from_terminal_pointer(self):
        self.pointer("ttys009", self.file)
        r = self.locate()
        self.assertEqual(r["session"], {"harness": "omp", "id": PI_SID, "file": self.file, "cwd": "/w/pi"})
        self.assertEqual(r["confidence"], "exact")

    def test_locate_pointer_to_missing_file(self):
        self.pointer("ttys009", os.path.join(self.tmp, "gone.jsonl"))
        self.assertEqual(self.locate()["error"]["code"], "not-found")

    def test_locate_no_pointer(self):
        self.assertEqual(self.locate()["error"]["code"], "not-found")

    def test_copy_is_read_only(self):
        session = {"harness": "omp", "id": PI_SID, "file": self.file, "cwd": "/w/pi"}
        r = side.handle("copy", {"session": session, "pid": 100, "dataDir": os.path.join(self.tmp, "d")},
                        env(home=self.tmp, procs=lambda pid: OMP_TREE))
        argv = r["launch"]["argv"]
        # --no-session also keeps omp's autoResume from opening the agent's own file. omp adds write back to any
        # --tools list (18.20.2): always-ask makes it wait for the person's yes
        self.assertEqual(argv[:3], ["omp", "--no-session", "--append-system-prompt"])
        # no find: omp 18.20.3 refuses to start when its judge model is missing ("Built-in tool unavailable")
        self.assertEqual(argv[4:], ["--tools", "read,grep,glob", "--approval-mode", "always-ask",
                                    "--model", "anthropic/claude-opus-5-5", "--thinking", "high", "--profile", "work"])


class HostTest(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.dir = tempfile.mkdtemp()

    def test_mark_labels_the_slot_while_a_chat_runs(self):
        # the mod's only sign that a chat runs: Herdr keeps an ended agent's report (omp's "idle") on the terminal
        self.assertEqual(host.mark_argv("side-3", True), ["hc", "label", "side-3", "side.chat=on"])
        self.assertEqual(host.mark_argv("side-3", False), ["hc", "label", "side-3", "side.chat="])  # key= removes it

    def test_send_then_take(self):
        host.send("side-2", self.dir, {"argv": ["claude", "--resume", "x"], "cwd": "/w"})
        req_path, _ = host.paths("side-2", self.dir)
        self.assertEqual(host.take(req_path), {"argv": ["claude", "--resume", "x"], "cwd": "/w"})
        self.assertIsNone(host.take(req_path))  # taken once
        self.assertEqual([f for f in os.listdir(self.dir) if f.endswith(".tmp")], [])

    def test_stale_request_is_dropped(self):
        # a request no host picked up (a host that wasn't running): never start an old chat later
        host.send("side-1", self.dir, {"argv": ["claude"], "cwd": "/w"})
        req_path, _ = host.paths("side-1", self.dir)
        old = os.path.getmtime(req_path) - host.STALE_S - 1
        os.utime(req_path, (old, old))
        self.assertIsNone(host.take(req_path))
        self.assertFalse(os.path.exists(req_path))

    def test_corrupt_request_is_dropped(self):
        req_path, _ = host.paths("side-1", self.dir)
        with open(req_path, "w") as f:
            f.write("{nope")
        self.assertIsNone(host.take(req_path))
        self.assertFalse(os.path.exists(req_path))

    def test_host_round_trips_argv_and_reuses_the_slot_after_stop(self):
        slot = "side-1"
        req_path, stop_path = host.paths(slot, self.dir)
        cwd = Path(self.dir, "A folder café")
        cwd.mkdir()
        output = cwd / "reported args.json"
        argv = ["hello world", "茶 'quoted' \"argument\"", "--flag"]
        report = ("import os, sys, json; from pathlib import Path; "
                  "Path(sys.argv[1]).write_text(json.dumps([os.getcwd(), sys.argv[2:]]), encoding='utf-8')")
        host.send(slot, self.dir, {"argv": [sys.executable, "-c", report, str(output), *argv], "cwd": str(cwd)})
        self.assertEqual(host.run(host.take(req_path), stop_path, poll=0.02), 0)
        self.assertEqual(json.loads(output.read_text(encoding="utf-8")), [str(cwd.resolve()), argv])

        stop = ("import sys, time; from pathlib import Path; "
                "Path(sys.argv[1]).touch(); time.sleep(6)")
        host.send(slot, self.dir, {"argv": [sys.executable, "-c", stop, stop_path], "cwd": str(cwd)})
        t = time.monotonic()
        self.assertNotEqual(host.run(host.take(req_path), stop_path, poll=0.02), 0)
        self.assertLess(time.monotonic() - t, 5)
        self.assertFalse(os.path.exists(stop_path))

        output.unlink()
        host.send(slot, self.dir, {"argv": [sys.executable, "-c", report, str(output), "next chat"], "cwd": str(cwd)})
        self.assertEqual(host.run(host.take(req_path), stop_path, poll=0.02), 0)
        self.assertEqual(json.loads(output.read_text(encoding="utf-8")), [str(cwd.resolve()), ["next chat"]])

    def test_run_prints_intro_first(self):
        import contextlib
        import io
        _, stop_path = host.paths("side-1", self.dir)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            host.run({"argv": [sys.executable, "-c", "pass"], "cwd": self.dir, "intro": "INTRO LINE"}, stop_path, poll=0.05)
        self.assertIn("INTRO LINE", out.getvalue())

    def test_a_chat_that_fails_at_once_keeps_its_error_on_screen(self):
        # omp 18.20.3 refused a tool and exited 2 at once; the slot cleared its message and sat on "Opening a side chat…"
        self.assertTrue(host.failed_at_once(2, 0.4))
        self.assertFalse(host.failed_at_once(0, 0.4))  # /exit at once is still an ending
        self.assertFalse(host.failed_at_once(1, 120))  # a chat that ran a while: its error isn't why it never opened

    def test_idle_screen_says_opening(self):
        # an idle slot is only ever seen at a key press, before its chat starts
        self.assertIn("Opening a side chat", host.OPENING)
        self.assertFalse(hasattr(host, "ENDED"))

    def test_broken_code_is_not_ready(self):
        # a half-saved host.py must never replace a running host (it would exit, and Herdr would delete its block)
        good, bad = os.path.join(self.dir, "good.py"), os.path.join(self.dir, "bad.py")
        with open(good, "w") as f:
            f.write("x = 1\n")
        with open(bad, "w") as f:
            f.write("def (:\n")
        self.assertTrue(host.ready(good))
        self.assertFalse(host.ready(bad))
        self.assertFalse(host.ready(os.path.join(self.dir, "gone.py")))

    def test_changed_code_is_noticed(self):
        # an updated host.py restarts the host in place (exec: same terminal, never finished)
        f = os.path.join(self.dir, "host.py")
        open(f, "w").close()
        since = os.path.getmtime(f)
        self.assertFalse(host.changed(f, since))
        os.utime(f, (since + 5, since + 5))
        self.assertTrue(host.changed(f, since))
        self.assertFalse(host.changed(os.path.join(self.dir, "gone.py"), since))


agy_adapter = ADAPTERS["antigravity"]


class AntigravityTest(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.tmp = tempfile.mkdtemp()
        self.root = os.path.join(self.tmp, ".gemini", "antigravity-cli")
        os.makedirs(self.root)

    def _write_transcript(self, cid, rows):
        d = os.path.join(self.root, "brain", cid, ".system_generated", "logs")
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, "transcript.jsonl")
        with open(path, "w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r) + "\n")
        return path

    def test_locate_by_argv_and_lsof(self):
        r = agy_adapter.locate(
            {"harness": "antigravity", "pid": 100, "cwd": "/w/app"},
            env(home=self.tmp, procs=lambda _pid: [side.Proc(100, ["agy", "--conversation", "conv-123"])]),
        )
        self.assertEqual(r["confidence"], "exact")
        self.assertEqual(r["session"]["id"], "conv-123")

        lock = os.path.realpath(os.path.join(self.root, "presence", "conv-456.lock"))
        os.makedirs(os.path.dirname(lock), exist_ok=True)
        open(lock, "w").close()
        r2 = agy_adapter.locate(
            {"harness": "antigravity", "pid": 100, "cwd": "/w/app"},
            env(
                home=self.tmp,
                procs=lambda _pid: [side.Proc(100, ["agy"])],
                run=lambda argv: (0, f"p100\nn{lock}\n"),
            ),
        )
        self.assertEqual(r2["confidence"], "exact")
        self.assertEqual(r2["session"]["id"], "conv-456")

        db2 = os.path.realpath(os.path.join(self.root, "conversations", "conv-789.db"))
        os.makedirs(os.path.dirname(db2), exist_ok=True)
        open(db2, "w").close()
        r_multi = agy_adapter.locate(
            {"harness": "antigravity", "pid": 100, "cwd": "/w/app"},
            env(
                home=self.tmp,
                procs=lambda _pid: [side.Proc(100, ["agy"])],
                run=lambda argv: (0, f"p100\nn{lock}\nn{db2}\n"),
            ),
        )
        self.assertEqual(r_multi["error"]["code"], "not-found")
        self.assertIn("several", r_multi["error"]["message"])

    def test_locate_fallback_db_guess_with_wsl_and_file_uri(self):
        import sqlite3
        cid = "conv-db-1"
        self._write_transcript(cid, [{"type": "USER_INPUT", "source": "USER_EXPLICIT", "content": "hi"}])
        db = os.path.join(self.root, "conversation_summaries.db")
        con = sqlite3.connect(db)
        con.execute(
            "CREATE TABLE conversation_summaries "
            "(conversation_id TEXT PRIMARY KEY, workspace_uris TEXT, last_modified_time TEXT, parent_conversation_id TEXT)"
        )
        con.execute(
            "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)",
            (cid, json.dumps(["file://D:\\user\\repo\\"]), "2026-12-16T00:00:00Z", ""),
        )
        con.commit()
        con.close()

        r = agy_adapter.locate(
            {"harness": "antigravity", "pid": 100, "cwd": "/mnt/d/user/repo"},
            env(home=self.tmp, procs=lambda _pid: [side.Proc(100, ["agy"])]),
        )
        self.assertEqual(r["confidence"], "guess")
        self.assertEqual(r["session"]["id"], cid)

    def test_entries_and_copy_plan_mode(self):
        cid = "conv-copy-1"
        tpath = self._write_transcript(cid, [
            {"type": "USER_INPUT", "source": "USER_EXPLICIT", "content": "<USER_REQUEST>\nExplain this\n</USER_REQUEST>"},
            {"type": "GENERIC", "content": "ignored"},
            {"type": "SYSTEM_MESSAGE", "content": "ignored"},
            {"type": "PLANNER_RESPONSE", "model": "gemini-4-neon-high", "content": "Sure.", "tool_calls": [{"name": "read_file"}]},
            {"type": "CHECKPOINT", "summary": "Earlier summary"},
        ])
        data_dir = os.path.join(self.tmp, "data")
        r = agy_adapter.copy(
            {"session": {"harness": "antigravity", "id": cid, "file": tpath, "cwd": "/w/app"}, "pid": 100, "dataDir": data_dir},
            env(home=self.tmp, procs=lambda _pid: [side.Proc(100, ["agy", "--effort", "high"])]),
        )
        argv = r["launch"]["argv"]
        self.assertEqual(argv[:4], ["agy", "--mode", "plan", "--effort"])
        self.assertIn("high", argv)
        self.assertIn("--model", argv)
        self.assertIn("gemini-4-neon-high", argv)
        self.assertEqual(argv[-2], "-i")
        self.assertIn("background.md", argv[-1])

        bg_files = []
        for root_dir, _dirs, files in os.walk(os.path.join(data_dir, "chats")):
            for name in files:
                if name == "background.md":
                    bg_files.append(os.path.join(root_dir, name))
        self.assertEqual(len(bg_files), 1)
        self.assertEqual(os.stat(bg_files[0]).st_mode & 0o777, 0o600)
        with open(bg_files[0], encoding="utf-8") as f:
            txt = f.read()
        self.assertIn("Explain this", txt)
        self.assertIn("Sure.", txt)
        self.assertIn("[used read_file]", txt)
        self.assertIn("Earlier summary", txt)

        missing = agy_adapter.copy(
            {"session": {"harness": "antigravity", "id": "conv-missing", "cwd": "/w/app"}, "pid": 100, "dataDir": data_dir},
            env(home=self.tmp),
        )
        self.assertEqual(missing["error"]["code"], "not-found")


if __name__ == "__main__":
    unittest.main()
