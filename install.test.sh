#!/usr/bin/env bash
# Checks install.sh and the Update chip's script (mods/tabs-plus/main.js UPDATE) against temp homes, a local
# origin and a stub herdr-app. Needs git and python3, no Herdr; touches nothing outside its temp folder.
#   bash install.test.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd -P)"
t="$(mktemp -d)"; trap 'rm -rf "${t:?}"' EXIT # its own line: a failed mktemp stops here, before anything is removed
t="$(cd "$t" && pwd -P)"
fail() { echo "FAIL: $*" >&2; exit 1; }
val() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], {}).get(sys.argv[3], "-"))' "$@"; }
is() { [ "$(val "$1" "$2" "$3")" = "$4" ] || fail "$(basename "$1") $2 $3 is $(val "$1" "$2" "$3"), not $4"; }
side_mods_absent() {
    for mod in side side-chats; do
        [ ! -e "$1/mods/$mod" ] && [ ! -L "$1/mods/$mod" ] || fail "mods/$mod present in $1"
    done
}
seed_side_keys() {
    cat > "$1" <<'JSON'
{
  "layout:emergence": { "alt-shift-s": "tabs-plus.side", "alt-/": "side.chat" },
  "mod:ports": { "ctrl-j": "side-chats.down" },
  "mod:quota": { "ctrl-k": "side-chats.up" },
  "mod:side-chats": { "ctrl-k": "ports.up", "ctrl-j": "quota.down", "ctrl-l": "side-chats.back" }
}
JSON
}
side_keys_retired() {
    is "$1" layout:emergence alt-shift-s -
    is "$1" layout:emergence alt-/ -
    is "$1" mod:side-chats ctrl-k -
    is "$1" mod:side-chats ctrl-j -
    is "$1" mod:side-chats ctrl-l -
    is "$1" mod:ports ctrl-j quota.down
    is "$1" mod:quota ctrl-k ports.up
}

# A stub herdr-app that logs its calls and says emergence shows; git with no user config, and GitHub's URL
# pointed at a local origin holding this working tree.
mkdir "$t/bin" "$t/src"
printf '#!/bin/sh\necho "$*" >> "%s/herdr.log"\nif [ "$1" = status ]; then echo \047  "layout": "emergence",\047; fi\n' "$t" > "$t/bin/herdr-app"
chmod +x "$t/bin/herdr-app"
unset "${!GIT_@}"; mkdir "$t/home" # no Git setting of yours reaches the test, and Git's own files go in its temp home
export PATH="$t/bin:$PATH" HOME="$t/home" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$t/gitconfig" EMERGENCE_UPDATE=1 CLAUDE_SKILLS_DIR="$t/claude skills" AGENTS_SKILLS_DIR="$t/agents skills"
unset EMERGENCE_DIR HERDR_APP_HOME
git config --global user.name test; git config --global user.email test@example.com
git config --global init.defaultBranch main; git config --global advice.detachedHead false
git config --global maintenance.auto false; git config --global gc.auto 0 # nothing runs in the background after a commit or a fetch
git config --global "url.$t/origin.git.insteadOf" https://github.com/rizariaputrawira/emergence
(cd "$here" && git ls-files -co --exclude-standard -z | python3 -c 'import os,sys; ps=[p for p in sys.stdin.buffer.read().split(b"\0") if p and os.path.lexists(p)]; sys.stdout.buffer.write(b"\0".join(ps)+b"\0")' | xargs -0 tar cf - 2>/dev/null) | tar xf - -C "$t/src"
git -C "$t/src" init -q; git -C "$t/src" add -A; git -C "$t/src" commit -qm base
git clone -q --bare "$t/src" "$t/origin.git"
push() { git -C "$t/src" add -A; git -C "$t/src" commit -qm "$1"; git -C "$t/src" push -q "$t/origin.git" main; }

