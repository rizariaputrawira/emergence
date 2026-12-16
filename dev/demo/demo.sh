#!/usr/bin/env bash
# The README's screenshots: a second Herdr with its own herdr-core, home and made-up projects, beside yours.
#   dev/demo/demo.sh up      build the demo from this checkout's last commit, and open its window
#   dev/demo/demo.sh shoot   take every screenshot into <demo>/shots
#   dev/demo/demo.sh check   try the sidebar and window settings, and the keys that skip a section that's off
#   dev/demo/demo.sh down    close the window, stop the demo's core, delete the demo
#   dev/demo/demo.sh do <command> [args…] | shot <path.png> | status    herdr-app do/shot/status, inside the demo
#   dev/demo/demo.sh hc <args…>    hc, inside the demo (its own HC_SESSION)
#   dev/demo/demo.sh drive '<steps>'    the demo driver's steps (driver/main.js), e.g. '[["shared","demo.view","list"]]'; all five exit 1 if the demo isn't up
# Separate by the hc manual's rule for tests (its own HC_SESSION and scratch XDG paths) plus its own HOME and
# HERDR_APP_HOME. Every hc and herdr-app command goes through safe(), which refuses unless the core that answers isn't
# the one your own hc reaches. Your Herdr's windows are never touched: only processes holding the demo's files are closed.
set -uo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd -P)"
D=/private/tmp/emdemo
H="$D/home/.config/herdr-app"
C="$D/home/code/emergence"
bin="$(readlink -f "$(command -v herdr-app)")"
hcdir="$(dirname "$(command -v hc)")"

