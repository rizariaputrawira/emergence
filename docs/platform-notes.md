# Emergence: platform notes

Herdr's manual is `~/.config/herdr-app/AGENTS.md`; types are `herdr.d.ts` and `gpui-kit.d.ts` (800 KB: grep it).
These are Herdr behaviours we hit that the manual gets wrong or leaves out. They're from 0.1.15, except for the list below. Each was seen live, unless it says otherwise.
These notes are from Herdr 0.1.18: that a hidden column counts as not shown; what `layout.hide` does; commands after `layout.show`; `min` in `layout()`; hiding the section that has the keyboard; an `Input`'s `focus` event in the sidebar; whether a tooltip that's showing takes new text; missed `on_hover` departures and `HoverCard`; `Popup` and `openOverlay` cards; covered windows; `viewport_size()` outside a draw; `overlay.close` on a mod's own window; toasts in `herdr-app status`; `exec`'s `timeout`; and an error in a repeating timer.

## Every harness, every feature

The Agents graph's sub-agent details and the context meter have four session readers: Claude Code, Codex, pi and omp
(`mods/agent-graph/adapters/`, `mods/status-plus/context.py`). For these surfaces, check a small task in each harness
in throwaway repos and capture the panel. Where a harness lacks a capability (pi has no background shells; Codex
records no cost), the UI should say so. See [the sub-agent reader](implementation-notes.md#the-sub-agent-reader)
for transcript formats and caveats.

Side, Usage and Quota use separate adapters; Inbox, Kanban and Jump use live Herdr status. See the
[README support table](../README.md#agent-support) for coverage, including OpenCode and Antigravity.

## Sizes and zoom

- `on_size_change` reports real px (zoom applied), not the logical px the manual says: divide by `settings().zoom`.
  `mods/blueprint/main.js:39-43` agrees; a panel at 780 px (e.g. the former Library panel) with zoom 1.1 lays out as wide.
- `PathBuilder` coordinates are zoom-scaled like element px: draw them in the same units as `.left()`/`.top()`.
  agent-graph's edges meet its cards at zoom 1.1 with no extra factor (blueprint's comment says otherwise).
- A popup is as tall as its content (mod.json `height` is a cap): give the root `viewport_size().height * share / zoom`.
- `line_height` takes a string (`"17px"`), not a number.
- `window.viewport_size()` (GPUI's global `window`) works in a command, a timer and a spawned task, and after `cx.sleep`
  and `exec`. The types only promise it in a draw. Seen on one Mac, by command in a demo Herdr.

## Layout state

- A shown panel node has no `hidden` key: test `!node.hidden`, never `node.hidden === false`.
- A collapsed or hidden column counts as not shown, and `<mod>.<command>` only reaches shown copies ("unknown command").
  A block that must always get commands (nav-keys) belongs in the `work` column, never the sidebar.
- **`layout.hide` doesn't unload anything.** An earlier check took "unknown command" from a hidden section to mean it
  was unloaded, which was wrong. A test section started once and lived through six hide-and-shows, each about 1.2 s
  long. Longer ones weren't tested. But the manual says that a copy "stays alive while its block is in the layout,
  shown or not", timers included. It isn't drawn while hidden, and what it last shared stays as it was.
- After `layout.show`, the sidebar's commands worked on the first try both times: 49 and 34 ms after the show began
  (each call took about 16 ms of that). Commands sent in the same tick as the show weren't measured.
- `layout()` includes a node's `min`, if it has one. Whether Herdr ever refuses a resize because of a `min` that `layout()` doesn't
  show isn't known. The Inbox allows for it.
- Panel copies and windows don't pick up file edits: restart them with `layout.switch` main → emergence.

## Windows

- An invisible window (`frame: "none"`, empty view) still takes every press, and a press drags it. A kept
  window stays where it was dropped (`windows.json` `places`) across restarts and layouts. nav-keys' 1 px
  window once ended up over the panel column and ate all its clicks, scrolls and hovers.
  Host resident mods in a 0 px layout block instead.
- `herdr-app do overlay.close --id <key>` doesn't close a window, nor the worktree dialog; `overlay.close`
  with no id closes the top dialog. The mod's own `closeOverlay(props().overlay)` closes a window and
  un-keeps it for that layout.
- In 0.1.18, `overlay.close` (with or without an ID) said "ok", but a mod's own window stayed open. The mod has to close
  it, with `closeOverlay(id)` and the ID that `openOverlay` returned. Tried on one window (`confirm-safe`), on one Mac,
  by command in a demo Herdr.
- `openOverlay` with an open window's `key` replaces it in place, with the new spec's size, and the mod starts over
  (`init` again, state lost), so it can't resize a window.
- Herdr never resizes a window. One without `width`/`height` is as big as its root, re-measured every frame: a never
  placed one recenters as it grows, one at `at` or dropped somewhere grows right and down. pr-review resizes itself
  that way (`openOverlay` with a centred `at`, root `w`/`h` from state); while an edge is held, a 4000px transparent
  padding (`frame: "none"`) keeps the pointer on the window, since `on_mouse_move` only fires while hovered.
- A keyed window opens where it was last dropped (`windows.json` `places`), ignoring `at`. To open centred every
  time, leave `key` out, keep the id `openOverlay` returns, and `closeOverlay(id)` it before opening the next.
- An error thrown in a window's `init` shows nowhere (not in `herdr-app status` errors); the window is just an empty
  border. `herdr`'s `window()` has no `viewport_size`: that's the gpui global `window`, so don't import `window`
  from `herdr` unaliased.

## Keyboard in a layout block

- `"focusable": true` works both ways: `pane.go left` from the terminal gives the sidebar block `"focus"`, and
  `pane.go right` gives the keyboard back (tested 2026-11-13).
- But `pane.go` only releases a keyboard it gave. After the mod's own `handle.focus()` (from a command, a key), `pane.go`
  from the mod or the CLI leaves `is_focused()` true. `pane.focus {pane | terminal}` always takes it back.
- Hiding the section that has the keyboard gives it to the terminal. It was seen in pictures, in the real layout (with
  Spaces) and in a test one: the terminal's cursor went from hollow to solid. Releasing the keyboard first isn't needed.
  Releasing then hiding, and hiding then releasing, both worked in the same tick.
- `focused()` keeps reporting the terminal while a mod holds the keyboard: it's the pane to go back to.
- No blur or focus-change event: a mod that draws its focus re-checks `is_focused()` on a timer to clear it.
- When a dialog or popup closes, Herdr gives the keyboard back to a mod only if `pane.go` gave it; after the mod's own
  `handle.focus()` it goes to the terminal. A mod can't see overlays (`window.has_active_dialog()` throws: no
  ShellRoot); `herdr-app status` lists them by mod name, windows included. Hence `emergence.over` (RECIPE, Focus rule).
  `status` lists open toasts under `overlays` too (seen in 0.1.18, on one Mac, by command in a demo Herdr).
- A handle doesn't report a focused child: with the keyboard in an `Input` inside the tracked element, `is_focused()`
  is false, and that `InputState`'s `focus` / `blur` events didn't fire in a layout panel (e.g. the former Library). Its `focus`
  event wasn't seen in the sidebar either.
- `exec(cmd, args, {cwd, on})`: `args` is an array.
- `herdr-app check` misses a missing import (`shared is not defined`): it throws at render time, once data arrives.

## Runtime

- `fs/promises` has no `appendFile` (calling it throws inside the handler). `readTextFile` of a missing file
  resolves `null`, and `JSON.parse(null)` is `null`.
- `props()` is `null` under `herdr-app check`. A View method named `close` collides with the lifecycle
  `async close(cx)`: use another name (`dismiss`).
- `InputState.set_value` doesn't fire `change`.
- `exec`'s `timeout` stops the program: a 5 s limit did in both of two tries. The manual only says that `exec` rejects.
  Seen on one Mac, by command in a demo Herdr. It hasn't been tried on another machine.
- A repeating timer (`cx.timer.every`) keeps going after one of its calls throws. Herdr logged the error with its file
  and line, but `herdr-app status` didn't list it. Seen in two tries, with one error in each, on one Mac, by command in
  a demo Herdr.
- `.tooltip()` on tiny cells (an 11 px heatmap square) never showed for the person; an `on_hover` that sets state
  and a readout line under the chart works every time (the Usage panel does this throughout). It isn't known whether
  a tooltip that's already showing takes new text.
- Don't rely on `on_hover` reporting every departure: on two occasions in real Herdr, it reported one fewer than arrivals. The cause isn't known. Pointing did open an early version of the Git card. It isn't known
  whether `HoverCard` works.
- A `Popup` in a scrolling list can open beside its row, over the terminal, and isn't cut off. With a 1 px trigger at the
  row's top, it's level with the row; a full-height trigger worked too. It starts at the row's edge, so the Git card
  leaves 24 px to clear the sidebar ([why not 16](implementation-notes.md#the-git-card)). Near the bottom of the window,
  it moves up to stay inside, and it updates while it's open. Seen with a card opened by a command. A card made with
  `openOverlay` also worked and left the keyboard in its section, but it needs the row's place on screen.
- `run("<mod>.<command>")` reaches another mod's `nextCommand()` (ports → `tabs-plus.graph`, agent-graph → `tabs-plus.prs`),
  focusable or not.
- `render()` is interrupted after about 100 ms ("This view could not be re-rendered; interrupted"); work inside
  `cx.spawn` isn't. Do heavy sums in a task, keep the result keyed on its inputs, and `cx.notify()` when it lands
  (Usage's `memo`).
- Claude Code's folder-trust prompt swallows a first prompt given on the command line: an orchestrator that starts
  helpers in a folder Claude Code hasn't seen (`hc run -- claude "task"` in a new worktree) finds them waiting at the
  prompt with no task. Trust the folder first, or send the task with `hc send` once the agent is idle.
- Every mod shares one engine of about 250 MB, and reloading leaks. A layout switch (our only reload) starts new
  copies of the shown mods and never closes the old ones: their `close()` never runs and they're never freed (Herdr
  0.1.20). Measured per switch: Excalidraw with a 350 KB drawing open, about 11 MB; Usage with a real cache, about
  2 MB; the rest, about 0.2 MB. Mods on a hidden stack tab aren't started, so they cost nothing. After a couple of
  dozen reloads, allocations fail: the engine throws `InternalError: out of memory`, or a bare `null` when it can't
  make even that (a `JSON.parse` of 3 MB threw it once). Every mod then shows "This view could not be re-rendered"
  with `Null"null"` at once, and only a restart frees it. A mod can't replace that banner: with memory full, a
  `try/catch` around a view's whole `render()` caught nothing, because the failure is in Herdr's code around the call.

## Verifying UI

- Never synthesize OS mouse or keyboard events: Herdr usually isn't frontmost and they land in another app.
- Drive the real handlers through a temporary `nextCommand()` loop (`herdr-app do <mod>.<cmd>`), check with
  `herdr-app shot` and `herdr-app status`, then delete the loop before committing. Right after a `layout.switch`,
  commands can land in a copy that isn't the shown one; a temporary default in `init` (a tab, a range) plus
  one `layout.switch` is the reliable way to screenshot a particular view.
- Where the keyboard is, from a `herdr-app shot`: the focused pane's border is `accent` (and its cursor solid) only
  while a terminal has it; with a mod holding it the border is `border` grey and the cursor hollow. Spaces and the
  Inbox draw an accent ring. Sampling those pixels makes a focus check a script can run after each `herdr-app do`.
  `herdr-app do overlay.close` closes the top dialog or popup as Esc does (the mod's `close()` runs).
- A window that's covered isn't drawn. Take a picture of it (`herdr-app shot`) to make it draw.
- To learn whether pointer events arrive at all, log from the handlers into memory and flush it with
  `fs.writeFile` under `~/.config/herdr-app/data/`, then ask the person to click.
- A synthetic agent for a test: a terminal that prints `\033]7501;state=<working|blocked|done|idle>:app=<claude|codex|pi|…>\033\\`
  (and an OSC 0 title) and then sleeps shows up in `agents()` with that program's icon. `done` needs a
  `working` report first and must land while another tab is in front, else it reads as idle. Start it with
  `tab.new {folder, argv}`, label it `herdr-mods-test=1`, close the tab after.
