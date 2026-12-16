#!/usr/bin/env python3
"""Cross-platform system metrics for status-plus (WSL/Linux and native Windows).

Subcommands output compact JSON to stdout:
  fast          -> {"cores": int, "mem": {"used", "total", "pressure", "swap"}|null, "procs": [[pid, ppid, rss_kb, cpu_sec, comm], ...]}
  slow [path]   -> {"disk": {"size": kb, "free": kb}|null, "battery": {"onBattery": bool, "percent": int}|null}
  ports         -> [[pid, port], ...]
  du <path>     -> {"kb": int|null}
"""

import json
import os
import re
import shutil
import subprocess
import sys


def mem_pressure(used: int, total: int) -> str:
    if total <= 0:
        return "normal"
    ratio = used / total
    if ratio >= 0.90:
        return "critical"
    if ratio >= 0.80:
        return "warn"
    return "normal"


def parse_meminfo(text: str):
    if not text:
        return None
    kv = {}
    for line in text.splitlines():
        m = re.match(r"^([A-Za-z0-9_()]+):\s+(\d+)", line)
        if m:
            kv[m.group(1)] = int(m.group(2)) * 1024
    total = kv.get("MemTotal", 0)
    if total <= 0:
        return None
    if "MemAvailable" in kv:
        avail = kv["MemAvailable"]
    else:
        avail = kv.get("MemFree", 0) + kv.get("Buffers", 0) + kv.get("Cached", 0)
    used = max(0, total - avail)
    swap_total = kv.get("SwapTotal", 0)
    swap_free = kv.get("SwapFree", 0)
    swap = max(0, swap_total - swap_free) if swap_total > 0 else 0
    return {
        "used": used,
        "total": total,
        "pressure": mem_pressure(used, total),
        "swap": swap,
    }


