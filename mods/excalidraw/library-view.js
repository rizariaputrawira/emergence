// herdr-mods: the drawings window (layout 1A): a movable window over every drawing in <appHome>/data/excalidraw. Search,
// tabs that filter (All · This repo · Unfiled · Pinned · Trash), one 28 px row per drawing grouped by when its file
// changed (library-list.js), and beside the list a pane with the selected drawing's preview and every action
// (library-pane.js). A ring marks the drawing open in the panel, an amber dot one changed since you last looked.
// ↵ opens it in the side panel (or a big window when the layout has none), ⌘S pins, ⌘R renames, ⌘K files it under
// repos, ⌘⌫ moves it to the trash (back for 30 days); Esc closes. Herdr's global ⌘P / ⌘D are left alone.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, panes, spaces, focused, watchFolder, home, setShared, pickFolder, readTextFile, notify, exec, window } from "herdr";
import { glyphs } from "./glyphs.js";
import { search, repoName, freeName, ago, knownRepos, toggleRepo, trashRows, when, unseen, needPicture } from "./library.js";
import { listRows, drawingRows, tabCounts, step, openName, chosen, nextAfter, rowKey, rowSize, rowIndex } from "./library-list.js";
import { drawingPane, trashPane } from "./library-pane.js";
import { isExportKey } from "./export-menu.js";
import { listNames } from "./drawing-files.js";
import { isWsl } from "./exec-path.js";
import { dir, scan, readIndex, setEntry, trash, restore, deleteForever, duplicate, create, repoOf } from "./store.js";
import { showInPanel, openWindow } from "./open.js";

const ROW = 28, LIST_W = 356;

const PICTURES_AT_MOST = 30; // drawn after a scan (about a second each, through Quick Look): the newest first

