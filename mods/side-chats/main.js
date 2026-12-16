// The sidebar's Side chats, the last section, after Ports: a row per open side chat (mods/side): its harness's mark,
// its label, where it came from and its status, in the inbox's words. A click or Enter shows it in the right panel's
// Side view and gives it the keyboard. lib.js decides; this file draws. It asks the inbox for its height (shared
// side-chats.want, 0 with nothing to show or a hidden sidebar) and shares what it got (side-chats.h).
// The keyboard (mod.json focusable): Ctrl-J/K from the inbox and Ports arrive as down/up, and pass straight through
// when there's nothing here.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Scrollbar } from "gpui-base";
import { run, theme, layout, terminals, shared, setShared, nextCommand, focused } from "herdr";
import { holder, listKey, sidebarHidden } from "./keyboard.js";
import { isFolded, withFold } from "./fold.js";
import { foldTitle } from "./fold-title.js";
import { rowsOf, wantOf, holdsKeys, HEADER_H, ROW_H } from "./lib.js";
import { show as showSlot } from "./slots.js"; // shared/slots.js: the Side panel shows a slot the same way
import { zoom } from "./window-fit.js";

const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
const FOCUS_CHECK_MS = 250; // no blur event: the cursor ring follows the keyboard by polling is_focused
const ROOMY_W = 340; // narrower than this, a row drops "from …" (its tooltip still has it): the label comes first
const STATUS = { working: "Working", blocked: "Needs you", done: "Done", idle: "Idle" };

// Back to the pane the keyboard came from (as Ports' back).
function back() {
  const f = focused();
  if (f) run("pane.focus", f.pane ? { pane: f.pane } : { terminal: f.terminal });
}

const show = (slot) => showSlot(run, slot);

