# Emergence: implementation notes

Details of how parts of [`RECIPE.md`](../RECIPE.md) are built, kept here because herdr.dev's gallery skips a recipe
over 64 KB. The recipe says what each part does; some details of what it shows, runs and reads are only here.

## Showing and hiding the sidebar

- **Hiding doesn't unload anything.** A first check took a hidden section's "unknown command" to mean that it was
  unloaded. It isn't ([platform notes](platform-notes.md#layout-state)): the same copy comes back with its state, its
  timers run, and nothing starts again. So a section can't use `init` to notice a show. It looks when it's drawn.
- **A show leaves a message.** A hidden section hears no commands, so `tabs-plus` writes shared values before its first
  `layout.show`: `sidebar.shown` (the time), then `emergence.opened` (`{id, at}`, as for the panels), if a section is
  to take the keyboard. The section reads them when it's drawn (`shared/keyboard-lib.js` `decide`). It takes the
  keyboard 50 ms later if the message is under 3 s old and none of our dialogs is open by then. Without that check, the sidebar toggle took the keyboard from the shortcuts list.
- **`sidebar.shown` makes a list forget what it missed.** A list isn't drawn while it's hidden, so it misses dialogs
  that open and close. When it was drawn again, an old change could look new, and it could take the keyboard back for
  no reason. On its first draw after a new `sidebar.shown`, it starts again from what's true now. It keeps only which
  `opened` it has already used, so one written with this show still counts. Panels ignore `sidebar.shown`. It's written
  on every show, never on a hide.
- **A dialog left open by a crash.** If Herdr stops with a dialog up, `emergence.over` stays open, and no section
  would take the keyboard when shown until another of our dialogs had closed. A restart or layout switch closes our dialogs, so `tabs-plus` closes the
  signal as it starts, as "moved on", so nothing takes the keyboard back.
- **Hiding never runs `pane.focus`.** You may be typing in a panel, and Herdr already gives a hidden section's keyboard
  to the terminal. A hidden list can't clear its own cursor, so `tabs-plus` clears both. Otherwise the Agents graph would keep ringing their rows.
- **The 250 ms checks don't keep asking for redraws while hidden.** A section's 250 ms check asks for a redraw when its
  ring is out of date. Only a draw brings it up to date, so a hidden section would have kept asking. `sidebarHidden`
  stops that. A layout with no sidebar counts as showing. A side panel's check is the holder's (given `handle` and `cx`),
  and it stops the same way while its `shown()` is false.
