# Emergence user guide

[Back to the quickstart](../README.md)

## Installation details

The bootstrap chooses a **checkout**; the installer puts files in a separate **Herdr app home**.
Run it in Bash, including Git Bash/MSYS2 or WSL on Windows. Set overrides in that shell before running it.

| Variable | What it controls |
|---|---|
| `EMERGENCE_DIR` | Bootstrap clone, default `~/code/emergence`. From a checkout, `bash install.sh` uses that checkout instead. |
| `HERDR_APP_HOME` | Destination for mods, layouts, themes, and merged settings. |
| `HERDR_APP_BIN` | Herdr executable for the running-instance check, mod checks, and layout switch. Set it if the installer finds the wrong instance or cannot find the binary. |
| `HERDR_COPY_MODE=1` | Force copies of mods, layouts, and the optional theme instead of links. Skills are still offered as links. |

The usual app home is `~/.config/herdr-app` on POSIX or `%USERPROFILE%\.config\herdr-app` on native Windows.
Under WSL, if the Linux app home is absent, the installer tries the Windows profile via `cmd.exe`, then a unique
existing home under `/mnt/c/Users`. Set `HERDR_APP_HOME` explicitly if both homes exist or discovery is ambiguous.
Native Windows installs and WSL installs targeting a Windows-drive home use copies; a normal WSL Linux-home install
uses links. Mods and layouts displaced by installation are saved under the destination's `replaced/` directory.
The installer merges defaults into `keys.json` and `programs.json` without taking over user entries.

Runtime is separate from installation. The installer accepts `python3` or a `python` executable verified to be Python 3.
At runtime, helpers use `python` on native Windows and `python3` on POSIX/WSL. Herdr's **Windows vs WSL** setting
controls runtime path conversion and Python selection on Windows (see [the shared helper](../shared/exec-path.js)).

A user-owned theme or skill with the same name is left alone. The installer offers links in `~/.claude/skills`
and `~/.agents/skills` when the corresponding parent exists, or at `CLAUDE_SKILLS_DIR` and `AGENTS_SKILLS_DIR`
if set. It skips Git-managed skill directories. To opt out, list skill names one per line in `emergence-skip`
in the app home; rerunning the installer removes its own matching links.

Use `gh` or `glab` for the corresponding forge features, Graphviz for the drawing skill's DOT conversion,
and optionally fzf for Jump's older-commit search. None is required for Files or local Changes.

## Workspace

### Find or organize a space

In **Spaces**, hover the heading for **Filter**, **Show the current space**, and expand/collapse controls.
Worktrees appear under their repo, with unopened ones under **Other worktrees**. Hover a repo or worktree
for local branch, change, and conflict information when available. Select a row to work in that folder.

Use **Archive worktree** to hide it without removing the checkout; find an archived worktree by typing in Jump.
**Delete worktree** removes the checkout, not the branch. It also loses ignored files such as `.env` even if
Git says the worktree is clean. Permanent deletion can also lose dirty work or detached commits. **Clean up…**
preselects merged worktrees for review; inspect each before confirming. Closing a plain space keeps its folder.

### Make room for a panel

The top bar groups **Code** (Files, Git), **Agents** (Kanban, Agents, Side), and **Tools** (Excalidraw, Usage).
Panel selection is remembered per space. **Settings › Top bar panels** moves unpinned buttons into **⋯**;
narrow windows also overflow automatically. The active panel's button remains visible even when unpinned.

- **Split view** leaves the panel beside the terminal with the normal sidebar arrangement.
- **Wide (beside terminal)** is available for Files, Git, and Kanban only. It hides the sidebar, not the terminal.
- **Full width (hide terminal)** gives the panel the terminal area. Toggle with `Alt+Shift+M` or restore via
  **Show terminal**. Selecting a tab, switching spaces, or jumping to an agent also restores the terminal.

