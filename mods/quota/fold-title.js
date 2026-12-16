// The part of a sidebar section's heading you click to fold or unfold it: a chevron, its name and its count. The rest
// of the heading (hints, buttons) is the section's own.
// Source of truth: shared/; copies are made by scripts/sync-shared.sh and checked in CI. Don't edit a copy.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";

const CHEVRON = 12, GAP = 8, COUNT_GAP = 6;

// id: its element id. count: drawn when there's one to show. medium: the name's weight (Spaces' is regular). In a
// heading too narrow for everything (near 200 px), the name shortens, so nothing after it is pushed out.
export function foldTitle(t, { id, label, count = 0, medium = false, folded, toggle }) {
  return h_flex().id(id).min_w(0).gap(GAP).items_center().cursor_pointer().text_size(12).text_color(t.dim)
    .hover((s) => s.text_color(t.foreground)).tooltip(folded ? "Unfold" : "Fold").role("button").accessibility_label(label).on_click(() => toggle())
    .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(CHEVRON).flex_none())
    .child(h_flex().min_w(0).gap(COUNT_GAP).items_center()
      .child(div().min_w(0).truncate().when(medium, (el) => el.font_medium()).child(label))
      .when(count > 0, (el) => el.child(String(count))));
}
