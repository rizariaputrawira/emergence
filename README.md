# Emergence

Browse a repository, review its changes, and see which coding agents need you without leaving [Herdr](https://herdr.dev).
Emergence is a workspace layout for macOS, Linux, WSL, and native Windows. This guide installs the
[rizariaputrawira/emergence](https://github.com/rizariaputrawira/emergence) fork.

## Install

You need Herdr (the layout is based on Herdr 0.1.15), Bash, curl, Git, and Python 3.
On Windows, run this in Git Bash, MSYS2, or WSL, not directly in PowerShell:

```bash
curl -fsSL https://raw.githubusercontent.com/rizariaputrawira/emergence/main/install.sh | bash
```

Prefer to inspect the installer first? Open [install.sh](install.sh), then run `bash install.sh`
from an existing checkout of this fork.

The bootstrap clones to `~/code/emergence`. The installer merges default shortcuts without taking
user bindings, offers the optional theme, and links skills where eligible. It links mods and the
layout on POSIX and copies them for native Windows or a WSL Windows-drive Herdr home.
See [Installation details](docs/user-guide.md#installation-details) for paths and overrides.

If the installer detects a running Herdr, it checks the mods and switches to `emergence`.
Otherwise, open Herdr and cycle layouts with `Ctrl+Shift+L` (`Cmd+Shift+L` on macOS).
Open a repo in Herdr and press `Alt+Shift+F`: seeing its tree in **Files** verifies the layout
without an agent or a forge account.

## First session

1. In **Files** (`Alt+Shift+F`), click a file to preview it; double-click to pin the tab.
   For Markdown, choose **Source**, **Split**, or **Preview**.
2. Open **Changes** (`Alt+Shift+G`) to inspect the focused worktree's uncommitted files.
   This is local Git; a clean worktree has nothing to diff. **Pull requests** (`Alt+Shift+R`)
   is a separate view. See [Files and Git](docs/user-guide.md#files-and-git).
3. If agents are running, open **Kanban** (`Alt+Shift+B`) for status by column or **Inbox**
   (`Alt+Shift+I`) for agents that need you. Select a card to jump to its terminal, then open
   **Agents** (`Alt+Shift+A`) to inspect available sub-agent steps and files.
   See [Working with agents](docs/user-guide.md#working-with-agents).
4. **Side** (`Alt+Shift+S`) opens the panel without launching an agent. Starting a side chat
   uses conversation context with a model provider and may incur charges; read
   [Data and permissions](docs/user-guide.md#data-and-permissions) first. Press `Alt+/` or click
   **Start side chat** only when you want to launch one for the focused agent.
5. Look in **⋯** if a panel button is missing. Open **Keys** (`Alt+Shift+/`) for the actual
   bindings and **Settings** (`Alt+Shift+,`) to show or hide buttons and sidebar sections.
   See [Workspace](docs/user-guide.md#workspace) for panel sizing and layout controls.

Use **Usage** to compare recorded sessions, tokens, costs, and output; check **Quota** in the
sidebar for current provider limits. Open **Excalidraw** to sketch or share a project diagram
with your agent. None of these is required to try Files or Changes.

## Agent support

A check means an adapter exists, not that every session supplies data or that costs are
comparable across harnesses. Inbox, Kanban, and Jump use Herdr's live status separately.

| Harness | Sub-agent details / context | Side | Usage | Quota |
|---|---|---|---|---|
| Claude Code | ✓ | ✓ | ✓ | ✓ |
| Codex | ✓ | ✓ | ✓ | ✓ |
| pi | ✓ | ✓ | ✓ | — |
| omp | ✓ | ✓ | ✓ | ✓ |
| OpenCode | — | ✓ | ✓ | — |
| Antigravity (`agy`) | — | ✓ | ✓ | ✓ |

Codex records tokens but no cost; pi has no background shells. See
[Data and permissions](docs/user-guide.md#data-and-permissions) for quota sources and Side's
harness-specific session and permission behavior.

## Guides

- [User guide](docs/user-guide.md): workspace tasks, [shortcut defaults](docs/user-guide.md#shortcuts),
  and [update or removal](docs/user-guide.md#update-and-removal). If your Windows copy has no
  **Update** chip, use the manual update path there.
- [Development guide](docs/development.md): source map, testing a change in Herdr, and checks.
- [Rebuild reference](RECIPE.md): the standalone gallery recipe.

### Credits

Forked from [shoaibkhanz/emergence](https://github.com/shoaibkhanz/emergence). MIT ([LICENSE](LICENSE)).
Icons: [Lucide](https://lucide.dev) (ISC; MIT for those from Feather); omp's icon is its own (MIT).
coyaSONG's Excalidraw mod (MIT) comes from [herdr-orca](https://github.com/VladTemp27/herdr-orca)
and bundles Excalidraw (MIT) and Excalifont (OFL); see [Excalidraw source and licenses](mods/excalidraw/SOURCE.md).
