// Changes: what a worktree hasn't committed, read-only. Its files, and the picked one's diff. They're methods of
// PrReview, which main.js adds. changes-read.js reads Git, and nothing here does.
//
// The diff is drawn by diff-view.js, whose methods, and the handlers they leave in what they draw, keep find, the
// scrollbars, sizes and more on `this`. Here they're called on this.changesPane instead: an object that inherits from
// the view, with its own copy of everything they write, so PR review's never changes (diffPane).
import { div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Scrollbar, v_virtual_list } from "gpui-base";
import { agents, panes } from "herdr";
import { agentsIn, firstWith } from "./changes-lib.js";
import { ENTRY, picked, newLane, changesReads } from "./changes-read.js";
import { icon, mark, shown, writtenOut, URGENT, NARROW, PICKER_ROWS, thousands } from "./ui.js";
import { diffPane } from "./diff-view.js";
import { folderName } from "./log-lib.js";

const CHECK_MS = 1000;
const LIST_W = 330, ROW_H = 30;
const WORD = { A: "Added", D: "Deleted", M: "Modified", U: "Conflict" };
const INK = { A: "done", D: "idle", M: "working", U: "blocked" }; // the theme's status colours

const pickerRows = (worktrees, open) => firstWith(worktrees, open, PICKER_ROWS);
// The highlighted row: the worktree at path, or the open one if it's gone, else none (-1). A path, not an index: the
// picker's re-read can add or take away rows above it.
const pickIndex = (rows, path, open) => {
  const at = rows.findIndex((w) => w.path === path);
  return at >= 0 ? at : rows.findIndex((w) => w.path === open);
};

// ---- drawing ----

const statusLetter = (t, f) => div().w(14).flex_none().text_size(12).font_semibold().text_color(t[INK[f.letter]]).child(f.letter);

// No handlers: Herdr refuses them in a virtual list's rows (the list has on_item_click).
function listRow(t, f, on) {
  const at = f.path.replace(/\/$/, "").lastIndexOf("/"), folder = f.path.slice(0, Math.max(0, at));
  return h_flex().id(`change-${f.file}`).w_full().h(ROW_H).flex_none().px(16).gap(8).items_center().cursor_pointer()
    .tooltip(`${f.path}\n${WORD[f.letter]}${f.untracked ? ", not tracked" : ""}`)
    .when(on, (el) => el.bg(t.selected)).hover((x) => x.bg(on ? t.selected : t.hover))
    .child(statusLetter(t, f))
    .when(f.letter === "U", (el) => el.child(div().flex_none().text_size(11).text_color(t.blocked).child(WORD.U)))
    .child(div().min_w(0).truncate().child(f.path.slice(at + 1)))
    .when(Boolean(folder), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(folder)));
}

