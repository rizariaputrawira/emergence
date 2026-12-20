"""Which repo a folder belongs to: git's answer while the folder is there, remembered after it's gone (a removed
worktree's sessions keep their repo). Only answers git gave are remembered; nothing is guessed from a name."""
from __future__ import annotations

import json
import os
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor

CLAUDE_WORKTREES = "/.claude/worktrees/"
DRIVE_PATH = re.compile(r"^[A-Za-z]:[\\/]")
GIT_TIMEOUT = 5


def top_and_common(folder):
    if not folder or not os.path.isdir(folder):
        return None
    try:
        p = subprocess.run(["git", "-C", folder, "rev-parse", "--path-format=absolute", "--show-toplevel",
                            "--git-common-dir"], capture_output=True, text=True, timeout=GIT_TIMEOUT)
    except (OSError, subprocess.SubprocessError):
        return None
    lines = p.stdout.split("\n") if p.returncode == 0 else []
    return (lines[0], lines[1]) if len(lines) >= 2 else None


def main_checkout(tc):
    top, common = tc  # worktrees share <main>/.git as common dir: report the main checkout
    return os.path.dirname(common) if os.path.basename(common) == ".git" else top


def repo_of(cwd):
    tc = top_and_common(cwd)
    return main_checkout(tc) if tc else None


def worktree_root(folder):
    path = folder.replace("\\", "/") if DRIVE_PATH.match(folder) else folder
    i = path.find(CLAUDE_WORKTREES)
    return folder[:i] if i >= 0 else None


def worktree_repo(root):
    """A removed Claude worktree's repo, given <repo> of <repo>/.claude/worktrees/<name>, when <repo> itself is still
    a repo: not a folder inside another one, which git would answer for too."""
    tc = top_and_common(root)
    return main_checkout(tc) if tc and os.path.realpath(tc[0]) == os.path.realpath(root) else None


def resolve(folders, known):
    """({folder: repo or None}, what to remember). git first, so a moved repo or a reused folder takes its new answer;
    for a folder that's gone, what git said while it was there, else a removed Claude worktree's repo."""
    folders = list(folders)
    with ThreadPoolExecutor(8) as ex:
        live = dict(zip(folders, ex.map(repo_of, folders)))
    gone = [f for f in folders if not live[f] and not os.path.isdir(f)]
    need = {worktree_root(f) for f in gone if not known.get(f)} - {None}
    roots = {r: worktree_repo(r) for r in need}  # one git call per worktrees folder, not per removed worktree
    after = {f: known.get(f) or roots.get(worktree_root(f)) for f in gone}
    got = {f: live[f] or after.get(f) for f in folders}
    return got, {**known, **{f: r for f, r in live.items() if r}}


def load(path):
    try:
        with open(path) as f:
            d = json.load(f)
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in d.items() if isinstance(v, str)} if isinstance(d, dict) else {}


def save(path, mapping):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w") as f:
        f.write(json.dumps(mapping, separators=(",", ":")))
    os.replace(tmp, path)
