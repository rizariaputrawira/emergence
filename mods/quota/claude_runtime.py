"""Local Claude runtime helpers, copied into installed mods by scripts/sync-shared.sh."""
from __future__ import annotations

import glob
import json
import os
import re
import sys
from collections import deque

SESSION_ID = re.compile(r"[A-Za-z0-9-]{1,64}")


def claude_dir(home: str) -> str:
    return os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(home, ".claude")


def claude_glob(home: str, *parts: str) -> list[str]:
    return glob.glob(os.path.join(glob.escape(claude_dir(home)), *parts))


def valid_session_id(sid) -> bool:
    return isinstance(sid, str) and SESSION_ID.fullmatch(sid) is not None


def read_object(path: str) -> dict:
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


def windows_processes() -> dict[int, tuple[int, str]]:
    """Snapshot PID -> (parent PID, executable basename) in this Windows namespace."""
    if sys.platform != "win32":
        return {}
    import ctypes
    from ctypes import wintypes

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

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    snapshot = kernel32.CreateToolhelp32Snapshot
    first, advance = kernel32.Process32FirstW, kernel32.Process32NextW
    close = kernel32.CloseHandle
    snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    snapshot.restype = wintypes.HANDLE
    for move in (first, advance):
        move.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        move.restype = wintypes.BOOL
    close.argtypes = [wintypes.HANDLE]
    close.restype = wintypes.BOOL

    snap = snapshot(0x00000002, 0)  # TH32CS_SNAPPROCESS
    if snap == wintypes.HANDLE(-1).value:
        return {}
    try:
        row = PROCESSENTRY32W()
        row.dwSize = ctypes.sizeof(row)
        if not first(snap, ctypes.byref(row)):
            return {}
        rows = {}
        while True:
            if row.th32ProcessID > 0:
                rows[row.th32ProcessID] = (row.th32ParentProcessID, row.szExeFile)
            if not advance(snap, ctypes.byref(row)):
                return rows if ctypes.get_last_error() == 18 else {}  # ERROR_NO_MORE_FILES
    finally:
        close(snap)


def descendants(rows: dict[int, tuple[int, str]], pid: int) -> list[int]:
    if pid not in rows:
        return []
    kids = {}
    for child, (parent, _) in rows.items():
        kids.setdefault(parent, []).append(child)
    seen, todo, out = {pid}, deque([pid]), []
    while todo:
        p = todo.popleft()
        out.append(p)
        for child in kids.get(p, ()):
            if child not in seen:
                seen.add(child)
                todo.append(child)
    return out
