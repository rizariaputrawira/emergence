import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, machines, run, openOverlay, theme, window, shared, setShared, layout, nextCommand, agents, terminals, focused, exec, keys, setAgentOrder, notify } from "herdr";
import { execPath, isNativeWindows } from "./exec-path.js";
import { panelOnSwitch, sidebarState, openWidth, needsLabel, gitKey, fullSize } from "./lib.js";
import { glyphs } from "./glyphs.js";
import { subAgents, needYou, waiting, agentOrder } from "./waiting.js";
import { isFolded, withFold } from "./fold.js";
import { OVER, overSignal } from "./keyboard-lib.js";
import { windowSize, zoom } from "./window-fit.js";

// Herdr's tab bar plus the Emergence panels beside Files.
// [layout block id in panel-body, label, icon, default panel width px]; a button's tooltip names its key from keys.json
const PANELS = [
  ["kanban", "Kanban", "mods/tabs-plus/kanban.svg", 860],
  ["files", "Files", "mods/files-plus/file.svg", 860],
  ["graph", "Agents", "mods/tabs-plus/graph.svg", 620],
  ["excalidraw", "Excalidraw", "mods/tabs-plus/excalidraw.svg", 760], // mods/excalidraw: a whiteboard agents draw on too (skills/herdr-excalidraw)
  ["prs", "Git", "mods/tabs-plus/git-graph.svg", 860], // mods/pr-review: tabs for Changes, Git log and Pull requests
  ["skills", "Library", "mods/tabs-plus/skills.svg", 440],
  ["usage", "Usage", "mods/tabs-plus/usage.svg", 760],
  ["side", "Side", "mods/tabs-plus/side.svg", 620], // side chats (mods/side): a tab per copy of an agent's conversation
];
const OURS = PANELS.filter(([id]) => id !== "files").map(([id]) => id);
const WIDEN_MS = 500; // a full-size press this soon after the last one that counted is ignored (wide)
const WIDE_PANELS = new Set(["prs", "kanban", "files"]);
const GROUPS = [["files", "prs"], ["kanban", "graph", "side"], ["excalidraw", "skills", "usage"]]; // the buttons: code, agents, tools

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar is open or hidden (lib sidebarState: dragged under 200 px it counts as folded, and is hidden). ⌘B: open -> hide it (the keyboard
// stays where it is); hidden -> show it with the keyboard in Spaces (see rail). A hidden section isn't drawn and hears no
// commands, so showing writes shared emergence.opened and the section takes the keyboard when it is drawn again.

// The widest a panel may be: the window (layout px) less the sidebar, the work row's gaps (25) and 200 for the
// terminal beside it. The Git panel's full size (wide) leaves the terminal the sidebar's open width (≥ 200), so it fits.
// (`window` here is herdr's; the size is GPUI's.)
function maxPanel() {
  const s = find(layout(), "sidebar"), side = !s || s.hidden ? 0 : s.size?.px ?? 0;
  return Math.round(windowSize().width) - side - 25 - 200;
}

// The keyboard back to the pane it came from (focused() keeps reporting it while a mod holds it). Also the panels'
// Esc ("tabs-plus.back").
function back() {
  const f = focused();
  if (f) run("pane.focus", f.pane ? { pane: f.pane } : { terminal: f.terminal });
}

// "none" when this layout has no sidebar (lib's sidebarState calls that hidden): nothing here can show or hide it.
const stateOf = (s) => (s ? sidebarState(s) : "none");
const sidebarNow = () => stateOf(find(layout(), "sidebar"));

// Never pane.focus here: you may be typing in a panel (Herdr hands the keyboard to the terminal itself when the
// section holding it is hidden). agent-graph reads the cursors, so a hidden list stops ringing its row.
function hideSidebar() {
  const s = find(layout(), "sidebar");
  if (sidebarState(s) === "open") setShared("sidebar.width", s.size?.px);
  for (const key of ["spaces.cursor", "inbox.cursor"]) if (shared(key) != null) setShared(key, null);
  run("layout.hide", { id: "sidebar" });
}

// id: the section that takes the keyboard ("spaces-plus" | "inbox"), or null to leave it where it is.
// view: the Tabs, whose full size it ends (endWide; none for wide's own show, which has ended it); resize: and asks
// for PRs' own width (not tabs-plus.show).
function showSidebar(id, view, resize = true) {
  setShared("sidebar.shown", Date.now()); // before the first show: the lists forget what they missed while hidden (shared/keyboard-lib.js)
  view?.endWide(resize);
  if (id) setShared("emergence.opened", { id, at: Date.now() });
  for (const block of ["brand", "spaces", "sidebar-footer"]) run("layout.show", { id: block });
  run("layout.resize", { id: "sidebar", px: openWidth(shared("sidebar.width")) });
  run("layout.show", { id: "sidebar" });
}

// ⌘B never changes a section's fold (shared sidebar.folds; a "folded" sidebar, below 200 px, is something else). A
// folded Spaces would open to take the keyboard, so then it stays where it is.
function rail(view) {
  const state = sidebarNow();
  if (state === "open") hideSidebar();
  else if (state !== "none") showSidebar(isFolded(shared("sidebar.folds"), "spaces") ? null : "spaces-plus", view);
}

// Every agent as the Inbox counts them (sub-agents included), with the tabs and parents waiting() reads.
function agentsNow() {
  const tabbed = agents(), terms = terminals();
  return { all: [...tabbed, ...subAgents(terms, new Set(tabbed.map((a) => a.address)))],
    tabs: new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tab])), parents: new Map(terms.map((x) => [x.address, x.parent])) };
}