# 1. Piped, on a home that doesn't exist yet, into paths with spaces.
clone="$t/my code/emergence"; home="$t/app home"; keys="$home/keys.json"
install() { HERDR_APP_HOME="$home" bash "$clone/install.sh" 2>&1; }
EMERGENCE_DIR="$clone" HERDR_APP_HOME="$home" bash < "$here/install.sh" >/dev/null
for m in "$clone"/mods/*/; do [ "$(readlink "$home/mods/$(basename "$m")")" = "${m%/}" ] || fail "mods/$(basename "$m") not linked"; done
for k in "$clone"/skills/*/; do [ "$(readlink "$t/claude skills/$(basename "$k")")" = "${k%/}" ] || fail "skills/$(basename "$k") not linked"; done
mkdir -p "$t/claude skills/mine"; install >/dev/null; [ -d "$t/claude skills/mine" ] && [ ! -L "$t/claude skills/mine" ] || fail "someone's own skill was touched"
for k in "$clone"/skills/*/; do [ "$(readlink "$t/agents skills/$(basename "$k")")" = "${k%/}" ] || fail "skills/$(basename "$k") not linked for other agents"; done
# A skill named in emergence-skip goes, and stays gone after updates; taken off the list, it comes back.
echo herdr-orchestrate > "$home/emergence-skip"; install >/dev/null
[ ! -e "$t/claude skills/herdr-orchestrate" ] && [ ! -e "$t/agents skills/herdr-orchestrate" ] || fail "a skipped skill is still linked"
[ -L "$t/claude skills/herdr-excalidraw" ] || fail "skipping one skill dropped another"
mkdir "$t/agents skills/mine"; echo mine > "$home/emergence-skip"; install >/dev/null; [ -d "$t/agents skills/mine" ] || fail "a skipped name that is the person's own was removed"
rm -r "$t/agents skills/mine" "$home/emergence-skip"; install >/dev/null; [ -L "$t/agents skills/herdr-orchestrate" ] || fail "an unskipped skill didn't come back"
# No ~/.claude and no ~/.agents (a Mac with only Codex, say), under macOS's own bash 3.2: the install still finishes.
out="$(env -u CLAUDE_SKILLS_DIR -u AGENTS_SKILLS_DIR HERDR_APP_HOME="$home" /bin/bash "$clone/install.sh" 2>&1)" || fail "no skills folders: $out"
# A skills folder inside a git repo is the person's to manage (a dotfiles repo): nothing is added to it.
mkdir -p "$t/dots/skills"; git -C "$t/dots" init -q
out="$(AGENTS_SKILLS_DIR="$t/dots/skills" install)"; [ -z "$(ls -A "$t/dots/skills")" ] || fail "linked into a git repo"
echo "$out" | grep -q "in a git repo" || fail "no word about the skipped folder"
AGENTS_SKILLS_DIR="$t/dots/new" install >/dev/null; [ ! -e "$t/dots/new" ] || fail "made a skills folder inside a git repo"
[ "$(readlink "$home/layouts/emergence.json")" = "$clone/layouts/emergence.json" ] || fail "layout not linked"
[ "$(readlink "$home/themes/emergence.json")" = "$clone/themes/emergence.json" ] || fail "theme not linked"
python3 -c 'import json, sys; sys.exit("theme" in json.load(open(sys.argv[1])))' "$clone/layouts/emergence.json" || fail "the layout sets a theme: it's the person's choice"
is "$keys" global alt-e mod.open:jump
is "$keys" layout:emergence ctrl-shift-b tabs-plus.rail
[ "$(val "$home/programs.json" programs omp)" != - ] || fail "omp not in programs.json"
side_mods_absent "$home"
side_keys_retired "$keys"
python3 - "$home/layouts/emergence.json" "$keys" <<'PY'
import json, sys

def nodes(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from nodes(child)
    elif isinstance(value, list):
        for child in value:
            yield from nodes(child)

for node in nodes(json.load(open(sys.argv[1]))):
    assert node.get("id") not in ("side", "side-chats", "side-keys"), node
    assert node.get("mod") not in ("side", "side-chats"), node
assert "mod:side-chats" not in json.load(open(sys.argv[2]))
PY

# 2. Again: nothing changes. Also by a path that is a link to the clone (the Update chip runs the real path).
before="$(cat "$keys")"; out="$(install)"
[ -z "$(echo "$out" | grep -v '^ok ')" ] || fail "rerun changed something: $out"
ln -s "$clone" "$t/alias"; out="$(HERDR_APP_HOME="$home" bash "$t/alias/install.sh" 2>&1)"
[ -z "$(echo "$out" | grep -v '^ok ')" ] || fail "rerun through a linked path changed something: $out"
[ "$(cat "$keys")" = "$before" ] || fail "rerun rewrote keys.json"

# 3. An old copy, a link into another clone, a link to a mod we no longer have, and somebody else's dead link.
rm "$home/mods/jump" "$home/mods/inbox" "$home/layouts/emergence.json"
mkdir "$home/mods/jump"; echo old > "$home/mods/jump/main.js"; echo '{}' > "$home/layouts/emergence.json"
ln -s "$t/other/mods/inbox" "$home/mods/inbox"; ln -s "$clone/mods/gone" "$home/mods/gone"; ln -s "$t/nowhere" "$home/mods/theirs"
install >/dev/null
[ "$(readlink "$home/mods/jump")" = "$clone/mods/jump" ] && [ "$(readlink "$home/mods/inbox")" = "$clone/mods/inbox" ] || fail "old copies not replaced by links"
[ -L "$home/layouts/emergence.json" ] || fail "old layout copy not replaced"
[ "$(cat "$home"/replaced/jump.*/main.js)" = old ] || fail "old copy not kept in replaced/"
[ ! -L "$home/mods/gone" ] || fail "link to a removed mod stays"
[ -L "$home/mods/theirs" ] || fail "someone else's link was removed"
rm "$home/themes/emergence.json"; echo mine > "$home/themes/emergence.json"; ln -s "$clone/themes/gone.json" "$home/themes/gone.json"
out="$(install)"; echo "$out" | grep 'kept .*themes/emergence.json' >/dev/null || fail "keeping their theme isn't reported: $out"
[ "$(cat "$home/themes/emergence.json")" = mine ] || fail "their theme of our name was replaced"
[ ! -L "$home/themes/gone.json" ] || fail "link to a removed theme stays"
rm "$home/themes/emergence.json"; install >/dev/null