- **The agent order.** The Inbox sets the ⌘] / ⌘[ order when it's drawn. While it's hidden, `tabs-plus` sets it, once
  for the same agents. It forgets that order when the sidebar is shown, as the Inbox may set another before the next hide.
- **Under 200 px.** Someone's saved width can still be an old 48 or 20 px, and the sidebar's edge can be dragged in. Either
  way, `tabs-plus` hides it, but only once for each time it gets that narrow: `layout()` can lag, so asking on every
  draw would repeat the hide. A width under 200 is never saved, or used if it was saved before.
- **The top row and footer.** The old narrow sizes hid both. A sidebar saved like that, then dragged wide, opened without
  them, and the Mac's window buttons could cover Spaces' heading. Now each is shown if it's hidden in an open sidebar.
  One flag for both wasn't enough. If the footer was hidden before `layout()` had the top row back, the footer's show was never sent. Each is tracked by itself.
- **Why `sidebar.folds` and never `sidebar.folded`.** `sidebar.folded` was the old choice of rail or dots. It can still
  be in people's saved values as text, so nothing reads, writes or clears it. `fold.js` counts only `true` in a plain
  object as a fold, so any other saved value folds nothing.
- **Full size and the 500 ms rule.** The Git panel's button sends `tabs-plus.wide`; full size is `tabs-plus`'s.
  `layout()` lags a little behind `run()`, so a quick second press saw the sidebar from before the first (keeping a
  record of its own show took a later show of yours for it). A press within 500 ms of the last one that counted does
  nothing, any other goes by `layout()`. An ignored press doesn't start the 500 ms again, nor does a clock set back
  block the next press. Going back shows the sidebar only if full size hid it
  and it's still hidden. Showing it yourself ends full size, so if you then hide it, it stays hidden.
- **Showing the sidebar ends full size.** Together they'd leave the terminal no width, and the tab bar's "needs you"
  button shows the sidebar. The way back (the panel's old width, and whether full size hid the sidebar) is on the
  `tabs-plus` view, never saved, so a `tabs-plus` reload ends full size (the width stays until the sidebar is shown).
  `showSidebar` writes `sidebar.shown`, then clears the way back and sets `tabs-plus.wide` (the button's icon) to false.
  If PRs is showing, it then asks for PRs' usual width. All of that comes before anything is shown, as going back already
  resizes before it shows the sidebar. That width is worked out with the sidebar still hidden. In a narrow window it
  can be too wide beside the sidebar, so the terminal can be short of width until the panel's check for being too wide
  brings it in. `tabs-plus.show` ends full size without a resize. `tabs-plus` never reads `tabs-plus.wide` back:
  `shared()` can be behind just after a press. A longer version waited for `layout()` to show the sidebar before it
  resized the panel. It was dropped because it left the terminal no width from when the sidebar landed until the
  resize did (worked out, not seen live), and had to keep state.

## Sidebar sizes and folds

The Inbox sizes all four sections (`fitSpaces`, with the sums in `lib.js` `splitColumn`), even when it's folded or
switched off. The others share the height they want and the height they were last drawn at.

- **Telling a drag from our own resize.** Herdr reports no drags. For each section, the Inbox keeps the size it last
  asked for, the one asked for just before it, if that hadn't landed (asking for the same size again replaces it), and
  the size it asked from (`sent`, `dragsOf`). Its first look accepts the sizes it finds. After that, a size more than a
  pixel from those two counts as a drag, and is saved in shared `sidebar.sized`. `sent` is kept while the sidebar is
  hidden, so a resize that lands then isn't taken for a drag.
- **The turn.** That isn't enough when a section folds. One click resizes several sections, some in steps, because a
  section shares its new height a draw after the click. More resizes can be on their way than `sent` remembers, and
  nothing tells a late one from a drag. So when the folds change, a turn starts, and no section's size is saved until
  it's over. A real drag during a turn is put back: that's the cost.
- **When a turn ends.** It lasts until 1 s (`LANDS_MS`) after the last new size was asked for. Asking for the same size
  again doesn't make it longer (an open section does that on every draw until the resize lands). It ends only at the end
  of a look that fits the column, never just because a timer ran. Resizes also land when there are no looks, with the
  sidebar hidden or the window covered, and the next look must not save them. Ending when the sizes looked at rest was
  wrong: folds changed back before a resize landed could look at rest. If the sidebar was then hidden, and shown over a
  second later, that resize was saved as a drag. Nothing else may draw as a turn runs out, so the Inbox books one look
  to end it, never two at once. A clock set back still ends it. In a demo Herdr, with the window being drawn, the
  slowest of 102 resizes, in two runs, took 37 ms. A resize asked for just before the window is covered hasn't been measured.
- **Heights that wait.** A folded section's dragged height isn't used or changed until the section opens. Ports'
  also waits while the Inbox is folded: with Ports dragged, a folded Inbox used to keep more than its heading. Now its
  space goes to Ports if Ports is open. When both are folded, the Inbox keeps the spare room. A switched-off Inbox's
  fold doesn't count.
- **`min`.** Herdr may refuse to make a section smaller than its block's `min`, and someone's own layout can have a
  higher one than ours. For a folded section, the Inbox asks for its heading's height (Ports': and Working's) or that
  `min`, whichever is more. `min` counts only if it's a number. Our
  layout's `min` for Spaces is 31, its heading's height.
- **A pixel off.** At some zooms, no whole size gives the Inbox exactly what it needs. Ports kept moving between the two
  sizes either side, which made the sidebar flicker. An open section isn't sent a size one pixel from the one it has
  (`resizeTo`), except to reach zero or give Ports its first full row. Folded sections are exact, except a folded Inbox.
  It takes what's left over. When the column is too short for a folded Side chats (how short depends on the other sections, such as a Ports
  that's been dragged taller), Side chats gets a measured size, so it can still flicker by a pixel.
- **A known limit.** If an open section starts a pixel off (after a restart, for example), dragging it slowly further
  off can make it jump back 2 px. Ports filling spare room can also jump from rest, and more than once if it's dragged
  back and forth. If the resize that moves it back lands after the pointer has moved on, the wrong size can be saved.
  How far off it is depends on how far the pointer moved, so there's no fixed limit. A late resize can also save a
  wrong size after a drag past a section's limit and back, or one that continues as a turn ends. With no drag, it can
  happen if wants change twice before the first resize lands. (All seen in a model of Herdr, not the real app.)
- **A folded section is only asked once.** A resize might still be refused, say by a `min` that `layout()` doesn't show
  (it isn't known whether Herdr does that). Asking on every draw could then redraw forever. So the same ask isn't repeated while the size asked for, the size now, the `min`
  and the column's height all stay the same. The exception is a resize that has landed: if the section has moved since,
  it's asked for again. Before that, a folded section dragged to the same place twice stayed there.
- **A folded section can still have the keyboard.** Folding one gives the keyboard back, but a saved fold can start to
  count later, as Ports' does when its error clears. The row keys then acted on rows you couldn't see. Now the first one only opens it, and any new key that acts on rows
  must do the same (`KEYS` in `mods/sidebar-setup.js`).

## The Spaces filter

In Spaces' list, ← asks to delete a worktree and → asks to archive it. In the filter box, the same keys move through
the text. If a key meant for the box reaches the list, it can open a delete dialog.

- **Nothing can say which of the two has the keyboard.** A focus handle doesn't report a text box inside its element,
  the box's `focus` event wasn't seen in the sidebar, and there's no event when the keyboard leaves
  ([platform notes](platform-notes.md#keyboard-in-a-layout-block)).
- **Tracking it went wrong each time.** At first, Spaces could take the keyboard back for its list while the box was
  open. Then the box was given it back, after any sign that the box had it. But between the click on Filter and the
  box getting the keyboard, the list still acted on keys. Next, the list did nothing until the box had the keyboard,
  for up to 1 s, and held keys were ignored. That wait ended if the keyboard was seen to leave. But the keyboard can
  leave the list for one draw and come back by itself. The wait was over, the box was open, and ← could ask to delete.
  A click on a terminal that had the keyboard all along couldn't be seen at all.
- **So safety depends only on the box being open** (`filtering`), from the click on Filter until the box closes.
  Whoever has the keyboard, `key()` then ignores ←, →, ⇧←, a held Enter, and any Enter on Clean up…. Never add a
  condition about the keyboard to that check. The right-click menu and a click on Clean up… still ask.
- **What can still happen.** If ← or → is pressed just before Filter is clicked, its dialog can open after the click,
  because it waits for Git. Just after the click, the list may still act on ↑, ↓, j, k, h and a new Enter, which can
  open a space or worktree. None of them deletes or archives anything.
- **There's a second guard.** The box's own handler stops arrows, Enter and Esc. It can't stop letters, or they
  wouldn't be typed. They go on to `key()`, whose first check returns unless the list has the keyboard.
- **Moving the keyboard.** Esc, Enter and ↓ give it to the list once the press is over, because one press of Enter can
  arrive twice, as a submit and as a key. If the box was closed and opened again by then, nothing happens. After the click on Filter, the box gets
  the keyboard only once it's been drawn, from one timer. Later, `takeKeys` can give it back. Closing the box any other way calls `blur()` first, which
  does nothing unless the box has the keyboard.
- **Late folds.** `shared()` can be a few draws behind, so a folded draw just after the box opens isn't taken for a
  fold. If Spaces is still folded 1 s after the click, one timer closes the box. After the box has been drawn, a late fold closes it at once.
- `mods/sidebar-filter.test.js` tries every key that acts on rows, new and held, on every row, wherever the keyboard is, after many orders of events.

## Delete worktrees

From RECIPE (⇧← in Spaces, right-click's Delete worktrees…, or Clean up…). A 32px row: checkbox, branch (13/500; its
tooltip adds the path), repo · open · archived (12 `dim`), then its uncommitted changes from `git status --porcelain` (a
6px `blocked` dot and "3 changes" in `blocked`, else its commits ("1 on no branch") or "clean" `dim`; "couldn't check"
counts as changed; changes and commits show together; "…" for a check that hasn't ended, as in "1 change · …", and never
"clean" before both end). ↑/↓ move, Space or a click ticks, ↵ asks once both checks of each ticked one end: the line
under the list becomes the question ("Delete 3? Delete skips 1: 1 with changes.") and the buttons Back (selected),
Delete the other N, and far left in red Delete all N permanently (one: Delete permanently; ←/→/Tab; as confirm-safe's,
ignore a double-click's rest). Delete skips any with changes, a failed check or, detached, commits on no branch or
remote (`lib.js` `plan`, `choices`). The plan goes back in shared `spaces.sweep` and `spaces-plus.sweep` runs it (the
dialog is gone by then): `space.close` for open ones, then `git worktree remove` one at a time, `--force` only for a
changed one on the red choice, dropping removed ones from `spaces.archived`; a notice says what went, what was skipped,
what git refused (`sweepReport`). Never a branch.

## Renaming a branch

From RECIPE (r in Spaces). r on an open linked worktree on a branch, not main or master (`worktree-keys-lib.js`
`renameTarget`), reads `git symbolic-ref -q HEAD` and `git for-each-ref refs/heads refs/remotes` there first: detached or
unreadable, a notice and no dialog; moved to another branch, that one. `rename-branch` (titled "Rename branch in <folder>", 440 px wide, as tall as its
rows: `renameHeight`, since a window can't resize once open) opens with the branch's name selected once (the dialog's refocus at 150 and 600 ms doesn't
select it again). Checks as you type never call Git (slow over ssh): not empty, not unchanged, no leading `-` (git would
read it as an option), not a name git refuses, not an existing branch (`nameProblem`); `git branch -m` refuses the rest
and the first line of its message shows. What it says sits left of the buttons (RECIPE), two lines at most, so nothing
moves as you type; a moved branch is two lines of their own, the name cut short with "…" and "Close and try again."
always under it. Notes, one line each (cut short, never wrapped, so the height is exact; what each means comes first): the folder keeps its name (terminals and agents are in it, so it never moves); pushed (a
remote branch with the same name: two notes, the remote keeps the old name (then its name) and its PR stops showing, since the Git
panel and the Agents graph match PRs by local branch name); an agent in one of its spaces, idle too; a space name you
gave, which stays. Amber dots mark what you'd lose track of (pushed, an agent); the rest are grey. Rename is dimmed
(↵ does nothing) while there's nothing to rename, and after an error until the name changes. `scripts/verify-live.sh` opens it plain and with every note (`rename`, `renameall`).
↵ reads HEAD again (moved: nothing is renamed), runs `git branch -m old new`, then `space.rename` for
each space on that worktree that's unnamed or named after the branch or folder, a notice "Renamed old → new" (Herdr's `run` throws when a space can't be renamed: the rest still runs and the
notice adds "a space kept its old name"), then
`spaces-plus.renamed` (Spaces reads Git again: a remote repo isn't watched). The upstream setting is left as git leaves
it. Its close gives the keyboard back to Spaces.

Herdr's own worktree dialog (n, o) and its Rename space box (r elsewhere) never hand the keyboard back: it closes itself, and Herdr gives the keyboard to
whatever it last focused itself (the terminal, or the Inbox after a `pane.go` into the sidebar), never to Spaces, which
takes the keyboard with its own focus handle. No mod can list the open overlays, so Spaces opens it in a layout overlay
(`{ type: "column", children: [blocks] }`, each `{ type: "block", content: { mod, props } }`) beside `dialog-return`, a
0 px mod that closes with it: it writes `emergence.over` open, then closed with `from` (the focused space and the count
of spaces when it opened). Herdr's dialog selects or makes a space only after it closes, so the way back decides
80 ms later (`shared/keyboard.js`, `movedOn`): nothing changed (Esc, Cancel), Spaces takes the keyboard; another space
or a space more, that space's pane takes it (`pane.focus`). In a layout overlay Herdr doesn't close the top dialog on
Esc itself; the dialog's own Esc does, so an Esc before its first draw (the first open after a reload) can be lost.
`run("space.rename")` with no name opens that box out of reach, so Spaces opens Herdr's `prompt` mod itself, as Herdr
does (380 by 216; title "rename space", hint "empty: named after its folder", the name if the space was named, else
empty; Save runs `space.rename {id, name}`), in the same kind of overlay.

## The Git card

- **A departure may never be reported.** In real Herdr, pointing opened an early version of the card. On two occasions,
  `on_hover` reported one fewer departure than arrivals. The cause isn't known. A card that waits for a departure could
  stay open for good. So each of these ends a hover (the wait for a card, then the card) on its own, even if none of the others happens:
  - the row's departure, or another row's arrival
  - the pointer moving off the row. A plain element covers the row and follows the pointer across the window
  - a press anywhere outside a 1 px element beside the row: on any row, a fold arrow or the terminal. Herdr's types say
    it's reported before anything can stop the press (in the capture phase). Whether real Herdr sends it hasn't been tried with a real mouse
  - the row going (folded, its worktree archived or deleted, or its space closed), or its space moving to a folder that
    isn't known to be in the same worktree. A draw finds these
  - the filter box opening (at once)
  - a drag, our row menu or one of our dialogs opening, Spaces folding, or too little room (below). A draw or Spaces' 250 ms check notices these
  - the list scrolling, or the sidebar hiding. The 250 ms check notices both, and a draw also notices the sidebar, if there is one
  - 12 s without opening after the pointer arrived, or 12 s after the card opened, as Herdr may report nothing once the
    pointer leaves the window. Only a new arrival opens it again
- **What a hover adds:** the cover, the 1 px element and the card's place are only drawn during a hover. The first two
  have no click or hover handling, and stop no events. A hover has one timer. That timer, its answers and a repeated
  arrival check the same things as the 250 ms check. A draw that has to leave the card out can book one more, at 0 ms,
  to end that hover. With no hover, the card has no timers, reads or redraws of its own, except that a read already
  running finishes and its answer is kept. Ending a hover asks for one redraw, even with the sidebar hidden, as `layout()` can be behind.
- **What isn't noticed:** Herdr's own menu (a right-click on a main checkout) doesn't say when it's open. The press that
  opens it closes a card, if Herdr sends it, but pointing at another row while it's up can open one. Dragging a row out
  of the list and letting go there leaves Spaces thinking a row is still pressed, so no card opens until the next left
  mouse release in the list. Spaces already kept that press before it had the card.
- **When it opens:** at least 250 ms after the pointer arrives, once its facts are in. If there's no answer to use yet,
  reading starts after 50 ms, or once a read in its way ends. So a hover that ends sooner reads nothing. (It was 400 and
  150 ms: measured in the demo, the answer was in about 40–70 ms after the read started, and the card opened at 457 ms,
  so the wait was the delay.) It never opens
  with the filter box, a drag, our row menu or one of our dialogs open, with Spaces folded or the sidebar hidden, or
  with too little room. A dialog's signal from before Spaces loaded doesn't count.
- **Room:** from the row's right edge (8 px inside the sidebar's), it needs the 24 px gap, the 300 px card and 8 px at
  the window's edge. That's a 592 px window with a 268 px sidebar, in px divided by the zoom. At zoom 1.2 with that
  sidebar, a demo Herdr showed no card in a 710 px window, and a whole card, clear of its row, in a 712 px one. With
  less room, Herdr would move the card over its row, and it could keep opening and closing. If Herdr can't give the
  window's size, that counts as enough room. An unknown sidebar width counts as 480 px, the widest it can be.
- **Errors:** if checking whether the card may show or stay fails with an error, in any timer, arrival, answer or the
  250 ms check, that hover ends (or never starts), and the error is still reported. A step books its next timer before
  any work that could fail. In the first version, one error in a timer's check left the card open with no timer. A
  review showed that with the real code. If a check fails in a draw, only the card is left out, and the list is still
  drawn. A draw doesn't report that error, but the other checks report theirs. If drawing the card itself fails, only the
  card is left out too, and it still closes as usual. That error isn't reported.
- **What it reads:** only the hovered row's folder, on that row's machine. There's one read at a time on this computer,
  and one at a time for all the other machines together. A slow machine never holds up this computer, but can hold up
  the others. Nothing is queued: when a read ends, only the row hovered then can be read. A read keeps its place until
  all its commands end. A failed read starts no more, except the `merge-tree` calls of a conflict check already running.
- **Time limits:** each command gets 5 s, except `merge-tree`, which keeps Herdr's 30 s. Its answer is kept
  unless it's 128, so cutting it short would only repeat it. Two slow ones can hold one side for about 60 s.
- **Answers** are used for 10 s (failed ones too), and the newest 50 are kept. One only opens or changes a card for its
  own folder and machine, so two rows in one worktree share it. When an open card's facts are 10 s old, or once a read
  in its way ends, they're read once more. If that fails, they stay. The agent and its task are looked up at each draw, with no read.
- **Tooltips:** if a read fails before the card opens, there's no card. Only worktrees' rows, open or greyed, can have a
  tooltip (their name, and how to archive or delete them). They have one only if their kept answer is a failed read, and
  never with their card open. So in a window with too little room, they have none unless their read failed.
- **Its facts** (`shared/git-read.js`, Spaces' `git-hover.js`): its Git commands take no optional locks and don't refresh
  the index, because Spaces watches `.git`. A status check or conflict check that isn't done 400 ms after reading starts
  is left out. It's never guessed or shown as loading. If the branch can't be read, there's no card. If the default
  branch can't be read, nothing is compared with it. They also set `safe.bareRepository=explicit`, so Git never uses a
  folder that a repo's own committed files (`HEAD`, `config`, `objects/`, `refs/`) made a Git repo, which would run the
  programs in its committed config. Spaces' other checks that could run one have it too ("A repo's committed Git
  folder", below). A Git older than 2.38 ignores it, so it isn't protected. Such a folder's programs can still run if the person sets that up: with a `.git`
  file they point at it, a worktree they make from it, or a clone they keep inside another repo's `.git/worktrees/` or
  `.git/modules/`. Filters people set up themselves still run too, and so does a merge driver of theirs that their own
  `.git/info/attributes` names (the conflict check ignores the repo's `.gitattributes`, below). `status` and `log` can still
  download in a partial clone. The cost: a Git folder opened directly has no card any more if its own `core.worktree` is
  that folder or one inside it. A real bare repo has no work tree, so it never had a Git card, and the card never reads it: it gets a space's card (below).
- **Conflicts:** it runs `git merge-tree --write-tree`, on committed work only, and only when the branch is behind the
  default branch. It ignores the repo's own `.gitattributes`, committed or only in the work tree: it first asks
  `git hash-object` for the empty tree's ID (so it's in the repo's own hash), and gives that tree as `--attr-source`. So
  a merge driver of the person's that the repo names never runs, and a file marked `merge=union` can still show a
  warning. If Git gives no such ID, that's kept as no conflict. `merge-tree` can add loose objects to `.git`, so each pair of commits is checked once while its result is
  kept. They're kept in memory, in a set for each repo on each machine: 50 sets at most, with the last 200 pairs in
  each. One set for everything would be wrong. A Git that's too old to check would count as "no conflict" for the same
  commits on every other machine, and a slow machine's unfinished check would make the others wait. A slow check carries
  on for next time. If Git can't be run or takes over 30 s for the first part, it's tried again. If only the second part
  fails, the conflict is still kept, and shows with no number of files. If the first part gives any result except a
  conflict or 128, that's kept as no conflict. 128 means Git couldn't finish, so it isn't kept: each later read of a
  row with those commits runs the check once more, until one gives an answer that's kept. A row in another folder can
  do that at once. The same row can after 10 s, or sooner if 50 newer answers push its answer out or the clock moves.
  It never repeats without a read. Branches with no shared history also give 128, and so can a merge driver that the
  person's own `.git/info/attributes` names, so the check can run again at each of those reads. A read keeps its place until all its commands end, so a
  slow check that ends in 128 can delay other rows' cards on its side (this computer, or all other machines together)
  at each of those reads. With no conflict to show, the line can still say how far behind the branch is.
  Conflicts that need fixing hide the possible ones. `merge-tree` alone gets `--no-lazy-fetch`, so the check never
  downloads a partial clone's missing files. If the first part needs one, Git gives 128, so a real conflict shows no
  warning until they arrive and the row is read again. The check needs Git 2.50 (`merge-tree --quiet`), so the
  options cost an older Git nothing: `--no-lazy-fetch` needs 2.45 and `--attr-source` 2.40.
- **Whose task:** the first working agent in the agents' order whose folder is in that worktree, on that machine, and
  not in another worktree that Spaces knows of inside it. The task is worded as in the Inbox, with the agent's own logo
  (a plain robot if it has none). Otherwise, it's the last commit and its age.
- **Colour:** red is only for a conflict or a possible one, and only the small ↑ is green (`ansi2`). An agent's logo can
  have its own colours. The branch, changes and commits to push use the main text colour, and the rest is quieter. Every
  line has an icon and words. "1 to push" is never cut short, but the branch's name can be. The card doesn't use the colours for an agent working or done.
- **Place:** it's a `Popup` on a 1 px trigger at the row's top right, with 24 px before the card, so it starts past the
  sidebar's edge. At 16 px, the card's edge was just outside the terminal's border, and looked like a mistake. The
  distance changes with the zoom, so it can't line up at every zoom. At 24 px, measured from pictures of a demo Herdr
  0.1.18 on one Mac, it's 6 px inside at zoom 1.0 and 6.7 px at 1.2. Near the bottom of the window, Herdr moves it up to
  stay inside. `card.js` draws it 300 px wide on `raised`, with a 1 px `border`, radius 10, a shadow, 12 px text, 22 px lines and 14 px icons (the ↑ is 12 px).
- **A space that isn't a Git repo** (a plain folder, or one that was deleted, which Herdr lists as a plain folder) gets a
  card too (`space-card.js`), from what's already in memory: it runs no command, so it opens at 250 ms and closes as the
  Git card does. Its key is `["space", id]` (`cardKeyOf`), and only a Git key (`hoverKey`) is ever read. It shows the
  space's folder (`~` for this computer's home only), its agents by state, most urgent first, in the Ports card's words
  ("1 needs you · 2 working"), the most urgent one's task, and "Not a Git repo" only when Git said so for the folder
  shown. Not when Git couldn't be asked (the machine was away), when it hasn't been asked yet, or when the first terminal
  is in another folder than the space's. No name (the row has it), tabs, machine or ports.

## Previewing a worktree

`scripts/preview.sh on` shows a worktree in your Herdr, and `off` goes back.

- **How it works:** `on` saves each link's exact text in `<home>/backups/preview/links.json`, puts a layout copy in the
  main checkout's `.git/preview` if it changes the layout link, then changes links and adds links for new mods. If it
  fails or is stopped, it puts back what it can. After a crash, run `off`. `off` changes only links that still have the
  text `on` gave them, so it doesn't need the worktree. The record is never shortened, and gets a new name only once everything is back.
- **Needs:** Python 3, Git 2.36 or newer (without it, `off` can't restore the layout copy), and a home on a disk with
  `flock` and hard links. Use one home at a time per clone, always spelled the same way. `off` replaces or removes the
  layout copy, so changes to it are lost. Nothing stops a link changing between a command's check and its change.
- **Backups:** each `on` can replace the ones in `backups/preview`. If the clone was deleted during a preview, they may be
  the only copy of its layout: copy that whole folder somewhere else before the next `on`, even if `off` worked.
- **If `off` says "not put back",** fix each reason it gives (if Herdr couldn't reload, quit it; if Git failed, fix Git),
  then run `off` again. If something is in a link's place, or a link has gone, read `links.json` (never edit it), and
  look at the path with `ls -ld '<path>'`. Move anything there into a new, empty folder, where it can't replace anything:

  ```sh
  kept=$(mktemp -d "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/backups/kept.XXXXXX") && mv '<path>' "$kept/" && ls -lA "$kept"
  ```

  If that doesn't list what you moved, stop. Keep every `kept` folder. Never put a `/` after a path, as `mv` could then
  move the folder a link leads to. If a path, or its text in the record, has a `\` or a `'` in it, don't paste it into a command.
  - **A path in `links`:** if anything's there, even a broken link, move it as above. Then run
    `ln -sn -- '<orig>' '<path>'` with that path's `orig`, check that `readlink '<path>'` prints exactly that text, and run `off`.
  - **A path in `added` (a new mod):** if anything's there, move it, then run `off`.
  - **"File exists":** if `tmp` in `backups/preview` is a file or a link, not a real folder, move it, then run `off`.
- **Not covered:** anything else, such as a link you want to keep, a layout copy that can't be put back, a clone that
  has moved or gone, or a record that `off` calls malformed (it changes nothing then). `on` refuses while there's a
  record. Keep `backups/preview` as it is, because it has that record.

## Updates

- The updater runs Git from the installed `mods/tabs-plus` path to find the checkout and branch. It requires `main`
  with `rizariaputrawira/emergence` or legacy `rizariaputrawira/herdr_mods` as `origin`. At startup and hourly it
  fetches the fork's public HTTPS `main` into `origin/main`; the chip appears only when behind with no ahead commits. Its click
  runs one `bash -c`: fetch again, `git merge --ff-only`, `install.sh`, and `layout.switch` main → emergence when
  `mods/` or `layouts/` changed since the last whole update (`refs/emergence/updated`, so a retry after a
  half-done one still reloads) and emergence shows. A pull into the clone isn't a save Herdr sees (the mods are
  links), and switching to the shown layout is a no-op, hence the detour. `install.sh` run by hand does the same
  detour when emergence already shows, and prints how to reload by hand if a switch fails.

- Ordinary copied mods outside Git cannot locate the clone. The updater does not read `.emergence-source`; it is an
  installer ownership marker. Rerun the [bootstrap](user-guide.md#update-and-removal) with the same overrides instead.

## The sub-agent reader

`subagents.py` (python3
stdlib, tested by `test_subagents.py`; `transcripts.py` is the reading every harness shares, `adapters/` a module
for each, gathered in its `HARNESS`: how to scan one, find a sub-agent's transcript, parse a line, turn it into
events, name its tools' kinds, and say a transcript is gone. A new harness is a module and its row in
`adapters/__init__.py`, its lines' marks in `transcripts.py` `KEYS`, and its name in lib.js `READ`, which
`fixtures/harnesses.json` holds to the adapters in both languages' tests) takes the local claude, omp, pi and Codex agents (`{address, pid, harness, top, cwd}`) and
prints their sub-agents and recent edits: Claude by pid → `~/.claude/sessions/<pid>.json` (with a `parkedJobId`,
the one `"kind": "bg"` record with that `jobId` instead, if its process is running) → `~/.claude/projects/*/
<sessionId>/subagents/agent-<id>.jsonl` + `.meta.json`; omp by tty → `~/.omp/agent/terminal-sessions/<tty>` → the
session's `<session>/<Task>.jsonl` (nested a level down; `__*` and omp's change journal skipped; finished: a
`session_exit`, or omp 19's `<Task>.md` beside it); pi by `--session` in its argv, else the one file in
`~/.pi/agent/sessions/--<cwd>--/` written since it started, and only while no other pi in Herdr shares the folder (never
the newest-file guess: pi holds no session file open), nor a session another pane had (running or ended: `taken`); a
folder two pis share answers `unsure`, which keeps the agent running rather than ending it → pi-subagents'
`<session>/<runId>/run-<n>/session.jsonl` (id `<runId>/<n>`) and its forked ones' `<session>/forks/<runId>/<file>.jsonl`
(n: the file's place; a fork's log opens with a copy of its parent's history, counted only from its `session_info`), titled by the parent's `subagent` call (agent: label,
a workflow's tasks under `args`; never the task's text), finished once a result entry names its log (`sessionFile`)
or its own last answer has come (a background launch returns at once, empty: not an end); read with omp's parser
(pi's shape), its model from `model_change.modelId`, its notes under `~/.pi` not counted as edits. The details
window gets the session its scan found. Codex (0.172 and later) by the one rollout of its own (its `session_meta` names
no sub-agent) its process or a descendant holds open under `~/.codex/sessions` (lsof; two of its own: none, never a
guess) → its sub-agents from its `SubAgentActivity` records (`agent_thread_id`, `agent_path` /root/<name>, nested
ones in theirs), each `rollout-*-<thread id>.jsonl` (id: the path under /root; title: Codex's nickname and the name;
finished: the parent's `completed` record or its own `task_complete`). What it did comes from its `item_completed`
records (CommandExecution, FileChange, a sub-agent started), its tokens from the last `token_count` (the thread's
totals), its edits from FileChange (files a shell command writes aren't recorded). A fork's copied history has no
`item_completed` records, and a turn starting or ending clears the calls in flight, so the copy counts for nothing.
Codex records no cost, and encrypts the task it gives a sub-agent: its details show no task.
Background shells (`shells` in a live agent's answer; `--shell` opens one through its harness's `Harness.shell`):
Claude Code's are its Bash calls' snapshot shells writing `tasks/<id>.output`; omp's are the `proc` units its daemon
keeps in `~/.omp/run/daemon/daemon.db` (read-only), owned by the session's id (its file name after the time) and not
exited, their output in `units/<id>/output.log`, their label omp's own; Codex's are exec sessions: a call whose answer
names a `session_id` and no exit is running until a CommandExecution with that `process_id` says it ended (the
rollout keeps only labels and times; its window reads the command and the last output Codex read from the rollout,
since Codex keeps no output file). pi has no background shells. Edited = Edit/Write paths plus the files a
Bash call changed (`bashEditDiff`), omp's edit/write paths; uncommitted from `git --no-optional-locks -c safe.bareRepository=explicit status --porcelain -z` (no index.lock while agents commit; the option: "A repo's committed Git folder" below). Each log
is read from a byte offset kept in `data/agent-graph/subagents-3.json`, with its totals; a first read takes the
whole log, skipping lines that hold nothing it counts (an agent's own transcript: only usage lines before its last
8 MiB), and a finished sub-agent's entry drops the ids it deduplicated by. Metrics: Claude counts `tool_use`
parts by call id and usage once per `message.id` (a message is written once per content block, and may repeat far
down the log; `api-request-blob` lines repeat calls and are skipped), including the advisor's requests in
`usage.iterations`; an agent's own transcript counts only its session's records (a resume copies the earlier
session's in). Cost = tokens at the Claude API list prices in `PRICES` (one table, dated, longest model-id prefix;
cache writes x1.25 for 5 min, x2 for 1 h, `speed: "fast"` x2); `<synthetic>` costs nothing. "api" when the agent's
environment (`ps eww`) holds an ANTHROPIC_API_KEY whose last 20 characters are in `~/.claude.json`
`customApiKeyResponses.approved`, else "estimate". omp: `usage.cost.total` as recorded, `toolCall` parts. Checked
against Claude Code's own `cost-state` on this machine: within about 1% of a $1,092 session (its sub-agents
included); the rest is side requests Claude Code doesn't write to the transcript.

## Usage's scripts

- `scan.py` (python3 stdlib, `git`, optional `zstd`) turns the harness logs into one record per session (tokens by kind,
  cost, effort, tool calls by kind, errors, aborts, commits) and caches them in `data/usage/cache.json`. A session's
  commits are the `git commit` calls its agent and its sub-agents ran, counted from the transcript (so a removed
  worktree keeps them, and another session's commits never count). New or changed logs are parsed across processes once
  there are 32 or more (a first scan: about 8 s for 8 GB of logs, was 27 s on one). `commits.py` reads each commit
  call and its result (subject, SHA, branch, folder, PRs: what isn't shown stays empty); `pin.py` then finds each full
  SHA with one `git log --all --reflog` per folder, and a re-parse keeps what it found. `repos.py` asks git each
  folder's repo and keeps git's answers in `data/usage/repos.json`, so a session keeps its repo after its folder is
  removed (a removed `<repo>/.claude/worktrees/<name>` is also matched to `<repo>` while that's still a repo). For a
  removed folder, `pin.py` expands short SHAs in its repo with one `git cat-file --batch-check` (never by subject: the
  repo may hold a rebased copy under the same one).
- `output.py` lists your commits (`git log`, no diffs), diffs only commits it hasn't counted before (`git show
  --numstat`; a commit's counts never change, kept in `data/usage/commits.json` for the year's window), both with
  `-c safe.bareRepository=explicit` ("A repo's committed Git folder" below), then runs
  `gh pr list` or `glab mr list` and `git worktree list`.
- Every copy shares one scan (a copy opened mid-scan waits for it), and the sessions show as soon as `scan.py`
  returns; Output fills in after `output.py`. While nothing is read yet the panel counts the seconds, and past 5 s
  says why ("The first scan reads every session these harnesses have kept…").

## A repo's committed Git folder

A repo can commit ordinary files (`HEAD`, `config`, `objects/`, `refs/`) that also make one of its folders a Git
folder. Git run there uses the author's committed config, so some commands run the author's programs (filters, hooks,
fsmonitor, gpg, a "download"). `-c safe.bareRepository=explicit` makes Git refuse such a folder. It's on Spaces'
ahead/behind and branch reads, Jump's branch dates, `status` and the "commits only here" check before a delete or
archive (Spaces and the bulk delete), the branch that both read before them, the graph's ahead/behind and
`subagents.py`'s `status`, `output.py`'s `log` and `show`, and Usage's `pin.py` `log` and `cat-file`.

The other commands don't have it, because they ran nothing:
- **The committed tests** (`shared/hostile_repo.py`) run the protected commands, and the `rev-parse`,
  `symbolic-ref`, `worktree list`, `config` and `remote` reads beside them, in one layout of such a folder. Its
  author's programs there are only a clean filter and a download. Git itself must refuse each protected command
  there, and each must give its real answer in an ordinary repo. Without the option, each must run a program, except
  Jump's dates, which are never read without it: on a Mac, that sometimes crashes Git. (The branch read runs nothing
  either way.) A test fails if Git ends with a signal, runs out of time, or says that something died of a signal. That
  isn't every crash: one that's only an exit code (such as 137) isn't caught. The tests' Git has its own `HOME`
  config, which also turns off background maintenance (`maintenance.auto` and `gc.auto`): a commit can start it, and
  on a Mac it crashed in a folder that a test had already deleted.
- **Checked separately, by hand:** more layouts, folders and programs, and the commands those tests never run there:
  `worktree remove`, and the reads in Disk, Ports, tab names and drawings. Also the Git commands that `gh` and
  `glab` start before they connect. **Nothing after they connect was tested,** and in the committed tests they aren't installed.

The sidebar's Git card has the option too, with its own tests ("Its facts" above, and `hover-git.test.js`), and PR
review (#48) is protected in its own pull request: none of the three is enough by itself, and none covers the Git
commands Herdr runs itself. **So none of this makes an untrusted folder
safe.**

### What delete and archive say about commits

- **The branch:** before its other checks, Spaces reads it from the folder it will act on (`git symbolic-ref -q
  HEAD`; `headOf` in lib.js). It never uses the row's, which can be old, or come from another folder: a committed Git
  folder whose config acts on the worktree around it names its own. Exit 0 and one `refs/heads/<name>` line is a
  branch. Exit 1 with nothing printed is detached: "It isn't on a branch.", and commits that are on no branch or
  remote get their own warning. Anything else is unknown: nothing is said about a branch, the commits check doesn't
  run, and the dialog says it couldn't check. An open space goes by the branch that was read, else by its folder's
  name, also in errors and notices. A greyed row keeps its label. If two are asked for at once, an older one that
  finishes later doesn't replace a newer one's dialog.
- **A "commits only here" check that fails never counts as 0.** Git must exit with 0 and print only digits, then at
  most one newline (`onlyHereCount` in each mod's lib.js). Anything else, such as a `\r\n` ending, is "Couldn't check for commits that are only here.".
- **A branch "stays" only if it was just read and its commits check gave a number.** HEAD can name a branch that
  doesn't exist: after `git switch --orphan`, or when the branch was deleted. Its commits can then be on no branch,
  even if it looks like a worktree with no commits. The check fails there, so the dialog says that it couldn't check,
  and nothing about the branch. Before a check finishes, or if it fails, neither dialog says that a branch stays.
- **The bulk delete** also reads each worktree's branch first, with the same rule (its own `headOf`; a test keeps the
  two the same). The branch in Spaces' list can be old, so only the row's name uses it, and that can differ from the
  branch in its tooltip, which is the one just read. When the branch is unknown, the commits check doesn't run, its
  commits count as not checked, and nothing says that branches stay.
- **A row in the bulk delete** shows its changes, its commits, or both, such as "1 change · 1 on no branch". Its
  commits are "1 not merged" when its branch has them, "1 on no branch" when none has, or "commits not checked". When
  neither check worked, it says only "couldn't check", in red, and its tooltip says "Couldn't check for changes, or for commits that are only here." With
  no changes, it says "…" until its commits check ends, and "clean" only if that finds none. With changes (or
  "couldn't check"), it shows them, then "·" and "…" until then, as in "1 change · …": the commits take the place of
  the "…", or the "·" and the "…" both go if there are none. So no row looks finished before both its checks have
  ended. A long name is cut off first, with "…".
- **↵ and Delete… wait** until `status` and the commits check have both ended for every ticked worktree, but never for
  an unticked one. A worktree's three reads run one after another, and Herdr stops each after 30 seconds by default,
  so they always end. A check that fails counts as not checked.
- **The branch can still change before the delete,** or before the commits check: Spaces reads it just before its
  dialog opens, and the bulk delete as its dialog opens. If a worktree is detached and gets a commit after that, either
  dialog can still say that its branch keeps that commit, or that its branch stays.
  A commit made after the commits check isn't counted, so neither dialog warns about it.
- **Delete skips every ticked worktree that its checks find at risk.** That's one with uncommitted changes that
  `git status` shows, or whose `status` failed; one whose commits couldn't be checked (an unknown branch counts); or a
  detached one whose current history has commits on no branch or remote. Commits that its own branch keeps don't
  count. "Could lose work" in the dialog and its notice means only this: **Delete can also remove other work, such as
  git-ignored files, from a worktree that isn't at risk** (Limits, below). One rule in the bulk delete's lib.js
  (`atRisk`) decides this for the plan, the buttons, the question and its colour, so they can't disagree. A check
  that's somehow missing or odd when a button is pressed counts as a risk too. Delete removes only the others, still
  with plain `git worktree remove`, so Git checks for changes again, but not for ignored files.
- **The red button asks Git to remove every ticked worktree.** It uses `--force` only for those with changes or a
  failed `status`, as before: one that's at risk only for its commits goes with a plain remove. It's there whenever
  any ticked one is at risk, also when none has changes. If all are, there's only the red button and Back. Back is
  always selected first. **Git can still refuse:** neither button uses `--force` for a clean worktree, so Git refuses
  one with a submodule. It also refuses a locked one, even from the red button, which never uses `--force` twice.
- **The buttons say** "Delete all N permanently" in red ("Delete permanently" for one), then Back, then "Delete N", or
  "Delete the other N" when Delete skips some. None says "clean" or "safe".
- **The question says how many Delete skips, and why,** starting with what matters most: "Delete 5? Delete skips 4:
  2 with commits on no branch, 2 changed or unchecked, 1 not checked for commits." A part that's 0 is left out, and
  "with changes" takes the place of "changed or unchecked" when no `status` failed. One worktree can be in more than
  one part, so they can add up to more than the number skipped. When all could lose work, it's "Delete 2? All could
  lose work: …", and for one worktree there's a sentence for each reason, such as "It has commits on no branch." Then,
  in every case, it says which have commits that a branch keeps. With none at risk, it's as it was: that the
  folders go, and that their branches stay only when that's known for every ticked worktree (above), in the singular for one.
- **The line under the list hasn't changed.** It starts with what matters most too: commits on no branch, changes
  ("changed or unchecked" if any `status` failed), failed commits checks, then commits that a branch keeps. It and
  the line of instructions at the top never say that branches stay, and nor does the notice afterwards, which says
  "Skipped N that could lose work: a, b." (with nothing skipped or refused, it's only its title).
- **The question is red** if any ticked worktree is at risk, by the same rule. Otherwise, it's muted, as the line always is.
- **Both are at least two lines tall, and grow if they need to,** so no words are cut off: the list gives up the room.
  The dialog is 70% of the window, so a line is `0.7 × window ÷ zoom − 48` px wide. The question's words have changed
  since they were measured (in macOS's own font at 12 px, not in Geist). Then, with up to 99 worktrees, 125 characters
  fitted two lines in a window 800 px wide at zoom 1.2 (419 px a line), with 8% to spare. Up to its reasons, the
  question is now 114 characters at most, so it should still fit two lines there, but it wasn't measured again. The commits that a branch keeps can add a line.
- **The buttons wrap when they don't fit in one row:** the red button stays at the left of the first line, and
  Back and Delete go together at the right of the next. The list gives up that room (40 px) too, so then it moves.
  The red button is never at the right, at any width: the other group's own left margin takes the spare room, and
  nothing else pushes it. The widths weren't estimated again for the new words: "Delete all 12 permanently" has 25
  characters where the old red button had 45 (about 286 px), and "Delete the other 44" has 19 where "Delete 44 clean"
  had 15 (about 116 px). So all three should fit one row in a narrower window than before (it took about 490 px,
  `0.7 × window ÷ zoom − 48`), but that hasn't been seen.
- **The line of instructions at the top wraps** in a narrow window, and the list gives up that room too.
- **A row's name has a tooltip** with its whole name and its path, because names that differ only at the end are cut
  off alike in a small window. A click on the name still ticks its row.
- **A double-click never confirms the bulk delete.** A click on Delete… turns the buttons into the question's, and
  Delete N, Delete the other N or (when all are at risk) Back appears where Delete… was. So each of the question's buttons, Back too, ignores a click that Herdr counts
  as the second or later of a double-click (`click_count` above 1). A first click works, and so does one with no
  count or 0 (a key's or a screen reader's): two slow clicks are two choices. Cancel, Delete…, the rows and Open still
  take every click, and the keys haven't changed (a second ↵ presses Back). Spaces' confirm ignores the same clicks
  on its buttons: opened from the right-click menu, it could appear under the second click of a double-click on the
  menu's item. Only stand-ins have tested this, not a real mouse.
- `--force` still goes by `status` alone. When no ticked worktree is at risk for its commits, the buttons (but for their
  words), the first selection and the skipped worktrees are as they were, by `status` alone.
- **Commits that no branch keeps can usually be found for a while:** `git fsck --no-reflogs --unreachable` lists them
  until Git cleans them up (by default, that can be any written over two weeks ago, even right after the delete),
  `git show <id>` shows a commit's message, to find yours by, and `git branch <name> <id>` keeps it; this isn't guaranteed. Packed commits weren't tested.

### Limits

- **Real bare repos:** Git refuses one when it's found from a folder inside it. With a pane there, Jump still lists
  its worktrees, but without dates, so not newest first. Those worktrees, opened themselves, aren't affected.
- **Your own `core.worktree` repo, opened from inside its Git folder:** Git can't tell it from this attack. It loses
  Spaces' worktree list (the bulk delete's too), ahead/behind in Spaces and the graph, Jump's dates, the graph's
  uncommitted marks and Usage's commits. Delete says "Couldn't check", and archive can't count its changes or the commits that are only there, and says so.
- **Git older than 2.38** doesn't have the option, so it isn't protected. From 2.38 to about 2.44, Git might also
  refuse inside `.git` or `.git/modules` (not tested).
- **A linked worktree made from such a folder** is found through its `.git` file, so the option doesn't help there. In
  one made by hand, with the option, `status` still ran the author's fsmonitor, and `rev-list` and `log` the download.
- **Made-up worktrees:** such a folder can commit a `worktrees/` folder that lists paths its author chose. Spaces no
  longer lists them, but Jump and Disk still do, and Disk runs `du` on them.
- **Ordinary partial clones:** Git can still download what's missing from their remote.
- **Programs you set up** yourself (filters, hooks, fsmonitor, and diff, merge and other drivers, in your own or the clone's own config) still run.

What the delete dialogs can't promise. There may be other limits. `main` also removes the kinds of work listed first,
and has the limits about remotes, symbolic refs, submodules and inner worktrees:
- **Delete also removes work that its checks, and Git's own check, don't look for,** even when the bulk delete's row
  says "clean". The red buttons remove it too:
  - **Git-ignored files, such as `.env` or private notes.**
  - **Commits made while detached, before switching back to a branch, or kept only by `refs/worktree/…`.** If nothing
    else keeps them, no ref or log has them afterwards.
  - **Files that `git status` can't see:** new ones with `status.showUntrackedFiles=no`, or edits to one marked with `git update-index --assume-unchanged`.
- **When every ticked worktree is at risk, there's no plain Delete,** so Tab goes from Back to the red button: ↵, Tab,
  ↵ then asks Git to delete them all, with `--force` for those with changes or a failed `status`. On `main`, that
  happens only when every one has changes or a failed `status`. Otherwise, Tab goes to plain Delete there.
- **"On a remote" means this computer's last copy of it.** If the server's branch is gone, a later `fetch --prune` can
  remove the last thing that kept those commits.
- **A branch that's a symbolic ref** to `HEAD`, or to a ref that goes with the worktree, counts as keeping them.
- **Submodules:** a red button that uses `--force` (the delete confirm's Delete permanently always does, and the bulk
  delete's does for those with changes or a failed `status`) also removes a submodule's own commits, even if the main
  repo's branch names them. The dialog says nothing about them.
- **A worktree inside another's ignored folder:** deleting the outer one also deletes the inner one, with its unsaved files.
- **Recovering commits isn't guaranteed** (above).
- **A commit made between the checks and the delete isn't counted.** A worktree that wasn't at risk when it was
  checked is still removed by Delete if it's detached by then and has since been given a commit: Git's own check, on a plain remove, doesn't look for commits.
- **In a short window, Back and Delete can be off the bottom while the red button still shows:** when they wrap, they
  go under it, and the dialog doesn't scroll. These heights are only estimates: at zoom 1.2, whole buttons need a
  window about 248 px tall in one row, 305 wrapped and 350 with a four-line question; at zoom 1.3, about 269, 330 and
  379. The instructions add about 18 px more when they wrap. On `main` the buttons are in one row. In the demo, in
  windows 800 px wide and 480, 400, 350 and 320 px tall (Herdr's smallest height is 320), every button was whole
  inside the dialog. That doesn't show every zoom or question. At 320, a three-line question covered the list, and
  350 had room for only about one row. At both, Herdr's own "herdr-core 0.1.23 is ready" message covered the bottoms
  of Back and Delete: close it, or use a taller window. Real clicks weren't tried.
- **The bulk delete starts one task for each worktree as it opens, and Herdr allows 1,024 at once** (`main` starts one
  for each too). In the demo (Herdr 0.1.18), it didn't open with 707 worktrees, so nothing could be deleted there. It isn't known how many it takes.
- **A row still takes every click,** so the second click of a double-click that opens the bulk delete (Clean up…, or
  the menu's Delete worktrees…) could tick or untick a row under the pointer. That wasn't seen; the line under the list counts what's ticked.

## GitLab in Pull requests

GitLab: `glab api --paginate --output ndjson` for reads (plain `--paginate` glues pages as `][`), no `--paginate` on writes;
a line comment POSTs `position` as one JSON value with `old_line` and/or `new_line` (both on an unchanged line),
base/start SHAs from the MR version its head belongs to (`versions`), and a range as `line_range` whose ends carry
`old_line`/`new_line`, the line's type and its line code (`sha1(path)_<old>_<new>`, each number the line's place on
that side: lib.js `linePos`); codes alone collapse to the last line after the next push. Read back, both ends are
on one side. MR lists are one page of 100 per state, last updated first, and carry no +/- counts (blank). An outdated thread (written at an older head) gets no line, as on
GitHub; GitLab's old version's numbers only label it ("was line N"), and with no commit to carry it from it stays
apart from the diff. Verified live on a throwaway MR: every line kind, range, reply, edit, delete, resolve, MR comment,
tag badge.

## Excalidraw's arrow speed

Speed: the bundled editor found where an arrow meets a rounded corner by a Newton solve on each of the dozens of
curve pieces the binding gap makes, ~40 ms a line in QuickJS (releasing an arrow took 250-500 ms, dragging joined
shapes lagged). Patched in `main.js` (`herdr-mods:` at `np`/`ip`/`curveChordHits`): two straight-edge crossings
skip the curves (a line meets a convex outline at most twice), and curve pieces are cut by 8 chords, within 0.6 px
of the exact crossing, and both crossings where a line cuts a corner. Releasing an arrow is now ~60 ms.

## A sub-agent's details

Its dialog (`detail.js`) has its title and state
("Working · <its newest step>" while it runs), type · "from <agent>" · its worktree, then three tabs (←/→):
Overview (stat tiles: tool calls and how many failed, how long it ran, tokens and model, cost; "What it did", a
bar of its calls by kind: Read, Edit, Run, Search, Web, Sub-agent; Task and Result, folded by length until Space,
markdown drawn as headings, bullets and Geist Mono code), Steps (every call on a timeline: offset, kind dot, its
label or a command's program ("git status", never its arguments), its target (a file's last two folders), duration
or a red "failed"; three or more of a kind in a row fold into "Run · 25 calls ▸", a failure never; Space on a call
reads its input and the first 40 lines of its output), Files (Edited, uncommitted marked, and Read; a 260px
list with the selected file beside it as it is now, as PR review's tree and diff (the dialog opens up to 1000px
wide for it), read with `head` when picked, never kept: code in `shared/code-view.js`, Markdown rendered; a PNG,
JPEG, GIF, WebP or SVG as its picture on a light backdrop, fitted (a raster one never enlarged, an SVG up to 8×):
`shared/file-image.js` (for any mod that shows a file, each copying to its own `data/<mod>/pictures`) checks it's a
regular file under 20 MB, measures it (`sips`, or an SVG's own tag), and copies it to `data/agent-graph/pictures`
under a name of its path and version, since Herdr's `image()` reads only its own folder; the window deletes its own copies when another
file opens or it closes).

## PR threads and live updates

- Hidden lines: a hunk header with lines hidden above it reads "N lines" (unfold icon) and shows them on click; a
  "Rest of the file" row after the last hunk does the same, and the file header's unfold button shows the whole file.
  The lines come from the new side, fetched once per file (`gh api …/contents/<path>?ref=<head or commit>` raw; for
  this branch the working tree, or `git show <commit>:<path>`), and splice in as muted context rows that can't be
  commented on (GitHub only takes lines in the diff). Not for added, deleted or binary files.
  This branch's working tree file is read (`diff-view.js` `REGULAR_CAT`, an `sh -c` that gets the name only as `$1`)
  only if it's still a regular file, not a link, and its folder, with links resolved, is the repo's top or inside it.
  Else (swapped for a link, a pipe or a folder, or a folder made a link, even by `git switch`) nothing is shown or
  said, and a file deleted since the diff was read is now silent too, not an error. Limits: a hard link to a file
  outside is read (Git can't make one), and a swap between the check and the read isn't caught.
- Pictures: a binary file named as a PNG, JPEG, GIF or WebP (`diff-pictures.js`) shows its two versions side by side,
  by the ids the diff's `index` line names (parseDiff's `blobs`; Changes' `joined` keeps them). Git runs with
  `--no-replace-objects --no-lazy-fetch` (a repo's replace refs can't swap a version, a partial clone downloads
  nothing); `rev-parse --verify <id>^{blob}` gives the whole id, which names the copy,
  `data/pr-review/pictures/<whole id>.<ext>`. `cat-file blob` is written to a `.part-*` file by an `sh -c` redirect
  (exec's stdout is text), kept only if `hash-object --no-filters` gives it that id, then renamed; a kept copy is
  reused only if it still hashes to its id. So no repo can show its picture under another repo's id. The working
  tree's side, which Git hasn't stored, is the file on disk only if `hash-object --no-filters` gives it the diff's id.
  Past 20 MB (2 MB for an SVG) or 50 million pixels (`tooBig`), its facts but no picture. The folder keeps its newest
  150: each view remembers 20 files' answers (two sides), for the three Git windows. Another machine's repo, or a
  fork's PR never fetched, says so instead.
- Outdated threads (a later push changed their line; GitHub gives `line: null`) are carried to the head: once per
  commit and head, `GET repos/<nwo>/compare/<originalCommit>...<head>` (`github.js` `compare`), and `lib.js`
  `carryLine` takes `originalLine` through that file's patch: an unchanged line to its new number, a deleted one to
  the next new line in its hunk (what replaced it), else moved by the lines added and removed above (`carryThreads`;
  a compare that isn't `ahead`, as after a force-push, carries nothing). The card hangs under that line with an
  "Outdated · was line N" chip (never on whatever code now has the old number). One with nowhere to go stacks above
  the file's first row and shows the last 4 lines of the hunk it was written on (`diffHunk`), drawn as diff lines. A
  resolved outdated thread folds to one row with both chips, like any resolved one.
- Live: every 5 s while it shows, the threads and conversation refetch; the diff follows when the PR's head has moved
  past the one shown (this branch: every 5 s, from the working tree), unless a commit, a selection or a draft is open
  (it catches up after). The diff's head (`d.at`, the `commit_id` a new comment is posted at) is read with `viewPR`
  (`headRefOid`; GitLab's MR `sha`) just before the diff, so a push in between only makes the diff newer and the next poll refetches it.
  Threads fetched at a head wait (`d.next`) until the diff shown is that head's (`lib.js` `settle`), so a newer
  head's line numbers never land on an older diff's rows; the conversation shows at once. The PR list refreshes every 30 s, each load with two local reads (Show in Git log, below). A hidden panel doesn't poll, nor does the panel while the
  window is open (one set of GitHub calls: about 840 GraphQL points an hour of the 5,000).
- Find (⌘F, or the search button on the file's header): a bar over the diff, All files (the default) or This file,
  smart case (an upper-case letter makes it exact); ⌘F again selects the query. It matches diff lines (each hit
  marked) and review comments by author or text (the comment tinted; a resolved thread opens), in drawn order.
  ↵ / ⇧↵ step through matches, opening each one's file with it a third of the way down; All files puts each file's
  match count in the tree and dims the rest. Esc closes it.
- Checks and conflicts (`health.js`; GitLab asks nothing): the open PR's `gh pr view <n> --json
  headRefOid,mergeable,statusCheckRollup` (30 s limit), at most every 30 s (Refresh asks at once), one at a time in each
  window copy. `githubChecks`: failed if any failed, else running, else passed. Shown after the state chip only for the
  head the diff shows (`d.at`): a 12 px check, x or spinner, and git-merge "Conflicts with <base>" (only `CONFLICTING`);
  under `TIGHT` the icon alone, its words in its tooltip.
- Viewed (`viewed.js`): a box in a PR file's header, a tick in the tree, "1 of 3 files viewed" in the PR header (under
  `TIGHT` + 160 px, a tick and "1/3"). Kept only on this computer, in shared `pr-review.viewed`: `{ [key]: { at, files:
  { [path]: mark } } }`, the key the machine, host (else repo path), owner/name and number; the 50 newest PRs. A mark is
  a 64-bit FNV-1a hash of the file's shown rows, made by `markFiles` 20,000 characters a turn after each diff loads; a
  tick holds while the mark does. Binary files and those with no rows of their own (an empty new file, a mode change, a
  pure rename, one too large) can't be ticked; Compare branches, a commit, Changes and the Git log have none. A click
  saves on top of `shared()`; this copy's own changes show until it holds them (at most 1 s, tied to the saved text they were written on); a draw changes nothing.
- Agents on PR rows (`lib.js` `agentOnPR`): an open PR's second line ends, before its age, with the most urgent state
  (blocked, working, done) of the agents in this computer's worktrees on its branch, unless it may be from a fork
  (GitHub's `isCrossRepository` must be false; GitLab compares `source_project_id` with `target_project_id`).
- Show in Git log, beside Compare branches (under `TIGHT` an icon): the Git log at the PR's head commit, its Branch
  filter on the PR's branch here (`logRef`: origin's copy, else the local branch; the one at the head first). Each
  PR-list load reads `git worktree list --porcelain` and `for-each-ref` of the listed PRs' branches (`rail-view.js`
  `readHere`, `SAFE`, after `--end-of-options`; nothing fetched; an older read never replaces a newer). A fork's PR, or a
  branch not here: "This branch isn't on this computer." (no Git, no fetch). A branch here not at the head: one
  `for-each-ref --contains=<head>` asks which ref holds it; with none, "This branch here is behind the pull request.
  Fetch it to see the newest commit." Every branch name drawn goes through `shown`.
- Requests (`requests.test.js`, with the tests' stand-in `gh`): a PR open for 10 minutes made 160 `gh` calls (20 `pr
  list`, 120 GraphQL, 20 `pr view` for checks), 140 before checks. Counts of calls, not GitHub's rate-limit numbers.
- Limits. Checks: none on GitLab; 100 or more, or any of a kind or state not known, show nothing (gh's manual doesn't say
  whether `pr view` reads past 100); a push's show within about 30 s, once its diff has loaded, and hide while a diff
  waits on a selection, draft or picked commit; a PR opened while another's request is out waits for the next poll (up
  to 5 s), and a Refresh then is dropped. Viewed: no key; every push or Refresh hashes again; the tally waits for every
  mark; ticks on paths that left the PR stay until it leaves the 50; a mode or final newline alone isn't in a mark; two
  copies that each click before their `shared()` shows the other's save lose the earlier change (shown for up to 1 s);
  an untick back to a text this copy already knew holds only once `shared()` shows it; a failed marking run retries at
  the next 5 s sync, a stopped one waits for a push or Refresh; escaped text builds up to about 6 steps in one turn.
  Agents and the log: unknown fork status counts as a fork; they match by name, so a same-named local branch that isn't
  the PR's gets the mark, and when origin is a fork and the forge its parent, origin's branch counts (as for Compare
  branches); marks and refs can be 30 s old, and a failed read shows no button and no marks until one works; a row's
  agent lookup took 65–97 ms a draw in Bun at 1,000 worktrees; a commit here on neither branch, or a failed `--contains`
  read, says behind; a head over 1,000 commits below the branch's tip opens at the first row; the local compare
  header's branch names aren't escaped. Show in Git log uses the list's head until the diff or comments are read;
  "Conflicts with <base>" doesn't cut a long base name; the "isn't on this computer" or "behind" note stays until the
  button is clicked again; the narrow page has no Compare branches or Show in Git log; the header grows to three
  lines when the counts don't fit beside the buttons; the branches text shrinks to nothing on a full row.

## Excalidraw details

- ⌘C / ⌘X / ⌘V (`clipboard.js`): the selection with the text in its shapes as Excalidraw's clipboard JSON, so it
  pastes between drawings and with excalidraw.com; a paste gets fresh ids, joins text, arrow ends and groups among
  the copies, lands under the pointer; plain text pastes as a text element. The canvas stops these keys so Herdr's
  terminal copy/paste doesn't act on the agent's prompt too. Double-clicking an arrow or its label edits the label.
- Connecting (`connect.js`): four dots on a hovered or selected box, ellipse or diamond; a press on one draws an arrow bound there. ⌘+arrow is Excalidraw's
  flowchart: faded previews of copies 100 away, one more per press (a new direction starts over), stacked, centred
  and slid clear of other shapes as Excalidraw places them, each on a right-angle arrow; letting go of ⌘, ↵, a click
  or any other key adds them (one undo), Esc drops them, and they're never saved while showing. ⌥+arrow selects the
  connected shape that way; ↵ edits its words. While a new arrow is drawn, the shape its end will attach to has an accent outline.
- Under the drawing, the Agents graph's background (`backdrop.js`, its copy, kept equal by a test; `ground.js`): the
  same Settings rows, Grain, Background and Background strength. Plain patterns build in render from cached tiles;
  fading dots, gravity and topographic follow the boxes (rectangles, ellipses, diamonds, images; not arrows, words or
  frames around other boxes), build with their paths in a timer step of their own (topographic at full size ~15 ms,
  paths ~13 ms), slide with any pan since and hide while a zoom catches up. Ink: the panels' foreground.
- The library (`library-view.js`, ported from the retired Diagrams library: `library.js` sections, search, repo keys,
  trash; `store.js` the folder, `index.json` written compare-and-swap, fingerprints from one `stat` listing so only
  changed drawings are read; `preview.js` outline SVGs in one ink): a 680 × 640 movable window. This repo | Pinned |
  All | Trash, search, ↵ opens in the panel (or the big window without one; opened from the big window, its pick
  switches that window), ⌘S pin, ⌘R rename, ⌘K repos, ⌘⌫ trash; the selected row has buttons for each, Duplicate
  too. Trash lists deleted drawings (in `.trash/`) with the days left of their 30: Restore (↵; under a free name if
  the name was reused) or Delete forever (⌘⌫, asked twice). A drawing whose file is in the folder is never trashed. Herdr's global ⌘P / ⌘D are left alone. Choose
  folder… opens the mod's own folder picker (`props.picker`), which sends a drawing to the panel or a new tab; never
  `pane.split`. A drawing's repos: the index's, plus any it names in `appState.herdr_repos`.

## The port card

- The card (`port-card`, a 560px dialog sized by `lib.js` `cardHeight`: 308 owned, 338 orphan). Its words are
  decided in `ports/lib.js` (`ownerLines`, `stopFact`, `folderLabel`); the card only draws:
  - Title: kind icon, `:port` 15/600, process `muted`, the Esc chip.
  - Who, two lines: the program (500) and its space with the state on the right ("working", "needs you",
    "finished", "idle" in their colours), then what it's doing and the branch, or "Probably: it runs in this
    agent's scratchpad / worktree". For a server outside Herdr: "Claude app", "Codex in iTerm", "Started by a
    Claude session that has ended", "Started outside Herdr", then "in <worktree>" whole.
  - A `surface` box: the address with "This computer only" / "Your network" and copy, then the command in `dim`.
  - Folder (only when it isn't the agent's; a scratchpad reads "Claude scratchpad/…", home as `~`, cut from the
    start), Running ("2d 20h · N% CPU · size"; an orphan's age in `working` past an hour), Also on.
  - Buttons: Go to agent / Go to terminal, Stop, Open. The Stop question states the deciding fact and never a
    verdict: "Stop Python (pid 8035)? Its Claude session has ended. Closes :18791 and :18792."
  - Port discovery and the ownership recheck use `lsof` on macOS (`ps` for process details); non-Mac hosts use
    `mods/ports/ports_probe.py` (`ss` or `lsof` on Linux/WSL, `netstat` on native Windows).
  - Cancel is selected first. Before any stop attempt, confirm the PID still holds the port: on a failed check, refuse
    to stop; if the listener is gone, report it already stopped. Use `kill` on POSIX/WSL or `taskkill` on native Windows.
    Recheck every second for up to ten seconds. If still running, offer Retry and Force stop (`kill -9` or `taskkill /F`),
    both with the same ownership check. Docker listeners never get Stop.

## The PR window

- The window opens unkeyed (a keyed window reopens wherever it was last dropped) at the centre, 94% × 90% of the
  screen; ⤢ always opens it that big (a hand-made size only lasts until then).
  It's frameless, draws its own 10px border and shadow, and resizes from the right and bottom edges and that corner
  (Herdr can't place a window, so the left and top stay put), pressing gives it the keyboard so Esc still closes it,
  min 640×420, never past the screen; the size is kept in `shared("pr-review.wsize")`. A window `mod.open` puts up
  (agent-graph's deep link, the CLI) hands over to a centred one at once.

## The Git panel's Changes

- **The tabs.** The tab bar's Git button (`git-graph.svg`) opens `pr-review` with three tabs: Changes, Git log
  ([below](#the-git-log)) and Pull requests. The panel starts on Pull requests the first time, then on the last tab picked (`shared("git.last")`); a window
  starts on the tab it was opened from, with Changes' worktree unless the pane has left it. `Alt+Shift+R` (tabs-plus
  `gitKey`) opens the panel on Pull requests, switches to it (`shared("git.tab")`), or closes the panel if Pull
  requests already shows; `Alt+Shift+G` (`tabs-plus.git-changes`) does the same for Changes. A tab keeps what it has while the other shows; only what a text box or a drag was doing ends. Keys go only to the tab that shows.
- **Read-only.** Changes never asks Git to change anything. Herdr's own Changes, which commits every file
  (`git add -A`), isn't in the layout: its block, button and ⌘⇧G went, and `install.sh` moves an old ⌘⇧G
  (`RETIRED`) to this tab. Changes needs no forge: it works in a repo with
  no GitHub or GitLab remote, and never waits for one.
- **What it reads.** Every command starts with `READ` (`shared/git-read.js`): no optional locks, no index refresh, no
  fsmonitor, and `safe.bareRepository=explicit`. `git rev-parse --show-toplevel` in the focused pane's folder finds
  its worktree. In that worktree (or one picked), `git status --porcelain=v2 --branch -z --untracked-files=all
  --no-renames` lists the files and `git worktree list --porcelain` the picker's worktrees. Only the picked file's
  diff is read: `git diff HEAD`, or `--no-index` from `/dev/null` for a new file or a repo with no commits, with
  `SAFE_LINES`, `SAFE_DIFF` (`--no-color --no-ext-diff --no-textconv --submodule=short`), `a/` and `b/` prefixes
  and literal paths (`changes-lib.js` `diffOf`). So find has no All files. Each command has 10 s (`LIMIT_MS`); one
  still running 5 s after that is dropped with "Git didn't answer. Try again."
- **When.** Only while Changes is drawn: its tab picked, the panel showing with no window over it, and the Herdr
  window in sight. Otherwise it reads nothing, and a 1 s timer notices, so up to a second late. While it's drawn, a
  worktree on this computer is watched (`watchFolder`), and the changes within 150 ms of the first make one read.
  Every worktree is also read every 10 s (another machine's only that way: Herdr can't watch its folders).
- **Caps.** The worktree picker draws at most 200 rows (`PICKER_ROWS`; the open worktree takes the last if it's past
  them), then "N more", which counts every worktree not drawn, kept or not. At most 1,000 worktrees are kept
  ("Showing the first 1,000 worktrees"), always including the open one, and 1,000 files ("Showing the first 1,000
  files"). The highlight stays on the same worktree across any re-read of the list (every 10 s, and on file changes);
  it moves to the open one if its worktree is gone or pushed out of the drawn rows, and is cleared, with Enter doing
  nothing, if the open one is gone too (↑ and ↓ then start from the first drawn row). A status of more than about 10,000 rows (`MAX_NULS`) says "Too many changes to
  show here." A diff over 400,000 characters or 20,000 rows says "Too large to preview".

### Limits

- Filters people set up (Git LFS is one) run, a new file's clean filter included, which a plain `git status` doesn't run.
- In a partial clone, or a submodule that is one, Git may download what's missing.
- `safe.bareRepository` needs Git 2.38, on other machines too. Older Git ignores it, and nothing checks the version.
- A repo whose separate Git folder sets its own `core.worktree` loses Pull requests.
- More than about 10,000 rows says "Too many changes to show here."
- A link to a pipe is read, and bidi marks in a name show raw.
- `gh` and `glab` run Git without `SAFE`.
- While the Herdr window is out of sight, Changes reads nothing and says "Focus a terminal…" for up to 1 s, and Pull requests keeps polling.
- After a tab change, old buttons still work: Compare branches, the branch picker, ⇄ and tags.

## Jump

- **No prefix, typed.** Jump's rows as `s:` has them (its pick, New worktree included), then "Commits" with the best
  3 of the newest 1,000 (`matchCommits`) and "c: shows all N". Typing reads the commits once, as `c:` does, but only
  `c:` builds the older commits' file, so a plain search in a big repo never writes the whole history.
- **Sessions' matching** (`lib.js` `jumpRows`). A typed word ranks a row 0 when it starts a word of its names, 1
  inside its names, 2 when its letters fit in order inside one word of a name (`fuzzy.js`, the rule `c:` uses: `chk`
  finds "checkout"), 3 in its agent, what it's on or its state, 4 in its folder; the row takes its worst word.
  Agent, state and folder stay plain runs, so long "what it's on" text doesn't match loosely. Only a plain word of
  3+ letters matches in order: 2 are too loose (`pi`: "polish" would outrank an agent named pi), and a branch name
  like `feat/x` would match in pieces and take ↵ from "New worktree".
- **"new".** Herdr's worktree dialog makes a branch it's given at once, so "new" (on its way to "new worktree") adds
  "New worktree…", which gives no name: the dialog asks for one.
- **`c:`, one commit list.** The first time `c:` is typed, Jump reads the focused pane's repo (a panel's: its tab's terminal's) once, with the Git log's
  own command and parser (`shared/log-format.js`): the blank filter, HEAD and every worktree's head, the newest
  1,000 (the log's first read, so ↵ always finds the commit listed there); an unborn head (all zeros) isn't one. Every read starts with `READ`, so a repo
  whose committed files are also a Git folder runs none of its programs (`commits.test.js`). No repo under the
  pane, no commits, or a Git error is one plain row.
- **Matching** (`fuzzyHit`, Jump's `Alt+E` fuzzy rule). Each typed word must fit one word of the subject: the whole word,
  then its start, then inside it, then its letters in order from the word's first letter (`chk`: "check",
  "checkpoint"); never letters spread over several words. A commit ranks by its worst-fitting word; 4+ hex starting
  the ID ranks first, the author (same rule) last. The log's order within each. A match past the 24th character draws the subject from 12 before it, after "…". 200 rows are drawn, then "N more: keep typing": Jump draws every row it has.
- **↵.** It writes `git.goto` `{repo, machine, oid, at}` and shows the Git panel (`tabs-plus.prs`) if it's hidden or
  on another tab; with no Git panel in the layout it opens pr-review, which takes it in its window.
- **Older commits** (`older.js`). When the newest read is a full 1,000, Git writes the whole history (the same
  revisions, `--topo-order`), one `ID US author US date US subject` line a commit, to
  `${TMPDIR:-/tmp}/emergence-commits-<uid>/<repo>-<refs>.log` on the repo's machine. The folder is the user's own
  (`umask 077`, not a link, owned by them: a remote's `/tmp` is shared); each build writes its own `mktemp` file and
  moves it in, so two at once both leave the file whole. It's kept while the refs' fingerprint is the same, else
  rewritten, and that repo's other files removed. Once typing pauses 250 ms, one search at a time, of the subject
  only: fzf (fuzzy, `-i`, its best first, none of the user's `FZF_DEFAULT_OPTS`) when `command -v fzf` finds it, then
  `/usr/bin/grep -E -i` once per word for its letters inside one word or the word itself; else the same patterns
  without `-i` on a copy whose lines start with the subject lowercased (`LC_ALL=C`; `grep -i` is ~8x slower on macOS
  over the whole file). Either hands back at most 5,000 lines, the same set until then; Jump keeps those that fit
  the fuzzy rule (`fuzzyHit`) and aren't in the newest 1,000, ranked by it, then by newest author date, up to 200.
  At 5,000 lines the list ends "More may match: type more", since the two engines may then differ. Neither engine
  lowercases past ASCII, so a non-ASCII letter with a capital goes into grep's pattern as both (`(ä|Ä)`). The file is
  named after the repo's Git folder (`--git-common-dir`; the work tree on Git before 2.31) and the refs the log walks
  (`refs/heads`, `refs/remotes`, `refs/tags`, worktrees' heads), so all its worktrees share one; it's built only when
  Git has a commit past the newest 1,000 (`readCommits` `more`). 4+ hex is also looked up as an ID, at any age, and
  kept only when its ID starts with it (a branch named `face` isn't one). An answer for text no longer typed is never shown. Scripts are fixed strings;
  what's typed goes in as arguments, and only letters and digits (`wordsOf`) reach fzf or grep. ↵ on one sends
  `start: true`, so the Git log starts at it. Measured 2026-12-08: fzf 28 ms on 85,520 commits and 94 ms on 500,000;
  the file 0.9 s and 3.3 s. Its commands keep `exec`'s own 30 s limit. Not yet run on a remote machine.
- **Speed.** `render()` has ~100 ms: each commit's subject and author are split into words once, while
  `readCommits` reads them (a `WeakMap`), and a letters-in-order check skips the rest; 1,000 commits take 1–3 ms a
  keystroke with the JIT off.

## The Git log

- **What it is.** The Git panel's middle tab, read-only, with no key or forge: the repo of the worktree Changes shows.
  The newest 1,000 commits of every branch, remote branch, tag and worktree HEAD, in `--topo-order`, to 10,000.
- **Another mod's commit** (`git.goto` `{ repo: a worktree's top, machine, oid: a full ID, at }`, Jump's `Alt+E` then `c:`). The copy
  you see takes it: the Git window while it's open (the panel under it yields), else the panel, else a window when the
  layout has no panel. It opens the log with a blank filter on that commit (`openLog`), a frame later, so after any
  `git.tab` taken in the same draw; each is taken once and cleared a second later, like `git.tab`. A hidden panel
  doesn't show itself: the sender runs `tabs-plus.prs` first. A value that isn't a repo and a full commit ID is ignored.
  `start: true` opens it with Branch set to that commit instead, for one older than the log lists (any other `start`
  is ignored).
- **Its dividers** (`log-sizes.js`). In a window: the list (224 px until dragged, 160 to 400), the details (320, from
  240 to 560 while the log keeps 400) and the diff under the log (290, from 120 to the window's height less 300); in a
  panel from 1,100 px, the log beside the file (440, or the panel less 842, until dragged; then 320 to the panel less
  322, the file's least). Elsewhere (the window's two columns, a panel's over and beside), the pane under the log:
  the height the log leaves it until dragged, then 120 to the split's measured height (`on_size_change`) less 120.
  Each is a 4 px strip just inside the log's edge, with the resize cursor and a 24 × 3 px handle in the border colour,
  the muted text colour while hovered (`on_hover`, which can miss a departure) or dragged. The drag follows
  `on_window_mouse_move` anywhere in the window and ends on release, or at the next move with no button (a release
  outside the window). Only dragged sizes are kept, in shared `pr-review.log-sizes`, merged with what's there, so a
  panel never undoes a window's. Layouts still change at the defaults' widths (1,184 and 1,100 px), so a drag never
  changes the layout.
- **The picked commit's message** over its changes is one line (subject, short ID, Copy, Open, Compare, a chevron) until
  the chevron or the subject opens the body, author and branches; open or not is kept for every repo in shared
  `pr-review.log-message`. Beside the log (a window's three columns) it has its own column and is always open.
- **How it reads Git** (`log-read.js`). Every command starts with `READ`, as Changes' do, then `--no-replace-objects`, so
  it shows what's stored, not what `git replace` puts in its place. (A grafts file still counts: no option turns it off.)
  - The log is `git log -z --topo-order --decorate=full` with one format (`LOG_FORMAT`: ID, parents, author, dates,
    refs, `Co-authored-by` values, subject) whose fields end in NULs, so nothing a commit says can add a field, a row
    or a parent. `--decorate-refs` for HEAD, branches, remotes and tags, `--no-use-mailmap`, `--no-follow`,
    `--no-show-signature`, `-c trailer.separators=:` and `-c core.commentChar=#` keep a person's Git settings from
    hiding labels or co-authors, or changing what a filter matches.
  - Nothing typed can be read as an option. Text goes in `--grep=` and an author in `--author=` (both
    `--fixed-strings --regexp-ignore-case`), a date in `--since-as-filter=`, and a path after `--`, with
    `--literal-pathspecs` and `--full-history`. The Branch filter's refs are full names or full IDs, checked against a
    pattern, then turned into IDs by one `for-each-ref`; one that's gone is an error.
  - Then `rev-list --branches HEAD <worktree HEADs> --not --remotes` for Not pushed, `defaultBase` for the default
    branch, and `for-each-ref` for the Branch menu's refs, with `%(ahead-behind:)` in a window.
  - An answer is used only whole: one Herdr could have cut (at 8 MB, without saying so) or with the wrong number of
    NULs is an error. Parsing and counting each get a turn of their own, as Herdr stops a turn at 500 ms.
- **Worktrees** (`look`). `git worktree list --porcelain -z`, then for each worktree, four at a time: where it is
  (`rev-parse --is-inside-work-tree --git-dir --show-prefix`), whose it is (its `--git-common-dir` must be the log's
  own, in exactly the same text), and only then `git status --porcelain=v2 --branch -z --untracked-files=all` in its
  folder. `status` runs the programs in the config of whatever repo Git finds there, so the checks come first. One that
  fails a check, or whose status was cut off or printed a warning, is unknown: no label, no uncommitted row, and
  "Couldn't check N worktrees" over the list. Limits says what the checks can't catch.
- **The fingerprint.** look's `print`: every ref and its target, whether the repo is shallow, and each worktree's
  HEAD, branch and number of changed files. The log is read again only when the print, filter or limit changes, on
  Refresh, and when a look works after one that failed. It never reads `.git`'s objects, which conflict checks write.
- **The read lane** (`log-live.js`). Each copy has one read at a time. It waits 16 ms, looks, reads the log if the
  print says so, and repeats until nothing has changed; then Go to's search, then a picked commit's details. Only while
  the tab is drawn: picked, its panel showing with no window over it, and the Herdr window in sight.
  - It looks on Refresh, when the log shows again 5 s or more after the last look, and while it stays shown, after the
    longer of 5 s and 19 times the last look's time. Worktrees of one repo share its newest look.
  - Before each command, the read must still be wanted: the same worktree, print, filter, limit and Refresh. Once it
    isn't, nothing more starts, and nothing it found is kept.
  - With no command starting or ending for 35 s, it's lost: "Git didn't answer. Try again." While looks keep failing,
    the log is read every 30 s with the last print.
  - **Turns.** One copy runs at most four Git commands at once (`AT_ONCE`): the log's, the forge lookup's, the conflict
    checks' and Changes' folder check (the log's tab starts it too), 30 s each (`LIMIT_MS`; the folder check 10 s).
    Changes' status, worktree list and diff take no turn, so on its tab up to five can run at once, 10 s each.
- **First rows.** A repo's first read shows its rows before the Branch menu's refs, as a window's count of how far each
  branch is behind can take as long again. Until then the menu says "Loading the branches…" and no conflict check starts.
- **The forge.** Its own task beside the read, so a slow `gh` or `glab` holds up nothing: one at a time, once per repo
  and Refresh, while the log shows. `findForge` (its Git command waits its turn), GitHub's newest 100 merged pull
  requests for their labels, then the open ones (30 s) for labels, the Branch menu's Pull requests group (picked by a
  branch here at the head; else not clickable) and a window's list. It gives Open on the web; no step for 35 s is lost.
- **Drawing** (`log-draw.js`, `lanes` in `log-lib.js`). Rows are 28 px, drawn only on screen (`v_virtual_list`).
  - Lane 0 is only for the default branch while its newest commit is listed: the local branch's, else the remote's.
    "N behind" is still counted from the remote's. A branch keeps its lane down to the commit it joins, and only a
    commit's first 64 different parents get lines. Only 8 places are drawn: the last, dimmed, stands for every lane past
    it, so a row's work never depends on how many lanes are open.
  - Lane colours are `#d6d6da`, then `#92b4ff`, `#c3a5cc` and `#8dc0b6` in turn on a dark background, else the theme's
    `foreground`, `ansi4`, `ansi5` and `ansi6`. A merge is a ring with a muted subject. An uncommitted row's ring and lines are dashed.
  - Labels: a worktree's (its branch, or its folder when detached, with its agent's state), branches, merged then open
    pull requests, remote branches, tags, then Not pushed. At most three, then "+N" with the rest in its tooltip.
  - Text is cut at 300 characters, and control characters, bidi controls and line separators are written out as
    escapes, in rows, tooltips, details and errors.
  - Lines show with no filter or only the Branch filter. Any other filter, or text, leaves out parents: a dot, no lines.
- **Details** (`log-detail.js`), read only for a commit a person picked. `git show -s --format=%B` for the message,
  the row's author and `Co-authored-by` names (six, then "N more"; a log reads at most 20,000 such values),
  `for-each-ref --contains` for the branches that have it (six, then "N more"), and for each view
  `git diff <parent> <commit>` (`git show --root` for a first commit), with `SAFE_DIFF`. A merge of two parents is also
  read with `git show --remerge-diff` and `--attr-source=<the empty tree>`, so no merge driver or filter the repo's
  `.gitattributes` names runs. It shows as "Conflicts" first, only when it says something. Compare is
  `git diff <commit>`, and `status` to say new files aren't compared. The last 20 views and 20 details are kept.
- **Conflict marks** (`log-nav.js`, the window's list only). For each known worktree behind the default branch, and
  not at its commit: `hash-object` for the empty tree's ID, then `merge-tree --write-tree --quiet` with
  `--attr-source` (the repo's `.gitattributes` are ignored) and `--no-lazy-fetch` (it never downloads), then
  `--name-only` for the files, as the Git card does (`conflictsWith`). Two at a time, once per pair of commits, 200
  pairs' answers kept; one Git couldn't finish is asked again after Refresh. Uncommitted changes aren't included.

### Limits

- Load more stops at 10,000 commits ("The log stops at 10,000 commits."), and With an agent searches the newest 10,000.
  Lines aren't drawn for more than 5,000 rows or 10,000 parents. A typed filter is at most 10,000 characters. Over
  20,000 co-author values says "This log has too many co-authors to show."
- Not pushed lists at most 10,000 commits. It's left out in a shallow clone, with no remote, or if the remote branches
  changed while it read. A commit can be on the remote and still say Not pushed, if pushing it didn't update a remote
  branch here (a `--single-branch` clone, a push to a URL), or if many commits' dates are out of order.
- `git worktree list -z` needs Git 2.36 and `--since-as-filter` 2.37. Without `%(ahead-behind:)` (Git 2.41), only 50
  branches are counted. Conflicts needs `--attr-source` (2.40): older Git shows only the parents.
- The conflict mark needs Git 2.50 (`merge-tree --quiet`). The person's own `.git/info/attributes` still applies to
  the check, and a check writes loose objects to `.git`. At most 200 worktrees are checked, and pull request rows have
  no mark. A union merge driver can still show a Conflicts tab (its attribute is ignored).
- The worktree checks compare Git's own paths: a worktree is unknown if its repo's folder was renamed only in case or
  Unicode form, if its `.git` or `commondir` spells the folder another way, or with its own `core.worktree`. A `.git`,
  link or `commondir` leading to another of the repo's worktrees or Git folders gives that one's state, and with
  `extensions.worktreeConfig` its `config.worktree` programs run: `safe.bareRepository` stops them only when that Git
  folder is the worktree's own files, and not in one named `.git` or under `.git/modules` or `.git/worktrees`. `status`
  runs Git in submodules, as `git status` does. A swap between commands isn't caught, and a log opened where Git reads
  another repo (inside a committed Git folder, say) shows that repo's answers.
- The diff's font can draw ligatures ("=======" as ≡≡=): `font_ligatures` is for terminals; no text API turns them off.
- GitLab shows no merged pull request labels. Only GitHub's newest 100 merged ones, and 100 open ones, are labelled.
- A lost `glab` can overlap a `gh`: the lookup has no step between the two forges' `repo view` (30 s each), so it can
  be lost at 35 s while the second still runs, and a Refresh then starts another beside it.
- A menu lists 200 items; typing narrows it. A diff over 2,000,000 characters says "Too large to preview". Without a
  commit-graph, Load more takes about 1 s in a large repo; `git commit-graph write --reachable` made it 3 to 7 times faster on a 60,423-commit test repo.

## Usage's Overview and Compare tabs

- **Overview:** tiles for sessions, cost (and per day), agent commits (and cost per commit) and clean runs, each
  against the period before only when the history covers it (`tiles.before`). "Day by day" (weeks past a month):
  stacked areas by harness of sessions, cost or commits, straight with a dot per day up to a month, smooth beyond,
  a day label under each point up to two weeks. The year's calendar, its cells growing to fill the card (11 to
  18px), days outside the period grey at their level, its readout the period's totals and busiest day. "Where the
  spend went": the top four projects (scan.py's `where`: the repo's name, a removed worktree's repo, "temporary
  folder", "home folder") and the rest in one row, so it adds up to the Cost tile. "What the work was": all six
  kinds, and per harness its runs, cost per run and spend. "Where the tokens go", its legend on one row.
- **Compare:** kind-of-work chips and Same repos only; a success-vs-cost scatter (log x, dot size = runs, 95%
  interval line, each price under its own point); a model comparison table; the cost anatomy. "Strengths by kind
  of work" (`strengthsOf`): pairs with 10+ sessions, the six busiest. A grid of pairs by kind, each cell tinted by
  its clean-run rate, the best per column outlined; then a radar per pair with each kind's numbers beside it, two
  to a row. A kind needs 5 runs, else it's skipped (a gap in the shape, a dashed spoke), and best and weakest go by the low end of the rate's interval.

## The System popup

It uses segmented tabs (CPU, Memory, Disk), a 15px headline with a `dim` caption and a 6px meter (`accent`,
`working`, `blocked`), then "By agent" (32px rows: mark, branch, value; ≥ 1% CPU or ≥ 100 MB; click goes to the
agent), "Everything else" (`dim`), and "Top processes" (8: name, a `:port` chip unless it's an agent's own, owner
branch or —, value). Disk: free of total, then every worktree of the open terminals' repos by size (`du -sk`, one
at a time, 30 s each, kept 5 minutes in `shared("system.du")`; "…" until measured, "too big to measure").

## The status bar's context

`mods/status-plus/context.py` reads it (see its docstrings). Claude Code's point is an estimate, and its
auto-compactions here landed at 367–378K and 966–982K, with others scattered between, so it never goes red.

The context popup shows the bar's last answer and doesn't refresh while open. "Set by" limits: the project files are
the agent's working folder's, not its repository root's. `CLAUDE_CODE_AUTO_COMPACT_WINDOW` is read from the Claude
Code process's own environment (`ps eww`, that variable only) or a settings file's `env`, never Herdr's; `--autocompact`
isn't seen at all.
A per-model key in any file beats a top-level one in any file (inferred from Claude Code merging its files); a value
of `auto` means the default. omp's regex reads only `compaction:`'s own `thresholdTokens` / `thresholdPercent` (two
spaces in; `modelThresholds` isn't applied per model), and a `thresholdTokens` at or past the window gives omp's
default, as omp does. The 33k between the setting and the point is inferred.
Codex and pi have no "Set by" of their own: the popup shows their source line, which names the key. The bar's
tooltip is one line, what's left before it compacts (`~` on an estimate), or that where it compacts is unknown, then
"Click for details."; the Agents list's rows keep the longer one (the model, its effort and the source).

Limits: Codex's session is the rollout file its process holds open (`lsof`); that isn't tested against a running
Codex, and the field names come from a finished 0.169.1 rollout. `CODEX_HOME` and Codex profiles aren't read. pi's
session is known only when pi was started with `--session`; otherwise `ctx –`, never the folder's newest file. pi's
window comes from the pi-ai model list beside the `pi` on PATH; custom models (`~/.pi/agent/models.json`, which holds
keys) aren't read, so they show the used figure alone. Codex's and pi's figures stay at the last request's until
the agent replies after a compaction. A Claude Code pane parked on a background session (`parkedJobId`) reads that
session, as the Agents list does. Not tested: whether `~/.claude/sessions/<pid>.json` follows `/clear` and `/resume`. The bar reads again when the focused terminal changes, checked every 500 ms; a panel or mod pane (no
terminal) keeps the last figure. pi's `compaction.enabled: false` drops the line and says so; Claude Code's
`autoCompactEnabled: false` and omp's `compaction.enabled: false` aren't read yet: the line is still drawn where it
would compact.

The Agents list shows the same figure per agent (`context.py --sessions`, by the sessions agent-graph's
`subagents.py` found; the meter is `shared/ctx-meter.js` and `ctx-dots.js`). It reads inside the sub-agent scan's
task, so it runs at most every 10 s while the list shows: every 10 s while something works, else with each 30 s
refresh. Just after you switch to List, the figures can take that long to appear. An agent whose session or usage
isn't found shows nothing (the bar's `–` says why), as do sub-agents, ended agents and other machines. It reads
Claude Code and omp only, with each agent's working folder and pid, so its point is the bar's (the folder is the pane's
`cwd` first, where the bar takes the foreground process's; they're the same folder unless a program changed its own).

The model's name is Claude Code's model catalog cache (undocumented; the newest `cc` file that names it, else the id),
omp's and pi's id without its provider, and Codex's id; each is as of the last reply, so a switch shows only after the
next one. The effort is Claude Code's `effort` on that reply. omp's thinking level isn't shown: it is a separate
`thinking_level_change` record, often near the session's start and past the 4 MB read.
