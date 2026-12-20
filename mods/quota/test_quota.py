#!/usr/bin/env python3
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import quota


AGY_SAMPLE = json.dumps({
    "conversation_id": "",
    "status": "SUCCESS",
    "command": {
        "name": "usage",
        "data": {
            "groups": [
                {
                    "name": "Gemini Models",
                    "buckets": [
                        {
                            "id": "gemini-weekly",
                            "window": "weekly",
                            "remaining_fraction": 0.85,
                            "reset_time": "2026-12-22T15:46:30Z",
                        },
                        {
                            "id": "gemini-5h",
                            "window": "5h",
                            "remaining_fraction": 0.98,
                            "reset_time": "2026-12-16T07:16:36Z",
                        },
                    ],
                },
                {
                    "name": "Claude and GPT models",
                    "buckets": [
                        {"id": "3p-weekly", "window": "weekly", "remaining_fraction": 1},
                        {"id": "3p-5h", "window": "5h", "remaining_fraction": 1},
                    ],
                },
            ]
        },
    },
})

OMP_SAMPLE = json.dumps({
    "generatedAt": 1797387573186,
    "reports": [
        {
            "provider": "openai-codex",
            "limits": [
                {
                    "id": "openai-codex:primary",
                    "label": "5 hours",
                    "window": {"id": "5h", "durationMs": 18000000, "resetsAt": 1797405572000},
                    "amount": {"usedFraction": 0, "remainingFraction": 1, "unit": "percent"},
                },
                {
                    "id": "openai-codex:secondary",
                    "label": "7 days",
                    "window": {"id": "7d", "durationMs": 604800000, "resetsAt": 1797689890000},
                    "amount": {"usedFraction": 0.59, "remainingFraction": 0.41, "unit": "percent"},
                },
            ],
            "metadata": {"planType": "plus", "credentialId": 1},
        }
    ],
})