demo() {
  env -i HOME="$D/home" USER=demo LOGNAME=demo SHELL=/bin/zsh TERM=xterm-256color LANG=en_GB.UTF-8 TMPDIR="$D/run" \
    PATH="$D/bin:$hcdir:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" HC_SESSION=emdemo XDG_CONFIG_HOME="$D/config" \
    XDG_STATE_HOME="$D/state" XDG_DATA_HOME="$D/data" XDG_CACHE_HOME="$D/cache" HERDR_APP_HOME="$H" DO_NOT_TRACK=1 HERDR_TELEMETRY=0 "$@"
}
core() { python3 -c "import json,sys; print(json.load(sys.stdin)['core']['id'])" 2>/dev/null; }
safe() {
  local mine theirs
  mine="$(hc server status 2>/dev/null | core)"; theirs="$(demo hc server status 2>/dev/null | core)"
  [ -n "$mine" ] && [ -n "$theirs" ] && [ "$mine" != "$theirs" ] || { echo "demo: refused, that isn't the demo's own core" >&2; return 9; }
  demo "$@"
}
h() { safe herdr-app do "$@" >/dev/null; }
# Wait that long for something to load or be drawn. Herdr doesn't draw a covered window, so a panel would only start
# loading when its picture is taken. Any picture makes it draw, so take one about twice a second; a failed one is
# harmless (its error shows). The pause leaves room for the time a picture takes.
nap() { # nap <seconds>
  local end pause
  end="$(python3 -c 'import sys,time; print(time.time() + float(sys.argv[1]))' "$1")"
  while pause="$(python3 -c 'import sys,time; left = float(sys.argv[1]) - time.time(); print(min(left, 0.3)); sys.exit(left <= 0)' "$end")"; do
    safe herdr-app shot "$D/nap.png" >/dev/null
    sleep "$pause"
  done
}
place() { python3 -c "import json,sys; print(json.load(open('$D/places.json'))[sys.argv[1]])" "$1"; }
space() { safe herdr-app ls | python3 -c "import json,sys; print(next(s['id'] for s in json.load(sys.stdin)['spaces'] if s['name']==sys.argv[1]))" "$1"; }
term() { safe hc ls --json | python3 -c "
import json,sys
d=json.load(sys.stdin); d=d if isinstance(d,list) else d.get('terminals',[])
print(next(t['address'] for t in d if (t.get('cwd') or '').endswith(sys.argv[1]) and not str(t.get('name') or '').startswith('side')))" "$1"; }
drive() { python3 -c 'import json,sys; json.loads(sys.argv[1]); open(sys.argv[2],"w").write(sys.argv[1])' "$1" "$H/data/demo.json" && h demo-driver.go; }
windows() { local p; for p in $(pgrep -f "$bin" || true); do lsof -p "$p" 2>/dev/null | grep -q "$D/" && echo "$p"; done; return 0; }
agent() { # agent <space> <place> <app> <state> <title> <screen> [session] (DEMO_PORT: a web server for it)
  local name=$1 at=$2; shift 2
  h space.new --name "$name" --folder "$(place "$at")" --focus false --argv "$(python3 -c 'import json,sys; print(json.dumps([a for a in sys.argv[1:] if a]))' \
    /usr/bin/env "DEMO_PORT=${DEMO_PORT:-}" "$D/bin/demo-agent" "$1" "$2" "$3" "$D/screens/$4" "${5:-}")"
  sleep 1
}

up() {
  [ ! -e "$D" ] || { echo "demo: $D is there already (demo.sh down removes it)" >&2; exit 2; }
  mkdir -m 700 "$D" && mkdir -p "$D"/{home/code,bin,run,config,state,data,cache,origins}
  git clone -q --no-hardlinks "$here" "$C" && safe bash "$C/install.sh" >/dev/null 2>&1 || true
  [ -L "$H/layouts/emergence.json" ] || { echo "demo: the install failed" >&2; exit 1; }
  python3 "$here/dev/demo/patch.py" "$C" "$H" || exit 1
  cp -R "$here/dev/demo/driver" "$C/mods/demo-driver" && ln -s "$C/mods/demo-driver" "$H/mods/demo-driver"
  safe python3 "$here/dev/demo/world.py" "$D" > "$D/places.json" || exit 1
  mkdir -p "$H/data/excalidraw"
  for f in product-search tax-rounding rate-limits; do # older first, so the drawings window has a few by date
    safe python3 "$C/skills/herdr-excalidraw/dot2excalidraw.py" "$D/$f.dot" -o "$H/data/excalidraw/$f.excalidraw" >/dev/null
  done
  safe python3 "$C/skills/herdr-excalidraw/dot2excalidraw.py" "$D/checkout.dot" -o "$H/data/excalidraw/checkout.excalidraw" --open >/dev/null
  echo '{"frame.welcomed": "finished", "welcome.shown": true, "workspace.panels": ["files"]}' > "$H/shared.json" # no welcome over every picture
  echo '{"zoom": 1.2, "appearance": "dark"}' > "$H/settings.json"
  cp "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/update-notes.json" "$H/" 2>/dev/null || true # which version's notes were seen: no "Updated to" note
  echo '{"state": "windowed", "bounds": [60.0, 50.0, 1600.0, 1000.0]}' > "$H/window.json"
  (demo nohup "$bin" > "$D/app.log" 2>&1 &)
  sleep 9; h layout.switch --name emergence; sleep 5; h app.theme --name emergence; sleep 1
  agent acme-shop shop omp idle "Plan product search" plan
  DEMO_PORT=5173 agent checkout checkout claude working "Checkout flow redesign" checkout "$(place session)"
  agent tax-rounding tax codex done "Fix tax rounding" tax "$(place codex)"
  agent payments-api limits claude blocked "Add rate limits" limits
  agent docs-site docs opencode idle "Rewrite the quick start" docs
  nap 16; h space.select --id "$(space checkout)"; nap 3
  safe herdr-app status | python3 -c "import json,sys; d=json.load(sys.stdin); print('demo: up,', d['layout'], 'errors', d['errors'], 'overlays', d['overlays'])"
}

shot() { safe herdr-app shot "$D/shots/$1.png" >/dev/null; }
shots() { shot "$1"; sleep 1.5; shot "$1"; sleep 1.5; shot "$1"; } # the last shot shows what the first asked to draw
panel() { h layout.show --id panel; h layout.resize --id panel --px "$2"; h layout.select --stack panel-body --child "$1"; nap "${3:-5}"; }
details() { # details <tab>: the sub-agent's dialog
  drive "[[\"open\",{\"mod\":\"agent-graph\",\"kind\":\"window\",\"key\":\"agent-details\",\"width\":1000,\"height\":0.9,\"props\":{\"detail\":{\"session\":\"$(place session)\",\"harness\":\"claude\",\"top\":\"$(place checkout)\",\"id\":\"demoaddr02\"},\"owner\":\"$(term acme-shop-checkout)\",\"ownerName\":\"Checkout flow redesign\",\"name\":\"Add address validation\",\"sub\":null,\"panel\":false,\"tab\":\"$1\"}}]]"
  nap 5; shot "details-$1"; drive '[["close"]]'; sleep 1.5
}
shoot() {
  local v
  mkdir -p "$D/shots"
  safe python3 "$here/dev/demo/subagents.py" "$(place session)" "$(place checkout | tr '/.' '--')" "$(place checkout)" >/dev/null # its times are from now
  h space.select --id "$(space checkout)"; h layout.hide --id panel; nap 4; shot window
  panel graph 800 12; shot agents
  drive '[["shared","demo.view","list"]]'; nap 5; shot agents-list; drive '[["shared","demo.view","graph"]]'; sleep 1
  h layout.hide --id panel; sleep 1
  for v in overview files; do details "$v"; done
  drive '[["shared","demo.step",true]]'; sleep 0.5; details steps; drive '[["shared","demo.step",null]]'
  for v in "" "needs you"; do
    drive "[[\"shared\",\"demo.jump\",\"$v\"]]"; sleep 0.5; h mod.open --name jump; nap 3; shot "jump${v:+-needs-you}"; h mod.open --name jump; sleep 1
  done
  # The drawings window, once its pictures are drawn (it draws them after a scan), then Jump's c: and d:. A window the
  # demo's Herdr updates behind other windows isn't painted until something else draws, so each is shot three times.
  h mod.open --name excalidraw; nap 25; shots drawings; h mod.open --name excalidraw; sleep 1
  for v in "c: " "d: retry"; do
    drive "[[\"shared\",\"demo.jump\",\"$v\"]]"; sleep 0.5; h mod.open --name jump; nap 8; shots "jump-${v%%:*}"; h mod.open --name jump; sleep 1
  done
  drive '[["shared","demo.jump",null]]'
  h mod.open --name emergence-settings; nap 2.5; shot settings; h mod.open --name emergence-settings; sleep 1
  h layout.switch --name main; sleep 1.5; h layout.switch --name emergence; nap 6 # so the cursor starts on the checkout worktree
  for v in cpu mem disk; do
    drive "[[\"open\",{\"mod\":\"status-plus\",\"kind\":\"window\",\"key\":\"status-popup\",\"width\":560,\"height\":640,\"props\":{\"popup\":true,\"tab\":\"$v\"}}]]"
    nap 12; shot "system-$v"; drive '[["close"]]'; sleep 1.5
  done
  h status-plus.context; nap 3; shot context; h overlay.close; sleep 1.5 # the checkout agent's context popup
  h spaces-plus.focus; sleep 1.5; shot sidebar-open; h pane.focus --terminal "$(term acme-shop-checkout)"; sleep 1
  h tabs-plus.hide; nap 2.5; shot sidebar-hidden; h tabs-plus.show; nap 2
  h pane.focus --terminal "$(term acme-shop-checkout)"
  safe python3 -B "$C/mods/side/host.py" send side-1 "$H/data/side/slots" "$(python3 -c 'import json,sys; print(json.dumps({"argv": sys.argv[2:], "cwd": sys.argv[1], "intro": ""}))' "$(place checkout)" "$D/bin/demo-agent" claude idle "Side chat" "$D/screens/side")"
  drive "[[\"shared\",\"side.tabs\",{\"side-1\":{\"harness\":\"claude\",\"label\":\"Claude Code · acme-shop-checkout\",\"from\":\"feat/checkout\",\"agent\":\"$(term acme-shop-checkout)\",\"at\":$(date +%s)000}}]]"
  nap 3; panel side 640 1; h layout.select --stack side-slots --child side-1; h layout.show --id side-slots; h pane.focus --terminal side-1; nap 15; shot side
  h pane.focus --terminal "$(term acme-shop-checkout)"; safe python3 -B "$C/mods/side/host.py" stop side-1 "$H/data/side/slots"; sleep 3
  h app.zoom_reset; sleep 1 # these hold more: at 100%
  for v in overview compare output harnesses skills rhythm; do drive "[[\"shared\",\"demo.usage\",\"$v\"]]"; panel usage 1020; shot "usage-$v"; done
  drive '[["shared","demo.usage",null]]'
  panel excalidraw 1020 6; shots excalidraw
  drive "[[\"shared\",\"pr-review.open\",{\"repo\":\"$(place checkout)\",\"machine\":null,\"number\":42,\"at\":$(date +%s)000}]]"; panel prs 1100 10; shot prs
  drive "[[\"shared\",\"git.tab\",{\"tab\":\"log\",\"at\":$(date +%s)000}]]"; panel prs 1100 10; shot git-log
  h layout.hide --id panel; h app.zoom_in; h app.zoom_in; sleep 1
  safe herdr-app status | python3 -c "import json,sys; d=json.load(sys.stdin); print('demo: shot, errors', d['errors'], 'overlays', d['overlays'])"
}

fails=0
is() { if [ "$2" = "$3" ]; then echo "ok    $1: $2"; else echo "FAIL  $1: $2, not $3"; fails=1; fi; }
val() { python3 -c "import json,sys; print(json.load(open('$H/shared.json')).get(sys.argv[1]))" "$1"; }
calls() { grep -c iTCP "$D/lsof.log" 2>/dev/null || true; }
check() {
  local was
  h space.select --id "$(space checkout)"; sleep 1; h spaces-plus.focus; sleep 1.5; is "the keyboard starts in" "$(val sidebar.keys)" spaces
  drive '[["shared","sidebar.off",{"inbox":true}]]'; sleep 2.5
  h inbox.focus; sleep 1.5; is "Inbox off, ctrl-j from Spaces" "$(val sidebar.keys)" ports
  h inbox.focus; sleep 1.5; is "Inbox off, ctrl-k from Ports" "$(val sidebar.keys)" spaces
  h space.select --id "$(space checkout)"; sleep 1; h tabs-plus.attention; sleep 2.5
  is "Inbox off, cmd-shift-i" "$(safe herdr-app status | python3 -c "import json,sys; print(json.load(sys.stdin)['agent'])")" "$(term payments-api-rate-limit)"
  drive '[["shared","sidebar.off",{}]]'; sleep 2; was="$(calls)"; sleep 12; is "Ports on: it looks" "$([ "$(calls)" -gt "$was" ] && echo yes || echo no)" yes
  drive '[["shared","sidebar.off",{"ports":true}]]'; sleep 2; was="$(calls)"; sleep 12; is "Ports off: looks in 12 s" "$(($(calls) - was))" 0
  is "Ports off: rows" "$(val ports.rows)" "[]"
  drive '[["shared","sidebar.off",{}]]'; sleep 4; is "Ports on again: rows" "$(val ports.rows | grep -o ':5173')" ":5173"
  h space.select --id "$(space checkout)"
  return "$fails"
}

down() {
  [ -d "$D" ] || { echo "demo: nothing to remove"; return 0; }
  local p
  for p in $(windows | sort -rn); do kill "$p"; done
  sleep 2; safe hc server stop >/dev/null 2>&1 && sleep 2
  pkill -f "$D/bin/demo-agent" || true; pkill -f "http.server 5173 --bind 127.0.0.1" || true; sleep 1
  rm -rf "$D" && echo "demo: removed"
}

pass() { # pass <do|shot|status|hc|drive> [args…]: one command inside the demo, through safe()
  [ -d "$D" ] || { echo "demo: it isn't up (demo.sh up first)" >&2; exit 1; }
  local sub=$1; shift
  if [ "$sub" = hc ]; then safe hc "$@"; elif [ "$sub" = drive ]; then drive "$1"; else safe herdr-app "$sub" "$@"; fi
}

case "${1:-}" in
  up|shoot|check|down) "$1" ;;
  do|shot|status|hc|drive) pass "$@" ;;
  *) echo "usage: dev/demo/demo.sh up|shoot|check|down|do <cmd…>|shot <path.png>|status|hc <args…>|drive <steps>" >&2; exit 2 ;;
esac
