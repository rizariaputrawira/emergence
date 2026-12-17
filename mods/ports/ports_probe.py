#!/usr/bin/env python3
"""Cross-platform port and process probe for ports and port-card (WSL/Linux and native Windows).

Subcommands output compact JSON to stdout:
  poll             -> {"listeners": [{"pid", "command", "host", "port"}], "procs": [[pid, ppid, age_sec, comm]], "cwds": {"<pid>": "<cwd>"}, "home": "<expanded ~>"}
  stat <pid>       -> {"gone": bool, "age": int, "rss": int, "cpu": float}
  args <pid>       -> {"args": str}
  held <pid> <port> -> {"held": bool}
"""

import json
import os
import re
import subprocess
import sys
import time


def parse_ss_listeners(text: str):
    """Parse `ss -H -ltnp` output into [{pid, command, host, port}]."""
    out = []
    seen = set()
    for line in (text or "").splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        local = parts[3]
        pm = re.match(r"^(.+):(\d+)$", local)
        if not pm:
            continue
        host, port_s = pm.group(1), pm.group(2)
        if "%" in host:
            # Strip interface scope (e.g. [fe80::1%eth0] or 100.103.32.17%tailscale0)
            if host.startswith("[") and host.endswith("]"):
                host = "[" + host[1:-1].split("%", 1)[0] + "]"
            else:
                host = host.split("%", 1)[0]
        port = int(port_s)
        for m in re.finditer(r'\("([^"]*)",pid=(\d+)', line):
            command, pid = m.group(1), int(m.group(2))
            key = (pid, host, port)
            if key in seen:
                continue
            seen.add(key)
            out.append({"pid": pid, "command": command, "host": host, "port": port})
    return out


def parse_lsof_listeners(text: str):
    """Parse `lsof -nP -iTCP -sTCP:LISTEN -Fpcn` output into [{pid, command, host, port}]."""
    out = []
    seen = set()
    pid = 0
    command = ""
    for line in (text or "").splitlines():
        if not line:
            continue
        tag, val = line[0], line[1:]
        if tag == "p":
            try:
                pid = int(val)
            except ValueError:
                pid = 0
            command = ""
        elif tag == "c":
            command = val
        elif tag == "n" and pid:
            m = re.match(r"^(.+):(\d+)$", val)
            if not m:
                continue
            host, port = m.group(1), int(m.group(2))
            key = (pid, host, port)
            if key in seen:
                continue
            seen.add(key)
            out.append({"pid": pid, "command": command, "host": host, "port": port})
    return out


def parse_netstat_listeners(text: str, pid_names=None):
    """Parse `netstat -ano` output into [{pid, command, host, port}]."""
    out = []
    seen = set()
    pid_names = pid_names or {}
    for line in (text or "").splitlines():
        parts = line.split()
        if len(parts) < 5 or parts[0].upper() != "TCP":
            continue
        if parts[3].upper() != "LISTENING":
            continue
        pm = re.match(r"^(.+):(\d+)$", parts[1])
        if not pm or not parts[4].isdigit():
            continue
        pid = int(parts[4])
        if pid <= 0:
            continue
        host, port = pm.group(1), int(pm.group(2))
        key = (pid, host, port)
        if key in seen:
            continue
        seen.add(key)
        out.append({"pid": pid, "command": pid_names.get(pid, ""), "host": host, "port": port})
    return out


