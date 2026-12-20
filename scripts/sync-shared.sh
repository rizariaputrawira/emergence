#!/usr/bin/env bash
# Copies shared JavaScript (not tests) and the Claude runtime helper into mods that opted in by having the same file;
# each shared file's header says what it is for and who uses it.
#   scripts/sync-shared.sh          write the copies
#   scripts/sync-shared.sh --check  exit 1 if any copy differs from shared/ (CI)
set -euo pipefail
cd "$(dirname "$0")/.."
check=${1:-}
status=0
for src in shared/*.js shared/claude_runtime.py; do
  case "$src" in *.test.js) continue ;; esac
  for mod in mods/*/ dev/*/; do # dev/: tools that are never installed (dev/verify)
    dst="$mod$(basename "$src")"
    [ -f "$dst" ] || continue
    if [ "$check" = "--check" ]; then
      cmp -s "$src" "$dst" || { echo "::error file=$dst::differs from $src: run scripts/sync-shared.sh"; status=1; }
    else
      cp "$src" "$dst"
    fi
  done
done
exit $status
