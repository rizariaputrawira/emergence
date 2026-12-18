# Emergence development guide

[Back to the quickstart](../README.md) · [User guide](user-guide.md)

[RECIPE.md](../RECIPE.md) is the standalone gallery rebuild reference. Read the
[platform notes](platform-notes.md) for version-specific host behavior and the
[implementation notes](implementation-notes.md) for layout, readers, and interaction details.

## Source map

| Path | Responsibility |
|---|---|
| `layouts/emergence.json` | Workspace layout, based on Herdr 0.1.15's `main`. |
| `mods/tabs-plus`, `mods/jump` | Tab bar, panel sizing and overflow, update checks, and global Jump. |
| `mods/files-plus`, `mods/pr-review` | Files editor and the three Git views. |
| `mods/agent-kanban`, `mods/agent-graph`, `mods/side`, `mods/side-chats` | Agent status board, transcript details, and side chats. |
| `mods/spaces-plus`, `mods/inbox`, `mods/ports`, `mods/port-card`, `mods/quota`, `mods/emergence-brand` | Sidebar lists, port details, quota, and header. |
| `mods/status-plus`, `mods/usage`, `mods/excalidraw` | Context and host metrics, usage analytics, and drawings. |
| `mods/emergence-keys`, `mods/emergence-settings`, `mods/emergence-welcome`, `mods/nav-keys` | Live shortcut list, settings, first-run walkthrough, and optional terminal navigation. |
| `mods/confirm-safe`, `mods/row-menu`, `mods/worktree-sweep`, `mods/rename-branch`, `mods/dialog-return` | Shared confirmation and space/worktree interactions. |
| `shared/` | Canonical helpers, including `exec-path.js` for native Windows/WSL paths and Python selection. |
| `keys.json`, `programs.json` | Installer-merged bindings and program metadata. |
| `skills/herdr-orchestrate`, `skills/herdr-excalidraw`, `themes/emergence.json` | Optional skills and theme. |

`spaces-plus`, `tabs-plus`, and `status-plus` build on Herdr 0.1.15's mods; `emergence-brand` comes from `workspace-chrome`.
Edit a shared helper in `shared/`, then run `bash scripts/sync-shared.sh` to propagate it. Don't edit the copies directly.

## Trying changes

### Reload a linked checkout

Install from the checkout with `bash install.sh`. Edits to linked files are picked up when you switch to `main`
and back to `emergence`; selecting the active layout again isn't a reload. Avoid repeated reloads in a long-lived
instance; see the [host runtime notes](platform-notes.md#runtime).

### Preview a trusted worktree

A preview runs the branch's code and changes links in the running Herdr's home. Only preview code you trust.

1. Create a worktree for the branch. **If `scripts/preview.test.sh` is absent, do not run that branch's old
   preview script.** Update it from a branch that has the test first.
2. Close every overlay, switch to `emergence`, and run `scripts/preview.sh on` from that worktree. It backs up
   links and the layout as needed. **Partly on** lists what could not be previewed; it is not an error.
3. Run `scripts/preview.sh off` before switching that worktree's branch, deleting the worktree or clone, merging,
   updating, or running `install.sh`.

Use one preview at a time and one consistently spelled Herdr home per clone. If an overlay won't close, quit
Herdr before running `off`. If the worktree is gone or on a different branch, run `off` from another checkout that
has `scripts/preview.test.sh`, or recreate the previewed worktree. Never use an older preview script while a
preview is active: its `off` can delete the theme link. See [Previewing a worktree](implementation-notes.md#previewing-a-worktree)
for prerequisites, backup locations, and recovery.

### Sync Windows development copies

From WSL or Git Bash/MSYS2, use the sync script when Herdr is running copied mods rather than links:

```bash
bash scripts/sync-windows.sh                   # changed mods
bash scripts/sync-windows.sh files-plus usage  # named mods
bash scripts/sync-windows.sh --all              # every mod
bash scripts/sync-windows.sh --dry-run          # show what would sync
```

By default it checks the synced mods and reloads `emergence` in the running Herdr. Use `--no-check` or
`--no-reload` to skip those actions. It does not prune deleted files; rerun `bash install.sh` from the checkout
with the same install overrides to reconcile owned copies and install layout changes.

## Checks

Run checks from the repository root. Start with the changed mod or script rather than running everything:

| Area | Command |
|---|---|
| Mod render in Herdr | `herdr-app check mods/<name>` |
| Mod unit tests | `bun test mods/<name>` |
| Shared helpers and synced copies | `bun test shared`; `bash scripts/sync-shared.sh --check` |
| Usage reader | `python3 mods/usage/test_scan.py` |
| Sub-agent reader | `python3 mods/agent-graph/test_subagents.py` |
| Side helper | `python3 mods/side/test_side.py` |
| Context reader | `python3 mods/status-plus/test_context.py` |
| System metrics | `python3 mods/status-plus/test_sysstats.py` |
| Quota reader | `python3 mods/quota/test_quota.py` |
| Ports probe | `python3 mods/ports/test_ports_probe.py` |
| Drawing converter | `python3 skills/herdr-excalidraw/test_dot2excalidraw.py` |
| Installer and updates | `bash install.test.sh` (throwaway homes) |
| Windows sync | `bash scripts/sync-windows.test.sh` (throwaway homes) |

- `scripts/verify.sh` aggregates static checks, the gallery size limit, and offline tests. It runs optional
  host checks when the tools are installed and compares reader output when a golden baseline exists.
  For a reader refactor, record that baseline on `main` with `scripts/verify.sh --record-golden`, then
  run `scripts/verify.sh` on the branch. To opt into the repo's pre-push hook, link `../../scripts/pre-push`
  as `.git/hooks/pre-push` if you don't already have a hook there.
- `scripts/verify-live.sh` needs a running Herdr and ImageMagick. It reloads the layout and checks dialog focus
  handoff and images. Record baselines on `main` with `--record` for the current window size, then compare the
  branch at that size without the flag. `bash scripts/verify-live.test.sh` tests its image-set handling with a
  stub Herdr and ImageMagick; it does not replace the live check.
- `bash scripts/preview.test.sh` exercises preview recovery and link handling in throwaway homes. Run it
  separately when changing the preview script; `scripts/verify.sh` does not run it.
