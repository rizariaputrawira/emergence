import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import unittest.mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import context  # noqa: E402
from session_lookup import Env, Proc  # noqa: E402

SECRET = "MARKER-never-in-the-answer"


def jl(path, records):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write("".join(json.dumps(r) + "\n" for r in records))


def claude_turn(n, model="claude-opus-5-5", side_chain=False, effort=None):
    u = {"input_tokens": n - 300, "cache_read_input_tokens": 200, "cache_creation_input_tokens": 100, "output_tokens": 9}
    r = {"type": "assistant", "isSidechain": side_chain, "message": {"model": model, "usage": u, "content": [{"type": "text", "text": SECRET}]}}
    return {**r, "effort": effort} if effort else r


def omp_turn(prompt, total=None):
    m = {"role": "assistant", "provider": "anthropic", "model": "claude-opus-5-5", "content": [{"type": "text", "text": SECRET}],
         "usage": {"totalTokens": total or prompt + 50}}
    if prompt:
        m["contextSnapshot"] = {"promptTokens": prompt}
    return {"type": "message", "message": m}


def claude_files(home, settings, window):
    jl(os.path.join(home, ".claude", "settings.json"), [settings])
    cat = os.path.join(home, ".claude", "cache", "model-catalog")
    jl(os.path.join(cat, "x-cc.badges.json"), [{"catalog": {"surface": "cc", "config": {"models": [{"id": "claude-opus-5-5"}]}}}])
    jl(os.path.join(cat, "x-cc.json"), [{"catalog": {"surface": "cc", "config": {"models": [{"id": "claude-opus-5-5", "runtime": {"max_input_tokens": window}}]}}}])


class ScanTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.f = os.path.join(self.dir, "s.jsonl")

    def test_claude_usage_deep_before_a_long_last_line(self):
        jl(self.f, [claude_turn(1000), claude_turn(182000), claude_turn(5000, side_chain=True),
                    {"type": "assistant", "message": {"model": "<synthetic>", "usage": {"input_tokens": 0}}},
                    {"type": "user", "message": {"content": SECRET * 2000}}])
        self.assertEqual(context.scan(self.f, "claude", chunk=64), (182000, "claude-opus-5-5", None))

    def test_claude_effort_from_the_last_request(self):
        jl(self.f, [claude_turn(1000, effort="low"), claude_turn(2000, effort="high")])
        self.assertEqual(context.scan(self.f, "claude"), (2000, "claude-opus-5-5", "high"))

    def test_claude_compaction_with_nothing_after_it(self):
        jl(self.f, [claude_turn(368000), {"type": "system", "subtype": "compact_boundary", "compactMetadata": {"preTokens": 368674, "postTokens": 70362}},
                    {"type": "user", "isCompactSummary": True, "message": {"content": SECRET}}])
        self.assertEqual(context.scan(self.f, "claude", chunk=64), (70362, "claude-opus-5-5", None))

    def test_omp_snapshot_then_total_then_compaction(self):
        jl(self.f, [omp_turn(90000), {"type": "model_usage", "usage": {"totalTokens": 7}}])
        self.assertEqual(context.scan(self.f, "omp"), (90000, ["anthropic", "claude-opus-5-5"], None))
        jl(self.f, [omp_turn(None, total=1234)])
        self.assertEqual(context.scan(self.f, "omp")[0], 1234)
        jl(self.f, [omp_turn(209780), {"type": "compaction", "tokensBefore": 209780, "tokensAfter": 75968, "summary": SECRET}])
        self.assertEqual(context.scan(self.f, "omp"), (75968, ["anthropic", "claude-opus-5-5"], None))

    def test_nothing_within_the_limit(self):
        jl(self.f, [claude_turn(1000), {"type": "user", "message": {"content": "x" * 5000}}])
        self.assertEqual(context.scan(self.f, "claude", chunk=64, limit=1024), (None, None, None))


class PointTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()

    def claude_files(self, settings, window):
        claude_files(self.home, settings, window)

    def test_claude_window_skips_a_catalog_entry_without_one(self):
        self.claude_files({}, 1000000)  # x-cc.badges.json, read first, names the model with no max_input_tokens
        self.assertEqual(context.claude_window(self.home, "claude-opus-5-5"), 1000000)
        self.assertIsNone(context.claude_window(self.home, "claude-other"))

    def catalog(self, name, fetched, models, surface="cc"):
        jl(os.path.join(self.home, ".claude", "cache", "model-catalog", name), [{"fetchedAt": fetched, "catalog": {"surface": surface, "config": {"models": models}}}])

    def test_claude_name_from_the_newest_cc_file_that_names_it(self):
        self.catalog("a-cc.json", 100, [{"id": "claude-opus-5-5", "name": "Opus Old"}])
        self.catalog("b-cc.json", 300, [{"id": "claude-opus-5-5", "name": "Opus 5.5"}])
        self.catalog("c-cc.badges.json", 400, [{"id": "claude-opus-5-5"}])  # newest, but names no model
        self.catalog("d-ccd.json", 500, [{"id": "claude-opus-5-5", "name": "Desktop name"}], surface="ccd")
        self.assertEqual(context.claude_name(self.home, "claude-opus-5-5"), "Opus 5.5")
        self.assertIsNone(context.claude_name(self.home, "claude-other"))

    def test_claude_window_from_the_newest_cc_file_that_has_one_as_the_name(self):
        win = lambda n: [{"id": "claude-opus-5-5", "runtime": {"max_input_tokens": n}}]
        self.catalog("a-cc.json", 300, win(1000000))
        self.catalog("0-cc.json", 100, win(200000))  # first by name, but older
        self.catalog("c-cc.badges.json", 400, [{"id": "claude-opus-5-5"}])  # newest, but has no window
        self.catalog("d-ccd.json", 500, win(5), surface="ccd")
        self.assertEqual(context.claude_window(self.home, "claude-opus-5-5"), 1000000)

    def test_claude_estimate_from_the_setting_stays_there_past_it(self):
        p, why = context.claude_point(400000, 182000, 1000000)
        self.assertEqual(p, 367000)
        self.assertIn("autoCompactWindow", why)
        self.assertEqual(context.claude_point(400000, 370000, 1000000), (367000, why))  # the set point: past it is red

    def test_claude_default_moves_to_the_full_window_once_past_it(self):
        self.assertEqual(context.claude_point(None, 182000, 1000000)[0], 367000)
        self.assertEqual(context.claude_point(None, 370000, 1000000), (967000, "the model's full window, less 33k"))

    def test_claude_setting_past_the_models_window_is_capped_at_it(self):
        # autoCompactWindow 400k on a 200k model: Claude Code compacts below the model's window, never at 367k
        self.assertEqual(context.claude_point(400000, 1000, 200000), (167000, "autoCompactWindow 400k, capped at the window, less 33k"))
        self.assertEqual(context.claude_point(400000, 180000, 200000)[0], 167000)
        self.assertEqual(context.claude_point(400000, 1000, None)[0], 367000)  # no window known: the setting as it is

    def test_claude_default_and_unknown(self):
        self.assertEqual(context.claude_point(None, 1000, 200000)[0], 167000)
        self.assertIsNone(context.claude_point(None, 1000, None)[0])

    def omp_files(self, config):
        os.makedirs(os.path.join(self.home, ".omp", "agent"))
        with open(os.path.join(self.home, ".omp", "agent", "config.yml"), "w") as f:
            f.write(config)
        con = sqlite3.connect(os.path.join(self.home, ".omp", "agent", "models.db"))
        con.execute("create table model_cache (provider_id text, updated_at integer, models text)")
        row = lambda w: json.dumps([{"id": "claude-opus-5-5", "provider": "anthropic", "contextWindow": w}])
        con.executemany("insert into model_cache values (?, ?, ?)", [("anthropic", 1, row(1)), ("anthropic:v5", 2, row(872000)), ("other", 3, row(5))])
        con.commit()
        con.close()

    def test_omp_threshold_and_default(self):
        self.omp_files("theme:\n  dark: x\ncompaction:\n  enabled: true\n  thresholdPercent: 20\nretry:\n  thresholdPercent: 99\n")
        self.assertEqual(context.omp_window(self.home, "anthropic", "claude-opus-5-5"), 872000)
        self.assertIsNone(context.omp_window(self.home, "anthropic", "nope"))
        key, value, by = context.omp_setting(self.home, None)
        self.assertEqual((key, value, by), ("thresholdPercent", 20.0, "compaction.thresholdPercent in ~/.omp/agent/config.yml"))
        p, why = context.omp_point(872000, key, value)
        self.assertEqual(p, 174400)
        self.assertIn("thresholdPercent", why)
        self.assertEqual(context.omp_point(872000, "thresholdTokens", 150000.0)[0], 150000)
        with open(os.path.join(self.home, ".omp", "agent", "config.yml"), "w") as f:
            f.write("compaction:\n  enabled: true\n")
        self.assertEqual(context.omp_setting(self.home, None), (None, None, "omp's default"))
        self.assertEqual(context.omp_point(872000, None, None)[0], 872000 - 130800)
        self.assertIsNone(context.omp_point(None, None, None)[0])
        self.assertIsNone(context.omp_window(tempfile.mkdtemp(), "anthropic", "claude-opus-5-5"))  # no models.db
        with open(os.path.join(self.home, ".omp", "agent", "config.yml"), "w") as f:
            f.write("compaction:\n  thresholdTokens: 900000\n")
        jl(os.path.join(self.home, "s.jsonl"), [omp_turn(9000)])
        out = context.numbers({"harness": "omp"}, os.path.join(self.home, "s.jsonl"), Env(home=self.home, run=None, procs=None))
        self.assertEqual((out["point"], out["set_by"]), (872000 - 130800, "omp's default"))  # 900k is past the window: not what set it


