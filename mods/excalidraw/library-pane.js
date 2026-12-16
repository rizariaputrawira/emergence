// herdr-mods: the drawings window's right pane (library-view.js, layout 1A): the selected drawing's preview, title
// (renamed in place), file, shapes, where it's filed and when its file changed, then every action with its key. File
// under opens the repo list here, in the pane, so the list beside it never moves. In the Trash tab: restore, delete
// forever (asked twice) and the days left.

import { div, image } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { repoName, ago, when, suggestRepo, unseen } from "./library.js";
import { menuModel, exportMenu } from "./export-menu.js";

const PREVIEW_W = 216, PREVIEW_H = 132; // the stored sketch is 144 × 88: the same shape, bigger
const REAL_W = 252, REAL_H = 150; // the real preview's room: the pane's width, its shape kept

// real: the drawing as the canvas shows it (library-view.js realPreview), fitted; until it's made, the stored sketch.
const preview = (t, r, dim, real) => {
  const k = real ? Math.min(REAL_W / real.width, REAL_H / real.height) : 0;
  return div().w_full().h(real ? REAL_H : PREVIEW_H).flex_none().flex().items_center().justify_center().rounded(6).border(1).border_color(t.border)
    .bg(t.canvas).overflow_hidden().when(dim, (el) => el.opacity(0.6))
    .child(real ? image(`data/excalidraw/${real.file}`).w(Math.round(real.width * k)).h(Math.round(real.height * k))
      : r.preview ? image(`data/excalidraw/${r.preview}`).w(PREVIEW_W).h(PREVIEW_H) : div().text_size(12).text_color(t.dim).child(r.broken ? "Can't read it" : "No preview yet"));
};

// One action line: label on the left, its key on the right.
const action = (t, id, label, keys, on, danger) => h_flex().id(id).h(24).px(8).items_center().justify_between().rounded(5).cursor_pointer()
  .text_size(12).text_color(danger ? t.blocked : t.foreground).hover((st) => st.bg(t.hover))
  .on_click((_e, cx) => { cx.stop_propagation(); on(cx); })
  .child(div().child(label)).child(div().text_size(11).text_color(t.dim).child(keys ?? ""));

export function drawingPane(v, t, r, now, real = null) {
  const filed = r.repos.length ? r.repos.map((x) => repoName(x.key)).join(", ") : "Unfiled";
  const suggestion = suggestRepo(r, v.repos());
  return v_flex().id("library-pane").flex_1().min_w(0).h_full().overflow_y_scroll().gap(10) // scrolls if File under or a long title outgrows it
    .child(preview(t, r, false, real))
    .child(v_flex().gap(4)
      .child(v.renaming === r.name
        ? Input.new(v.renameInput).h(26).px(6).rounded(5).border(1).border_color(t.accent).bg(t.surface).text_size(14)
        : div().text_size(14).font_weight(600).truncate().child(`${r.pinned ? "★ " : ""}${r.title}`))
      .child(div().text_size(12).text_color(t.muted).truncate().child(`${r.name} · ${r.nodes ?? 0} shapes`))
      .child(div().text_size(12).text_color(t.muted).truncate().child(`${filed} · file changed ${ago(when(r), now)}${ago(when(r), now) === "now" ? "" : " ago"}`))
      .when(unseen(r), (el) => el.child(h_flex().gap(6).items_center().text_size(12).text_color(t.working)
        .child(div().w(6).h(6).rounded_full().bg(t.working)).child("Changed since you last looked")))
      .when(!!r.broken, (el) => el.child(div().text_size(12).text_color(t.blocked).truncate().child(`Can't read it: ${r.broken}`))))
    .child(v.picking === r.name ? picker(v, t, r) : v.exportFor === r.name ? exportPart(v, t, r) : v_flex().gap(1)
      .child(action(t, "act-open", "Open", "↵", (cx) => v.open(r, cx)))
      .child(action(t, "act-pin", r.pinned ? "Unpin" : "Pin", "Ctrl+S", (cx) => v.act(r, "pin", cx)))
      .child(action(t, "act-rename", "Rename", "Ctrl+R", (cx) => { v.startRename(r); cx.notify(); }))
      .child(action(t, "act-duplicate", "Duplicate", "", (cx) => v.act(r, "duplicate", cx)))
      .child(action(t, "act-file", "File under…", "Ctrl+K", (cx) => v.pick(r, cx)))
      .when(!!v.exporter, (el) => el.child(action(t, "act-export", "Export…", "Alt+Ctrl+E", (cx) => v.openExport(r, cx))))
      .when(!!suggestion, (el) => el.child(action(t, "act-suggest", `File under ${suggestion ? repoName(suggestion.key) : ""}`, "", (cx) => v.act(r, { repo: suggestion }, cx))))
      .child(action(t, "act-trash", "Trash", "Ctrl+Backspace", (cx) => v.act(r, "trash", cx), true)));
}

