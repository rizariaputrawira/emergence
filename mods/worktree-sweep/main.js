// Delete several worktrees at once: a dialog Spaces opens, 70% of the window wide (⇧← in Spaces, or "Delete
// worktrees…" on a worktree's right-click), props { items, ticked } from spaces-plus lib's sweepItems. Each row: a
// checkbox, the branch, its repo (and "open" / "archived"), its state and Open (O: go there, to look first). The
// state: uncommitted changes, counted here with `git status --porcelain` (red dot and count), and the commits check's
// mark (amber dot), or both; "…" for a check that hasn't ended; "clean" when neither. ↑/↓ move, Space or a click
// ticks, ↵ asks once each ticked one's checks end: the line under the list turns into the question (red if any is at
// risk: lib.js atRisk) and the buttons into Back (selected), Delete, which skips those ("Delete the other N"), and, at
// the far left in red, Delete all N permanently ("Delete permanently" for one; ←/→/Tab as confirm-safe; they wrap when
// they don't fit). The plan (lib.js) goes to Spaces in shared "spaces.sweep", then spaces-plus.sweep
// removes them (it outlives this dialog): plain `git worktree remove`, --force only for the changed ones and only on
// the red choice. Never a branch. Closing gives the keyboard back (shared emergence.over).

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { run, props, theme, exec, setShared } from "herdr";
import { holdKeyboard, DIALOG, dialogButton } from "./dialog.js";
import { step, tick, plan, tally, question, choices, headOf, onlyHereArgs, onlyHereCount, commitsMark } from "./lib.js";

// Before a Git command that can run a program: stops Git using a folder that a repo's ordinary files also make a Git
// folder, with its author's config (filters, hooks, download programs). Git older than 2.38 isn't protected.
const SAFE = ["-c", "safe.bareRepository=explicit"];
const NEITHER = "Couldn't check for changes, or for commits that are only here."; // a row's tooltip when both checks failed