def parse_proc_stat(text: str, clk_tck: int, page_size: int):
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
        # fields[0]=state, [1]=ppid, [11]=utime, [12]=stime, [21]=rss_pages
        if len(fields) <= 21:
            return None
        ppid = int(fields[1])
        cpu = round((int(fields[11]) + int(fields[12])) / clk_tck, 3)
        rss_kb = max(0, (int(fields[21]) * page_size) // 1024)
        return [pid, ppid, rss_kb, cpu, comm]
    except (ValueError, IndexError):
        return None


def read_linux_procs():
    clk_tck = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
    page_size = os.sysconf("SC_PAGESIZE") if hasattr(os, "sysconf") else 4096
    procs = []
    try:
        entries = os.scandir("/proc")
    except OSError:
        return procs
    with entries:
        for entry in entries:
            if not entry.name.isdigit():
                continue
            try:
                with open(f"/proc/{entry.name}/stat", "r", encoding="utf-8", errors="replace") as f:
                    row = parse_proc_stat(f.read(), clk_tck, page_size)
                if row:
                    procs.append(row)
            except (FileNotFoundError, ProcessLookupError, PermissionError, OSError):
                continue
    return procs


def read_linux_battery(base: str = "/sys/class/power_supply"):
    if not os.path.isdir(base):
        return None
    ac_online = None
    batteries = []
    try:
        names = sorted(os.listdir(base))
    except OSError:
        return None
    for name in names:
        p = os.path.join(base, name)
        cap_path = os.path.join(p, "capacity")
        online_path = os.path.join(p, "online")
        if os.path.isfile(cap_path):
            try:
                with open(cap_path, "r", encoding="utf-8") as f:
                    cap = int(f.read().strip())
                status = ""
                st_path = os.path.join(p, "status")
                if os.path.isfile(st_path):
                    with open(st_path, "r", encoding="utf-8") as f:
                        status = f.read().strip().lower()
                batteries.append((cap, status))
            except (OSError, ValueError):
                pass
        elif os.path.isfile(online_path):
            try:
                with open(online_path, "r", encoding="utf-8") as f:
                    ac_online = f.read().strip() == "1"
            except OSError:
                pass
    if not batteries:
        return None
    cap, status = batteries[0]
    on_battery = (status == "discharging") if status else (ac_online is False)
    if ac_online is False and status != "charging":
        on_battery = True
    return {"onBattery": bool(on_battery), "percent": max(0, min(100, cap))}


def parse_ss_ports(text: str):
    pairs = set()
    for line in (text or "").splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        local = parts[3]
        pm = re.search(r":(\d+)$", local)
        if not pm:
            continue
        port = int(pm.group(1))
        for m in re.finditer(r"pid=(\d+)", line):
            pairs.add((int(m.group(1)), port))
    return sorted([pid, port] for pid, port in pairs)


def parse_lsof_ports(text: str):
    pairs = set()
    pid = 0
    for line in (text or "").splitlines():
        if line.startswith("p"):
            try:
                pid = int(line[1:])
            except ValueError:
                pid = 0
        elif line.startswith("n") and pid:
            m = re.search(r":(\d+)$", line)
            if m:
                pairs.add((pid, int(m.group(1))))
    return sorted([p, port] for p, port in pairs)


def parse_netstat_ports(text: str):
    pairs = set()
    for line in (text or "").splitlines():
        parts = line.split()
        if len(parts) < 5 or parts[0].upper() != "TCP":
            continue
        if parts[3].upper() != "LISTENING":
            continue
        pm = re.search(r":(\d+)$", parts[1])
        if not pm or not parts[4].isdigit():
            continue
        pid = int(parts[4])
        if pid > 0:
            pairs.add((pid, int(pm.group(1))))
    return sorted([pid, port] for pid, port in pairs)


def dir_size_kb(path: str):
    if not path or not os.path.exists(path):
        return None
    total = 0
    stack = [path]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for entry in it:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(entry.path)
                        elif entry.is_file(follow_symlinks=False):
                            total += entry.stat(follow_symlinks=False).st_size
                    except OSError:
                        continue
        except OSError:
            continue
    return total // 1024


def win32_mem_and_procs():
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    psapi = ctypes.WinDLL("psapi", use_last_error=True)

    class MEMORYSTATUSEX(ctypes.Structure):
        _fields_ = [
            ("dwLength", wintypes.DWORD),
            ("dwMemoryLoad", wintypes.DWORD),
            ("ullTotalPhys", ctypes.c_uint64),
            ("ullAvailPhys", ctypes.c_uint64),
            ("ullTotalPageFile", ctypes.c_uint64),
            ("ullAvailPageFile", ctypes.c_uint64),
            ("ullTotalVirtual", ctypes.c_uint64),
            ("ullAvailVirtual", ctypes.c_uint64),
            ("sullAvailExtendedVirtual", ctypes.c_uint64),
        ]

    ms = MEMORYSTATUSEX()
    ms.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
    mem = None
    if kernel32.GlobalMemoryStatusEx(ctypes.byref(ms)):
        total = int(ms.ullTotalPhys)
        used = max(0, total - int(ms.ullAvailPhys))
        page_total = max(0, int(ms.ullTotalPageFile) - total)
        page_avail = max(0, int(ms.ullAvailPageFile) - int(ms.ullAvailPhys))
        swap = max(0, page_total - page_avail) if page_total > 0 else 0
        mem = {
            "used": used,
            "total": total,
            "pressure": mem_pressure(used, total),
            "swap": swap,
        }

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

    get_mem_info = getattr(kernel32, "K32GetProcessMemoryInfo", None) or psapi.GetProcessMemoryInfo
    get_mem_info.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESS_MEMORY_COUNTERS), wintypes.DWORD]
    get_mem_info.restype = wintypes.BOOL

    INVALID_HANDLE = wintypes.HANDLE(-1).value
    TH32CS_SNAPPROCESS = 0x00000002
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

    procs = []
    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snap == INVALID_HANDLE:
        return mem, procs

    try:
        pe = PROCESSENTRY32W()
        pe.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        ok = kernel32.Process32FirstW(snap, ctypes.byref(pe))
        ft_c, ft_e, ft_k, ft_u = wintypes.FILETIME(), wintypes.FILETIME(), wintypes.FILETIME(), wintypes.FILETIME()
        pmc = PROCESS_MEMORY_COUNTERS()
        pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        while ok:
            pid = int(pe.th32ProcessID)
            ppid = int(pe.th32ParentProcessID)
            comm = pe.szExeFile
            if pid > 0:
                rss_kb = 0
                cpu_s = 0.0
                h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
                if h:
                    try:
                        if kernel32.GetProcessTimes(h, ctypes.byref(ft_c), ctypes.byref(ft_e), ctypes.byref(ft_k), ctypes.byref(ft_u)):
                            k = (ft_k.dwHighDateTime << 32) | ft_k.dwLowDateTime
                            u = (ft_u.dwHighDateTime << 32) | ft_u.dwLowDateTime
                            cpu_s = round((k + u) / 1e7, 3)
                        if get_mem_info(h, ctypes.byref(pmc), pmc.cb):
                            rss_kb = int(pmc.WorkingSetSize) // 1024
                    finally:
                        kernel32.CloseHandle(h)
                procs.append([pid, ppid, rss_kb, cpu_s, comm])
            ok = kernel32.Process32NextW(snap, ctypes.byref(pe))
    finally:
        kernel32.CloseHandle(snap)

    return mem, procs


