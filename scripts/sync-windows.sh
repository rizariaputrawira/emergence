#!/usr/bin/env bash
# Syncs changed (or specified / --all) Emergence mods to Windows Herdr, checks them, and reloads the emergence layout.
# Works from both WSL and native Windows Git Bash/MSYS2, reading settings.json to follow the Windows vs WSL dropdown.
#   scripts/sync-windows.sh [--all] [--no-check] [--no-reload] [--dry-run] [mod ...]
set -euo pipefail
shopt -s nullglob
cd "$(dirname "$0")/.."

all=0
do_check=1
do_reload=1
dry_run=0
mods=()

while [ $# -gt 0 ]; do
  case "$1" in
    --all) all=1 ;;
    --no-check) do_check=0 ;;
    --no-reload) do_reload=0 ;;
    --dry-run) dry_run=1 ;;
    -h|--help)
      echo "Usage: scripts/sync-windows.sh [--all] [--no-check] [--no-reload] [--dry-run] [mod ...]"
      exit 0
      ;;
    -*)
      echo "error: unknown option $1" >&2
      exit 1
      ;;
    *)
      mods+=("$1")
      ;;
  esac
  shift
done

to_posix() {
  local p="$1"
  if [[ "$p" =~ ^[A-Za-z]:[\\/] ]]; then
    if command -v wslpath >/dev/null 2>&1; then
      wslpath -u "$p"
      return
    elif command -v cygpath >/dev/null 2>&1; then
      cygpath -u "$p"
      return
    fi
  fi
  printf '%s\n' "$p"
}

to_win() {
  local p="$1"
  if command -v wslpath >/dev/null 2>&1; then
    wslpath -w "$p"
  elif command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$p"
  else
    printf '%s\n' "$p"
  fi
}