export const changesView = {
  ...changesReads,

  // Once, in init(). In a list with no PR list beside it, 760 px has room for the diff too (side).
  initChanges(cx) {
    const view = this;
    this.changesPane = diffPane(view, {
      // Changes' own. folder: the focused pane's, once it's asked about (null: ask again). asked: the last one checked, in
      // lanes.folder. home: what was found (topOf) in the folder homeOf, with any error since. pin: a chosen worktree.
      // visit: the shown worktree while it's kept up to date. picking: the worktree picker is open. pickPath: its highlighted
      // worktree's path.
      states: new Map(), lanes: { folder: newLane() }, folder: null, asked: null, home: null, homeOf: null, pin: null, visit: null,
      picking: false, pickPath: null, pickScroll: ScrollHandle.new(),
      // expand() would ask the forge for an uncommitted file's lines, or the branch being compared: no hidden lines here.
      readOnly: true,
      // Only the picked file is read, so there's no "All files" (the conversation's find has none either).
      findBar(t, d) { return view.findBar.call(this, t, { ...d, pane: "talk" }); },
      stepFile(s, d, by) {
        const fi = d.fi < 0 ? 0 : Math.max(0, Math.min(d.fi + by, d.files.length - 1));
        if (fi === d.fi) return;
        d.fi = fi;
        s.scroll[ENTRY] = 0;
        if (!this.narrow) s.level = "diff"; // made narrow, it still shows
        this.treeScroll.scroll_to_item(fi);
      },
    });
    cx.timer.every(CHECK_MS, (cx) => { this.endLostReads(cx); this.syncChanges(cx); });
  },

  // Its tab is chosen, or another is.
  showChanges(on, cx) { this.changesOn = on; this.syncChanges(cx); },

  // ---- keys ----

  // A key pressed while Changes shows. Returns whether it's one of its own, and done; the rest are for whoever's next.
  changesKey(e, cx) {
    const used = this.changesPane.picking ? this.worktreeKey(e.key, cx) : this.fileKey(e);
    if (used) { cx.stop_propagation(); cx.notify(); }
    return used;
  },

  fileKey({ key, modifiers }) {
    const c = this.changesPane, s = c.cur, d = s?.diffs.get(ENTRY), file = s && picked(c, s);
    if (key === "f" && (modifiers.platform || modifiers.control) && file) c.openFind(s);
    else if (key === "escape" && c.finding) c.closeFind();
    else if (key === "escape" && c.narrow && file) this.backToFiles();
    else if (c.typing || !d?.files.length) return false; // the find box's own keys
    else if (key === "up" || key === "down") c.stepFile(s, d, key === "down" ? 1 : -1);
    else if (key === "enter" && c.narrow && !file) c.pickFile(s, d, Math.max(0, d.fi));
    else return false;
    return true;
  },

  backToFiles() {
    const c = this.changesPane;
    c.cur.level = "list";
    if (c.finding) c.closeFind();
  },

  worktreeKey(key, cx) {
    const c = this.changesPane, worktrees = pickerRows(c.cur.worktrees, c.cur.id.repo), n = worktrees.length;
    const at = pickIndex(worktrees, c.pickPath, c.cur.id.repo);
    if (key === "escape") c.picking = false;
    else if (key === "enter") { if (at >= 0) this.pickWorktree(worktrees[at], cx); } // with none highlighted, it does nothing
    else if ((key === "up" || key === "down") && n) {
      const next = (Math.max(0, at) + (key === "down" ? 1 : n - 1)) % n;
      c.pickPath = worktrees[next].path;
      c.pickScroll.scroll_to_item(next);
    } else return false;
    return true;
  },

  toggleWorktrees(cx) {
    const c = this.changesPane, { id } = c.cur;
    c.picking = !c.picking;
    if (!c.picking) return;
    if (c.finding) c.closeFind();
    c.pickPath = id.repo;
    this.handle.focus(); // for its keys
    this.readChanges("list", cx); // the worktrees there are now
  },

  pickWorktree({ path }, cx) {
    const c = this.changesPane;
    c.picking = false;
    this.pinWorktree({ root: path, machine: c.cur.id.machine }, cx);
  },

  // ---- drawing ----

  // All of Changes, for under the panel's or the window's header. A drag on a scrollbar follows the pointer anywhere.
  drawChanges(t, cx) {
    const c = this.changesPane;
    c.narrow = (this.width ?? NARROW) < NARROW;
    this.syncChanges(cx);
    const s = c.cur;
    if (!s) return this.noWorktree(t);
    if (c.visit?.ready) this.showPicked(cx);
    const f = picked(c, s), fileError = f && (f.say ?? f.text) != null ? f.error : null;
    const error = (s.read ? s.error ?? fileError : null) ?? c.home?.error; // the pane's folder's: what shows may not be its worktree
    return v_flex().id("changes").flex_1().min_w(0).h_full()
      .on_window_mouse_move((e, cx) => {
        if (c.bar && e.pressed_button === "left") c.barMove(e, cx);
        else c.bar = null; // let go outside the window
      })
      .on_window_mouse_up("left", () => { c.bar = null; })
      .child(this.changesHead(t, s))
      .when(c.picking, (el) => el.child(this.worktreePicker(t, s)))
      .when(Boolean(error), (el) => el.child(h_flex().flex_none().px(16).py(8).gap(12).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.blocked).child(shown(error))).child(this.tryAgain(t))))
      .child(this.changesBody(t, s));
  },

  tryAgain(t) { return this.button(t, "changes-retry", "Try again", (cx) => this.refreshChanges(cx)); },

  noWorktree(t) {
    const { home, lanes } = this.changesPane;
    if (home?.error) return this.quiet(t, shown(home.error), this.tryAgain(t));
    return this.quiet(t, home?.none ?? (lanes.folder.busy ? "Loading changes…" : "Focus a terminal in a git repository to see its changes."));
  },

  // The worktree (its name opens the picker) and its branch; then how many files, and who's still working here.
  changesHead(t, s) {
    const c = this.changesPane, { repo, machine } = s.id, n = s.diffs.get(ENTRY).files.length;
    const working = agentsIn(repo, machine, agents(), panes(), s.worktrees.map((w) => w.path)).filter((a) => a.status === "working");
    const who = working.length > 1 ? `${working.length} agents are` : `${working[0]?.program?.name ?? "An agent"} is`;
    const quiet = (text) => div().min_w(0).truncate().text_size(12).text_color(t.muted).child(text);
    return v_flex().flex_none().px(8).py(8).gap(4).border_b(1).border_color(t.border)
      .child(h_flex().min_w(0).gap(8).items_center()
        .child(h_flex().id("changes-worktree").min_w(0).h(26).px(8).gap(6).items_center().rounded(6).cursor_pointer()
          .bg(c.picking ? t.selected : t.raised).hover((x) => x.bg(t.hover)).tooltip(`${writtenOut(repo)}\nShow another worktree`)
          .on_click((_e, cx) => { this.toggleWorktrees(cx); cx.notify(); })
          .child(this.treeIcon(t, s, repo))
          .child(div().min_w(0).truncate().font_medium().child(writtenOut(s.name)))
          .child(icon("chevron-down").size(12).flex_none().text_color(t.dim)))
        .when(s.read, (el) => el.child(quiet(s.oid ? shown(s.branch ?? "detached HEAD") : "No commits yet"))))
      .when(s.read || working.length > 0, (el) => el.child(h_flex().min_w(0).px(8).gap(12).items_center()
        .when(s.read, (x) => x.child(quiet(s.limited ? "Showing the first 1,000 files" : `${n} file${n === 1 ? "" : "s"}`)))
        .when(working.length > 0, (x) => x.child(h_flex().min_w(0).gap(6).items_center().child(mark(t, "working")).child(quiet(`${who} still working here`))))));
  },

  // As in the sidebar: the repo's own folder, or a worktree linked to it.
  treeIcon(t, s, path) { return icon(!s.mainTree || s.mainTree === path ? "folder-git-2" : "git-branch").size(14).flex_none().text_color(t.dim); },

  worktreePicker(t, s) {
    const c = this.changesPane, all = agents(), where = panes(), tops = s.worktrees.map((w) => w.path);
    const listed = pickerRows(s.worktrees, s.id.repo), more = s.treesTotal - listed.length, lit = pickIndex(listed, c.pickPath, s.id.repo);
    const row = (w, i) => {
      const here = agentsIn(w.path, s.id.machine, all, where, tops), state = Object.keys(URGENT).find((k) => here.some((a) => a.status === k));
      return h_flex().id(`changes-worktree-${i}`).h(ROW_H).mx(6).px(8).gap(8).flex_none().items_center().rounded(6).cursor_pointer().tooltip(writtenOut(w.path))
        .when(i === lit, (el) => el.bg(t.selected)).hover((x) => x.bg(t.hover))
        .on_click((_e, cx) => { this.pickWorktree(w, cx); cx.notify(); })
        .child(div().w(12).flex_none().text_size(12).text_color(t.accent).child(w.path === s.id.repo ? "✓" : ""))
        .child(this.treeIcon(t, s, w.path))
        .child(div().min_w(0).truncate().child(writtenOut(folderName(w.path))))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(shown(w.branch ?? "detached HEAD")))
        .when(Boolean(state), (el) => el.child(mark(t, state)).child(div().flex_none().text_size(12).text_color(t.muted).child(URGENT[state])));
    };
    const none = s.treesError ? shown(s.treesError) : tops.length ? null : "Loading worktrees…";
    const quiet = (text) => div().px(14).pb(8).text_size(12).text_color(t.muted).child(text);
    return v_flex().flex_none().mx(8).mt(8).max_w(480).rounded(8).overflow_hidden().bg(t.surface).border_1().border_color(t.border).shadow_lg()
      .child(v_flex().id("changes-worktrees").max_h(264).py(6).overflow_y_scrollbar().track_scroll(c.pickScroll).children(listed.map(row))
        .when(more > 0, (el) => el.child(div().px(14).py(6).text_size(12).text_color(t.muted).child(`${thousands(more)} more`))))
      .when(s.treesTotal > s.worktrees.length, (el) => el.child(quiet("Showing the first 1,000 worktrees")))
      .when(Boolean(none), (el) => el.child(quiet(none)));
  },

  // Wide: the files beside the picked one. Narrow: the files, or the picked one with a way back.
  changesBody(t, s) {
    const c = this.changesPane, d = s.diffs.get(ENTRY), f = picked(c, s);
    if (!s.read) return s.error ? this.quiet(t, shown(s.error), this.tryAgain(t)) : this.quiet(t, "Loading changes…");
    if (!d.files.length) return this.quiet(t, "No changes");
    if (c.narrow && !f) return this.changesList(t, s, d);
    const file = f ? this.changesFile(t, s, d, f) : this.quiet(t, "Pick a file to see its changes.");
    if (!c.narrow) return h_flex().flex_1().min_h(0).child(this.changesList(t, s, d)).child(file);
    return v_flex().flex_1().min_h(0)
      .child(h_flex().h(36).flex_none().px(8).gap(8).items_center().border_b(1).border_color(t.border)
        .child(this.iconBtn("changes-back", "chevron-left", "Back to the files  Esc", () => this.backToFiles()))
        .child(statusLetter(t, f)).child(div().text_size(12).text_color(t.muted).child(WORD[f.letter])))
      .child(file);
  },

  changesList(t, s, d) {
    const c = this.changesPane;
    return v_flex().id("changes-list").h_full().min_h(0)
      .when(c.narrow, (el) => el.flex_1().min_w(0)).when(!c.narrow, (el) => el.w(LIST_W).flex_none().border_r(1).border_color(t.border))
      .child(div().relative().flex_1().min_h(0)
        .child(v_virtual_list("changes-files", d.files.length, ROW_H, (i) => d.files[i].file,
          ({ start, end }) => d.files.slice(start, end).map((f, i) => listRow(t, f, start + i === d.fi)))
          .size_full().track_scroll(c.treeScroll)
          .on_item_click((file, cx) => { // named, not numbered: the list may have changed since it was drawn
            const fi = d.files.findIndex((f) => f.file === file);
            if (fi >= 0) c.pickFile(s, d, fi);
            cx.notify();
          }))
        .child(Scrollbar.vertical("changes-files").absolute().inset_0()));
  },

  // The picked file: PR review's header, find and lines, drawn with Changes' own state (c), or what's said instead.
  changesFile(t, s, d, f) {
    const c = this.changesPane;
    const say = f.say ?? (f.text != null ? null : f.error == null ? "Loading diff…" : shown(f.error));
    return v_flex().flex_1().min_w(0).min_h(0).h_full().child(c.fileHead(t, s, d))
      .when(c.finding, (el) => el.child(c.findBar(t, d)))
      .child(say ? this.quiet(t, say, f.error && !f.say ? this.tryAgain(t) : null) : c.diff(t, s, d, c.layout(s, d)));
  },
};