def win32_battery():
    import ctypes
    from ctypes import wintypes

    class SYSTEM_POWER_STATUS(ctypes.Structure):
        _fields_ = [
            ("ACLineStatus", wintypes.BYTE),
            ("BatteryFlag", wintypes.BYTE),
            ("BatteryLifePercent", wintypes.BYTE),
            ("SystemStatusFlag", wintypes.BYTE),
            ("BatteryLifeTime", wintypes.DWORD),
            ("BatteryFullLifeTime", wintypes.DWORD),
        ]

    sps = SYSTEM_POWER_STATUS()
    if not ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(sps)):
        return None
    if (sps.BatteryFlag & 128) or sps.BatteryLifePercent == 255:
        return None
    return {
        "onBattery": sps.ACLineStatus == 0,
        "percent": max(0, min(100, int(sps.BatteryLifePercent))),
    }


def cmd_fast():
    cores = os.cpu_count() or 1
    if sys.platform == "win32":
        mem, procs = win32_mem_and_procs()
        return {"cores": cores, "mem": mem, "procs": procs}
    mem = None
    try:
        with open("/proc/meminfo", "r", encoding="utf-8", errors="replace") as f:
            mem = parse_meminfo(f.read())
    except OSError:
        pass
    return {"cores": cores, "mem": mem, "procs": read_linux_procs()}


def cmd_slow(target=None):
    candidates = [target, os.path.expanduser("~"), "C:\\" if sys.platform == "win32" else "/"]
    disk = None
    for p in candidates:
        if not p or not os.path.exists(p):
            continue
        try:
            u = shutil.disk_usage(p)
            if u.total > 0:
                disk = {"size": u.total // 1024, "free": u.free // 1024}
                break
        except OSError:
            continue
    battery = win32_battery() if sys.platform == "win32" else read_linux_battery()
    return {"disk": disk, "battery": battery}


def cmd_ports():
    if sys.platform == "win32":
        try:
            r = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True, timeout=4)
            if r.returncode == 0:
                return parse_netstat_ports(r.stdout)
        except Exception:
            pass
        return []
    try:
        r = subprocess.run(["ss", "-tlnpH"], capture_output=True, text=True, timeout=4)
        if r.returncode == 0:
            return parse_ss_ports(r.stdout)
    except Exception:
        pass
    try:
        r = subprocess.run(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"], capture_output=True, text=True, timeout=4)
        if r.returncode == 0:
            return parse_lsof_ports(r.stdout)
    except Exception:
        pass
    return []


def cmd_du(path: str):
    if not path or not os.path.exists(path):
        return {"kb": None}
    if sys.platform != "win32":
        try:
            r = subprocess.run(["du", "-sk", "--", path], capture_output=True, text=True, timeout=28)
            if r.returncode == 0:
                m = re.match(r"^(\d+)\s", r.stdout.strip())
                if m:
                    return {"kb": int(m.group(1))}
        except Exception:
            pass
    return {"kb": dir_size_kb(path)}


def main():
    if len(sys.argv) < 2:
        sys.exit(1)
    op = sys.argv[1]
    if op == "fast":
        out = cmd_fast()
    elif op == "slow":
        out = cmd_slow(sys.argv[2] if len(sys.argv) > 2 else None)
    elif op == "ports":
        out = cmd_ports()
    elif op == "du":
        out = cmd_du(sys.argv[2] if len(sys.argv) > 2 else "")
    else:
        sys.exit(1)
    sys.stdout.write(json.dumps(out, separators=(",", ":")))


if __name__ == "__main__":
    main()
