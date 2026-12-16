// Herdr's spaces list (cloned from 0.1.15). Changed here: a plain line icon for each row (a repo, a worktree or a
// folder) instead of a coloured tile with the space's letter, and its agent's state at the end.
// Workspace spaces: worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Click to
// switch, right-click for its menu, drag to reorder.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Scrollbar } from "gpui-base";
import { spaces, machines, panes, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, nextCommand, focused, notify } from "herdr";
import { holder, listKey, sidebarHidden } from "./keyboard.js";
import { isFolded, withFold } from "./fold.js";
import { foldTitle } from "./fold-title.js";
import { parseWorktrees, headOf } from "./git-read.js";
import { tools, noMatch } from "./tools.js";
import { hover } from "./hover.js";
import { worktreeKeys } from "./worktree-keys.js";
import { closeKey } from "./close-key.js";
import { parseTrack,mergedBranches, machineOf, repoOf, nearest, actionTarget, reopened, cursorOf, changeCount, forceWarn, repoName, sweepItems, sweepReport, removes, onlyHereArgs, onlyHereCount, keptNote, branchNote, HEADER_H, ROW_H, LIST_PAD, LIST_SIDE, BOX_H, BOX_GAP, hintOf, closeTarget } from "./lib.js";
import { zoom } from "./window-fit.js";

// Back to the pane the keyboard came from (focused() keeps reporting it while a mod holds the keyboard).
export function back() {
  const f = focused();
  if (f) run("pane.focus", f.pane ? { pane: f.pane } : { terminal: f.terminal });
}

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Before a Git command that can run a program: stops Git using a folder that a repo's ordinary files also make a Git
// folder, with its author's config (filters, hooks, download programs). Git older than 2.38 isn't protected.
const SAFE = ["-c", "safe.bareRepository=explicit"];

// A row, left to right (px): PAD at each end and GAP between its parts, the chevron's SLOT (there without one too), its
// icon, its name and what follows, then the STATUS column. A repo's worktrees are INDENTed, slot and all. In a full row
// the note goes first (it needs NOTE_MIN), then the name shrinks. A folded count goes, whole, once the name's part would
// be under NAME_FROM, and the name gets its room. The arrows and the status never shrink.
const PAD = 8, GAP = 8, SLOT = 12, ICON = 14, STATUS = 14, INDENT = 20, NAME_FROM = 28, NOTE_MIN = 40, LINE = 20;
// Every part between the icon and the status is LINE high, so a line of them is too.
const oneLine = (el) => el.h(LINE).line_height(`${LINE}px`);
// Shows only its first line: what doesn't fit on it wraps to one below (LINE + GAP down), which is cut off. No text is
// measured: what wraps is decided by each part's starting width.
const firstLine = (el) => oneLine(el).gap(GAP).flex_wrap().content_start().overflow_hidden();
const slot = () => div().w(SLOT).flex_none();
const rowIcon = (name, t) => svg(`mods/spaces-plus/${name}.svg`).size(ICON).flex_none().text_color(t.dim);
// What a space is, from its git (null: not a repo, or not known yet).
const iconOf = (g) => (g ? (g.linked ? "git-branch" : "folder-git-2") : "folder");