export class LibraryView {
  // exporter: main.js fileExporter ({ sizes(path), save(path, kind, { look, copy }) }), so exports match the panel's
  constructor(cx, exporter) {
    const p = props() ?? {};
    this.exporter = exporter;
    this.real = new Map(); // `${name}|${sum}` -> the real preview ({ file, width, height }), "pending" or "failed"
    this.exportLook = "canvas";
    this.repo = null; // { key, path, remote, branch } of the focused pane's checkout, when it's in one
    this.tab = "all";
    this.selected = null; // the selected drawing's name (library-list.js keep)
    this.olderOpen = false;
    this.openNow = null; // the drawing open in the panel (open.json)
    this.scroll = VirtualListScrollHandle.new(); // the list draws only the rows in view, so 300 drawings cost what 15 do
    this.entries = [];
    this.focus = cx.focus_handle();
    this.focus.focus();
    this.query = InputState.new();
    this.query.on("change", (_e, cx) => { this.select(null, cx); cx.notify(); });
    this.query.on("submit", (_e, cx) => this.key({ keystroke: "enter" }, cx)); // one ↵ for the search box and the window (File under ticks, not opens)
    this.renameInput = InputState.new();
    this.renameInput.on("submit", (_e, cx) => this.commitRename(cx));
    this.renameInput.on("blur", (_e, cx) => this.commitRename(cx));
    cx.timer.after(150, () => this.query.focus());
    cx.spawn(async (cx) => {
      const pane = panes().find((x) => x.pane === focused()?.pane && x.cwd) ?? panes().find((x) => x.cwd);
      this.repo = await repoOf(pane?.cwd).catch(() => null);
      try { this.take(await scan()); } catch (e) { this.error = String(e?.message ?? e); }
      cx.spawn((cx) => this.drawPictures(cx));
      if (this.repo && tabCounts(this.entries ?? [], [], this.repo.key).repo > 0) this.tab = "repo"; // only when it has some
      await this.readOpen();
      cx.notify();
      // Then the repos open in Herdr's spaces on this machine (a remote space's folders aren't here), so Move to and the
      // suggestions know them before any drawing does; after the list shows, so a slow folder never holds it up.
      const remote = new Set(spaces().filter((s) => s.machine).flatMap((s) => s.tabs.map((tb) => tb.id)));
      const folders = [...new Set(panes().filter((x) => x.cwd && !remote.has(x.tab)).map((x) => x.cwd))];
      this.spaceRepos = (await Promise.all(folders.map((f) => repoOf(f).catch(() => null)))).filter(Boolean);
      cx.notify();
      for (;;) { // the folder changed (an agent, the canvas, another copy): read the index again
        const changed = await watchFolder(dir());
        const drawings = changed.some((f) => f.endsWith(".excalidraw"));
        try { this.take(drawings ? await scan() : (await readIndex()).index); } catch { /* keep what's shown */ }
        if (drawings) cx.spawn((cx) => this.drawPictures(cx));
        await this.readOpen();
        cx.notify();
      }
    });
  }
  take(index) {
    const all = Object.entries(index.files ?? {}).map(([name, e]) => ({ name, title: name, repos: [], tags: [], updated: 0, ...e }));
    this.entries = all.filter((e) => e.deleted == null);
    this.trashed = trashRows(all, Date.now());
  }
  async readOpen() { this.openNow = openName(await readTextFile(`${dir()}/open.json`).catch(() => null), dir()); }
  // The list's rows (library-list.js): the Trash tab's flat list (searched, if typed), else the tab's date groups.
  rows() {
    const q = this.query.value();
    if (this.tab === "trash") return drawingRows(q.trim() ? search(this.trashed ?? [], q) : this.trashed ?? [], q);
    return listRows(this.entries, { tab: this.tab, current: this.repo?.key ?? null, query: q, olderOpen: this.olderOpen });
  }
  current(rows = this.rows()) { const name = chosen(rows, this.selected); return rows.find((r) => r.kind === "drawing" && r.entry.name === name)?.entry ?? null; }
  submit(cx) { const r = this.current(); if (r) (this.tab === "trash" ? this.act(r, "restore", cx) : this.open(r, cx)); }
  // Another drawing selected (null: the first): what was open in the pane for the old one closes; a rename is kept.
  select(name, cx) {
    if (this.renaming) this.commitRename(cx);
    this.picking = this.exportFor = null;
    this.selected = name;
  }
  // The pane's real preview of this drawing: made in the background the first time it's shown (about a second, through
  // Quick Look); until then, or if it fails, the pane shows the stored sketch.
  realPreview(r, cx) {
    const plat = window()?.platform;
    if ((plat && plat !== "macos") || !this.exporter?.preview || !r.sum || r.deleted) return null;
    const key = `${r.name}|${r.sum}`, got = this.real.get(key);
    if (got !== undefined) return typeof got === "object" ? got : null;
    this.real.set(key, "pending");
    cx.spawn(async (cx) => {
      try { this.real.set(key, (await this.exporter.preview(`${dir()}/${r.name}`, r.sum)) ?? "failed"); }
      catch { this.real.set(key, "failed"); } // the sketch stays
      cx.notify();
    });
    return null;
  }
  // After a scan: the real picture of each drawing that has none for its version (needPicture), one at a time, so ⌘E's
  // preview shows every drawing, not only the ones selected here. One run at a time; it stops with the window (cx).
  async drawPictures(cx) {
    const plat = window()?.platform;
    if ((plat && plat !== "macos") || !this.exporter?.preview) return;
    if (this.drawing) { this.again = true; return; } // a scan mid-run: one more run after this one, from its versions
    this.drawing = true;
    this.again = false;
    try {
      const names = (await listNames(exec, `${dir()}/.previews`, { wsl: isWsl(), platform: plat })) ?? [];
      for (const r of needPicture(this.entries, names, PICTURES_AT_MOST)) {
        const key = `${r.name}|${r.sum}`;
        if (this.real.has(key)) continue; // selected meanwhile: realPreview has it
        this.real.set(key, "pending");
        try { this.real.set(key, (await this.exporter.preview(`${dir()}/${r.name}`, r.sum)) ?? "failed"); } catch { this.real.set(key, "failed"); }
        cx.notify();
      }
    } finally {
      this.drawing = false;
      if (this.again) cx.spawn((cx) => this.drawPictures(cx));
    }
  }
  // Export… (⌥⌘E, as on the canvas; ⌘E is Jump): the pane shows the Export menu for this drawing, its PNG size worked out from the file first.
  openExport(row, cx) {
    if (!row || !this.exporter) return;
    if (this.exportFor === row.name) { this.exportFor = null; return cx.notify(); }
    this.exportFor = row.name; this.exportSizes = null; this.exportDone = null; this.picking = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try { const sizes = await this.exporter.sizes(`${dir()}/${row.name}`); if (this.exportFor === row.name) this.exportSizes = sizes; }
      catch (e) { notify({ title: "Couldn't open Export", body: String(e?.message ?? e), level: "warning" }); if (this.exportFor === row.name) this.exportFor = null; }
      cx.notify();
    });
  }
  runExport(row, kind, copy, cx) {
    if (!row || this.exportBusy) return;
    this.exportBusy = copy ? "copy" : kind; // the menu's row (export-menu.js menuModel); it stays open and says where it went
    this.exportDone = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const out = await this.exporter.save(`${dir()}/${row.name}`, kind, { look: this.exportLook, copy });
        this.exportDone = { name: row.name, text: copy ? "Copied the PNG" : `Saved ${out.split(/[\\/]/).pop()} to Downloads` };
        notify({ title: this.exportDone.text, level: "info" });
      } catch (e) {
        this.exportDone = { name: row.name, text: String(e?.message ?? e), error: true };
        notify({ title: `Couldn't ${copy ? "copy" : "export"} ${kind.toUpperCase()}`, body: this.exportDone.text, level: "warning" });
      }
      finally { this.exportBusy = null; cx.notify(); }
    });
  }
  // A click on the list, by row key (library-list.js rowKey): the Older row folds or unfolds; a drawing is selected, and
  // a second click on it within 400 ms opens it (the list reports no click count).
  clickRow(key, cx) {
    if (key === "h:older") { this.olderOpen = !this.olderOpen; return cx.notify(); }
    if (!key.startsWith("d:")) return;
    const name = key.slice(2), now = Date.now(), twice = this.lastClick?.name === name && now - this.lastClick.at < 400;
    this.lastClick = { name, at: now };
    if (this.selected !== name) this.select(name, cx);
    if (twice) this.submit(cx); else cx.notify();
  }
  setTab(tab, cx) { this.select(null, cx); this.tab = tab; cx.notify(); }

  // Closing gives the keyboard back to the Excalidraw panel it was opened from (emergence.back); a big window keeps its own.
  close() { if (props()?.into !== "window") setShared("emergence.back", Date.now()); closeOverlay(props().overlay); }
  // Opens in the big window it was opened from (props.into), else the Excalidraw side panel (shown if hidden), else a big window.
  open(row, cx) {
    if (!row) return;
    const file = `${dir()}/${row.name}`;
    setEntry(row.name, { opened: Date.now() });
    if (props()?.into === "window") { setShared("excalidraw.window", { file, at: Date.now() }); return this.close(); }
    cx.spawn(async () => { if (!(await showInPanel(file))) openWindow(file); this.close(); });
  }
  // The folder picker (the mod's own, for drawings outside the library's folder).
  chooseFolder() { openOverlay({ mod: "excalidraw", kind: "window", key: "excalidraw-picker", width: 560, height: 0.7, props: { picker: true } }); this.close(); }
  act(row, what, cx) {
    if (!row) return;
    if (what === "forever" && this.confirming !== row.name) { this.confirming = row.name; return cx.notify(); } // Delete forever asks twice
    this.confirming = null;
    if (["trash", "restore", "forever"].includes(what)) this.selected = nextAfter(this.rows(), row.name) ?? null; // it leaves this list: the next one
    cx.spawn(async (cx) => {
      if (what === "pin") await setEntry(row.name, { pinned: !row.pinned });
      if (what === "duplicate") await duplicate(row.name, freeName(null, row.name.replace(/\.excalidraw$/, "") + " copy", this.entries.map((e) => e.name)), row);
      if (what === "trash") await trash(row.name);
      if (what === "restore") await restore(row.name);
      if (what === "forever") await deleteForever(row.name);
      if (what?.repo) await setEntry(row.name, { repos: toggleRepo(row.repos, what.repo) });
      this.take((await readIndex()).index);
      cx.notify();
    });
  }
  newDrawing(cx) {
    const name = freeName(this.repo ? repoName(this.repo.key) : null, "untitled", this.entries.map((e) => e.name));
    cx.spawn(async (cx) => { await create(name, "Untitled", this.repo); this.open({ name }, cx); });
  }
  startRename(row) { this.renaming = row.name; this.renameInput.set_value(row.title); this.renameInput.set_selected_range({ start: 0, end: row.title.length }); this.renameInput.focus(); }
  commitRename(cx) {
    const name = this.renaming, title = this.renameInput.value().trim();
    if (!name) return;
    this.renaming = null;
    this.focus.focus();
    if (title) cx.spawn(async (cx) => { await setEntry(name, { title, named: true }); this.take((await readIndex()).index); cx.notify(); });
    cx.notify();
  }

  // File under (library-pane.js picker), in the pane: the repos it's filed under, ticked; any known repo toggles.
  pick(row, cx) { this.picking = this.picking === row?.name ? null : row?.name ?? null; this.exportFor = null; this.pickCursor = 0; this.pickError = null; cx.notify(); }
  // Move to a repo not in the list: the system's folder picker, any folder inside the repo.
  chooseRepoFolder(cx) {
    const row = this.entries.find((e) => e.name === this.picking);
    if (!row) return;
    cx.spawn(async (cx) => {
      const folder = await pickFolder({ prompt: "Move here" });
      if (!folder) return;
      const repo = await repoOf(folder).catch(() => null);
      if (!repo) this.pickError = `${folder.replace(home(), "~")} isn't in a git repo`;
      else { this.pickError = null; if (!row.repos.some((r) => r.key === repo.key)) this.act(row, { repo }, cx); }
      cx.notify();
    });
  }

  key(e, cx) {
    const k = e.keystroke.replace(/^fn-/, "").replace(/^ctrl-/, "cmd-"); // Esc can come as fn-escape (some Mac keyboards)
    if (this.renaming) { if (k === "escape") { this.renaming = null; this.focus.focus(); cx.notify(); } return; }
    if (k === "enter") { if (Date.now() - (this.enterAt ?? 0) < 50) return; this.enterAt = Date.now(); } // ponytail: the search box's submit and its key-down may both bring one ↵
    const rows = this.rows(), row = this.current(rows);
    if (this.picking && this.picking !== row?.name) this.picking = null; // its drawing went (searched away, deleted)
    if (this.exportFor && this.exportFor !== row?.name) this.exportFor = null;
    if (this.exportFor) { // the pane's Export menu: Esc closes, ⌘⇧C copies
      if (k === "escape") { this.exportFor = null; return cx.notify(); }
      if (k === "cmd-shift-c") return this.runExport(row, "png", true, cx);
    }
    if (this.picking) { // File under: ↑/↓ through the repos, ↵ ticks, Esc closes
      const n = this.repos().length;
      if (k === "escape") { this.picking = null; this.focus.focus(); }
      else if (k === "down") this.pickCursor = Math.min(n - 1, (this.pickCursor ?? 0) + 1);
      else if (k === "up") this.pickCursor = Math.max(0, (this.pickCursor ?? 0) - 1);
      else if (k === "enter" && row && this.repos()[this.pickCursor ?? 0]) return this.act(row, { repo: this.repos()[this.pickCursor ?? 0] }, cx);
      else return;
      return cx.notify();
    }
    if (k === "escape") return this.close();
    if (k === "down" || k === "up") { this.select(row ? step(rows, row.name, k === "down" ? 1 : -1) : chosen(rows, null), cx); const at = rowIndex(rows, this.selected); if (at >= 0) this.scroll.scroll_to_item(at); } // none selected (it went): the first; the keyboard's row stays in view
    else if (k === "enter" && this.tab === "trash") return this.act(row, "restore", cx);
    else if (k === "cmd-backspace" && this.tab === "trash") return this.act(row, "forever", cx);
    else if (k === "enter") return this.open(row, cx);
    else if (k === "cmd-s") this.act(row, "pin", cx);
    else if (k === "cmd-r") { if (row) this.startRename(row); }
    else if (k === "cmd-k") return this.pick(row, cx);
    else if (isExportKey(e)) return this.openExport(row, cx);
    else if (k === "cmd-backspace") this.act(row, "trash", cx);
    else return;
    cx.notify();
  }


  render(cx) {
    const t = theme(), rows = this.rows(), row = this.current(rows), now = Date.now();
    const counts = tabCounts(this.entries, this.trashed ?? [], this.repo?.key ?? null);
    const segment = (tab, label, n) => div().id(`tab-${tab}`).h(24).px(10).flex().items_center().gap(6).rounded(4).text_size(12).cursor_pointer()
      .bg(this.tab === tab ? t.background : t.raised).text_color(this.tab === tab ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => this.setTab(tab, cx)).child(label).when(n > 0, (el) => el.child(div().text_color(t.dim).child(String(n))));
    const header = (h) => h.folded || h.key === "older"
      ? h_flex().id(`group-${h.key}`).h(ROW).flex_none().px(8).gap(6).items_center().rounded(5).cursor_pointer().text_size(12).text_color(t.muted).hover((st) => st.bg(t.hover))
        .child(h.folded ? "\u25B8" : "\u25BE").child(`${h.label} \u00B7 ${h.count}`)
      : div().h(24).flex_none().px(8).flex().items_end().pb(4).text_size(11).text_color(t.muted).child(h.label);
    const marks = (r) => div().w(10).h(10).flex_none().flex().items_center().justify_center().rounded_full()
      .when(r.name === this.openNow, (el) => el.border(1).border_color(t.muted))
      .when(this.tab !== "trash" && unseen(r), (el) => el.tooltip("Changed by an agent since you last viewed").child(div().w(6).h(6).rounded_full().bg(t.working)));
    const drawingRow = (r, found) => { // found: the words it was found by, under the title
      const on = r.name === row?.name;
      const title = div().flex_1().min_w(0).truncate().text_size(13).text_color(this.tab === "trash" ? t.muted : t.foreground).child(`${r.pinned ? "\u2605 " : ""}${r.title}`);
      return h_flex().id(`row-${r.name}`).h(found ? 44 : ROW).flex_none().px(8).gap(8).items_center().rounded(5).cursor_pointer()
        .when(on, (el) => el.bg(t.hover)).hover((st) => st.bg(t.hover))
        .child(marks(r))
        .child(found ? v_flex().flex_1().min_w(0).gap(2).child(title).child(div().truncate().text_size(11.5).text_color(t.dim).child(found)) : title)
        .when(r.repos.length > 0 && this.tab !== "repo", (el) => el.child(div().max_w(96).truncate().text_size(12).text_color(t.dim).child(repoName(r.repos[0].key))))
        .child(div().w(28).flex_none().text_right().text_size(12).text_color(t.dim).child(this.tab === "trash" ? `${r.daysLeft}d` : ago(when(r), now)));
    };
    const empty = this.error ?? (this.query.value().trim() ? "Nothing matches." : this.tab === "trash" ? "The trash is empty. Trashed drawings wait here for 30 days."
      : this.tab === "pinned" ? `Nothing pinned yet: ${glyphs("cmd-s", window()?.platform)} pins the selected drawing.` : this.tab === "unfiled" ? "Every drawing is filed under a repo."
      : this.tab === "repo" ? `No drawings filed under this repo yet: ${glyphs("cmd-k", window()?.platform)} files the selected one.` : "No drawings yet. Ask an agent to draw something, or start one with + New drawing.");
    // A window is dragged by any press its mod doesn't stop (herdr.d.ts OverlaySpec.kind): only the title row drags it;
    // a press on a button, the search, the tabs, the list or the pane stays theirs (the Esc button's click got lost).
    const hold = (_e, cx) => cx.stop_propagation();
    return v_flex().id("excalidraw-library").size_full().p(24).gap(14).bg(t.popover).text_color(t.foreground)
      .track_focus(this.focus).on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().items_center().justify_between()
        .child(h_flex().gap(8).items_end().child(div().text_size(18).font_weight(600).child("Drawings")).child(div().text_size(13).text_color(t.dim).child(String(this.entries.length))))
        .child(h_flex().gap(8).on_mouse_down("left", hold)
          .child(div().id("new").h(28).px(10).flex().items_center().rounded(6).border(1).border_color(t.input).bg(t.raised).text_size(12).cursor_pointer()
            .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.newDrawing(cx)).child("+ New drawing"))
          .child(div().id("folder").h(28).px(10).flex().items_center().rounded(6).text_size(12).text_color(t.muted).cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.chooseFolder()).child("Choose folder\u2026"))
          .child(div().id("esc").h(28).px(8).flex().items_center().rounded(6).text_size(12).text_color(t.muted).cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => this.close()).child("Esc"))))
      .child(div().relative().on_mouse_down("left", hold).child(Input.new(this.query).h(36).px(12).rounded(8).border(1).border_color(t.input).bg(t.surface).text_size(13))
        .when(!this.query.value(), (el) => el.child(div().absolute().left(13).top(0).h(36).flex().items_center().text_size(13).text_color(t.dim)
          .child(`Search all ${this.entries.length} drawings\u2026`))))
      .child(h_flex().p(2).gap(2).rounded(6).border(1).border_color(t.input).bg(t.raised).self_start().on_mouse_down("left", hold)
        .child(segment("all", "All", counts.all))
        .when(!!this.repo, (el) => el.child(segment("repo", "This repo", counts.repo)))
        .child(segment("unfiled", "Unfiled", counts.unfiled)).child(segment("pinned", "Pinned", counts.pinned)).child(segment("trash", "Trash", counts.trash)))
      .child(h_flex().flex_1().min_h(0).gap(16).items_start().on_mouse_down("left", hold)
        .child(!rows.length ? div().w(LIST_W).flex_none().py(24).px(8).text_size(13).text_color(t.dim).child(empty)
          : div().relative().w(LIST_W).flex_none().h_full()
            .child(v_virtual_list("library-list", rows.length, rows.map(rowSize), (i) => rowKey(rows[i]),
              ({ start, end }) => rows.slice(start, end).map((r) => (r.kind === "header" ? header(r) : drawingRow(r.entry, r.found)))).size_full().track_scroll(this.scroll)
              .on_item_click((key, cx) => this.clickRow(key, cx))) // rows can't take their own clicks in a virtual list
            .child(Scrollbar.vertical("library-list").absolute().inset_0()))
        .child(row ? (this.tab === "trash" ? trashPane(this, t, row, now) : drawingPane(this, t, row, now, this.realPreview(row, cx))) : div().flex_1()))
      .child(div().text_size(12).text_color(t.dim).truncate().child(this.tab === "trash"
        ? `\u2191/\u2193 select \u00B7 \u21B5 restore \u00B7 ${glyphs("cmd-backspace", window()?.platform)} delete forever (press twice)`
        : `\u2191/\u2193 select \u00B7 \u21B5 open \u00B7 ${glyphs("cmd-s", window()?.platform)} pin \u00B7 ${glyphs("cmd-r", window()?.platform)} rename \u00B7 ${glyphs("cmd-k", window()?.platform)} file under \u00B7 ${glyphs("alt-cmd-e", window()?.platform)} export \u00B7 ${glyphs("cmd-backspace", window()?.platform)} trash`));
  }

  // Every repo a drawing could go in: the ones drawings name and this one (knownRepos), then the spaces' others.
  repos() {
    const known = knownRepos(this.entries, this.repo);
    return [...known, ...(this.spaceRepos ?? []).filter((r, i, all) => !known.some((k) => k.key === r.key) && all.findIndex((o) => o.key === r.key) === i)];
  }

}
