// Every Emergence shortcut, grouped. `action`: read from keys.json (so a rebind shows); `keys`: handled inside a mod,
// `mod` naming it when it's checked against keys.json's global and layout bindings (clash.test.js).
import { glyphs } from "./glyphs.js";

export const GROUPS = [
  ["Panels", [
    [{ action: "tabs-plus.files" }, "Files: the repo's files"],
    [{ action: "tabs-plus.git-changes" }, "Changes: what's changed in the repo, in the Git panel"],
    [{ action: "tabs-plus.prs" }, "Git: review pull requests and compare branches"],
    [{ action: "tabs-plus.kanban" }, "Kanban: every agent in columns by status"],
    [{ action: "tabs-plus.graph" }, "Agents: every agent, its worktree and PR"],
    [{ action: "tabs-plus.side" }, "Side: open the side chats panel (Alt+/ starts a new chat)"],
    [{ action: "tabs-plus.excalidraw" }, "Excalidraw: the whiteboard, open or closed"],
    [{ action: "tabs-plus.skills" }, "Library: every skill and plugin"],
    [{ action: "tabs-plus.usage" }, "Usage: what your agents cost and deliver"],
    [{ action: "tabs-plus.minimize" }, "Hide or show the terminal area (full-width panel)"],
    [{ action: "side.chat" }, "New side chat: ask the focused agent something, in a copy beside it"],
    [{ keys: "↑ ↓ · ← → · ↵ · Esc" }, "In a panel: step through · switch tabs · open · step back, then to the terminal"],
    [{ keys: "Ctrl+H · Ctrl+L" }, "From a panel to the terminal · from the terminal into the panel"],
  ]],
  ["Sidebar", [
    [{ action: "tabs-plus.rail" }, "Hide it, or show it with the keyboard in Spaces (if unfolded)"],
    [{ action: "tabs-plus.attention" }, "The keyboard into the Inbox"],
    [{ keys: "↑ ↓ · ↵" }, "Move · open the space or worktree, or go to the agent"],
    [{ keys: "← →" }, "On a repo or worktree: fold, unfold, or jump to parent"],
    [{ keys: "⌫" }, "On a worktree or plain space: delete or close it (asks first; also on right-click)"],
    [{ keys: "A" }, "On a worktree: archive it (asks first; also on right-click)"],
    [{ keys: "Shift+⌫" }, "Delete several worktrees: tick them in a list (also on right-click)"],
    [{ keys: "n" }, "New worktree, branched from the repo's main checkout (Herdr's dialog)"],
    [{ keys: "o" }, "Open one of the repo's worktrees (Herdr's dialog)"],
    [{ keys: "r" }, "Rename: on an open worktree, its branch and space (asks first); elsewhere, the space"],
    [{ keys: "↵ ↓ · Esc" }, "In Spaces' filter box: go to the first match · close it"],
    [{ action: "inbox.focus", section: "mod:spaces-plus" }, "Spaces → Inbox"],
    [{ action: "ports.down", section: "mod:inbox" }, "Inbox → Ports"],
    [{ action: "side-chats.down", section: "mod:ports" }, "Ports → Side chats"],
    [{ action: "ports.up", section: "mod:side-chats" }, "Side chats → Ports"],
    [{ action: "inbox.focus", section: "mod:ports" }, "Ports → Inbox"],
    [{ action: "spaces-plus.focus", section: "mod:inbox" }, "Inbox → Spaces"],
    [{ keys: "↵ · ⌫" }, "On a port: its card · stop it (asks first)"],
    [{ keys: "↵" }, "On a side chat: open it in the panel"],
    [{ keys: "↑ ↓ · ↵" }, "On Quota: move between harnesses · open detail popup"],
    [{ action: "spaces-plus.back", keys: "Esc" }, "Back to the terminal you came from"],
  ]],
  ["Git", [
    [{ keys: "Ctrl+F", mod: "pr-review" }, "Find across the PR"],
    [{ keys: "[ ]", mod: "pr-review" }, "Previous · next commit"],
    [{ keys: "Ctrl+\\", mod: "pr-review" }, "Hide · show the pull requests beside the diff"],
    [{ keys: "↑ ↓ · ← → · ↵ · / or Ctrl+F", mod: "pr-review" }, "Git log: move · parent / child · into the commit's files (an uncommitted row: Changes) · search"],
  ]],
  ["Files, Kanban & Excalidraw", [
    [{ keys: "Ctrl+F · Ctrl+S" }, "Files: filter tree · save current file"],
    [{ keys: "↑ ↓ ← → · ↵ · / · p" }, "Kanban: move across cards & columns · go to agent · filter · toggle preview"],
    [{ keys: "Ctrl+O · Alt+Ctrl+E · Ctrl+Shift+C" }, "Excalidraw: drawings library · export menu · copy PNG"],
  ]],
  ["Jump and worktrees", [
    [{ action: "mod.open:jump" }, "Jump: every session and worktree; s: sessions only, c: the repo's commits, d: drawings"],
    [{ action: ["jump.down", "jump.up"], section: "mod:jump" }, "In Jump: move down · up (or ↓ ↑)"],
    [{ keys: "↵ · Ctrl+Enter", mod: "jump" }, "In Jump: go · open a commit or drawing in a window"],
    [{ keys: "Ctrl+Y · Ctrl+R", mod: "jump" }, "In Jump: copy a commit's ID, a session's branch or a drawing's path · bring back your last search"],
    [{ keys: "Ctrl+O", mod: "jump" }, "In Jump: open a commit's page on GitHub or GitLab"],
    [{ action: "tabs-plus.worktrees" }, "Every worktree of the repo you're in"],
    [{ action: "mod.open:emergence-keys" }, "These keys"],
    [{ action: "mod.open:emergence-settings" }, "Emergence settings: the switches the mods keep"],
  ]],
  ["Panes", [
    [{ action: ["nav-keys.left", "nav-keys.down", "nav-keys.up", "nav-keys.right"] }, "Move between panes and (n)vim splits (nav-keys, optional)"],
  ]],
];


// [group, [[keys text, what], ...]] for the bindings (keys()); an unbound action shows "—"; filtered by text.
export function rows(bindings, filter = "") {
  // A row may name the section its binding lives in: inbox.focus is ctrl-j in Spaces and ctrl-k in Ports.
  const keyOf = (a, section) => bindings.find((b) => b.action === a && (!section || b.section === section))?.keys;
  const f = filter.trim().toLowerCase();
  return GROUPS.map(([name, list]) => [name, list.map(([k, what]) => {
    const actions = [k.action ?? []].flat(), bound = actions.map((a) => keyOf(a, k.section)).filter(Boolean);
    const text = [bound.length ? bound.map(glyphs).join(" ") : actions.length && !k.keys ? "—" : "", k.keys ?? ""].filter(Boolean).join(" · ");
    return [text, what];
  }).filter(([text, what]) => !f || `${text} ${what}`.toLowerCase().includes(f))]).filter(([, list]) => list.length);
}

