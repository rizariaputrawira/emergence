// Spaces' tools: four buttons in its heading (Filter, Show the current space, Expand all, Collapse all) and the filter
// box under it. They're methods of Spaces (main.js adds them), which has the rows and the folds. Nothing can tell whether
// the box has the keyboard, so nothing here tracks it: while the box is open, key() never asks to delete or archive.
// Their own state: filtering (the box is open), boxes (how many times it's been opened), input (its text), onHeading
// (the pointer is on the heading), next (wait), opened (when the box was opened, until a draw shows it) and late
// (watchFold's one timer).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { spaces, shared, setShared } from "herdr";
import { withFold } from "./fold.js";
import { sidebarHidden } from "./keyboard.js";
import { addWorktrees, matchSpaces, isMatch, machineOf, BOX_H, BOX_GAP } from "./lib.js";

const TOOLS = [["filter", "list-filter", "Filter"], ["current", "locate-fixed", "Show the current space"],
  ["expand", "chevrons-up-down", "Expand all"], ["collapse", "chevrons-down-up", "Collapse all"]];
const BOX_KEYS = ["up", "down", "left", "right", "enter", "escape"];
const WAIT = 1000; // how long what's left for the next unfolded draw may wait for it (ms)

// What the list says when nothing matches the filter.
export const noMatch = (t) => h_flex().id("spaces-none").h(28).flex_none().px(8).items_center().text_size(12).text_color(t.dim).child("No spaces match.");