class TestQuotaParsers(unittest.TestCase):
    def test_antigravity_parses_groups_and_windows(self):
        res = quota.parse_antigravity(AGY_SAMPLE)
        self.assertEqual(res["status"], "ok")
        self.assertEqual(len(res["groups"]), 2)
        gem = res["groups"][0]
        self.assertEqual(gem["name"], "Gemini Models")
        self.assertEqual([w["id"] for w in gem["windows"]], ["5h", "7d"])
        self.assertAlmostEqual(gem["windows"][0]["usedPct"], 2.0)
        self.assertAlmostEqual(gem["windows"][1]["usedPct"], 15.0)
        self.assertIsInstance(gem["windows"][0]["resetsAt"], int)

    def test_antigravity_error_and_empty(self):
        self.assertEqual(quota.parse_antigravity("not json")["status"], "error")
        self.assertEqual(quota.parse_antigravity(json.dumps({"status": "ERROR"}))["status"], "error")
        self.assertEqual(quota.parse_antigravity(json.dumps({"status": "SUCCESS", "command": {"data": {"groups": []}}}))["status"], "unavailable")

    def test_omp_parses_reports(self):
        res = quota.parse_omp(OMP_SAMPLE)
        self.assertEqual(res["status"], "ok")
        self.assertEqual(len(res["groups"]), 1)
        g = res["groups"][0]
        self.assertEqual(g["name"], "openai-codex (plus)")
        self.assertEqual([w["id"] for w in g["windows"]], ["5h", "7d"])
        self.assertAlmostEqual(g["windows"][0]["usedPct"], 0.0)
        self.assertAlmostEqual(g["windows"][1]["usedPct"], 59.0)
        self.assertEqual(g["windows"][1]["resetsAt"], 1797689890000)

    def test_omp_multiple_accounts_disambiguates_and_empty_unavailable(self):
        multi = json.dumps({
            "reports": [
                {"provider": "anthropic", "metadata": {"credentialId": 1}, "limits": [{"window": {"id": "5h"}, "amount": {"remainingFraction": 0.2}}]},
                {"provider": "anthropic", "metadata": {"credentialId": 2}, "limits": [{"window": {"id": "5h"}, "amount": {"used": 30, "limit": 100}}]},
            ]
        })
        res = quota.parse_omp(multi)
        self.assertEqual(res["status"], "ok")
        self.assertEqual([g["name"] for g in res["groups"]], ["anthropic #1", "anthropic #2"])
        self.assertAlmostEqual(res["groups"][0]["windows"][0]["usedPct"], 80.0)
        self.assertAlmostEqual(res["groups"][1]["windows"][0]["usedPct"], 30.0)
        self.assertEqual(quota.parse_omp(json.dumps({"reports": []}))["status"], "unavailable")

    def test_codex_lines_reverse_scan(self):
        lines = [
            json.dumps({"type": "event_msg", "payload": {"type": "token_count", "rate_limits": {"primary": {"used_percent": 42.5, "window_minutes": 300, "resets_at": 1797405572}, "secondary": {"used_percent": 18, "window_minutes": 10080, "resets_at": 1797689890}, "plan_type": "pro"}}}),
            json.dumps({"type": "event_msg", "payload": {"type": "token_count", "info": None, "rate_limits": {}}}),
        ]
        # reverse scan passes newest-first
        res = quota.parse_codex_lines(reversed(lines))
        self.assertIsNotNone(res)
        self.assertEqual(res["status"], "ok")
        g = res["groups"][0]
        self.assertEqual(g["name"], "Codex (pro)")
        self.assertEqual([w["id"] for w in g["windows"]], ["5h", "7d"])
        self.assertAlmostEqual(g["windows"][0]["usedPct"], 42.5)
        self.assertEqual(g["windows"][0]["resetsAt"], 1797405572000)

    def test_codex_missing_sessions_unavailable(self):
        with tempfile.TemporaryDirectory() as tmp:
            old = os.environ.get("CODEX_HOME")
            os.environ["CODEX_HOME"] = os.path.join(tmp, "missing")
            try:
                self.assertEqual(quota.fetch_codex(tmp)["status"], "unavailable")
            finally:
                if old is None:
                    os.environ.pop("CODEX_HOME", None)
                else:
                    os.environ["CODEX_HOME"] = old

    def test_claude_parses_buckets(self):
        raw = json.dumps({
            "five_hour": {"utilization": 34.0, "resets_at": "2026-12-16T12:00:00Z"},
            "seven_day": {"utilization": 61.5, "resets_at": "2026-12-20T00:00:00Z"},
            "seven_day_opus": {"utilization": 12.0, "resets_at": "2026-12-20T00:00:00Z"},
            "seven_day_sonnet": None,
        })
        res = quota.parse_claude(raw)
        self.assertEqual(res["status"], "ok")
        self.assertEqual([g["name"] for g in res["groups"]], ["All models", "Opus"])
        self.assertEqual([w["usedPct"] for w in res["groups"][0]["windows"]], [34.0, 61.5])
        self.assertEqual(res["groups"][1]["windows"][0]["id"], "7d")

    def test_claude_credentials_are_local_unexpired_and_never_printed(self):
        token = "synthetic-token-not-for-output"
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ), \
                patch.object(quota.subprocess, "run", return_value=MagicMock(returncode=1)), \
                patch.object(quota.urllib.request, "urlopen") as http:
            os.environ.pop("CLAUDE_CONFIG_DIR", None)
            default = Path(tmp, ".claude")
            default.mkdir()
            cred = default / ".credentials.json"

            def oauth(expires):
                return json.dumps({"claudeAiOauth": {"accessToken": token, "expiresAt": expires}})

            self.assertEqual(quota.fetch_claude(tmp)["status"], "unavailable")
            for raw in ("{", "[]", "{}", oauth(1), oauth(None)):
                cred.write_text(raw, encoding="utf-8")
                self.assertEqual(quota.fetch_claude(tmp)["status"], "unavailable")
            http.assert_not_called()
            cred.write_text(oauth(9_999_999_999_999), encoding="utf-8")
            http.return_value.__enter__.return_value.read.return_value = b'{"five_hour":{"utilization":34}}'
            self.assertEqual(quota.fetch_claude(tmp)["groups"][0]["windows"][0]["usedPct"], 34)
            self.assertEqual(http.call_args.args[0].get_header("Authorization"), f"Bearer {token}")
            http.reset_mock()
            custom = Path(tmp, "Custom [root]")
            custom.mkdir()
            os.environ["CLAUDE_CONFIG_DIR"] = str(custom)
            self.assertEqual(quota.fetch_claude(tmp)["status"], "unavailable")
            http.assert_not_called()
            os.replace(cred, custom / cred.name)
            result = quota.collect(["claude"], home=tmp)
            self.assertEqual(result["harnesses"]["claude"]["status"], "ok")
            self.assertNotIn(token, json.dumps(result))
            http.side_effect = quota.urllib.error.URLError(token)
            self.assertNotIn(token, json.dumps(quota.fetch_claude(tmp)))

    def test_collect_filters_harnesses(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_codex = os.environ.get("CODEX_HOME")
            old_claude = os.environ.get("CLAUDE_CONFIG_DIR")
            os.environ["CODEX_HOME"] = os.path.join(tmp, "codex")
            os.environ["CLAUDE_CONFIG_DIR"] = os.path.join(tmp, "claude")
            try:
                out = quota.collect(["codex", "claude"], home=tmp)
            finally:
                if old_codex is None:
                    os.environ.pop("CODEX_HOME", None)
                else:
                    os.environ["CODEX_HOME"] = old_codex
                if old_claude is None:
                    os.environ.pop("CLAUDE_CONFIG_DIR", None)
                else:
                    os.environ["CLAUDE_CONFIG_DIR"] = old_claude
            self.assertEqual(set(out["harnesses"].keys()), {"codex", "claude"})
            self.assertEqual(out["harnesses"]["codex"]["status"], "unavailable")
            self.assertEqual(out["harnesses"]["claude"]["status"], "unavailable")


if __name__ == "__main__":
    unittest.main()