export default class SideChats extends View {
  init(_props, cx) {
    this.fh = cx.focus_handle();
    this.kb = holder({ id: "side-chats", panel: false, focus: () => this.takeKeys(), held: () => this.fh.is_focused() }); // dialogs give the keyboard back (shared/keyboard.js)
    this.list = ScrollHandle.new();
    this.cur = null; // the cursor's slot
    this.rows = [];
    cx.timer.every(FOCUS_CHECK_MS, (cx) => { if (this.fh.is_focused() !== this.ringed && !sidebarHidden()) cx.notify(); });
    cx.timer.every(5000, (cx) => { if (!sidebarHidden() && !shared("sidebar.off")?.["side-chats"] && !this.sectionFolded()) cx.notify(); }); // a handed-over chat that never started drops out (lib slotView)
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus" || c === "down" || c === "up") {
          if (holdsKeys(this.rows.length, sidebarHidden())) { this.cur ??= this.rows[0].slot; this.takeKeys(); }
          else if (c === "up") run("ports.up"); // nothing here: on to the section above (the last has none below)
        } else if (c === "back") back();
        cx.notify();
      }
    });
  }

  // Folded to its heading, if it has one: with no chats, the saved fold (shared sidebar.folds) waits.
  sectionFolded() { return this.rows.length > 0 && isFolded(shared("sidebar.folds"), "side-chats"); }

  // Its heading was clicked. Folding gives back a keyboard that was here.
  toggleSection() {
    const fold = !this.sectionFolded();
    setShared("sidebar.folds", withFold(shared("sidebar.folds"), "side-chats", fold));
    if (fold && this.fh.is_focused()) back();
  }

  // Every way we take the keyboard here: folded, it opens first.
  takeKeys() {
    if (this.sectionFolded()) setShared("sidebar.folds", withFold(shared("sidebar.folds"), "side-chats", false));
    this.fh.focus();
  }

  key(k, cx) {
    k = listKey(k); // h/j/k/l beside the arrows
    if (k === "ctrl-l" || k === "escape") return back();
    if (k === "ctrl-j") return run("quota.down");
    if (["up", "down", "enter"].includes(k) && this.sectionFolded()) return this.takeKeys(); // the keys below: folded, with the keyboard still here, they only open it
    const i = this.rows.findIndex((r) => r.slot === this.cur);
    if (k === "up" || k === "down") {
      const j = Math.max(0, Math.min(this.rows.length - 1, i + (k === "up" ? -1 : 1)));
      this.cur = this.rows[j]?.slot ?? null;
      if (this.cur) this.list.scroll_to_item(j);
    } else if (k === "enter" && i >= 0) show(this.rows[i].slot);
    cx.notify();
  }

  // Shared only on change: every setShared re-renders every mod.
  publish(key, value) {
    if (this[key] === value) return;
    this[key] = value;
    setShared(key, value);
  }

  // The program's mark (programs.json), as the inbox draws it.
  mark(t, p, size) {
    if (!p?.icon) return div().size(size).flex_none().rounded(5).border(1).border_color(t.border);
    if (p.tint && p.tile) return h_flex().size(size).flex_none().rounded(5).bg(p.tile).items_center().justify_center()
      .child(svg(p.icon).size(Math.round(size * 0.66)).text_color(p.color ?? t.foreground));
    return p.tint ? svg(p.icon).size(size).flex_none().text_color(t.foreground) : image(p.icon).w(size).h(size).flex_none().rounded(5);
  }

  status(t, s) {
    const ink = s === "working" ? t.working : s === "blocked" ? t.blocked : s === "done" ? t.done : null;
    return h_flex().flex_none().gap(5).items_center().text_size(11).text_color(s === "idle" ? t.dim : ink)
      .when(s === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).spin(900))) // native: AGENTS.md
      .when(s === "blocked" || s === "done", (el) => el.child(div().size(6).rounded(3).bg(ink)))
      .child(STATUS[s]);
  }

  row(t, r, selected, roomy) {
    return h_flex().id(`side-chat-${r.slot}`).tooltip(r.from ? `${r.label}, from ${r.from}` : r.label).h(ROW_H).px(10).gap(8).flex_none().items_center().rounded(8).cursor_pointer()
      .when(selected, (el) => el.bg(t.selected)).hover((st) => st.bg(t.hover))
      .when(this.ringed && this.cur === r.slot, (el) => el.border_1().border_color(t.accent))
      .on_click(() => { this.cur = r.slot; show(r.slot); })
      .child(this.mark(t, r.program, 14))
      .child(div().when(!roomy, (el) => el.flex_1()).when(roomy, (el) => el.flex_none().max_w(180)).min_w(0).truncate()
        .text_size(13).text_color(t.foreground).child(r.label))
      .when(roomy, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(r.from ? `from ${r.from}` : "")))
      .child(this.status(t, r.status));
  }

  render(cx) {
    const t = theme();
    const slots = (find(layout(), "side-slots")?.children ?? []).map((c) => c.id);
    const rows = shared("sidebar.off")?.["side-chats"] ? [] : rowsOf(terminals(), slots, shared("side.tabs") ?? {}, Date.now()); // off: Emergence settings
    this.rows = rows;
    if (!rows.some((r) => r.slot === this.cur)) this.cur = rows[0]?.slot ?? null;
    this.kb.tick(cx);
    this.ringed = this.fh.is_focused();
    if (this.ringed && shared("sidebar.keys") !== "side-chats") setShared("sidebar.keys", "side-chats"); // as Ports does
    const hidden = sidebarHidden(), folded = this.sectionFolded();
    if (this.ringed && !holdsKeys(rows.length, hidden)) back(); // its last chat ended, or the sidebar was hidden, while it had the keys
    this.publish("side-chats.want", wantOf(rows.length, hidden, folded));
    const root = v_flex().id("side-chats").size_full().min_h(0).bg(t.chrome).text_size(13)
      .on_size_change((size) => this.publish("side-chats.h", Math.round(size.height / zoom())))
      .track_focus(this.fh).on_key_down((e, cx) => this.key(e.keystroke, cx));
    if (hidden || !rows.length) return root; // none: no section (lib wantOf)
    const section = root
      .child(h_flex().h(HEADER_H).pt(10).pl(16).pr(12).flex_none().items_center()
        .child(foldTitle(t, { id: "side-chats-fold", label: "Side chats", count: rows.length, medium: true, folded, toggle: () => this.toggleSection() }))
        .child(div().flex_1()).when(this.ringed && !folded, (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child("↵ open"))));
    if (folded) return section;
    const stack = find(layout(), "side-slots"), shownOnSide = !find(layout(), "panel")?.hidden && find(layout(), "panel-body")?.active === "side";
    return section
      .child(div().relative().flex_1().min_h(0)
        .child(v_flex().id("side-chats-list").size_full().px(6).overflow_y_scroll().track_scroll(this.list)
        .children(rows.map((r) => this.row(t, r, shownOnSide && stack?.active === r.slot, (find(layout(), "sidebar")?.size?.px ?? 0) >= ROOMY_W))))
        .child(div().absolute().top(0).bottom(0).right(0).w(5).overflow_hidden().child(Scrollbar.vertical("side-chats-list").absolute().inset_0()))); // thin, as Spaces'
  }
}