class SettingTest(unittest.TestCase):
    """Which key in which file decides where it compacts."""

    def setUp(self):
        self.home, self.proj = tempfile.mkdtemp(), os.path.join(tempfile.mkdtemp(), SECRET)

    def put(self, path, o):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write(o if isinstance(o, str) else json.dumps(o))

    def claude(self, environ=None):
        return context.claude_setting(self.home, self.proj, "claude-opus-5-5", environ or {})

    def test_claude_per_model_beats_top_level_and_the_files_go_local_project_user(self):
        user, proj = os.path.join(self.home, ".claude", "settings.json"), os.path.join(self.proj, ".claude", "settings.json")
        local = os.path.join(self.proj, ".claude", "settings.local.json")
        self.assertEqual(self.claude(), (None, "Claude Code's default"))
        self.put(user, {"autoCompactWindow": 300000, "modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 400000}}, "apiKey": SECRET})
        self.assertEqual(self.claude(), (400000, "modelSettings.claude-opus-5-5.autoCompactWindow in ~/.claude/settings.json"))
        self.put(proj, {"autoCompactWindow": 500000})  # a per-model key anywhere beats a top-level one anywhere
        self.assertEqual(self.claude()[0], 400000)
        self.put(proj, {"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 500000}}})
        self.assertEqual(self.claude(), (500000, "modelSettings.claude-opus-5-5.autoCompactWindow in the project's .claude/settings.json"))
        self.put(local, {"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": "auto"}}})
        self.assertEqual(self.claude(), (None, "modelSettings.claude-opus-5-5.autoCompactWindow auto in the project's .claude/settings.local.json"))
        self.put(local, {"env": {context.ENV_KEY: "600k"}})
        self.assertEqual(self.claude(), (600000, f"env.{context.ENV_KEY} in the project's .claude/settings.local.json"))
        self.assertEqual(self.claude({context.ENV_KEY: "1M"}), (1000000, context.ENV_KEY))
        self.assertNotIn(SECRET, json.dumps([self.claude(), self.claude({})]))

    def test_claude_home_as_the_project_is_the_user_file(self):
        self.put(os.path.join(self.home, ".claude", "settings.json"), {"autoCompactWindow": 300000})
        self.assertEqual(context.claude_setting(self.home, self.home, "m", {}), (300000, "autoCompactWindow in ~/.claude/settings.json"))

    def test_omp_project_beats_user_and_tokens_beat_percent(self):
        self.put(os.path.join(self.home, ".omp", "agent", "config.yml"), "compaction:\n  thresholdPercent: 20\n")
        self.put(os.path.join(self.proj, ".omp", "config.yml"), "compaction:\n  thresholdPercent: 50\n")
        self.assertEqual(context.omp_setting(self.home, self.proj), ("thresholdPercent", 50.0, "compaction.thresholdPercent in the project's .omp/config.yml"))
        self.put(os.path.join(self.home, ".omp", "agent", "config.yml"), "compaction:\n  thresholdTokens: 150000\n")
        self.assertEqual(context.omp_setting(self.home, self.proj), ("thresholdTokens", 150000.0, "compaction.thresholdTokens in ~/.omp/agent/config.yml"))
        self.put(os.path.join(self.proj, ".omp", "config.yml"), "compaction:\n  thresholdTokens: -1\n  thresholdPercent: 30\n")
        self.assertEqual(context.omp_setting(self.home, self.proj)[:2], ("thresholdTokens", 150000.0))  # -1 isn't a setting; the user's is the first positive

    def test_settings_files_are_only_regular_files_read_to_1_mib(self):
        # a cloned repo could link one to /dev/zero; a FIFO here stands in for it, as reading it would never end either
        self.put(os.path.join(self.home, ".claude", "settings.json"), {"autoCompactWindow": 300000})
        self.put(os.path.join(self.proj, ".claude", "settings.json"), '{"pad": "' + "x" * (1 << 20) + '", "autoCompactWindow": 500000}')
        self.assertEqual(self.claude(), (300000, "autoCompactWindow in ~/.claude/settings.json"))
        for name in (".omp/config.yml", ".codex/config.toml", ".pi/settings.json", ".claude/settings.local.json"):
            os.makedirs(os.path.dirname(os.path.join(self.proj, name)), exist_ok=True)
            os.mkfifo(os.path.join(self.proj, name))
        self.assertEqual(self.claude(), (300000, "autoCompactWindow in ~/.claude/settings.json"))
        self.assertEqual(context.omp_setting(self.home, self.proj), (None, None, "omp's default"))
        self.assertIsNone(context.codex_limit(self.home, self.proj))
        self.assertEqual(context.pi_point(self.home, self.proj, 272000)[0], 272000 - context.PI_RESERVE)

    def test_omp_reads_only_the_compaction_blocks_own_keys_past_blank_lines(self):
        user = os.path.join(self.home, ".omp", "agent", "config.yml")
        self.put(user, "compaction:\n  modelThresholds:\n    opus:\n      thresholdPercent: 80\n\n  thresholdPercent: 20\nretry:\n  x: 1\n")
        self.assertEqual(context.omp_setting(self.home, None)[:2], ("thresholdPercent", 20.0))
        self.put(user, "compaction:\n  modelThresholds:\n    opus:\n      thresholdPercent: 80\n")
        self.assertEqual(context.omp_setting(self.home, None), (None, None, "omp's default"))

    def test_omp_tokens_at_or_past_the_window_fall_back_to_the_default(self):
        self.assertEqual(context.omp_point(872000, "thresholdTokens", 150000.0)[0], 150000)
        self.assertEqual(context.omp_point(200000, "thresholdTokens", 250000.0)[0], 200000 - 30000)


def codex_rollout(path, total=305713, window=475000, source="cli"):
    info = {"last_token_usage": {"input_tokens": total - 148, "output_tokens": 148, "total_tokens": total}}
    if window:
        info["model_context_window"] = window
    jl(path, [{"type": "session_meta", "payload": {"source": source, "base_instructions": {"text": SECRET}}},
          {"type": "turn_context", "payload": {"model": "gpt-6.2-sol", "cwd": SECRET}},
          {"type": "event_msg", "payload": {"type": "token_count", "info": {**info, "last_token_usage": {"total_tokens": 9}}}},
          {"type": "response_item", "payload": {"type": "message", "content": SECRET}},
          {"type": "event_msg", "payload": {"type": "token_count", "info": info}},
          {"type": "event_msg", "payload": {"type": "token_count", "info": None, "rate_limits": {}}}])


def pi_turn(total, stop="stop"):
    return {"type": "message", "message": {"role": "assistant", "provider": "openai-codex", "model": "gpt-5.5", "stopReason": stop,
                                           "content": [{"type": "text", "text": SECRET}], "usage": {"totalTokens": total}}}


PI_MODELS = """export const MODELS = {
    "openai": {
        "gpt-5.5": {
            id: "gpt-5.5",
            contextWindow: 400000,
        },
    },
    "openai-codex": {
        "gpt-5.4": {
            id: "gpt-5.4",
        },
        "gpt-5.5": {
            id: "gpt-5.5",
            contextWindow: 272000,
        },
    },
};
"""


class CodexTest(unittest.TestCase):
    def setUp(self):
        self.home, self.cwd = tempfile.mkdtemp(), tempfile.mkdtemp()
        self.f = os.path.join(self.home, ".codex", "sessions", "2026", "12", "03", "rollout-x.jsonl")

    def config(self, folder, text):
        os.makedirs(os.path.join(folder, ".codex"), exist_ok=True)
        with open(os.path.join(folder, ".codex", "config.toml"), "w") as f:
            f.write(text)

    def test_used_window_and_model_from_the_last_token_count(self):
        codex_rollout(self.f)
        self.assertEqual(context.codex_scan(self.f, chunk=64), (305713, "gpt-6.2-sol", 475000))

    def test_window_from_the_model_list_when_the_session_has_none(self):
        jl(os.path.join(self.home, ".codex", "models_cache.json"),
           [{"models": [{"slug": "gpt-6.2-sol", "context_window": 500000, "effective_context_window_percent": 95}]}])
        self.assertEqual(context.codex_window(self.home, "gpt-6.2-sol"), 475000)
        self.assertIsNone(context.codex_window(self.home, "other"))

    def test_point_is_the_default_without_the_key(self):
        self.config(self.home, f'model = "{SECRET}"\n')
        self.assertEqual(context.codex_point(self.home, self.cwd, 475000), (427500, "Codex's default, 90% of the window"))
        self.assertEqual(context.codex_point(self.home, self.cwd, None)[0], None)

    def test_point_from_the_key_capped_at_90_percent_project_first(self):
        self.config(self.home, f'api = "{SECRET}"\nmodel_auto_compact_token_limit = 300_000\n[profiles.x]\nmodel_auto_compact_token_limit = 1\n')
        self.assertEqual(context.codex_point(self.home, self.cwd, 475000), (300000, "model_auto_compact_token_limit 300k"))
        self.config(self.cwd, "[profiles.y]\nmodel_auto_compact_token_limit = 2\n")  # only in a table: not this one
        self.assertEqual(context.codex_point(self.home, self.cwd, 475000)[0], 300000)
        self.config(self.cwd, "model_auto_compact_token_limit = 450000 # more than 90%\n")
        self.assertEqual(context.codex_point(self.home, self.cwd, 475000),
                         (427500, "model_auto_compact_token_limit 450k, capped at 90% of the window"))

    def test_locate_is_the_main_rollout_its_process_holds_open(self):
        sub = os.path.join(os.path.dirname(self.f), "rollout-sub.jsonl")
        codex_rollout(self.f)
        codex_rollout(sub, source={"subagent": {"thread_spawn": {}}})
        lsof = f"p300\nfcwd\nn{self.cwd}\nf23\nn{sub}\np301\nf24\nn{self.f}\nf25\nn/dev/ttys009\n"
        calls = []
        env = Env(home=self.home, run=lambda argv: calls.append(argv) or (0, lsof),
                       procs=lambda pid: [Proc(300, ["codex"]), Proc(301, ["codex"])])
        self.assertEqual(context.codex_locate({"pid": 300}, env)["session"]["file"], self.f)
        self.assertEqual(calls, [["lsof", "-nP", "-Fn", "-p", "300,301"]])
        env = Env(home=self.home, run=lambda argv: (0, "p300\nfcwd\nn/\n"), procs=lambda pid: [Proc(300, ["codex"])])
        self.assertEqual(context.codex_locate({"pid": 300}, env), {"error": {"code": "not-found", "message": "no Codex session file open in this pane"}})

    def test_locate_asks_lsof_only_about_codex_processes(self):
        # a tool Codex ran may have exited since ps, and lsof -p fails for the whole list when one pid is gone
        codex_rollout(self.f)
        calls = []
        run = lambda argv: calls.append(argv) or ((1, "lsof: no process 302") if "302" in argv[-1] else (0, f"p301\nf9\nn{self.f}\n"))
        tree = [Proc(300, ["-zsh"]), Proc(301, ["node", "/opt/homebrew/bin/codex"]), Proc(302, ["sh", "-c", "make"]),
                Proc(303, ["python3", "agent.py", "codex", "done"])]
        env = Env(home=self.home, run=run, procs=lambda pid: tree)
        self.assertEqual(context.codex_locate({"pid": 300}, env)["session"]["file"], self.f)
        self.assertEqual(calls, [["lsof", "-nP", "-Fn", "-p", "301,303"]])

    def test_locate_needs_a_pid_and_a_rollout_under_codex_sessions(self):
        calls, outside = [], os.path.join(self.cwd, "rollout-elsewhere.jsonl")
        codex_rollout(outside)
        env = Env(home=self.home, run=lambda argv: calls.append(argv) or (0, f"p300\nf9\nn{outside}\n"),
                       procs=lambda pid: [Proc(300, ["codex"])] if pid == 300 else [Proc(1, ["codex"])])
        missing = {"error": {"code": "not-found", "message": "no process for this pane"}}
        self.assertEqual([context.codex_locate({}, env), context.codex_locate({"pid": None}, env)], [missing, missing])
        self.assertEqual(calls, [])  # never a walk from pid 0, which is every process here
        self.assertEqual(context.codex_locate({"pid": 300}, env)["error"]["message"], "no Codex session file open in this pane")

    def test_read_end_to_end_prints_only_numbers_and_names(self):
        codex_rollout(self.f)
        self.config(self.home, f'token = "{SECRET}"\n')
        env = Env(home=self.home, run=lambda argv: (0, f"p300\nf9\nn{self.f}\n"), procs=lambda pid: [Proc(300, ["codex"])])
        out = context.read({"harness": "codex", "pid": 300, "cwd": self.cwd}, env)
        self.assertEqual(out, {"harness": "codex", "model": "gpt-6.2-sol", "name": "gpt-6.2-sol", "effort": None, "used": 305713,
                               "point": 427500, "window": 475000,
                               "estimate": False, "source": "Codex's default, 90% of the window", "set_by": None})


class PiTest(unittest.TestCase):
    def setUp(self):
        self.home, self.cwd = tempfile.mkdtemp(), tempfile.mkdtemp()
        self.models = os.path.join(self.home, "models.generated.js")
        with open(self.models, "w") as f:
            f.write(PI_MODELS)

    def settings(self, path, s):
        jl(path, [{**s, "apiKey": SECRET}])

    def test_used_is_the_last_finished_assistant_record(self):
        f = os.path.join(self.home, "s.jsonl")
        jl(f, [pi_turn(71347), {"type": "compaction", "tokensBefore": 71347, "summary": SECRET}, pi_turn(5, stop="aborted"),
               {"type": "message", "message": {"role": "toolResult", "content": SECRET}}])
        self.assertEqual(context.scan(f, "pi"), (71347, ["openai-codex", "gpt-5.5"], None))

    def test_window_from_pi_ais_per_provider_data(self):
        # pi-ai 0.7x: models.generated.js imports each provider's list, kept as providers/data/<provider>.json
        data = os.path.join(self.home, "providers", "data", "anthropic.json")
        os.makedirs(os.path.dirname(data))
        with open(self.models, "w") as f:
            f.write('import { ANTHROPIC_MODELS } from "./providers/anthropic.models.js";\nexport const MODELS = {\n    "anthropic": ANTHROPIC_MODELS,\n};\n')
        write_json = lambda d: open(data, "w").write(json.dumps(d))
        write_json({"anthropic-messages": {"chat:claude-opus-5-5": {"id": "claude-opus-5-5", "type": "chat", "contextWindow": 1000000},
                                           "image:claude-opus-5-5": {"id": "claude-opus-5-5", "type": "image", "contextWindow": 5}}})
        self.assertEqual(context.pi_window(self.models, "anthropic", "claude-opus-5-5"), 1000000)
        self.assertIsNone(context.pi_window(self.models, "anthropic", "claude-opus-4-1"))
        self.assertIsNone(context.pi_window(self.models, "../anthropic", "claude-opus-5-5"))  # a provider is a file name, no more

    def test_window_from_the_providers_block_of_pis_model_list(self):
        self.assertEqual(context.pi_window(self.models, "openai-codex", "gpt-5.5"), 272000)
        self.assertIsNone(context.pi_window(self.models, "openai-codex", "gpt-5.4"))  # no window: never the next model's
        self.assertIsNone(context.pi_window(None, "openai-codex", "gpt-5.5"))

    def test_point_default_custom_reserve_and_off(self):
        self.assertEqual(context.pi_point(self.home, self.cwd, 272000), (255616, "pi's default, 16k below the window"))
        self.settings(os.path.join(self.home, ".pi", "agent", "settings.json"), {"compaction": {"reserveTokens": 30000}})
        self.assertEqual(context.pi_point(self.home, self.cwd, 272000), (242000, "compaction.reserveTokens 30k"))
        self.settings(os.path.join(self.cwd, ".pi", "settings.json"), {"compaction": {"reserveTokens": 50000}})
        self.assertEqual(context.pi_point(self.home, self.cwd, 272000)[0], 222000)
        self.settings(os.path.join(self.cwd, ".pi", "settings.json"), {"compaction": {"enabled": False}})
        self.assertEqual(context.pi_point(self.home, self.cwd, 272000), (None, "compaction is off (compaction.enabled: false)"))
        self.assertEqual(context.pi_point(self.home, self.cwd, None)[0], None)

    def test_read_needs_the_exact_session_never_the_newest_in_its_folder(self):
        folder = os.path.join(self.home, ".pi", "agent", "sessions", "--" + self.cwd.strip("/").replace("/", "-") + "--")
        path = os.path.join(folder, "2026-12-03_abc.jsonl")
        jl(path, [pi_turn(71347)])
        env = Env(home=self.home, run=lambda argv: (1, ""), procs=lambda pid: [Proc(300, ["pi"])])
        self.assertEqual(context.read({"harness": "pi", "pid": 300, "cwd": self.cwd}, env),
                         {"harness": "pi", "error": "its session isn't certain (newest in folder): pi names it only when started with --session"})
        env = Env(home=self.home, run=lambda argv: (1, ""), procs=lambda pid: [Proc(300, ["pi", "--session", "abc"])])
        self.settings(os.path.join(self.home, ".pi", "agent", "settings.json"), {})
        req = {"harness": "pi", "pid": 300, "cwd": self.cwd}
        self.assertEqual(context.session_file("pi", req, env), (path, None, None))
        out = context.read(req, env)
        self.assertEqual({k: out[k] for k in ("harness", "model", "name", "effort", "used", "estimate")},
                         {"harness": "pi", "model": "openai-codex/gpt-5.5", "name": "gpt-5.5", "effort": None, "used": 71347, "estimate": False})
        self.assertNotIn(SECRET, json.dumps(out))
        jl(os.path.join(folder, "2026-12-04_abcdef.jsonl"), [pi_turn(100)])
        self.assertEqual(context.read(req, env), {"harness": "pi", "error": "several pi sessions match its --session"})


class ReadTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.env = Env(home=self.home, run=lambda argv: (1, ""), procs=lambda pid: [Proc(300, ["claude"], "ttys009")])

    def test_claude_end_to_end_prints_only_numbers_and_names(self):
        jl(os.path.join(self.home, ".claude", "sessions", "300.json"), [{"sessionId": "abc", "cwd": SECRET}])
        jl(os.path.join(self.home, ".claude", "projects", "p", "abc.jsonl"), [claude_turn(182000, effort="high")])
        claude_files(self.home, {"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 400000}}, "env": {"KEY": SECRET}}, 1000000)
        out = context.read({"harness": "claude", "pid": 1, "cwd": SECRET}, self.env)
        self.assertEqual({k: out[k] for k in ("harness", "model", "name", "effort", "used", "point", "window", "estimate", "set_by")},
                         {"harness": "claude", "model": "claude-opus-5-5", "name": "claude-opus-5-5", "effort": "high", "used": 182000,
                          "point": 367000, "window": 1000000, "estimate": True,  # no catalog name: the id
                          "set_by": "modelSettings.claude-opus-5-5.autoCompactWindow in ~/.claude/settings.json"})
        self.assertNotIn(SECRET, json.dumps(out))
        jl(os.path.join(self.home, ".claude", "cache", "model-catalog", "y-cc.json"),
           [{"fetchedAt": 1, "catalog": {"surface": "cc", "config": {"models": [{"id": "claude-opus-5-5", "name": "Opus 5.5"}]}}}])
        self.assertEqual(context.read({"harness": "claude", "pid": 1}, self.env)["name"], "Opus 5.5")

    def test_the_env_var_is_the_claude_processs_own_never_herdrs(self):
        jl(os.path.join(self.home, ".claude", "sessions", "300.json"), [{"sessionId": "abc"}])
        jl(os.path.join(self.home, ".claude", "projects", "p", "abc.jsonl"), [claude_turn(182000)])
        claude_files(self.home, {"autoCompactWindow": 400000}, 1000000)
        calls = []
        ps = f"/usr/bin/claude --x TERM=xterm {context.ENV_KEY}=300k API_TOKEN={SECRET} HOME=/h"
        env = Env(home=self.home, run=lambda argv: calls.append(argv) or (0, ps), procs=self.env.procs)
        with unittest.mock.patch.dict(os.environ, {context.ENV_KEY: "500000"}):
            out = context.read({"harness": "claude", "pid": 1}, env)
            self.assertEqual((out["point"], out["set_by"]), (267000, context.ENV_KEY))
            self.assertEqual(calls, [["ps", "eww", "-o", "command=", "-p", "300"]])  # the process that owns the session
            self.assertNotIn(SECRET, json.dumps(out))
            out = context.read({"harness": "claude", "pid": 1}, self.env)  # not in its environment: Herdr's doesn't count
            self.assertEqual((out["point"], out["set_by"]), (367000, "autoCompactWindow in ~/.claude/settings.json"))

    def test_a_pane_parked_on_a_background_session_reads_that_session_as_the_agents_list_does(self):
        sessions = os.path.join(self.home, ".claude", "sessions")
        jl(os.path.join(sessions, "300.json"), [{"sessionId": "own", "parkedJobId": "job-1"}])
        jl(os.path.join(sessions, "310.json"), [{"kind": "bg", "jobId": "job-1", "pid": 310, "sessionId": "bgs"}])
        jl(os.path.join(self.home, ".claude", "projects", "p", "own.jsonl"), [claude_turn(182000)])
        jl(os.path.join(self.home, ".claude", "projects", "p", "bgs.jsonl"), [claude_turn(50000)])
        claude_files(self.home, {}, 1000000)
        calls, live = [], {300, 310}
        env = Env(home=self.home, run=lambda argv: calls.append(argv) or (1, ""),
                       procs=lambda pid: [Proc(pid, ["claude"])] if pid in live else [])
        self.assertEqual(context.read({"harness": "claude", "pid": 300}, env)["used"], 50000)
        self.assertEqual(calls[-1][-1], "310")  # its env var is the background session's process's
        listed = context.batch([{"address": "t1", "harness": "claude", "session": "bgs", "pid": 300}], env)["t1"]
        self.assertEqual((listed["used"], calls[-1][-1]), (50000, "310"))  # the Agents list asks the same process
        live.discard(310)  # that session's process is gone: the pane's own
        self.assertEqual(context.read({"harness": "claude", "pid": 300}, env)["used"], 182000)

    def test_omp_name_is_the_id_without_its_provider(self):
        self.env = Env(home=self.home, run=lambda argv: (1, ""), procs=lambda pid: [Proc(300, ["omp"], "ttys009")])
        path = os.path.join(self.home, "s.jsonl")
        jl(path, [omp_turn(9000)])
        pointer = os.path.join(self.home, ".omp", "agent", "terminal-sessions", "ttys009")
        os.makedirs(os.path.dirname(pointer))
        with open(pointer, "w") as f:
            f.write(f"{self.home}\n{path}\n")
        req = {"harness": "omp", "pid": 1}
        self.assertEqual(context.session_file("omp", req, self.env), (path, None, None))
        out = context.read(req, self.env)
        self.assertEqual((out["model"], out["name"], out["effort"], out["used"]),
                         ("anthropic/claude-opus-5-5", "claude-opus-5-5", None, 9000))

    def test_pane_process_errors_are_reported_without_internal_details(self):
        env = Env(home=self.home, run=self.env.run, procs=unittest.mock.Mock(side_effect=OSError(SECRET)))
        for harness in ("pi", "omp"):
            with self.subTest(harness=harness):
                self.assertEqual(context.read({"harness": harness, "pid": 1}, env),
                                 {"harness": harness, "error": "couldn't look up its session"})

    def test_not_found_gives_the_adapters_reason(self):
        out = context.read({"harness": "omp", "pid": 1}, self.env)
        self.assertEqual(out, {"harness": "omp", "error": "no ~/.omp/agent/terminal-sessions/<tty> for this pane"})
        self.assertEqual(context.read({"harness": "opencode", "pid": 1}, self.env)["error"], "not read for this agent")

    def test_command_line_finds_sides_adapters(self):
        r = subprocess.run([sys.executable, "-B", os.path.join(HERE, "context.py"), "--json", json.dumps({"harness": "claude", "pid": 999999999})],
                           capture_output=True, text=True, timeout=20, env={**os.environ, "HOME": self.home})
        self.assertEqual(json.loads(r.stdout), {"harness": "claude", "error": "no ~/.claude/sessions/<pid>.json under this pane"})


class PiModelsTest(unittest.TestCase):
    """Where pi-ai's model list is, from the pi on PATH: pi's own node_modules, beside it, from dist/cli.js or (pi 0.7x)
    dist/bundle/cli.js."""
    def test_found_from_either_entry_point(self):
        for entry in (("dist", "cli.js"), ("dist", "bundle", "cli.js")):
            with self.subTest(entry=entry):
                root = os.path.realpath(tempfile.mkdtemp())
                pkg = os.path.join(root, "@earendil-works", "pi-coding-agent")
                cli = os.path.join(pkg, *entry)
                models = os.path.join(pkg, "node_modules", "@earendil-works", "pi-ai", "dist", "models.generated.js")
                for f in (cli, models):
                    os.makedirs(os.path.dirname(f), exist_ok=True)
                    open(f, "w").close()
                with open(os.path.join(pkg, "package.json"), "w") as f:
                    f.write("{}")
                with unittest.mock.patch.object(context.shutil, "which", return_value=cli):
                    self.assertEqual(context.pi_models(), models)


class BatchTest(unittest.TestCase):
    """The Agents list's: every agent at once, by the session agent-graph's scan found."""
    def setUp(self):
        self.home = os.path.realpath(tempfile.mkdtemp())
        self.env = Env(home=self.home, run=lambda argv: (1, ""), procs=lambda pid: [])
        jl(os.path.join(self.home, ".claude", "projects", "p", "abc.jsonl"), [claude_turn(182000)])
        claude_files(self.home, {"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 400000}}, "env": {"KEY": SECRET}}, 1000000)
        self.omp = os.path.join(self.home, ".omp", "agent", "sessions", "s.jsonl")
        jl(self.omp, [omp_turn(90000)])

    def test_claude_by_id_and_omp_by_file(self):
        out = context.batch([{"address": "t1", "harness": "claude", "session": "abc"}, {"address": "t2", "harness": "omp", "session": self.omp}], self.env)
        self.assertEqual((out["t1"]["used"], out["t1"]["point"], out["t2"]["used"]), (182000, 367000, 90000))
        self.assertNotIn(SECRET, json.dumps(out))

    def test_with_the_bars_folder_and_pid_the_point_is_the_bars(self):
        proj = os.path.realpath(tempfile.mkdtemp())
        jl(os.path.join(proj, ".claude", "settings.json"), [{"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 500000}}}])
        jl(os.path.join(self.home, ".claude", "sessions", "300.json"), [{"sessionId": "abc"}])
        ps = f"claude {context.ENV_KEY}=300k"
        env = Env(home=self.home, run=lambda argv: (0, ps) if argv[-1] == "300" else (1, ""),
                       procs=lambda pid: [Proc(300, ["claude"])] if pid == 300 else [])
        req = {"address": "t1", "harness": "claude", "session": "abc", "cwd": proj, "pid": None}
        self.assertEqual(context.batch([req], env)["t1"]["set_by"], "modelSettings.claude-opus-5-5.autoCompactWindow in the project's .claude/settings.json")
        for pid in (300, "300"):
            self.assertEqual(context.batch([{**req, "pid": pid}], env)["t1"]["set_by"], context.ENV_KEY)
            self.assertEqual(context.read({"harness": "claude", "pid": pid, "cwd": proj}, env)["set_by"], context.ENV_KEY)
        other = {**req, "pid": 300, "session": "not-this-pane"}
        jl(os.path.join(self.home, ".claude", "projects", "p", "not-this-pane.jsonl"), [claude_turn(1000)])
        self.assertNotEqual(context.batch([other], env)["t1"]["set_by"], context.ENV_KEY)  # that pid's Claude shows another session

    def test_pi_by_its_file_as_agent_graph_found_it(self):
        pi = os.path.join(self.home, ".pi", "agent", "sessions", "--r--", "2026-12-12T19-30-19-916Z_01a.jsonl")
        jl(pi, [pi_turn(71347)])
        out = context.batch([{"address": "t3", "harness": "pi", "session": pi, "cwd": None}], self.env)
        self.assertEqual((out["t3"]["harness"], out["t3"]["used"]), ("pi", 71347))
        outside = os.path.join(self.home, "elsewhere.jsonl")
        jl(outside, [pi_turn(1)])
        self.assertEqual(context.batch([{"address": "t3", "harness": "pi", "session": outside}], self.env), {})  # only under ~/.pi/agent

    def test_codex_by_its_rollout_as_agent_graph_found_it(self):
        f = os.path.join(self.home, ".codex", "sessions", "2026", "12", "12", "rollout-2026-12-12T19-41-38-x.jsonl")
        codex_rollout(f)
        out = context.batch([{"address": "t4", "harness": "codex", "session": f, "cwd": None}], self.env)
        self.assertEqual((out["t4"]["harness"], out["t4"]["used"]), ("codex", 305713))
        outside = os.path.join(self.home, "rollout-x.jsonl")
        codex_rollout(outside)
        self.assertEqual(context.batch([{"address": "t4", "harness": "codex", "session": outside}], self.env), {})  # only under ~/.codex/sessions

    def test_a_session_that_isnt_a_file_here_gives_nothing(self):
        outside = os.path.join(self.home, "elsewhere.jsonl")
        jl(outside, [omp_turn(90000)])
        for why, r in [("not found", {"harness": "claude", "session": "gone"}), ("a path for an id", {"harness": "claude", "session": "../p/abc"}),
                       ("outside ~/.omp/agent", {"harness": "omp", "session": outside}), ("no session", {"harness": "omp"}),
                       ("not text", {"harness": "claude", "session": 7}), ("another harness", {"harness": "codex", "session": "abc"})]:
            with self.subTest(why):
                self.assertEqual(context.batch([{"address": "t", **r}], self.env), {})

    def test_one_agents_failure_is_that_agents_error(self):
        with unittest.mock.patch.object(context, "omp_point", side_effect=UnicodeDecodeError("utf-8", b"\xff", 0, 1, "bad")):
            out = context.batch([{"address": "t1", "harness": "claude", "session": "abc"}, {"address": "t2", "harness": "omp", "session": self.omp}], self.env)
        self.assertEqual(out["t1"]["used"], 182000)
        self.assertIn("error", out["t2"])

    def test_command_line(self):
        r = subprocess.run([sys.executable, "-B", os.path.join(HERE, "context.py"), "--sessions", json.dumps([{"address": "t1", "harness": "claude", "session": "abc"}])],
                           capture_output=True, text=True, timeout=20, env={**os.environ, "HOME": self.home})
        self.assertEqual(json.loads(r.stdout)["t1"]["used"], 182000)


if __name__ == "__main__":
    unittest.main()