export default class WorktreeSweep extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.dialog = holdKeyboard(cx, () => this.handle.focus());
    this.list = ScrollHandle.new();
    const keys = new Set((props()?.items ?? []).map((it) => it.key));
    this.ticked = new Set((props()?.ticked ?? []).filter((k) => keys.has(k)));
    this.counts = {};
    this.only = {}; // key -> commits only there (its branch keeps them; detached, nothing does); null: couldn't check; missing: not yet
    this.cur = Math.max(0, (props()?.items ?? []).findIndex((it) => this.ticked.has(it.key))); // on the row it was opened from
    this.asking = null; // the confirm's { list, sel } while it asks
    // key -> its branch, read here first; null: detached; missing: unknown, or not read yet. Never the item's own
    // branch: Spaces' list can be old (the row's name, its label, still comes from there).
    this.branches = {};
    const items = props()?.items ?? [];
    let idx = 0;
    const checkOne = async (it, cx) => {
      const head = headOf(await exec("git", [...SAFE, "-C", it.path, "symbolic-ref", "-q", "HEAD"], { on: it.on }).catch(() => ({ code: null })));
      if (head.known) this.branches = { ...this.branches, [it.key]: head.branch };
      const st = await exec("git", [...SAFE, "-C", it.path, "status", "--porcelain"], { on: it.on }).catch(() => ({ code: 1 }));
      this.counts = { ...this.counts, [it.key]: st.code === 0 ? st.stdout.split("\n").filter(Boolean).length : null };
      cx.notify();
      const only = head.known ? await exec("git", [...SAFE, "-C", it.path, ...onlyHereArgs(head.branch)], { on: it.on }).catch(() => ({ code: 1 })) : { code: null };
      this.only = { ...this.only, [it.key]: onlyHereCount(only) };
      cx.notify();
    };
    for (let w = 0; w < Math.min(6, items.length); w++) cx.spawn(async (cx) => {
      while (idx < items.length) await checkOne(items[idx++], cx);
    });
  }

  async close() { this.dialog.closed(); }

  // What a button does with the ticked ones (lib.js plan).
  plan(force) { return plan(props()?.items ?? [], this.ticked, this.counts, this.only, this.branches, force); }

  // How many are ticked, and how many of them Delete skips: they could lose work.
  picked() {
    const p = this.plan(false);
    return { n: p.remove.length + p.skip.length, r: p.skip.length };
  }

  // Whether ↵ and Delete… can ask: something's ticked, and the `status` and commits check of each one ticked have
  // ended. They always end (exec has a time limit, and a failed one is null).
  ready() {
    return this.picked().n > 0 && [...this.ticked].every((k) => k in this.counts && k in this.only);
  }

  ask() {
    const { n, r } = this.picked();
    if (this.ready()) this.asking = choices(n, r);
  }

  press(what) {
    if (what === "back") { this.asking = null; return; }
    const p = this.plan(what === "force");
    setShared("spaces.sweep", { at: Date.now(), remove: p.remove, skip: p.skip.map((it) => it.label) });
    this.dialog.dismiss();
    run("spaces-plus.sweep");
  }

  key(e, cx) {
    const items = props()?.items ?? [], a = this.asking;
    if (e.key === "escape") {
      if (a) { this.asking = null; cx.stop_propagation(); cx.notify(); return; }
      this.dialog.dismiss();
      return;
    }
    else if (a && e.key === "enter") this.press(a.list[a.sel][1]);
    else if (a && ["left", "right", "tab"].includes(e.key)) {
      const k = e.key === "tab" && e.modifiers?.shift ? "left" : e.key;
      this.asking = { ...a, sel: step(a.sel, k, a.list.length) };
    }
    else if (a) return;
    else if (e.key === "up" || e.key === "down") this.cur = Math.max(0, Math.min(items.length - 1, this.cur + (e.key === "up" ? -1 : 1)));
    else if ((e.key === "space" || e.key_char === " ") && items[this.cur]) this.ticked = tick(this.ticked, items[this.cur].key);
    else if (e.key === "enter") this.ask();
    else if (e.key === "o" && items[this.cur]) return this.open(items[this.cur]);
    else return;
    this.list.scroll_to_item(this.cur);
    cx.stop_propagation();
    cx.notify();
  }

  // Open: to the worktree, to look before deleting: its space if one is open, else a new space there.
  open(it) {
    run(it.space ? "space.select" : "space.new", it.space ? { id: it.space } : { folder: it.path, machine: it.on ?? "" });
    this.dialog.dismiss(true); // went: Open took you there
  }

  // A row's state: its changes (the caution: only the red button removes it), its commits mark, or both. It's "clean"
  // only once both checks say so. Until `status` ends it's "…", and until the commits check ends it has a "…": alone
  // with no changes, or after them ("1 change · …"), so a row never looks finished before it is.
  state(it, i, t) {
    const n = this.counts[it.key], only = this.only[it.key], mark = commitsMark(only, this.branches[it.key]);
    if (n === undefined) return div().text_color(t.dim).child("…");
    const part = (el, dot, words) => el.gap(6).items_center().child(div().size(6).rounded(3).bg(dot)).child(words);
    // Neither check worked: one short state, so that the name and Open keep their room in a small window.
    if (n === null && only === null) return part(h_flex().id(`wo-${i}`).text_color(t.blocked).tooltip(NEITHER), t.blocked, "couldn't check");
    const changes = n !== 0 && part(h_flex().text_color(t.blocked), t.blocked, n === null ? "couldn't check" : `${n} change${n === 1 ? "" : "s"}`);
    const commits = !mark && only === undefined ? div().text_color(t.dim).child("…")
      : mark && part(h_flex().id(`wo-${i}`).text_color(t.muted).tooltip(mark[1]), t.working, mark[0]);
    if (changes && commits) return h_flex().gap(6).items_center().child(changes).child(div().text_color(t.dim).child("·")).child(commits);
    return changes || commits || div().text_color(t.dim).child("clean");
  }

  row(it, i, t) {
    const on = this.ticked.has(it.key), state = this.state(it, i, t), cur = i === this.cur && !this.asking;
    const tag = [it.repo, it.space ? "open" : "", it.archived ? "archived" : ""].filter(Boolean).join(" · ");
    return h_flex().id(`ws-${i}`).role("check_box").checked(on).accessibility_label(it.label).h(32).flex_none().px(10).gap(10).items_center().rounded(6).cursor_pointer()
      .when(cur, (el) => el.bg(t.selected).border_l_2().border_color(t.accent)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { if (!this.asking) { this.cur = i; this.ticked = tick(this.ticked, it.key); cx.notify(); } })
      .child(h_flex().size(14).flex_none().items_center().justify_center().rounded(3).border_1()
        .map((el) => on ? el.bg(t.solid).border_color(t.solid) : el.border_color(t.input))
        .when(on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(10).text_color(t.solid_foreground))))
      .child(div().id(`wn-${i}`).flex_shrink(1).min_w(0).truncate().font_medium().text_color(t.foreground)
        .tooltip(`${it.label}\n${it.path}`).child(it.label)) // whole there: names that differ only at the end are cut off alike
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(tag))
      .child(div().flex_none().text_size(12).child(state)) // whole: a long name is cut off first
      .child(div().id(`wopen-${i}`).role("button").accessibility_label(`Open ${it.label}`).flex_none().px(8).py(2).rounded(5).text_size(12).text_color(t.muted).border_1().border_color(t.input)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); if (!this.asking) this.open(it); }).child("Open"));
  }

  render() {
    const t = theme(), items = props()?.items ?? [], a = this.asking, { n, r } = this.picked(), ready = this.ready();
    // The question's buttons appear where Delete… was clicked, so each ignores the rest of a double-click (a click
    // counted above 1). A click with no count, or 0, isn't the mouse's: it works.
    const choose = (what) => (e, cx) => { if (e?.click_count > 1) return; this.press(what); cx.notify(); };
    const buttons = a
      ? a.list.map(([label, what], i) => dialogButton(t, `wb${i}`, label, a.sel === i, what === "force", choose(what)))
      : [dialogButton(t, "wb-cancel", "Cancel", false, false, () => this.dialog.dismiss()),
        dialogButton(t, "wb-ask", n ? `Delete ${n}…` : "Delete…", ready, false, (_e, cx) => { this.ask(); cx.notify(); }, !ready)];
    // The red one is at the left, and the others are one group at the right: on the next line when they don't fit.
    // The group's left margin takes the spare room, so the red one is never pushed right.
    const red = a?.list[0][1] === "force" ? 1 : 0;
    const row = [...buttons.slice(0, red), h_flex().flex_none().ml_auto().gap(8).children(buttons.slice(red))];
    return v_flex().id("worktree-sweep").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(DIALOG.pad).gap(DIALOG.gap).rounded(DIALOG.radius).bg(t.popover).text_size(13)
      .child(h_flex().h(DIALOG.title).flex_none().items_center().gap(12)
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child("Delete worktrees"))
        .child(this.dialog.escChip(t)))
      .child(v_flex().flex_1().min_h(0).gap(8)
        .child(h_flex().flex_none().gap(8).items_center()
          .child(div().flex_1().min_w(0).child(div().min_h(18).flex_none().text_size(12).text_color(t.muted) // it wraps in a narrow window
            .child("Space ticks, ↑/↓ move, O opens one to look, ↵ deletes the ticked.")))
          .when(!a && items.length > 0, (el) => el.child(h_flex().flex_none().gap(6)
            .child(div().id("ws-all-clean").role("button").accessibility_label("Select all clean").px(7).py(2).rounded(5).text_size(11.5).text_color(t.muted).border_1().border_color(t.border)
              .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                const next = new Set(this.ticked);
                for (const it of items) if (this.counts[it.key] === 0 && !commitsMark(this.only[it.key], this.branches[it.key])) next.add(it.key);
                this.ticked = next;
                cx.notify();
              }).child("Select all clean"))
            .when(this.ticked.size > 0, (el2) => el2.child(div().id("ws-clear").role("button").accessibility_label("Clear selection").px(7).py(2).rounded(5).text_size(11.5).text_color(t.muted).border_1().border_color(t.border)
              .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => { this.ticked = new Set(); cx.notify(); }).child("Clear"))))))
        .child(v_flex().id("ws-list").flex_1().min_h(0).p(4).rounded(6).bg(t.surface).border_1().border_color(t.border)
          .overflow_y_scrollbar().track_scroll(this.list)
          .when(!items.length, (el) => el.child(div().p(8).text_color(t.dim).child("No worktrees to delete.")))
          .children(items.map((it, i) => this.row(it, i, t)))))
      .child(v_flex().flex_none().gap(10)
        // at least two lines tall, so nothing moves when it needs the second; with more, it grows and the list shrinks
        .child(div().min_h(32).flex_none().text_size(12).line_height("16px").text_color(a && r ? t.blocked : t.muted)
          .child((a ? question : tally)(items, this.ticked, this.counts, this.only, this.branches)))
        .child(h_flex().flex_wrap().gap(8).children(row)));
  }
}
