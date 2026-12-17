#!/usr/bin/env bash
# The whole automated check in one command, for this checkout: everything CI runs, plus what only this machine can:
# herdr-app check on every mod, and the sub-agent reader's answers against the recorded golden ones. The live checks
# (the keyboard handoff and each dialog's look, in the Herdr running here) are scripts/verify-live.sh.
#   scripts/verify.sh                   check; exits 1 if anything failed, after running everything
#   scripts/verify.sh --record-golden   record the reader's answers first (once, on main, before a refactor of it)
#   GOLDEN_IGNORE=bare scripts/verify.sh   a branch meant to add or change these keys: the rest must still match
# Recorded baselines live in git's own folder (shared by every worktree, never committed): <git-common-dir>/verify/.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
base="$(cd "$(git rev-parse --git-common-dir)" && pwd)/verify"
mkdir -p "$base"
fail=0

step() { # step <name> <command…>: run it, one line of verdict, its output only when it failed
  local name=$1 out
  shift
  if out=$("$@" 2>&1); then printf 'ok    %s\n' "$name"; else printf 'FAIL  %s\n%s\n' "$name" "$(printf '%s\n' "$out" | tail -25)"; fail=1; fi
}

step "no leftover debug code" bash -c "! grep -rnE '// ?(DEBUG|PROBE-TEMP)' mods dev install.sh"
step "JSON parses" bash -c 'for f in keys.json programs.json layouts/*.json mods/*/mod.json dev/*/mod.json mods/*/fixtures/*.json; do [ -f "$f" ] || continue; python3 -m json.tool "$f" >/dev/null || { echo "$f"; exit 1; }; done'
step "JavaScript parses" bash -c 'for f in mods/*/*.js dev/*/*.js shared/*.js; do node --input-type=module --check < "$f" >/dev/null 2>&1 || { echo "$f"; exit 1; }; done'
step "RECIPE.md is under 64,000 bytes (herdr.dev's gallery skips one over 64 KB)" bash -c 'n=$(wc -c < RECIPE.md) && echo "$n bytes" && [ "$n" -le 64000 ]'
step "unit tests (bun)" bun test --parallel mods shared
step "shared copies match shared/" bash scripts/sync-shared.sh --check
step "usage scanner tests" python3 mods/usage/test_scan.py
step "side helper tests" python3 mods/side/test_side.py
step "context reader tests" python3 mods/status-plus/test_context.py
step "sysstats reader tests" python3 mods/status-plus/test_sysstats.py
step "quota reader tests" python3 mods/quota/test_quota.py
step "ports probe tests" python3 mods/ports/test_ports_probe.py
step "sub-agent reader tests" python3 mods/agent-graph/test_subagents.py
step "excalidraw converter tests" python3 skills/herdr-excalidraw/test_dot2excalidraw.py
step "installer tests" bash install.test.sh
step "windows sync tests" bash scripts/sync-windows.test.sh
if command -v magick >/dev/null; then step "live check's image sets" bash scripts/verify-live.test.sh
else printf "skip  live check's image sets (no ImageMagick here)\n"; fi
if command -v shellcheck >/dev/null; then
  step "shellcheck" shellcheck -S warning -e SC1010 install.sh install.test.sh scripts/*.sh scripts/pre-push
else
  printf 'skip  shellcheck (not installed here; CI runs it on Linux)\n'
fi

if command -v herdr-app >/dev/null; then
  bad=""
  for mod in mods/*/ dev/*/; do
    [ -f "$mod/mod.json" ] || continue
    herdr-app check "$mod" >/dev/null 2>&1 || bad="$bad $mod"
  done
  if [ -z "$bad" ]; then printf 'ok    herdr-app check, every mod (%s)\n' "$(herdr-app --version)"; else printf 'FAIL  herdr-app check:%s\n' "$bad"; fail=1; fi
else
  printf 'skip  herdr-app check (no herdr-app here)\n'
fi

golden="$base/golden-subagents-2.json" # -2: holds its requests, and omp sessions too
if [ "${1:-}" = "--record-golden" ]; then
  python3 scripts/golden-subagents.py "$golden" >/dev/null && printf 'ok    golden sub-agent answers recorded\n'
elif [ -f "$golden" ]; then
  now=$(mktemp)
  python3 scripts/golden-subagents.py "$now" --like "$golden" >/dev/null # the same requests as recorded
  if verdict=$(python3 scripts/golden-subagents.py --compare "$golden" "$now" "${GOLDEN_IGNORE:-}"); then printf 'ok    sub-agent reader answers match the recorded ones: %s\n' "$verdict"
  else printf 'FAIL  sub-agent reader answers: %s (recorded %s, now %s); re-record only if the change is meant\n' "$verdict" "$golden" "$now"; fail=1; fi
else
  printf 'skip  golden sub-agent answers (none recorded: scripts/verify.sh --record-golden, on main)\n'
fi

[ "$fail" = 0 ] && printf '\nall checks passed\n' || printf '\nsome checks failed\n'
exit "$fail"