# 3b. Upgrade a previous Side install, keeping its data. An outside link and custom keys are not ours to retire.
seed_side_keys "$keys"
mkdir -p "$home/data/side"
echo transcript > "$home/data/side/keep"
for mod in side side-chats; do
    ln -s "$clone/mods/$mod" "$home/mods/$mod"
    [ "$(readlink "$home/mods/$mod")" = "$clone/mods/$mod" ] && [ ! -e "$home/mods/$mod" ] || fail "expected a dangling owned $mod link"
done
install >/dev/null
side_mods_absent "$home"
side_keys_retired "$keys"
[ "$(cat "$home/data/side/keep")" = transcript ] || fail "Side data lost in link upgrade"

ln -s "$t/other/mods/side" "$home/mods/side"
cat > "$keys" <<'JSON'
{
  "layout:emergence": { "alt-shift-s": "space.next" },
  "mod:side-chats": { "ctrl-l": "pane.focus" }
}
JSON
install >/dev/null
[ "$(readlink "$home/mods/side")" = "$t/other/mods/side" ] || fail "an outside Side link was removed"
is "$keys" layout:emergence alt-shift-s space.next
is "$keys" mod:side-chats ctrl-l pane.focus

# 4. Their keys stay; old keys of ours move; keys.json may be a link into dotfiles.
mkdir "$t/dotfiles"; rm "$keys"; ln -s "$t/dotfiles/keys.json" "$keys"
cat > "$t/dotfiles/keys.json" <<'JSON'
{ "global": { "alt-e": "app.palette", "alt-shift-e": "tab.new", "ctrl-shift-b": "layout.toggle:sidebar", "ctrl-t": "tab.new",
              "cmd-shift-g": "tabs-plus.graph", "cmd-shift-u": "tabs-plus.prs", "cmd-shift-m": "tabs-plus.usage" },
  "layout:emergence": { "alt-shift-o": "space.next", "cmd-shift-j": "tabs-plus.attention" },
  "mod:ports": { "ctrl-k": "side-chats.up" }, "mod:side-chats": { "ctrl-k": "inbox.focus", "ctrl-j": "ports.focus" } }
