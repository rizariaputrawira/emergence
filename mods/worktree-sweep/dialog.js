// Emergence's Dialog: its half of the keyboard handoff and the pieces of its frame every dialog draws alike.
//
// The handoff (RECIPE "Focus rule"): closing a dialog gives the keyboard back to
// whoever had it (a panel's comeBack, shared/keyboard.js), unless the dialog moved you on (went). Every dialog, menu
// and palette of ours holds the keyboard through this; the signal's shape lives in keyboard-lib.js beside its reader.
// Source of truth: shared/; copies are made by scripts/sync-shared.sh and checked in CI. Don't edit a copy.
//
//   init(_props, cx) { …; this.dialog = holdKeyboard(cx, () => this.handle.focus()); }
//   async close() { this.dialog.closed(); }          // Herdr's hook: runs on every close (yours, Esc, a click outside)
//   on Cancel / Esc:  this.dialog.dismiss();          // the keyboard goes back
//   on Open / Go to:  this.dialog.dismiss(true);      // it stays where you sent it
//   its title row:    this.dialog.escChip(t)          // Herdr's "Esc" chip; a click dismisses
//                                                       (it stops its press: a window drags on any press it isn't told to leave)
//
// The frame (RECIPE "Dialogs"): DIALOG's numbers, dialogButton.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { setShared, closeOverlay, props } from "herdr";
import { OVER, overSignal } from "./keyboard-lib.js";

// popover, radius 10, 24px padding, 16px gaps, a 22px title row, 32px buttons.
export const DIALOG = { pad: 24, gap: 16, title: 22, radius: 10, button: 32 };

const alpha = (c, a) => c.slice(0, 7) + Math.round(a * 255).toString(16).padStart(2, "0");

// One of a dialog's buttons: 32px, 12/500. Exactly one is filled (on): the one Enter presses, with ↵ (solid, or
// blocked at 18% when danger). The others are raised with an input border, a danger one in blocked text.
export function dialogButton(t, id, label, on, danger, onClick, disabled = false) {
  return h_flex().id(id).role("button").accessibility_label(label).h(DIALOG.button).px(14).gap(6).items_center().rounded(8)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)))
    .when(disabled, (el) => el.opacity(0.5))
    .border_1().text_size(12).font_medium()
    .map((el) => on && danger ? el.bg(alpha(t.blocked, 0.18)).border_color(alpha(t.blocked, 0.5)).text_color(t.blocked)
      : on ? el.bg(t.solid).border_color(t.solid).text_color(t.solid_foreground)
      : el.bg(t.raised).border_color(t.input).text_color(danger ? t.blocked : t.foreground))
    .on_click((e, cx) => { if (!disabled) onClick(e, cx); }).child(label).when(on && !disabled, (el) => el.child(div().text_size(11).opacity(0.7).child("↵")));
}

// Herdr can hand a new overlay the keyboard a moment late, and how late varies (Jump lost typing before 150 ms, the keys
// list needed 600): focus again at each, while the dialog is still open. Focusing what has the keyboard does nothing.
// ponytail: a click inside a dialog in its first 600 ms is pulled back to `focus`; text fields have no is_focused to
// guard with. Only matters for a dialog with two focus targets (none today).
const REFOCUS_MS = [150, 600];

// focus: moves the keyboard onto the dialog's own element (its focus handle, or its search field).
export function holdKeyboard(cx, focus) {
  let state = "open", went = false; // open → leaving (dismissed, not yet closed) → closed
  setShared(OVER, overSignal(true));
  focus();
  for (const ms of REFOCUS_MS) cx.timer.after(ms, () => { if (state === "open") focus(); });
  const handle = {
    dismiss(movedOn = false) {
      went = movedOn;
      state = "leaving";
      closeOverlay(props().overlay);
    },
    closed() {
      if (state === "closed") return;
      state = "closed";
      setShared(OVER, overSignal(false, went));
    },
    escChip(t) {
      return div().id("dialog-esc").role("button").accessibility_label("Close").flex_none().px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => handle.dismiss()).child("Esc");
    },
  };
  return handle;
}