export default class Spaces extends View {
  init(_props, cx) {
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.seen = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.asks = this.askShown = 0; // asks so far, and the last of them whose dialog opened (see ask)
    this.pressed = null;
    this.over = null;
    this.machines = [];
    this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
    for (const state of Object.values(this.reconnecting)) state.busy = false;
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    this.foldedSpaces = new Set(JSON.parse(localStorage.getItem("spaces.folded") ?? "[]"));
    this.trees = {}; // repo -> { list, track, merged }: its worktrees, their branches' ahead/behind, the merged branches
    this.othersOpen = new Set(JSON.parse(localStorage.getItem("spaces.others") ?? "[]")); // repos (main space ids) showing Other worktrees
    // The keyboard (mod.json focusable): pane.go or spaces-plus.focus gives it.
    this.fh = cx.focus_handle();
    this.kb = holder({ id: "spaces-plus", panel: false, focus: () => this.takeKeys(), held: () => this.fh.is_focused() }); // dialogs give the keyboard back (shared/keyboard.js)
    this.cur = null; // the cursor's row key
    this.mouse = false; // a click gave the list the keyboard: no ring
    this.keys = [];
    this.list = ScrollHandle.new();
    this.initTools();
    this.initHover();
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.takeKeys();
        else if (c === "back") { if (this.next?.to === "box") this.next = null; back(); } // ctrl-l (keys.json mod:spaces-plus: a binding beats on_key_down)
        else if (c === "archive" || c === "delete" || c === "force-delete") this.act(c, cx); // the confirm dialog's choice (see ask)
        else if (c === "ask-archive" || c === "ask-delete") { if (this.menuFor) this.ask(c.slice(4), this.menuFor, cx); } // row-menu
        else if (c === "ask-sweep") this.askSweep(repoOf(this.menuFor), this.menuFor); // row-menu
        else if (c === "sweep") this.sweep(cx); // the bulk delete dialog's choice (see askSweep)
        else if (c === "renamed") this.renamed(cx); // the rename dialog's (worktree-keys.js)
        else if (c === "close") this.closeAsked(cx); // the close confirm's (close-key.js)
        cx.notify();
      }
    });
    this.refreshMachines(cx);
    cx.timer.every(15000, (cx) => { if (!sidebarHidden()) this.refreshMachines(cx); });
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  // Folded to its heading (shared sidebar.folds). Not its own folds: this.folded (machines), this.foldedSpaces (repos).
  sectionFolded() { return isFolded(shared("sidebar.folds"), "spaces"); }

  // Its name was clicked. Folding closes the filter box, and gives back a keyboard that was in the list.
  toggleSection() {
    const fold = !this.sectionFolded();
    this.next = null;
    if (fold) this.closeBox();
    setShared("sidebar.folds", withFold(shared("sidebar.folds"), "spaces", fold));
    if (fold && this.fh.is_focused()) back();
  }

  // Every way Spaces takes the keyboard back (focus, dialogs, timers): to the filter box if it's open (one not drawn yet
  // is left to that draw), else to the list. A late fold (tools.js watchFold) closes the box first. Folded, it opens.
  takeKeys() {
    this.mouse = false;
    if (this.sectionFolded() && !this.opening()) this.closeBox();
    if (this.filtering) return this.focusBox();
    this.unfold();
    this.focusList();
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.seen.has(s.id)) this.born[s.id] ??= now;
    this.checkHover(cx);
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    // No blur event: the cursor ring goes when the keyboard has left (a click elsewhere, pane.go). Hidden with the sidebar
    // it isn't drawn, so this asks for no redraw (the next draw finds out; ringed is only updated there).
    this.mouse &&= this.fh.is_focused();
    if ((sp.some((s) => !this.seen.has(s.id)) || this.orderingDue(now) || this.fh.is_focused() !== this.ringed) && !sidebarHidden()) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        await Promise.all(keys.map((key) => this.check(key, cx)));
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await Promise.all([
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      ]);
      this.unsure.delete(key); // only once Git answers: till then a "couldn't ask" stands (the card's "Not a Git repo")
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await Promise.all([
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", [...SAFE, "rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      ]);
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git`, top };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
      // Its worktrees, from the main checkout (a bare repo has none: from any of them). A machine that stops
      // answering keeps the last list.
      if (!info.linked || !repo.endsWith("/.git")) {
        const [list, track, merged, head] = await Promise.all([
          exec("git", ["worktree", "list", "--porcelain"], { cwd, on }),
          exec("git", [...SAFE, "for-each-ref", "--format=%(refname:short) %(upstream:track)", "refs/heads"], { cwd, on }),
          // for Clean up's ticks; a failure ticks nothing, never costs the list
          exec("git", [...SAFE, "for-each-ref", "--merged", "HEAD", "--format=%(refname:lstrip=2) %(objectname)", "refs/heads"], { cwd, on }).catch(() => null),
          exec("git", ["rev-parse", "HEAD"], { cwd, on }).catch(() => null),
        ]);
        // ponytail: merged into the main checkout's HEAD (squash merges aren't seen): Clean up ticks less, never more
        if (list.code === 0 && track.code === 0) this.trees[info.repo] = { list: parseWorktrees(list.stdout), track: parseTrack(track.stdout),
          merged: merged?.code === 0 && head?.code === 0 ? mergedBranches(merged.stdout, head.stdout) : new Set() };
      }
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch { this.watching.delete(repo); }
    });
  }

  // ← deletes, → archives the worktree under the cursor, each after a confirm dialog (confirm-safe: Cancel selected; it
  // runs spaces-plus.<kind> on OK; a mod command carries no args, so the target waits in this.asked).
  // Delete is `git worktree remove`, never the branch. With uncommitted changes (or a status that failed) its confirm
  // offers only Delete permanently instead (red, at its left, never selected first): `git worktree remove --force`,
  // which loses the folder's uncommitted changes and untracked files. Archive hides it from the sidebar (shared
  // "spaces.archived"), on disk still; ⌘E Jump opens it, and that brings it back.
  // The branch is read first, from the folder it acts on: the row's can be old, or another folder's (a committed Git
  // folder names its own). An open space goes by that name, else its folder's, here and in what follows (act).
  async ask(kind, target, cx) {
    const { on, path, space } = target, turn = ++this.asks;
    const head = headOf(await exec("git", [...SAFE, "-C", path, "symbolic-ref", "-q", "HEAD"], { on }).catch(() => ({ code: null })));
    const label = space ? head.branch ?? base(path) : target.label;
    const [st, only] = await Promise.all([
      exec("git", [...SAFE, "-C", path, "status", "--porcelain"], { on }).catch(() => ({ code: 1 })), // a machine away
      head.known ? exec("git", [...SAFE, "-C", path, ...onlyHereArgs(head.branch)], { on }).catch(() => ({ code: 1 })) : { code: null }]);
    const n = onlyHereCount(only), note = keptNote(n, head.branch); // where unshared commits stay, or that it couldn't check
    if (turn < this.askShown) return; // slow: a newer ask's dialog has opened, and this one mustn't replace it
    this.askShown = turn;
    this.asked = { kind, target: { ...target, label }, keys: this.kb.resume || this.ringed }; // asked from the keyboard (or its menu), not a click from the terminal
    const del = kind === "delete", force = del && (st.code !== 0 || st.stdout.trim()); // plain Delete would be refused
    // Every close (Confirm, Cancel, Esc) gives the keyboard back to Spaces if it was here (shared/keyboard.js).
    // Archive's detail takes two lines (+21); the red line, two more and a gap (+50).
    openOverlay({ mod: "confirm-safe", kind: "window", key: "confirm-safe", width: 440, height: (space ? 270 : 242) + (del ? 0 : 21) + (force ? 50 : 0) + (note ? 40 : 0), props: {
      title: `${del ? "Delete" : "Archive"} worktree?`, name: label,
      detail: del ? removes(head, n) : "Hides it from the sidebar; the folder stays. Reopen it from Alt+E Jump.",
      path, warn: space ? "Its open space and terminals close." : null, note, action: force ? null : del ? "Delete" : "Archive", danger: del,
      command: { name: `spaces-plus.${kind}` },
      extra: force ? { action: "Delete permanently", warn: forceWarn(changeCount(st)), command: { name: "spaces-plus.force-delete" } } : null } });
  }

  async act(kind, cx) {
    const a = this.asked;
    this.asked = null;
    if (a?.kind !== (kind === "force-delete" ? "delete" : kind)) return; // Delete permanently is the delete confirm's
    const { on, path, label, space } = a.target;
    if (kind === "archive") setShared("spaces.archived", { ...(shared("spaces.archived") ?? {}), [JSON.stringify([on, path])]: space });
    if (space) { run("space.close", { id: space, confirmed: true }); if (a.keys) cx.timer.after(300, (cx) => { this.takeKeys(); cx.notify(); }); } // the next space's terminal takes the keyboard
    if (kind !== "archive") {
      const r = await exec("git", ["-C", path, "worktree", "remove", ...(kind === "force-delete" ? ["--force"] : []), path], { on });
      if (r.code !== 0) notify({ title: `Couldn't delete ${label}`, body: r.stderr.trim(), level: "error" });
    }
    this.refreshGit(Object.keys(this.git), cx);
  }

  // Right-click on a worktree (greyed, or an open space in one): Herdr's menu can't take items, so row-menu, with
  // archive and delete (their target waits in this.menuFor, as ask's does). Open spaces keep Rename and Close.
  worktreeMenu(target) {
    this.menuFor = target;
    const I = "mods/workspace-chrome/";
    const items = [
      ...(target.space
        ? [["Rename", "space.rename", { id: target.space }, I + "square-pen.svg"], ["Close space", "space.close", { id: target.space }, I + "x.svg"]]
        : [["Open", "space.new", { folder: target.path, machine: target.on ?? "" }, I + "plus.svg", "↵"]]),
      ["Archive worktree…", "spaces-plus.ask-archive", {}, I + "archive.svg", "a", true, true], // stays: its confirm follows
      ["Delete worktree…", "spaces-plus.ask-delete", {}, "mods/row-menu/trash.svg", "⌫", false, true, { danger: true }],
      ["Delete worktrees…", "spaces-plus.ask-sweep", {}, "mods/row-menu/trash.svg", window()?.platform === "macos" ? "⇧⌫" : "Shift+⌫", false, true, { danger: true }],
    ];
    openOverlay({ mod: "row-menu", kind: "popup", width: 230, height: 190, props: { items } });
  }

  // ⇧←, the row menu or Clean up: tick several of one repo's worktrees to delete at once (worktree-sweep), `target` and
  // `ticks` ticked. No repo: none. A repo whose list isn't known (its main checkout isn't open): only `target`. The
  // dialog sends its plan back in shared "spaces.sweep" and runs spaces-plus.sweep.
  askSweep(repo, target = null, ticks = []) {
    const ps = panes(), opens = [];
    for (const s of spaces()) {
      const g = this.git[where(s, ps)];
      if (g?.linked) opens.push({ repo: g.repo, top: g.top, branch: g.branch, id: s.id });
    }
    const list = this.trees[repo]?.list ?? [null, ...(target ? [target] : [])]; // sweepItems skips the first, the main checkout
    const items = repo ? sweepItems(repo, list, opens, shared("spaces.archived") ?? {}) : [];
    this.sweepKeys = this.kb.resume || this.ringed; // asked from the keyboard (or its menu), as ask's
    // a large window, to read the whole list (it scrolls past what fits)
    openOverlay({ mod: "worktree-sweep", kind: "window", key: "worktree-sweep", width: 0.7, height: 0.85,
      // An open space's top can be /private/tmp where git lists /tmp: its space id finds it too.
      props: { items, ticked: items.filter((it) => ticks.includes(it.key) || (target && (it.path === target.path || (target.space && it.space === target.space)))).map((it) => it.key) } });
  }

  // The bulk delete's plan: close their open spaces, then `git worktree remove` each, --force only where the plan
  // says (the red choice, a changed one). One at a time: worktrees of one repo share its git folder's lock.
  async sweep(cx) {
    const s = shared("spaces.sweep");
    if (!Array.isArray(s?.remove) || Date.now() - s.at > 10000) return;
    setShared("spaces.sweep", null); // once
    const removed = [], failed = [];
    for (const it of s.remove) if (it.space) run("space.close", { id: it.space, confirmed: true });
    if (this.sweepKeys && s.remove.some((it) => it.space)) cx.timer.after(300, (cx) => { this.takeKeys(); cx.notify(); }); // as act's
    for (const it of s.remove) {
      const r = await exec("git", ["-C", it.path, "worktree", "remove", ...(it.force ? ["--force"] : []), it.path], { on: it.on });
      if (r.code === 0) removed.push(it);
      else failed.push([it.label, r.stderr.trim()]);
    }
    const gone = new Set(removed.map((it) => it.key)), archived = shared("spaces.archived") ?? {};
    if (Object.keys(archived).some((k) => gone.has(k))) setShared("spaces.archived", Object.fromEntries(Object.entries(archived).filter(([k]) => !gone.has(k))));
    notify(sweepReport(removed.map((it) => it.label), s.skip, failed));
    this.refreshGit(Object.keys(this.git), cx);
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.seen.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.seen.has(w.id) && ready(w)) this.seen.add(w.id);
    // noRepo: Git said for sure the folder its terminal is in is no repo (not "couldn't ask", nor not asked yet); noGit: and that's the space's own.
    const list = sp.map((w, i) => {
      const k = where(w, ps), noRepo = this.git[k] === null && !this.unsure.has(k);
      return { w, i, g: this.git[k] ?? null, noRepo, noGit: noRepo && JSON.parse(k)[1] === w.folder };
    });
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.seen.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer. Each repo's worktrees go under it. With Spaces
  // folded none is drawn, but they're still worked out: a space not seen would have checkNew ask for redraws forever.
  // Filter text looks past every fold and changes none; spaces.want stays what it is without the text.
  grouped(t, sectionFolded) {
    const archived = shared("spaces.archived") ?? {}, open = (this.open = this.ordered()), back = reopened(archived, open);
    if (back.length) setShared("spaces.archived", Object.fromEntries(Object.entries(archived).filter(([k]) => !back.includes(k))));
    const { text, remote, rows, shown, first, unfiltered } = this.rowsNow(archived);
    this.rows = shown;
    const keys = shown.map((r) => r.key);
    if (text && !keys.includes(this.cur) && (text !== this.searched || !this.cur)) this.cur = first()?.key; // new text hid its row
    this.searched = text;
    this.cur = nearest(keys, this.keys, this.cur ?? `s:${spaces().find((s) => s.active)?.id}`);
    this.keys = keys;
    // The key of each drawn child (null: a header, a note), for scroll_to_item.
    const drawn = (this.drawn = []);
    const out = (key, el) => { drawn.push(key); return el; };
    const publish = (want) => { if (want !== shared("spaces.want")) setShared("spaces.want", want); };
    const rowOf = { wt: this.worktreeRow, others: this.othersRow, clean: this.cleanRow };
    const draw = (r) => out(r.key, this.withHover((rowOf[r.kind] ?? this.row).call(this, r, t), r, t));
    publish(sectionFolded ? HEADER_H : HEADER_H + (this.filtering ? BOX_H + BOX_GAP : 0) + LIST_PAD + unfiltered * ROW_H + (remote.length ? (remote.length + 1) * 26 : 0));
    if (sectionFolded) return [];
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.seen.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(8).items_center().text_size(12).text_color(t.dim).child("Loading…");
    const none = text && !shown.length ? [out(null, noMatch(t))] : [];
    if (!remote.length) return !text && loading(null) && !rows.length ? [out(null, loadingRow(null))] : [...none, ...rows.map(draw)];
    const machineNames = [null, ...remote];
    return none.concat(machineNames.flatMap((m) => {
      const mine = rows.filter((r) => machineOf(r) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      if (text && !rebuilt && !mine.length) return [];
      const folded = !text && this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(8).gap(7).items_center().text_size(11).text_color(t.dim)
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (this.query()) return; // it looks unfolded, and stays as saved
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .child(icon)
        .child(div().flex_1().truncate().child(m ?? "This computer"))
        .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
        .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
          .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
          .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
            .hover(s => s.text_color(t.foreground))
            .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
            .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
            .child(repair?.busy ? "Connecting…" : "Connect"))))
        .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).role("button").accessibility_label("New space").tooltip("New space").cursor_pointer().flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
        .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none());
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there");
      if (rebuilt) return [out(null, head)];
      const guidance = login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      return [out(null, head), ...guidance.map((g) => out(null, g)), ...(folded ? [] : mine.length ? mine.map(draw) : [out(null, loading(m) ? loadingRow(m) : empty)])];
    }));
  }

  // The name, then at the right only what's unusual (lib.js branchNote): "herdr \u00b7 spike". Their part takes the spare
  // space. It starts from NAME_FROM, whatever the name's length, so a long name doesn't hide the count. The note wraps
  // out of sight unless it has NOTE_MIN beside the whole name: never a few stray dots of it.
  nameAndNote({ w, g, tree }, t) {
    const note = g ? branchNote({ name: w.name, repo: g.name, branch: g.branch, tree }) : "";
    return firstLine(h_flex()).flex_grow(1).flex_shrink(1).flex_basis(NAME_FROM).min_w(0).items_center()
      .child(oneLine(div()).flex_shrink(1).min_w(0).max_w(150).truncate().text_color(t.foreground).child(w.name))
      .when(Boolean(note), (el) => el.child(oneLine(h_flex()).flex_1().min_w(NOTE_MIN).justify_end().items_center().text_size(12).text_color(t.dim)
        .child(div().min_w(0).truncate().child(note))));
  }

  // What's between a row's icon and its status. With a count (a folded repo's worktrees, else 0) it's all in one part,
  // where the count, being last, wraps out of sight if it doesn't fit whole. Without one they're straight in the row, where nothing wraps.
  middle({ w, g, tree }, count, t) {
    const parts = [this.nameAndNote({ w, g, tree }, t), ...(g?.ahead > 0 || g?.behind > 0 ? [this.arrows(g, t)] : [])];
    if (!count) return parts;
    return [firstLine(h_flex()).flex_1().min_w(0).items_center().children([...parts,
      oneLine(div()).flex_none().text_size(12).text_color(t.dim).child(`${count} worktree${count === 1 ? "" : "s"}`)])];
  }

  // Ahead and behind, "\u21912 \u21931": never squeezed, whatever the name.
  arrows(g, t) {
    return oneLine(h_flex()).flex_none().gap(5).items_center().text_size(12)
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  row({ w, i, g, tree, kids }, t) {
    const on = w.active;
    const folded = !this.query() && this.foldedSpaces.has(w.id);
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(PAD)
      .h(ROW_H)
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.ring(`s:${w.id}`), (el) => el.border_1().border_color(t.accent))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) { this.cur = `s:${w.id}`; run("space.select", { id: w.id }); }
        cx.notify();
      })
      .on_mouse_down("right", () => { const a = actionTarget({ kind: "space", g, w }); a ? this.worktreeMenu(a) : this.menu(w); })
      .child(
        h_flex()
          .gap(GAP)
          .items_center()
          .justify_end() // only matters if something can't fit (arrows of four digits): it goes past the left, not the status
          .when(Boolean(tree), el => el.pl(INDENT))
          .child((this.query() ? this.rows.some((r) => r.parent === `s:${w.id}`) : kids) // with filter text, only if one of them shows
            ? slot().id(`fold-${w.id}`).role("button").accessibility_label(folded ? `Unfold ${w.name}` : `Fold ${w.name}`).tooltip(folded ? "Unfold" : "Fold").cursor_pointer().text_color(t.dim).hover(s => s.text_color(t.foreground))
              .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.fold(w.id, cx); })
              .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(SLOT))
            : slot())
          .child(rowIcon(iconOf(g), t))
          .children(this.middle({ w, g, tree }, folded ? kids : 0, t))
          .child(this.mark(w.status, t)),
      );
  }

  fold(id, cx) {
    if (this.query()) return; // every repo looks unfolded, and stays as saved
    this.saveFolds(this.foldedSpaces.has(id) ? [...this.foldedSpaces].filter((k) => k !== id) : [...this.foldedSpaces, id]);
    cx.notify();
  }

  // A space's agent state, in the column at the end of its row: needs you, working, done, each its own shape; empty when
  // idle or with no space, so nothing moves when one shows.
  mark(status, t) {
    const column = h_flex().w(STATUS).flex_none().items_center().justify_center();
    if (status === "blocked") return column.child(div().size(7).rounded(4).flex_none().bg(t.blocked));
    if (status === "working") return column.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working));
    if (status === "done") return column.child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(t.done));
    return column;
  }

  // A worktree with no space yet: greyed; a click opens a space there.
  worktreeRow(r, t) {
    return h_flex().id(`wt-${r.key}`).px(PAD).h(ROW_H).flex_none().rounded(8).gap(GAP).items_center().text_color(t.dim)
      .hover((s) => s.bg(t.hover))
      .when(this.ring(r.key), (el) => el.border_1().border_color(t.accent))
      .on_click(() => run("space.new", { folder: r.path, machine: r.on ?? "" }))
      .on_mouse_down("right", () => this.worktreeMenu(actionTarget(r)))
      .child(slot().ml(INDENT))
      .child(rowIcon("git-branch", t))
      .child(div().flex_1().min_w(0).truncate().text_size(13).child(r.label))
      .when(r.ahead > 0, (el) => el.child(div().flex_none().text_size(12).child(`\u2191${r.ahead}`)))
      .when(r.behind > 0, (el) => el.child(div().flex_none().text_size(12).child(`\u2193${r.behind}`)))
      .child(this.mark(null, t));
  }

  // A repo's worktrees with no space, folded into one row (open: listed under it, then Clean up).
  othersRow(r, t) {
    return h_flex().id(`others-${r.key}`).px(PAD).h(ROW_H).flex_none().rounded(8).gap(GAP).items_center().text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .when(this.ring(r.key), (el) => el.border_1().border_color(t.accent))
      .on_click((_e, cx) => this.toggleOthers(r.id, cx))
      .child(svg(`mods/workspace-chrome/chevron-${r.open ? "down" : "right"}.svg`).size(SLOT).ml(INDENT).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(13).child("Other worktrees"))
      .child(div().flex_none().text_size(12).child(String(r.n)));
  }

  // Clean up: the Delete worktrees dialog for this repo, the merged ones above it ticked; it shows changes and asks.
  cleanRow(r, t) {
    return h_flex().id(`clean-${r.key}`).px(PAD).h(ROW_H).flex_none().rounded(8).items_center().text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .when(this.ring(r.key), (el) => el.border_1().border_color(t.accent))
      .on_click(() => this.askSweep(r.repo, null, r.ticks))
      .child(div().ml(INDENT + SLOT + GAP).text_size(13).child("Clean up\u2026"));
  }

  toggleOthers(id, cx) {
    this.othersOpen.has(id) ? this.othersOpen.delete(id) : this.othersOpen.add(id);
    localStorage.setItem("spaces.others", JSON.stringify([...this.othersOpen]));
    cx.notify();
  }

  ring(key) {
    return this.cur === key && this.shows;
  }

  // The Agents graph rings where this cursor is (agent-graph lib's ringed): shared only while this list has the
  // keyboard, and only when it changes (setShared writes to disk and redraws every mod).
  shareCursor(key, value) {
    const k = JSON.stringify(value);
    if (k === this.cursorShared) return;
    this.cursorShared = k;
    setShared(key, value && { ...value, at: Date.now() });
  }

  // Keys while the list holds the keyboard. pane.go releases only
  // a keyboard pane.go gave, not one this mod took (spaces-plus.focus, ⌘B): so ctrl-j goes to the inbox by name, and
  // ctrl-l / Esc focus the pane focused() still reports, the one you came from.
  // The first check stays first: a key pressed in the filter box can come this far (tools.js boxKey). While the box is open,
  // whoever has the keyboard, no key opens a delete or archive dialog, and a held Enter (maybe from the box) does nothing.
  // Accepted: just after Filter's click the list may still act on ↑, ↓, j, k, h and a new Enter (it can open a space or worktree).
  key(k, cx, held = false) {
    if (!this.fh.is_focused()) return;
    this.mouse = false;
    const rows = this.rows ?? [], i = rows.findIndex((r) => r.key === this.cur), r = rows[i];
    if (this.filtering && (["left", "right", "shift-left", "backspace", "delete", "shift-backspace", "shift-delete", "a", "n", "o", "r"].includes(k) || (k === "enter" && (held || r?.kind === "clean")))) return;
    const vim = k === "h" || k === "l";
    k = listKey(k); // h/j/k/l beside the arrows; arrows and h/l only move and fold, never delete or archive
    if (k === "ctrl-j") return run("inbox.focus");
    if (k === "ctrl-l" || k === "escape") return back();
    if (["up", "down", "left", "right", "enter", "backspace", "delete", "shift-backspace", "shift-delete", "a", "n", "o", "r"].includes(k) && this.sectionFolded()) return this.takeKeys(); // the keys below: folded, with the keyboard still here, they only open it
    if (["n", "o", "r"].includes(k)) { if (r && !held) this.worktreeKey(k, r, cx); return; } // worktree-keys.js
    if (k === "shift-backspace" || k === "shift-delete") { if (!held) this.askSweep(repoOf(r), r && actionTarget(r)); return; } // ⇧⌫ ticks several
    if (k === "up" || k === "down") this.cur = rows[Math.max(0, Math.min(rows.length - 1, i + (k === "up" ? -1 : 1)))]?.key ?? null;
    else if (!r) return;
    else if (vim && this.filtering) this.cur = (k === "left" && r.parent) || this.cur; // no saved fold changes
    else if ((k === "backspace" || k === "delete") && actionTarget(r)) { if (!held) this.ask("delete", actionTarget(r), cx); }
    else if ((k === "backspace" || k === "delete") && closeTarget(r)) { if (!held) this.askClose(closeTarget(r)); } // close-key.js
    else if (k === "a" && actionTarget(r)) { if (!held) this.ask("archive", actionTarget(r), cx); }
    else if (r.kind === "others" && (k === "enter" || (k === "right" && !r.open) || (k === "left" && r.open))) this.toggleOthers(r.id, cx); // → opens, ← closes
    else if (r.kind === "clean" && k === "enter") this.askSweep(r.repo, null, r.ticks);
    else if (k === "right" && r.kids && this.foldedSpaces.has(r.w.id)) this.fold(r.w.id, cx);
    else if (k === "left" && r.parent) this.cur = r.parent;
    else if (k === "left" && r.kids && !this.foldedSpaces.has(r.w.id)) this.fold(r.w.id, cx);
    else if (k === "enter") run(r.kind === "wt" ? "space.new" : "space.select", r.kind === "wt" ? { folder: r.path, machine: r.on ?? "" } : { id: r.w.id });
    this.scrollTo(this.cur);
    cx.notify();
  }

  // Every space with its Git info, shown or not (r renames each space on a worktree).
  allSpaces() { const ps = panes(); return spaces().map((w) => ({ w, g: this.git[where(w, ps)] })); }

  // The height the layout really gave this block, for the inbox's sum of the column (shared "spaces.h").
  shown(size) {
    const h = Math.round(size.height / zoom());
    if (h !== this.shownH) { this.shownH = h; setShared("spaces.h", h); }
  }

  render(cx) {
    const t = theme();
    // A colour for each space (shared space.colors): nothing here draws it, Herdr's own picker does.
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    this.kb.tick(cx);
    this.ringed = this.fh.is_focused();
    this.shows = this.ringed && !this.mouse; // the ring, its hint and the Agents graph's ring
    if (this.ringed && shared("sidebar.keys") !== "spaces") setShared("sidebar.keys", "spaces"); // which way a switched-off inbox passes the keyboard
    this.shareCursor("spaces.cursor", this.shows ? cursorOf((this.rows ?? []).find((r) => r.key === this.cur)) : null);
    const sectionFolded = this.sectionFolded(), showTools = this.onHeading || this.filtering;
    const section = v_flex().id("spaces").size_full().min_h(0).bg(t.chrome).text_size(13).on_size_change((size) => this.shown(size)) // the id: on_size_change needs one
      .track_focus(this.fh).on_key_down((e, cx) => this.key(e.keystroke, cx, e.is_held))
      .child(h_flex().id("spaces-heading").on_hover((on, cx) => this.hoverHeading(on, cx)).h(HEADER_H).pl(16).pr(10).flex_none().items_center().justify_between().text_size(12).text_color(t.dim)
        .child(foldTitle(t, { id: "spaces-fold", label: "Spaces", folded: sectionFolded, toggle: () => this.toggleSection() }))
        .child(div().flex_1())
        .when(showTools, (el) => el.children(this.toolButtons(t)))
        .when(this.shows && !sectionFolded && !showTools, (el) => { const r = (this.rows ?? []).find((x) => x.key === this.cur); return el.child(div().flex_none().pr(6).text_size(11).text_color(t.muted).child(hintOf(r, Boolean(r?.w && this.foldedSpaces.has(r.w.id))))); })
        .child(div().id("space-new").role("button").accessibility_label("New space").tooltip("New space").cursor_pointer().size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => { this.next = null; run("space.new"); }).child(svg("mods/workspace-chrome/plus.svg").size(14))));
    const rows = this.grouped(t, sectionFolded);
    this.afterRows(sectionFolded, cx);
    this.afterHover(cx);
    if (sectionFolded) return section;
    return section.when(this.filtering, (el) => el.child(this.filterBox(t)))
      .child(div().relative().flex_1().min_h(0)
        .child(v_flex().id("spaces-list").size_full().px(LIST_SIDE).pb(LIST_PAD).overflow_y_scroll().track_scroll(this.list)
          .on_mouse_down("left", () => { this.mouse = true; })
          .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
          .children(rows))
        // Herdr's bar, cut to about 2px by the strip it's in; it still drags.
        .child(div().absolute().top(0).bottom(0).right(0).w(5).overflow_hidden()
          .child(Scrollbar.vertical("spaces-list").absolute().inset_0())));
  }
}

Object.assign(Spaces.prototype, tools, hover, worktreeKeys, closeKey);
