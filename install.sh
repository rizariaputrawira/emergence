#!/usr/bin/env bash
# Emergence installer. One command, from anywhere (run it again to update):
#   curl -fsSL https://raw.githubusercontent.com/rizariaputrawira/emergence/main/install.sh | bash
# Clones (or pulls) the repo into ~/code/emergence (EMERGENCE_DIR moves it), links every mod and layout into the
# Herdr app home, merges keys.json and programs.json (omp's icon), checks each mod and switches to the `emergence` layout.
# Safe to rerun. Never replaces a key you set. A mod folder or layout with one of its names that isn't its link (an
# old copy, a link into another clone) is moved aside to <home>/replaced/, so no old copy keeps running.
set -euo pipefail
shopt -s nullglob
command -v git >/dev/null || { echo "error: Emergence needs git" >&2; exit 1; }
py=""
if command -v python3 >/dev/null 2>&1; then
  py="python3"
elif command -v python >/dev/null 2>&1 && python -c 'import sys; sys.exit(0 if sys.version_info[0] >= 3 else 1)' >/dev/null 2>&1; then
  py="python"
else
  echo "error: Emergence needs python3" >&2
  exit 1
fi

is_wsl() {
  [ -n "${WSL_DISTRO_NAME:-}" ] || [ -n "${WSL_INTEROP:-}" ] || grep -qi microsoft /proc/version 2>/dev/null
}