Use `Ctrl+Shift+B` to toggle the sidebar. Click section headings to fold them. Drag section dividers to resize;
turn off **Dragged sizes** in Settings to clear saved heights and fit sections to their contents without changing folds.
The one-time **Welcome** walkthrough can be reopened from Emergence Settings. The optional **Emergence** theme
is selected in Herdr's theme settings; the layout otherwise uses your existing theme.

### Inspect a server or the focused agent

**Ports** lists local listeners and who started them when known. A faded owner is probable, not confirmed;
a globe means the listener is reachable on the network. Open a row to see its address, command, and ownership.
**Stop** asks first, rechecks ownership, and refuses to stop anything if it can't verify the listener.
Use **Retry** or **Force stop** only if the card still reports it running. Docker listeners have no Stop action.

The status bar shows host metrics and, for supported agents, model and context use relative to the compaction point.
Open the context meter for details, or a system metric for process or worktree breakdowns.

## Working with agents

### Find the terminal that needs you

**Kanban** is a board of live agent status, not a task tracker. **Needs you** includes blocked agents and errors;
**Working** means active; **Waiting** means a done or idle parent still has a working or blocked live child terminal;
**Done** and **Idle** separate completed work from agents with no active task. Filter by space, search by name,
branch, or task, hide columns or pick Summary cards, and pin cards you want to keep in view. Select a card to jump
to its terminal. **Inbox** shows agents needing attention, newest first, including blocked live sub-agents;
**Settle** puts a tab on the shelf until it needs you again.

Press global `Alt+E` for **Jump** even outside Emergence. Enter on the first recent row returns to your last tab.
Search for `needs you`, or narrow with `s:` for sessions, spaces, and worktrees, `c:` for commits,
or `d:` for drawings. Pick a result to open its terminal, worktree, commit, or drawing.

### Inspect work or ask a separate question

