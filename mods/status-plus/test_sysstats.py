import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import sysstats


class TestSysstats(unittest.TestCase):
    def test_parse_meminfo_normal_warn_critical(self):
        norm = "MemTotal:       16000000 kB\nMemAvailable:   12000000 kB\nSwapTotal:       2000000 kB\nSwapFree:        1500000 kB\n"
        self.assertEqual(
            sysstats.parse_meminfo(norm),
            {
                "used": 4000000 * 1024,
                "total": 16000000 * 1024,
                "pressure": "normal",
                "swap": 500000 * 1024,
            },
        )
        warn = "MemTotal:       1000 kB\nMemAvailable:   150 kB\n"
        self.assertEqual(sysstats.parse_meminfo(warn)["pressure"], "warn")
        crit = "MemTotal:       1000 kB\nMemAvailable:    50 kB\n"
        self.assertEqual(sysstats.parse_meminfo(crit)["pressure"], "critical")
        fallback = "MemTotal:       1000 kB\nMemFree: 200 kB\nBuffers: 100 kB\nCached: 200 kB\n"
        self.assertEqual(sysstats.parse_meminfo(fallback)["used"], 500 * 1024)

    def test_parse_proc_stat_handles_spaces_and_parens(self):
        # fields after ') ': 0=state 1=ppid ... 11=utime 12=stime ... 21=rss
        tail = ["S", "100"] + ["0"] * 9 + ["150", "50"] + ["0"] * 8 + ["256"]
        line = f"1234 (my (weird) proc) {' '.join(tail)}"
        self.assertEqual(
            sysstats.parse_proc_stat(line, 100, 4096),
            [1234, 100, 1024, 2.0, "my (weird) proc"],
        )

    def test_parse_ports(self):
        ss_out = (
            'LISTEN 0 128 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=42,fd=12))\n'
            'LISTEN 0 128 [::]:3000 [::]:* users:(("python3",pid=99,fd=4),("python3",pid=99,fd=5))\n'
        )
        self.assertEqual(sysstats.parse_ss_ports(ss_out), [[42, 5173], [99, 3000]])

        netstat_out = (
            "  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       888\n"
            "  TCP    [::]:5173              [::]:0                 LISTENING       42\n"
            "  TCP    127.0.0.1:5173         127.0.0.1:50000        ESTABLISHED     42\n"
        )
        self.assertEqual(sysstats.parse_netstat_ports(netstat_out), [[42, 5173], [888, 135]])

    def test_read_linux_battery(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertIsNone(sysstats.read_linux_battery(d))
            ac = os.path.join(d, "AC1")
            bat = os.path.join(d, "BAT1")
            os.makedirs(ac)
            os.makedirs(bat)
            with open(os.path.join(ac, "online"), "w") as f:
                f.write("0\n")
            with open(os.path.join(bat, "capacity"), "w") as f:
                f.write("64\n")
            with open(os.path.join(bat, "status"), "w") as f:
                f.write("Discharging\n")
            self.assertEqual(sysstats.read_linux_battery(d), {"onBattery": True, "percent": 64})
            with open(os.path.join(ac, "online"), "w") as f:
                f.write("1\n")
            with open(os.path.join(bat, "status"), "w") as f:
                f.write("Not charging\n")
            self.assertEqual(sysstats.read_linux_battery(d), {"onBattery": False, "percent": 64})

    def test_live_smoke(self):
        f = sysstats.cmd_fast()
        self.assertGreater(f["cores"], 0)
        self.assertIsNotNone(f["mem"])
        self.assertGreater(f["mem"]["total"], 0)
        self.assertGreater(len(f["procs"]), 0)

        s = sysstats.cmd_slow()
        self.assertIsNotNone(s["disk"])
        self.assertGreater(s["disk"]["size"], 0)

        p = sysstats.cmd_ports()
        self.assertIsInstance(p, list)

        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "a.bin"), "wb") as fh:
                fh.write(b"x" * 2048)
            self.assertGreaterEqual(sysstats.cmd_du(d)["kb"], 2)


if __name__ == "__main__":
    unittest.main()