is_native_windows() {
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) return 0 ;;
    *) return 1 ;;
  esac
}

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
  if is_wsl && [ ! -d "$HOME/.config/herdr-app" ]; then
    local win_prof=""
    if command -v cmd.exe >/dev/null 2>&1; then
      win_prof="$(cmd.exe /c "echo %USERPROFILE%" </dev/null 2>/dev/null | tr -d '\r\n' || true)"
    fi
    if [ -n "$win_prof" ] && [ "$win_prof" != "%USERPROFILE%" ]; then
      printf '%s/.config/herdr-app\n' "$(to_posix "$win_prof")"
      return
    fi
    local candidates=(/mnt/c/Users/*/.config/herdr-app)
    if [ "${#candidates[@]}" -eq 1 ] && [ -d "${candidates[0]}" ]; then
      printf '%s\n' "${candidates[0]}"
      return
    fi
  fi
  if [ -n "${USERPROFILE:-}" ]; then
    printf '%s/.config/herdr-app\n' "$(to_posix "$USERPROFILE")"
    return
  fi
  printf '%s/.config/herdr-app\n' "$HOME"
}

is_windows_home() {
  local h="$1"
  if [ "${HERDR_COPY_MODE:-}" = "1" ] || is_native_windows; then
    return 0
  fi
  if is_wsl; then
    case "$h" in
      /mnt/[a-zA-Z]/*) return 0 ;;
    esac
  fi
  return 1
}

resolve_herdr_bin() {
  local hhome="$1"
  if [ -n "${HERDR_APP_BIN:-}" ]; then
    to_posix "$HERDR_APP_BIN"
    return
  fi
  if is_windows_home "$hhome"; then
    if command -v herdr-app.exe >/dev/null 2>&1; then
      command -v herdr-app.exe
      return
    fi
    local user_dir
    user_dir="$(dirname "$(dirname "$hhome")")"
    if [ -x "$user_dir/AppData/Local/Programs/herdr-app/herdr-app.exe" ]; then
      printf '%s\n' "$user_dir/AppData/Local/Programs/herdr-app/herdr-app.exe"
      return
    fi
    local best=""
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
    if command -v herdr-app >/dev/null 2>&1; then
      command -v herdr-app
      return
    fi
    return 1
  fi
  if command -v herdr-app >/dev/null 2>&1; then
    command -v herdr-app
    return
  fi
  if command -v herdr-app.exe >/dev/null 2>&1; then
    command -v herdr-app.exe
    return
  fi
  return 1
}

# Piped, or run outside a clone: get the clone first, then run its own copy of this script.
src="${BASH_SOURCE[0]:-}"
if [ -z "$src" ] || [ ! -f "$(dirname "$src")/layouts/emergence.json" ]; then
  dir="${EMERGENCE_DIR:-$HOME/code/emergence}"
  # Fast-forward. Herdr rewrites the linked layout in place (a removed slot, its own key order), which blocks a new
  # one: then its copy goes to <home>/replaced/ and comes back if the update can't happen after all. The Update chip
  # (mods/tabs-plus/main.js UPDATE) does the same; this is the way out for a chip from before it did.
  pull() {
    local kept="" to
    git -C "$dir" fetch --quiet && to="$(git -C "$dir" rev-parse --verify --quiet '@{u}')" || return 1
    if ! git -C "$dir" diff --quiet HEAD "$to" -- layouts && ! git -C "$dir" diff --quiet HEAD -- layouts; then
      kept="$(resolve_herdr_home)/replaced/layouts.$(date +%Y%m%d-%H%M%S)-$$"
      mkdir -p "$kept" && cp "$dir"/layouts/*.json "$kept/" && git -C "$dir" checkout --quiet HEAD -- layouts || return 1
    fi
    if git -C "$dir" merge --ff-only --quiet "$to"; then
      [ -z "$kept" ] || echo "kept    the layout as Herdr had rewritten it, in $kept/"
    else
      [ -z "$kept" ] || { cp "$kept"/*.json "$dir/layouts/" && rm -r "$kept"; }
      return 1
    fi
  }
  if [ ! -d "$dir/.git" ]; then git clone --quiet https://github.com/rizariaputrawira/emergence "$dir"
  elif ! pull; then
    echo "error: $dir can't take the update (changes or commits of its own?). Move it aside and run this again." >&2; exit 1
  fi
  exec bash "$dir/install.sh"
fi
repo="$(cd "$(dirname "$src")" && pwd -P)" # the real path, as the Update chip finds it: one spelling, so no relinking
home="$(resolve_herdr_home)"
mkdir -p "$home/mods" "$home/layouts" "$home/themes" # a home Herdr hasn't made yet

copy_file() { # copy_file <repo path> <home path> <label>
  if [ -L "$2" ]; then
    if [ "$(readlink "$2")" = "$1" ]; then
      rm "$2"
    else
      mkdir -p "$home/replaced"
      mv "$2" "$home/replaced/$(basename "$2").$(date +%Y%m%d-%H%M%S)"
      echo "moved   $3 aside (not this clone's copy; kept in $home/replaced/)"
    fi
  elif [ -e "$2" ]; then
    if cmp -s "$1" "$2"; then echo "ok      $3"; return; fi
    mkdir -p "$home/replaced"
    mv "$2" "$home/replaced/$(basename "$2").$(date +%Y%m%d-%H%M%S)"
    echo "moved   $3 aside (not this clone's copy; kept in $home/replaced/)"
  fi
  cp -f "$1" "$2" && echo "copied  $3"
}

offer_copy() { # offer_copy <repo path> <home path> <label>
  if [ -L "$2" ]; then
    if [ "$(readlink "$2")" = "$1" ]; then
      rm "$2"
      cp -f "$1" "$2" && echo "copied  $3"
    else
      echo "kept    $3 (yours, not this clone's)"
    fi
  elif [ -e "$2" ]; then
    if cmp -s "$1" "$2"; then echo "ok      $3"
    else echo "kept    $3 (yours, not this clone's)"; fi
  else
    cp -f "$1" "$2" && echo "copied  $3"
  fi
}

link() { # link <repo path> <home path> <label>
  if [ -L "$2" ] && [ "$(readlink "$2")" = "$1" ]; then echo "ok      $3"; return; fi
  if [ -e "$2" ] || [ -L "$2" ]; then
    mkdir -p "$home/replaced"
    mv "$2" "$home/replaced/$(basename "$2").$(date +%Y%m%d-%H%M%S)"
    echo "moved   $3 aside (not this clone's link; kept in $home/replaced/)"
  fi
  ln -s "$1" "$2" && echo "linked  $3"
}
offer() { # offer <repo path> <person's path> <label>: linked, unless something of theirs has the name
  if [ -L "$2" ] && [ "$(readlink "$2")" = "$1" ]; then echo "ok      $3"
  elif [ -e "$2" ] || [ -L "$2" ]; then echo "kept    $3 (yours, not this clone's)"
  else ln -s "$1" "$2" && echo "linked  $3"; fi
}

if is_windows_home "$home"; then
  "$py" - "$repo" "$home" <<'PY'
import fnmatch, os, shutil, sys, time

repo, home = sys.argv[1], sys.argv[2]
MARKER = ".emergence-source"

def stamp():
    return time.strftime("%Y%m%d-%H%M%S")

def move_aside(dst, label):
    replaced = os.path.join(home, "replaced")
    os.makedirs(replaced, exist_ok=True)
    target = os.path.join(replaced, f"{os.path.basename(dst)}.{stamp()}")
    while os.path.exists(target) or os.path.islink(target):
        target += "_1"
    shutil.move(dst, target)
    print(f"moved   {label} aside (not this clone's copy; kept in {home}/replaced/)")

def is_excluded(rel):
    parts = rel.split(os.sep)
    if "__pycache__" in parts or "fixtures" in parts:
        return True
    base = parts[-1]
    return base.endswith(".pyc") or fnmatch.fnmatch(base, "*.test.js") or (base.startswith("test_") and base.endswith(".py"))

def collect_mod_files(src_dir):
    files = {}
    for root, dirs, names in os.walk(src_dir):
        dirs[:] = [d for d in dirs if d not in ("__pycache__", "fixtures")]
        for n in names:
            full = os.path.join(root, n)
            rel = os.path.relpath(full, src_dir)
            if is_excluded(rel):
                continue
            files[rel] = full
    return files

def collect_dst_files(dst_dir):
    files = {}
    for root, _dirs, names in os.walk(dst_dir):
        for n in names:
            if n == MARKER and root == dst_dir:
                continue
            full = os.path.join(root, n)
            rel = os.path.relpath(full, dst_dir)
            files[rel] = full
    return files

def same_bytes(a, b):
    try:
        if os.path.getsize(a) != os.path.getsize(b):
            return False
        with open(a, "rb") as fa, open(b, "rb") as fb:
            return fa.read() == fb.read()
    except OSError:
        return False

mods_dir = os.path.join(repo, "mods")
for name in sorted(os.listdir(mods_dir)):
    src = os.path.join(mods_dir, name)
    if not os.path.isdir(src):
        continue
    dst = os.path.join(home, "mods", name)
    label = f"mods/{name}"
    desired = collect_mod_files(src)

    if os.path.islink(dst):
        if os.readlink(dst) == src:
            os.unlink(dst)
        else:
            move_aside(dst, label)

    if os.path.isdir(dst):
        marker_path = os.path.join(dst, MARKER)
        owner = ""
        if os.path.isfile(marker_path):
            try:
                owner = open(marker_path, "r", encoding="utf-8").read().strip()
            except OSError:
                owner = ""
        existing = collect_dst_files(dst)
        matches = set(existing.keys()) == set(desired.keys()) and all(same_bytes(existing[r], desired[r]) for r in desired)
        if matches:
            if owner != src:
                with open(marker_path, "w", encoding="utf-8") as mf:
                    mf.write(src + "\n")
            print(f"ok      {label}")
            continue
        if owner == src:
            for rel in set(existing.keys()) - set(desired.keys()):
                os.remove(existing[rel])
            for rel, sfile in desired.items():
                dfile = os.path.join(dst, rel)
                if not os.path.isfile(dfile) or not same_bytes(dfile, sfile):
                    os.makedirs(os.path.dirname(dfile), exist_ok=True)
                    shutil.copy2(sfile, dfile)
            with open(marker_path, "w", encoding="utf-8") as mf:
                mf.write(src + "\n")
            print(f"copied  {label}")
            continue
        move_aside(dst, label)
    elif os.path.exists(dst):
        move_aside(dst, label)

    os.makedirs(dst, exist_ok=True)
    for rel, sfile in desired.items():
        dfile = os.path.join(dst, rel)
        os.makedirs(os.path.dirname(dfile), exist_ok=True)
        shutil.copy2(sfile, dfile)
    with open(os.path.join(dst, MARKER), "w", encoding="utf-8") as mf:
        mf.write(src + "\n")
    print(f"copied  {label}")

home_mods = os.path.join(home, "mods")
for name in sorted(os.listdir(home_mods)):
    dst = os.path.join(home_mods, name)
    if not os.path.isdir(dst) or os.path.islink(dst):
        continue
    marker_path = os.path.join(dst, MARKER)
    if not os.path.isfile(marker_path):
        continue
    try:
        owner = open(marker_path, "r", encoding="utf-8").read().strip()
    except OSError:
        continue
    if owner.startswith(repo + os.sep) and not os.path.isdir(os.path.join(mods_dir, name)):
        shutil.rmtree(dst)
        print(f"removed {name} (no longer in the repo)")
PY
  for file in "$repo"/layouts/*.json; do
    name="$(basename "$file")"; copy_file "$file" "$home/layouts/$name" "layouts/$name"
  done
  for file in "$repo"/themes/*.json; do
    [ -e "$file" ] || continue
    name="$(basename "$file")"; offer_copy "$file" "$home/themes/$name" "themes/$name"
  done
else
  for dir in "$repo"/mods/*/; do
    name="$(basename "$dir")"; link "${dir%/}" "$home/mods/$name" "mods/$name"
  done
  for file in "$repo"/layouts/*.json; do
    name="$(basename "$file")"; link "$file" "$home/layouts/$name" "layouts/$name"
  done
  # Themes are only offered: Herdr lists them in its settings, and the layout sets none, so the person's stays.
  for file in "$repo"/themes/*.json; do
    [ -e "$file" ] || continue
    name="$(basename "$file")"; offer "$file" "$home/themes/$name" "themes/$name"
  done
fi
# Agent skills (skills/*: how an agent works with Herdr, e.g. herdr-orchestrate) go where Claude Code finds them, and
# where Codex, pi and others do (~/.agents/skills), when those exist. A skill of the same name that isn't this clone's
# link is the person's: left alone. So is a skills folder inside a git repo (their dotfiles): nothing is added there.
# Names listed in <home>/emergence-skip, one per line, aren't linked, and our link to one goes.
skip="$home/emergence-skip"
claude_skills="${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}"; agents_skills="${AGENTS_SKILLS_DIR:-$HOME/.agents/skills}"
skill_dirs=()
{ [ -n "${CLAUDE_SKILLS_DIR:-}" ] || [ -d "$HOME/.claude" ]; } && skill_dirs+=("$claude_skills")
{ [ -n "${AGENTS_SKILLS_DIR:-}" ] || [ -d "$HOME/.agents" ]; } && skill_dirs+=("$agents_skills")
for skills in ${skill_dirs[@]+"${skill_dirs[@]}"}; do # bash 3.2: an empty array is unbound under set -u
  probe="$skills"; [ -d "$probe" ] || probe="$(dirname "$skills")" # checked before anything is made there
  if git -C "$probe" rev-parse --show-toplevel >/dev/null 2>&1; then echo "skipped $skills (in a git repo: yours to manage)"; continue; fi
  mkdir -p "$skills"
  for dir in "$repo"/skills/*/; do
    name="$(basename "$dir")"
    if [ -f "$skip" ] && grep -qxF "$name" "$skip"; then
      [ "$(readlink "$skills/$name")" = "${dir%/}" ] && rm "$skills/$name" && echo "removed $skills/$name (in emergence-skip)"
      continue
    fi
    offer "${dir%/}" "$skills/$name" "skills/$name"
  done
done
# Our links to files this repo no longer has (a renamed mod, layout, theme or skill) go.
for l in "$home"/mods/* "$home"/layouts/* "$home"/themes/* "$claude_skills"/* "$agents_skills"/*; do
  if [ -L "$l" ] && [ ! -e "$l" ]; then case "$(readlink "$l")" in "$repo"/*) rm "$l" && echo "removed $(basename "$l") (no longer in the repo)";; esac; fi
done

"$py" - "$repo" "$home" <<'PY'
import json, sys, os
# Keys we used to add, as (section, key, action): each goes while it still holds that action, but only once the
# action's key in ours is in their file or free to add, so no action is left without a key. A layout key isn't
# free while a global binding holds that key for something else (it would shadow it in the layout), except the
# Herdr default the layout key exists to replace (SHADOWS).
SHADOWS = {
    "cmd-b": "layout.toggle:sidebar",
    "ctrl-shift-b": "layout.toggle:sidebar",
    "cmd-shift-/": "app.help",
    "ctrl-shift-/": "app.help",
}  # ⌘/ still opens Herdr's keys
RETIRED = {"keys.json": [("global", k, "tabs-plus." + a) for k, a in (
    ("cmd-shift-g", "graph"), ("cmd-shift-u", "prs"), ("cmd-shift-m", "usage"),  # before ⌘⇧A, ⌘⇧R, ⌘⇧U
    ("cmd-shift-a", "graph"), ("cmd-shift-r", "prs"), ("cmd-shift-k", "skills"),  # global until they moved to layout:emergence
    ("cmd-shift-u", "usage"), ("cmd-shift-j", "attention"), ("cmd-shift-o", "worktrees"))]
    + [("layout:emergence", "cmd-shift-j", "tabs-plus.attention")]  # ⌘⇧J -> ⌘⇧I: Homerow's scroll mode holds ⌘⇧J
    + [("layout:emergence", "cmd-alt-b", "tabs-plus.thinner")]  # the sidebar's narrow sizes went: it's open or hidden
    + [("layout:emergence", "cmd-shift-g", "tabs-plus.changes")]  # Herdr's Changes left the layout: ⌘⇧G opens Git's Changes
    + [("mod:inbox", "ctrl-j", "ports.focus")]  # Side chats sat between the inbox and Ports for a while
    + [("mod:inbox", "ctrl-j", "side-chats.down"), ("mod:ports", "ctrl-k", "side-chats.up"),  # then moved after Ports
       ("mod:side-chats", "ctrl-k", "inbox.focus"), ("mod:side-chats", "ctrl-j", "ports.focus")]
    + [("layout:emergence", "alt-shift-y", "tabs-plus.skills"), ("mod:skills", "ctrl-h", "tabs-plus.back")]
    + [("layout:emergence", "alt-shift-s", "tabs-plus.side"), ("layout:emergence", "alt-/", "side.chat"),
       ("mod:ports", "ctrl-j", "side-chats.down"), ("mod:quota", "ctrl-k", "side-chats.up"),
       ("mod:side-chats", "ctrl-k", "ports.up"), ("mod:side-chats", "ctrl-j", "quota.down"),
       ("mod:side-chats", "ctrl-l", "side-chats.back")]}
for name in ("keys.json", "programs.json"):
    ours = json.load(open(os.path.join(sys.argv[1], name)))
    path = os.path.realpath(os.path.join(sys.argv[2], name))  # may be a dotfiles symlink: write through it
    try:
        theirs = json.load(open(path)) if os.path.exists(path) else {}
    except ValueError as e:
        sys.exit(f"error: {path} isn't valid JSON ({e}). Fix it and run this again.")
    changed = False
    retired = RETIRED.get(name, [])
    def free(section, key, value):
        held = theirs.get("global", {}).get(key) if section.startswith("layout:") else None
        return theirs.get(section, {}).get(key, value) == value and held in (None, value, SHADOWS.get(key))
    # Again until nothing goes: one going can free another's new key (old ⌘⇧U -> prs holds usage's). An action ours no
    # longer binds anywhere goes at once: there's no key of ours to wait for. Likewise, a binding in the
    # removed Side chats section can't be used even when its replacement is blocked by a custom binding.
    bound = {v2 for e in ours.values() for v2 in e.values() if isinstance(v2, str)}  # programs.json values are objects
    while gone := [(s, k, v) for s, k, v in retired if theirs.get(s, {}).get(k) == v and ours.get(s, {}).get(k) != v
                   and (s == "mod:side-chats" or v not in bound
                        or any(free(s2, k2, v) for s2, e in ours.items() for k2, v2 in e.items() if v2 == v))]:
        for section, key, value in gone:
            del theirs[section][key]; changed = True
            print(f"removed {section} {key} -> {value}")
    for section, entries in ours.items():
        current = theirs.setdefault(section, {})
        for key, value in entries.items():
            where = f"{section} {key}" if name == "keys.json" else f"{name} {key}"
            if current.get(key) == value:
                continue
            if free(section, key, value):
                current[key] = value; changed = True
                print(f"added   {where}" + (f" -> {value}" if name == "keys.json" else ""))
            else:
                why = f"already set to {current[key]}" if key in current else f"global {key} stays {theirs['global'][key]}"
                print(f"skip    {where} ({why})", file=sys.stderr)
    if changed:
        tmp = path + ".tmp"
        with open(tmp, "w") as f:
            json.dump(theirs, f, indent=2); f.write("\n")
        os.replace(tmp, path)
PY

herdr_bin="$(resolve_herdr_bin "$home" || true)"
switch_key="ctrl-shift-l"
[ "$(uname -s)" = "Darwin" ] && switch_key="cmd-shift-l"
status_out=""
if [ -n "$herdr_bin" ]; then
  status_out="$("$herdr_bin" status 2>/dev/null || true)"
fi
if [ -z "${EMERGENCE_UPDATE:-}" ] && [ -n "$status_out" ]; then
  for dir in "$repo"/mods/*/; do
    mod_path="$home/mods/$(basename "$dir")"
    case "$herdr_bin" in
      *.exe|*.EXE) mod_path="$(to_win "$mod_path")" ;;
    esac
    "$herdr_bin" check "$mod_path"
  done
  # Switching to the shown layout is a no-op, and a pull into the clone isn't a save Herdr sees (the mods are links),
  # so an emergence already showing goes via main to load the new mod code.
  if [[ "$status_out" == *'"layout": "emergence"'* ]]; then "$herdr_bin" do layout.switch --name main >/dev/null && sleep 1; fi
  if "$herdr_bin" do layout.switch --name emergence >/dev/null; then echo "layout  emergence, reloaded ($switch_key cycles back)"
  else echo "reload  couldn't switch layouts: switch to another layout and back ($switch_key) to load the new mods" >&2; fi
elif [ -z "${EMERGENCE_UPDATE:-}" ]; then echo "next    Herdr isn't running: open it and press $switch_key until the emergence layout shows"
fi
