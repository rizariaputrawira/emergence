# Emergence

**Run many coding agents at once without losing track of them.** Emergence is a [Herdr](https://herdr.dev) layout that
shows which agent needs you, what each one did and what it cost. You can question and review their work without
leaving Herdr.

> **Fork notice:** This repository ([rizariaputrawira/emergence](https://github.com/rizariaputrawira/emergence)) is a cross-platform (**macOS, Linux, Windows + WSL, and native Windows**) fork of [shoaibkhanz/emergence](https://github.com/shoaibkhanz/emergence). It adds a Zed-style **Files** panel, **Kanban** board, live **Quota** plan bars, **Antigravity (`agy`)** support, **Top bar** customization & unified panel sizing, and removes the retired **Library** (`mods/skills`) panel.

## Works with Claude Code, Codex, pi, omp and Antigravity

Every part that reads an agent's work reads your local logs (and runs across **macOS, Linux, Windows + WSL, and native Windows**):

| | Claude Code | Codex | pi | omp | Antigravity |
|---|---|---|---|---|---|
| [Agents](#agents-altshifta): sub-agents, their steps and edits | Task and Agent | spawn_agent | pi-subagents, forks too | task | — |
| Background shells | Bash calls | exec sessions | none in pi | services | — |
| Cost | estimated, or the API's | tokens only: Codex records no cost | its own figure | its own figure | usage & plan quota |
| Context left, in the status bar and the Agents list | ✓ | ✓ | ✓ | ✓ | — |
| [Side chats](#side-chats-altshifts--alt) | plan mode | read-only sandbox | read-only tools | asks before writing | plan mode |
| [Usage](#usage-altshiftu) | ✓ | ✓ | ✓ | ✓ | ✓ |
| [Quota](#sidebar) (5h & 7d plan bars) | ✓ | ✓ | — | ✓ | ✓ |

OpenCode works in side chats and Usage too. The [Inbox](#sidebar), [Kanban](#kanban-altshiftb), and [Jump](#jump-alte) work with any agent Herdr knows.

## Install

Tell your Herdr agent:

> Read ~/.config/herdr-app/AGENTS.md, then add this layout by running its install.sh: https://github.com/rizariaputrawira/emergence

Or run it yourself:

```sh
curl -fsSL https://raw.githubusercontent.com/rizariaputrawira/emergence/main/install.sh | bash
```

It clones to `~/code/emergence` (`EMERGENCE_DIR` moves it), links every mod (or copies them on Windows/WSL into `%USERPROFILE%\.config\herdr-app\`), the optional theme and the [agent skills](#agent-skills)
(into `~/.claude/skills` and `~/.agents/skills`), adds the [keys](#keys) and switches to the `emergence` layout (`Ctrl+Shift+L` on Windows/Linux, `⌘⇧L` on macOS cycles back). Old
copies of its mods move to `~/.config/herdr-app/replaced/` (credit to upstream [shoaibkhanz/emergence](https://github.com/shoaibkhanz/emergence)).

Needs Herdr 0.1.15+, `git` and `python3` (`python` on native Windows). Pull requests need `gh` or `glab`; agents' Excalidraw drawings need Graphviz
(`brew install graphviz` on macOS, `apt install graphviz` on Ubuntu/Debian, or `winget install Graphviz.Graphviz` on Windows). fzf (`brew install fzf` / `apt install fzf` / `winget install junegunn.fzf`) is optional: it makes [Jump](#jump-alte)'s search of a big repo's older
commits faster (about 0.1 s a search in PyTorch's 85,000 commits). Without it, `/usr/bin/grep` finds the same commits in
the same order, more slowly (about 0.5 s there).

### Windows & WSL support

Emergence mods dynamically follow Herdr's **Windows vs WSL** dropdown (`settings().wsl` via `shared/exec-path.js`), automatically converting drive (`C:\...`) and WSL UNC (`\\wsl.localhost\...`) paths and selecting `python3` (WSL/POSIX) or `python` (native Windows).

When developing from WSL or Git Bash on Windows (where Herdr uses copied mod folders in `%USERPROFILE%\.config\herdr-app\mods\`), run:

```sh
bash scripts/sync-windows.sh        # sync changed mods, run herdr-app.exe check, and reload emergence
bash scripts/sync-windows.sh --all  # sync every mod
```

## What it's for

| When | Do this |
|---|---|
| Several agents are running and one is stuck | **Alt+Shift+I** goes to the [Inbox](#sidebar): every agent waiting on you, newest first |
| You want every agent in columns by status | **Alt+Shift+B** opens [Kanban](#kanban-altshiftb): Needs you, Working, Waiting, Done, Idle |
| You want to browse, edit, or preview repo files | **Alt+Shift+F** opens [Files](#files-altshiftf): Zed-style explorer, Markdown preview, and Open in Default App |
| A sub-agent says it's done, and you want proof | **Alt+Shift+A**, then open it: [every step, failure and file it edited](#agents-altshifta) |
| You have a question, but the agent is busy | **Alt+/** starts a [side chat](#side-chats-altshifts--alt) that knows its conversation (**Alt+Shift+S** opens the panel without auto-starting) |
| An agent's branch or PR is ready | **Alt+Shift+R** [reviews it](#git-altshiftr), with inline comments, beside the agent's terminal |
| You want every agent's branch and worktree in one picture | The [Git log](#git-altshiftr) draws them in one tree, uncommitted work included |
| You're choosing a harness, model or skill | **Alt+Shift+U** compares their [cost, commits and clean runs](#usage-altshiftu) on your own work |
| You want live 5h & 7d plan quota bars at a glance | Check **Quota** in the [sidebar](#sidebar) above Settings |
| You want a full-width panel over the terminal | **Alt+Shift+M** toggles [full-width panel / Show terminal](#top-bar--panel-sizing-altshiftm) |
| You're juggling tabs, agents and worktrees | **Alt+E** [finds any of them](#jump-alte) and shows what each agent is on; type "needs you" to see who's waiting |
| Merged worktrees are piling up | **Clean up…** in the [sidebar](#sidebar) ticks them for you to delete |
| Something is using a port | [Ports](#sidebar) shows what started it, which agent if it was one, and can stop it |
| You want to know how a branch stands without opening it | Point at it in the [sidebar](#sidebar): what's not committed or pushed, and whether it would conflict |
| You want the whole window for the work | **Ctrl+Shift+B** hides the [sidebar](#sidebar), and the tab bar still says how many agents need you |
| You want another agent's take, or several at once | Ask your agent: it [starts them in a tab you can watch](#agent-skills), waits, and reads what they did |
| It's easier to draw it | **Alt+Shift+E** opens a [whiteboard](#excalidraw-altshifte) you and your agents both draw on |

## What you get

Screenshots below use made-up data from the base layout and the optional [Emergence theme](#theme) (some show macOS key glyphs from upstream; newer fork views such as Files, Kanban, Quota, and the updated top bar will be refreshed later).

### Top bar & panel sizing (Alt+Shift+M)

The top-right toolbar groups panels into three zones separated by hairline dividers: **Code** (`Files · Git`), **Agents** (`Kanban · Agents · Side`), and **Tools** (`Excalidraw · Usage`), followed by **Keys** (`Alt+Shift+/`), **Settings** (`Alt+Shift+,`), and OS window controls.

- **Top bar panels & `⋯` overflow menu:** In **Settings › Top bar panels**, any panel can be unpinned into a compact `⋯` menu while keeping its `Alt+Shift+*` shortcut and per-space panel memory. Opening a hidden panel still highlights its pill in the bar while active.
- **Unified panel sizing (`Alt+Shift+M`):** One control beside the panel buttons adapts to the active panel:
  - For wide-capable panels (`Files`, `Git`, `Kanban`), clicking it opens a menu to switch between **Split view**, **Wide (beside terminal)** (which hides the sidebar), and **Full width (hide terminal)**.
  - For other panels, clicking it toggles **Full width (hide terminal)** directly.
  - When the terminal is hidden, a **`Show terminal`** pill appears and clicking a tab, switching spaces, or jumping to an agent automatically restores the terminal (and any sidebar hidden by Wide).

### Files (Alt+Shift+F)

A Zed-style file explorer and editor in the side panel (`mods/files-plus`):

- **Preview vs pinned tabs:** Single-click opens a preview tab (italic); double-click pins it; dirty tabs stay open, preserve unsaved drafts across workspace switches, and save atomically with `Ctrl+S` (with conflict detection and Cancel-first delete confirmation).
- **Markdown, images & SVG:** Toggle Markdown files between **Source**, **Split**, and **Preview**; inspect PNG, JPEG, GIF, WebP, and SVG files inline.
- **File tree & context menu:** Filter files, create new files/folders, rename, cut/copy/paste via clipboard, undoable Trash (`Delete (Undoable)`) vs Cancel-first Permanent Delete, Undo/Redo file-operation history, copy paths, and **Open in Default App** / **Reveal in File Manager** across macOS, Linux, WSL, and native Windows (SSH remote workspaces stay read-only).

### Kanban (Alt+Shift+B)

Every agent arranged in five status columns (`mods/agent-kanban`): **Needs you**, **Working**, **Waiting** (parent agents with active working/blocked sub-agents), **Done**, and **Idle**.

- Filter by current space or all spaces, search by name/branch/task, toggle column visibility chips, switch between **Full** and **Summary** cards, pin cards, and click any card to jump straight to its terminal (restoring a minimized terminal if needed).

### Welcome

Opens once, the first time Herdr starts after you install or update, and never takes the keyboard from what you're
typing. Six cards to try, each with your own key; each ticks the first time you really use it, by key, button or
the card. Beside them: what the [agent skills](#agent-skills) let your agents do, with a prompt to copy and the agents
found on this machine, and the setup still missing (`gh` or `glab` for pull requests, Graphviz for drawings, the theme,
with a button to turn it on). Nothing goes online. **Settings › Welcome** opens it again.

### Agents (Alt+Shift+A)

![Agents panel](docs/images/agents.png)

Every agent in one tree: repo → worktree (with its PR) → agent → sub-agents. Red is blocked, amber working, green done.

- Cards show tool calls and cost (⚒ 22 · ≈ $1.44; ≈ is an estimate at API prices). A worktree totals everything under
  it, and ✎ counts the files a sub-agent edited.
- Finished sub-agents fold into "4 earlier sub-agents"; ← / → fold any card.
- Background shells an agent left running fold into a dashed "7 shells" card: Claude Code's background Bash calls,
  omp's services and Codex's background commands (pi has none). It shows how long each has been open, when it last
  wrote (it blinks while it's writing), and which sub-agent started it. Click one for its whole command and the end
  of its output (for Codex, which keeps no output file, the last output Codex read); ↵ there goes to the agent, which
  can stop it.
- **Active | All** (`A`) filters, and **Graph | List** switches the view. The list adds each agent's context
  (`69%` to compacting).
- Click an agent to jump to it, or a PR to review it.

![The Agents list: each agent row shows a small context meter and the percentage to compacting](docs/images/agents-list.png)

<table>
<tr>
<td width="50%"><img src="docs/images/subagent-overview.png" alt="A sub-agent's overview"><br><b>Overview.</b> Its task, result, time, tokens and cost.</td>
<td width="50%"><img src="docs/images/subagent-steps.png" alt="A sub-agent's steps, with a failed test"><br><b>Steps.</b> Every call, with the failure and its output.</td>
</tr>
</table>

![A sub-agent's files: the one it edited, as it is now](docs/images/subagent-files.png)

Click a sub-agent (or ↵) for **what it did**: an **Overview** (task, result, run time, tokens, model, cost, kinds of
work), its **Steps** on a timeline (failures in red, counted on the tab; f jumps to the next; Space shows a step's command and output), and its **Files**,
edited or read, with the selected one shown as it is now (a PNG, JPEG, GIF, WebP or SVG as its picture). **Go to agent** (↵)
jumps to the agent that started it.

When an agent ends, its sub-agents stay under an **· ended** card for Settings' Sub-agent history (1 day, 3 days or
1 week). Transcripts are read when you open them and never stored.

### Jump (Alt+E)

One key to every tab, agent and worktree, and the repo's commits and your drawings, from anywhere in Herdr, even
outside the `emergence` layout.

![Jump: recent tabs, then every space with its agents and worktrees, and a preview of the one picked](docs/images/jump.png)

- **Go back**: `Alt+E` ↵ returns to your last tab. Your last three tabs are at the top.
- **See what's happening**: every space and its tabs. Each agent shows what it's on and for how long: "working 12m",
  "needs you 3m".
- **Find anything**: type part of a name, branch, agent or task. Type **needs you** for the agents waiting on you:

  ![Jump filtered to "needs you"](docs/images/jump-needs-you.png)
- **Open a worktree**: worktrees with no open space are listed too, and archived ones show up as you type.
- **Start a worktree**: type an unused branch name, or "new".
- **See before you go**: the row you're on is previewed on the right: its agent, state, what it's on, branch and
  folder.
- **Search one place**: type a prefix first: `s:` sessions, spaces and worktrees, `c:` commits, `d:` drawings. Names
  and commit subjects match fuzzily within a word: `chk` finds "checkout", "check" and "checkpoint", never letters
  spread over several words. With no prefix, you search sessions, spaces and worktrees, and the best 3 commits and
  drawings follow them.
- **Commits** (`c:`): the newest 1,000 commits of the repo you're in, with the picked one's author, age and branch.
  ↵ opens the Git log on it, `Ctrl+Enter` (`⌘↵` on macOS) the Git window, `Ctrl+O` (`⌘O`) its page on GitHub, GitLab, Bitbucket, Codeberg or Azure
  DevOps. In a bigger repo, "Older commits" lists the rest the same way (faster with [fzf](#install)):

  ![Jump's c: listing the repo's newest commits, with the picked one's ID, author, age and branch](docs/images/jump-commits.png)
- **Drawings** (`d:`): drawings by title, then by the words inside them, shown beside the title; new ones too (an
  agent's, before the drawings window has seen it). The preview is the drawing's picture. One an agent just made or
  changed gets its picture in a second or two, once the Excalidraw panel has shown since Herdr started; before that you
  see its outline. ↵ opens it in the Excalidraw panel, `Ctrl+Enter` (`⌘↵`) in its own window:

  ![Jump's d: finding "retry" inside the rate-limits drawing, with the drawing's picture](docs/images/jump-drawings.png)
- **Keys**: `↑`/`↓` or `ctrl-j`/`ctrl-k` move, `Ctrl+Enter` (`⌘↵`) opens a commit or drawing in a window, `Ctrl+O` (`⌘O`) opens a commit's
  web page, `ctrl-y` copies a commit's ID, a session's branch or a drawing's path, `ctrl-r` brings back your last
  search.

Unnamed tabs take their branch's name.

### Side chats (Alt+Shift+S · Alt+/)

Ask "why did you choose this?" without interrupting the work. A side chat is a second agent that starts with the
first one's conversation. Nothing you type there reaches the original.

- `Alt+Shift+S` or the **Side** button opens the Side panel and focuses an existing chat if one is running — it **never auto-starts a new agent** on tab click so tokens aren't spent unintentionally.
- Press `Alt+/` (or click **Start side chat** / **`+`** in the Side header) to explicitly start a new side chat for the focused agent.
- Works with Claude Code, Codex, OpenCode, pi, omp, and Antigravity (`agy`). OpenCode and pi may pick the folder's newest session.
- It answers rather than edits: Claude Code starts in plan mode, Codex in its read-only sandbox (it asks before writing),
  OpenCode uses its plan agent, pi gets read-only tools, omp asks before writing, and Antigravity starts in plan mode.
- Up to six at once. Each keeps running after you close the panel, until you end it with ✕.

### Git (Alt+Shift+R)

![The Git panel's Pull requests tab, beside the agent's terminal](docs/images/prs.png)

The **Git** button opens three tabs: **Changes**, **Git log** and **Pull requests**. `Alt+Shift+R` goes to Pull requests and
`Alt+Shift+G` to Changes; pressed on its own tab, the key closes the panel. In all three, a changed PNG, JPEG, GIF or WebP shows
as its two pictures, before and after, side by side (for repos on this computer; a pull request's version you haven't
fetched says so). An SVG's change stays a text diff.

**Changes** shows the focused terminal's worktree's uncommitted files and their diffs, with find (`Ctrl+F`). The picker at
the top switches worktree and says who's working in each.

![The Git log: every branch, worktree and tag of the repo in one tree, with a row for each worktree's uncommitted changes](docs/images/git-log.png)

**Git log** draws every branch, remote branch, tag and worktree of the repo in one tree, up to 10,000 commits
(**Load 1,000 more**).
- A dashed "Uncommitted changes, N files" row shows each worktree's uncommitted work and its agent; click it for
  Changes.
- Labels mark branches, tags, open pull requests, the pull request a commit was merged as (GitHub only), and "Not pushed". A small
  robot marks commits an agent co-authored.
- Filter by **Branch**, **Author** (or **With an agent**), **Date** and **Path**, or type text or a commit ID and **Go to** it.
- Pick a commit for its changes, under the first line of its message (the chevron opens the rest, with its authors and
  branches), with a **Conflicts** view for a hand-fixed merge. Copy
  its ID, open it on GitHub or GitLab, or compare it with your files. In a wide panel (usually **Full size**), the picked
  file gets its own column.
- Its own window (⤢) lists each worktree and branch, how far behind the default branch it is, and which would conflict.
- Drag a divider (each has a small handle) between the columns, or over the pane under the log, to resize them; the sizes are kept.

**Pull requests** compares two branches you pick (`branch ▾ vs main ▾`; the branch you're on includes its uncommitted
changes), or searches the repo's GitHub PRs or GitLab merge requests (Open · Closed · All). Either opens a file tree
and unified or side-by-side diffs, long lines wrapped or scrolling sideways.
- Comment inline with a tag (Statement · Question · Nit · Minor · Major) that posts as a badge. Reply, edit and
  resolve. Find (`Ctrl+F`) searches code and comments; `[` and `]` step through commits.
- On GitHub, the header shows the checks and "Conflicts with main".
- Tick a file's **Viewed** box to set it aside until it changes. Ticks stay on this computer.
- A PR's row shows the agents working on its branch here.
- **Show in Git log** opens the log at the PR's head commit.
- **Full size** hides the sidebar and keeps the agent's terminal beside the review. A review also opens in its own
  window.

Wider panels show more at once. Changes and Git log are read-only and work without GitHub or GitLab.

### Usage (Alt+Shift+U)

Cost and output across omp, Claude Code, Codex, OpenCode, pi, and Antigravity, from their local logs and your git history, for any
period. Drag across a chart and every number follows the pick, until ✕ on its chip clears it. **Skills** shows how often each skill is used and how
its sessions compare with sessions without it, by harness, model and category.

<table>
<tr>
<td width="50%"><img src="docs/images/usage-overview.png" alt="Usage overview"><br><b>Overview.</b> Sessions, cost, agent
commits and clean runs against the period before; the period day by day; where the spend went, by project.</td>
<td width="50%"><img src="docs/images/usage-compare.png" alt="Usage compare"><br><b>Compare.</b> What each harness and
model is best at, by kind of work; above it, clean-run rate, cost per clean run and commits per pair.</td>
</tr>
<tr>
<td><img src="docs/images/usage-harnesses.png" alt="Usage harnesses"><br><b>Harnesses.</b> Tokens, models and effort
per harness over time.</td>
<td><img src="docs/images/usage-output.png" alt="Usage output"><br><b>Output.</b> Commits, lines, PRs, worktrees, and
their cost.</td>
</tr>
<tr>
<td><img src="docs/images/usage-rhythm.png" alt="Usage rhythm"><br><b>Rhythm.</b> When you work, agents at once, run
lengths.</td>
<td><img src="docs/images/usage-skills.png" alt="Usage skills"><br><b>Skills.</b> Each skill against the same
harnesses' sessions without it: commits, cost per commit, median cost, clean runs; by harness and model.</td>
</tr>
</table>

Your logs never leave your machine. Claude Code deletes transcripts after 30 days (`cleanupPeriodDays`); Usage keeps
every session it has read.

### Excalidraw (Alt+Shift+E)

![A drawing of a checkout, in the side panel](docs/images/excalidraw.png)

A whiteboard in the side panel, drawn by Herdr itself, no browser. Agents draw on it too, through the
[`herdr-excalidraw` skill](#agent-skills): ask "draw how checkout works in Excalidraw".
- Drawings are ordinary `.excalidraw` files, up to 8 MB, stored in your project's `.excalidraw` folder (default for the current project, with a project-scoped folder picker including the native Windows Explorer dialog on Windows/WSL) or `~/.config/herdr-app/data/excalidraw`. The canvas follows your theme, light or dark, and supports closing or deleting drawing tabs.
- **Drawings** (`Ctrl+O` / `⌘O`): grouped by when each file changed, with search (titles, then the words inside, shown under the
  title), tabs for this repo, unfiled and pinned, and a pane to preview, pin, rename, file under repos or export
  (`Alt+Ctrl+E` / `⌥⌘E`). A ring marks the open drawing and an amber dot one an agent changed since you looked. A Trash keeps deleted
  drawings 30 days:

  ![The drawings window: four drawings from today, the open one ringed and three an agent changed marked amber, beside the picked drawing's picture and actions](docs/images/drawings.png)
- **Export ▾** (`Alt+Ctrl+E` / `⌥⌘E`): copy as PNG, or save PNG or SVG to Downloads; the whole drawing or the selection, on the canvas's
  look or white paper (also `herdr-app do excalidraw.export-svg` / `export-png`). **⤢** opens a big window.
- `Ctrl+C`/`X`/`V` (`⌘C`/`⌘X`/`⌘V` on macOS) copy and paste shapes, also with excalidraw.com.
- Drag from a shape's edge dots to connect it. `Ctrl`/`⌘` and an arrow key adds connected copies; `Alt`/`⌥` and an arrow key moves
  to the connected shape.

### Agent skills

Install links two skills where your agents find them, so you can ask in plain words. The [welcome page](#welcome)
shows what they let your agents do, with a prompt to copy.
- **`herdr-orchestrate`**: "have Codex review this branch, read-only", "have three agents look into these bugs". Your
  agent starts the others as panes in one new tab named after the job, without taking your focus; gives each the whole task; waits for whichever finishes next; and reads their work before it tells you. With
  more than one agent installed and none named, it asks which to use. It never answers a helper's trust or permission
  prompt: it tells you which tab is asking. It defers to your own instructions or orchestration skill when you have one.
- **`herdr-excalidraw`**: "draw how checkout works", "explain this idea with a picture". Your agent draws on the
  [whiteboard](#excalidraw-altshifte) the way a good explainer would: it starts from the one question the drawing answers,
  shows the simple parts first, builds them up step by step, and ends on the whole picture. A colour, a dotted line or
  a bigger size always means one thing, kept the same across the drawing; labels only where the picture needs them.
  It adds to the drawing you have open, checks that nothing overlaps and that arrowheads draw full size, then tells you
  how to read it.

A skill of your own with the same name is kept, and so is a skills folder inside a git repo (your dotfiles): nothing is
added there. To leave one out for good, put its name on a line in `~/.config/herdr-app/emergence-skip`.

### Sidebar

A focused section's heading names the keys for the selected row, such as **⌫ delete  a archive**.

- **Show or hide it**: `Ctrl+Shift+B`, or the button in its top row. While it's hidden, the tab bar has a button to show it, and
  says "1 needs you" when an agent is stuck; click that or press `Alt+Shift+I` for the Inbox.
- **Fold a section**: click its heading. Folds are remembered.
- **Spaces**: every worktree under its repo, with ↑/↓ commits and agent status. Worktrees with no open space fold into
  **Other worktrees**, whose **Clean up…** ticks the merged ones for a bulk delete.
  The bulk delete lists all the worktrees of the repo you open it from, open and archived ones too, and no other repo's.
- **Delete or archive a worktree**: `⌫` deletes it (`git worktree remove`), `a` archives it (hidden, still on disk; reopen
  from `Alt+E`). Both ask first, with Cancel selected, and right-click does the same. `←` / `→` fold, unfold, or jump to the parent repo.
  - Delete keeps the branch. With uncommitted changes it offers only the red **Delete permanently**, which loses them.
    It warns when commits aren't pushed or merged, and when commits on no branch would be lost.
  - `Shift+⌫` ticks several. Delete skips any with uncommitted changes, a failed check or commits on no branch, and says
    why; only the red **Delete all N permanently** removes those.
  - Deleting a worktree also deletes its git-ignored files, such as `.env`, even when it says "clean".
- **Find a space**: point at the Spaces heading for **Filter**, **Show the current space**, **Expand all** and
  **Collapse all**. While the filter box is open, `⌫`, `a`, and `Shift+⌫` don't delete, archive or close; right-click and clicking
  **Clean up…** still can.
- **See a branch's Git state**: point at a space or worktree for a card: what's to push or pull, what's not committed,
  how far behind main it is, whether it would conflict with main, and what its agent is on. A space without Git gets a
  card too: its folder, its machine when it isn't this one, and its busiest agent and what it's on.

  ![Pointing at a worktree: its branch, 1 to push, 1 changed file, a possible conflict with main, and what its agent is on](docs/images/git-card.png)
- **Inbox**: every agent waiting on you, newest first, blocked sub-agents included. **Settle** puts one away.
- **Ports**: every server listening on this computer and the agent or app that started it ("Codex in iTerm"). "Claude
  ended" means its session ended but the server still runs. A faded icon means probably that agent; a globe means
  your network can reach it. Click for its card, with **Open**, **Go to agent** and **Stop** (asks first).
- **Side chats**: each open side chat and its state.
- **Quota**: live **5h** and **7d** plan usage bars pinned above sidebar Settings for OMP, Antigravity, Claude Code, and Codex (`mods/quota`), with multi-model quota grouping. Click a row for its detail popup, fold the header to collapse, or toggle individual harnesses in Settings.
- **Working N**, under Ports, opens the graph on what's working.
- **Sizes**: drag the edge (200 to 480 px) or the lines between sections. Under 200 px it hides.
- **Settings** can hide the Inbox, Ports, Side chats, and Quota. With Ports or Quota hidden, nothing polls them.
- **Close a space**: `⌫` on a space with no worktrees asks first, then ends its terminals. The folder stays.

### Settings (Alt+Shift+,)

Every Emergence setting in one dialog, saved as you change it: the [welcome page](#welcome), sub-agent history, the Agents graph's background (four
kinds of dots, graph paper, topographic lines or none), its strength and grain, which sidebar sections show and whether they keep
dragged heights, **Top bar panels** (pinning panels or moving them to the `⋯` menu), panel button names, the status bar's stats and context, side-by-side diffs, the harnesses a side chat opens for, and the harnesses shown in **Quota**.

### Status bar

<table>
<tr>
<td width="33%"><img src="docs/images/system-cpu.png" alt="CPU by agent and process"><br><b>CPU.</b> What each agent is using, then the top processes.</td>
<td width="33%"><img src="docs/images/system-mem.png" alt="Memory by agent and process"><br><b>Memory.</b> The same for memory, with its pressure.</td>
<td width="33%"><img src="docs/images/system-disk.png" alt="Disk space by worktree"><br><b>Disk.</b> The size of every worktree.</td>
</tr>
</table>

CPU as a percentage, memory and disk as rows of dots (lit for what's used), and (on battery) battery, amber or red
when high — powered by `mods/status-plus/sysstats.py` on **Linux / WSL** (`/proc`, `/sys/class/power_supply`, `ss`/`lsof`, `du`) and **native Windows** (Win32 `ctypes`, `netstat`, `shutil.disk_usage`), and native tools on **macOS**. Click one for **System**: what each agent and the top processes use (click an agent to go to it, or a port chip for its card), and on Disk the size of every
worktree.

Before them, the focused agent's model and context (Claude Code, omp, Codex, pi): a row of dots with a line where it
compacts. Yellow from 80%, orange from 95%, red once it's past the point. Click it for the figures and the setting that
puts the compaction point there.

![The right end of the status bar: the model and the context dots with their compaction line, then CPU at 37%, and memory and disk as dots](docs/images/status-context.png)

![The context popup: a grid of dots cut where it compacts, 254k used (69%), about 113k left before it compacts, and the setting that put it there](docs/images/context.png)

### Theme

Emergence uses whatever theme you've chosen. Its own theme, **Emergence** (black, with amber for what needs attention),
is optional: choose it in Herdr's settings, or run `herdr-app do app.theme --name emergence`.

## Keys

Added without replacing yours. All but `Alt+E` work only in the `emergence` layout. `Alt+Shift+/` (or the tab bar's keyboard button)
lists them all.

| Key | Where | What |
|---|---|---|
| Alt+E | everywhere | Jump |
| Alt+Shift+/ | layout | every Emergence key |
| Alt+Shift+, | layout | Emergence settings |
| Alt+Shift+F · Alt+Shift+R · Alt+Shift+G · Alt+Shift+B · Alt+Shift+A · Alt+Shift+S · Alt+Shift+E · Alt+Shift+U | layout | the side panel's tabs, open or close: Files · Git (Pull requests) · Git (Changes) · Kanban · Agents · Side · Excalidraw · Usage |
| Alt+Shift+M | layout | hide or show the terminal area (full-width panel) |
| Alt+/ | layout | start a new side chat for the focused agent |
| Alt+Shift+I | layout | keyboard into the Inbox, shown and unfolded first if need be |
| Alt+Shift+O | layout | worktrees of this repo |
| Ctrl+Shift+B | layout | hide the sidebar, or show it with the keyboard in Spaces (unless Spaces is folded) |
| ↑ ↓ (or j k) · ↵ | sidebar | move · open (h l fold in Spaces) |
| ← → | Spaces | fold · unfold · jump to parent |
| ⌫ · a · Shift+⌫ | Spaces | delete worktree or close plain space · archive worktree · bulk delete worktrees (all ask first; disabled while filtering) |
| n · o · r | Spaces | new worktree · open worktree · rename branch/space |
| ↵ ↓ · Esc | Spaces' filter box | to the first match · close it |
| ctrl-j · ctrl-k · ctrl-l | sidebar | down (Spaces → Inbox → Ports → Side chats → Quota) · up · back to the terminal (also Esc) |
| ↵ · ⌫ | Ports | the port's card · stop it (asks first) |
| ↑ ↓ · ↵ | Quota | move between harnesses · open detail popup |
| Ctrl+F · Ctrl+S | Files | filter tree · save current file |
| ↑ ↓ ← → · ↵ · / · p | Kanban | move across cards & columns · go to agent · filter · toggle preview |
| Ctrl+O · Alt+Ctrl+E · Ctrl+Shift+C | Excalidraw | drawings library · export menu · copy PNG |
| ↑ ↓ · ← → · A · ↵ | Agents | select · fold / unfold · Active or All · open (a sub-agent: its details) |
| ← → · ↑ ↓ · Space · f · ↵ | sub-agent details | tabs · move · open a step · next failed step · go to its agent |
| ↑ ↓ · ← → · ↵ · Esc | panels | list · tabs · open · step back, then back to the terminal |
| Ctrl+F · [ ] · Ctrl+\\ | Git: Pull requests | find · previous / next commit · hide / show the pull requests |
| ↑ ↓ · ← → · ↵ · / or Ctrl+F | Git: Git log | move · parent / child · into the commit's files (an uncommitted row: Changes) · search |
| ↑ ↓ · Esc | Git: Git log, in a commit's files (↵ or a click) | previous / next file · back to the commits |
| ctrl-h · ctrl-l | side panel · terminal | to the terminal · into the side panel |
| ctrl-h/j/k/l | terminals | between panes ([optional](#optional-ctrl-hjkl-between-panes)) |

## What it runs

Emergence reads your session logs on your machine. Its mods use the network for pull requests and their comments
(`gh` or `glab`) and the hourly update check (`git fetch` of `main` into your clone). A side chat is another agent, so it sends the
conversation to its model provider.

What it reads, and what it writes:
- **Agents** reads Claude Code's, Codex's, omp's and pi's session logs, and caches only file paths, short labels and counts in
  Herdr's `data/agent-graph/`. A sub-agent's full transcript is read only while its details are open, and never cached.
  The list reads each agent's context from the same sessions (numbers and the model's name only).
- **Usage** reads session logs for counts, models, timestamps and, for `git commit` and `gh pr create` calls only,
  the command's message and output (keeping the commit's subject, SHA, branch, folder and PR links), never prompts,
  and caches them in Herdr's `data/usage/`. It runs local `git log` in the folders agents committed in
  (`git cat-file` in a removed worktree's repo), and remembers each folder's repo there.
- **Files** reads and edits files in the focused workspace (atomic saves, clipboard copy/cut/paste, undoable trash stash, Git status cache, image/SVG previews, and OS open/reveal).
- **Kanban** reads live agent and terminal state from Herdr.
- **Quota** (`quota.py`) reads local harness quota/usage state for OMP, Antigravity, Claude Code, and Codex.
- **Status bar** reads system metrics via `sysstats.py` (Linux/WSL `/proc` & `ss`/`lsof`, or Windows Win32 `ctypes` & `netstat`) or macOS tools, plus context from the last 4 MB of the focused agent's session, `~/.claude/settings.json`, Claude Code's model catalog cache, and omp's `config.yml` and `models.db`.
- **Side chats** copy the conversation to Herdr's `data/side/chats/` (the last 20) for Claude Code, pi, omp, and Antigravity, and
  fork it with `opencode api` for OpenCode and `codex fork` (Codex's own copy of the session) for Codex.
- **Excalidraw** reads and writes `.excalidraw` drawings in the project's `.excalidraw` folder (or a user-chosen folder) and `~/.config/herdr-app/data/excalidraw`.
- **Jump**'s `c:` in a repo with more than 1,000 commits writes its whole history (IDs, authors, dates, subjects) to
  one file per repo in your temp folder's `emergence-commits-<your user id>/` (only you can open it), rewritten when
  its branches or tags move.
- **Git** Changes runs only `git rev-parse`, `status`, `diff` and `worktree list`, plus `cat-file` and `hash-object`
  (without `-w`) for a changed picture, none of which asks Git to change anything. A picture's two versions are copied
  to Herdr's `data/pr-review/pictures/` (the newest 150 kept) so Herdr can draw them. Pull requests runs `git` and `gh` (or `glab`) in the focused repo. The Git log's window runs
  `git merge-tree`, which can add unused objects to `.git`.
- **Spaces** reads with `git status`, `rev-list` and the like. Delete runs `git worktree remove`, and the Git card
  runs `git merge-tree`, which can add unused objects to `.git`.
- **Ports** reads `lsof` and `ps`; **Stop** checks the process still holds the port, then sends `kill` (SIGTERM).
- **Inbox** uses nothing outside Herdr.

## Update or remove

**Update**: when `main` has new commits, an **Update** chip appears in the tab bar (checked at start, then hourly).
Click it to pull, relink new mods and keys, and reload the layout. It appears only for a clone on `main` with no
commits of its own; otherwise pull yourself and rerun the install command.

**Remove**: `herdr-app do layout.switch --name main`, delete the links
(`find -H ~/.config/herdr-app/mods ~/.config/herdr-app/layouts ~/.config/herdr-app/themes ~/.claude/skills ~/.agents/skills -maxdepth 1 -lname "$HOME/code/emergence/*" -delete 2>/dev/null`,
with your `EMERGENCE_DIR` if you moved it; on Windows/WSL copy mode, delete the copied folders in `%USERPROFILE%\.config\herdr-app\mods\` containing `.emergence-source`, plus `layouts\emergence.json` and `themes\emergence.json`), then remove the `tabs-plus.*`, `side.chat`, `mod.open:jump`,
`mod.open:emergence-keys`, `mod.open:emergence-settings`, `mod:agent-graph`, `mod:agent-kanban`, `mod:excalidraw`, `mod:files-plus`, `mod:pr-review`, `mod:usage`, `mod:spaces-plus`, `mod:inbox`, `mod:ports`, `mod:side-chats`, `mod:quota`, and `mod:jump` entries from `~/.config/herdr-app/keys.json` and `omp` from `programs.json`, and delete the clone.
Drawings stay in `~/.config/herdr-app/data/excalidraw`, and side chats' conversation copies in
`~/.config/herdr-app/data/side`.

## Optional: ctrl-h/j/k/l between panes

`nav-keys` moves between panes, handing the key to (n)vim where it runs. At the leftmost pane, ctrl-h goes on to
Spaces in the sidebar (when it's open), and ctrl-l comes back. Bind it (the keys then stop reaching your shell):

```json
"terminal": { "ctrl-h": "nav-keys.left", "ctrl-j": "nav-keys.down", "ctrl-k": "nav-keys.up", "ctrl-l": "nav-keys.right" }
```

To also leave (n)vim at a split edge, add [herdr-nav-plus](https://github.com/shoaibkhanz/herdr-nav-plus)'s editor
map (`editor/vim.vim` for Vim). At its edge it runs `herdr-app do nav-keys.edge-left` (or `-down`, `-up`, `-right`),
which moves like the keys but never hands them back to the editor:

```sh
mkdir -p ~/.config/nvim/after/plugin
curl -fsSL https://raw.githubusercontent.com/shoaibkhanz/herdr-nav-plus/main/editor/nvim.lua \
  -o ~/.config/nvim/after/plugin/herdr_nav.lua
```

## Develop

| Path | What |
|---|---|
| `mods/files-plus`, `agent-kanban`, `agent-graph`, `pr-review` (Git), `usage`, `excalidraw` | the side panels |
| `mods/side`, `side-chats` | side chats beside an agent, and their rows in the sidebar |
| `mods/inbox`, `spaces-plus`, `ports`, `quota`, `emergence-brand` | the sidebar, its live plan-quota bars, and its top row |
| `mods/port-card` | a port's card |
| `mods/status-plus` | the status bar, `sysstats.py`, and its System popup |
| `mods/tabs-plus` | tab bar, panel buttons, overflow menu, panel sizing, tab names, updates |
| `mods/jump` | Alt+E |
| `mods/emergence-keys` | Alt+Shift+/ |
| `mods/emergence-settings` | Alt+Shift+, |
| `mods/emergence-welcome` | the [welcome page](#welcome) (tabs-plus opens it once) |
| `mods/confirm-safe`, `row-menu`, `worktree-sweep`, `rename-branch`, `dialog-return` | Cancel-first confirm; right-click menu; bulk worktree delete; rename a worktree's branch; the keyboard back after Herdr's worktree dialog |
| `mods/nav-keys` | ctrl-h/j/k/l |
| `shared/exec-path.js` | dynamic Windows vs WSL path & Python selector (`settings().wsl`) |
| `skills/herdr-orchestrate`, `herdr-excalidraw` | the [agent skills](#agent-skills): running other agents; drawing on Excalidraw |
| `layouts/emergence.json` | the layout |
| `themes/emergence.json` | the optional theme |
| `dev/demo` | the made-up world the screenshots are taken in (`demo.sh`, then `images.sh` cuts them) |
| `scripts/preview.sh` | try a pull request in the Herdr running here: `on` from its worktree, `off` to go back (see below) |
| `scripts/sync-windows.sh` | sync changed (or `--all`) mods to Windows Herdr, run `herdr-app.exe check`, and reload `emergence` |
| `RECIPE.md` | how to rebuild it |
| `docs/implementation-notes.md` | the details `RECIPE.md` links to, kept apart so it stays under the gallery's 64 KB |

`spaces-plus`, `tabs-plus`, `status-plus` and the layout are copies of Herdr 0.1.15's own, and `emergence-brand` is the
top row of its `workspace-chrome`. Shared code lives in `shared/`: change it there, then run `scripts/sync-shared.sh`.

To try a branch in your own Herdr, preview it. A preview runs the branch's code, so only preview code you trust.

1. Make a worktree of it in your clone. **If it has no `scripts/preview.test.sh`, its `preview.sh` is an older one:
   don't run it.** Update the branch from one that has the file first.
2. Close every overlay, be on the `emergence` layout, and run `scripts/preview.sh on` there. It changes links in
   Herdr's home and keeps backups. "Partly on" lists what it can't show, and isn't an error.
3. Run `scripts/preview.sh off` there **before you switch that worktree's branch, or delete the worktree or the
   clone**, and before you merge, update or run `install.sh`.

One preview at a time, and one Herdr home per clone. If an overlay won't close, quit Herdr, then run `off`. If the
worktree is gone or on another branch, run `off` from another checkout that has `scripts/preview.test.sh`, or make a
worktree of the previewed branch again (`git worktree add`). Never use an older script while a preview is on: its
`off` can delete the theme link. For anything else, see "Previewing a worktree" in
[`docs/implementation-notes.md`](docs/implementation-notes.md#previewing-a-worktree).

```sh
herdr-app check ~/.config/herdr-app/mods/<name>   # load and render once
(cd mods && bun test)                              # every mod; also python3 mods/usage/test_scan.py,
                                                  # python3 mods/agent-graph/test_subagents.py, python3 mods/side/test_side.py,
                                                  # python3 mods/status-plus/test_context.py, python3 mods/status-plus/test_sysstats.py,
                                                  # python3 mods/quota/test_quota.py, python3 skills/herdr-excalidraw/test_dot2excalidraw.py
bash scripts/sync-windows.test.sh                   # sync-windows.sh in throwaway homes (WSL & Windows modes)
bash install.test.sh                              # the installer and updater, in throwaway homes
ln -s ../../scripts/pre-push .git/hooks/pre-push  # once: tests and herdr-app check on every mod before a push
scripts/verify.sh                                 # all of the above in one go, plus subagents.py's answers vs main's
scripts/verify-live.sh                            # in the Herdr running here: every dialog hands the keyboard back,
                                                  # and draws as the baseline for this window size
                                                  # (--record once per size, on main; reloads the layout)
bash scripts/verify-live.test.sh                  # the live check's image sets, with a stub Herdr (needs ImageMagick)
bash scripts/preview.test.sh                      # preview.sh, in throwaway homes: a few minutes, and verify.sh doesn't run it
                                                  # (CI does, when the script, its test or its workflow changes)
```

Before merging a refactor, run `scripts/verify.sh --record-golden` and `scripts/verify-live.sh --record` on `main`,
then both without the flag on the branch.

Every push to `main` reaches people through the Update chip, so CI runs the tests on each push, and `main` is never
force-pushed.

Edits need a reload: switch to `main`, then back to `emergence`. Read [`docs/platform-notes.md`](docs/platform-notes.md)
first.

MIT ([`LICENSE`](LICENSE)). Icons: [Lucide](https://lucide.dev) (ISC; MIT for those from Feather); omp's icon is its own (MIT). The Excalidraw mod is coyaSONG's
(MIT), copied from [herdr-orca](https://github.com/VladTemp27/herdr-orca); it bundles Excalidraw (MIT) and Excalifont
(OFL): see [`mods/excalidraw/SOURCE.md`](mods/excalidraw/SOURCE.md).