**Agents** connects repos, worktrees, agents, and supported sub-agents in Graph or List view. Filter **Active** or
**All**; select an agent to jump to it. Open a sub-agent for **Overview** (task and result), **Steps** (tool calls
and failures), and **Files** (files read or edited, shown as they are now). Supported background shells show up
under their agents; pi has none. Context and transcript details depend on the [adapter](../README.md#agent-support).

Read [Data and permissions](#data-and-permissions) before starting a side chat. **Side** (`Alt+Shift+S`) only
opens the panel or focuses a chat. `Alt+/` or **Start side chat** launches a separate agent with the focused
agent's conversation context; your messages do not go back to the original. Hiding the panel leaves the chat
running. End it with **×** in the chat controls.

### Compare history with current limits

**Usage** summarizes recorded sessions, tokens, available costs, and output such as commits. Pick a date range or
filter by harness; the **Skills** tab compares sessions with a skill against sessions without it. This is
observational, not evidence that the skill caused the result. **Quota**, by contrast, shows current provider plan
limits. Open a row for reset times and other available windows; it polls every three minutes when visible and expanded.

## Files and Git

### Read and edit workspace files

Select a file in **Files** for a replaceable preview tab; double-click to pin it. Dirty tabs keep their drafts
across space switches, not across restart. `Ctrl+S` saves with conflict detection: if the file changed on disk,
review the conflict rather than assuming a save overwrote it. Markdown offers **Source**, **Split**, and **Preview**.
Local PNG, JPEG, GIF, WebP, and SVG files can be previewed inline.

Open Jupyter notebooks (`.ipynb`) up to 4 MiB in **Preview** (the default), inspect the read-only JSON in
**Source**, or see both in **Split**. Preview shows Markdown and code cells, saved text output, and PNG/JPEG plots
without running a kernel. Use **-** and **+** to resize text in both panes with the same font setting as Markdown.

Use the tree's context menu to rename, move, copy, or create items. **Delete (Undoable)** goes to the panel's
undoable trash; **Permanent Delete** asks first and cannot be undone. **Open in Default App** and
**Reveal in File Manager** work on local files; SSH workspaces are read-only and do not have local open/reveal.

### Review local changes or a forge request

Use **Changes** (`Alt+Shift+G`) for the focused worktree's uncommitted diffs; the picker can switch worktrees.
**Git log** shows local refs and worktrees in a commit graph, with uncommitted rows leading back to Changes.
Both views are read-only and need no forge. Switch to **Pull requests** (`Alt+Shift+R`) for branch comparison
or authenticated GitHub PR and GitLab MR review. Select a file, read the diff, and mark it viewed locally.
Posting or replying to an inline comment sends it to the forge; comparing two local branches does not post anything.

## Drawings and skills

Open **Excalidraw** (`Alt+Shift+E`) to draw. New project drawings normally go in the project's `.excalidraw`
folder; **Choose folder…** selects another folder for that project. Unfiled drawings can live in the app home's
`data/excalidraw`. Reopen or pin a drawing in **Drawings**. **Export** copies a PNG or saves PNG/SVG, for the
whole drawing or just the selection.

- [herdr-excalidraw](../skills/herdr-excalidraw/SKILL.md): “Draw how checkout works in Excalidraw.”
- [herdr-orchestrate](../skills/herdr-orchestrate/SKILL.md): “Ask Codex to review this branch without editing it.”

## Shortcuts

These are the defaults from [keys.json](../keys.json). Check **Keys** in Herdr for live bindings and your overrides.
`Alt+E` is global; all other bindings in this table belong to the `emergence` layout.

| Shortcut | Scope | Action |
|---|---|---|
| `Alt+E` | Global | Open Jump |
| `Alt+Shift+A` | Layout | Toggle Agents |
| `Alt+Shift+B` | Layout | Toggle Kanban |
| `Alt+Shift+E` | Layout | Toggle Excalidraw |
| `Alt+Shift+F` | Layout | Toggle Files |
| `Alt+Shift+G` | Layout | Open Git on Changes, or close it if already there |
| `Alt+Shift+S` | Layout | Toggle Side without starting a chat |
| `Alt+Shift+R` | Layout | Open Git on Pull requests, or close it if already there |
| `Alt+Shift+I` | Layout | Focus Inbox (or jump to a waiting agent if Inbox is off) |
| `Alt+Shift+M` | Layout | Hide or restore the terminal area |
| `Alt+Shift+O` | Layout | Open the current repo's worktree picker |
| `Alt+Shift+U` | Layout | Toggle Usage |
| `Ctrl+Shift+B` | Layout | Toggle the sidebar |
| `Alt+Shift+/` | Layout | Open Keys |
| `Alt+Shift+,` | Layout | Open Emergence Settings |
| `Alt+/` | Layout | Start a side chat for the focused agent |

### Focus keys inside mods

`Ctrl+J` and `Ctrl+K` move down and up the sidebar sections (Spaces → Inbox → Ports → Side chats → Quota);
`Ctrl+L` returns to the terminal. In Jump, `Ctrl+J` and `Ctrl+K` move through results. In Files, Git, Kanban,
Agents, Usage, and Excalidraw, `Ctrl+H` returns focus to the terminal. These are mod-local bindings.

### Optional terminal navigation

To move between panes from the terminal, add this section to your Herdr `keys.json` (merge with any existing
`terminal` entries). These bindings intercept the keys before your shell sees them. `nav-keys` hands them to Vim
or Neovim where one is running; `Ctrl+H` at the leftmost pane can focus Spaces when the sidebar is open.

```json
{
  "terminal": {
    "ctrl-h": "nav-keys.left",
    "ctrl-j": "nav-keys.down",
    "ctrl-k": "nav-keys.up",
    "ctrl-l": "nav-keys.right"
  }
}
```

For moving out of editor splits, use the editor maps in [herdr-nav-plus](https://github.com/shoaibkhanz/herdr-nav-plus)
(`editor/nvim.lua` for Neovim or `editor/vim.vim` for Vim). At a split edge they call the corresponding
`herdr-app do nav-keys.edge-left` (or `edge-down`, `edge-up`, `edge-right`) rather than sending the key back to the editor.

## Data and permissions

### Local reads and writes

Agents reads local session logs and caches paths, labels, and counts under the app home's `data/agent-graph/`.
It reads the full sub-agent transcript on demand instead of caching it. Usage scans local logs for session
metadata, metrics, skill usage, and commit/PR evidence, not prompts; it keeps records under `data/usage/`.
Drawings are files in the project's `.excalidraw`, your selected folder, or the app home's drawing store.
Files edits the workspace when you request it. Herdr supplies live terminal state independently of transcript scans.

Side supports **local agent sessions only**. Its adapters may copy conversation files into `data/side/chats/`
or fork a session through the harness. pi and OpenCode may select the folder's newest session, which need not
be the one you intended if several agents share a folder. The new agent uses that conversation as provider
context and may incur charges. Claude Code and Antigravity start in plan mode; OpenCode uses its plan agent;
Codex uses a read-only sandbox with approval controls; pi gets read-only tools; omp asks before writing.
These are adapter-specific modes, not a universal read-only guarantee.

### Network actions and quota sources

The Update check fetches Git refs; forge integrations use `gh` or `glab` to read forge data, and explicitly
posted comments go to the forge. Local log scans are distinct from those actions and from a side chat's
provider traffic.

| Quota adapter | Source |
|---|---|
| Claude Code | Uses local credentials to query Anthropic's OAuth usage endpoint. |
| Codex | Reads rate limits recorded in local sessions. |
| omp | Runs `omp usage --json --redact`. |
| Antigravity | Runs `agy usage --json`. |

The sidebar summarizes 5-hour and 7-day windows where supplied. The detail popup shows available provider-specific
windows and reset times, not a standardized limit. A source can be unavailable or return stale data; stale bars
are marked and should not be read as a fresh result. Periodic polling pauses when the sidebar is hidden,
Quota is folded, or Quota is disabled. Individual harnesses can be disabled in Settings.

## Update and removal

### Choose an update path

- **Update chip:** The running layout fetches at startup and hourly. It looks for a Git checkout from the installed
  `tabs-plus` path, on `main` with the fork origin (also accepts the legacy `rizariaputrawira/herdr_mods` origin).
  The chip appears when the checkout is behind with no ahead commits. It fast-forwards, reruns the installer,
  and reloads the layout as needed.
- **Bootstrap:** Ordinary copied mods outside Git cannot find the clone, so don't wait for a chip. Rerun the
  [README install command](../README.md#install) with the same clone, home, binary, and copy-mode overrides.
  It fetches and fast-forwards the existing checkout to its tracked upstream, then installs. If local changes
  or divergent commits prevent that, resolve them in Git or move the clone aside first to preserve your work.
- **Existing checkout:** `bash install.sh` installs the current contents without pulling. Update or switch the
  checkout yourself first if that's what you intend. Turn off any [worktree preview](development.md#trying-changes)
  before updating or reinstalling.

### Remove manually

1. Switch to Herdr's `main` layout and back up the actual app home and any settings files it links to.
2. Remove only mod, layout, theme, or skill symlinks whose targets are inside the actual Emergence clone.
   For copied mods, check that the directory's `.emergence-source` points into that clone before removing it.
   Verify ownership of the copied layout and optional theme separately against your install records or known
   source; their names and mod markers do not prove ownership. Leave uncertain or customized files alone.
3. Use the clone's [keys.json](../keys.json) and [programs.json](../programs.json) as references. Remove only
   unchanged entries you know the installer added. Keep user bindings, custom and unknown entries, and `replaced/`.
4. Optionally remove the clone once you've preserved local work. Keep project drawings, `data/excalidraw`,
   and side-chat data under `data/side/` unless you intend to discard them separately.