// Open: the Inbox takes the keyboard (switched off: its next agent). Hidden: show the sidebar with the Inbox holding
// the keyboard, unfolded if it was down to its heading (open, its own focus does that); with the Inbox switched off
// nothing shows, and the next agent that needs you is gone to as the Inbox's go() does.
const tried = (id) => { if (id && !shared(`welcome.tried.${id}`)) setShared(`welcome.tried.${id}`, true); }; // a welcome card's tick (mods/emergence-welcome)

function attention(view) {
  const state = sidebarNow(), off = shared("sidebar.off")?.inbox;
  if (state === "open" || state === "none") return run(off ? "inbox.next" : "inbox.focus");
  if (!off) {
    if (isFolded(shared("sidebar.folds"), "inbox")) setShared("sidebar.folds", withFold(shared("sidebar.folds"), "inbox", false));
    return showSidebar("inbox", view);
  }
  const { all, tabs, parents } = agentsNow(), [a] = waiting(all, tabs, parents);
  if (!a) return notify({ title: "No agent needs you" });
  if (a.sub) return run("terminal.peek", { terminal: a.address });
  run("agent.focus", { terminal: a.address });
  run("pane.focus", { terminal: a.address });
}

// Updates. The curl install links every mod into a clone of this repo, so this mod can find it: every hour it
// fetches main, and when main has moved an Update chip pulls it, reruns install.sh (new mods, keys, layouts) and,
// if a mod or layout changed, reloads the layout: a pull into the clone isn't a save Herdr sees (the mods are links),
// and switching to the shown layout is a no-op, so via main.
// No clone (copied by hand), a fork, another branch or local commits: no chip; that clone is its owner's.
// Fetches use the public URL into origin/main, so an ssh origin never asks for a key passphrase.
const ORIGIN = /github\.com[:/]rizariaputrawira\/(emergence|herdr_mods)(\.git)?$/;
const FETCH = ["fetch", "--quiet", "https://github.com/rizariaputrawira/emergence", "+main:refs/remotes/origin/main"];
async function git(dir, ...args) {
  const r = await exec("git", ["-C", dir, ...args], { timeout: 60000 });
  if (r.code !== 0) throw 0;
  return r.stdout.trim();
}
// Herdr rewrites the linked layout in place, which would block a new one: its copy goes to <home>/replaced/ first, and
// comes back if the update can't happen (install.sh's pull() does the same). No shell braces here: JS would read them.
// EMERGENCE_UPDATE stops install.sh checking mods and switching layouts; the layout reloads only if it's showing.
// refs/emergence/updated is where the last whole update ended: a retry after a pull that landed but failed later
// still reloads (no ref yet reads as changed).
const UPDATE = `set -e; d="$1"
[ "$(git -C "$d" symbolic-ref -q --short HEAD)" = main ] || { echo "error: not on main" >&2; exit 1; }
git -C "$d" ${FETCH.join(" ")}
kept=""
if ! git -C "$d" diff --quiet HEAD origin/main -- layouts && ! git -C "$d" diff --quiet HEAD -- layouts; then
  kept="$HERDR_APP_HOME"; [ -n "$kept" ] || kept="$HOME/.config/herdr-app"
  kept="$kept/replaced/layouts.$(date +%Y%m%d-%H%M%S)-$$"
  mkdir -p "$kept"; cp "$d"/layouts/*.json "$kept/"; git -C "$d" checkout --quiet HEAD -- layouts
fi
git -C "$d" merge --ff-only --quiet origin/main || { [ -z "$kept" ] || { cp "$kept"/*.json "$d/layouts/"; rm -r "$kept"; }; exit 1; }
EMERGENCE_UPDATE=1 bash "$d/install.sh" >/dev/null
if ! git -C "$d" diff --quiet refs/emergence/updated HEAD -- mods layouts themes 2>/dev/null && herdr-app status 2>/dev/null | grep -q '"layout": "emergence"'; then
  herdr-app do layout.switch --name main >/dev/null; sleep 1; herdr-app do layout.switch --name emergence >/dev/null
fi
git -C "$d" update-ref refs/emergence/updated HEAD`;

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.repos = new Map(); // repoOf's lookups
    this.asked = {}; // autoName's renames sent, by tab id
    this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    this.widths = JSON.parse(localStorage.getItem("widths") ?? "{}");
    // keyboard (layout:emergence): "cmd-shift-a": "tabs-plus.graph" toggles that panel; "tabs-plus.attention" goes to the Inbox (⌘⇧I); "tabs-plus.rail" (⌘B)
    // hides or shows the sidebar; "tabs-plus.hide" and "tabs-plus.show" do each alone, never moving the keyboard;
    // "tabs-plus.wide" is the Git panel's full size (its button, no key); "tabs-plus.worktrees" (⌘⇧O) lists every worktree
    // of the repo you're in, in Herdr's own dialog (Enter opens one as a space);
    // "tabs-plus.update" applies a pending update (the chip's click); "tabs-plus.git-changes" (⌘⇧G) is the Git panel's Changes tab's key.
    const commands = { attention: () => { tried("inbox"); attention(this); }, rail: () => rail(this), back: () => { this.restoreMain(); back(); },
      "git-changes": () => this.toggle("prs", true, "changes"), minimize: () => this.toggleMain(), restore: () => this.restoreMain(),
      hide: () => { if (sidebarNow() === "open") hideSidebar(); }, wide: () => this.wide(),
      show: () => { if (["hidden", "folded"].includes(sidebarNow())) showSidebar(null, this, false); } };
    // Full size's way back (wide): on the view, as module state outlives the copy, and never saved (see remember).
    this.wideFrom = null;
    this.restoringMain = false;
    this.mainHidSidebar = false;
    this.mainRestorePx = null;
    if (shared("tabs-plus.wide")) setShared("tabs-plus.wide", false); // only to clear the icon: full size goes by wideFrom
    if (shared("tabs-plus.mainHidden")) setShared("tabs-plus.mainHidden", false);
    // A dialog signal saved open (Herdr crashed with one up) would stop every list taking the keyboard when shown: our
    // dialogs are closed by a restart or layout switch, so close it, as moved on (no list takes the keyboard back).
    if (shared(OVER)?.open) setShared(OVER, overSignal(false, true));
    this.hidFolded = false; // the folded sidebar's hide has been sent (render)
    this.shownEnds = []; // which of an open sidebar's hidden top row and footer have been sent a show (render)
    this.order = null; // the agent order last set while the sidebar was hidden (render)
    cx.spawn(async (cx) => { for (;;) { const c = await nextCommand(); if (commands[c]) commands[c](); else if (c === "update") this.applyUpdate(cx); else if (c === "worktrees") openOverlay({ kind: "dialog", width: 560, height: 480, layout: { type: "column", children: [{ type: "block", content: { mod: "worktree", props: { space: focused()?.space, folder: focused()?.cwd, action: "open" } } }, { type: "block", size: { px: 0 }, content: { mod: "dialog-return" } }] } }); else if (PANELS.some(([id]) => id === c)) this.toggle(c, true); cx.notify(); } });
    this.update = null; // { behind, busy?, error? } once main has commits this clone lacks
    cx.spawn(async (cx) => { await cx.sleep(16); this.checkUpdate(cx); this.welcome(); }); // host calls before the first frame never resolve
    cx.timer.every(3600000, (cx) => this.checkUpdate(cx));
  }

  checkUpdate(cx) {
    cx.spawn(async (cx) => {
      try {
        const [dir, branch] = (await git(execPath("mods/tabs-plus"), "rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD")).split("\n");
        if (branch !== "main" || !ORIGIN.test(await git(dir, "remote", "get-url", "origin"))) {
          if (!this.update?.busy) this.update = null;
          return cx.notify();
        }
        await git(dir, ...FETCH);
        const [ahead, behind] = (await git(dir, "rev-list", "--left-right", "--count", "HEAD...origin/main")).split(/\s+/).map(Number);
        this.repo = dir;
        if (!this.update?.busy) this.update = behind && !ahead ? { behind } : null;
        cx.notify();
      } catch { /* offline or no clone: the next check tries again */ }
    });
  }

  // One shell, so the pull, relink and reload finish even if the pull reloads this mod mid-way.
  applyUpdate(cx) {
    const u = this.update;
    if (!u || u.busy || !this.repo) return;
    this.update = { behind: u.behind, busy: true };
    cx.spawn(async (cx) => {
      const r = await exec("bash", ["-c", UPDATE, "update", this.repo], { timeout: 300000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      const lines = (r.stderr ?? "").trim().split("\n"), why = (lines.find((l) => /^(error|fatal): /.test(l))?.replace(/^\w+: /, "") ?? lines.pop())?.replace(/:$/, "");
      this.update = r.code === 0 ? null : { behind: u.behind, error: why || `exited ${r.code}` };
      cx.notify();
    });
  }

  // Each panel keeps its own width: what the person last dragged it to, else its default. Not PRs gone full size
  // (wide): that width is the window's, not a choice. Nor any width the window can't hold (maxPanel): saved before
  // that guard, or by a stale flag, it reopened every panel over the terminal.
  remember(panel, body) {
    if (find(layout(), "main")?.hidden) return;
    const px = panel?.size?.px;
    if (panel && !panel.hidden && body?.active && px && px <= maxPanel() && !(WIDE_PANELS.has(body.active) && this.wideFrom)) {
      this.widths[body.active] = px;
      localStorage.setItem("widths", JSON.stringify(this.widths));
    }
  }

  // A saved width the window can't hold was never a choice: the default instead (and never past maxPanel).
  widthOf(id) {
    const max = maxPanel(), saved = this.widths[id];
    return Math.min(saved && saved <= max ? saved : PANELS.find(p => p[0] === id)?.[3] ?? 368, max);
  }

  show(id, forcePx = false) {
    if (this.wideFrom?.id && this.wideFrom.id !== id) {
      this.wideFrom = null;
      setShared("tabs-plus.wide", false);
    }
    run("layout.select", { stack: "panel-body", child: id });
    run("layout.resize", { id: "panel", ...(!forcePx && find(layout(), "main")?.hidden ? { weight: 1 } : { px: this.widthOf(id) }) });
    run("layout.show", { id: "panel" });
  }

  toggleMain() {
    const root = layout(), main = find(root, "main"), panel = find(root, "panel"), body = find(root, "panel-body");
    if (!main) return;
    if (main.hidden) { this.restoreMain(); return; }
    if (!panel || panel.hidden) return;
    this.remember(panel, body);
    if (this.wideFrom) {
      this.mainHidSidebar = Boolean(this.wideFrom.hid);
      this.mainRestorePx = this.wideFrom.px ?? null;
      this.wideFrom = null;
      setShared("tabs-plus.wide", false);
    } else {
      this.mainHidSidebar = false;
      this.mainRestorePx = null;
    }
    setShared("tabs-plus.mainHidden", true);
    run("layout.hide", { id: "main" });
    run("layout.resize", { id: "panel", weight: 1 });
  }

  restoreMain(resizePanel = true) {
    const root = layout(), main = find(root, "main"), panel = find(root, "panel"), body = find(root, "panel-body");
    if (!main?.hidden) return;
    const restorePx = this.mainRestorePx, restoreSidebar = this.mainHidSidebar;
    this.mainHidSidebar = false;
    this.mainRestorePx = null;
    if (shared("tabs-plus.mainHidden")) setShared("tabs-plus.mainHidden", false);
    if (resizePanel && panel && !panel.hidden && body?.active) run("layout.resize", { id: "panel", px: restorePx ?? this.widthOf(body.active) });
    run("layout.show", { id: "main" });
    if (restoreSidebar && find(root, "sidebar")?.hidden) showSidebar(null, this, false);
  }

  // The Git panel's full size, for reviewing beside an agent: an open sidebar is hidden (the keyboard stays where it
  // is), the terminal keeps its width on the left, the panel takes the rest. Again: the panel's old width, and the
  // sidebar if this hid it and it's still hidden. Showing the sidebar ends it (endWide), even if you then hide it.
  // layout() lags a little behind run(), so a press within WIDEN_MS of the last one that counted (a double-click) is
  // ignored: every other press finds layout() caught up. Only with the panel showing Git.
  wide() {
    const root = layout(), panel = find(root, "panel"), s = find(root, "sidebar"), from = this.wideFrom;
    const active = find(root, "panel-body")?.active;
    if (find(root, "main")?.hidden) return;
    if (!panel || panel.hidden || !WIDE_PANELS.has(active)) return;
    if (Math.abs(Date.now() - this.widenedAt) < WIDEN_MS) return; // none yet: NaN, so it counts; abs: the clock may be set back
    this.widenedAt = Date.now();
    setShared("tabs-plus.wide", !from); // for pr-review/agent-kanban's button: never decided by here, as shared() can be behind
    if (from) {
      this.wideFrom = null;
      run("layout.resize", { id: "panel", px: from.px });
      if (from.hid && s?.hidden) showSidebar(null);
      return;
    }
    const { hide, px } = fullSize({ node: s, saved: shared("sidebar.width"), width: windowSize().width });
    this.wideFrom = { px: panel.size?.px ?? this.widthOf(active), hid: hide, id: active };
    if (hide) hideSidebar();
    run("layout.resize", { id: "panel", px });
  }

  // Together with the sidebar, full size would leave the terminal no width. resize: the panel's own width is asked for
  // before anything shows, and render's check brings it in if it's too wide beside the sidebar.
  endWide(resize) {
    if (!this.wideFrom) return;
    const root = layout(), panel = find(root, "panel"), active = find(root, "panel-body")?.active;
    this.wideFrom = null;
    setShared("tabs-plus.wide", false);
    if (resize && panel && !panel.hidden && WIDE_PANELS.has(active)) run("layout.resize", { id: "panel", px: this.widthOf(active) });
  }

  // key: by its ⌘⇧ key, not its button. The Git panel has a key per tab (⌘⇧R Pull requests, ⌘⇧G Changes): git.last is
  // the tab it's on (pr-review's pickTab), and git.tab asks for one. A switch of tab resizes nothing, as it may be full size.
  // The welcome page, once ever, the first time a copy of this starts with the window up: after an install, or the
  // Update chip's layout switch (which closes windows, so install.sh can't open it). Without the keyboard (auto).
  welcome() {
    if (!window() || shared("welcome.shown")) return;
    setShared("welcome.shown", true);
    openOverlay({ mod: "emergence-welcome", kind: "window", key: "emergence-welcome", width: 880, height: 0.85, props: { auto: true } });
  }

  toggle(id, key = false, tab = "prs") {
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    if (!panel || !body?.children?.some(c => c.id === id)) return;
    this.remember(panel, body);
    const want = key && id === "prs" ? tab : null;
    const act = gitKey({ showing: !panel.hidden && body.active === id, tab: shared("git.last") ?? "prs", want });
    if (act === "close") {
      this.restoreMain(false);
      run("layout.hide", { id: "panel" });
    } else {
      if (want) setShared("git.tab", { tab: want, at: Date.now() }); // before it shows: its first draw may be a new copy's
      if (act === "open") this.show(id);
      tried({ graph: "agents", prs: "git", usage: "usage" }[id]);
      // Side's key and button may start a chat, so it's a command (heard once), never shared state (seen again by a
      // later draw or a new copy), and instead of the signal, so one press does one thing.
      if (id === "side") run("side.open");
      else setShared("emergence.opened", { id, at: Date.now() }); // opened on purpose: the panel takes the keyboard
    }
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one; lib panelOnSwitch), and opening or closing it records it. A jump made from a panel
  // (the Agents graph, shared "panel.carry") brings that panel along.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const carry = shared("panel.carry"), fresh = carry && carry.at !== this.carried ? carry : null; // each carry once
        if (fresh) this.carried = fresh.at;
        const want = panelOnSwitch({ stored: this.panels[space.id], enabled, carry: fresh, now: Date.now() });
        const mainHidden = Boolean(find(layout(), "main")?.hidden);
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          this.remember(panel, body);
          if (want) {
            if (mainHidden) this.restoreMain(false);
            this.show(want, mainHidden);
          } else {
            this.restoreMain(false);
            run("layout.hide", { id: "panel" });
          }
          return;
        }
        if (mainHidden) this.restoreMain();
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // Unnamed tabs take the name of their work: the branch checked out there (a worktree's), else the repo (or folder).
  // A name given here follows the branch; one the person gives (tab.rename) is theirs. "tabs.auto": tab id → the name
  // given, once a draw sees it has landed (till then it's in `asked`). A machine not loaded yet keeps its tabs' entries.
  autoName(cx) {
    const auto = shared("tabs.auto") ?? {}, keep = machines().every((m) => m.layout === "ready") ? {} : { ...auto }, all = panes();
    for (const s of spaces()) for (const tb of s.tabs) {
      if (tb.named && auto[tb.id] !== tb.name && this.asked[tb.id] !== tb.name) { delete keep[tb.id]; delete this.asked[tb.id]; continue; } // yours now
      if (tb.named) keep[tb.id] = tb.name;
      const p = all.find((x) => x.tab === tb.id && x.terminal && x.cwd);
      const name = p && (p.branch && !/^(main|master|trunk|develop)$/.test(p.branch) ? p.branch : this.repoOf(p.cwd, s.machine, cx));
      if (name && name !== tb.name && this.asked[tb.id] !== name) {
        run("tab.rename", { id: tb.id, name: (this.asked[tb.id] = name) }); // once, not every frame until it lands
        // run() can't say it failed: unlanded after 10 s, ask again. Landed, `asked` is spent once tabs.auto has the name;
        // with no draw since (Herdr covered), it's all that tells the next draw the name is ours, so it stays.
        cx.spawn(async (cx) => {
          await cx.sleep(10000);
          const tab = spaces().flatMap((x) => x.tabs).find((x) => x.id === tb.id);
          const undrawn = tab?.named && tab.name === name && shared("tabs.auto")?.[tb.id] !== name;
          if (this.asked[tb.id] === name && !undrawn) { delete this.asked[tb.id]; cx.notify(); }
        });
      }
    }
    if (JSON.stringify(keep) !== JSON.stringify(auto)) setShared("tabs.auto", keep);
  }

  // A folder's repo name (its checkout's folder), else the folder's own name, "~" at home; looked up once (again 30 s
  // after a lookup that couldn't run, e.g. its machine unreachable).
  repoOf(cwd, machine, cx) {
    const k = `${machine ?? ""}\n${cwd}`;
    if (!this.repos.has(k)) {
      this.repos.set(k, null);
      cx.spawn(async (cx) => {
        const r = !machine && isNativeWindows()
          ? await exec("git", ["rev-parse", "--show-toplevel"], { cwd }).catch(() => null)
          : await exec("sh", ["-c", 'git rev-parse --show-toplevel 2>/dev/null || { [ "$PWD" = "$HOME" ] && echo "~" || pwd; }'], { cwd, on: machine ?? undefined }).catch(() => null);
        if (r?.code === 0) this.repos.set(k, r.stdout.trim().split(/[\\/]/).pop() || null);
        else if (!machine && isNativeWindows()) this.repos.set(k, String(cwd).replace(/[\\/]+$/, "").split(/[\\/]/).pop() || null);
        else { await cx.sleep(30000); this.repos.delete(k); } // null till then, so not a lookup a frame
        cx.notify();
      });
    }
    return this.repos.get(k);
  }

  // The Inbox sets the agent order whenever it is drawn, so only a hidden sidebar needs us to: once for the same
  // agents. Shown again, forget it: the Inbox may have set another by the next hide.
  keepOrder(hidden) {
    if (!hidden) { this.order = null; return; }
    const { all, tabs, parents } = agentsNow(), order = agentOrder(waiting(all, tabs, parents), all);
    if (JSON.stringify(order) === this.order) return;
    this.order = JSON.stringify(order);
    setAgentOrder(order);
  }

  render(cx) {
    this.autoName(cx);
    // Tabs in the order last shown, for Jump (⌘E).
    const here = focused()?.tab, recent = shared("jump.recent") ?? [];
    if (here && recent[0] !== here) setShared("jump.recent", [here, ...recent.filter((x) => x !== here)].slice(0, 100));
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = (space?.tabs ?? []).filter(tab => !tab.settled || tab.active); // settled: on the inbox's shelf (the shown one stays)
    const active = shown.findIndex(tab => tab.active);
    const prevSelected = this.selected;
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action, a11y) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .role("button").when(Boolean(a11y), el => el.accessibility_label(a11y))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const sep = () => div().w(1).h(14).mx(4).flex_none().bg(t.border);
    const item = (c, i) => {
      const program = panes().find(p => p.tab === c.id && p.program?.agent)?.program ?? panes().find(p => p.tab === c.id)?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      return h_flex().id(`tab-${c.id}`).role("tab").aria_selected(c.active).h(29).px(10).gap(7).rounded(8).items_center().flex_none().text_size(13)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else { this.restoreMain(); run("tab.select", { id: c.id }); }
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().when(c.zoomed, el => el.tooltip("Pane is zoomed (Z)")).child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).role("button").accessibility_label("Close tab").tooltip("Close tab").p(2).rounded(4).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window(), side = stateOf(sidebar);
    // Folded (an old rail or dots width, or an edge dragged under 200): hidden once each time it becomes so.
    if (side !== "folded") this.hidFolded = false;
    else if (!this.hidFolded) { this.hidFolded = true; hideSidebar(); }
    // Open with its top row or footer hidden: saved at an old rail or dots width (folding hid both), then its edge
    // dragged out. Each is shown once each time it's hidden, whatever the other does: it stays in shownEnds only while
    // layout() has it hidden. showSidebar always shows both.
    const ends = side !== "open" ? [] : ["brand", "sidebar-footer"].filter((id) => find(sidebar, id)?.hidden);
    for (const id of ends) if (!this.shownEnds.includes(id)) run("layout.show", { id });
    this.shownEnds = ends;
    this.keepOrder(side === "hidden");
    // A dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / zoom() - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const blocks = new Set((body?.children ?? []).map(c => c.id));
    const enabled = [...(shared("workspace.panels") ?? ["files"]), ...OURS].filter(id => blocks.has(id));
    const prevSpace = this.space;
    this.syncPanel(space, panel, body, enabled);
    const mainHidden = Boolean(find(root, "main")?.hidden);
    const tabSwitched = prevSelected !== undefined && Boolean(selected) && selected !== prevSelected;
    const spaceSwitched = prevSpace !== undefined && Boolean(space?.id) && space.id !== prevSpace;
    if (mainHidden && (!panel || panel.hidden)) {
      if (shared("tabs-plus.mainHidden")) setShared("tabs-plus.mainHidden", false);
      if (!this.restoringMain) { this.restoringMain = true; run("layout.show", { id: "main" }); }
    } else {
      this.restoringMain = false;
      if (mainHidden && tabSwitched && !spaceSwitched) this.restoreMain();
      else if (!spaceSwitched && Boolean(shared("tabs-plus.mainHidden")) !== mainHidden) setShared("tabs-plus.mainHidden", mainHidden);
    }
    // A panel wider than the window can hold (the layout's saved state, another window's width) comes back in.
    // Not PRs at full size: wide() hides the sidebar as it resizes, and the old sidebar width would undo it.
    const wide = WIDE_PANELS.has(body?.active) && this.wideFrom;
    if (panel && !panel.hidden && !wide && !mainHidden && (panel.size?.px ?? 0) > maxPanel()) run("layout.resize", { id: "panel", px: this.widthOf(body?.active) });
    const bound = keys();
    const minKey = bound.find((b) => b.action === "tabs-plus.minimize")?.keys;
    const activePanel = panel && !panel.hidden ? body?.active : null;
    const canWide = Boolean(activePanel && WIDE_PANELS.has(activePanel));
    const openSizeMenu = () => {
      const minHint = minKey ? glyphs(minKey) : "";
      const items = wide
        ? [
            ["Split view", "tabs-plus.wide", {}, "mods/tabs-plus/panel-left.svg", "", false, false],
            ["Full width (hide terminal)", "tabs-plus.minimize", {}, "mods/tabs-plus/terminal-hide.svg", minHint, false, false],
          ]
        : [
            ["Wide (beside terminal)", "tabs-plus.wide", {}, "mods/tabs-plus/panel-left.svg", "", false, false],
            ["Full width (hide terminal)", "tabs-plus.minimize", {}, "mods/tabs-plus/terminal-hide.svg", minHint, false, false],
          ];
      openOverlay({ mod: "row-menu", kind: "popup", width: 256, height: items.length * 31 + 14, props: { items } });
    };
    const minButton = (panel && !panel.hidden) || mainHidden ? [
      mainHidden
        ? h_flex().id("terminal-minimize").h(28).px(9).gap(6).flex_none().items_center().rounded(8).text_size(12)
            .bg(t.selected).border(1).border_color(t.border).text_color(t.foreground).hover(s => s.border_color(t.input))
            .role("button").accessibility_label("Show terminal")
            .on_mouse_down("left", stop).on_click(() => this.toggleMain())
            .tooltip(minKey ? `Show terminal (${glyphs(minKey)})` : "Show terminal")
            .child(svg("mods/tabs-plus/terminal-show.svg").size(15).text_color(t.accent)).child("Show terminal")
        : wide
          ? h_flex().id("terminal-minimize").h(28).px(9).gap(6).flex_none().items_center().rounded(8).text_size(12)
              .bg(t.selected).border(1).border_color(t.border).text_color(t.foreground).hover(s => s.border_color(t.input))
              .role("button").accessibility_label("Panel size, wide")
              .on_mouse_down("left", stop).on_click(openSizeMenu)
              .tooltip("Panel size: Wide")
              .child(svg("mods/tabs-plus/terminal-hide.svg").size(15).text_color(t.accent)).child("Wide")
          : canWide
            ? h_flex().id("terminal-minimize").h(28).px(6).gap(3).flex_none().items_center().justify_center().rounded(8)
                .bg(t.chrome).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
                .role("button").accessibility_label("Panel size")
                .on_mouse_down("left", stop).on_click(openSizeMenu)
                .tooltip(minKey ? `Panel size (${glyphs(minKey)} for full width)` : "Panel size")
                .child(svg("mods/tabs-plus/terminal-hide.svg").size(15))
                .child(svg("mods/workspace-chrome/chevron-down.svg").size(10).text_color(t.dim))
            : h_flex().id("terminal-minimize").size(28).flex_none().items_center().justify_center().rounded(8)
                .bg(t.chrome).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
                .role("button").accessibility_label("Hide terminal")
                .on_mouse_down("left", stop).on_click(() => this.toggleMain())
                .tooltip(minKey ? `Hide terminal (${glyphs(minKey)})` : "Hide terminal")
                .child(svg("mods/tabs-plus/terminal-hide.svg").size(15)),
    ] : [];
    const hiddenPanels = shared("tabs.off") ?? {};
    const needs = needsLabel(needYou(agents(), terminals())), railKey = bound.find((b) => b.action === "tabs-plus.rail")?.keys;
    const barW = this.barWidth ?? Infinity;
    const baseReserved = 140 + lightsPadding + 32 + 64 + (minButton.length ? (mainHidden ? 115 : wide ? 68 : canWide ? 42 : 34) : 0)
      + (this.update ? 84 : 0) + (w?.buttons ? 104 : 0) + (side === "hidden" ? (needs ? 130 : 36) : 0);
    const panelBudget = Math.max(0, barW - baseReserved);
    const allEnabled = GROUPS.flat().filter((id) => enabled.includes(id));
    const userOff = new Set(allEnabled.filter((id) => Boolean(hiddenPanels[id])));
    const dynOff = new Set();
    let compactNames = false;
    if (Number.isFinite(barW)) {
      const estW = (ids, withNames) => ids.reduce((acc, id) => {
        const label = PANELS.find((p) => p[0] === id)?.[1] ?? "";
        const isNamed = id === activePanel || (withNames && shared("tabs.names") === true);
        return acc + (isNamed ? 36 + label.length * 7 : 30);
      }, 0) + Math.max(0, ids.length - 1) * 2 + 24;
      const shownIds = allEnabled.filter((id) => !userOff.has(id) || id === activePanel);
      if (shared("tabs.names") === true && estW(shownIds, true) > panelBudget) compactNames = true;
      const order = [...allEnabled].reverse().filter((id) => !userOff.has(id) && id !== activePanel);
      while (order.length && estW(allEnabled.filter((id) => (!userOff.has(id) && !dynOff.has(id)) || id === activePanel), !compactNames) + (userOff.size || dynOff.size ? 38 : 0) > panelBudget) {
        dynOff.add(order.shift());
      }
    }
    const panelButton = ([id, label, icon]) => {
      const on = panel && !panel.hidden && body?.active === id, key = bound.find((b) => b.action === `tabs-plus.${id}`)?.keys;
      // Only the open panel says its name (all do with Emergence settings' Panel names); every tooltip does.
      const named = on || (shared("tabs.names") === true && !compactNames);
      return h_flex().id(`panel-${id}`).h(28).px(named ? 10 : 7).gap(6).flex_none().items_center().rounded(8)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .when(on, el => el.border(1).border_color(t.border).hover(s => s.border_color(t.input)))
        .when(!on, el => el.hover(s => s.bg(t.hover).text_color(t.foreground)))
        .role("button").accessibility_label(on ? `${label}, open` : label)
        .on_mouse_down("left", stop)
        .on_click(() => this.toggle(id)).tooltip(key ? `${label} (${glyphs(key)})` : label).child(svg(icon).size(15)).when(named, el => el.child(label));
    };
    const visibleGroups = GROUPS
      .map((ids) => ids.filter((id) => enabled.includes(id) && ((!userOff.has(id) && !dynOff.has(id)) || activePanel === id)))
      .filter((ids) => ids.length);
    const overflowIds = allEnabled.filter((id) => userOff.has(id) || dynOff.has(id));
    const hasPanelsZone = visibleGroups.length > 0 || overflowIds.length > 0;
    const overflowButton = h_flex().id("panel-more").size(28).flex_none().items_center().justify_center().rounded(8)
      .bg(t.chrome).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .role("button").accessibility_label("More panels")
      .tooltip("More panels")
      .on_mouse_down("left", stop)
      .on_click(() => {
        const items = overflowIds.map((id) => {
          const [, label, icon] = PANELS.find((p) => p[0] === id);
          const key = bound.find((b) => b.action === `tabs-plus.${id}`)?.keys;
          const labelText = activePanel === id ? `${label} ✓` : label;
          return [labelText, `tabs-plus.${id}`, {}, icon, key ? glyphs(key) : "", false, false];
        });
        openOverlay({ mod: "row-menu", kind: "popup", width: 224, height: Math.min(340, items.length * 31 + 14), props: { items } });
      })
      .child(svg("mods/tabs-plus/more.svg").size(15));
    const keysKey = bound.find((b) => b.action === "mod.open:emergence-keys")?.keys;
    const settingsKey = bound.find((b) => b.action === "mod.open:emergence-settings")?.keys;
    const hiddenOnly = side !== "hidden" ? [] : [
      h_flex().id("sidebar-show").size(28).flex_none().items_center().justify_center().rounded(8).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop).on_click(() => run("tabs-plus.rail")).tooltip(railKey ? `Show the sidebar (${glyphs(railKey)})` : "Show the sidebar")
        .role("button").accessibility_label("Show the sidebar")
        .child(svg("mods/tabs-plus/panel-left.svg").size(15)),
      ...(needs ? [h_flex().id("sidebar-needs").h(28).px(6).gap(6).flex_none().items_center().rounded(8).text_size(12).text_color(t.blocked).hover(s => s.bg(t.hover))
        .on_mouse_down("left", stop).on_click(() => run("tabs-plus.attention")).role("button").accessibility_label(needs).child(div().size(6).rounded(3).bg(t.blocked)).child(needs)] : []),
    ];
    return h_flex().id("tabs-root").size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome)
      .on_size_change((size, cx) => { const nw = Math.round(size.width / zoom()); if (nw > 0 && nw !== this.barWidth) { this.barWidth = nw; cx.notify(); } })
      .on_mouse_up("left", () => { this.pressed = null; })
      .children(hiddenOnly)
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) { this.restoreMain(); run(e.delta.y > 0 ? "tab.prev" : "tab.next"); } })
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }), "New tab").tooltip("New tab"))
      .when(Boolean(minButton.length || hasPanelsZone), (el) => el.child(sep()))
      .children(minButton)
      .when(Boolean(minButton.length && hasPanelsZone), (el) => el.child(sep()))
      .children(visibleGroups.flatMap((ids, i) => [
        ...(i ? [sep()] : []),
        h_flex().gap(2).flex_none().items_center().children(ids.map((id) => panelButton(PANELS.find((p) => p[0] === id)))),
      ]))
      .when(Boolean(visibleGroups.length && overflowIds.length), (el) => el.child(sep()))
      .when(Boolean(overflowIds.length), (el) => el.child(overflowButton))
      .child(sep())
      .child(button("emergence-keys", svg("mods/tabs-plus/keyboard.svg").size(14), () => run("mod.open", { name: "emergence-keys" }), "Emergence keys").tooltip(keysKey ? `Emergence keys (${glyphs(keysKey)})` : "Emergence keys"))
      .child(button("emergence-settings", svg("mods/tabs-plus/settings.svg").size(14), () => run("mod.open", { name: "emergence-settings" }), "Emergence settings").tooltip(settingsKey ? `Emergence settings (${glyphs(settingsKey)})` : "Emergence settings"))
      .when(Boolean(this.update), (el) => {
        const u = this.update, ink = u.error ? t.blocked : t.accent;
        return el.child(h_flex().id("emergence-update").h(26).px(8).gap(6).flex_none().items_center().rounded(6).text_size(12).text_color(ink)
          .role("button").accessibility_label(u.busy ? "Updating Emergence" : u.error ? "Emergence update failed, retry" : "Update Emergence")
          .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click((_e, cx) => { this.applyUpdate(cx); cx.notify(); })
          .tooltip(u.busy ? "Pulling Emergence and relinking its mods…" : u.error ? `Update failed: ${u.error}. Click to try again.` : `Emergence has ${u.behind} new commit${u.behind === 1 ? "" : "s"} on GitHub. Click to update.`)
          .child(div().size(6).rounded(3).flex_none().bg(ink)).child(u.busy ? "Updating…" : u.error ? "Update failed" : "Update"));
      })
      .when(w?.buttons, el => el.child(div().w(1).h(14).ml(6).mr(4).flex_none().bg(t.border))
        .child(button("minimize", w.platform === "windows" ? svg("mods/tabs-plus/win-min.svg").size(16) : "−", () => run("window.minimize"), "Minimize window").tooltip("Minimize window"))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs-plus/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize"), w.maximized ? "Restore window" : "Maximize window").tooltip(w.maximized ? "Restore window" : "Maximize window"))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs-plus/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"), "Close window").tooltip("Close window").hover(s => s.bg(t.hover).text_color(t.blocked))));
  }
}