export function trashPane(v, t, r, now) {
  return v_flex().id("library-pane").flex_1().min_w(0).h_full().overflow_y_scroll().gap(10)
    .child(preview(t, r, true))
    .child(v_flex().gap(4)
      .child(div().text_size(14).font_weight(600).text_color(t.muted).truncate().child(r.title))
      .child(div().text_size(12).text_color(t.muted).truncate().child(`${r.nodes ?? 0} shapes · deleted ${ago(r.deleted, now)}${ago(r.deleted, now) === "now" ? "" : " ago"}`))
      .child(div().text_size(12).text_color(r.daysLeft <= 3 ? t.blocked : t.muted).child(`Removed for good in ${r.daysLeft} day${r.daysLeft === 1 ? "" : "s"}`)))
    .child(v_flex().gap(1)
      .child(action(t, "act-restore", "Restore", "↵", (cx) => v.act(r, "restore", cx)))
      .child(action(t, "act-forever", v.confirming === r.name ? "Delete forever? Press again" : "Delete forever", "Ctrl+Backspace", (cx) => v.act(r, "forever", cx), true)));
}

// File under: the repos it's filed under, ticked; any known repo toggles; Another repo… picks a folder in one.
export function picker(v, t, r) {
  const repos = v.repos();
  return v_flex().id(`picker-${r.name}`).gap(2)
    .child(h_flex().justify_between().items_center().child(div().text_size(12).text_color(t.muted).child("File under"))
      .child(div().text_size(11).text_color(t.dim).child("Esc closes")))
    .child(v_flex().id("picker-list").max_h(150).overflow_y_scroll().gap(1)
      .children(repos.map((x, i) => {
        const has = r.repos.some((y) => y.key === x.key), on = i === v.pickCursor;
        return h_flex().id(`pick-${x.key}`).h(26).px(6).gap(8).items_center().rounded(4).cursor_pointer().when(on, (el) => el.bg(t.hover)).hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => v.act(r, { repo: x }, cx))
          .child(div().w(14).text_color(t.accent).child(has ? "✓" : ""))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(has ? t.foreground : t.muted).child(x.key === v.repo?.key ? `${repoName(x.key)} · this repo` : repoName(x.key)));
      })))
    .child(h_flex().id(`pick-folder-${r.name}`).h(26).px(6).gap(8).items_center().rounded(4).cursor_pointer().hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => v.chooseRepoFolder(cx))
      .child(div().w(14).text_color(t.dim).child("+")).child(div().text_size(12).text_color(t.muted).child("Another repo: choose a folder in it…")))
    .when(!!v.pickError, (el) => el.child(div().text_size(11).text_color(t.blocked).child(v.pickError)));
}

// Export, in the pane: the canvas's Export menu (export-menu.js) for the whole drawing, read from its file.
function exportPart(v, t, r) {
  if (!v.exportSizes) return div().py(8).text_size(12).text_color(t.dim).child("Working out its size…");
  const m = menuModel({ sizes: v.exportSizes, scope: "whole", look: v.exportLook, exporting: v.exportBusy, done: v.exportDone?.name === r.name ? v.exportDone : null });
  const ui = { border: t.border, surface: t.surface, selected: t.background, hover: t.hover, foreground: t.foreground, muted: t.muted };
  return v_flex().gap(4)
    .child(h_flex().justify_between().items_center().child(div().text_size(12).text_color(t.muted).child("Export"))
      .child(div().text_size(11).text_color(t.dim).child("Esc closes")))
    .child(exportMenu(div, m, ui, t.blocked, {
      scope: () => {}, look: (l, cx) => { v.exportLook = l; cx.notify(); },
      copy: (cx) => v.runExport(r, "png", true, cx), png: (cx) => v.runExport(r, "png", false, cx), svg: (cx) => v.runExport(r, "svg", false, cx),
    }, true));
}
