#!/usr/bin/env bash
# The README's pictures, cut from demo.sh's screenshots (3200 x 2000): dev/demo/images.sh <shots> <out>. Needs ImageMagick.
set -euo pipefail
in="$1"; out="$2"; mkdir -p "$out"
cut() { magick "$in/$1.png" -crop "$2" +repage -resize "${4:-1600}x" -strip -define png:compression-level=9 "$out/$3.png"; }
# In the window, at 120%: 2.4 px each. Dialogs are centred, and cut 10 px inside their edge (the terminal shows at it).
cut agents 1920x1010+1261+560 agents
cut agents-list 1920x1180+1261+120 agents-list
# The right end of the status bar, from the model's name to "commands", with the checkout agent focused.
cut window 1360x52+1840+1942 status-context 1360
cut details-overview 2380x1240+410+140 subagent-overview
cut details-steps 2380x1240+410+140 subagent-steps
cut details-files 2380x1240+410+140 subagent-files
# Jump's dialog sat at 545,307 (2026-12-09); before that at 600,316. c: and d: keep the rows and the preview's top.
cut jump 2094x1371+555+317 jump
cut jump-needs-you 2094x620+555+317 jump-needs-you # the box, the two rows and the preview's lines
cut jump-c 2094x830+555+317 jump-commits
cut jump-d 2094x740+555+317 jump-drawings
cut drawings 1609x1513+798+246 drawings 1100
cut settings 1324x1420+938+291 settings 900
cut side 3200x1500+0+0 side 2000
for v in cpu mem disk; do cut "system-$v" 1324x1516+938+243 "system-$v" 900; done
cut context 1324x657+938+672 context 900
# At 100%: 2 px each.
for v in overview compare output harnesses skills rhythm; do cut "usage-$v" 2040x1826+1144+100 "usage-$v" 1400; done
cut excalidraw 2040x1786+1144+100 excalidraw # above the "Updated to" note
cut prs 2664x1700+536+84 prs 2000
# The Git log's panel alone, down to its last commit (the rest of the panel is empty).
cut git-log 2186x790+990+112 git-log 2000
# The sidebar open, then the left part of the window with it hidden. The hidden one's right edge fades to black over
# 300 px, so no word looks cut off by mistake.
magick \( "$in/sidebar-open.png" -crop 643x2000+0+0 +repage \) \( -size 70x2000 xc:black \) \
  \( "$in/sidebar-hidden.png" -crop 1120x2000+0+0 +repage \
     \( -size 300x2000 -define gradient:direction=east gradient:none-black \) -gravity east -composite \) \
  -gravity northwest -background black +append -resize 1300x -depth 8 -strip -define png:compression-level=9 "$out/sidebar.png"
# git-card.png isn't made here, because the demo can't hover. It's a screenshot of the card in the demo at 120%, cut to
# 1700x545+0+110, with the same 300 px fade on its right edge, then resized to 1300 wide.
# overview.png's Jump and Draw tiles: dev/demo/overview-tiles.py (the shot of Jump, then excalidraw.png made above).
