#!/usr/bin/env python3
"""Read live plan-quota / rate-limit usage for coding-agent harnesses.

Supports:
  - omp:         `omp usage --json --redact`
  - antigravity: `agy usage --json`
  - codex:       latest session JSONL under $CODEX_HOME/sessions or ~/.codex/sessions
  - claude:      OAuth usage API using local credentials if present (never logs secrets)

Prints one JSON object to stdout:
  {"fetchedAt": <ms>, "harnesses": {<id>: {"status": "ok"|"unavailable"|"error", "error": ..., "groups": [...]}}}
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

DEFAULT_HARNESSES = ("omp", "antigravity", "codex", "claude")
SUBPROCESS_TIMEOUT = 15
HTTP_TIMEOUT = 10
CHUNK = 256 << 10
LIMIT = 4 << 20


def _clamp(v: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, float(v)))


def _iso_ms(s) -> int | None:
    if not s or not isinstance(s, str):
        return None
    try:
        return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)
    except (ValueError, TypeError):
        return None


def _epoch_ms(v) -> int | None:
    if isinstance(v, (int, float)) and v > 0:
        return int(v * 1000) if v < 1e12 else int(v)
    if isinstance(v, str):
        return _iso_ms(v)
    return None


def _norm_window_id(raw_id: str | None, duration_ms: int | None = None) -> str:
    s = (raw_id or "").lower()
    if s in ("5h", "five_hour", "primary") or "5-hour" in s or "5 hour" in s or "five hour" in s:
        return "5h"
    if s in ("7d", "weekly", "seven_day", "secondary") or "weekly" in s or "7 day" in s:
        return "7d"
    if isinstance(duration_ms, (int, float)) and duration_ms > 0:
        return "5h" if duration_ms <= 6 * 3600 * 1000 else "7d"
    return s or "5h"


def _win(wid: str, used_pct: float, resets_at: int | None) -> dict:
    u = round(_clamp(used_pct), 2)
    return {
        "id": wid,
        "label": wid,
        "usedPct": u,
        "remainingPct": round(_clamp(100.0 - u), 2),
        "resetsAt": resets_at,
    }


def _ok(groups: list[dict]) -> dict:
    return {"status": "ok", "error": None, "groups": groups}


def _unavail(msg: str | None = None) -> dict:
    return {"status": "unavailable", "error": msg, "groups": []}


def _err(msg: str) -> dict:
    return {"status": "error", "error": msg, "groups": []}


def _which(name: str, extra_paths: list[str]) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    for p in extra_paths:
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None


# ---- Antigravity (`agy usage --json`) ----

def parse_antigravity(raw: str) -> dict:
    try:
        doc = json.loads(raw)
    except ValueError as e:
        return _err(f"Invalid agy JSON: {e}")
    if not isinstance(doc, dict):
        return _err("Unexpected agy response")
    if doc.get("status") and doc.get("status") != "SUCCESS":
        return _err(f"agy returned status {doc.get('status')}")
    cmd = doc.get("command") or {}
    data = cmd.get("data") if isinstance(cmd, dict) else None
    raw_groups = data.get("groups") if isinstance(data, dict) else None
    if not isinstance(raw_groups, list) or not raw_groups:
        return _unavail()
    groups = []
    for i, g in enumerate(raw_groups):
        if not isinstance(g, dict):
            continue
        name = g.get("name") or f"Group {i + 1}"
        windows = []
        for b in g.get("buckets") or []:
            if not isinstance(b, dict):
                continue
            rem = b.get("remaining_fraction")
            if not isinstance(rem, (int, float)):
                continue
            wid = _norm_window_id(b.get("window") or b.get("id"))
            used = (1.0 - float(rem)) * 100.0
            windows.append(_win(wid, used, _iso_ms(b.get("reset_time"))))
        if windows:
            windows.sort(key=lambda w: (0 if w["id"] == "5h" else 1 if w["id"] == "7d" else 2, w["id"]))
            groups.append({"id": name.lower().replace(" ", "-"), "name": name, "windows": windows})
    return _ok(groups) if groups else _unavail()


def fetch_antigravity(home: str) -> dict:
    exe = _which("agy", [
        os.path.join(home, ".gemini", "antigravity-cli", "bin", "agy"),
        os.path.join(home, ".local", "bin", "agy"),
    ])
    if not exe:
        return _unavail()
    try:
        r = subprocess.run([exe, "usage", "--json"], capture_output=True, text=True, timeout=SUBPROCESS_TIMEOUT)
    except subprocess.TimeoutExpired:
        return _err("agy usage timed out")
    except OSError as e:
        return _err(f"agy exec failed: {e}")
    if r.returncode != 0:
        msg = (r.stderr or r.stdout or "").strip().splitlines()
        return _err(msg[-1] if msg else f"agy exited {r.returncode}")
    return parse_antigravity(r.stdout)


# ---- OMP (`omp usage --json --redact`) ----

def _omp_used_pct(amount: dict) -> float | None:
    if not isinstance(amount, dict):
        return None
    if isinstance(amount.get("usedFraction"), (int, float)):
        return float(amount["usedFraction"]) * 100.0
    if isinstance(amount.get("remainingFraction"), (int, float)):
        return (1.0 - float(amount["remainingFraction"])) * 100.0
    used, limit = amount.get("used"), amount.get("limit")
    if isinstance(used, (int, float)) and isinstance(limit, (int, float)) and limit > 0:
        return (float(used) / float(limit)) * 100.0
    return None


def parse_omp(raw: str) -> dict:
    try:
        doc = json.loads(raw)
    except ValueError as e:
        return _err(f"Invalid omp JSON: {e}")
    if not isinstance(doc, dict):
        return _err("Unexpected omp response")
    reports = doc.get("reports")
    if not isinstance(reports, list) or not reports:
        return _unavail()
    provider_counts: dict[str, int] = {}
    for rep in reports:
        if isinstance(rep, dict) and rep.get("provider"):
            p = str(rep["provider"])
            provider_counts[p] = provider_counts.get(p, 0) + 1
    groups = []
    for idx, rep in enumerate(reports):
        if not isinstance(rep, dict):
            continue
        provider = str(rep.get("provider") or f"provider-{idx + 1}")
        meta = rep.get("metadata") if isinstance(rep.get("metadata"), dict) else {}
        plan = meta.get("planType")
        label = provider
        if plan:
            label = f"{provider} ({plan})"
        if provider_counts.get(provider, 0) > 1:
            cred = meta.get("credentialId")
            label = f"{label} #{cred}" if cred is not None else f"{label} #{idx + 1}"
        windows = []
        for lim in rep.get("limits") or []:
            if not isinstance(lim, dict):
                continue
            pct = _omp_used_pct(lim.get("amount"))
            if pct is None:
                continue
            win = lim.get("window") if isinstance(lim.get("window"), dict) else {}
            wid = _norm_window_id(win.get("id") or lim.get("label"), win.get("durationMs"))
            windows.append(_win(wid, pct, _epoch_ms(win.get("resetsAt"))))
        if windows:
            windows.sort(key=lambda w: (0 if w["id"] == "5h" else 1 if w["id"] == "7d" else 2, w["id"]))
            gid = f"{provider}-{meta.get('credentialId', idx)}"
            groups.append({"id": gid, "name": label, "windows": windows})
    return _ok(groups) if groups else _unavail()


def fetch_omp(home: str) -> dict:
    exe = _which("omp", [os.path.join(home, ".local", "bin", "omp")])
    if not exe:
        return _unavail()
    try:
        r = subprocess.run([exe, "usage", "--json", "--redact"], capture_output=True, text=True, timeout=SUBPROCESS_TIMEOUT)
    except subprocess.TimeoutExpired:
        return _err("omp usage timed out")
    except OSError as e:
        return _err(f"omp exec failed: {e}")
    if r.returncode != 0:
        msg = (r.stderr or r.stdout or "").strip().splitlines()
        return _err(msg[-1] if msg else f"omp exited {r.returncode}")
    return parse_omp(r.stdout)


# ---- Codex (latest session JSONL `rate_limits`) ----

def _backwards(path: str, chunk: int = CHUNK, limit: int = LIMIT):
    with open(path, "rb") as f:
        end = pos = f.seek(0, 2)
        tail = b""
        while pos > 0 and end - pos < limit:
            step = min(chunk, pos)
            pos -= step
            f.seek(pos)
            lines = (f.read(step) + tail).split(b"\n")
            tail = lines[0]
            yield from reversed(lines[1:])
        if pos == 0:
            yield tail


def parse_codex_lines(lines) -> dict | None:
    """Scan lines (newest-first) for the latest non-empty token_count.rate_limits."""
    for raw in lines:
        if isinstance(raw, bytes):
            if b"rate_limits" not in raw:
                continue
            line = raw.decode("utf-8", errors="replace")
        else:
            if "rate_limits" not in raw:
                continue
            line = raw
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        payload = obj.get("payload")
        if not isinstance(payload, dict) or payload.get("type") != "token_count":
            continue
        rl = payload.get("rate_limits")
        if not isinstance(rl, dict) or not rl:
            continue
        windows = []
        for key in ("primary", "secondary"):
            b = rl.get(key)
            if not isinstance(b, dict):
                continue
            used = b.get("used_percent")
            if not isinstance(used, (int, float)):
                continue
            mins = b.get("window_minutes")
            wid = "5h" if (isinstance(mins, (int, float)) and mins <= 360) else ("7d" if isinstance(mins, (int, float)) else _norm_window_id(key))
            windows.append(_win(wid, float(used), _epoch_ms(b.get("resets_at"))))
        if windows:
            windows.sort(key=lambda w: (0 if w["id"] == "5h" else 1 if w["id"] == "7d" else 2, w["id"]))
            plan = rl.get("plan_type")
            name = f"Codex ({plan})" if isinstance(plan, str) and plan else "Codex"
            return _ok([{"id": "codex", "name": name, "windows": windows}])
    return None


def fetch_codex(home: str) -> dict:
    codex_home = os.environ.get("CODEX_HOME") or os.path.join(home, ".codex")
    sessions_dir = os.path.join(codex_home, "sessions")
    if not os.path.isdir(sessions_dir):
        return _unavail()
    files = []
    for root, _, names in os.walk(sessions_dir):
        for n in names:
            if n.endswith(".jsonl"):
                p = os.path.join(root, n)
                try:
                    files.append((os.path.getmtime(p), p))
                except OSError:
                    pass
    if not files:
        return _unavail()
    files.sort(reverse=True)
    for _, path in files[:10]:
        try:
            res = parse_codex_lines(_backwards(path))
            if res is not None:
                return res
        except OSError:
            continue
    return _unavail()


# ---- Claude Code (OAuth usage API) ----

def parse_claude(raw: str) -> dict:
    try:
        doc = json.loads(raw)
    except ValueError as e:
        return _err(f"Invalid Claude usage JSON: {e}")
    if not isinstance(doc, dict):
        return _err("Unexpected Claude usage response")

    def bucket(b, wid):
        if not isinstance(b, dict):
            return None
        u = b.get("utilization")
        if not isinstance(u, (int, float)):
            return None
        return _win(wid, float(u), _iso_ms(b.get("resets_at")))

    groups = []
    main_windows = [w for w in (bucket(doc.get("five_hour"), "5h"), bucket(doc.get("seven_day"), "7d")) if w]
    if main_windows:
        groups.append({"id": "all", "name": "All models", "windows": main_windows})
    for key, label in (("seven_day_opus", "Opus"), ("seven_day_sonnet", "Sonnet")):
        w = bucket(doc.get(key), "7d")
        if w:
            groups.append({"id": key, "name": label, "windows": [w]})
    return _ok(groups) if groups else _unavail()


def _claude_token(home: str) -> str | None:
    cfg_dir = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(home, ".claude")
    cred_path = os.path.join(cfg_dir, ".credentials.json")
    if os.path.isfile(cred_path):
        try:
            with open(cred_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            oauth = data.get("claudeAiOauth") if isinstance(data, dict) else None
            if isinstance(oauth, dict):
                tok = oauth.get("accessToken")
                exp = oauth.get("expiresAt")
                if isinstance(tok, str) and tok and (not isinstance(exp, (int, float)) or exp > time.time() * 1000):
                    return tok
        except (OSError, ValueError):
            pass
    if sys.platform == "darwin":
        try:
            r = subprocess.run(
                ["security", "find-generic-password", "-s", "Claude Code-credentials", "-w"],
                capture_output=True, text=True, timeout=5,
            )
            if r.returncode == 0 and r.stdout.strip():
                data = json.loads(r.stdout.strip())
                oauth = data.get("claudeAiOauth") if isinstance(data, dict) else None
                if isinstance(oauth, dict) and isinstance(oauth.get("accessToken"), str):
                    return oauth["accessToken"]
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
    return None


def fetch_claude(home: str) -> dict:
    tok = _claude_token(home)
    if not tok:
        return _unavail()
    req = urllib.request.Request(
        "https://api.anthropic.com/api/oauth/usage",
        headers={
            "Authorization": f"Bearer {tok}",
            "anthropic-beta": "oauth-2025-04-20",
            "Accept": "application/json",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
            body = resp.read().decode("utf-8", errors="replace")
        return parse_claude(body)
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            return _unavail()
        return _err(f"Claude usage HTTP {e.code}")
    except urllib.error.URLError as e:
        return _err(f"Claude usage network error: {e.reason}")
    except OSError as e:
        return _err(f"Claude usage failed: {type(e).__name__}")


FETCHERS = {
    "omp": fetch_omp,
    "antigravity": fetch_antigravity,
    "codex": fetch_codex,
    "claude": fetch_claude,
}


def collect(harnesses: list[str], home: str | None = None) -> dict:
    home_dir = home or os.path.expanduser("~")
    wanted = [h for h in harnesses if h in FETCHERS]
    results = {}
    with ThreadPoolExecutor(max_workers=max(1, len(wanted))) as pool:
        futs = {h: pool.submit(FETCHERS[h], home_dir) for h in wanted}
        for h, fut in futs.items():
            try:
                results[h] = fut.result(timeout=SUBPROCESS_TIMEOUT + 2)
            except Exception as e:
                results[h] = _err(f"{h} failed: {type(e).__name__}")
    return {"fetchedAt": int(time.time() * 1000), "harnesses": results}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Fetch live harness plan quota usage.")
    ap.add_argument("--harnesses", default=",".join(DEFAULT_HARNESSES), help="Comma-separated harness ids")
    args = ap.parse_args(argv)
    wanted = [x.strip() for x in args.harnesses.split(",") if x.strip()]
    out = collect(wanted)
    sys.stdout.write(json.dumps(out) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
