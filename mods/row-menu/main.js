// A context menu with the items its opener passes, drawn as Herdr's menu mod (whose items are fixed).
// Opened as a popup with props { items: [[label, command, args, icon, hint, split, stays, opts], …] };
// split draws a divider above that item; opts may set { disabled, danger }. ↑/↓ move, Enter runs, Esc closes.
// Closing gives the keyboard back to where it was (shared emergence.over), unless an item was chosen that
// isn't `stays` (it opens something of its own).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { run, props, theme } from "herdr";
import { holdKeyboard } from "./dialog.js";

function firstEnabled(list) {
  return list.findIndex((it) => !it?.[7]?.disabled);
}

function stepEnabled(list, from, dir) {
  if (!list.length) return -1;
  let idx = from < 0 ? (dir > 0 ? 0 : list.length - 1) : from;
  for (let n = 0; n < list.length; n++) {
    idx = (idx + dir + list.length) % list.length;
    if (!list[idx]?.[7]?.disabled) return idx;
  }
  return -1;
}

export default class RowMenu extends View {
  init(_props, cx) {
    this.at = firstEnabled(props()?.items ?? []);
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.dialog = holdKeyboard(cx, () => this.handle.focus());
  }

  choose(i) {
    const it = props()?.items?.[i];
    if (!it || it[7]?.disabled) return;
    this.dialog.dismiss(!it[6]); // went, unless the item `stays` (its own dialog follows)
    run(it[1], it[2] ?? {});
  }

  async close() { this.dialog.closed(); }

  render() {
    const t = theme(), p = props() ?? {}, list = p.items ?? [];
    const compact = Boolean(p.compact);
    const rowH = compact ? 26 : 31;
    const splitMy = compact ? 3 : 4;
    const textSize = compact ? 12.2 : 12.8;
    const hasH = Number(p.height) > 0;
    if (this.at >= list.length || (this.at >= 0 && list[this.at]?.[7]?.disabled)) {
      this.at = firstEnabled(list);
    }
    return v_flex().id("row-menu").track_focus(this.handle).w_full().min_h(0)
      .when(hasH, (el) => el.h(p.height))
      .p(5).bg(t.popover).text_size(textSize)
      .on_key_down((e, cx) => {
        if (e.key === "down") {
          this.at = stepEnabled(list, this.at, 1);
          if (this.at >= 0) this.scroll.scroll_to_item(this.at);
        } else if (e.key === "up") {
          this.at = stepEnabled(list, this.at, -1);
          if (this.at >= 0) this.scroll.scroll_to_item(this.at);
        } else if (e.key === "enter") {
          if (this.at >= 0 && !list[this.at]?.[7]?.disabled) this.choose(this.at);
        } else if (e.key === "escape") this.dialog.dismiss();
        else return;
        cx.notify();
      })
      .child(
        v_flex().id("row-menu-list")
          .when(hasH, (el) => el.flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll))
          .when(!hasH, (el) => el.w_full().min_h(0))
          .children(list.map(([label, , , icon, hint, split, , opts], i) => {
            const disabled = Boolean(opts?.disabled);
            const danger = Boolean(opts?.danger) && !disabled;
            return v_flex().flex_none()
              .when(Boolean(split), (el) => el.child(div().mx(7).my(splitMy).h(1).bg(t.border)))
              .child(
                h_flex().id(`rm-${i}`).h(rowH).flex_none().px(8).gap(9).rounded(7).items_center()
                  .text_color(disabled ? t.dim : danger ? t.blocked : t.foreground)
                  .when(disabled, (el) => el.opacity(0.55))
                  .when(!disabled, (el) =>
                    el.cursor_pointer()
                      .when(i === this.at, (s) => s.bg(t.selected))
                      .hover((s) => s.bg(t.hover))
                      .on_click(() => this.choose(i))
                  )
                  .child(svg(icon).size(14).flex_none().text_color(disabled ? t.dim : danger ? t.blocked : t.muted))
                  .child(div().flex_1().min_w(0).truncate().child(label))
                  .child(div().text_size(11).text_color(t.dim).child(hint ?? ""))
              );
          }))
      );
  }
}
