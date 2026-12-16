// herdr-mods: the canvas's Export menu (the card's Export ▾, ⌥⌘E). It opens upward over the canvas: Whole | Selection
// when shapes are selected, Copy as PNG, Save PNG with its size (and a warning when small text would blur), Save
// vector SVG, and the look: Canvas (as the panel shows it) or Paper (white, ink as drawn). main.js snapshots the
// selection and the PNG sizes when the menu opens and runs exportAs(kind, cx, { scope, look, copy }).

const SVG = { label: "Save vector SVG", note: "Opens with zoom in a browser; GitHub and chats show it flat" };

// sizes: { whole: pngSize, selection?: pngSize } -> what the menu shows.
// exporting: the row running ("copy", "png", "svg") or null; done: the last result, { text, error? }, shown under the rows.
export function menuModel({ sizes, scope, look, exporting, done = null }) {
  const scopes = sizes.selection ? ["whole", "selection"] : null;
  const at = scopes ? scope : "whole", size = sizes[at];
  const shrunk = size.scale < 1;
  const warning = shrunk ? `${Math.round(size.scale * 100)}% of drawn size: small text blurs.${at === "whole" ? " Export a selection for full size." : ""}` : null;
  const busy = exporting ?? null, label = (id, idle) => (busy === id ? (id === "copy" ? "Copying…" : "Saving…") : idle);
  const rows = [["copy", "Copy as PNG"], ["png", "Save PNG"], ["svg", SVG.label]].map(([id, idle]) => ({ id, label: label(id, idle), dim: !!busy && busy !== id }));
  return { scopes, scope: at, png: { label: `${size.width} × ${size.height} px`, warning }, svg: SVG, look, busy, rows,
    status: done ? { text: done.text, error: !!done.error } : null };
}

// The menu's element. div: gpui-kit's div (passed in, so this file loads under bun test); ui: theme.js uiColors;
// warn: the attention colour; on: { scope(s, cx), look(l, cx), copy(cx), png(cx), svg(cx) }. inline: in the drawings
// window's pane, in its place, rather than floating over the canvas.
export function exportMenu(div, m, ui, warn, on, inline = false, { anchor = "bottom", copyKey = "Ctrl+Shift+C", pngSupported = true } = {}) {
  const stop = (fn) => (_e, cx) => { cx.stop_propagation(); if (!m.busy) fn(cx); };
  const seg = (id, options, value, pick) => div().id(id).flex().p(2).gap(2).rounded(6).border(1).border_color(ui.border).text_size(12).children(options.map(([v, label]) =>
    div().id(`${id}-${v}`).px(8).h(22).flex().items_center().rounded(4).cursor_pointer().when(v === value, (el) => el.bg(ui.selected))
      .text_color(v === value ? ui.foreground : ui.muted).on_mouse_down("left", stop((cx) => pick(v, cx))).child(label)));
  const row = ({ id, label, dim }, right, note, fn, noteColor) => div().id(`export-${id}`).px(8).py(6).flex().flex_col().gap(2).rounded(6).cursor_pointer().hover((st) => st.bg(ui.hover))
    .on_mouse_down("left", stop(fn))
    .child(div().flex().justify_between().gap(12).child(div().text_size(13).text_color(dim ? ui.muted : ui.foreground).child(label)).child(div().text_size(12).text_color(ui.muted).child(right)))
    .when(!!note, (el) => el.child(div().text_size(11).text_color(noteColor ?? ui.muted).child(note ?? "")));
  const copyRow = row(pngSupported ? m.rows[0] : { ...m.rows[0], dim: true }, pngSupported ? copyKey : "macOS only", null, on.copy);
  const pngRow = row(pngSupported ? m.rows[1] : { ...m.rows[1], dim: true }, pngSupported ? m.png.label : "macOS only", pngSupported ? m.png.warning : null, on.png, warn);
  const svgRow = row(m.rows[2], "", m.svg.note, on.svg);
  const actionRows = pngSupported ? [copyRow, pngRow, svgRow] : [svgRow, copyRow, pngRow];
  return div().id("export-menu").when(!inline, (el) => (anchor === "top" ? el.absolute().top(8).right(8) : el.absolute().bottom(48).right(8)).max_w(300)).when(inline, (el) => el.w_full())
    .p(6).flex().flex_col().gap(2).rounded(10).border(1).border_color(ui.border).bg(ui.surface)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .when(!!m.scopes, (el) => el.child(div().pb(4).child(seg("export-scope", [["whole", "Whole drawing"], ["selection", "Selection"]], m.scope, on.scope))))
    .children(actionRows)
    .when(!!m.status, (el) => el.child(div().id("export-status").px(8).py(4).text_size(12).text_color(m.status?.error ? warn : ui.muted).child(m.status?.text ?? "")))
    .child(div().h(1).my(4).bg(ui.border))
    .child(div().px(8).h(30).flex().items_center().justify_between().child(div().text_size(13).text_color(ui.muted).child("Look"))
      .child(seg("export-look", [["canvas", "Canvas"], ["paper", "Paper"]], m.look, on.look)));
}

// ⌥⌘E, the Export key on the canvas and in the drawings window (⌘E is Jump, ⌘⇧E the layout's Excalidraw tab, and both
// run before a mod's keys). Read from the modifiers: GPUI spells the chord in its own order (alt before cmd).
export const isExportKey = (e) => e.key === "e" && e.modifiers?.alt && (e.modifiers?.platform || e.modifiers?.control) && !e.modifiers?.shift;