def parse_proc_stat_age(text: str, uptime_sec: float, clk_tck: int, page_size: int):
    """Parse `/proc/<pid>/stat` -> (pid, ppid, age_sec, rss_kb, cpu_sec, comm) or None."""
    if not text or clk_tck <= 0 or page_size <= 0:
        return None
    lpar = text.find("(")
    rpar = text.rfind(")")
    if lpar <= 0 or rpar <= lpar:
        return None
    try:
        pid = int(text[:lpar].strip())
        comm = text[lpar + 1 : rpar]
        fields = text[rpar + 2 :].split()
        # fields[1]=ppid, [11]=utime, [12]=stime, [19]=starttime, [21]=rss_pages
        if len(fields) <= 21:
            return None
        ppid = int(fields[1])
        cpu_sec = round((int(fields[11]) + int(fields[12])) / clk_tck, 3)
        starttime_ticks = int(fields[19])
        age_sec = max(0, int(uptime_sec - (starttime_ticks / clk_tck)))
        rss_kb = max(0, (int(fields[21]) * page_size) // 1024)
        return (pid, ppid, age_sec, rss_kb, cpu_sec, comm)
    except (ValueError, IndexError):
        return None


def _linux_uptime():
    try:
        with open("/proc/uptime", "r", encoding="utf-8") as f:
            return float(f.read().split()[0])
    except (OSError, ValueError, IndexError):
        return 0.0


def _linux_procs():
    uptime = _linux_uptime()
    clk_tck = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
    page_size = os.sysconf("SC_PAGESIZE") if hasattr(os, "sysconf") else 4096
    rows = []
    try:
        entries = os.scandir("/proc")
    except OSError:
        return rows
    with entries:
        for entry in entries:
            if not entry.name.isdigit():
                continue
            try:
                with open(f"/proc/{entry.name}/stat", "r", encoding="utf-8", errors="replace") as f:
                    parsed = parse_proc_stat_age(f.read(), uptime, clk_tck, page_size)
                if parsed:
                    pid, ppid, age_sec, _rss, _cpu, comm = parsed
                    rows.append([pid, ppid, age_sec, comm])
            except (FileNotFoundError, ProcessLookupError, PermissionError, OSError):
                continue
    return rows


def _linux_listeners():
    try:
        r = subprocess.run(["ss", "-H", "-ltnp"], capture_output=True, text=True, timeout=5)
        if r.returncode == 0:
            return parse_ss_listeners(r.stdout)
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        r = subprocess.run(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"], capture_output=True, text=True, timeout=5)
        if r.returncode in (0, 1):
            return parse_lsof_listeners(r.stdout)
    except (OSError, subprocess.SubprocessError):
        pass
    return []


def _linux_cwds(pids):
    cwds = {}
    for pid in pids:
        try:
            cwds[str(pid)] = os.readlink(f"/proc/{pid}/cwd")
        except OSError:
            continue
    return cwds


def _win32_procs():
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD),
            ("th32DefaultHeapID", ctypes.c_size_t),
            ("th32ModuleID", wintypes.DWORD),
            ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD),
            ("pcPriClassBase", ctypes.c_long),
            ("dwFlags", wintypes.DWORD),
            ("szExeFile", wintypes.WCHAR * 260),
        ]

    kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Process32FirstW.restype = wintypes.BOOL
    kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Process32NextW.restype = wintypes.BOOL
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.GetProcessTimes.argtypes = [
        wintypes.HANDLE,
        ctypes.POINTER(wintypes.FILETIME),
        ctypes.POINTER(wintypes.FILETIME),
        ctypes.POINTER(wintypes.FILETIME),
        ctypes.POINTER(wintypes.FILETIME),
    ]
    kernel32.GetProcessTimes.restype = wintypes.BOOL

    def ft_to_unix_sec(ft):
        val = (ft.dwHighDateTime << 32) | ft.dwLowDateTime
        return (val / 10_000_000.0) - 11644473600.0

    INVALID_HANDLE = wintypes.HANDLE(-1).value
    TH32CS_SNAPPROCESS = 0x00000002
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    now = time.time()

    rows = []
    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snap == INVALID_HANDLE:
        return rows
    try:
        pe = PROCESSENTRY32W()
        pe.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        ok = kernel32.Process32FirstW(snap, ctypes.byref(pe))
        while ok:
            pid = int(pe.th32ProcessID)
            ppid = int(pe.th32ParentProcessID)
            comm = str(pe.szExeFile)
            age_sec = 0
            h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if h:
                try:
                    ct, et, kt, ut = wintypes.FILETIME(), wintypes.FILETIME(), wintypes.FILETIME(), wintypes.FILETIME()
                    if kernel32.GetProcessTimes(h, ctypes.byref(ct), ctypes.byref(et), ctypes.byref(kt), ctypes.byref(ut)):
                        age_sec = max(0, int(now - ft_to_unix_sec(ct)))
                finally:
                    kernel32.CloseHandle(h)
            rows.append([pid, ppid, age_sec, comm])
            ok = kernel32.Process32NextW(snap, ctypes.byref(pe))
    finally:
        kernel32.CloseHandle(snap)
    return rows


