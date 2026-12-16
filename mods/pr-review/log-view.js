// The Git log's methods, which main.js adds to PrReview: its reading, following and state (log-live.js), its filters and
// menus (log-menus.js), the window's list, columns and conflict checks (log-nav.js), and here its list, states, search
// and keys. A row's drawing is in log-draw.js.
//
// Its own boxes and choices are in this.logUi, never on the view (PR review's typing, dragging and boxes stay its own):
// menu: the open filter menu; searching: the search box has the keyboard, as its focus and blur say. While either is so,
// its box keeps every key but Esc. A menu that opens takes the keyboard from the search box. Esc closes the menu (the
// view takes the keyboard), then leaves the search, then closes the details' find, then steps back in a window or panel
// drilled down (level: "list", "commit" or "file"), or otherwise gives the keys back from a commit's files to the
// list (logInFiles, log-nav.js), then isn't the log's.
// ↑ ↓ move between rows, and ← → to the first parent and the newest child, when they're listed; while the picked
// commit's files have the keys, ↑ ↓ move between those instead (logFileKey). Only a click or Enter on
// an uncommitted row opens Changes, and only on a worktree's top. A click, an arrow or Go to opens a commit's details
// (log-detail.js); drilled down, a click or Enter shows them, and otherwise Enter gives its files the keys (logEnter).
import { div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { labelsOf } from "./log-lib.js";
import { findCommit } from "./log-read.js";
import { BLANK, LOST, logLive } from "./log-live.js";
import { logMenus } from "./log-menus.js";
import { detailView } from "./log-detail.js";
import { agentStates, logNav } from "./log-nav.js";
import { ROW_H, laneColors, logRow, shown, tip, treeWidth } from "./log-draw.js";
import { reason } from "./ui.js";
import { logSizesView } from "./log-sizes.js";

const TYPING_MS = 350; // typed text filters once typing pauses this long
const ID_TEXT = /^[0-9a-f]{4,64}$/i; // text that could be a commit ID, which findCommit checks
const STEP = { up: -1, down: 1 };

export const logView = {
  ...logLive,
  ...logMenus,
  ...detailView,
  ...logNav,
  ...logSizesView,

  // Once, in init(): the reading's state, then the log's own boxes and list, and a picked commit's details.
  initLog(cx) {
    logLive.initLog.call(this, cx);
    this.initDetail();
    this.initSizes();
    const lu = (this.logUi = { menu: null, searching: false, seq: 0, find: null, goto: null, error: null, reveal: null, level: "list", held: false,
      query: InputState.new({ placeholder: "Text or commit ID" }), menuQ: InputState.new({ placeholder: "Filter" }), scroll: VirtualListScrollHandle.new() });
    this.initNav();
    lu.query.on("change", (_e, cx) => { const seq = ++lu.seq; lu.find = null; cx.timer.after(TYPING_MS, (cx) => seq === lu.seq && this.logSearch(cx)); });
    lu.query.on("submit", (_e, cx) => { lu.seq++; this.logSearch(cx); cx.notify(); });
    lu.query.on("focus", () => Object.assign(lu, { searching: true, menu: null })); // as main.js's boxes do
    lu.query.on("blur", () => { lu.searching = false; });
    lu.menuQ.on("change", (_e, cx) => cx.notify());
    lu.menuQ.on("submit", (_e, cx) => { this.logMenuEnter(cx); cx.notify(); });
  },

  // Its tab is picked, or another is: what the keyboard was doing here ends. It can run in a draw, so it only sets.
  logShow(on, cx) {
    this.followWorktree(on, cx);
    if (!on) Object.assign(this.logUi, { menu: null, searching: false, find: null });
  },

  // The pane moved to another worktree, or openLog: Go to's search, note and error were for the last one, and the box
  // shows this one's text filter.
  logLeave() {
    const lu = this.logUi, text = this.log?.filter.text ?? "";
    Object.assign(lu, { find: null, goto: null, error: null, reveal: null, level: "list" });
    if (lu.query.value() !== text) lu.query.set_value(text);
  },

  // ---- drawing ----

  logBody(t, cx) {
    this.syncChanges(cx); // a pane that moves is noticed at once
    const c = this.changesPane, log = this.log;
    if (!c.cur) return this.logNone(t);
    if (!log?.data) {
      if (log?.error && !log.loading) return this.quiet(t, shown(log.error), this.button(t, "log-retry", "Try again", (cx) => this.refreshLog(cx)));
      return this.quiet(t, "Loading the log…");
    }
    const states = agentStates(log.data.worktrees ?? [], c.cur.id.machine);
    const body = v_flex().id("log").flex_1().min_w(0).min_h(0).h_full()
      .child(this.logBar(t, log))
      .when(Boolean(this.logUi.menu), (el) => el.child(this.logMenu(t, log)))
      .children(this.logNotes(t, log, c.home?.error))
      .child(log.data.rows.length ? this.logSplit(t, log, states) : this.logEmpty(t, log))
      .when(log.data.more, (el) => el.child(this.logMore(t, log)));
    return this.navFrame(t, log, body, states);
  },

  // No worktree yet: why, as Changes says it.
  logNone(t) {
    const { home, lanes } = this.changesPane;
    if (home?.error) return this.quiet(t, shown(home.error), this.button(t, "log-retry", "Try again", (cx) => this.refreshChanges(cx)));
    return this.quiet(t, home?.none ?? (lanes.folder.busy ? "Loading the log…" : "Focus a terminal in a git repository to see its log."));
  },

  logEmpty(t, log) {
    if (JSON.stringify(log.filter) === JSON.stringify(BLANK)) return this.quiet(t, "This repository has no commits yet.");
    return this.quiet(t, "No commits match these filters.", this.button(t, "log-clear-all", "Clear filters", (cx) => this.logClear(cx)));
  },

  // One line each, above the list: what couldn't be checked or read, and what isn't drawn.
  logNotes(t, log, homeError) {
    const { data } = log, lu = this.logUi, notes = [];
    const note = (id, text, color, more) => h_flex().id(id).flex_none().px(16).py(6).gap(12).items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).text_size(12).text_color(color).child(text)).children(more ?? []);
    const unknown = (data.worktrees ?? []).filter(({ files }) => files === null);
    if (homeError) notes.push(note("log-home-error", shown(homeError), t.blocked));
    if (log.error) notes.push(note("log-error", shown(log.error), t.blocked, [this.button(t, "log-retry", "Try again", (cx) => this.refreshLog(cx))]));
    if (lu.error) notes.push(note("log-search-error", shown(lu.error), t.blocked));
    if (log.lookError) notes.push(note("log-unknown", "Couldn't check worktrees", t.muted).tooltip(tip(log.lookError)));
    else if (unknown.length) {
      notes.push(note("log-unknown", `Couldn't check ${unknown.length} worktree${unknown.length === 1 ? "" : "s"}`, t.muted)
        .tooltip(tip([...unknown.map(({ path }) => path), "Commits only on their detached HEADs may be missing."])));
    }
    if (data.plain) notes.push(note("log-plain", "Lines aren't drawn for this many commits.", t.muted));
    if (data.stopped) notes.push(note("log-stopped", "Searched the newest 10,000 commits. There are more.", t.muted));
    if (lu.goto && !log.loading && !data.rows.some(({ oid }) => oid === lu.goto)) {
      notes.push(note("log-missing", "That commit isn't in this list.", t.muted, [
        // the read keeps the pick only if it's listed, and then it's scrolled to (logReveal)
        ...(data.more && log.limit < 10000 ? [this.link(t, "log-missing-more", "Load more", (cx) => this.setLog({ limit: log.limit + 1000, picked: lu.goto }, cx))] : []),
        this.link(t, "log-missing-clear", "Clear filters", (cx) => this.logClear(cx))]));
    }
    return notes;
  },

  // The list, and under it what of a picked commit's details the layout puts there, with its divider (log-nav.js). Its
  // height is the room a drag of that divider has (log-sizes.js).
  logSplit(t, log, states) {
    const detail = this.navUnder(t, this.logLayout());
    return v_flex().id("log-split").flex_1().min_w(0).min_h(0).on_size_change((size, cx) => this.sizeMeasured("room", size, cx))
      .child(this.logList(t, log, states)).when(Boolean(detail), (el) => el.child(detail));
  },

  logMore(t, log) {
    return h_flex().flex_none().h(36).px(16).items_center().border_t(1).border_color(t.border)
      .child(log.limit < 10000 ? this.link(t, "log-load-more", "Load 1,000 more", (cx) => this.setLog({ limit: log.limit + 1000 }, cx))
        : div().text_size(12).text_color(t.muted).child("The log stops at 10,000 commits."));
  },

  // The rows, drawn only where they're on screen. states: each worktree's agents' state (agentStates).
  logList(t, log, states) {
    const { rows, lanes, unpushed, worktrees } = log.data, lu = this.logUi;
    const known = (worktrees ?? []).filter(({ files }) => files !== null);
    const at = { colors: laneColors(t), width: treeWidth(lanes), rowWidth: this.logRowWidth(), now: Date.now() }, merged = this.logMerged();
    const prs = (this.logDetails.forges.get(this.logRepo())?.open ?? []).map(({ number, headRefOid }) => ({ number, oid: headRefOid }));
    const picked = rows.findIndex(({ oid }) => oid === log.picked), away = this.logInFiles();
    const draw = ({ start, end }) => {
      const onScreen = new Set(rows.slice(start, end).flatMap((r) => (r.uncommitted ? [r.path]
        : [r.oid, ...r.refs.filter(({ kind }) => kind === "branch").map(({ name }) => `refs/heads/${name}`)])));
      const trees = known.map((w) => (onScreen.has(w.path) || onScreen.has(w.head) || onScreen.has(w.ref) ? { ...w, state: states.get(w.path) ?? null } : w));
      return rows.slice(start, end).map((row, k) => {
        const i = start + k;
        return logRow(t, row, lanes[i], { ...at, picked: i === picked, away, above: i > 0 ? { row: rows[i - 1], lane: lanes[i - 1] } : null,
          labels: labelsOf(row, { worktrees: trees, prs, unpushed, merged }) });
      });
    };
    return div().relative().flex_1().min_w(0).min_h(0)
      .child(v_virtual_list("log-rows", rows.length, ROW_H, (i) => rows[i].oid, draw).size_full().track_scroll(lu.scroll)
        .on_item_click((oid, cx) => { this.logClick(oid, cx); cx.notify(); }))
      .child(Scrollbar.vertical("log-rows").absolute().inset_0());
  },

  // ---- picking ----

  // A click: an uncommitted row opens Changes on its worktree, unless its files aren't there (a submodule's Git folder,
  // or a .git with core.worktree elsewhere); a commit is picked, with its details.
  logClick(oid, cx) {
    const row = this.log?.data?.rows.find((r) => r.oid === oid);
    if (row?.uncommitted) { if (!row.elsewhere) this.openChanges(null, { root: row.path, machine: this.changesPane.cur?.id.machine ?? null }, cx); }
    else if (row) { this.logOpened(oid, cx); this.logUi.level = "commit"; }
  },

  // A key's pick. A level kept from a commit that's no longer shown (a filter or Refresh dropped it) goes back to the list.
  logPick(i, cx) {
    if (!this.detailWanted()) this.logUi.level = "list";
    this.logOpened(this.log.data.rows[i].oid, cx);
    this.logUi.scroll.scroll_to_item(i);
  },

  // Enter on a commit: drilled down, its details show; else they open, if they weren't, and its files take the keys,
  // unless they've answered with none. Whether it was used.
  logEnter(oid, cx) {
    if (this.logLayout() === "list") { this.logClick(oid, cx); return true; }
    if (this.detailWanted() && this.detailNoFiles()) return false;
    this.logClick(oid, cx);
    if (!this.detailNoFiles()) this.logUi.level = "file";
    return true;
  },

  // A person's pick, whose details are read (log-detail.js).
  logOpened(oid, cx) {
    this.logDetails.opened = oid;
    this.setLog({ picked: oid }, cx);
  },

  // ---- keys ----

  // Whether it used the key, which it has then stopped and redrawn. Never a promise.
  logKey(e, cx) {
    const used = this.logKeyUsed(e, cx);
    if (used) { cx.stop_propagation(); cx.notify(); }
    return used;
  },

  logKeyUsed({ key, modifiers }, cx) {
    const lu = this.logUi, rows = this.log?.data?.rows ?? [], diff = this.logDiff;
    if (key === "escape") {
      if (lu.menu) { lu.menu = null; this.handle.focus(); }
      else if (lu.searching) { lu.searching = false; this.handle.focus(); }
      else if (diff.finding) diff.closeFind();
      else if (!this.navBack()) return false;
      return true;
    }
    if (lu.menu || lu.searching || diff.typing || !rows.length) return false; // its box's keys
    const bar = !["commit", "file"].includes(this.logLayout()); // the search box is drawn
    if (bar && (key === "/" || (key === "f" && (modifiers?.platform || modifiers?.control)))) { lu.searching = true; lu.query.focus(); return true; }
    if (modifiers?.platform || modifiers?.control) return false;
    if (this.logInFiles()) return this.logFileKey(key);
    const i = rows.findIndex(({ oid }) => oid === this.log.picked), row = rows[i];
    let to = -1;
    if (STEP[key]) to = i < 0 ? 0 : i + STEP[key];
    else if (key === "left" && row) to = rows.findIndex(({ oid }) => oid === row.parents[0]);
    else if (key === "right" && row) to = rows.findIndex(({ parents }) => parents.includes(row.oid));
    else if (key === "enter" && row?.uncommitted && !row.elsewhere) { this.logClick(row.oid, cx); return true; }
    else if (key === "enter" && row && !row.uncommitted) return this.logEnter(row.oid, cx);
    if (to < 0 || to >= rows.length || to === i) return false;
    this.logPick(to, cx);
    return true;
  },

  // A key while the picked commit's files have the keys, as Changes takes it in its files: ↑ ↓ step through them in
  // the tree's order, and drilled down Enter opens the highlighted one. The commit never moves.
  logFileKey(key) {
    const pane = this.logDiff, s = pane.cur, d = s?.diffs.get("log");
    if (!d?.files.length) return false;
    if (key === "up" || key === "down") pane.stepFile(s, d, key === "down" ? 1 : -1);
    else if (key === "enter" && this.logLayout() === "commit") pane.pickFile(s, d, Math.max(0, d.fi));
    else return false;
    return true;
  },

  // ---- search ----

  // The typed text: a commit's ID is searched for (logFind), and anything else filters by its text. It's asked for only
  // from an event, while the log is drawn.
  logSearch(cx) {
    const lu = this.logUi, text = lu.query.value();
    if (!this.changesPane.cur || !this.log || !this.logWanted()) return;
    Object.assign(lu, { goto: null, error: null });
    if (!ID_TEXT.test(text)) return void this.logFilter({ text }, cx);
    lu.find = { text };
    this.logWake(cx);
  },

  // A search for a commit's ID, as a step of the log's own read (log-live.js), so it never runs beside the log's other
  // commands. One at a time: a newer search, typing, a tab switch, another worktree or openLog (logLeave) replaces one
  // that hasn't started, and drops the answer of one that has. Once found, it's picked if it's listed.
  async logFind(run, cx) {
    const lu = this.logUi, find = lu.find;
    run.still = () => lu.find === find;
    run.lost = () => { if (lu.find === find) Object.assign(lu, { find: null, error: LOST }); };
    const { git } = this.logGit(run, this.changesPane.cur.id, cx);
    let oid, error = null;
    try { oid = await findCommit(git, find.text); } catch (e) { error = reason(e); }
    if (this.logPane.run !== run || !this.logOk(run)) return;
    lu.find = null;
    if (error) lu.error = error;
    else if (!oid) this.setLog({ filter: { ...this.log.filter, text: find.text } }, cx);
    else this.logGoTo(oid, cx);
    cx.notify();
  },

  logGoTo(oid, cx) {
    const { filter, data } = this.log;
    Object.assign(this.logUi, { goto: oid, reveal: oid });
    this.logDetails.opened = oid;
    if (filter.text) this.setLog({ filter: { ...filter, text: "" }, picked: oid }, cx); // the read keeps it only if it's listed
    else if (data?.rows.some((row) => row.oid === oid)) this.setLog({ picked: oid }, cx);
    this.logReveal();
  },

  // A read (log-live.js), then Go to's commit is scrolled to if it's now listed and picked, and a window's conflict checks
  // start for what it found (log-nav.js).
  async logRead(run, cx) {
    await logLive.logRead.call(this, run, cx);
    this.logReveal();
    this.navWake(cx);
  },

  logReveal() {
    const lu = this.logUi, log = this.log;
    const i = lu.reveal && log?.picked === lu.reveal ? log.data?.rows.findIndex(({ oid }) => oid === lu.reveal) ?? -1 : -1;
    if (i < 0) return;
    lu.scroll.scroll_to_item(i);
    lu.reveal = null;
  },
};