resolve_herdr_home() {
  if [ -n "${HERDR_APP_HOME:-}" ]; then
    to_posix "$HERDR_APP_HOME"
    return
  fi
  if command -v wslpath >/dev/null 2>&1 && command -v cmd.exe >/dev/null 2>&1; then
    local win_prof
    win_prof="$(cmd.exe /c "echo %USERPROFILE%" </dev/null 2>/dev/null | tr -d '\r\n' || true)"
    if [ -n "$win_prof" ] && [ "$win_prof" != "%USERPROFILE%" ]; then
      printf '%s/.config/herdr-app\n' "$(to_posix "$win_prof")"
      return
    fi
  fi
  local candidates=(/mnt/c/Users/*/.config/herdr-app)
  if [ "${#candidates[@]}" -eq 1 ] && [ -d "${candidates[0]}" ]; then
    printf '%s\n' "${candidates[0]}"
    return
  fi
  if [ -n "${USERPROFILE:-}" ]; then
    printf '%s/.config/herdr-app\n' "$(to_posix "$USERPROFILE")"
    return
  fi
  printf '%s/.config/herdr-app\n' "$HOME"
}

resolve_herdr_bin() {
  local hhome="$1"
  if [ -n "${HERDR_APP_BIN:-}" ]; then
    to_posix "$HERDR_APP_BIN"
    return
  fi
  if command -v herdr-app.exe >/dev/null 2>&1; then
    command -v herdr-app.exe
    return
  fi
  if command -v herdr-app >/dev/null 2>&1; then
    command -v herdr-app
    return
  fi
  local user_dir
  user_dir="$(dirname "$(dirname "$hhome")")"
  if [ -x "$user_dir/AppData/Local/Programs/herdr-app/herdr-app.exe" ]; then
    printf '%s\n' "$user_dir/AppData/Local/Programs/herdr-app/herdr-app.exe"
    return
  fi
  local py="" best=""
  if command -v python3 >/dev/null 2>&1; then py=python3
  elif command -v python >/dev/null 2>&1; then py=python
  fi
  if [ -n "$py" ]; then
    best="$("$py" - "$user_dir/AppData/Local/HerdrManual" <<'PY'
import glob, os, re, sys
base = sys.argv[1]
def ver_key(p):
    rel = os.path.relpath(p, base).split(os.sep)[0]
    nums = [int(x) for x in re.findall(r"\d+", rel)]
    return (nums, rel)
hits = [p for p in glob.glob(os.path.join(base, "*", "herdr-app", "herdr-app.exe")) if os.access(p, os.X_OK)]
if hits:
    print(max(hits, key=ver_key))
PY
)"
    if [ -n "$best" ]; then
      printf '%s\n' "$best"
      return
    fi
  fi
  return 1
}

read_mode() {
  local settings_file="$1"
  local py=""
  if command -v python3 >/dev/null 2>&1; then py=python3
  elif command -v python >/dev/null 2>&1; then py=python
  fi
  if [ -z "$py" ] || [ ! -f "$settings_file" ]; then
    echo "windows"
    return
  fi
  "$py" - "$settings_file" <<'PY'
import json, sys
try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        data = json.load(f)
    wsl = data.get("wsl")
    print(f"wsl:{wsl}" if isinstance(wsl, str) and wsl else "windows")
except Exception:
    print("windows")
PY
}

if [ "$all" -eq 1 ]; then
  mods=()
  for d in mods/*/; do
    [ -f "${d}mod.json" ] && mods+=("$(basename "$d")")
  done
elif [ "${#mods[@]}" -eq 0 ]; then
  while IFS= read -r line; do
    path="${line:3}"
    path="${path##* -> }"
    if [[ "$path" =~ ^mods/([^/]+)/ ]]; then
      name="${BASH_REMATCH[1]}"
      [ -f "mods/$name/mod.json" ] || continue
      seen=0
      for existing in "${mods[@]+"${mods[@]}"}"; do
        [ "$existing" = "$name" ] && seen=1 && break
      done
      [ "$seen" -eq 0 ] && mods+=("$name")
    fi
  done < <(git status --porcelain -- mods/)
fi

if [ "${#mods[@]}" -eq 0 ]; then
  echo "No changed mods under mods/ (pass --all or explicit mod names)."
  exit 0
fi

for m in "${mods[@]}"; do
  [ -f "mods/$m/mod.json" ] || { echo "error: mods/$m/mod.json not found" >&2; exit 1; }
done

herdr_home="$(resolve_herdr_home)"
mode="$(read_mode "$herdr_home/settings.json")"
echo "herdr   $herdr_home (mode: $mode)"

herdr_bin=""
if [ "$dry_run" -eq 0 ] && { [ "$do_check" -eq 1 ] || [ "$do_reload" -eq 1 ]; }; then
  herdr_bin="$(resolve_herdr_bin "$herdr_home")" || { echo "error: herdr-app executable not found (set HERDR_APP_BIN or pass --no-check --no-reload)" >&2; exit 1; }
fi

for m in "${mods[@]}"; do
  src="mods/$m"
  dst="$herdr_home/mods/$m"
  if [ "$dry_run" -eq 1 ]; then
    echo "dry-run sync $src -> $dst"
    continue
  fi
  [ -L "$dst" ] && rm "$dst"
  mkdir -p "$dst"
  while IFS= read -r -d '' file; do
    rel="${file#"$src"/}"
    case "$rel" in
      __pycache__/*|*/__pycache__/*|*.pyc|*.test.js|test_*.py|fixtures/*) continue ;;
    esac
    mkdir -p "$dst/$(dirname "$rel")"
    cp -f "$file" "$dst/$rel"
  done < <(find "$src" -type f -print0)
  printf '%s\n' "$(pwd -P)/$src" > "$dst/.emergence-source"
  echo "synced  $m"
done

if [ "$dry_run" -eq 0 ] && [ "$do_check" -eq 1 ]; then
  for m in "${mods[@]}"; do
    "$herdr_bin" check "$(to_win "$herdr_home/mods/$m")"
    echo "checked $m"
  done
fi

if [ "$dry_run" -eq 0 ] && [ "$do_reload" -eq 1 ]; then
  "$herdr_bin" do layout.switch --name main >/dev/null && sleep 1 && "$herdr_bin" do layout.switch --name emergence >/dev/null
  echo "reloaded emergence"
fi