export const tools = {
  initTools() {
    this.filtering = this.onHeading = false;
    this.boxes = 0;
    this.next = this.opened = this.late = null;
    this.input = InputState.new({ placeholder: "Filter spaces" });
    this.input.on("change", (_e, cx) => cx.notify());
    this.input.on("submit", (_e, cx) => this.leaveBox(false, cx));
  },

  // What the rows are filtered by: "" when the box is closed or blank.
  query() { return this.filtering ? this.input.value().trim() : ""; },

  // Drawn like +, and made only while they show: hidden, they take no room and no clicks. Filter looks switched on while
  // the box is open.
  toolButtons(t) {
    return TOOLS.map(([tool, icon, label]) => div().id(`spaces-${tool}`).cursor_pointer().size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(label).role("button").accessibility_label(label)
      .when(tool === "filter" && this.filtering, (el) => el.bg(t.selected).text_color(t.foreground))
      .on_click((_e, cx) => this.pressTool(tool, cx)).child(svg(`mods/spaces-plus/${icon}.svg`).size(14)));
  },

  // The pointer reached or left the heading. Herdr can miss a departure: the buttons then stay, which does no harm.
  hoverHeading(on, cx) {
    if (on === this.onHeading) return;
    this.onHeading = on;
    cx.notify();
  },

  // A press in the box stops there, or the section would take the keyboard from it.
  filterBox(t) {
    const press = (_e, cx) => cx.stop_propagation();
    return v_flex().h(BOX_H + BOX_GAP).flex_none().px(8)
      .child(h_flex().id("spaces-box").h(BOX_H).px(10).gap(8).items_center().rounded(8).border_1().border_color(t.input).text_color(t.dim)
        .on_mouse_down("left", press).on_mouse_down("right", press).on_mouse_down("middle", press).on_key_down((e, cx) => this.boxKey(e, cx))
        .child(svg("mods/spaces-plus/list-filter.svg").size(14).flex_none())
        .child(Input.new(this.input).id("spaces-input").flex_1().min_w(0).h_full().text_size(13).text_color(t.foreground).accessibility_label("Filter spaces")));
  },

  // A key pressed in the box, on its way to the section's key(). Arrows, Enter and Esc stop here, whatever is held with
  // them. A letter can't, or it wouldn't be typed: it goes on, as the rest do, to key()'s first check. Enter is the box's
  // "submit" (initTools). ctrl-j and ctrl-l are keys.json's: they leave the box open.
  boxKey(e, cx) {
    if (!BOX_KEYS.includes(e.key)) return;
    cx.stop_propagation();
    if (e.key === "escape") this.leaveBox(true, cx);
    else if (e.keystroke === "down") this.leaveBox(false, cx);
  },

  // The only place the box is given the keyboard, and only once it's been drawn and while it shows. Returns whether it
  // was. A late fold's timer isn't needed for a box that was still opening, and mustn't be in the way of a new one.
  focusBox() {
    if (!this.filtering || this.opened !== null || this.sectionFolded() || sidebarHidden()) return false;
    if (this.next?.to === "box") this.next = null;
    this.late?.cancel();
    this.late = null;
    this.input.focus();
    return true;
  },

  // The only place the list is given the keyboard.
  focusList() { this.fh.focus(); },

  // Esc (close), Enter and ↓ are the only ways from the box to the list. The list gets the keyboard once the press is
  // over: Enter sends "submit" and can arrive as a key too, which must not find the keyboard in the list. Esc's box
  // stays until the list has it, so it's never in a box that has gone. If that box has closed by then, nothing happens,
  // even if it's open again. Folded or hidden: Esc only closes it. The next draw scrolls to the cursor's row.
  leaveBox(close, cx) {
    const { boxes } = this;
    cx.timer.after(0, (cx) => {
      if (!this.filtering || this.boxes !== boxes) return;
      if (this.sectionFolded() || sidebarHidden()) {
        if (close) { this.closeBox(); cx.notify(); }
        return;
      }
      const first = close ? null : this.rowsNow().first();
      if (!close && !first) return;
      if (first) this.cur = first.key;
      this.focusList();
      if (close) this.clearBox();
      this.wait("cursor");
      cx.notify();
    });
  },

  clearBox() {
    this.filtering = false;
    this.next = this.opened = null;
    this.input.set_value("");
  },

  // Every other way of closing it. blur() comes first: it does nothing unless the box has the keyboard (which a mod
  // can't ask, and its focus and blur events may not fire), and then Herdr gives the keyboard to the terminal or dialog.
  closeBox() {
    if (!this.filtering) return;
    this.input.blur();
    this.clearBox();
  },

  openBox() {
    this.endHover(); // no card while it's open: pressTool asks for the redraw
    this.unfold();
    this.filtering = true;
    this.boxes++;
    if (shared("sidebar.keys") !== "spaces") setShared("sidebar.keys", "spaces"); // as when the list has the keyboard
    this.opened = Date.now();
    this.wait("box");
  },

  // Opened, but no draw has shown it yet: a folded draw is shared() behind, not a late fold.
  opening() { return this.opened !== null && Date.now() - this.opened <= WAIT; },

  // A press on a button. It cancels what's waiting for a draw, and never gives the list the keyboard.
  pressTool(tool, cx) {
    this.next = null;
    if (tool === "filter" && !this.filtering) this.openBox();
    else if (tool !== "expand") this.closeBox();
    if (tool === "current") this.showCurrent();
    if (tool === "expand") { this.saveFolds([]); this.unfold(); }
    if (tool === "collapse") this.saveFolds([...this.foldedSpaces, ...this.everyRow().filter((r) => r.kids).map((r) => r.w.id)]);
    cx.notify();
  },

  // Unfolds only what hides the current space's row: Spaces, its parent repo and its machine. Not listed: only Spaces.
  showCurrent() {
    this.unfold();
    const w = spaces().find((s) => s.active), on = w?.machine ?? null;
    const row = this.headingOnly(on) ? null : this.everyRow().find((r) => r.key === `s:${w?.id}`);
    if (!row) return;
    const repos = [...this.foldedSpaces].filter((id) => `s:${id}` !== row.parent);
    if (repos.length < this.foldedSpaces.size) this.saveFolds(repos);
    if (this.rowsNow().remote.length && this.folded.delete(on)) localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
    this.cur = row.key;
    this.wait(row.key);
  },

  // The one thing left for the next draw with Spaces unfolded (shared() can be a few draws behind), done once: give the
  // keyboard to the "box", or scroll to the "cursor" (its row by then) or to a row's key. A new one replaces it. A
  // button, +, the section's name or closing the box cancels it (spaces-plus.back, only the box's), and after WAIT it
  // counts as none.
  wait(to) { this.next = { at: Date.now(), to }; },
  waiting() { return this.next && Date.now() - this.next.at <= WAIT ? this.next : null; },

  // Every draw, once its rows are worked out. The draw that first shows the box books the one timer that gives it the
  // keyboard, if it's still waiting for it then. The redraw tells the dialog holder.
  afterRows(folded, cx) {
    if (folded) return this.watchFold(cx);
    const next = this.waiting(), first = this.opened !== null;
    this.opened = null;
    if (next?.to !== "box") {
      this.next = null;
      if (next) this.scrollTo(next.to === "cursor" ? this.cur : next.to);
    } else if (first) cx.timer.after(0, (cx) => { if (this.next === next && this.waiting() && this.focusBox()) cx.notify(); });
  },

  // Folded with the box open, and not just because shared() is behind (opening): a fold has come in late, not by the
  // name, or it undid the box's own unfold. Then the box goes. One timer does it, as a draw can't, and as there may be no
  // more draws: at once, or once the box has had its time to open. It's only booked again if the box was closed and
  // opened since, and is still opening.
  watchFold(cx) {
    if (!this.filtering || this.late) return;
    this.late = cx.timer.after(this.opening() ? this.opened + WAIT + 1 - Date.now() : 0, (cx) => {
      this.late = null;
      if (!this.filtering || !this.sectionFolded()) return;
      if (this.opening()) return this.watchFold(cx);
      this.closeBox();
      cx.notify();
    });
  },

  // Every row there could be, whatever is folded, for the spaces at the last draw (this.open).
  everyRow(archived = shared("spaces.archived") ?? {}) {
    const open = this.open ?? [];
    return addWorktrees(open, this.trees, new Set(), archived, new Set(open.map((r) => r.w.id)));
  },

  // What the list shows with the text and folds as they are now, for the spaces at the last draw. grouped() draws it and
  // Enter and ↓ choose from it, so they can't disagree. rows: all of them; shown: less those under a header alone; first():
  // the first on screen that matches itself (by machine, as drawn: this computer, then the others by name); remote: the
  // other machines; unfiltered: how many rows there would be with no text.
  rowsNow(archived = shared("spaces.archived") ?? {}) {
    const text = this.query(), all = addWorktrees(this.open ?? [], this.trees, this.foldedSpaces, archived, this.othersOpen);
    const remote = [...new Set([...all.map(machineOf).filter(Boolean), ...this.machines.map((m) => m.name), ...Object.keys(this.reconnecting)])].sort();
    // A folded machine draws only its header too (not with filter text).
    const visible = (list, folds) => list.filter((r) => !remote.length || !((folds && this.folded.has(machineOf(r))) || this.headingOnly(machineOf(r))));
    const rows = text ? matchSpaces(this.everyRow(archived), text) : all, shown = visible(rows, !text);
    const first = () => [null, ...remote].flatMap((m) => shown.filter((r) => machineOf(r) === m)).find((r) => isMatch(r, text));
    return { text, rows, shown, first, remote, unfiltered: visible(all, true).length };
  },

  // A machine that's reconnecting or rebuilt draws only its header: none of its rows is the cursor's.
  headingOnly(m) { return !!this.reconnecting[m] || this.rebuilt(this.machines.find((k) => k.name === m)); },

  unfold() { if (this.sectionFolded()) setShared("sidebar.folds", withFold(shared("sidebar.folds"), "spaces", false)); },

  saveFolds(ids) {
    this.foldedSpaces = new Set(ids);
    localStorage.setItem("spaces.folded", JSON.stringify([...this.foldedSpaces]));
  },

  scrollTo(key) {
    const at = (this.drawn ?? []).indexOf(key);
    if (at >= 0) this.list.scroll_to_item(at);
  },
};
