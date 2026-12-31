// Quota detail dialog: shows all model groups/providers, exact 5h & 7d percentages, reset countdowns,
// a Refresh button, and a shortcut to Emergence settings.

import { div, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { props, theme, shared, setShared, run } from "herdr";
import { holdKeyboard, DIALOG, dialogButton } from "./dialog.js";
import { ORDER, enabledHarnesses, checkedLabel, rowsOf, levelOf, formatReset } from "./lib.js";

const inkFor = (t, level) => ({ ok: t.done, warn: t.working, crit: t.blocked }[level] ?? t.muted);

function requestRefresh(cx) {
  if (shared("quota.fetching")) return;
  setShared("quota.refreshAt", Math.max(Date.now(), (shared("quota.refreshAt") ?? 0) + 1));
  cx.notify();
}

export class QuotaPopup {
  constructor(cx) {
    this.handle = cx.focus_handle();
    this.dialog = holdKeyboard(cx, () => this.handle.focus());
    this.scroll = ScrollHandle.new();
    this.focusId = props()?.harness ?? null;
    this.sel = "refresh";
    cx.timer.every(30000, (cx2) => cx2.notify());
  }

  async close() {
    this.dialog.closed();
  }

  key(e, cx) {
    if (e.key === "escape") { this.dialog.dismiss(); cx.stop_propagation(); return; }
    if (e.key === "tab" || e.key === "left" || e.key === "right") {
      this.sel = this.sel === "refresh" ? "settings" : "refresh";
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (e.key === "enter") {
      if (this.sel === "refresh") requestRefresh(cx);
      else { this.dialog.dismiss(true); run("mod.open", { name: "emergence-settings" }); }
      cx.stop_propagation();
    }
  }

  windowRow(t, w, now) {
    const used = Math.round(w.usedPct);
    const left = Math.max(0, 100 - used);
    const lvl = levelOf(w.usedPct);
    const ink = inkFor(t, lvl);
    const pctW = `${Math.max(0, Math.min(100, w.usedPct))}%`;
    const rst = formatReset(w.resetsAt, now);
    return v_flex().gap(4)
      .child(h_flex().items_center().justify_between().text_size(11)
        .child(h_flex().gap(6).items_center()
          .child(div().font_medium().text_color(t.foreground).child(w.label))
          .child(div().text_color(ink).child(`${used}% used`))
          .child(div().text_color(t.dim).child(`(${left}% left)`)))
        .when(Boolean(rst), (el) => el.child(div().text_color(t.dim).child(`resets in ${rst}`))))
      .child(div().w_full().h(6).rounded(3).bg(t.raised).overflow_hidden()
        .when(used > 0, (el) => el.child(div().w(pctW).h(6).rounded(3).bg(ink))));
  }

  card(t, row, now) {
    return v_flex().id(`qp-card-${row.id}`).flex_none().p(12).gap(10).rounded(6).bg(t.surface).border_1().border_color(t.border)
      .when(row.stale, (el) => el.opacity(0.7))
      .child(h_flex().items_center().justify_between()
        .child(h_flex().gap(8).items_center()
          .child(image(row.icon).w(14).h(14).flex_none().rounded(4))
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child(row.name)))
        .when(row.stale, (el) => el.child(div().text_size(11).text_color(t.working).child(`Stale${row.error ? ` · ${row.error}` : ""}`))))
      .child(div().text_size(11).text_color(t.dim).child(checkedLabel(row.checkedAt)))
      .when(row.id === "codex", (el) => el.child(div().text_size(11).text_color(t.dim).child("Saved session limits")))
      .children(row.groups.map((g, i) => v_flex().gap(8)
        .when(i > 0, (el) => el.pt(8).border_t_1().border_color(t.border))
        .when(row.groups.length > 1 || g.name !== row.name, (el) =>
          el.child(div().text_size(11).font_medium().text_color(t.muted).child(g.name)))
        .children((g.windows ?? []).map((w) => this.windowRow(t, w, now)))));
  }

  render() {
    const t = theme();
    const now = Date.now();
    const state = shared("quota.data") ?? props()?.snapshot ?? null;
    const enabled = enabledHarnesses(shared("quota.harnesses"), null, state?.available);
    const list = rowsOf(state, enabled, now);
    if (this.focusId) {
      list.sort((a, b) => (a.id === this.focusId ? -1 : b.id === this.focusId ? 1 : ORDER.indexOf(a.id) - ORDER.indexOf(b.id)));
    }
    const refreshing = Boolean(shared("quota.fetching"));
    const stale = !refreshing && list.some((row) => row.stale);
    return v_flex().id("quota-popup").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(DIALOG.pad).gap(DIALOG.gap).rounded(DIALOG.radius).bg(t.popover).text_size(12)
      .child(h_flex().h(DIALOG.title).flex_none().gap(10).items_center()
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Quota"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(refreshing ? "Refreshing…" : stale ? "Stale data" : ""))
        .child(this.dialog.escChip(t)))
      .child(v_flex().id("qp-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).gap(12)
        .children(list.length ? list.map((r) => this.card(t, r, now)) : [div().py(12).text_color(t.dim).child("No active harness quota data")]))
      .child(h_flex().flex_none().gap(8).justify_end()
        .child(dialogButton(t, "qp-refresh", stale ? "Retry" : "Refresh", this.sel === "refresh", false, (_e, cx) => requestRefresh(cx)))
        .child(dialogButton(t, "qp-settings", "Settings", this.sel === "settings", false, () => {
          this.dialog.dismiss(true);
          run("mod.open", { name: "emergence-settings" });
        })));
  }
}