JSON
out="$(install)"
[ -L "$keys" ] || fail "keys.json link replaced by a file"
is "$keys" global alt-e app.palette;              is "$keys" global ctrl-t tab.new
is "$keys" global alt-shift-e tab.new;            is "$keys" layout:emergence alt-shift-e -          # their global key wins
is "$keys" layout:emergence alt-shift-o space.next
is "$keys" layout:emergence ctrl-shift-b tabs-plus.rail                                                # Herdr's default may be shadowed
is "$keys" global cmd-shift-g -;                  is "$keys" layout:emergence alt-shift-a tabs-plus.graph
is "$keys" global cmd-shift-u -;                  is "$keys" layout:emergence alt-shift-r tabs-plus.prs
is "$keys" global cmd-shift-m -;                  is "$keys" layout:emergence alt-shift-u tabs-plus.usage
is "$keys" layout:emergence cmd-shift-j -;        is "$keys" layout:emergence alt-shift-i tabs-plus.attention
is "$keys" mod:ports ctrl-k inbox.focus
side_keys_retired "$keys"
echo "$out" | grep -q 'skip .*alt-e' || fail "a skipped key isn't reported"

# 4b. cmd-alt-b (it went with the sidebar's narrow sizes) goes while it's still ours; a cmd-alt-b of their own stays.
for action in tabs-plus.thinner space.next; do
  mkdir "$t/$action"; echo "{ \"layout:emergence\": { \"cmd-alt-b\": \"$action\" } }" > "$t/$action/keys.json"
  HERDR_APP_HOME="$t/$action" bash "$clone/install.sh" >/dev/null 2>&1
done
is "$t/tabs-plus.thinner/keys.json" layout:emergence cmd-alt-b -
is "$t/space.next/keys.json" layout:emergence cmd-alt-b space.next

# 4c. cmd-shift-g opened Herdr's Changes until it left the layout: now alt-shift-g opens the Git panel's; one of their own stays.
for action in tabs-plus.changes tab.new; do
  mkdir "$t/g-$action"; echo "{ \"layout:emergence\": { \"cmd-shift-g\": \"$action\" } }" > "$t/g-$action/keys.json"
  HERDR_APP_HOME="$t/g-$action" bash "$clone/install.sh" >/dev/null 2>&1
done
is "$t/g-tabs-plus.changes/keys.json" layout:emergence cmd-shift-g -
is "$t/g-tabs-plus.changes/keys.json" layout:emergence alt-shift-g tabs-plus.git-changes
is "$t/g-tab.new/keys.json" layout:emergence cmd-shift-g tab.new

# 4d. alt-shift-y opened the retired Library panel: it goes while it's still ours; one of their own stays.
for action in tabs-plus.skills tab.new; do
  mkdir "$t/y-$action"; echo "{ \"layout:emergence\": { \"alt-shift-y\": \"$action\" } }" > "$t/y-$action/keys.json"
  HERDR_APP_HOME="$t/y-$action" bash "$clone/install.sh" >/dev/null 2>&1
done
is "$t/y-tabs-plus.skills/keys.json" layout:emergence alt-shift-y -
is "$t/y-tab.new/keys.json" layout:emergence alt-shift-y tab.new

# 5. A keys.json that isn't JSON stops the install with its name, untouched.
echo '{ oops' > "$t/dotfiles/keys.json"
out="$(install)" && fail "a broken keys.json didn't stop the install"
echo "$out" | grep -q 'keys.json' || fail "the error doesn't name keys.json: $out"
[ "$(cat "$t/dotfiles/keys.json")" = '{ oops' ] || fail "a broken keys.json was rewritten"
rm "$keys"; install >/dev/null

# 6. Without git or python3: says so, before touching anything.
out="$(PATH="$t/bin" HERDR_APP_HOME="$t/none" "$(command -v bash)" "$clone/install.sh" 2>&1)" && fail "no git, yet it ran"
echo "$out" | grep -q 'needs git' || fail "missing git not named: $out"
[ ! -e "$t/none" ] || fail "it wrote before checking for git"

