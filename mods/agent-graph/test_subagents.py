import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
import unittest.mock
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import subagents as sa  # noqa: E402
import transcripts as tr  # noqa: E402
from adapters import claude, omp  # noqa: E402
sys.path.insert(1, os.path.join(HERE, "..", "..", "shared"))
from hostile_repo import programs_run  # noqa: E402

FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "detail.json")

NOW = 1_790_000_000_000  # ms
MIN = 60_000


def iso(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def jsonl(path, entries, mtime=NOW):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a") as f:
        f.write("not json\n")  # malformed lines are skipped
        for e in entries:
            f.write(json.dumps(e) + "\n")
    os.utime(path, (mtime / 1000, mtime / 1000))


def write(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        json.dump(obj, f)


# Claude Code transcript lines.
def use(at, tid, name, inp, cwd="/w"):
    return {"type": "assistant", "timestamp": iso(at), "cwd": cwd,
            "message": {"content": [{"type": "text", "text": "SECRET_PROMPT"}, {"type": "tool_use", "id": tid, "name": name, "input": inp}]}}


def result(at, tid, extra=None):
    return {"type": "user", "timestamp": iso(at), "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "content": "SECRET_OUTPUT"}]},
            **({"toolUseResult": extra} if extra else {})}


# omp session lines.
def call(at, cid, name, args, intent=None):
    return {"type": "message", "timestamp": iso(at), "message": {"role": "assistant", "content": [
        {"type": "toolCall", "id": cid, "name": name, "arguments": args, **({"intent": intent} if intent else {})}]}}


def oresult(at, cid, name, details=None):
    return {"type": "message", "timestamp": iso(at), "message": {"role": "toolResult", "toolCallId": cid, "toolName": name,
                                                              "content": [{"type": "text", "text": "SECRET_OUTPUT"}], "details": details or {}}}


def env(home, procs=None, status=None, now=NOW, penv=None):
    return tr.Env(home=home, app=os.path.join(home, "app"), now=now, procs=procs or (lambda pid: []),
                  git_status=status or (lambda top: None), penv=penv or (lambda pid: ""))


# An assistant record as Claude Code writes it: one content block per record, the message's usage on each.
def msg(at, mid, model="claude-opus-5-5", usage=None, tool=None, sid=None, kind="assistant"):
    u = usage if usage is not None else {"input_tokens": 1_000_000}
    content = [{"type": "tool_use", "id": tool, "name": "Bash", "input": {"command": "SECRET_CMD"}}] if tool else [{"type": "text", "text": "SECRET_PROMPT"}]
    return {"type": kind, "timestamp": iso(at), **({"sessionId": sid} if sid else {}),
            "message": {"id": mid, "model": model, "usage": u, "content": content}}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = os.path.realpath(self.tmp.name)
        self.wt = os.path.join(self.home, "repo")
        os.makedirs(self.wt)

    def tearDown(self):
        self.tmp.cleanup()


class ClaudeTest(Base):
    def claude(self, sid="S1"):
        write(os.path.join(self.home, ".claude", "sessions", "300.json"), {"sessionId": sid, "cwd": self.wt})
        self.proj = os.path.join(self.home, ".claude", "projects", "-repo")
        self.subs = os.path.join(self.proj, sid, "subagents")
        return lambda pid: [tr.Proc(100, "ttys001"), tr.Proc(300, "ttys001")] if pid == 100 else []

    def run_scan(self, procs, status=None, now=NOW):
        req = [{"address": "t1", "pid": 100, "harness": "claude", "top": self.wt}]
        return sa.scan(req, env(self.home, procs, status, now))["agents"]["t1"]

    def test_running_subagent_action_and_edits(self):
        procs = self.claude()
        f = lambda n: os.path.join(self.wt, n)
        write(os.path.join(self.subs, "agent-a1.meta.json"), {"description": "Run the tests", "agentType": "general-purpose"})
        jsonl(os.path.join(self.subs, "agent-a1.jsonl"), [
            use(NOW - 5 * MIN, "u1", "Edit", {"file_path": f("a.py"), "old_string": "x", "new_string": "SECRET_EDIT"}),
            result(NOW - 5 * MIN, "u1"),
            use(NOW - 4 * MIN, "u2", "Write", {"file_path": f("b.py"), "content": "SECRET_CONTENT"}),
            result(NOW - 4 * MIN, "u2"),
            use(NOW - 3 * MIN, "u3", "Bash", {"command": "SECRET_CMD sed -i", "description": "Rename the helper"}),
            result(NOW - 3 * MIN, "u3", {"stdout": "", "bashEditDiff": {"files": [{"filePath": f("c.py"), "hunks": []}], "changedFiles": [f("d.py")]}}),
            use(NOW - 2 * MIN, "u4", "Bash", {"command": "SECRET_CMD pytest", "description": "Run the tests"}),
        ])
        out = self.run_scan(procs, status=lambda top: " M a.py\0?? c.py\0" if top == self.wt else None)
        [s] = out["subagents"]
        self.assertEqual((s["id"], s["title"], s["running"], s["action"]), ("a1", "Run the tests", True, "Run the tests"))
        self.assertEqual([e["rel"] for e in s["edited"]], ["c.py", "d.py", "b.py", "a.py"])  # newest first
        self.assertEqual({e["rel"]: e["dirty"] for e in s["edited"]}, {"a.py": True, "b.py": False, "c.py": True, "d.py": False})
        self.assertIsNone(s["worktree"])
        text = json.dumps(out)
        for secret in ("SECRET_PROMPT", "SECRET_OUTPUT", "SECRET_EDIT", "SECRET_CONTENT", "SECRET_CMD"):
            self.assertNotIn(secret, text)  # file paths and Bash descriptions only

    def test_labels_without_description(self):
        self.assertEqual(claude.claude_label("Bash", {"command": "rm -rf SECRET"}), "Running a command")
        self.assertEqual(claude.claude_label("Read", {"file_path": "/w/x/lib.js"}), "Read lib.js")
        self.assertEqual(claude.claude_label("Edit", {"file_path": "/w/main.js"}), "Edit main.js")
        self.assertEqual(claude.claude_label("mcp__srv__do_thing", {}), "do_thing")
        self.assertEqual(claude.claude_label("Grep", {"pattern": "SECRET"}), "Search")

    def test_history_and_stale(self):
        procs = self.claude()
        write(os.path.join(self.subs, "agent-done.meta.json"), {"description": "Done one", "finished": True})
        jsonl(os.path.join(self.subs, "agent-done.jsonl"), [use(NOW - 20 * MIN, "u1", "Bash", {"command": "x"})], mtime=NOW - 20 * MIN)
        write(os.path.join(self.subs, "agent-old.meta.json"), {"description": "Old one", "finished": True})
        jsonl(os.path.join(self.subs, "agent-old.jsonl"), [], mtime=NOW - 45 * MIN)
        write(os.path.join(self.subs, "agent-stale.meta.json"), {"description": "Stale one"})  # never finished, idle 12 min
        jsonl(os.path.join(self.subs, "agent-stale.jsonl"), [use(NOW - 12 * MIN, "u1", "Bash", {"command": "x"})], mtime=NOW - 12 * MIN)
        os.makedirs(os.path.join(self.subs, "workflows"))  # Claude keeps other things here
        subs = {s["id"]: s for s in self.run_scan(procs)["subagents"]}
        self.assertEqual(set(subs), {"done", "old", "stale"})  # every sub-agent the session ran, however old
        self.assertFalse(subs["done"]["running"])
        self.assertIsNone(subs["done"]["action"])
        self.assertFalse(subs["stale"]["running"])
        self.assertEqual(subs["done"]["updatedAt"], NOW - 20 * MIN)
        self.assertEqual((subs["old"]["finishedAt"], subs["stale"]["finishedAt"]), (NOW - 45 * MIN, NOW - 12 * MIN))

    def test_isolated_worktree_and_incremental_reads(self):
        procs = self.claude()
        iso_wt = os.path.join(self.home, "wt2")
        os.makedirs(iso_wt)
        write(os.path.join(self.subs, "agent-b.meta.json"), {"description": "Isolated", "worktreePath": iso_wt})
        log = os.path.join(self.subs, "agent-b.jsonl")
        jsonl(log, [use(NOW - 3 * MIN, "u1", "Edit", {"file_path": os.path.join(iso_wt, "x.py")}), result(NOW - 3 * MIN, "u1")])
        status = lambda top: " M x.py\0 M y.py\0" if top == iso_wt else None
        [s] = self.run_scan(procs, status)["subagents"]
        self.assertEqual((s["worktree"], s["action"], [e["rel"] for e in s["edited"]]), (iso_wt, None, ["x.py"]))
        # The next run reads only what was appended, and keeps what it learned before (edits, the call in flight).
        with open(log, "a") as f:
            f.write(json.dumps(use(NOW - 1 * MIN, "u2", "Edit", {"file_path": os.path.join(iso_wt, "y.py")})) + "\n")
            f.write('{"type": "assistant", "half a li')  # a line still being written waits for the next run
        os.utime(log, (NOW / 1000, NOW / 1000))
        [s] = self.run_scan(procs, status)["subagents"]
        self.assertEqual([e["rel"] for e in s["edited"]], ["y.py", "x.py"])
        self.assertEqual(s["action"], "Edit y.py")
        self.assertTrue(all(e["dirty"] for e in s["edited"]))

    def test_main_agent_recent_edits(self):
        procs = self.claude()
        jsonl(os.path.join(self.proj, "S1.jsonl"), [
            use(NOW - 50 * MIN, "u0", "Edit", {"file_path": os.path.join(self.wt, "old.py")}),
            use(NOW - 2 * MIN, "u1", "Edit", {"file_path": os.path.join(self.wt, "a.py")}),
        ])
        out = self.run_scan(procs)
        self.assertEqual([e["rel"] for e in out["edited"]], ["a.py"])  # the last 30 min only
        self.assertEqual(out["subagents"], [])

    def test_own_transcript_first_read_from_its_tail(self):
        procs = self.claude()
        log = os.path.join(self.proj, "S1.jsonl")
        jsonl(log, [use(NOW - 3 * MIN, "u0", "Edit", {"file_path": os.path.join(self.wt, "early.py")})]
              + [{"type": "attachment", "pad": "x" * 200}] * 5
              + [use(NOW - 2 * MIN, "u1", "Edit", {"file_path": os.path.join(self.wt, "late.py")})])
        tail, tr.TAIL = tr.TAIL, 400
        try:
            out = self.run_scan(procs)
        finally:
            tr.TAIL = tail
        self.assertEqual([e["rel"] for e in out["edited"]], ["late.py"])

    def test_no_session_is_empty_not_error(self):
        out = sa.scan([{"address": "t1", "pid": 5, "harness": "claude"}], env(self.home))
        self.assertEqual(out["agents"]["t1"], {"edited": [], "subagents": [], "shells": [], "tools": 0, "tokens": 0, "cost": None, "costKind": None})

    def test_metrics_dedupe_by_message_and_call(self):
        procs = self.claude()
        write(os.path.join(self.subs, "agent-m.meta.json"), {"description": "Metered"})
        jsonl(os.path.join(self.subs, "agent-m.jsonl"), [
            msg(NOW - 3 * MIN, "m1", tool="c1"),  # one message, written once per block: two calls, one cost
            msg(NOW - 3 * MIN, "m1", tool="c2"),
            msg(NOW - 3 * MIN, "m1", tool="c2"),  # the same call again: once
            msg(NOW - 2 * MIN, "m2", usage={"output_tokens": 100_000}),
            msg(NOW - 2 * MIN, "m2", usage={"output_tokens": 200_000}),  # streamed: the last usage wins
            msg(NOW - 2 * MIN, "m9", tool="c9", kind="api-request-blob"),  # repeats calls; never counted
            msg(NOW - 1 * MIN, "m3", model="<synthetic>", usage={"output_tokens": 5}),  # no request, no cost
        ])
        [s] = self.run_scan(procs)["subagents"]
        self.assertEqual((s["tools"], s["tokens"]), (2, 1_200_000))
        self.assertAlmostEqual(s["cost"], 4 + 4)  # 1M input at $4 + 200k output at $20
        self.assertEqual(s["costKind"], "estimate")
        # A repeat far down the log, read in a later run, still counts once.
        with open(os.path.join(self.subs, "agent-m.jsonl"), "a") as f:
            f.write(json.dumps(msg(NOW, "m1", tool="c1")) + "\n" + json.dumps(msg(NOW, "m4", usage={"input_tokens": 10}, tool="c4")) + "\n")
        [s] = self.run_scan(procs)["subagents"]
        self.assertEqual((s["tools"], s["tokens"]), (3, 1_200_010))

    def test_advisor_requests_count(self):
        procs = self.claude()
        write(os.path.join(self.subs, "agent-v.meta.json"), {"description": "Advised"})
        adv = {"type": "advisor_message", "model": "claude-fable-5-2", "input_tokens": 1_000_000, "output_tokens": 0}
        jsonl(os.path.join(self.subs, "agent-v.jsonl"), [msg(NOW - 1 * MIN, "m1", usage={"input_tokens": 1_000_000, "iterations": [
            {"type": "message", "input_tokens": 1_000_000}, adv]})])
        [s] = self.run_scan(procs)["subagents"]
        self.assertEqual(s["tokens"], 2_000_000)  # the executor's own iteration is the message's usage already
        self.assertAlmostEqual(s["cost"], 4 + 8)

    def test_unknown_model_shows_tokens_not_cost(self):
        procs = self.claude()
        write(os.path.join(self.subs, "agent-u.meta.json"), {"description": "Unknown"})
        jsonl(os.path.join(self.subs, "agent-u.jsonl"), [msg(NOW - 1 * MIN, "m1"), msg(NOW - 1 * MIN, "m2", model="claude-next-9")])
        [s] = self.run_scan(procs)["subagents"]
        self.assertEqual((s["tokens"], s["cost"], s["costKind"]), (2_000_000, None, None))

    def test_main_transcript_counts_its_own_session_whole(self):
        procs = self.claude()
        log = os.path.join(self.proj, "S1.jsonl")
        jsonl(log, [msg(NOW - 90 * MIN, "m0", sid="S1", tool="c0")]  # before the tail: still counted
              + [{"type": "attachment", "pad": "x" * 200}] * 5
              + [msg(NOW - 80 * MIN, "old", sid="S0", tool="c8"),  # copied in by a resume: the earlier session's
                 msg(NOW - 1 * MIN, "m1", sid="S1", usage={"output_tokens": 50_000})])
        tail, tr.TAIL = tr.TAIL, 400
        try:
            out = self.run_scan(procs)
        finally:
            tr.TAIL = tail
        self.assertEqual((out["tools"], out["tokens"]), (1, 1_050_000))
        self.assertAlmostEqual(out["cost"], 4 + 1)

    def test_billing_label_and_no_key_material(self):
        procs = self.claude()
        key = "sk-ant-api03-" + "K" * 30 + "SUFFIXSUFFIXSUFFIX20"
        write(os.path.join(self.home, ".claude.json"), {"customApiKeyResponses": {"approved": [key[-20:]], "rejected": []},
                                                        "oauthAccount": {"billingType": "stripe_subscription"}})
        jsonl(os.path.join(self.proj, "S1.jsonl"), [msg(NOW - 1 * MIN, "m1", sid="S1")])
        write(os.path.join(self.subs, "agent-a.meta.json"), {"description": "Sub"})
        jsonl(os.path.join(self.subs, "agent-a.jsonl"), [msg(NOW - 1 * MIN, "m2")])
        ps = lambda k: (lambda pid: f"/usr/bin/claude --x TERM=xterm ANTHROPIC_API_KEY={k} HOME=/h" if pid == 300 else "")
        req = [{"address": "t1", "pid": 100, "harness": "claude", "top": self.wt}]
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            api = sa.scan(req, env(self.home, procs, penv=ps(key)))
            other = sa.scan(req, env(self.home, procs, penv=ps("sk-ant-api03-not-approved-key-000000000")))["agents"]["t1"]
            none = sa.scan(req, env(self.home, procs))["agents"]["t1"]
            with open(os.path.join(self.home, ".claude.json"), "w") as f:
                f.write("{broken")
            broken = sa.scan(req, env(self.home, procs, penv=ps(key)))["agents"]["t1"]
        a = api["agents"]["t1"]
        self.assertEqual((a["costKind"], a["subagents"][0]["costKind"]), ("api", "api"))
        self.assertEqual((other["costKind"], none["costKind"], broken["costKind"]), ("estimate", "estimate", "estimate"))
        with open(sa.cache_path(env(self.home))) as f:
            cached = f.read()
        for text in (json.dumps(api), err.getvalue(), cached):
            self.assertNotIn(key[-20:], text)
            self.assertNotIn("SECRET", text)
        self.assertNotIn("ANTHROPIC", json.dumps(api))

    def test_finished_logs_cache_only_their_totals(self):
        procs = self.claude()
        write(os.path.join(self.subs, "agent-f.meta.json"), {"description": "Working"})
        jsonl(os.path.join(self.subs, "agent-f.jsonl"), [msg(NOW - 2 * MIN, "m1", tool="c1")], mtime=NOW - 2 * MIN)
        [s] = self.run_scan(procs)["subagents"]
        self.assertEqual((s["tools"], s["running"]), (1, True))
        write(os.path.join(self.subs, "agent-f.meta.json"), {"description": "Done", "finished": True})  # nothing appended
        [s] = self.run_scan(procs)["subagents"]
        self.assertEqual((s["tools"], s["running"]), (1, False))
        with open(sa.cache_path(env(self.home))) as f:
            entry = next(v for k, v in json.load(f).items() if k.endswith("agent-f.jsonl"))
        self.assertNotIn('"m1"', json.dumps(entry))  # no per-message ids kept for a log that won't grow
        [s] = self.run_scan(procs)["subagents"]  # and the next run still has its totals
        self.assertEqual(s["tools"], 1)


class EndedTest(Base):
    """An agent that has ended (no process): read by the session the graph remembered while it ran."""
    claude = ClaudeTest.claude

    def test_claude_session_read_without_a_process_and_given_back_while_live(self):
        procs = self.claude()
        write(os.path.join(self.subs, "agent-a1.meta.json"), {"description": "Fix it", "finished": True})
        jsonl(os.path.join(self.subs, "agent-a1.jsonl"), [use(NOW - 9 * MIN, "u1", "Bash", {"command": "x"})], mtime=NOW - 9 * MIN)
        live = sa.scan([{"address": "t1", "pid": 100, "harness": "claude", "top": self.wt}], env(self.home, procs))["agents"]["t1"]
        self.assertEqual(live["session"], "S1")  # the graph remembers it
        ended = sa.scan([{"address": "ended:S1", "session": "S1", "harness": "claude", "top": self.wt}], env(self.home))["agents"]["ended:S1"]
        self.assertEqual([s["title"] for s in ended["subagents"]], ["Fix it"])
        d = sa.detail({"session": "S1", "harness": "claude", "top": self.wt, "id": "a1"}, env(self.home))["detail"]
        self.assertEqual(d["title"], "Fix it")

    def test_a_session_that_could_point_elsewhere_is_ignored(self):
        self.claude()
        for bad in ("../S1", "S1/x", "", None, 7):
            out = sa.scan([{"address": "e", "session": bad, "harness": "claude", "top": self.wt}], env(self.home))["agents"]["e"]
            self.assertEqual(out["subagents"], [])
        self.assertIn("error", sa.detail({"session": "../S1", "harness": "claude", "top": self.wt, "id": "a1"}, env(self.home)))

    def test_omp_session_file_read_without_a_process_only_under_omp(self):
        sdir = os.path.join(self.home, ".omp", "agent", "sessions", "-repo")
        session = os.path.join(sdir, "2026-11-11T23-07-55-093Z_01abc.jsonl")
        jsonl(session, [{"type": "session", "cwd": self.wt}])
        jsonl(os.path.join(session[:-6], "Tests.jsonl"), [{"type": "session", "cwd": self.wt}, call(NOW - MIN, "c1", "bash", {"command": "x"}, intent="Run")])
        out = sa.scan([{"address": "e", "session": session, "harness": "omp", "top": self.wt}], env(self.home))["agents"]["e"]
        self.assertEqual([s["id"] for s in out["subagents"]], ["Tests"])
        self.assertEqual(out["session"], session)
        elsewhere = os.path.join(self.home, "elsewhere.jsonl")
        jsonl(elsewhere, [])
        self.assertEqual(sa.scan([{"address": "e", "session": elsewhere, "harness": "omp", "top": self.wt}], env(self.home))["agents"]["e"]["subagents"], [])


class BackgroundTest(Base):
    """A terminal whose Claude Code shows a background session: its own record (pid 300) is parked on a job, and the
    session on screen is the one whose record (pid 400, "bg") has that job. Each record that mustn't be followed differs
    from a good one in one thing only."""
    PS = "100 1 ttys001\n300 100 ttys001\n400 1 ??\n401 1 ??\n"  # the job's process isn't under the terminal

    def setUp(self):
        super().setUp()
        self.dir = os.path.join(self.home, ".claude", "sessions")
        for sid, sub in (("S-a", "a1"), ("S-b", "b1"), ("S-c", "c1")):
            d = os.path.join(self.home, ".claude", "projects", "-repo", sid)
            jsonl(d + ".jsonl", [msg(NOW - MIN, f"m-{sid}", sid=sid)])
            write(os.path.join(d, "subagents", f"agent-{sub}.meta.json"), {"description": f"Task {sub}"})
            jsonl(os.path.join(d, "subagents", f"agent-{sub}.jsonl"), [use(NOW - MIN, "u1", "Bash", {"command": f"echo {sub}"})])
        self.record(300, "S-a", kind="interactive", status="idle", parkedJobId="job-1")
        self.record(400, "S-b", kind="bg", jobId="job-1")

    def record(self, pid, sid, name=None, **fields):
        write(os.path.join(self.dir, f"{name or pid}.json"), {"pid": pid, "sessionId": sid, "cwd": self.wt, **fields})

    def raw(self, name, data):
        with open(os.path.join(self.dir, name), "wb") as f:
            f.write(data)

    def env(self, ps=PS, **kw):
        return env(self.home, lambda pid: tr.procs_from(ps, pid), **kw)

    def scan(self, ps=PS, pid=100, **kw):
        with contextlib.redirect_stderr(io.StringIO()):  # a damaged record is named there
            return sa.scan([{"address": "t", "pid": pid, "harness": "claude", "top": self.wt}], self.env(ps, **kw))["agents"]["t"]

    def reads(self, sid, **kw):
        out = self.scan(**kw)
        self.assertEqual((out.get("session"), [s["id"] for s in out.get("subagents", [])]), (sid, [f"{sid[-1]}1"]), out.get("error"))

    def test_the_session_on_screen_is_read_wherever_its_process_is(self):
        self.record(401, "S-c", kind="bg", jobId="job-2")  # another job: the newest, and the deepest below
        self.reads("S-b")
        self.reads("S-b", ps="100 1 ttys001\n300 100 ttys001\n400 300 ??\n401 400 ??\n")
        self.reads("S-b", pid=300)  # no shell above it

    def test_two_terminals_each_get_their_own_job(self):
        self.record(310, "S-x", kind="interactive", parkedJobId="job-2")
        self.record(401, "S-c", kind="bg", jobId="job-2")
        ps = "100 1 ttys001\n300 100 ttys001\n350 300 ??\n400 350 ??\n401 350 ??\n200 1 ttys002\n310 200 ttys002\n"
        self.reads("S-b", ps=ps)
        self.reads("S-c", ps=ps, pid=200)  # run by the background service the first terminal started

    def test_not_parked_is_its_own_session(self):
        self.record(300, "S-a", kind="interactive")
        self.reads("S-a")
        self.reads("S-a", ps="100 1 ttys001\n300 100 ttys001\n400 300 ??\n")

    def test_only_a_good_record_that_is_running_now_is_followed(self):
        self.reads("S-b")  # the good one
        self.reads("S-a", ps="100 1 ttys001\n300 100 ttys001\n")  # left behind: nothing has its pid now
        good = {"kind": "bg", "jobId": "job-1"}
        for why, pid, sid, fields in [
            ("another job", 400, "S-b", {**good, "jobId": "job-2"}), ("no job", 400, "S-b", {"kind": "bg"}),
            ("not a background session", 400, "S-b", {**good, "kind": "interactive"}), ("no kind", 400, "S-b", {"jobId": "job-1"}),
            ("another file's pid", 401, "S-b", good), ("pid as text", "400", "S-b", good), ("no pid", None, "S-b", good),
            *[(f"session {bad!r:.20}", 400, bad, good) for bad in ("../S-b", "", "S-b\n", "x" * 65, 7, None, ["S-b"])]]:
            with self.subTest(why):
                self.record(pid, sid, name="400", **fields)
                self.reads("S-a")
        for data in (b"", b"{broken", b"\xff\xfe", b"[]", b"7", b"null", b"[" * 200_000):
            with self.subTest(data[:8]):
                self.raw("400.json", data)
                self.reads("S-a")
        os.remove(os.path.join(self.dir, "400.json"))  # it ended
        self.reads("S-a")
        os.mkdir(os.path.join(self.dir, "400.json"))
        self.reads("S-a")
        for pid in (400.0, True):  # equal to a running pid (400, 1) without being one
            with self.subTest(pid):
                self.record(pid, "S-b", **good)
                self.reads("S-a", ps=self.PS + "1 0 ??\n")
                os.remove(os.path.join(self.dir, f"{pid}.json"))

    def test_two_records_for_the_job_are_no_answer(self):
        self.record(401, "S-c", kind="bg", jobId="job-1")
        self.reads("S-a")
        self.reads("S-a", ps="100 1 ttys001\n300 100 ttys001\n400 1 ??\n")  # even with one of them not running

    def test_other_records_beside_it_dont_matter(self):
        for name, data in (("1.json", b"{broken"), ("2.json", b"[1]"), ("3.json", b"\xff"), ("notes.json", b"{}"), ("400.txt", b"x")):
            self.raw(name, data)
        os.mkdir(os.path.join(self.dir, "5.json"))
        self.raw("6.json", b"{}")
        os.chmod(os.path.join(self.dir, "6.json"), 0)  # can't be read
        self.reads("S-b")

    def test_a_bad_job_is_never_followed_or_made_a_path(self):
        for job in ("../x", "a/b", "*", "", "\0", "job-1\n", "x" * 100_000, 7, True, None, ["job-1"], {"job": 1}):
            with self.subTest(f"{job!r:.20}"):
                self.record(300, "S-a", kind="interactive", parkedJobId=job)
                self.record(400, "S-b", kind="bg", jobId=job)  # even when a record has the same
                write(os.path.join(self.home, ".claude", "x.json"), {"pid": 400, "sessionId": "S-c", "kind": "bg", "jobId": job})
                with unittest.mock.patch.object(claude, "read_object", wraps=claude.read_object) as read_object:
                    self.reads("S-a")
                read = {os.path.realpath(c.args[0]) for c in read_object.call_args_list}
                self.assertNotIn(os.path.join(self.home, ".claude", "x.json"), read)
                self.assertNotIn(os.path.join(self.dir, "400.json"), read)

    def test_its_cost_is_counted_by_its_own_process(self):
        key = "sk-ant-api03-" + "K" * 30 + "SUFFIXSUFFIXSUFFIX20"
        write(os.path.join(self.home, ".claude.json"), {"customApiKeyResponses": {"approved": [key[-20:]]}})
        for billed, kind in ((400, "api"), (300, "estimate")):
            penv = lambda pid: f"claude ANTHROPIC_API_KEY={key}" if pid == billed else ""
            out = self.scan(penv=penv)
            self.assertEqual((out["session"], out["costKind"]), ("S-b", kind))
            found = claude.locate({"pid": 100}, "b1", self.env(penv=penv))
            self.assertEqual((os.path.basename(found["log"] or ""), found["kind"]), ("agent-b1.jsonl", kind))

    def test_its_sub_agents_details_and_steps_open(self):
        req = {"pid": 100, "harness": "claude", "top": self.wt, "id": "b1"}
        self.assertEqual(sa.detail(req, self.env())["detail"]["title"], "Task b1")
        self.assertEqual(sa.step({**req, "call": "u1"}, self.env())["step"]["input"], "echo b1")

    def test_a_remembered_session_comes_first_so_the_earlier_one_stays_readable(self):
        # What the graph asks once the terminal has moved on (lib.test.js): the terminal, and the session it showed before.
        ask = lambda sid: [{"address": "t", "pid": 100, "harness": "claude", "top": self.wt},
                           {"address": "e", "session": sid, "pid": 100, "harness": "claude", "top": self.wt, "kind": "api"}]
        got = lambda sid: {k: (v["session"], [s["id"] for s in v["subagents"]], v["costKind"])
                           for k, v in sa.scan(ask(sid), self.env())["agents"].items()}
        self.assertEqual(got("S-a"), {"t": ("S-b", ["b1"], "estimate"), "e": ("S-a", ["a1"], "api")})
        d = sa.detail({"session": "S-a", "pid": 100, "harness": "claude", "top": self.wt, "id": "a1"}, self.env())
        self.assertEqual(d["detail"]["title"], "Task a1")
        self.record(300, "S-a", kind="interactive")  # and back
        self.assertEqual(got("S-b"), {"t": ("S-a", ["a1"], "estimate"), "e": ("S-b", ["b1"], "api")})

    def test_no_process_more_is_run(self):
        ran = []

        def run(argv):
            ran.append(argv)
            return 0, self.PS if "-axo" in argv else ""

        with unittest.mock.patch.dict(os.environ, {"HOME": self.home, "HERDR_APP_HOME": os.path.join(self.home, "app")}), \
                unittest.mock.patch.object(sa, "run", run):
            out = sa.scan([{"address": "t", "pid": 100, "harness": "claude", "top": None}], sa.real_env())["agents"]["t"]
        self.assertEqual(out["session"], "S-b")
        self.assertEqual([a[1:] for a in ran], [["-axo", "pid=,ppid=,tty="], ["eww", "-o", "command=", "-p", "400"],
                                                ["LC_ALL=C", "ps", "-axo", "pid=,ppid=,lstart=,command="]])  # its shells: no children, no lsof


class DetailTest(Base):
    """One sub-agent's whole story, read when its details open: printed for the view, never cached."""
    claude = ClaudeTest.claude

    def req(self, sid="a1", harness="claude"):
        return {"pid": 100, "harness": harness, "top": self.wt, "id": sid}

    def test_task_result_facts_and_files(self):
        procs = self.claude()
        write(os.path.join(self.subs, "agent-a1.meta.json"), {"description": "Fix the flaky test", "agentType": "general-purpose", "finished": True})
        jsonl(os.path.join(self.subs, "agent-a1.jsonl"), [
            {"type": "user", "timestamp": iso(NOW - 9 * MIN), "message": {"role": "user", "content": "Fix the flaky test in a.py.\nIt fails one run in ten."}},
            {"type": "attachment", "timestamp": iso(NOW - 9 * MIN), "attachment": {"type": "reminder"}},
            {**(e := use(NOW - 8 * MIN, "u1", "Edit", {"file_path": os.path.join(self.wt, "a.py"), "old_string": "x", "new_string": "y"})),
             "message": {**e["message"], "id": "m1", "model": "claude-opus-5-5"}},  # a real record carries its message id
            result(NOW - 8 * MIN, "u1"),
            {"type": "assistant", "timestamp": iso(NOW - 7 * MIN), "message": {"id": "m9", "model": "claude-opus-5-5", "usage": {"input_tokens": 1000},
                                                                            "content": [{"type": "text", "text": "Fixed: a.py waited on a timer."}]}},
        ], mtime=NOW - 7 * MIN)
        out = sa.detail(self.req(), env(self.home, procs, lambda top: " M a.py\0" if top == self.wt else None))
        d = out["detail"]
        self.assertEqual((d["title"], d["type"], d["model"], d["running"]), ("Fix the flaky test", "general-purpose", "claude-opus-5-5", False))
        self.assertEqual(d["task"], "Fix the flaky test in a.py.\nIt fails one run in ten.")
        self.assertEqual(d["result"], "Fixed: a.py waited on a timer.")
        self.assertEqual((d["startedAt"], d["endedAt"]), (NOW - 9 * MIN, NOW - 7 * MIN))
        self.assertEqual([(e["rel"], e["dirty"]) for e in d["edited"]], [("a.py", True)])
        self.assertEqual(d["tools"], 1)
        self.assertFalse(os.path.exists(sa.cache_path(env(self.home))))  # nothing kept: prompts and output stay out of the cache

    def test_result_from_handback(self):
        procs = self.claude()
        jsonl(os.path.join(self.subs, "agent-a1.jsonl"), [
            {"type": "user", "timestamp": iso(NOW - 3 * MIN), "message": {"content": [{"type": "text", "text": "Review the diff"}]}},
            {"type": "assistant", "timestamp": iso(NOW - 2 * MIN), "message": {"content": [{"type": "text", "text": "Looking."}]}},
            use(NOW - MIN, "h1", "SubagentHandback", {"message": "## Findings\nNone."}),
            result(NOW - MIN, "h1"),
        ])
        d = sa.detail(self.req(), env(self.home, procs))["detail"]
        self.assertEqual((d["task"], d["result"]), ("Review the diff", "## Findings\nNone."))

    def test_narration_before_more_work_is_no_result(self):
        procs = self.claude()
        jsonl(os.path.join(self.subs, "agent-a1.jsonl"), [
            {"type": "user", "timestamp": iso(NOW - 2 * MIN), "message": {"content": "Run the suite"}},
            {"type": "assistant", "timestamp": iso(NOW - MIN), "message": {"content": [{"type": "text", "text": "Looking."}]}},
            use(NOW - MIN, "b1", "Bash", {"command": "pytest", "description": "Run the tests"}),
        ])
        d = sa.detail(self.req(), env(self.home, procs))["detail"]
        self.assertTrue(d["running"])
        self.assertIsNone(d["result"])  # "Looking." was on the way, not the outcome

    def steps_log(self):
        procs = self.claude()
        f = lambda n: os.path.join(self.wt, n)
        err = {"type": "user", "timestamp": iso(NOW - 3 * MIN + 5000), "message": {"content": [
            {"type": "tool_result", "tool_use_id": "u2", "is_error": True, "content": "Exit code 1\nFAILED test_a\n" + "x\n" * 60}]}}
        jsonl(os.path.join(self.subs, "agent-a1.jsonl"), [
            {"type": "user", "timestamp": iso(NOW - 5 * MIN), "message": {"content": "Fix it"}},
            use(NOW - 4 * MIN, "u1", "Read", {"file_path": f("a.py")}),
            result(NOW - 4 * MIN + 2000, "u1"),
            use(NOW - 3 * MIN, "u2", "Bash", {"command": "SECRET_CMD pytest -x", "description": "Run the tests"}),
            err,
            use(NOW - 2 * MIN, "u3", "Grep", {"pattern": "def a", "path": self.wt}),
            use(NOW - MIN, "h1", "SubagentHandback", {"message": "done"}),
        ])
        return procs

    def test_detail_answer_matches_the_protocol_fixture(self):
        # fixtures/detail.json is what detail.js reads (lib.test.js checks every field it uses is there). A change to
        # the shape fails here first: rerun with UPDATE_FIXTURES=1, then lib.test.js says whether JS still fits.
        procs = self.steps_log()
        got = json.loads(json.dumps(sa.detail(self.req(), env(self.home, procs))).replace(self.home, "/HOME"))
        if os.environ.get("UPDATE_FIXTURES"):
            with open(FIXTURE, "w") as f:
                json.dump(got, f, indent=1, sort_keys=True)
                f.write("\n")
        with open(FIXTURE) as f:
            self.assertEqual(got, json.load(f))

    def test_a_command_without_its_own_words_is_bare(self):
        procs = self.claude()
        jsonl(os.path.join(self.subs, "agent-a1.jsonl"), [
            {"type": "user", "timestamp": iso(NOW - 5 * MIN), "message": {"content": "Fix it"}},
            use(NOW - 4 * MIN, "u1", "Bash", {"command": "pytest -x"}),
            use(NOW - 3 * MIN, "u2", "Bash", {"command": "pytest", "description": "Run the tests"}),
        ])
        d = sa.detail(self.req(), env(self.home, procs))["detail"]
        self.assertEqual([(x["label"], x["bare"]) for x in d["steps"]], [("Running a command", True), ("Run the tests", False)])

    def test_steps_light_with_outcomes_and_reads(self):
        procs = self.steps_log()
        d = sa.detail(self.req(), env(self.home, procs))["detail"]
        self.assertEqual([(x["tool"], x["label"], x["target"], x["ok"], x["ms"]) for x in d["steps"]], [
            ("Read", "Read a.py", "a.py", True, 2000), ("Bash", "Run the tests", "SECRET_CMD", False, 5000), ("Grep", "Search", "def a", None, None)])
        self.assertEqual([x["call"] for x in d["steps"]], ["u1", "u2", "u3"])  # the handback is the result, not a step
        self.assertEqual([r["rel"] for r in d["read"]], ["a.py"])  # shown as edits are; the path opens it
        self.assertTrue(all(os.path.isabs(r["path"]) and r["path"].endswith("/a.py") for r in d["read"]))
        self.assertNotIn("-x", json.dumps(d["steps"]))  # a command's program, never its arguments: those come when it's opened

    def test_one_step_on_demand_capped(self):
        procs = self.steps_log()
        s = sa.step({**self.req(), "call": "u2"}, env(self.home, procs))["step"]
        self.assertEqual((s["input"], s["ok"]), ("SECRET_CMD pytest -x", False))
        self.assertTrue(s["output"].startswith("Exit code 1\nFAILED test_a"))
        self.assertEqual(len(s["output"].split("\n")), sa.STEP_LINES + 1)  # cut, with "…" on its own line
        self.assertEqual(sa.step({**self.req(), "call": "nope"}, env(self.home, procs))["error"]["code"], "gone")
        self.assertEqual(sa.step({**self.req(), "call": "x" * 300}, env(self.home, procs))["error"]["code"], "bad-request")
        self.assertEqual(sa.detail({**self.req(), "id": "a/b"}, env(self.home, procs))["error"]["code"], "bad-request")  # claude ids are flat
        self.assertEqual(sa.step({**self.req(), "call": "u3"}, env(self.home, procs))["step"]["output"], None)  # still running

    def test_bash_target_is_its_program(self):
        self.assertEqual(sa.bash_target("git -C /x status --short"), "git")  # -C isn't a subcommand
        self.assertEqual(sa.bash_target("cd /w && bun test lib.test.js"), "bun test")  # a leading cd is where, not what
        self.assertEqual(sa.bash_target("cd /w"), "cd")
        self.assertEqual(sa.bash_target("ANTHROPIC_API_KEY=sk-SECRET python3 -m pytest"), "python3")
        self.assertEqual(sa.bash_target("/usr/bin/gh pr list --json x"), "gh pr")
        self.assertEqual(sa.bash_target("bun test"), "bun test")
        self.assertEqual(sa.bash_target("cd mods && (bun test 2>&1 | tail -3)"), "bun test")  # a subshell's bracket goes
        self.assertEqual(sa.bash_target("(cd /w && git status)"), "git status")
        for cmd in ("echo hunter2", "ssh prodbox", "sudo rm secretfile", 'API_KEY="sk ant" curl x', "TOKEN=$(cat key) npm publish"):
            self.assertNotIn(cmd.split()[-1], sa.bash_target(cmd) or "")  # arguments never: only known tools keep a subcommand
        self.assertEqual(sa.bash_target('API_KEY="sk ant" curl x'), "curl")
        self.assertIsNone(sa.bash_target("echo 'unclosed"))
        self.assertIsNone(sa.bash_target(""))

    def test_step_survives_a_repeated_call_line_and_odd_ids(self):
        procs = self.claude()
        jsonl(os.path.join(self.subs, "agent-a1.jsonl"), [
            use(NOW - 3 * MIN, "call_1|fc_2", "Bash", {"command": "ls"}), result(NOW - 3 * MIN, "call_1|fc_2"),
            use(NOW - 2 * MIN, "call_1|fc_2", "Bash", {"command": "ls"}),  # Claude repeats a message far down the log
            {"type": "user", "timestamp": iso(NOW - MIN), "message": {"content": 7}},  # odd content: no crash
        ])
        s = sa.step({**self.req(), "call": "call_1|fc_2"}, env(self.home, procs))["step"]
        self.assertEqual((s["ok"], s["output"]), (True, "SECRET_OUTPUT"))
        self.assertIn("detail", sa.detail(self.req(), env(self.home, procs)))

    def test_long_text_is_cut(self):
        procs = self.claude()
        jsonl(os.path.join(self.subs, "agent-a1.jsonl"), [{"type": "user", "timestamp": iso(NOW), "message": {"content": "x" * (sa.TEXT_MAX + 50)}}])
        d = sa.detail(self.req(), env(self.home, procs))["detail"]
        self.assertEqual(len(d["task"]), sa.TEXT_MAX + 1)
        self.assertTrue(d["task"].endswith("…"))
        self.assertIsNone(d["result"])

    def test_gone_bad_and_not_yet(self):
        procs = self.claude()
        os.makedirs(self.subs)
        self.assertEqual(sa.detail(self.req("zz"), env(self.home, procs))["error"]["code"], "gone")
        self.assertEqual(sa.detail(self.req("../x"), env(self.home, procs))["error"]["code"], "bad-request")
        self.assertEqual(sa.detail("nope", env(self.home, procs))["error"]["code"], "bad-request")
        self.assertEqual(sa.detail(self.req(harness="opencode"), env(self.home, procs))["error"]["code"], "unsupported")

    def test_cli_detail_always_json(self):
        r = subprocess.run([sys.executable, "-B", os.path.join(HERE, "subagents.py"), "--detail", json.dumps(self.req())],
                           capture_output=True, text=True, env={**os.environ, "HERDR_APP_HOME": self.home, "HOME": self.home})
        self.assertEqual(r.returncode, 0)
        self.assertIn(json.loads(r.stdout)["error"]["code"], ("gone", "no-session"))


class OmpDetailTest(Base):
    """omp task sub-agents get the same details as Claude's."""

    def setup_omp(self):
        sdir = os.path.join(self.home, ".omp", "agent", "sessions", "-repo")
        session = os.path.join(sdir, "2026-11-11T23-07-55-093Z_01abc.jsonl")
        jsonl(session, [{"type": "session", "cwd": self.wt}])
        ptr = os.path.join(self.home, ".omp", "agent", "terminal-sessions", "ttys009")
        os.makedirs(os.path.dirname(ptr))
        with open(ptr, "w") as f:
            f.write(f"{self.wt}\n{session}\n")
        a = os.path.join(self.wt, "a.py")
        msg = lambda at, role, content, **kw: {"type": "message", "timestamp": iso(at), "message": {"role": role, "content": content, **kw}}
        jsonl(os.path.join(session[:-6], "Tests", "Tests.Unit.jsonl"), [
            {"type": "title", "title": ""}, {"type": "session", "cwd": self.wt},
            {"type": "model_change", "timestamp": iso(NOW - 6 * MIN), "model": "anthropic/claude-opus-5"},
            msg(NOW - 6 * MIN, "user", [{"type": "text", "text": "Fix the edge case"}]),
            call(NOW - 5 * MIN, "c1", "read", {"path": a}),
            oresult(NOW - 5 * MIN + 1000, "c1", "read"),
            call(NOW - 4 * MIN, "c2", "bash", {"command": "pytest -x SECRET_ARG"}, intent="Run the tests"),
            {**oresult(NOW - 4 * MIN + 3000, "c2", "bash"), "message": {**oresult(NOW - 4 * MIN + 3000, "c2", "bash")["message"], "isError": True}},
            call(NOW - 3 * MIN, "c3", "edit", {"input": f"[{a}#44AF]\nSECRET_EDIT", "i": "Fix the edge"}),
            oresult(NOW - 3 * MIN + 500, "c3", "edit", {"path": a}),
            msg(NOW - 2 * MIN, "assistant", [{"type": "thinking", "thinking": "x"}, {"type": "text", "text": "Fixed the edge in a.py."}]),
            {"type": "custom", "customType": "session_exit", "timestamp": iso(NOW - 2 * MIN), "data": {}},
        ], mtime=NOW - 2 * MIN)
        return lambda pid: [tr.Proc(7, None), tr.Proc(8, "ttys009")] if pid == 7 else []

    def req(self, sid="Tests/Tests.Unit"):
        return {"pid": 7, "harness": "omp", "top": self.wt, "id": sid}

    def test_task_result_steps_files(self):
        procs = self.setup_omp()
        d = sa.detail(self.req(), env(self.home, procs, lambda top: " M a.py\0"))["detail"]
        self.assertEqual((d["title"], d["task"], d["result"], d["model"], d["running"]), ("Tests.Unit", "Fix the edge case", "Fixed the edge in a.py.", "anthropic/claude-opus-5", False))
        self.assertEqual([(x["tool"], x["label"], x["target"], x["ok"], x["ms"]) for x in d["steps"]], [
            ("read", "Read a.py", "a.py", True, 1000), ("bash", "Run the tests", "pytest", False, 3000), ("edit", "Fix the edge", "a.py", True, 500)])
        self.assertEqual(([e["rel"] for e in d["edited"]], [r["rel"] for r in d["read"]], d["tools"]), (["a.py"], ["a.py"], 3))
        self.assertNotIn("SECRET", json.dumps(d))

    def test_one_step_and_bad_ids(self):
        procs = self.setup_omp()
        s = sa.step({**self.req(), "call": "c2"}, env(self.home, procs))["step"]
        self.assertEqual((s["input"], s["ok"], s["output"]), ("pytest -x SECRET_ARG", False, "SECRET_OUTPUT"))
        self.assertEqual(sa.detail(self.req("../../x"), env(self.home, procs))["error"]["code"], "bad-request")
        self.assertEqual(sa.detail(self.req("Nope"), env(self.home, procs))["error"]["code"], "gone")


class HarnessTest(Base):
    """A harness is one record in HARNESSES: the scan, the details and a step all reach it through that."""

    def test_a_new_harness_is_one_record(self):
        log = os.path.join(self.home, "toy.jsonl")
        jsonl(log, [{"do": "c1"}, {"did": "c1"}, {"say": "Done."}])

        def events(o):
            return ([("call", "c1", "poke", {"x": 1}, "Poke it", None)] if "do" in o else
                    [("result", "c1", True, "ok")] if "did" in o else [("say", o["say"])])

        toy = tr.Harness(
            scan=lambda a, e, cache, dirty: {"edited": [], "subagents": [], "session": "toy-1"},
            locate=lambda req, sid, e: {"log": log if sid == "t1" else None, "kind": "recorded", "meta": {"description": "A toy"}},
            parse=lambda o, st, at: None, events=events, gone="Toys keep nothing.", kinds={"poke": "run"})
        req = {"harness": "toy", "top": None, "id": "t1"}
        with unittest.mock.patch.dict(sa.HARNESSES, {"toy": toy}):
            self.assertEqual(sa.scan([{"address": "t9", "harness": "toy"}], env(self.home))["agents"]["t9"]["session"], "toy-1")
            d = sa.detail(req, env(self.home))["detail"]
            self.assertEqual((d["title"], d["result"], [(x["tool"], x["label"], x["ok"]) for x in d["steps"]]),
                             ("A toy", "Done.", [("poke", "Poke it", True)]))
            self.assertEqual(sa.step({**req, "call": "c1"}, env(self.home))["step"]["output"], "ok")
            self.assertEqual(sa.detail({**req, "id": "t2"}, env(self.home))["error"], {"code": "gone", "message": "Toys keep nothing."})

    # What each harness's tools act on, and what an opened step shows as its input (None: the call's JSON).
    CLAUDE_TOOLS = [
        ("Read", {"file_path": "/w/a.py"}, "a.py", "/w/a.py"), ("Edit", {"file_path": "/w/a.py"}, "a.py", "/w/a.py"),
        ("MultiEdit", {"file_path": "/w/a.py"}, "a.py", "/w/a.py"), ("Write", {"file_path": "/x/a.py"}, "/x/a.py", "/x/a.py"),
        ("NotebookEdit", {"notebook_path": "/w/n.ipynb"}, "n.ipynb", "/w/n.ipynb"),
        ("Grep", {"pattern": "def a"}, "def a", None), ("Glob", {"pattern": "*.py"}, "*.py", None), ("LS", {"path": "/w"}, "", None),
        ("WebFetch", {"url": "https://e.com"}, "https://e.com", None), ("WebSearch", {"query": "q"}, "q", None),
        ("Task", {"description": "Look"}, "Look", None), ("Agent", {"description": "Look"}, "Look", None),
        ("Bash", {"command": "git status -s"}, "git status", "git status -s"), ("mcp__x__do", {"path": "/w/a"}, None, None)]
    OMP_TOOLS = [
        ("read", {"path": "/w/a.py"}, "a.py", "/w/a.py"), ("write", {"path": "/w/a.py"}, "a.py", "/w/a.py"),
        ("edit", {"input": "[/w/a.py#ab12]\nx"}, "a.py", "/w/a.py"), ("grep", {"pattern": "def a"}, "def a", None),
        ("glob", {"pattern": "*.py"}, "*.py", None), ("find", {"pattern": "*.py"}, "*.py", None), ("ls", {"path": "/w"}, "", None),
        ("fetch", {"url": "https://e.com"}, "https://e.com", None), ("web_search", {"query": "q"}, "q", None),
        ("task", {"description": "Look"}, "Look", None), ("bash", {"command": "git status -s"}, "git status", "git status -s"),
        ("eval", {"path": "/w/a"}, None, None)]

    def tools(self, harness, table, line):
        """Each tool's (name, input, target, opened input) as the details and a step answer it."""
        log = os.path.join(self.home, f"{harness}.jsonl")
        jsonl(log, [line(NOW, f"c{i}", name, inp) for i, (name, inp, _, _) in enumerate(table)])
        real, req = sa.HARNESSES[harness], {"harness": harness, "top": "/w", "id": "t1"}
        found = real._replace(locate=lambda *_: {"log": log, "kind": "recorded", "meta": {}})
        with unittest.mock.patch.dict(sa.HARNESSES, {harness: found}):
            d = sa.detail(req, env(self.home))["detail"]
            opened = [sa.step({**req, "call": x["call"]}, env(self.home))["step"]["input"] for x in d["steps"]]
        self.assertEqual([r["rel"] for r in d["read"]], ["a.py"])  # only what Read or read opened
        return [(x["tool"], inp, x["target"], None if got == json.dumps(inp) else got)
                for x, (_, inp, _, _), got in zip(d["steps"], table, opened)]

    def test_what_each_harnesss_tools_act_on(self):
        self.assertEqual(self.tools("claude", self.CLAUDE_TOOLS, use), self.CLAUDE_TOOLS)
        self.assertEqual(self.tools("omp", self.OMP_TOOLS, call), self.OMP_TOOLS)

    def test_each_step_says_what_kind_of_work_it_was(self):
        kinds = lambda harness, table: [sa.HARNESSES[harness].kind(name) for name, *_ in table]
        self.assertEqual(kinds("claude", self.CLAUDE_TOOLS), ["read", "edit", "edit", "edit", "edit", "search", "search", "search",
                                                              "web", "web", "agent", "agent", "run", "other"])
        self.assertEqual(kinds("omp", self.OMP_TOOLS), ["read", "edit", "edit", "search", "search", "search", "search", "web", "web",
                                                        "agent", "run", "other"])
        self.assertEqual(sa.HARNESSES["claude"].kind("bash"), "run")  # Claude calls it so now and then
        log = os.path.join(self.home, ".claude", "projects", "p", "S1", "subagents", "agent-a1.jsonl")
        jsonl(log, [use(NOW, "u1", "bash", {"command": "ls"}), use(NOW, "u2", "Grep", {"pattern": "x"})])
        d = sa.detail({"harness": "claude", "session": "S1", "top": None, "id": "a1"}, env(self.home))["detail"]
        self.assertEqual([x["kind"] for x in d["steps"]], ["run", "search"])

    def test_the_harnesses_read_are_the_ones_js_asks_about(self):
        # fixtures/harnesses.json is lib.js READ (lib.test.js): a new adapter fails here, then there, until both name it.
        with open(os.path.join(os.path.dirname(FIXTURE), "harnesses.json")) as f:
            self.assertEqual(sorted(sa.HARNESSES), json.load(f))

    def test_what_is_wrong_with_a_request_is_checked_in_order(self):
        code = lambda **req: sa.detail({"pid": None, "top": None, **req}, env(self.home))["error"]["code"]
        self.assertEqual(code(harness="opencode", id="../x"), "bad-request")  # the id's shape, before the harness
        self.assertEqual(code(harness="opencode", id="a1"), "unsupported")
        self.assertEqual(code(harness=["claude"], id="a1"), "unsupported")  # not even a name
        self.assertEqual(code(harness="claude", id="A/B"), "bad-request")  # Claude's ids have no /: before its session
        self.assertEqual(code(harness="claude", id="a1"), "no-session")
        self.assertEqual(code(harness="omp", id="A/B"), "no-session")
        self.assertEqual(code(harness="claude", session="S-ended", id="a1"), "gone")


class PriceTest(unittest.TestCase):
    def test_longest_prefix_with_a_boundary(self):
        self.assertEqual(claude.price("claude-fable-5-2"), (8, 40, 0.025))
        self.assertEqual(claude.price("claude-fable-5-20261101"), (10, 50, 0.1))  # a date suffix, not fable-5-2
        self.assertEqual(claude.price("claude-opus-4-8[1m]"), (5, 25, 0.1))
        self.assertEqual(claude.price("claude-haiku-5-5@20261001"), (0.10, 0.50, 0.1))
        self.assertIsNone(claude.price("claude-opus-9"))
        self.assertIsNone(claude.price(None))

    def test_claude_cost(self):
        M = 1_000_000
        c = lambda u, m="claude-opus-5-5": claude.claude_cost(m, u)
        self.assertAlmostEqual(c({"input_tokens": M, "output_tokens": M}), 4 + 20)
        self.assertAlmostEqual(c({"cache_read_input_tokens": M}), 4 * 0.05)
        self.assertAlmostEqual(c({"cache_creation": {"ephemeral_5m_input_tokens": M, "ephemeral_1h_input_tokens": M},
                                  "cache_creation_input_tokens": 2 * M}), 4 * 1.25 + 4 * 2)  # the breakdown wins
        self.assertAlmostEqual(c({"cache_creation_input_tokens": M}), 4 * 1.25)  # no breakdown: 5-minute writes
        self.assertAlmostEqual(c({"input_tokens": M, "speed": "fast"}), 8)
        self.assertAlmostEqual(c({"input_tokens": M}, "claude-sonnet-4-6-20260101"), 3)
        self.assertIsNone(c({"input_tokens": M}, "gpt-9"))


class OmpTest(Base):
    def test_task_files_running_finished_nested(self):
        sdir = os.path.join(self.home, ".omp", "agent", "sessions", "-repo")
        session = os.path.join(sdir, "2026-11-11T23-07-55-093Z_01abc.jsonl")
        jsonl(session, [{"type": "session", "cwd": self.wt}])
        write_ptr = os.path.join(self.home, ".omp", "agent", "terminal-sessions", "ttys009")
        os.makedirs(os.path.dirname(write_ptr))
        with open(write_ptr, "w") as f:
            f.write(f"{self.wt}\n{session}\n")
        tasks = session[:-6]
        a = os.path.join(self.wt, "a.py")
        jsonl(os.path.join(tasks, "GraphPanel.jsonl"), [
            {"type": "title", "title": ""},
            {"type": "session", "cwd": self.wt},
            call(NOW - 3 * MIN, "c1", "edit", {"input": f"[{a}#44AF]\nSECRET_EDIT", "i": "Fix the edge"}),
            oresult(NOW - 3 * MIN, "c1", "edit", {"path": a}),
            call(NOW - 2 * MIN, "c2", "write", {"path": "b.py", "content": "SECRET_CONTENT", "i": "Write b"}),
            oresult(NOW - 2 * MIN, "c2", "write"),
            call(NOW - 1 * MIN, "c3", "bash", {"command": "SECRET_CMD"}),
            {"type": "custom", "customType": "tool_execution_start", "timestamp": iso(NOW - 1 * MIN),
             "data": {"toolCallId": "c3", "toolName": "bash", "intent": "Run the tests"}},
        ])
        jsonl(os.path.join(tasks, "Tests", "Tests.Unit.jsonl"), [
            {"type": "custom", "customType": "session_exit", "data": {"reason": "dispose"}}], mtime=NOW - 5 * MIN)
        jsonl(os.path.join(tasks, "__advisor.jsonl"), [])
        procs = lambda pid: [tr.Proc(7, None), tr.Proc(8, "ttys009")] if pid == 7 else []
        out = sa.scan([{"address": "t2", "pid": 7, "harness": "omp", "top": self.wt}],
                      env(self.home, procs, lambda top: "?? b.py\0"))["agents"]["t2"]
        subs = {s["id"]: s for s in out["subagents"]}
        self.assertEqual(set(subs), {"GraphPanel", "Tests/Tests.Unit"})
        g = subs["GraphPanel"]
        self.assertEqual((g["title"], g["running"], g["action"]), ("GraphPanel", True, "Run the tests"))
        self.assertEqual([(e["rel"], e["dirty"]) for e in g["edited"]], [("b.py", True), ("a.py", False)])
        self.assertFalse(subs["Tests/Tests.Unit"]["running"])
        self.assertEqual(subs["Tests/Tests.Unit"]["title"], "Tests.Unit")
        self.assertNotIn("SECRET", json.dumps(out))
        self.assertEqual((g["tools"], g["cost"], g["costKind"]), (3, None, None))  # no usage recorded: nothing to show

    def test_omp_19_finished_subagent_and_its_change_journal(self):
        # omp 19: a finished sub-agent writes no session_exit; its result goes beside its log (<name>.md). And the
        # session folder holds changes.jsonl, omp's journal of file changes: not a sub-agent.
        sdir = os.path.join(self.home, ".omp", "agent", "sessions", "-repo")
        session = os.path.join(sdir, "s19.jsonl")
        jsonl(session, [{"type": "session", "cwd": self.wt}])
        write_ptr = os.path.join(self.home, ".omp", "agent", "terminal-sessions", "ttys009")
        os.makedirs(os.path.dirname(write_ptr))
        with open(write_ptr, "w") as f:
            f.write(f"{self.wt}\n{session}\n")
        tasks = session[:-6]
        jsonl(os.path.join(tasks, "HelloReader.jsonl"), [
            {"type": "session", "cwd": self.wt}, call(NOW - 2 * MIN, "c1", "read", {"path": "hello.py"}), oresult(NOW - 2 * MIN, "c1", "read"),
            {"type": "message", "timestamp": iso(NOW - MIN), "message": {"role": "assistant", "stopReason": "stop", "content": [{"type": "text", "text": "SECRET_SAY"}]}},
        ], mtime=NOW - MIN)
        with open(os.path.join(tasks, "HelloReader.md"), "w") as f:
            f.write("SECRET_RESULT")
        jsonl(os.path.join(tasks, "Working.jsonl"), [{"type": "session", "cwd": self.wt}, call(NOW - MIN, "c1", "bash", {"command": "SECRET_CMD"})], mtime=NOW - MIN)
        jsonl(os.path.join(tasks, "changes.jsonl"), [{"type": "change", "at": NOW, "agent": "Main", "tool": "write", "path": "/x/notes.md"}])
        procs = lambda pid: [tr.Proc(7, None), tr.Proc(8, "ttys009")] if pid == 7 else []
        out = sa.scan([{"address": "t2", "pid": 7, "harness": "omp", "top": self.wt}], env(self.home, procs))["agents"]["t2"]
        subs = {s["id"]: s["running"] for s in out["subagents"]}
        self.assertEqual(subs, {"HelloReader": False, "Working": True})
        detail = lambda sid: sa.detail({"pid": 7, "harness": "omp", "top": self.wt, "id": sid}, env(self.home, procs))["detail"]["running"]
        self.assertEqual((detail("HelloReader"), detail("Working")), (False, True))  # its details window agrees with its card

    def test_omp_recorded_cost(self):
        sdir = os.path.join(self.home, ".omp", "agent", "sessions", "-repo")
        session = os.path.join(sdir, "s1.jsonl")
        usage = lambda c: {"input": 10, "output": 20, "cacheRead": 30, "cacheWrite": 40, "totalTokens": 100, "cost": {"total": c}}
        turn = lambda at, c, calls: {"type": "message", "timestamp": iso(at), "message": {"role": "assistant", "usage": usage(c),
                                     "content": [{"type": "toolCall", "id": f"c{i}", "name": "read", "arguments": {}} for i in range(calls)]}}
        jsonl(session, [{"type": "session", "cwd": self.wt}, turn(NOW - 3 * MIN, 0.25, 2), turn(NOW - 2 * MIN, 0.5, 1),
                        {"type": "model_usage", "model": "x", "usage": usage(0.125)}])
        jsonl(os.path.join(session[:-6], "Task.jsonl"), [turn(NOW - 1 * MIN, 1.0, 4)])
        ptr = os.path.join(self.home, ".omp", "agent", "terminal-sessions", "ttys009")
        os.makedirs(os.path.dirname(ptr))
        with open(ptr, "w") as f:
            f.write(f"{self.wt}\n{session}\n")
        procs = lambda pid: [tr.Proc(8, "ttys009")] if pid == 7 else []
        out = sa.scan([{"address": "t2", "pid": 7, "harness": "omp", "top": self.wt}], env(self.home, procs))["agents"]["t2"]
        self.assertEqual((out["tools"], out["tokens"], out["cost"], out["costKind"]), (3, 300, 0.875, "recorded"))
        [s] = out["subagents"]
        self.assertEqual((s["tools"], s["tokens"], s["cost"], s["costKind"]), (4, 100, 1.0, "recorded"))

    def test_omp_label(self):
        self.assertEqual(omp.omp_label("read", {"path": "/w/x.md"}, None), "Read x.md")
        self.assertEqual(omp.omp_label("bash", {"command": "SECRET"}, None), "Running a command")
        self.assertEqual(omp.omp_label("bash", {"command": "SECRET"}, "Check the build\nmore"), "Check the build")


class ProtocolTest(Base):
    def test_porcelain(self):
        self.assertEqual(tr.porcelain(" M a.py\0R  new.py\0old.py\0?? d/e.py\0"), ["a.py", "new.py", "d/e.py"])

    def test_bad_input_and_bad_files_never_crash(self):
        self.assertIn("error", sa.scan("nope", env(self.home)))
        out = sa.scan([{"address": "t1", "pid": "x", "harness": "claude"}, {"address": "t3", "harness": "opencode"}], env(self.home))
        self.assertIn("error", out["agents"]["t1"])
        self.assertNotIn("t3", out["agents"])  # not a harness v1 reads

    def test_status_in_a_committed_git_folder_runs_none_of_its_programs(self) -> None:
        def status(kit: str) -> None:
            sa.real_env().git_status(kit)
        self.assertEqual(programs_run(status, True), {"ran": ["status"], "refused": []})  # it would, without the option
        self.assertEqual(programs_run(status), {"ran": [], "refused": ["status"]})

    def test_status_in_an_ordinary_repo_lists_its_changes(self) -> None:
        listed = []

        def status(kit: str) -> None:
            clone = os.path.dirname(kit)
            with open(os.path.join(clone, "new.txt"), "w") as f:
                f.write("new\n")
            listed.append(sa.real_env().git_status(clone))
        self.assertEqual(programs_run(status), {"ran": [], "refused": []})
        self.assertEqual(listed, ["?? new.txt\0"])

    def test_git_out_of_time_fails_its_test_and_stops_git_even_if_the_error_is_hidden(self) -> None:
        real, late = subprocess.run, []

        def stand_in(argv: list, **options) -> subprocess.CompletedProcess:  # nothing waits, and no `status` runs
            if "status" not in argv:
                return real(argv, **options)
            late.append(argv)
            raise subprocess.TimeoutExpired(argv, options["timeout"])

        def use(kit: str) -> None:
            for error in (subprocess.TimeoutExpired, AssertionError):  # raised again, then no more Git
                with self.assertRaises(error):
                    subprocess.run(["git", "status"], cwd=kit)
        with unittest.mock.patch("hostile_repo.RUN", stand_in), self.assertRaisesRegex(AssertionError, "git status ran out of time"):
            programs_run(use)
        self.assertEqual(late, [["git", "status"]])

    def test_cli_always_json(self):
        r = subprocess.run([sys.executable, "-B", os.path.join(HERE, "subagents.py"), "--json", "{bad"],
                           capture_output=True, text=True, env={**os.environ, "HERDR_APP_HOME": self.home})
        self.assertEqual(r.returncode, 0)
        self.assertEqual(json.loads(r.stdout)["error"]["code"], "bad-request")


SNAP = "/bin/zsh -c source /u/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && eval 'SECRET_CMD'"
TASK_OUT = "/private/tmp/claude-501/-p/14c6/tasks/bf9bt0la5.output"
STARTED = (NOW - 19_753_000) // 1000 * 1000  # ps gives whole seconds


def lstart(ms):
    return time.strftime("%a %b %d %H:%M:%S %Y", time.localtime(ms / 1000))


class ShellDetailTest(Base):
    """One shell opened (--shell): its command from the line that started it, and the end of its output, read then."""
    claude = ClaudeTest.claude

    def ask(self, task="bdev1", output=None, req=None, started=NOW - 120 * MIN):
        procs = self.claude()
        self.out = os.path.join(self.home, "tasks", "bdev1.output")
        os.makedirs(os.path.dirname(self.out), exist_ok=True)
        if output is not None:
            with open(self.out, "wb") as f:
                f.write(output)
        live = [tr.Shell(1000, "bdev1", started, self.out)]
        e = tr.Env(home=self.home, app=os.path.join(self.home, "app"), now=NOW, procs=procs, git_status=lambda top: None,
                   shells=lambda pid: live if pid == 300 else [])
        return sa.shell(req or {"pid": 100, "harness": "claude", "top": self.wt, "task": task}, e)

    def started_by(self, log):
        jsonl(log, [use(NOW - 120 * MIN, "u1", "Bash", {"command": "npm run dev -- --port 3000", "description": "Start the dev server",
                                                       "run_in_background": True}),
                    result(NOW - 120 * MIN, "u1", {"stdout": "", "backgroundTaskId": "bdev1"})])

    def test_command_and_the_end_of_its_output(self):
        self.claude()
        self.started_by(os.path.join(self.proj, "S1.jsonl"))
        lines = [f"line {i}" for i in range(100)]
        out = self.ask(output=("\n".join(lines) + "\n").encode())["shell"]
        self.assertEqual((out["command"], out["by"], out["startedAt"]), ("npm run dev -- --port 3000", None, NOW - 120 * MIN))
        self.assertEqual(out["output"], "\n".join(lines[-sa.SHELL_LINES:]))
        self.assertEqual((out["more"], out["bytes"]), (True, os.path.getsize(self.out)))

    def test_output_is_plain_text(self):
        self.claude()
        self.started_by(os.path.join(self.proj, "S1.jsonl"))
        raw = b"\x1b[32mready\x1b[0m in 3s\r\n10%\r50%\r100%\n\x1b]0;title\x07done \xff\n"
        out = self.ask(output=raw)["shell"]
        self.assertEqual(out["output"], "ready in 3s\n100%\ndone \ufffd")  # colours, a title and redrawn progress dropped
        self.assertEqual(out["more"], False)

    def test_no_output_yet(self):
        self.claude()
        self.started_by(os.path.join(self.proj, "S1.jsonl"))
        out = self.ask(output=b"")["shell"]
        self.assertEqual((out["output"], out["more"], out["bytes"]), ("", False, 0))

    def test_started_by_a_subagent(self):
        self.claude()
        write(os.path.join(self.subs, "agent-a1.meta.json"), {"description": "Run the UI recipes", "finished": True})
        self.started_by(os.path.join(self.subs, "agent-a1.jsonl"))
        out = self.ask(output=b"x\n")["shell"]
        self.assertEqual((out["command"], out["by"]), ("npm run dev -- --port 3000", "Run the UI recipes"))

    def test_no_line_names_it(self):
        self.claude()
        jsonl(os.path.join(self.proj, "S1.jsonl"), [use(NOW - MIN, "u9", "Read", {"file_path": "/x"})])
        out = self.ask(output=b"x\n")["shell"]
        self.assertEqual((out["command"], out["output"]), (None, "x"))

    def test_a_refresh_skips_the_transcripts(self):
        self.claude()
        self.started_by(os.path.join(self.proj, "S1.jsonl"))
        with unittest.mock.patch.object(claude, "background_call", side_effect=AssertionError("read the transcripts")):
            out = self.ask(output=b"x\n", req={"pid": 100, "harness": "claude", "top": self.wt, "task": "bdev1", "command": False})["shell"]
        self.assertEqual((out["output"], "command" in out, "by" in out), ("x", False, False))  # the window keeps the first answer's

    def test_one_line_longer_than_what_is_read(self):
        self.claude()
        out = self.ask(output=b"x" * (tr.SHELL_BYTES + 5000) + b"\n")["shell"]
        self.assertEqual((len(out["output"]), out["more"]), (tr.SHELL_BYTES - 1, True))  # its end, not "nothing yet"
        out = self.ask(output=b"".join(b"%d%%\r" % (i % 100) for i in range(60000)))["shell"]  # a progress bar, no newline
        self.assertTrue(out["output"].endswith("%"), out["output"][-20:])

    def test_codes_after_the_last_redraw(self):
        self.claude()
        out = self.ask(output=b"text\r\x1b[0m\nmore\r\x1b[?25h\n")["shell"]
        self.assertEqual(out["output"], "text\nmore")

    def test_ended_unknown_or_bad(self):
        self.claude()
        self.assertEqual(self.ask(task="bother")["error"]["code"], "gone")  # not one of its session's open shells now
        for bad in ("../x", "", None, "a" * 40):
            self.assertEqual(self.ask(task=bad)["error"]["code"], "bad-request", bad)
        self.assertEqual(self.ask(req={"pid": 100, "harness": "pi", "top": self.wt, "task": "bdev1"})["error"]["code"], "unsupported")  # pi has none
        self.assertEqual(self.ask(req={"pid": 999, "harness": "claude", "top": self.wt, "task": "bdev1"})["error"]["code"], "no-session")

    def test_shell_flag_answers_json(self):
        self.claude()
        self.started_by(os.path.join(self.proj, "S1.jsonl"))
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            sa.main(["subagents.py", "--shell", "not json"])
        self.assertEqual(json.loads(buf.getvalue())["error"]["code"], "bad-request")


class Shells(unittest.TestCase):
    """A Claude session's background shells: its snapshot-zsh children writing to a tasks/<id>.output file."""

    def test_lstart_ms(self):
        self.assertEqual(tr.lstart_ms(lstart(STARTED)), STARTED)
        self.assertEqual(tr.lstart_ms("Sat Dec  2 03:18:40 2026"), tr.lstart_ms("Sat Dec 02 03:18:40 2026"))  # ps pads the day
        self.assertIsNone(tr.lstart_ms("x"))

    def test_shells_from_keeps_only_task_shells(self):
        ps = "\n".join([
            f"86246  4607 {lstart(STARTED)}     {SNAP}",
            f"  7413  4607 {lstart(STARTED)}     node /opt/homebrew/bin/pyright-langserver --stdio",
            f"65224  4607 {lstart(STARTED)}     npm exec @plaud-ai/mcp@latest",
            f"  999   123 {lstart(STARTED)}     {SNAP}",
            f"  777  4607 {lstart(STARTED)}     {SNAP}",
        ])
        lsof = f"p86246\nn{TASK_OUT}\np777\nn/dev/null\np999\nn{TASK_OUT}\n"
        self.assertEqual(tr.shells_from(ps, lsof, 4607), [tr.Shell(86246, "bf9bt0la5", STARTED, TASK_OUT)])

    def test_shell_candidates_only_snapshot_shells(self):
        ps = "\n".join([f"86246  4607 {lstart(STARTED)}     {SNAP}",
                        f"  7413  4607 {lstart(STARTED)}     node /opt/homebrew/bin/pyright-langserver --stdio",
                        f"  999   123 {lstart(STARTED)}     {SNAP}"])
        self.assertEqual(tr.shell_candidates(ps, 4607), {86246: STARTED})
        self.assertEqual(tr.shell_candidates(ps.splitlines()[1], 4607), {})  # no candidates: lsof isn't run
        for shell in ("/bin/bash", "/opt/homebrew/bin/zsh", "/usr/local/bin/bash"):  # Claude Code runs calls in the person's own shell
            line = f"5  4607 {lstart(STARTED)}     {SNAP.replace('/bin/zsh', shell)}"
            self.assertEqual(tr.shell_candidates(line, 4607), {5: STARTED}, shell)
        self.assertEqual(tr.shell_candidates(f"5  4607 {lstart(STARTED)}     /bin/sh -c x /u/.claude/shell-snapshots/", 4607), {5: STARTED})

    def test_shells_from_bad_input(self):
        self.assertEqual(tr.shells_from("", "", 4607), [])
        self.assertEqual(tr.shells_from("junk\n12 x\n", "pjunk\nnzz\n", 4607), [])


class ShellScanTest(Base):
    """The scan's shells: the session's open ones, named from the transcripts' backgroundTaskId lines."""
    claude = ClaudeTest.claude

    def scan_shells(self, shells, now=NOW, req=None):
        procs = self.claude()
        out = self.tasks = os.path.join(self.home, "tasks")
        os.makedirs(out, exist_ok=True)
        live = [tr.Shell(1000 + i, task, started, os.path.join(out, f"{task}.output")) for i, (task, started) in enumerate(shells)]
        for s in live:
            if not os.path.exists(s.out):
                open(s.out, "w").close()
        e = tr.Env(home=self.home, app=os.path.join(self.home, "app"), now=now, procs=procs, git_status=lambda top: None,
                   shells=lambda pid: live if pid == 300 else [])
        req = req or [{"address": "t1", "pid": 100, "harness": "claude", "top": self.wt}]
        return sa.scan(req, e)["agents"]["t1"]["shells"]

    def test_shell_labelled_from_transcript(self):
        self.claude()
        jsonl(os.path.join(self.proj, "S1.jsonl"), [
            use(NOW - 300 * MIN, "u1", "Bash", {"command": "SECRET_CMD", "description": "Wait for the rebuild chain", "run_in_background": True}),
            result(NOW - 300 * MIN, "u1", {"stdout": "", "backgroundTaskId": "be8e8xl3r"}),
        ])
        self.assertEqual(self.scan_shells([("be8e8xl3r", NOW - 300 * MIN)]), [{
            "id": "be8e8xl3r", "label": "Wait for the rebuild chain", "by": None, "startedAt": NOW - 300 * MIN,
            "outputAt": None, "overran": False, "byDone": False}])

    def test_shell_started_by_subagent(self):
        self.claude()
        write(os.path.join(self.subs, "agent-af30.meta.json"), {"description": "Build Myelin 9b", "finished": True})
        jsonl(os.path.join(self.subs, "agent-af30.jsonl"), [
            use(NOW - 600 * MIN, "u1", "Bash", {"command": "SECRET_CMD", "description": "Patch margin.css"}),
            result(NOW - 598 * MIN, "u1", {"stdout": "", "backgroundTaskId": "bphh9l2sg", "timedOutAfterMs": 120000}),
        ])
        [s] = self.scan_shells([("bphh9l2sg", NOW - 600 * MIN)])
        self.assertEqual((s["label"], s["by"], s["overran"], s["byDone"]), ("Patch margin.css", "Build Myelin 9b", True, True))
        self.assertNotIn("SECRET", json.dumps(s))

    def test_shell_without_description_named_by_its_program(self):
        self.claude()
        jsonl(os.path.join(self.proj, "S1.jsonl"), [
            use(NOW - 600 * MIN, "u1", "Bash", {"command": "cd /w/app && python3 - <<'E'\nSECRET_CMD\nE"}),
            result(NOW - 598 * MIN, "u1", {"stdout": "", "backgroundTaskId": "bpe2dvrlv", "timedOutAfterMs": 120000}),
        ])
        [s] = self.scan_shells([("bpe2dvrlv", NOW - 600 * MIN)])
        self.assertEqual(s["label"], "Run python3")
        self.assertNotIn("SECRET", json.dumps(s))

    def test_shell_named_before_the_tail_cut(self):
        self.claude()
        call = use(NOW - 600 * MIN, "u1", "Bash", {"command": "SECRET_CMD", "description": "Wait for the rebuild chain"})
        call["message"].update({"id": "m1", "model": "claude-opus-5-5", "usage": {"input_tokens": 1}})  # Claude's lines carry usage
        jsonl(os.path.join(self.proj, "S1.jsonl"), [call, result(NOW - 598 * MIN, "u1", {"backgroundTaskId": "be8e8xl3r", "timedOutAfterMs": 120000})]
              + [{"type": "attachment", "pad": "x" * 200}] * 5)
        tail, tr.TAIL = tr.TAIL, 400
        try:
            [s] = self.scan_shells([("be8e8xl3r", NOW - 600 * MIN)])
        finally:
            tr.TAIL = tail
        self.assertEqual((s["label"], s["overran"]), ("Wait for the rebuild chain", True))

    def test_shells_failing_keeps_the_agent(self):
        procs = self.claude()
        write(os.path.join(self.subs, "agent-a1.meta.json"), {"description": "Run the tests"})
        jsonl(os.path.join(self.subs, "agent-a1.jsonl"), [use(NOW - 2 * MIN, "u1", "Bash", {"command": "x", "description": "Run"})])

        def boom(pid):
            raise UnicodeDecodeError("utf-8", b"\xff", 0, 1, "bad lsof text")
        e = tr.Env(home=self.home, app=os.path.join(self.home, "app"), now=NOW, procs=procs, git_status=lambda top: None, shells=boom)
        out = sa.scan([{"address": "t1", "pid": 100, "harness": "claude", "top": self.wt}], e)["agents"]["t1"]
        self.assertEqual((out.get("error"), out["shells"], [s["id"] for s in out["subagents"]]), (None, [], ["a1"]))

    def test_shell_output_time(self):
        self.claude()
        [s] = self.scan_shells([("bout", NOW - 60 * MIN)])
        self.assertIsNone(s["outputAt"])  # an empty output file: nothing written yet
        with open(os.path.join(self.tasks, "bout.output"), "w") as f:
            f.write("x")
        m = NOW // MIN * MIN - 3 * MIN  # a minute's start
        for sec in (10, 40):  # a shell writing all the time: the answer changes once a minute, not every scan
            os.utime(os.path.join(self.tasks, "bout.output"), (m / 1000 + sec, m / 1000 + sec))
            [s] = self.scan_shells([("bout", NOW - 60 * MIN)])
            self.assertEqual(s["outputAt"], m)

    def test_young_unnamed_shell_not_counted(self):
        self.claude()
        self.assertEqual(self.scan_shells([("bfresh", NOW - 3 * MIN)]), [])  # a foreground call still running
        [s] = self.scan_shells([("bfresh", NOW - 11 * MIN)])
        self.assertEqual(s["label"], tr.RUN_LABEL)

    def test_shells_stable_across_scans(self):
        self.claude()
        a = self.scan_shells([("bold", NOW - 90 * MIN)])
        b = self.scan_shells([("bold", NOW - 90 * MIN)], now=NOW + MIN)
        self.assertEqual(json.dumps(a), json.dumps(b))

    def test_ended_agent_has_no_shells(self):
        self.claude()
        out = self.scan_shells([("bold", NOW - 90 * MIN)], req=[{"address": "t1", "session": "S1", "harness": "claude", "top": self.wt}])
        self.assertEqual(out, [])


# pi: its sessions are ~/.pi/agent/sessions/--<cwd, / as ->--/<time>_<id>.jsonl, written in omp's shape; pi-subagents
# runs each sub-agent in <session without .jsonl>/<runId>/run-<n>/session.jsonl. pi names its file nowhere but its
# argv (--session), so a live pi's session is the one in its folder written since it started, if it's alone there.
class PiTest(Base):
    START = NOW - 30 * MIN

    def folder(self, cwd=None):
        return os.path.join(self.home, ".pi", "agent", "sessions", "--" + (cwd or self.wt).strip("/").replace("/", "-") + "--")

    def session(self, name="2026-12-12T19-30-19-916Z_01abc.jsonl", mtime=NOW, sub=True):
        path = os.path.join(self.folder(), name)
        hello, scout = os.path.join(self.wt, "hello.py"), os.path.join(self.home, ".pi", "agent", "sessions", "x", "context.md")
        jsonl(path, [
            {"type": "session", "version": 3, "id": "01abc", "cwd": self.wt},
            {"type": "model_change", "provider": "anthropic", "modelId": "claude-opus-5-5"},
            call(NOW - 20 * MIN, "c1", "write", {"path": "hello.py", "content": "SECRET_CONTENT"}),
            {"type": "message", "timestamp": iso(NOW - 20 * MIN), "message": {"role": "assistant", "stopReason": "toolUse", "content": [],
             "usage": {"totalTokens": 1000, "cost": {"total": 0.25}}}},
            oresult(NOW - 20 * MIN, "c1", "write"),
            call(NOW - 10 * MIN, "c2", "subagent", {"agent": "scout", "task": "SECRET_TASK", "label": "read hello.py"}),
            {**oresult(NOW - 9 * MIN, "c2", "subagent"), "message": {**oresult(NOW - 9 * MIN, "c2", "subagent")["message"],
             "details": {"runId": "R1", "results": [{"agent": "scout", "sessionName": "scout: read hello.py"}]}}},
            call(NOW - 2 * MIN, "c3", "subagent", {"agent": "worker", "task": "SECRET_TASK", "label": "sleep 60 test"}),
        ], mtime=mtime)
        if sub:
            root = path[:-6]
            jsonl(os.path.join(root, "R1", "run-0", "session.jsonl"), [
                {"type": "session", "cwd": self.wt, "parentSession": path},
                {"type": "session_info", "name": "subagent-scout-R1-1"},
                call(NOW - 10 * MIN, "s1", "read", {"path": hello}), oresult(NOW - 10 * MIN, "s1", "read"),
                call(NOW - 10 * MIN, "s2", "write", {"path": scout, "content": "SECRET"}), oresult(NOW - 10 * MIN, "s2", "write"),
                {"type": "message", "timestamp": iso(NOW - 9 * MIN), "message": {"role": "assistant", "stopReason": "stop", "content": [{"type": "text", "text": "SECRET_SAY"}]}},
            ], mtime=NOW - 9 * MIN)
            jsonl(os.path.join(root, "R2", "run-0", "session.jsonl"), [
                {"type": "session", "cwd": self.wt, "parentSession": path},
                {"type": "session_info", "name": "subagent-worker-R2-1"},
                call(NOW - MIN, "w1", "bash", {"command": "SECRET_CMD"}),
                {"type": "message", "timestamp": iso(NOW - MIN), "message": {"role": "assistant", "stopReason": "toolUse", "content": []}},
            ], mtime=NOW - MIN)
        return path

    def scan(self, reqs, argv=""):
        e = tr.Env(home=self.home, app=os.path.join(self.home, "app"), now=NOW, procs=lambda pid: [tr.Proc(pid)],
                   git_status=lambda top: None, penv=lambda pid: argv, started=lambda pid: self.START)
        return sa.scan(reqs, e)["agents"], e

    def req(self, address="t1", pid=7, cwd=None):
        return {"address": address, "pid": pid, "harness": "pi", "top": self.wt, "cwd": cwd or self.wt}

    def test_its_session_files_cost_model_and_sub_agents(self):
        self.session("2026-12-11T09-00-00-000Z_old.jsonl", mtime=self.START - MIN, sub=False)  # before it started: not its
        path = self.session()
        agents, e = self.scan([self.req()])
        a = agents["t1"]
        self.assertEqual(a["session"], path)
        self.assertEqual((a["tools"], a["cost"], a["costKind"]), (3, 0.25, "recorded"))
        self.assertEqual([x["rel"] for x in a["edited"]], ["hello.py"])
        subs = {s["id"]: s for s in a["subagents"]}
        self.assertEqual({k: (s["title"], s["running"]) for k, s in subs.items()},
                         {"R1/0": ("scout: read hello.py", False), "R2/0": ("worker: sleep 60 test", True)})
        self.assertEqual([x["rel"] for x in subs["R1/0"]["edited"]], [])  # pi-subagents' own notes under ~/.pi: not its work
        self.assertNotIn("SECRET", json.dumps(a))
        d = sa.detail({**self.req(), "id": "R1/0"}, e)["detail"]
        self.assertEqual((d["title"], d["running"], d["model"]), ("scout: read hello.py", False, None))
        self.assertEqual([s["kind"] for s in d["steps"]], ["read", "edit"])
        self.assertTrue(sa.detail({**self.req(), "id": "R2/0"}, e)["detail"]["running"])
        self.assertIn("error", sa.detail({**self.req(), "id": "../R1"}, e))

    def test_a_forked_sub_agent_counts_only_its_own_work(self):
        # context: "fork" -> <session>/forks/<runId>/<file>.jsonl, opening with a copy of the parent's history
        path = self.session(sub=False)
        fork = os.path.join(path[:-6], "forks", "RF", "2026-12-12T20-52-48-432Z_01f.jsonl")
        jsonl(path, [call(NOW - 2 * MIN, "f1", "subagent", {"agent": "worker", "task": "SECRET", "label": "forked check", "options": {"context": "fork"}}),
                     {**oresult(NOW - MIN, "f1", "subagent"), "message": {**oresult(NOW - MIN, "f1", "subagent")["message"],
                      "details": {"mode": "single", "runId": "RF", "results": [{"index": 0, "exitCode": 0, "sessionFile": fork}]}}}])
        jsonl(fork, [
            {"type": "session", "cwd": self.wt, "parentSession": path},
            {"type": "model_change", "provider": "anthropic", "modelId": "claude-opus-5-5"},
            call(NOW - 20 * MIN, "c1", "write", {"path": "hello.py", "content": "SECRET"}),  # the parent's, copied
            {"type": "message", "timestamp": iso(NOW - 20 * MIN), "message": {"role": "assistant", "stopReason": "toolUse", "content": [],
             "usage": {"totalTokens": 1000, "cost": {"total": 0.25}}}},
            {"type": "session_info", "name": "subagent-worker-RF-1"},
            call(NOW - 2 * MIN, "k1", "bash", {"command": "SECRET_CMD"}), oresult(NOW - 2 * MIN, "k1", "bash"),
            {"type": "message", "timestamp": iso(NOW - MIN), "message": {"role": "assistant", "stopReason": "stop", "content": [],
             "usage": {"totalTokens": 10, "cost": {"total": 0.01}}}},
        ], mtime=NOW - MIN)
        agents, e = self.scan([self.req()])
        sub = next(s for s in agents["t1"]["subagents"] if s["id"] == "RF/0")
        self.assertEqual((sub["title"], sub["running"], sub["tools"], sub["cost"], sub["edited"]), ("worker: forked check", False, 1, 0.01, []))
        d = sa.detail({**self.req(), "session": path, "id": "RF/0"}, e)["detail"]
        self.assertEqual(([x["kind"] for x in d["steps"]], d["model"], d["running"]), (["run"], "claude-opus-5-5", False))

    def test_no_session_written_since_it_started_is_none(self):
        self.session("2026-12-11T09-00-00-000Z_old.jsonl", mtime=self.START - MIN)
        agents, _ = self.scan([self.req()])
        self.assertNotIn("session", agents["t1"])

    def test_two_pis_in_one_folder_are_not_guessed(self):
        self.session()
        agents, _ = self.scan([self.req("t1", 7), self.req("t2", 8)])
        self.assertEqual(("session" in agents["t1"], "session" in agents["t2"]), (False, False))
        self.assertTrue(agents["t1"]["unsure"])  # not an answer that it has ended: the panel keeps what it had

    def test_a_session_another_pane_had_is_never_taken(self):
        path = self.session()  # another pi wrote it and quit: this one, idle since it started, wrote nothing
        agents, _ = self.scan([{**self.req(), "taken": [path]}])
        self.assertNotIn("session", agents["t1"])

    def test_a_session_argument_that_names_no_file_falls_back_to_its_folder(self):
        path = self.session()
        agents, _ = self.scan([self.req()], argv="pi fix the --session flag HOME=/x")
        self.assertEqual(agents["t1"]["session"], path)

    def test_background_and_parallel_runs(self):
        path = self.session(sub=False)
        launch = lambda cid, run_id: {**oresult(NOW - 3 * MIN, cid, "subagent"), "message": {**oresult(NOW - 3 * MIN, cid, "subagent")["message"],
                                      "details": {"mode": "single", "runId": run_id, "results": []}}}
        jsonl(path, [
            call(NOW - 3 * MIN, "b1", "subagent", {"agent": "worker", "task": "SECRET_TASK", "async": True}),
            launch("b1", "R3"),  # launched in the background: its result comes now, empty
            call(NOW - 3 * MIN, "p1", "subagent", {"tasks": [{"agent": "scout", "task": "SECRET_A", "label": "look"}, {"agent": "worker", "task": "SECRET_B"}]}),
            {**oresult(NOW - 2 * MIN, "p1", "subagent"), "message": {**oresult(NOW - 2 * MIN, "p1", "subagent")["message"],
             "details": {"mode": "parallel", "runId": "R4", "results": [{"index": 0, "agent": "scout", "exitCode": 0, "sessionName": "scout: SECRET_A"},
                                                                       {"index": 1, "agent": "worker", "exitCode": 0, "sessionName": "worker: SECRET_B"}]}}},
        ])
        root = path[:-6]
        busy = {"type": "message", "timestamp": iso(NOW - MIN), "message": {"role": "assistant", "stopReason": "toolUse", "content": []}}
        jsonl(os.path.join(root, "R3", "run-0", "session.jsonl"), [{"type": "session_info", "name": "subagent-worker-R3-1"},
                                                                  call(NOW - MIN, "x1", "bash", {"command": "SECRET_CMD"}), busy], mtime=NOW - MIN)
        for n, agent in enumerate(["scout", "worker"]):
            jsonl(os.path.join(root, "R4", f"run-{n}", "session.jsonl"), [{"type": "session_info", "name": f"subagent-{agent}-R4-{n + 1}"},
                  {"type": "message", "timestamp": iso(NOW - 2 * MIN), "message": {"role": "assistant", "stopReason": "stop", "content": []}}], mtime=NOW - 2 * MIN)
        # a workflow call nests its tasks, and may give each task its own run, its result naming each one's log
        jsonl(path, [call(NOW - 3 * MIN, "w1", "subagent", {"workflow": "parallel", "args": {"tasks": [
                         {"agent": "worker", "task": "SECRET", "label": "count a"}, {"agent": "worker", "task": "SECRET", "label": "count b"}]}}),
                     {**oresult(NOW - MIN, "w1", "subagent"), "message": {**oresult(NOW - MIN, "w1", "subagent")["message"], "details": {"mode": "single", "results": [
                         {"index": 0, "exitCode": 0, "sessionFile": os.path.join(root, "RA", "run-0", "session.jsonl")},
                         {"index": 0, "exitCode": 0, "sessionFile": os.path.join(root, "RB", "run-0", "session.jsonl")}]}}}])  # as pi writes it
        for run_id in ("RA", "RB"):
            jsonl(os.path.join(root, run_id, "run-0", "session.jsonl"), [{"type": "session_info", "name": f"subagent-worker-{run_id}-1"}, busy], mtime=NOW - MIN)
        agents, _ = self.scan([self.req()])
        subs = {s["id"]: (s["title"], s["running"]) for s in agents["t1"]["subagents"]}
        self.assertEqual({k: v for k, v in subs.items() if k.startswith(("RA", "RB"))},
                         {"RA/0": ("worker: count a", False), "RB/0": ("worker: count b", False)})
        self.assertEqual({k: v for k, v in subs.items() if k.startswith(("R3", "R4"))},
                         {"R3/0": ("worker", True), "R4/0": ("scout: look", False), "R4/1": ("worker", False)})
        self.assertNotIn("SECRET", json.dumps(agents))

    def test_a_session_id_in_a_folder_with_glob_characters(self):
        self.wt = os.path.join(self.home, "w[1]")  # a folder named like a glob pattern
        os.makedirs(self.wt)
        path = self.session()
        agents, _ = self.scan([self.req("t1", 7), self.req("t2", 8)], argv="pi --session 01abc HOME=/x")  # two pis: no newest-file guess
        self.assertEqual(agents["t1"]["session"], path)

    def test_its_session_argument_is_exact(self):
        path = self.session()
        agents, _ = self.scan([self.req("t1", 7), self.req("t2", 8)], argv=f"pi --session {path} HOME=/x")
        self.assertEqual(agents["t1"]["session"], path)



# Codex rollout lines (0.172 and later): session_meta, turn_context, event_msg (item_completed, token_count, task_*),
# response_item (the model's own calls).
def cx(at, ptype, **payload):
    return {"timestamp": iso(at), "type": "event_msg", "payload": {"type": ptype, **payload}}


def item(at, it):
    return cx(at, "item_completed", item=it)


def ri(at, ptype, **payload):
    return {"timestamp": iso(at), "type": "response_item", "payload": {"type": ptype, **payload}}


def cmeta(at, tid, cwd, parent=None, path=None, nick=None):
    source = {"subagent": {"thread_spawn": {"parent_thread_id": parent, "depth": 1, "agent_path": path, "agent_nickname": nick}}} if parent else "cli"
    return {"timestamp": iso(at), "type": "session_meta", "payload": {"id": tid, "cwd": cwd, "source": source, "cli_version": "0.177.3"}}


def cmd(at, cid, command, code=0, secs=2):
    return item(at, {"type": "CommandExecution", "id": cid, "command": ["/bin/zsh", "-lc", command], "status": "completed",
                     "aggregated_output": "SECRET_OUTPUT", "exit_code": code, "duration": {"secs": secs, "nanos": 0}})


def spawned(at, tid, path, kind="started"):
    return item(at, {"type": "SubAgentActivity", "model": "gpt-6-luna" if kind == "started" else None, "id": f"x-{tid}-{kind}",
                     "kind": kind, "agent_thread_id": tid, "agent_path": path})


def tokens(at, total):
    return cx(at, "token_count", info={"total_token_usage": {"input_tokens": total - 10, "cached_input_tokens": 5, "output_tokens": 10, "total_tokens": total}})


class CodexBase(Base):
    def rollout(self, tid, lines, mtime=NOW):
        path = os.path.join(self.home, ".codex", "sessions", "2026", "12", "12", f"rollout-2026-12-12T19-41-38-{tid}.jsonl")
        jsonl(path, lines, mtime=mtime)
        with open(path) as f:
            body = f.read().split("\n", 1)[1]  # its first line is its session_meta, as Codex writes it: no "not json" first
        with open(path, "w") as f:
            f.write(body)
        os.utime(path, (mtime / 1000, mtime / 1000))
        return path

    def session(self):
        notes = os.path.join(self.wt, "notes.md")
        self.parent = self.rollout("P1", [
            cmeta(NOW - 30 * MIN, "P1", self.wt),
            {"timestamp": iso(NOW - 30 * MIN), "type": "turn_context", "payload": {"model": "gpt-6-luna"}},
            cx(NOW - 30 * MIN, "task_started", turn_id="T1"),
            item(NOW - 30 * MIN, {"type": "UserMessage", "content": [{"type": "text", "text": "SECRET_TASK"}]}),
            cmd(NOW - 29 * MIN, "exec-1", "SECRET_CMD pwd"),
            tokens(NOW - 29 * MIN, 1000),
            item(NOW - 28 * MIN, {"type": "FileChange", "id": "exec-2", "status": "completed", "stdout": "SECRET_OUTPUT",
                                  "changes": {notes: {"type": "update", "unified_diff": "+SECRET_EDIT", "move_path": None}}}),
            spawned(NOW - 10 * MIN, "S1", "/root/inspect_hello"),
            spawned(NOW - 9 * MIN, "S1", "/root/inspect_hello", "completed"),
            spawned(NOW - 2 * MIN, "S2", "/root/sleep_sixty"),
            tokens(NOW - 2 * MIN, 5000),
        ])
        self.s1 = self.rollout("S1", [  # a fork: its parent's meta and history copied in before its own turn
            cmeta(NOW - 10 * MIN, "S1", self.wt, "P1", "/root/inspect_hello", "Bohr"),
            cmeta(NOW - 30 * MIN, "P1", self.wt),
            cx(NOW - 30 * MIN, "task_started", turn_id="T1"),
            ri(NOW - 29 * MIN, "custom_tool_call", call_id="copied-1", name="exec", input="SECRET_CMD"),
            ri(NOW - 10 * MIN, "function_call", call_id="copied-2", name="spawn_agent", arguments="{}"),
            cx(NOW - 10 * MIN, "turn_aborted", turn_id="T1"),
            cx(NOW - 10 * MIN, "task_started", turn_id="T2"),
            {"timestamp": iso(NOW - 10 * MIN), "type": "turn_context", "payload": {"model": "gpt-6-luna"}},
            ri(NOW - 10 * MIN, "custom_tool_call", call_id="c1", name="exec", input="SECRET_CMD"),
            cmd(NOW - 10 * MIN, "exec-s1", "cat hello.py", secs=3),
            ri(NOW - 10 * MIN, "custom_tool_call_output", call_id="c1", output="SECRET_OUTPUT"),
            spawned(NOW - 10 * MIN, "S3", "/root/inspect_hello/check"),
            tokens(NOW - 9 * MIN, 300),
            item(NOW - 9 * MIN, {"type": "AgentMessage", "content": [{"type": "Text", "text": "SECRET_SAY"}]}),
            cx(NOW - 9 * MIN, "task_complete", turn_id="T2", last_agent_message="SECRET_SAY"),
        ], mtime=NOW - 9 * MIN)
        self.s3 = self.rollout("S3", [
            cmeta(NOW - 10 * MIN, "S3", self.wt, "S1", "/root/inspect_hello/check", "Kuhn"),
            cx(NOW - 10 * MIN, "task_started", turn_id="T3"),
            cx(NOW - 10 * MIN, "task_complete", turn_id="T3"),
        ], mtime=NOW - 10 * MIN)
        self.s2 = self.rollout("S2", [
            cmeta(NOW - 2 * MIN, "S2", self.wt, "P1", "/root/sleep_sixty", "Wegener"),
            cx(NOW - 2 * MIN, "task_started", turn_id="T4"),
            ri(NOW - MIN, "custom_tool_call", call_id="c2", name="exec", input="SECRET_CMD"),
        ], mtime=NOW - MIN)
        return self.parent

    def env(self, files=None):
        return tr.Env(home=self.home, app=os.path.join(self.home, "app"), now=NOW, procs=lambda pid: [tr.Proc(pid)],
                      git_status=lambda top: None, files=files or (lambda pid: [self.parent, self.s1, self.s2, "/dev/null"]))

    def req(self, **kw):
        return {"address": "t1", "pid": 7, "harness": "codex", "top": self.wt, "cwd": self.wt, **kw}



class CodexTest(CodexBase):
    def test_its_rollout_tokens_edits_and_sub_agents(self):
        path = self.session()
        a = sa.scan([self.req()], self.env())["agents"]["t1"]
        self.assertEqual(a["session"], path)
        self.assertEqual((a["tools"], a["tokens"], a["cost"]), (4, 5000, None))  # Codex records no cost
        self.assertEqual([x["rel"] for x in a["edited"]], ["notes.md"])
        subs = {s["id"]: s for s in a["subagents"]}
        self.assertEqual(sorted(subs), ["inspect_hello", "inspect_hello/check", "sleep_sixty"])
        s1, s2 = subs["inspect_hello"], subs["sleep_sixty"]
        self.assertEqual((s1["title"], s1["running"], s1["tools"], s1["tokens"]), ("Bohr: inspect hello", False, 2, 300))
        self.assertEqual((s2["title"], s2["running"], s2["action"]), ("Wegener: sleep sixty", True, tr.RUN_LABEL))
        self.assertFalse(subs["inspect_hello/check"]["running"])
        for secret in ("SECRET_TASK", "SECRET_CMD", "SECRET_OUTPUT", "SECRET_EDIT", "SECRET_SAY"):
            self.assertNotIn(secret, json.dumps(a))

    def test_its_rollout_is_the_one_its_process_holds_open(self):
        self.session()
        other = self.rollout("P2", [cmeta(NOW, "P2", self.wt)])
        one = lambda files: sa.scan([self.req()], self.env(lambda pid: files))["agents"]["t1"].get("session")
        self.assertEqual(one([self.s1, self.parent]), self.parent)  # its sub-agents' rollouts are open too
        self.assertIsNone(one([self.parent, other]))  # two of its own: never a guess
        self.assertIsNone(one([]))
        self.assertIsNone(one([os.path.join(self.home, "rollout-x.jsonl")]))  # only under ~/.codex/sessions

    def test_an_ended_codex_by_its_remembered_rollout(self):
        path = self.session()
        e = self.env(lambda pid: [])
        a = sa.scan([{"address": "ended:x", "session": path, "harness": "codex", "top": self.wt}], e)["agents"]["ended:x"]
        self.assertEqual(len(a["subagents"]), 3)
        outside = os.path.join(self.home, "rollout-x.jsonl")
        jsonl(outside, [cmeta(NOW, "X", self.wt)])
        self.assertEqual(sa.scan([{"address": "ended:y", "session": outside, "harness": "codex"}], e)["agents"]["ended:y"]["subagents"], [])

    def test_a_long_rollout_keeps_its_early_sub_agents_and_counts(self):
        self.session()
        with unittest.mock.patch.object(tr, "TAIL", 200):  # the parent's lines are all before the last 200 bytes
            a = sa.scan([self.req()], self.env())["agents"]["t1"]
            self.assertEqual((a["tools"], len(a["subagents"])), (4, 3))
            self.assertIn("detail", sa.detail({**self.req(), "id": "inspect_hello"}, self.env()))

    def test_a_finished_sub_agent_given_more_work_is_running_again(self):
        self.session()
        with open(self.s1, "a") as f:  # its parent's follow-up: a new turn after its completed record
            f.write(json.dumps(cx(NOW - MIN, "task_started", turn_id="T9")) + "\n")
        os.utime(self.s1, (NOW / 1000, NOW / 1000))
        a = sa.scan([self.req()], self.env())["agents"]["t1"]
        self.assertTrue({s["id"]: s for s in a["subagents"]}["inspect_hello"]["running"])
        self.assertTrue(sa.detail({**self.req(), "id": "inspect_hello"}, self.env())["detail"]["running"])

    def test_odd_records_never_break_its_reading(self):
        self.session()
        with open(self.parent, "a") as f:
            for o in (ri(NOW, "custom_tool_call", call_id=["x"], name="exec"), ri(NOW, "function_call_output", call_id={"a": 1}),
                      cx(NOW, "token_count", info={"total_token_usage": 7}),
                      item(NOW, {"type": "CommandExecution", "id": ["x"], "duration": {"secs": "2"}, "command": 5}),
                      item(NOW, {"type": "SubAgentActivity", "kind": "failed", "agent_thread_id": "S9", "agent_path": "/root/x"})):
                f.write(json.dumps(o) + "\n")
        a = sa.scan([self.req()], self.env())["agents"]["t1"]
        self.assertNotIn("error", a)
        self.assertEqual(a["tokens"], 5000)

    def test_a_forked_sub_agents_details_and_steps_are_its_own(self):
        self.session()
        e = self.env()
        d = sa.detail({**self.req(), "id": "inspect_hello"}, e)["detail"]
        self.assertEqual((d["title"], d["running"], d["model"], d["result"]), ("Bohr: inspect hello", False, "gpt-6-luna", "SECRET_SAY"))
        self.assertEqual([(s["kind"], s["target"], s["ok"], s["ms"]) for s in d["steps"]], [("run", "cat", True, 3000), ("agent", "check", None, None)])
        self.assertTrue(sa.detail({**self.req(), "id": "sleep_sixty"}, e)["detail"]["running"])
        self.assertEqual(sa.detail({**self.req(), "id": "inspect_hello/check"}, e)["detail"]["title"], "Kuhn: check")
        st = sa.step({**self.req(), "id": "inspect_hello", "call": "exec-s1"}, e)["step"]
        self.assertEqual((st["input"], st["ok"], st["output"]), ("cat hello.py", True, "SECRET_OUTPUT"))
        for bad in ("../S1", "nope", "inspect_hello/../sleep_sixty"):
            self.assertIn("error", sa.detail({**self.req(), "id": bad}, e))


def minute(at):
    return at // 60_000 * 60_000


class OmpShellTest(Base):
    """omp's background services: units in its daemon's database (~/.omp/run/daemon/daemon.db) its session owns."""
    UNIT = "77db292c-ddbf-4243-9f0b-662566cb861b"

    def setUp(self):
        super().setUp()
        sdir = os.path.join(self.home, ".omp", "agent", "sessions", "-repo")
        session = os.path.join(sdir, "2026-12-12T19-30-19-977Z_01a26bbc-1cc9.jsonl")
        jsonl(session, [{"type": "session", "id": "01a26bbc-1cc9", "cwd": self.wt}])
        ptr = os.path.join(self.home, ".omp", "agent", "terminal-sessions", "ttys009")
        os.makedirs(os.path.dirname(ptr))
        with open(ptr, "w") as f:
            f.write(f"{self.wt}\n{session}\n")
        daemon = os.path.join(self.home, ".omp", "run", "daemon")
        os.makedirs(daemon)
        import sqlite3
        con = sqlite3.connect(os.path.join(daemon, "daemon.db"))
        con.execute("create table units (id text primary key, kind text, label text, snapshot text, owner text, updated_at integer)")
        unit = lambda uid, kind, owner, state, label="parity-ticker": con.execute("insert into units values (?,?,?,?,?,?)", (
            uid, kind, label, json.dumps({"id": uid, "kind": kind, "state": state, "pids": [123] if state == "ready" else [],
                                          "startedAt": NOW - 20 * MIN, "owner": owner, "label": label,
                                          "command": "/x/omp __omp_worker_shell_process --source /x/shell.sh -- SECRET_CMD loop"}), owner, NOW))
        unit(self.UNIT, "proc", "01a26bbc-1cc9", "ready")
        unit("u2", "proc", "01a26bbc-1cc9", "exited")
        unit("u3", "proc", "someone-else", "ready")
        unit("u4", "mcp", "01a26bbc-1cc9", "ready", "mcp plaud")
        con.commit()
        con.close()
        out = os.path.join(daemon, "units", self.UNIT, "output.log")
        os.makedirs(os.path.dirname(out))
        with open(out, "w") as f:
            f.write("SECRET_OUT 1\nSECRET_OUT 2\n")
        os.utime(out, ((NOW - 2 * MIN) / 1000, (NOW - 2 * MIN) / 1000))

    def env(self):
        procs = lambda pid: [tr.Proc(7, None), tr.Proc(8, "ttys009")] if pid == 7 else []
        return env(self.home, procs)

    def test_its_sessions_running_services_are_its_shells(self):
        out = sa.scan([{"address": "t2", "pid": 7, "harness": "omp", "top": self.wt}], self.env())["agents"]["t2"]
        self.assertEqual(out["shells"], [{"id": self.UNIT, "label": "parity-ticker", "by": None, "startedAt": NOW - 20 * MIN,
                                          "outputAt": minute(NOW - 2 * MIN), "overran": False, "byDone": False}])
        self.assertNotIn("SECRET", json.dumps(out))

    def test_no_daemon_no_shells(self):
        os.remove(os.path.join(self.home, ".omp", "run", "daemon", "daemon.db"))
        out = sa.scan([{"address": "t2", "pid": 7, "harness": "omp", "top": self.wt}], self.env())["agents"]["t2"]
        self.assertEqual(out["shells"], [])

    def test_its_window_command_and_output(self):
        ask = lambda task: sa.shell({"pid": 7, "harness": "omp", "top": self.wt, "task": task}, self.env())
        sh = ask(self.UNIT)["shell"]
        self.assertEqual((sh["command"], sh["output"], sh["startedAt"], sh["more"]), ("SECRET_CMD loop", "SECRET_OUT 1\nSECRET_OUT 2", NOW - 20 * MIN, False))
        self.assertEqual(ask("u2")["error"]["code"], "gone")  # exited
        self.assertEqual(ask("u3")["error"]["code"], "gone")  # another session's
        self.assertEqual(ask("../x")["error"]["code"], "bad-request")

    def test_its_window_when_the_daemon_database_cant_be_read(self):
        with open(os.path.join(self.home, ".omp", "run", "daemon", "daemon.db"), "wb") as f:
            f.write(b"not a database" * 100)
        r = sa.shell({"pid": 7, "harness": "omp", "top": self.wt, "task": self.UNIT}, self.env())
        self.assertEqual(r["error"]["code"], "unreadable")  # said plainly, not an internal error


def exec_call(at, cid, js):
    return ri(at, "custom_tool_call", call_id=cid, name="exec", input=js)


def exec_out(at, cid, **result):
    return ri(at, "custom_tool_call_output", call_id=cid, output=[
        {"type": "input_text", "text": "Script completed\nWall time 0.4 seconds\nOutput:\n"}, {"type": "input_text", "text": json.dumps(result)}])


class CodexShellTest(CodexBase):
    """Codex's background commands: an exec_command that yields with a session_id and no exit_code is still running,
    until a CommandExecution record with that process_id says it ended. Codex keeps no output file: its window shows
    the last output Codex read from it."""
    LOOP = 'for i in $(seq 1 180); do echo SECRET_TICK $i; sleep 5; done'

    def session(self):
        path = super().session()
        lines = [
            exec_call(NOW - 20 * MIN, "b1", f'const r = await tools.exec_command({{cmd:{json.dumps(self.LOOP)},yield_time_ms:250}});\ntext(JSON.stringify(r));\n'),
            exec_out(NOW - 20 * MIN, "b1", chunk_id="a", session_id=43396, output="SECRET_TICK 1\n"),
            exec_call(NOW - 19 * MIN, "b2", 'const r = await tools.exec_command({cmd:"npm run dev",yield_time_ms:250});'),
            exec_out(NOW - 19 * MIN, "b2", session_id=500, output="SECRET_DEV\n"),
            cmd(NOW - 15 * MIN, "exec-b2", "npm run dev"),
            exec_call(NOW - 3 * MIN, "p1", 'const r = await tools.write_stdin({session_id:43396,chars:"",yield_time_ms:1000});'),
            exec_out(NOW - 3 * MIN, "p1", output="SECRET_TICK 9\n"),
        ]
        lines[4]["payload"]["item"]["process_id"] = "500"
        with open(path, "a") as f:
            f.write("".join(json.dumps(x) + "\n" for x in lines))
        with open(self.s2, "a") as f:
            f.write(json.dumps(exec_call(NOW - MIN, "w1", 'await tools.exec_command({cmd:"sleep 300",yield_time_ms:100});')) + "\n")
            f.write(json.dumps(exec_out(NOW - MIN, "w1", session_id=777, output="")) + "\n")
        os.utime(path, (NOW / 1000, NOW / 1000))
        return path

    def test_its_commands_still_running_are_its_shells(self):
        self.session()
        a = sa.scan([self.req()], self.env())["agents"]["t1"]
        shells = {s["id"]: s for s in a["shells"]}
        self.assertEqual(sorted(shells), ["43396", "777"])  # 500 ended
        self.assertEqual(shells["43396"], {"id": "43396", "label": tr.RUN_LABEL, "by": None, "startedAt": NOW - 20 * MIN,
                                           "outputAt": minute(NOW - 3 * MIN), "overran": False, "byDone": False})
        self.assertEqual((shells["777"]["label"], shells["777"]["by"]), ("sleep", "Wegener: sleep sixty"))
        self.assertNotIn("SECRET", json.dumps(a["shells"]))

    def test_an_ended_codex_has_no_shells(self):
        path = self.session()
        a = sa.scan([{"address": "ended:x", "session": path, "harness": "codex", "top": self.wt}], self.env(lambda pid: []))["agents"]["ended:x"]
        self.assertEqual(a["shells"], [])

    def test_its_window_command_and_the_output_codex_read(self):
        self.session()
        ask = lambda task: sa.shell({**self.req(), "task": task}, self.env())
        sh = ask("43396")["shell"]
        self.assertEqual((sh["command"], sh["output"], sh["startedAt"], sh["read"]), (self.LOOP, "SECRET_TICK 9", NOW - 20 * MIN, True))
        self.assertEqual(ask("777")["shell"]["by"], "Wegener: sleep sixty")
        self.assertEqual(ask("500")["error"]["code"], "gone")
        self.assertEqual(ask("x/1")["error"]["code"], "bad-request")

    def states(self, at, **sessions):
        """Codex's own record of its command sessions: Running, Exited, or None once collected."""
        return {"timestamp": iso(at), "type": "world_state", "payload": {"full": False, "state": {"command_sessions": {
            "sessions": {sid: (None if v is None else {"status": v}) for sid, v in sessions.items()}}}}}

    def add(self, path, lines):
        with open(path, "a") as f:
            f.write("".join(json.dumps(x) + "\n" for x in lines))
        os.utime(path, (NOW / 1000, NOW / 1000))

    def test_a_forks_copy_of_its_parents_running_command_is_not_its_shell(self):
        path = self.session()
        with open(self.s1) as f:  # the fork's copy of the parent's history holds the start of 43396
            rows = [json.loads(x) for x in f]
        copied = [exec_call(NOW - 20 * MIN, "b1", f'const r = await tools.exec_command({{cmd:{json.dumps(self.LOOP)},yield_time_ms:250}});'),
                  exec_out(NOW - 20 * MIN, "b1", session_id=43396, output="SECRET_TICK 1\n"),
                  self.states(NOW - 20 * MIN, **{"43396": "Running"})]  # Codex copies its session states too
        rows = rows[:3] + copied + rows[3:6] + [cx(NOW - 10 * MIN, "thread_settings_applied")] + rows[6:]
        with open(self.s1, "w") as f:
            f.write("".join(json.dumps(x) + "\n" for x in rows))
        os.utime(self.s1, ((NOW - 9 * MIN) / 1000, (NOW - 9 * MIN) / 1000))
        a = sa.scan([self.req()], self.env())["agents"]["t1"]
        self.assertEqual(sorted((s["id"], s["by"] or "") for s in a["shells"]), [("43396", ""), ("777", "Wegener: sleep sixty")])
        self.add(path, [cmd(NOW - MIN, "exec-b1", self.LOOP)])  # it ended: only the parent's rollout says so
        with open(path) as f:
            rows = [json.loads(x) for x in f]
        rows[-1]["payload"]["item"]["process_id"] = "43396"
        with open(path, "w") as f:
            f.write("".join(json.dumps(x) + "\n" for x in rows))
        os.utime(path, (NOW / 1000, NOW / 1000))
        a = sa.scan([self.req()], self.env())["agents"]["t1"]
        self.assertEqual([s["id"] for s in a["shells"]], ["777"])
        self.assertEqual(sa.shell({**self.req(), "task": "43396"}, self.env())["error"]["code"], "gone")

    def test_codexs_own_record_says_which_commands_run(self):
        path = self.session()
        self.add(path, [
            self.states(NOW - 20 * MIN, **{"43396": "Running"}),
            # a script that prints only part of the answer: its session's id isn't in it
            exec_call(NOW - 5 * MIN, "q1", 'const r = await tools.exec_command({cmd:"npm run serve",yield_time_ms:250});\ntext(JSON.stringify({output:r.output}));'),
            exec_out(NOW - 5 * MIN, "q1", output="SECRET_SERVE\n"),
            self.states(NOW - 5 * MIN, **{"600": "Running"}),
            self.states(NOW - 4 * MIN, **{"43396": "Exited"}),
        ])
        shells = {s["id"]: s for s in sa.scan([self.req()], self.env())["agents"]["t1"]["shells"]}
        self.assertEqual(sorted(shells), ["600", "777"])  # 43396 exited, though nothing polled it
        self.assertEqual((shells["600"]["label"], shells["600"]["startedAt"]), ("npm run", NOW - 5 * MIN))
        sh = sa.shell({**self.req(), "task": "600"}, self.env())["shell"]
        self.assertEqual((sh["command"], sh["startedAt"]), ("npm run serve", NOW - 5 * MIN))
        self.assertEqual(sa.shell({**self.req(), "task": "43396"}, self.env())["error"]["code"], "gone")
        self.add(path, [self.states(NOW - MIN, **{"600": None})])  # collected
        self.assertEqual([s["id"] for s in sa.scan([self.req()], self.env())["agents"]["t1"]["shells"]], ["777"])

    def test_a_poll_that_read_nothing_isnt_output(self):
        path = self.session()
        self.add(path, [exec_call(NOW - MIN, "p2", 'const r = await tools.write_stdin({session_id:43396,chars:"",yield_time_ms:1000});'),
                        exec_out(NOW - MIN, "p2", output=""),
                        {"not": "a call"}, ["call_id"], "call_id"])  # lines that aren't records
        shells = {s["id"]: s for s in sa.scan([self.req()], self.env())["agents"]["t1"]["shells"]}
        self.assertEqual(shells["43396"]["outputAt"], minute(NOW - 3 * MIN))
        sh = sa.shell({**self.req(), "task": "43396"}, self.env())["shell"]
        self.assertEqual((sh["output"], sh["outputAt"]), ("SECRET_TICK 9", minute(NOW - 3 * MIN)))


if __name__ == "__main__":
    unittest.main()
