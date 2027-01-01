// Herdr's confirm dialog (mods/confirm), but Cancel is selected when it opens: Enter alone cancels, so a destructive
// action takes a deliberate → (or Tab) then Enter, or a click on its button. Esc cancels.
// Props: { title, detail, command: { name, args } } as confirm's, plus
//   name, path: what it acts on (a branch) and where, in a mono box (the path with home as ~, shortened in the middle);
//   paths (optional): a scrollable list of paths in place of name and path;
//   action: the button's verb ("Delete"; none: no such button, only Cancel and extra); danger: draw it in the blocked colour;
//   warn (optional): a second consequence, on its own line with an amber dot; note (optional): another such line
//   (Spaces: commits only on its branch, which keeps them, or on no branch, or that it couldn't check);
//   extra (optional): { action, warn, command }, a destructive third choice: a red button at the far left, reached by
//   ← from Cancel (Tab wraps to it too), never selected when the dialog opens; its warn is a red line under the box.
// Every close (Confirm, Cancel, Esc) gives the keyboard back to where it was (shared emergence.over).

import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, props, theme, home } from "herdr";
import { shortPath, step } from "./lib.js";
import { holdKeyboard, DIALOG, dialogButton } from "./dialog.js";

// Emergence's dialog standard (RECIPE "Dialogs"): 24px padding, 16px gaps, a 22px title row with the Esc chip, 32px
// buttons of which only the one Enter presses is filled; widths 440 / 560 / 680. Type is Herdr's (no font set).


export default class ConfirmSafe extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.dialog = holdKeyboard(cx, () => this.handle.focus()); // the keyboard goes back where it was when this closes
    this.sel = props()?.extra ? 1 : 0; // the selected button, of [extra?, Cancel, action]: Cancel
  }

  // `command`: what the pressed button runs (none: Cancel).
  done(command) {
    this.dialog.dismiss();
    if (command) run(command.name, command.args ?? {});
  }

  // The buttons left to right: [label, command (null: Cancel), red].
  buttons(p) {
    return [...(p.extra ? [[p.extra.action, p.extra.command, true]] : []), ["Cancel", null, false], ...(p.action ? [[p.action, p.command, !!p.danger]] : [])];
  }

  // Herdr closes a dialog on Esc itself (and on a click outside), past key(): this still runs.
  async close() { this.dialog.closed(); }

  key(e, cx) {
    const bs = this.buttons(props());
    if (e.key === "escape") this.done(null);
    else if (e.key === "enter") this.done(bs[this.sel]?.[1]);
    else if (["left", "right", "tab"].includes(e.key)) {
      const k = e.key === "tab" && e.modifiers?.shift ? "left" : e.key;
      this.sel = step(this.sel, k, bs.length);
      cx.notify();
    }
    else return;
    cx.stop_propagation();
  }

  render() {
    const t = theme(), p = { title: "", detail: "", name: "", path: "", action: "", ...props() }; // empty: herdr-app check
    // RECIPE "Dialogs": only the selected button, the one Enter presses, is filled (solid; a destructive one in blocked), with ↵.
    // A click counted above 1 is the rest of a double-click that began before this opened (on a menu's item): ignored.
    const bs = this.buttons(p).map(([label, command, red], i) => dialogButton(t, `b${i}`, label, this.sel === i, red, (e) => { if (!(e?.click_count > 1)) this.done(command); }));
    const row = [p.extra ? bs[0] : null, div().flex_1(), ...bs.slice(p.extra ? 1 : 0)].filter(Boolean); // the extra stands apart, at the left
    return v_flex().id("confirm-safe").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(DIALOG.pad).gap(DIALOG.gap).rounded(DIALOG.radius).bg(t.popover).text_size(13)
      .child(h_flex().h(DIALOG.title).flex_none().items_center().gap(12)
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child(p.title))
        .child(this.dialog.escChip(t)))
      .child(v_flex().flex_1().min_h(0).gap(10)
        .child(div().text_color(t.muted).child(p.detail))
        .child(Array.isArray(p.paths)
          ? v_flex().id("cs-paths").flex_1().min_h(0).overflow_y_scrollbar().px(12).py(8).gap(4).rounded(6).bg(t.surface).border_1().border_color(t.border)
            .children(p.paths.map((path) => div().flex_none().min_w(0).truncate().tooltip(path).text_size(12).text_color(t.foreground).child(path)))
          : v_flex().id("cs-what").px(12).py(8).gap(2).rounded(6).bg(t.surface).border_1().border_color(t.border)
            .tooltip(`${p.name}\n${p.path}`)
            .child(div().truncate().font_medium().text_color(t.foreground).child(p.name))
            .child(div().truncate().text_size(12).text_color(t.dim).child(shortPath(p.path, home()))))
        .children([p.warn, p.note].filter(Boolean).map((w) => h_flex().gap(8).items_center().text_color(t.muted)
          .child(div().size(6).flex_none().rounded(3).bg(t.working)).child(div().flex_1().min_w(0).child(w))))
        .when(Boolean(p.extra?.warn), (el) => el.child(h_flex().gap(8).items_center().text_color(t.blocked)
          .child(div().size(6).flex_none().rounded(3).bg(t.blocked)).child(div().flex_1().min_w(0).child(p.extra?.warn ?? "")))))
      .child(h_flex().gap(8).children(row));
  }
}
