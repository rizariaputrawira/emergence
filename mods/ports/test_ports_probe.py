#!/usr/bin/env python3
"""Unit tests for mods/ports/ports_probe.py."""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ports_probe  # noqa: E402


class TestPortsProbe(unittest.TestCase):
    def test_parse_ss_listeners(self):
        sample = "\n".join([
            'LISTEN 0 4096 127.0.0.1:41591 0.0.0.0:* users:(("agy",pid=315344,fd=13))',
            'LISTEN 0 128 *:5173 *:* users:(("node",pid=101,fd=20),("node",pid=102,fd=21))',
            'LISTEN 0 4096 100.103.32.17%tailscale0:32999 0.0.0.0:* users:(("tailscaled",pid=55,fd=9))',
            'LISTEN 0 4096 [fd7a:115c::1]%tailscale0:34441 [::]:* users:(("tailscaled",pid=55,fd=10))',
            'LISTEN 0 128 127.0.0.1:8888 0.0.0.0:*',
        ])
        got = ports_probe.parse_ss_listeners(sample)
        self.assertEqual(got, [
            {"pid": 315344, "command": "agy", "host": "127.0.0.1", "port": 41591},
            {"pid": 101, "command": "node", "host": "*", "port": 5173},
            {"pid": 102, "command": "node", "host": "*", "port": 5173},
            {"pid": 55, "command": "tailscaled", "host": "100.103.32.17", "port": 32999},
            {"pid": 55, "command": "tailscaled", "host": "[fd7a:115c::1]", "port": 34441},
        ])

    def test_parse_lsof_listeners(self):
        sample = "p13364\ncjupyter-lab\nn127.0.0.1:8888\nn127.0.0.1:3001\nn127.0.0.1:8888\np0\nn127.0.0.1:9999\n"
        got = ports_probe.parse_lsof_listeners(sample)
        self.assertEqual(got, [
            {"pid": 13364, "command": "jupyter-lab", "host": "127.0.0.1", "port": 8888},
            {"pid": 13364, "command": "jupyter-lab", "host": "127.0.0.1", "port": 3001},
        ])

    def test_parse_netstat_listeners(self):
        sample = "\n".join([
            "Active Connections",
            "  Proto  Local Address          Foreign Address        State           PID",
            "  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       4200",
            "  TCP    [::1]:3000             [::]:0                 LISTENING       4200",
            "  TCP    127.0.0.1:5173         127.0.0.1:55555        ESTABLISHED     4200",
            "  TCP    0.0.0.0:80             0.0.0.0:0              LISTENING       0",
        ])
        got = ports_probe.parse_netstat_listeners(sample, {4200: "node.exe"})
        self.assertEqual(got, [
            {"pid": 4200, "command": "node.exe", "host": "127.0.0.1", "port": 5173},
            {"pid": 4200, "command": "node.exe", "host": "[::1]", "port": 3000},
        ])

    def test_parse_proc_stat_age(self):
        fields = ["S", "10", "10", "10", "0", "-1", "0", "0", "0", "0", "0", "150", "50",
                  "0", "0", "20", "0", "1", "0", "1000", "0", "256"]
        line = f"42 (my worker) {' '.join(fields)}"
        got = ports_probe.parse_proc_stat_age(line, uptime_sec=100.0, clk_tck=100, page_size=4096)
        self.assertEqual(got, (42, 10, 90, 1024, 2.0, "my worker"))

    def test_live_poll_smoke(self):
        res = ports_probe.cmd_poll()
        self.assertIn("listeners", res)
        self.assertIn("procs", res)
        self.assertIn("cwds", res)
        self.assertIn("home", res)
        self.assertIsInstance(res["listeners"], list)
        self.assertGreater(len(res["procs"]), 0)


if __name__ == "__main__":
    unittest.main()