# 7. Run by hand (no EMERGENCE_UPDATE) while emergence shows: checks every mod, reloads via main.
: > "$t/herdr.log"; (unset EMERGENCE_UPDATE; install >/dev/null)
[ "$(grep -c '^check ' "$t/herdr.log")" = "$(ls -d "$clone"/mods/*/ | wc -l | tr -d ' ')" ] || fail "not every mod checked"
[ "$(grep '^do ' "$t/herdr.log" | tr '\n' ';')" = "do layout.switch --name main;do layout.switch --name emergence;" ] || fail "no reload via main: $(cat "$t/herdr.log")"

# 8. The Update chip's script: pulls, links a new mod, reloads only when mods or layouts changed.
python3 - "$here/mods/tabs-plus/main.js" > "$t/update.sh" <<'PY'
import json, re, sys
src = open(sys.argv[1]).read()
fetch = " ".join(json.loads(re.search(r"const FETCH = (\[.*?\]);", src).group(1)))
print(re.search(r"const UPDATE = `(.*?)`;", src, re.S).group(1).replace('${FETCH.join(" ")}', fetch))
PY
update() { HERDR_APP_HOME="$home" bash -c "$(cat "$t/update.sh")" update "$clone" 2>&1; }
same() { [ "$(git -C "$clone" rev-parse HEAD)" = "$(git -C "$t/origin.git" rev-parse main)" ]; }
mkdir "$t/src/mods/newmod"; echo x > "$t/src/mods/newmod/main.js"; push "a new mod"
: > "$t/herdr.log"; update >/dev/null || fail "update failed"
same || fail "update didn't pull"
[ -L "$home/mods/newmod" ] || fail "update didn't link the new mod"
[ "$(grep '^do ' "$t/herdr.log" | tr '\n' ';')" = "do layout.switch --name main;do layout.switch --name emergence;" ] || fail "update didn't reload via main: $(cat "$t/herdr.log")"
echo more >> "$t/src/README.md"; push "docs only"
: > "$t/herdr.log"; update >/dev/null || fail "docs-only update failed"
same || fail "docs-only update didn't pull"
! grep -q 'layout.switch' "$t/herdr.log" || fail "a docs-only update reloaded the layout"

# 8b. Herdr rewrites the linked layout in place (a removed slot, its own key order). A new layout still arrives, by the
# chip and by the piped installer (a chip from before this can't), and the rewritten one is kept in replaced/.
layout="$clone/layouts/emergence.json"
rewrite() { python3 -c 'import json, sys; p, v = sys.argv[1:]; d = json.load(open(p)); open(p, "w").write(json.dumps({**d, "cloned_from": {"version": v}}, indent=1))' "$layout" "$1"; }
look() { python3 -c 'import json, sys; p, v = sys.argv[1:]; d = json.load(open(p)); d["gap"] = int(v); open(p, "w").write(json.dumps(d, indent=2) + "\n")' "$t/src/layouts/emergence.json" "$1"; push "look $1"; }
gap() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get("gap"))' "$layout"; }
kept() { grep -l "\"version\": \"$1\"" "$home"/replaced/layouts.*/emergence.json >/dev/null 2>&1; }
rewrite chip; look 1; out="$(update)" || fail "a layout Herdr rewrote blocks the update: $out"
same && [ "$(gap)" = 1 ] || fail "the chip didn't bring the new layout"
kept chip || fail "the chip didn't keep the rewritten layout"
rewrite piped; look 2; out="$(EMERGENCE_DIR="$clone" HERDR_APP_HOME="$home" bash < "$here/install.sh" 2>&1)" || fail "a layout Herdr rewrote blocks the installer: $out"
same && [ "$(gap)" = 2 ] || fail "the installer didn't bring the new layout"
kept piped || fail "the installer didn't keep the rewritten layout"
rewrite untouched; before="$(cat "$layout")"; echo more >> "$t/src/README.md"; push "docs, with a rewritten layout"
update >/dev/null || fail "an update that leaves the layout alone failed"
[ "$(cat "$layout")" = "$before" ] && ! kept untouched || fail "an update that leaves the layout alone touched it"
# Refused for another reason: the rewritten layout is put back as it was.
echo mine >> "$clone/README.md"; echo theirs >> "$t/src/README.md"; look 3
update >/dev/null && fail "updated over a change of theirs"
[ "$(cat "$layout")" = "$before" ] && ! kept untouched || fail "the chip refused, but didn't put the layout back"
EMERGENCE_DIR="$clone" HERDR_APP_HOME="$home" bash < "$here/install.sh" >/dev/null 2>&1 && fail "installed over a change of theirs"
[ "$(cat "$layout")" = "$before" ] && ! kept untouched || fail "the installer refused, but didn't put the layout back"
git -C "$clone" checkout -q -- README.md layouts; update >/dev/null || fail "the update after putting things right failed"

