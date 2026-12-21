# Changelog

## Fork changes (since upstream v0.7.0)

Summary of changes in [rizariaputrawira/emergence](https://github.com/rizariaputrawira/emergence) since upstream `v0.7.0`:

- **Windows & WSL support:** dynamic `settings().wsl` path and Python (`python`/`python3`) resolution (`shared/exec-path.js`), cross-platform `sysstats.py` for Linux/WSL (`/proc`, `ss`/`lsof`, `du`) and native Windows (Win32 `ctypes`, `netstat`, `shutil.disk_usage`), WSL/Windows copy-mode in `install.sh` with `HerdrManual` discovery and fork URL, and `scripts/sync-windows.sh` (+ `sync-windows.test.sh`).
- **Files panel (`mods/files-plus`, `Alt+Shift+F`):** Zed-style file explorer and editor with preview/pinned tabs, dirty draft preservation across workspace switches, Markdown Source/Split/Preview, inline image/SVG preview, right-click context menu, Cut/Copy/Paste clipboard, undoable Trash & Undo/Redo history, and Open in Default App / Reveal in File Manager.
- **Jupyter notebook previews:** The Files panel opens `.ipynb` files read-only in Source, Split, or Preview. Preview shows cells, saved text output, and PNG/JPEG plots without running a kernel. The Files toolbar's **-** and **+** controls scale text in notebook panes as well as Markdown and other editors.
- **Kanban panel (`mods/agent-kanban`, `Alt+Shift+B`):** five-column agent status board (**Needs you**, **Working**, **Waiting**, **Done**, **Idle**) with space filter, search, column toggles, Full/Summary cards, pinning, and terminal jump.
- **Quota sidebar section (`mods/quota`):** live **5h** and **7d** plan-quota bars pinned above Settings for OMP, Antigravity, Claude Code, and Codex, with multi-model grouping and a detail popup.
- **Antigravity (`agy`) harness:** added across Side chats, Usage analytics, and Quota.
- **Top bar & panel sizing (`mods/tabs-plus`):** grouped toolbar (**Code · Agents · Tools**), **Settings › Top bar panels** pin/overflow (`⋯`) toggles, and unified panel sizing / main terminal minimize-restore (`Alt+Shift+M`).
- **Side chats (`mods/side`):** require explicit `Alt+/` or Start button instead of auto-starting on tab click, plus WSL slot fixes.
- **Excalidraw (`mods/excalidraw`):** Windows/WSL & native Windows path/export support, default per-project `.excalidraw` folder, project-scoped folder picker with Windows Explorer dialog, tab close/delete actions, and UI/UX polish.
- **UI/UX & safety audit:** moved destructive sidebar/Ports shortcuts off `←`/`→` to `⌫`/`a`/`Shift+⌫`, added responsive narrow layouts, raised Emergence theme contrast, added keyboard navigation/ARIA roles/tooltips, unified platform-aware shortcut glyphs, and added a 2 MB PR diff cap.
- **Removed:** retired the Library tab and `mods/skills` mod (retaining Usage's Skills analytics tab and `skills/herdr-*` agent skills).

## v0.7.0 (2026-12-13)

- **Works with Claude Code, Codex, pi and omp:** the README says what Emergence reads from each harness, with Herdr's icon for each ([#181](https://github.com/shoaibkhanz/emergence/pull/181)).
- **pi agents in the Agents graph:** a pi agent shows its steps, cost and edited files, and its pi-subagents runs as sub-agent cards with live steps. The Agents list reads its context too ([#178](https://github.com/shoaibkhanz/emergence/pull/178)).
- **Codex agents in the Agents graph:** a Codex agent shows its steps, tokens and edited files, and its sub-agents, nested ones too ([#179](https://github.com/shoaibkhanz/emergence/pull/179)).
- **Background shells for omp and Codex:** the shells card, Claude Code's only until now, shows omp's and Codex's background commands, each with its command and the end of its output. pi has no background shells ([#180](https://github.com/shoaibkhanz/emergence/pull/180)).
- **Side chats for Codex:** ⌘⇧S on a Codex agent opens Codex's own fork of the conversation, read-only, on the model its last turn used ([#174](https://github.com/shoaibkhanz/emergence/pull/174)).
- **Pictures in a sub-agent's Files tab:** a PNG, JPEG, GIF, WebP or SVG is drawn as a picture, with its format, size and bytes ([#175](https://github.com/shoaibkhanz/emergence/pull/175)).
- **Changed pictures, before and after:** in Changes, the Git log and Pull requests, a changed PNG, JPEG, GIF or WebP shows Before and After side by side instead of "Binary file not shown." ([#176](https://github.com/shoaibkhanz/emergence/pull/176)).
- **Pictures in Skills:** a skill's PNG, JPEG, GIF, WebP or SVG shows as its picture ([#177](https://github.com/shoaibkhanz/emergence/pull/177)).
- **Fixes:** Usage counts what Codex runs through code mode (its commands, their failures and its commits) instead of one "other" tool ([#173](https://github.com/shoaibkhanz/emergence/pull/173)); an idle omp 19 agent no longer stays on Active with its finished sub-agents shown as working ([#172](https://github.com/shoaibkhanz/emergence/pull/172)).
- **Under the hood:** one picture reader is shared by every mod that shows a file; it reads only regular files up to 20 MB (an SVG up to 2 MB) and 50 million pixels, and keeps its copies in Herdr's own folder. A changed picture's two versions are read from Git by their whole id and checked against it. Usage's cache moves to version 9, so its first scan after updating reads each session once more.

## v0.6.1 (2026-12-12)

- **Background shells in the Agents graph:** shells a Claude Code agent left running (`run_in_background`, or a command moved to the background after its time limit) fold into a dashed "7 shells" card under it, named from the call that started them: how long each has been open, when it last wrote, which sub-agent started it, and whether it ran past its time limit. An idle agent with open shells stays on Active. Works with zsh, bash and sh ([#169](https://github.com/shoaibkhanz/emergence/pull/169)).
- **A shell's window:** click a shell (or ↵) for its whole command and the last 60 lines of its output, refreshed every 5 s while open; a shell that ends keeps what it wrote. ↵ there goes to its agent, which can stop it ([#170](https://github.com/shoaibkhanz/emergence/pull/170)).
- **A shell blinks while it's writing:** its ring blinks while it wrote in the last few minutes, and is still otherwise, so a busy dev server blinks and a quiet wait loop doesn't ([#170](https://github.com/shoaibkhanz/emergence/pull/170)).
- **Docs:** the README's sub-agent pictures show v0.6.0's step dots ([#168](https://github.com/shoaibkhanz/emergence/pull/168)).
- **Under the hood:** the sub-agent scan's cache moves to `subagents-3.json`, so the first scan after updating reads each transcript once more.

## v0.6.0 (2026-12-12)

- **Sub-agent steps show their state:** in a sub-agent's Steps, a dot's colour is the tool and its shape the state. A running step's dot is amber, a little bigger and breathing; a failed step is a red ✕ with its time; a step cut off shows a ring and "stopped". The Steps tab counts failures, and `f` jumps to the next one ([#166](https://github.com/shoaibkhanz/emergence/pull/166), [#167](https://github.com/shoaibkhanz/emergence/pull/167)).
- **Worktree keys in Spaces:** `n` new worktree, `o` open one, `r` rename. On a linked worktree, `r` renames its branch and the spaces that follow it ([#162](https://github.com/shoaibkhanz/emergence/pull/162)).
- **Close a space with ←:** on a space with no worktrees, after a Cancel-first confirm. Its terminals end; the folder stays ([#163](https://github.com/shoaibkhanz/emergence/pull/163), [#164](https://github.com/shoaibkhanz/emergence/pull/164)).
- **Keyboard after dialogs:** Esc in Herdr's worktree and rename dialogs gives the keyboard back to Spaces; a worktree you open takes it ([#162](https://github.com/shoaibkhanz/emergence/pull/162)).
- **ctrl-h** at the leftmost pane goes on to Spaces ([#161](https://github.com/shoaibkhanz/emergence/pull/161)).
- **Docs:** the README and Jump's pictures show ⌘E's commits and drawings ([#159](https://github.com/shoaibkhanz/emergence/pull/159), [#160](https://github.com/shoaibkhanz/emergence/pull/160)).

## v0.5.2 (2026-12-09)

- **Under the hood:** every mod sizes and places its popups, windows and full-window panels by Herdr's window through `shared/window-fit.js`, and turns window pixels into its own through the same zoom. Nothing looks different, except that Usage and the Git panel no longer go wrong with no zoom set, and the PR review window no longer opens off the left edge of a very small Herdr ([#157](https://github.com/shoaibkhanz/emergence/pull/157)).

## v0.5.1 (2026-12-09)

- **Words deep inside a drawing are found:** `d:` and the drawings window search up to 10,000 characters of a drawing's words, not the first 400, so a lecture's "Write a patch" at character 6,000 is found. Drawings read before keep their full words after one more read ([#156](https://github.com/shoaibkhanz/emergence/pull/156)).
- **⌘E fits a small window:** its popup is at most 880 × 580 and at most 92% × 88% of Herdr's window, so it no longer runs off the edges when Herdr is small; the list and the drawing's picture shrink with it ([#156](https://github.com/shoaibkhanz/emergence/pull/156)).
- **Under the hood:** sizing to Herdr's window (its size in a mod's own pixels, over the zoom) lives in one place, `shared/window-fit.js`; the drawings index stays under Herdr's 1 MiB read however much text the drawings hold ([#156](https://github.com/shoaibkhanz/emergence/pull/156)).

## v0.5.0 (2026-12-09)

- **⌘E finds more than sessions:** type a prefix to search one place: `s:` sessions, spaces and worktrees, `c:` the repo's commits, `d:` drawings. A preview of the picked row sits beside the list. With no prefix you search sessions first, then the best 3 commits and drawings. Every search uses one rule: letters in order inside one word, so `chk` finds "checkout" ([#137](https://github.com/shoaibkhanz/emergence/pull/137), [#141](https://github.com/shoaibkhanz/emergence/pull/141), [#143](https://github.com/shoaibkhanz/emergence/pull/143)).
- **Commits:** `c:` searches the newest 1,000 commits, and ↵ opens the Git log on the one you pick. In a big repo, "Older commits" lists the rest the same way, faster with fzf. `⌘↵` opens the commit in the Git window, `⌘O` opens its page on GitHub, GitLab, Bitbucket, Codeberg or Azure DevOps, and `ctrl-y` copies its ID ([#138](https://github.com/shoaibkhanz/emergence/pull/138), [#139](https://github.com/shoaibkhanz/emergence/pull/139), [#140](https://github.com/shoaibkhanz/emergence/pull/140), [#142](https://github.com/shoaibkhanz/emergence/pull/142), [#144](https://github.com/shoaibkhanz/emergence/pull/144), [#149](https://github.com/shoaibkhanz/emergence/pull/149)).
- **Drawings:** `d:` searches drawings by title, then by the words inside them, new ones too (an agent's, before the drawings window has seen it), and shows the drawing's picture. ↵ opens it in the Excalidraw panel, `⌘↵` in its own window ([#147](https://github.com/shoaibkhanz/emergence/pull/147), [#148](https://github.com/shoaibkhanz/emergence/pull/148), [#152](https://github.com/shoaibkhanz/emergence/pull/152)). Every drawing gets its picture: the drawings window draws the ones missing after each scan, and ⌘E asks for one an agent just made or changed, once the Excalidraw panel has shown since Herdr started ([#153](https://github.com/shoaibkhanz/emergence/pull/153), [#154](https://github.com/shoaibkhanz/emergence/pull/154)).
- **The drawings window:** drawings grouped by date, with tabs, a pane of actions for the picked drawing (its real picture, open, pin, file under a repo, export, trash), and marks for what's open and what an agent changed since you looked. Typing searches the words inside drawings too, and shows them under the title ([#129](https://github.com/shoaibkhanz/emergence/pull/129), [#132](https://github.com/shoaibkhanz/emergence/pull/132), [#133](https://github.com/shoaibkhanz/emergence/pull/133), [#135](https://github.com/shoaibkhanz/emergence/pull/135), [#146](https://github.com/shoaibkhanz/emergence/pull/146)).
- **One exporter:** the whole drawing or the selection, as the canvas shows it or on paper, saved to Downloads or copied. It works from the canvas card's Export ▾ and from the drawings window ([#130](https://github.com/shoaibkhanz/emergence/pull/130), [#131](https://github.com/shoaibkhanz/emergence/pull/131), [#134](https://github.com/shoaibkhanz/emergence/pull/134)).
- **Keys:** `ctrl-j`/`ctrl-k` move in ⌘E, and `ctrl-r` brings back your last search. The Keys window lists ⌘E's keys, and a test stops a global key from taking a key a mod handles itself ([#137](https://github.com/shoaibkhanz/emergence/pull/137), [#145](https://github.com/shoaibkhanz/emergence/pull/145)). Every Esc chip closes its window on a click ([#136](https://github.com/shoaibkhanz/emergence/pull/136)).
- **Under the hood:** ⌘E's commits and the Git log share what they walk and read first; showing a drawing in the drawings window no longer deletes another drawing's picture; dead and duplicated code goes from the drawings window and ⌘E ([#150](https://github.com/shoaibkhanz/emergence/pull/150)).

## v0.4.7 (2026-12-06)

- **Status bar as dots:** the agent's context shows its model and the dot meter alone, without "182k / ~367k of 1M"; memory and disk keep their icon and show 16 dots lit by the share used, in place of "12/16 GB" and "393 GB free". CPU keeps its figure. A click still opens the Context or System popup with the numbers ([#123](https://github.com/shoaibkhanz/emergence/pull/123), [#125](https://github.com/shoaibkhanz/emergence/pull/125)).
- **Welcome page:** a window that shows what Emergence adds opens once after an install or an update: six cards (each runs what its key runs, and ticks once tried), what your agents can now do, and setup checks for gh or glab, Graphviz and the theme ([#118](https://github.com/shoaibkhanz/emergence/pull/118), [#121](https://github.com/shoaibkhanz/emergence/pull/121)).
- **Hover cards sooner:** the Spaces hover card reads Git from 50 ms and opens at 250 ms, instead of 150 and 400 ([#113](https://github.com/shoaibkhanz/emergence/pull/113)). A space without Git gets a card too: its folder, its machine when it isn't this one, and its busiest agent with that agent's task ([#114](https://github.com/shoaibkhanz/emergence/pull/114)).
- **Exported SVG fits:** an exported drawing opened on its own fits the window, then zooms without limit (pinch or ⌃ scroll), scrolls or drags to move, and 0 shows the whole again. Placed in a page, Keynote or Figma it keeps its natural size ([#122](https://github.com/shoaibkhanz/emergence/pull/122)).
- **Agent skills:** herdr-orchestrate lets an agent start other coding agents in a tab you can watch and collect what they report, linked for every agent at install ([#117](https://github.com/shoaibkhanz/emergence/pull/117), [#119](https://github.com/shoaibkhanz/emergence/pull/119)). The Excalidraw skill teaches like an explainer (simple parts first, then the whole; every visual difference means one thing), and its converter draws arrowheads full size and `--check` catches small ones ([#120](https://github.com/shoaibkhanz/emergence/pull/120)).
- **Under the hood:** Usage keeps an exact record of each agent commit (SHA, branch, folder, PR), and a session's repo after its folder is gone, for measuring work that lands. Nothing visible changes yet ([#115](https://github.com/shoaibkhanz/emergence/pull/115), [#116](https://github.com/shoaibkhanz/emergence/pull/116)).

## v0.4.6 (2026-12-05)

- **Context colours:** the context in the status bar, the Agents list and the popup turns yellow at 80% of the compaction point, orange at 95% and red past it, for every harness; an estimate turns red too. With Claude Code's autoCompactWindow set, the point stays at that setting instead of moving to the full window ([#108](https://github.com/shoaibkhanz/emergence/pull/108)).
- **Context popup as a grid:** the popup shows the window as a grid of dots with a line at the compaction point, and a legend for what's used, what's left before it compacts and what lies past it ([#109](https://github.com/shoaibkhanz/emergence/pull/109)).
- **Git log commit message:** over a commit's changes the message folds to one line until you open it with the chevron or the subject; the choice is kept for every repo. Beside the log it keeps its own column, always open ([#110](https://github.com/shoaibkhanz/emergence/pull/110)).
- **Unreadable worktrees get the card:** a worktree or space whose Git can't be read (its folder was deleted, or its machine is away) shows its card with "Can't read its Git: the folder may be gone" instead of a plain tooltip ([#112](https://github.com/shoaibkhanz/emergence/pull/112)).
- **Delete permanently** moves from the Archive confirm to the Delete confirm: ← on a worktree with changes (or whose status can't be read) offers Delete permanently and Cancel instead of a toast; → only archives ([#100](https://github.com/shoaibkhanz/emergence/pull/100)).
- **Under the hood:** side chats drop the edit mode they never used; the graph backdrop, the lsof/ps reader and the task title are shared between mods instead of copied; duplicate and unused code goes from the Git panel, Ports, Jump, the port card and Emergence settings. Nothing visible changes ([#101](https://github.com/shoaibkhanz/emergence/pull/101), [#102](https://github.com/shoaibkhanz/emergence/pull/102), [#103](https://github.com/shoaibkhanz/emergence/pull/103), [#104](https://github.com/shoaibkhanz/emergence/pull/104), [#105](https://github.com/shoaibkhanz/emergence/pull/105), [#106](https://github.com/shoaibkhanz/emergence/pull/106), [#107](https://github.com/shoaibkhanz/emergence/pull/107)).

## v0.4.5 (2026-12-04)

- **Git log divider handles:** every divider in the Git log, the one between the log and the commit under it included, shows a small handle and drags; the sizes are kept ([#95](https://github.com/shoaibkhanz/emergence/pull/95)).
- **Git log in a narrower panel:** it stays stacked (the log over the picked commit, its file list beside the diff) down to 480 px instead of 760 px, and drills down only under that; widening the panel again undoes the drill-down. Pull requests and Changes still drill down under 760 px ([#96](https://github.com/shoaibkhanz/emergence/pull/96)).
- **Enter into a commit's files:** in the Git log, ↵ on a commit moves the keys into its files at every width, where ↑ ↓ move between files; Esc brings them back to the commit ([#97](https://github.com/shoaibkhanz/emergence/pull/97)).

## v0.4.4 (2026-12-04)

v0.4.3 was never tagged; its changes are here.

- **Long lines wrap** in every diff (Pull requests, Changes and the Git log's file view), on by default. A button after Find turns it off for all three, and lines scroll sideways again ([#87](https://github.com/shoaibkhanz/emergence/pull/87)).
- **Git log arrows:** with a file open under a commit, ↑ and ↓ move between the files, not the commits ([#85](https://github.com/shoaibkhanz/emergence/pull/85)).
- **Git log dividers drag:** the four dividers between its columns resize them, and the sizes are kept ([#89](https://github.com/shoaibkhanz/emergence/pull/89)).
- **Delete worktrees** (Clean up…, ⇧← and right-click) lists only the worktrees of the repo it's opened from ([#86](https://github.com/shoaibkhanz/emergence/pull/86)).
- **No hover text** on the status bar's items or the Agents list's context; the top row's buttons still show their shortcuts ([#82](https://github.com/shoaibkhanz/emergence/pull/82)).
- **README:** shorter and clearer, and preview.png shows today's buttons and sidebar ([#83](https://github.com/shoaibkhanz/emergence/pull/83), [#81](https://github.com/shoaibkhanz/emergence/pull/81)).
- **Under the hood:** a hidden panel stops asking to redraw four times a second; Full size moved into the tab bar's mod; code that was copied by hand between mods is now shared; the Git log's and Changes' diffs take options instead of patches; a test setup that let one test's reads reach the next is fixed ([#91](https://github.com/shoaibkhanz/emergence/pull/91), [#88](https://github.com/shoaibkhanz/emergence/pull/88), [#84](https://github.com/shoaibkhanz/emergence/pull/84), [#92](https://github.com/shoaibkhanz/emergence/pull/92), [#90](https://github.com/shoaibkhanz/emergence/pull/90)).

## v0.4.2 (2026-12-03)

- **README:** pictures of the context in the Agents list and in the status bar; pictures of features that didn't change are back to their earlier versions ([#79](https://github.com/shoaibkhanz/emergence/pull/79)).
- **Faster checks:** CI runs on Ubuntu with the tests in parallel, about 2 minutes instead of 10; a macOS job tests the installer under the Mac's own bash when the installer changes. `scripts/verify.sh` runs the tests in parallel too ([#78](https://github.com/shoaibkhanz/emergence/pull/78)).

## v0.4.1 (2026-12-03)

- **Context popup, simpler:** the Compact at choice is gone; it only copied a command to paste into Claude Code. The popup still shows the tokens used, the window with a tick where the agent compacts, and which setting in which file sets that point, so you change it in your harness's own settings ([#74](https://github.com/shoaibkhanz/emergence/pull/74)).
- **README:** every picture retaken for v0.4, a new Git log picture and one of the context popup, and the wording brought up to date: the Git panel in place of PR review, Herdr's own Changes gone ([#75](https://github.com/shoaibkhanz/emergence/pull/75), [#76](https://github.com/shoaibkhanz/emergence/pull/76)).
- **Settings:** the Side by side diffs hint says what v0.4.0 does: in a panel it needs about 800 px of diff ([#75](https://github.com/shoaibkhanz/emergence/pull/75)).

## v0.4.0 (2026-12-03)

- **Git log, wide:** from about 1,100 px (Full size, or the sidebar hidden) the picked commit's file gets its own full-height column on the right; the commit's message, branches and file tree sit under the log. Long branch lists wrap instead of being cut ([#64](https://github.com/shoaibkhanz/emergence/pull/64), [#70](https://github.com/shoaibkhanz/emergence/pull/70)).
- **Pull requests at the panel's width:** with a PR open, its files sit beside the diff and the PR list steps aside until about 1,040 px; ⌘\ or its button brings the list back ([#68](https://github.com/shoaibkhanz/emergence/pull/68)).
- **Side by side where it fits:** in a panel, diffs show side by side only when the diff has about 800 px; the window keeps the old rule ([#69](https://github.com/shoaibkhanz/emergence/pull/69), [#71](https://github.com/shoaibkhanz/emergence/pull/71)).
- **Nothing unsent goes missing:** a half-written comment, reply, edit or search stays on screen with the keyboard when the panel changes width, and leaving a PR for the list and coming back keeps what you were writing ([#66](https://github.com/shoaibkhanz/emergence/pull/66), [#71](https://github.com/shoaibkhanz/emergence/pull/71)).
- **Fix:** after Herdr restarts, a side chat no longer fails with "a live terminal is already named side-1"; it reuses the slot's host ([#72](https://github.com/shoaibkhanz/emergence/pull/72)).

## v0.3.0 (2026-12-03)

- **Context in the status bar:** the focused agent's context, beside CPU and memory, for Claude Code, Codex, omp and pi: the model, a dot meter, and what it has used against where it compacts, such as `254k / ~367k`. The hover text says how much is left. Where the session or its compaction point can't be read exactly, it shows `–` rather than guess ([#56](https://github.com/shoaibkhanz/emergence/pull/56), [#58](https://github.com/shoaibkhanz/emergence/pull/58), [#62](https://github.com/shoaibkhanz/emergence/pull/62)).
- **Context details:** click the meter for the numbers, a bar with the compaction point marked, what set that point, and for Claude Code a **Compact at** choice that copies its `/autocompact` command. Nothing is changed for you ([#57](https://github.com/shoaibkhanz/emergence/pull/57), [#65](https://github.com/shoaibkhanz/emergence/pull/65)).
- **Agents list:** each agent shows how much of its context it has used, the same figure as the bar ([#60](https://github.com/shoaibkhanz/emergence/pull/60)).
- **Changed:** Herdr's own Changes block and its button are gone from the layout; ⌘⇧G opens the Git panel's **Changes** instead. An existing install moves ⌘⇧G over when you next install, and keeps a ⌘⇧G you set yourself ([#63](https://github.com/shoaibkhanz/emergence/pull/63)).

## v0.2.0 (2026-12-03)

- **Sidebar:** open or hidden with ⌘B (the rail and dots sizes, and ⌘⌥B, are gone), sections that fold, a filter with expand and collapse for Spaces, and a Git card for the space or worktree you point at ([#46](https://github.com/shoaibkhanz/emergence/pull/46)).
- **Git panel:** ⌘⇧R now opens **Git** (it was PRs), with three tabs: **Changes**, what the focused terminal's worktree hasn't committed, read-only ([#48](https://github.com/shoaibkhanz/emergence/pull/48)); a **Git log** with branches, merges and each commit's changes ([#51](https://github.com/shoaibkhanz/emergence/pull/51)); and Pull requests.
- **PRs:** checks and conflicts with the base (GitHub only), Viewed ticks (kept on this computer), the agents working on a pull request's branch, and Show in Git log ([#52](https://github.com/shoaibkhanz/emergence/pull/52)).
- **Comments go where you pressed:** a comment, reply, edit, delete or resolve goes to the forge, project and pull request it was pressed on, also in a repository with both a GitHub and a GitLab remote; a failed one says so ([#48](https://github.com/shoaibkhanz/emergence/pull/48)).
- **Changed:** PR review refuses a GitHub or GitLab address with a port or a subfolder, and says so.
- **Safer deletes:** the bulk Delete skips worktrees with uncommitted changes, a failed check, or commits on no branch, and says how many and why. The delete dialogs say how many commits no branch keeps. A double-click never confirms a delete. A worktree's git-ignored files still go with it ([#50](https://github.com/shoaibkhanz/emergence/pull/50)).
- **Git folders committed inside a repo:** Spaces, the delete checks, the Git card and the Git panel refuse one (needs Git 2.38). Other reads don't, so this doesn't make an untrusted folder safe ([#50](https://github.com/shoaibkhanz/emergence/pull/50)).
- **Fixes:** the Agents graph shows a background session's sub-agents ([#47](https://github.com/shoaibkhanz/emergence/pull/47)); clicking a space no longer flashes a border on the first one ([#53](https://github.com/shoaibkhanz/emergence/pull/53)); the Side button starts the agent's side chat ([#54](https://github.com/shoaibkhanz/emergence/pull/54)).

## v0.1.0

- **Agents (⌘⇧A):** every agent across your spaces, its state and sub-agents, as a list and a graph.
- **Jump (⌘E):** go to any agent, tab or space by typing.
- **Side chats (⌘⇧S):** ask an agent something on the side without interrupting it.
- **PRs (⌘⇧R):** review pull requests in Herdr: diff, threads, comments and replies, on GitHub and GitLab.
- **Usage (⌘⇧U):** what your agents have used, over time.
- **Excalidraw (⌘⇧E)** and **Library (⌘⇧K)**.
- **Sidebar:** Spaces, Inbox, Ports and Side chats; **Settings (⌘⌥,)**, the **status bar** and the **theme**.

**Known issue, fixed in v0.2.0:** with both a GitHub and a GitLab remote, a PR comment can go to the other project.