def _win32_listeners(pid_names):
    try:
        r = subprocess.run(["netstat", "-ano"], capture_output=True, text=True, timeout=5)
        if r.returncode == 0:
            return parse_netstat_listeners(r.stdout, pid_names)
    except (OSError, subprocess.SubprocessError):
        pass
    return []


def cmd_poll():
    if sys.platform == "win32":
        procs = _win32_procs()
        pid_names = {r[0]: r[3] for r in procs}
        listeners = _win32_listeners(pid_names)
        cwds = {}
    else:
        listeners = _linux_listeners()
        procs = _linux_procs()
        pids = sorted({l["pid"] for l in listeners})
        cwds = _linux_cwds(pids)
    return {
        "listeners": listeners,
        "procs": procs,
        "cwds": cwds,
        "home": os.path.expanduser("~"),
    }


def cmd_stat(pid: int):
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        psapi = ctypes.WinDLL("psapi", use_last_error=True)

        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not h:
            return {"gone": True}
        try:
            ct, et, kt, ut = wintypes.FILETIME(), wintypes.FILETIME(), wintypes.FILETIME(), wintypes.FILETIME()
            age = 0
            cpu = 0.0
            if kernel32.GetProcessTimes(h, ctypes.byref(ct), ctypes.byref(et), ctypes.byref(kt), ctypes.byref(ut)):
                c_val = (ct.dwHighDateTime << 32) | ct.dwLowDateTime
                age = max(0, int(time.time() - ((c_val / 10_000_000.0) - 11644473600.0)))
                k_val = (kt.dwHighDateTime << 32) | kt.dwLowDateTime
                u_val = (ut.dwHighDateTime << 32) | ut.dwLowDateTime
                cpu_s = (k_val + u_val) / 10_000_000.0
                cpu = round((cpu_s / max(age, 1)) * 100.0, 1)
            pmc = PROCESS_MEMORY_COUNTERS()
            pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
            get_mem = getattr(kernel32, "K32GetProcessMemoryInfo", None) or psapi.GetProcessMemoryInfo
            rss = 0
            if get_mem(h, ctypes.byref(pmc), pmc.cb):
                rss = int(pmc.WorkingSetSize) // 1024
            return {"gone": False, "age": age, "rss": rss, "cpu": cpu}
        finally:
            kernel32.CloseHandle(h)

    stat_path = f"/proc/{pid}/stat"
    if not os.path.exists(stat_path):
        return {"gone": True}
    uptime = _linux_uptime()
    clk_tck = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
    page_size = os.sysconf("SC_PAGESIZE") if hasattr(os, "sysconf") else 4096
    try:
        with open(stat_path, "r", encoding="utf-8", errors="replace") as f:
            parsed = parse_proc_stat_age(f.read(), uptime, clk_tck, page_size)
    except OSError:
        return {"gone": True}
    if not parsed:
        return {"gone": True}
    _pid, _ppid, age, rss_kb, cpu_sec, _comm = parsed
    cpu_pct = round((cpu_sec / max(age, 1)) * 100.0, 1)
    return {"gone": False, "age": age, "rss": rss_kb, "cpu": cpu_pct}


def cmd_args(pid: int):
    if sys.platform == "win32":
        return {"args": ""}
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            raw = f.read()
        parts = [p.decode("utf-8", errors="replace") for p in raw.split(b"\x00") if p]
        return {"args": " ".join(parts)}
    except OSError:
        return {"args": ""}


def cmd_held(pid: int, port: int):
    if sys.platform == "win32":
        listeners = _win32_listeners({})
    else:
        listeners = _linux_listeners()
    return {"held": any(l["pid"] == pid and l["port"] == port for l in listeners)}


def main():
    if len(sys.argv) < 2:
        sys.exit(2)
    cmd = sys.argv[1]
    if cmd == "poll":
        out = cmd_poll()
    elif cmd == "stat" and len(sys.argv) >= 3:
        out = cmd_stat(int(sys.argv[2]))
    elif cmd == "args" and len(sys.argv) >= 3:
        out = cmd_args(int(sys.argv[2]))
    elif cmd == "held" and len(sys.argv) >= 4:
        out = cmd_held(int(sys.argv[2]), int(sys.argv[3]))
    else:
        sys.exit(2)
    print(json.dumps(out, separators=(",", ":")))


if __name__ == "__main__":
    main()