# 9. It refuses, changing nothing, off main or with commits of its own, and says why on stderr.
echo more >> "$t/src/README.md"; push "next"
git -C "$clone" checkout -q -b side; out="$(update)" && fail "updated off main"
echo "$out" | grep -q 'not on main' || fail "off main: $out"
git -C "$clone" checkout -q main; git -C "$clone" commit -q --allow-empty -m mine; mine="$(git -C "$clone" rev-parse HEAD)"
out="$(update)" && fail "updated over local commits"
echo "$out" | grep -Eq '^(fatal|error): ' || fail "diverged: $out"
[ "$(git -C "$clone" rev-parse HEAD)" = "$mine" ] || fail "a refused update moved HEAD"
out="$(EMERGENCE_DIR="$clone" HERDR_APP_HOME="$home" bash < "$here/install.sh" 2>&1)" && fail "installed over a clone that can't pull"
echo "$out" | grep -q "^error: .*Move it aside" || fail "a clone that can't pull: $out"

# 10. A pull that landed before a later step failed still reloads on the retry.
git -C "$clone" reset -q --hard HEAD~1; echo y > "$t/src/mods/newmod/main.js"; push "mod change"
echo '{ oops' > "$keys"; out="$(update)" && fail "updated with a broken keys.json"
echo "$out" | grep -q "^error: .*keys.json" || fail "broken keys.json on update: $out"
rm "$keys"; : > "$t/herdr.log"; update >/dev/null || fail "retry failed"
[ "$(grep -c 'layout.switch' "$t/herdr.log")" = 2 ] || fail "the retry didn't reload the layout"

# 11. Windows/WSL copy mode & HerdrManual binary discovery.
win_user="$t/winuser"
win_home="$win_user/.config/herdr-app"
mkdir -p "$win_user/AppData/Local/HerdrManual/0.1.9/herdr-app" "$win_user/AppData/Local/HerdrManual/0.1.21/herdr-app"
for ver in 0.1.9 0.1.21; do
  printf '#!/bin/sh\necho "%s:$*" >> "%s/manual.log"\nif [ "$1" = status ]; then echo \047  "layout": "main",\047; fi\n' "$ver" "$t" > "$win_user/AppData/Local/HerdrManual/$ver/herdr-app/herdr-app.exe"
  chmod +x "$win_user/AppData/Local/HerdrManual/$ver/herdr-app/herdr-app.exe"
