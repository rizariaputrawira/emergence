import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import side
from claude_runtime import descendants, windows_processes
from test_side import claude_home

SID = "11111111-2222-3333-4444-555555555555"
MODS = Path(__file__).resolve().parent.parent

GRAPH = """
import json, os, sys
import subagents as graph
from test_subagents import jsonl, msg, NOW
pid, sid = int(sys.argv[1]), sys.argv[2]
root = os.environ['CLAUDE_CONFIG_DIR']
if sys.argv[3] == 'prepare':
    jsonl(os.path.join(root, 'projects', '-w-margo', sid, 'subagents', 'agent-a1.jsonl'), [msg(NOW, 'task-1')])
if sys.platform == 'win32':
    def fail(argv):
        raise AssertionError(argv)
    graph.run = fail
env = graph.real_env()
if sys.platform == 'win32':
    assert env.shells(pid) == [] and env.penv(pid) == ''
req = {'address': 't', 'harness': 'claude', 'pid': pid}
print(json.dumps(graph.scan([req], env)['agents']['t']))
"""
CONTEXT = """
import json, os, sys
import context
from test_context import claude_files, claude_turn
pid, sid = int(sys.argv[1]), sys.argv[2]
root = os.environ['CLAUDE_CONFIG_DIR']
if sys.argv[3] == 'prepare':
    with open(os.path.join(root, 'projects', '-w-margo', sid + '.jsonl'), 'a', encoding='utf-8') as f:
        f.write(json.dumps(claude_turn(182000)) + '\\n')
    # Reuse the standard settings/catalog fixtures at the custom root.
    temp = os.path.join(root, 'fixture')
    claude_files(temp, {'autoCompactWindow': '250k'}, 1_000_000)
    for name in ('settings.json', 'cache'):
        os.replace(os.path.join(temp, '.claude', name), os.path.join(root, name))
if sys.platform == 'win32':
    def fail(argv):
        raise AssertionError(argv)
    context.side.run = fail
env = context.side.real_env()
print(json.dumps(context.read({'harness': 'claude', 'pid': pid}, env)))
"""


class ClaudeRuntimeTest(unittest.TestCase):
    def test_traversal(self):
        rows = {1: (0, "herdr"), 2: (1, "shell"), 3: (2, "claude"), 4: (1, "unrelated"),
                6: (5, "orphan"), 7: (8, "cycle"), 8: (7, "cycle")}
        self.assertEqual(descendants(rows, 1), [1, 2, 4, 3])
        self.assertEqual(descendants(rows, 2), [2, 3])
        self.assertEqual(descendants(rows, 3), [3])
        self.assertEqual(descendants(rows, 5), [])
        self.assertEqual(descendants(rows, 7), [7, 8])

    def test_live_child_from_terminal_parent_and_direct_pid(self):
        with tempfile.TemporaryDirectory() as home:
            child = subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.read()"], stdin=subprocess.PIPE)
            try:
                claude_home(home, child.pid)
                with patch.dict(os.environ), patch.object(side.os.path, "expanduser", return_value=home):
                    os.environ.pop("CLAUDE_CONFIG_DIR", None)
                    env = side.real_env()
                    if sys.platform == "win32":
                        self.assertEqual(windows_processes()[child.pid], (os.getpid(), os.path.basename(sys.executable)))
                    for pid in (os.getpid(), child.pid):
                        found = side.handle("locate", {"harness": "claude", "pid": pid}, env)
                        self.assertEqual(found["session"]["id"], SID)
            finally:
                child.terminate()
                child.communicate(timeout=5)

    def test_shared_config_root_and_quiet_missing_or_invalid_session(self):
        with tempfile.TemporaryDirectory() as home:
            child = subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.read()"], stdin=subprocess.PIPE)
            try:
                claude_home(home, child.pid)
                root = Path(home, "Claude Data [test]")
                shutil.copytree(Path(home, ".claude"), root)
                empty = Path(home, "empty [test]")
                empty.mkdir()

                def reader(mod, script, prepare):
                    proc = subprocess.run([sys.executable, "-c", script, str(child.pid), SID, prepare],
                                          cwd=MODS / mod, capture_output=True, text=True, timeout=10, check=True)
                    self.assertEqual(proc.stderr, "")
                    return json.loads(proc.stdout)

                req = {"harness": "claude", "pid": child.pid}
                with patch.dict(os.environ, {"HOME": home, "USERPROFILE": home, "HERDR_APP_HOME": home,
                                             "CLAUDE_CONFIG_DIR": str(root)}):
                    env = side.real_env()
                    graph = reader("agent-graph", GRAPH, "prepare")
                    self.assertEqual(graph["session"], SID)
                    self.assertEqual([sub["id"] for sub in graph["subagents"]], ["a1"])
                    if sys.platform == "win32":
                        self.assertEqual(graph["subagents"][0]["costKind"], "estimate")
                        self.assertEqual(graph["shells"], [])
                    numbers = reader("status-plus", CONTEXT, "prepare")
                    self.assertEqual((numbers["used"], numbers["point"], numbers["window"]), (182000, 217000, 1_000_000))
                    self.assertEqual(side.handle("locate", req, env)["session"]["id"], SID)
                    record = root / "sessions" / f"{child.pid}.json"
                    for raw in ('[1]', '{"sessionId": "bad\\n"}', '{', '{"sessionId": "../other"}'):
                        record.write_text(raw, encoding="utf-8")
                        self.assertEqual(side.handle("locate", req, env)["error"]["code"], "not-found")
                    self.assertNotIn("session", reader("agent-graph", GRAPH, "read"))
                    self.assertIn("error", reader("status-plus", CONTEXT, "read"))
                    os.environ["CLAUDE_CONFIG_DIR"] = str(empty)
                    self.assertEqual(side.handle("locate", req, env)["error"]["code"], "not-found")
                    self.assertNotIn("session", reader("agent-graph", GRAPH, "read"))
                    self.assertIn("error", reader("status-plus", CONTEXT, "read"))
            finally:
                child.terminate()
                child.communicate(timeout=5)

    def test_empty_snapshot_cached(self):
        with patch.object(side.sys, "platform", "win32"), patch.object(side, "windows_processes", return_value={}) as snap:
            env = side.real_env()
            self.assertEqual(env.procs(3), [])
            self.assertEqual(env.procs(4), [])
            snap.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