done
# Symlink at mods/jump and layouts/emergence.json should be cleanly converted to regular copies.
mkdir -p "$win_home/mods" "$win_home/layouts" "$win_home/themes"
ln -s "$clone/mods/jump" "$win_home/mods/jump"
ln -s "$clone/layouts/emergence.json" "$win_home/layouts/emergence.json"
echo "mine" > "$win_home/themes/emergence.json"
: > "$t/manual.log"
out="$(PATH="$t/bin_empty:/usr/bin:/bin" EMERGENCE_UPDATE=1 HERDR_COPY_MODE=1 HERDR_APP_HOME="$win_home" bash "$clone/install.sh" 2>&1)"
[ ! -L "$win_home/mods/jump" ] && [ -d "$win_home/mods/jump" ] || fail "copy mode did not replace symlink for mods/jump"
[ -f "$win_home/mods/jump/.emergence-source" ] || fail "copy mode missing .emergence-source"
[ ! -L "$win_home/layouts/emergence.json" ] && [ -f "$win_home/layouts/emergence.json" ] || fail "copy mode did not replace symlink for layout"
[ ! -e "$win_home/mods/quota/main.test.js" ] || fail "copy mode should exclude test files"
[ "$(cat "$win_home/themes/emergence.json")" = "mine" ] || fail "copy mode overwrote user's theme"
echo "$out" | grep -q 'kept .*themes/emergence.json' || fail "copy mode did not report kept theme: $out"
# Rerun is idempotent (all ok, nothing moved to replaced/).
rm -rf "$win_home/replaced"
out2="$(EMERGENCE_UPDATE=1 HERDR_COPY_MODE=1 HERDR_APP_HOME="$win_home" bash "$clone/install.sh" 2>&1)"
[ -z "$(echo "$out2" | grep -Ev '^(ok |kept    themes/emergence\.json )')" ] || fail "copy mode rerun changed something: $out2"
[ ! -e "$win_home/replaced" ] || fail "copy mode rerun moved something to replaced/"
# HerdrManual 0.1.21 (higher than 0.1.9) is auto-discovered when HERDR_APP_BIN is unset and herdr-app is not on PATH.
(
  unset EMERGENCE_UPDATE
  PATH="$t/no-herdr:/usr/bin:/bin" HERDR_COPY_MODE=1 HERDR_APP_HOME="$win_home" bash "$clone/install.sh" >/dev/null 2>&1
)
grep -q '^0\.1\.21:check ' "$t/manual.log" || fail "HerdrManual 0.1.21 not auto-discovered for check: $(cat "$t/manual.log")"
! grep -q '^0\.1\.9:' "$t/manual.log" || fail "HerdrManual 0.1.9 was chosen over 0.1.21"
grep -q '^0\.1\.21:do layout\.switch --name emergence' "$t/manual.log" || fail "HerdrManual 0.1.21 did not switch layout"

# Copy-mode Side upgrades clean up only directories marked as ours.
seed_side_keys "$win_home/keys.json"
mkdir -p "$win_home/data/side"
echo transcript > "$win_home/data/side/keep"
for mod in side side-chats; do
    mkdir "$win_home/mods/$mod"
    printf '%s\n' "$clone/mods/$mod" > "$win_home/mods/$mod/.emergence-source"
    echo old > "$win_home/mods/$mod/mod.json"
    [ "$(cat "$win_home/mods/$mod/.emergence-source")" = "$clone/mods/$mod" ] &&
        [ -f "$win_home/mods/$mod/mod.json" ] || fail "expected an owned $mod copy"
done
HERDR_COPY_MODE=1 HERDR_APP_HOME="$win_home" bash "$clone/install.sh" >/dev/null
side_mods_absent "$win_home"
side_keys_retired "$win_home/keys.json"
[ "$(cat "$win_home/data/side/keep")" = transcript ] || fail "Side data lost in copy upgrade"

mkdir "$win_home/mods/side" "$win_home/mods/side-chats"
echo mine > "$win_home/mods/side/mod.json"
printf '%s\n' "$t/other/mods/side-chats" > "$win_home/mods/side-chats/.emergence-source"
echo other > "$win_home/mods/side-chats/mod.json"
cat > "$win_home/keys.json" <<'JSON'
{
  "mod:ports": { "ctrl-j": "pane.focus" },
  "mod:side-chats": { "ctrl-j": "quota.down" }
}
JSON
HERDR_COPY_MODE=1 HERDR_APP_HOME="$win_home" bash "$clone/install.sh" >/dev/null
[ "$(cat "$win_home/mods/side/mod.json")" = mine ] || fail "an unmarked Side copy was removed"
[ "$(cat "$win_home/mods/side-chats/mod.json")" = other ] &&
    [ "$(cat "$win_home/mods/side-chats/.emergence-source")" = "$t/other/mods/side-chats" ] || fail "another clone's Side chats copy was removed"
is "$win_home/keys.json" mod:ports ctrl-j pane.focus
is "$win_home/keys.json" mod:side-chats ctrl-j -

echo "install.test.sh: ok"
