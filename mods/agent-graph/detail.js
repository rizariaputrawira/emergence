// A sub-agent's details: the dialog a sub-agent card opens (agent-graph's own mod, props { detail, owner, ownerName,
// name, sub, panel }), so you can see what it did without going to its agent's terminal. Three tabs:
//   Overview: four stat tiles (calls, time, tokens, cost), the mix of work it did, its task, its result;
//   Steps: every tool call on a timeline (runs of one kind folded, failures never), one opened with Space for its
//          input and the start of its output (read then, never kept);
//   Files: what it edited (uncommitted marked) and what it read, beside the selected one as it is now (read when
//          picked, never kept): code in Herdr's code view (highlighted, line numbers), Markdown rendered.
// ←/→ switch tabs, ↑/↓ move, Space opens, f goes to the next failed step, ↵ goes to its agent (the one filled button), Esc closes. subagents.py reads
// the transcript when this opens and every 5 s while the sub-agent runs; nothing is cached.

import { div, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextView, Editor } from "gpui-base";
import { run, exec, props, theme, setShared, home } from "herdr";
import { execHome } from "./exec-path.js";
import { subState, groupSteps, toolMix, stepStatus, RUN_BREATH, nextFailed, stepTarget, groupTarget, offset, took, tokens, costLabel, costNote, own, modelName, foldMarkdown, filePreview, historyHint } from "./lib.js";
import { codeView } from "./code-view.js";
import { readImage, dropPictures, pictureSize, imageFacts, BACKDROP } from "./file-image.js";
import { windowSize } from "./window-fit.js";
import { holdKeyboard, DIALOG, dialogButton } from "./dialog.js";
import { detail as readDetail, step as readStep } from "./subagents.js";

const TABS = ["overview", "steps", "files"];
const FOLD = { task: 1200, result: 1600 }; // characters shown (whole lines, fences closed: lib foldMarkdown) until Space shows the rest
const LIVE_MS = 5000;
const FILE = { lines: 5000, chars: 1000000 }; // an opened file's start
const PICTURES = "data/agent-graph/pictures"; // where its pictures are copied for Herdr to draw (file-image.js)
const WORD = { read: "Read", edit: "Edit", run: "Run", search: "Search", web: "Web", agent: "Sub-agent", other: "Other" };
const alpha = (c, a) => c.slice(0, 7) + Math.round(a * 255).toString(16).padStart(2, "0");
const clock = (at) => { const x = new Date(at); return `${x.getHours()}:${String(x.getMinutes()).padStart(2, "0")}`; };
const dur = (ms) => (ms == null ? "" : ms < 1000 ? `${ms}ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : took(ms));

export class Detail {
  constructor(cx) {
    const p = props() ?? {};
    this.d = p.sub ? { ...p.sub, title: p.name, steps: [], read: [] } : null; // the card's facts while the transcript loads
    this.err = null;
    this.loading = true;
    this.tab = TABS.includes(p.tab) ? p.tab : "overview"; // the tab it opens on
    this.sel = { overview: "task", steps: null, files: null }; // per tab, by id (a refresh keeps it)
    this.open = new Set(); // ids shown whole: task, result, a step group, a step
    this.stepInfo = {}; // call -> { input, output, ok } | "loading" | { error }
    this.file = null; // the opened file: { id, info: "loading" | { error, image? } | { text, more, code?: EditorState } | { image } }
    this.copies = []; // pictures this window copied for Herdr to draw (file-image.js): deleted when another file opens, or it closes
    this.followed = true; // Steps follows the newest call while it runs, until you move
    this.scroll = { overview: ScrollHandle.new(), steps: ScrollHandle.new(), files: ScrollHandle.new() };
    this.cur = null; // the selected row as this draw found it (render): selected() walks the whole list, so never per row
    this.kids = {}; // tab -> the id of each child of its scroll list, in order (null: not a row), for scroll_to_item
    this.h = cx.focus_handle();
    this.dialog = holdKeyboard(cx, () => this.h.focus()); // the keyboard goes back where it was when this closes
    cx.spawn(async (cx) => {
      await cx.sleep(16); // host calls made before a copy's first frame never resolve
      let misses = 0; // refreshes that failed in a row (its agent gone): three end the live loop
      for (;;) {
        const out = await readDetail(p.detail);
        if (this.closed) return;
        if (out?.detail) { this.d = out.detail; this.err = null; this.got = true; misses = 0; this.follow = true; }
        else if (!this.got) this.err = out?.error ?? { code: "failed", message: "Couldn't read it." }; // a later miss keeps what it showed
        else misses++;
        this.loading = false;
        this.openFile(cx);
        cx.notify();
        if (this.err || !this.d?.running || misses >= 3) return;
        await cx.sleep(LIVE_MS);
        if (this.closed) return;
      }
    });
  }

  // Herdr's close hook, forwarded by AgentGraph (this copy isn't the View).
  async close() {
    this.closed = true;
    this.file?.info?.code?.release();
    await this.dropCopies();
    this.dialog.closed();
  }

  // From the side panel, the panel comes along to the agent's space (tabs-plus: shared "panel.carry"), as focusAgent.
  goToAgent() {
    if (String(props().owner ?? "").startsWith("ended:")) return; // its agent has ended: no terminal to go to
    if (props().panel) setShared("panel.carry", { id: "graph", at: Date.now() });
    run("agent.focus", { terminal: props().owner });
    this.dialog.dismiss(true); // went: the agent's terminal has the keyboard, so the panel under this doesn't take it back
  }

  // ---- What ↑/↓ walk in each tab, by id ----

  rows() { return groupSteps(this.d?.steps ?? []); }

  items(tab = this.tab) {
    const d = this.d ?? {};
    if (tab === "overview") return ["task", "result"];
    if (tab === "files") return [...(d.edited ?? []).map((e) => `e:${e.path}`), ...(d.read ?? []).map((r) => `r:${r.path}`)];
    return this.rows().flatMap((r) => (r.group && this.open.has(r.id) ? [r.id, ...r.steps.map((s) => s.call)] : [r.group ? r.id : r.call]));
  }

  selected() {
    const list = this.items();
    if (this.tab === "steps" && this.followed && this.d?.running) return list[list.length - 1] ?? null;
    const sel = this.sel[this.tab];
    if (list.includes(sel)) return sel;
    const g = this.tab === "steps" && this.rows().find((r) => r.group && r.steps.some((x) => x.call === sel)); // a run grew around it
    return g ? g.id : list[0] ?? null;
  }

  toggle(id, cx) {
    if (!id) return;
    if (this.tab === "files") return this.openFile(cx, id, true); // again: it may have changed
    const was = this.open.has(id);
    this.open = was ? new Set([...this.open].filter((x) => x !== id)) : new Set([...this.open, id]);
    const call = !was && this.tab === "steps" && !id.startsWith("g:") ? id : null;
    const info = call && this.stepInfo[call];
    if (call && (!info || info.error || (info !== "loading" && info.output == null))) this.loadStep(call, cx); // again while it ran
  }

  // Files shows the selected file beside the list, as PR review's tree and diff: one picked by ↑/↓, a click or a tab
  // switch opens at once; `again` (Space, a click) reads it again. id: e:|r:<absolute path>. head, not readTextFile:
  // that reads past 1 MiB as empty.
  openFile(cx, id = this.tab === "files" && this.selected(), again = false) {
    if (!id || (!again && this.file?.id === id)) return;
    this.file?.info?.code?.release();
    const file = (this.file = { id, info: "loading" });
    cx.spawn(async (cx) => {
      const path = id.slice(2);
      await this.dropCopies();
      const pic = await readImage(path, exec, execHome(), PICTURES); // a picture: drawn, not read as text (null: not one)
      if (pic?.image?.copy) this.copies.push(pic.image.copy);
      if (this.closed) return this.dropCopies();
      if (this.file !== file) return; // another file opened meanwhile: its copy goes with the next open or the window
      if (pic) { this.file = { ...file, info: pic }; cx.notify(); return; }
      const r = await exec("head", ["-n", String(FILE.lines + 1), "--", path], { timeout: 5000 }).catch((e) => ({ code: 1, stderr: String(e) }));
      if (this.closed || this.file !== file) return; // closed, or another file opened meanwhile
      const why = (r.stderr || "").trim().split("\n").pop().replace(/^head: /, "").replace(`${path}: `, "");
      const got = r.code ? { error: `Couldn't read it: ${why || "head failed"}` } : filePreview(r.stdout ?? "", FILE.lines, FILE.chars);
      this.file = { ...file, info: got.error || !got.text || /\.(md|markdown|mdx)$/i.test(path) ? got : { ...got, code: codeView(got.text, path) } };
      cx.notify();
    });
  }

  // Deletes the pictures this window copied: only its own (the panel's or another window's may be showing).
  async dropCopies() {
    const gone = this.copies;
    this.copies = [];
    await dropPictures(exec, gone);
  }

  loadStep(call, cx) {
    this.stepInfo = { ...this.stepInfo, [call]: "loading" };
    cx.spawn(async (cx) => {
      const out = await readStep(props().detail, call);
      if (this.closed) return;
      this.stepInfo = { ...this.stepInfo, [call]: out?.step ?? { error: out?.error?.message ?? "Couldn't read it." } };
      cx.notify();
    });
  }

  key(e, cx) {
    const list = this.items(), at = list.indexOf(this.selected());
    if (e.key === "escape") this.dialog.dismiss();
    else if (e.key === "enter") this.goToAgent();
    else if (e.key === "left" || e.key === "right") this.tab = TABS[(TABS.indexOf(this.tab) + (e.key === "left" ? TABS.length - 1 : 1)) % TABS.length];
    else if ((e.key === "down" || e.key === "up") && list.length) {
      this.sel = { ...this.sel, [this.tab]: list[Math.max(0, Math.min(list.length - 1, at + (e.key === "down" ? 1 : -1)))] };
      if (this.tab === "steps") this.followed = false;
    } else if (e.key === "space" || e.key_char === " ") this.toggle(this.selected(), cx);
    else if (e.key === "f" && !e.modifiers?.platform && !e.modifiers?.control) this.nextFailure();
    else return;
    this.openFile(cx);
    this.scrollTo(this.selected());
    cx.stop_propagation();
    cx.notify();
  }

  // f: the Steps tab, on the next failed step after the selected one (round to the first).
  nextFailure() {
    const failed = new Set((this.d?.steps ?? []).filter((s) => s.ok === false).map((s) => s.call));
    if (!failed.size) return;
    const was = this.tab === "steps" ? this.selected() : this.sel.steps;
    this.tab = "steps";
    this.sel = { ...this.sel, steps: nextFailed(this.items(), failed, was) };
    this.followed = false;
  }

  scrollTo(id) {
    const i = (this.kids[this.tab] ?? []).indexOf(id);
    if (i >= 0) this.scroll[this.tab].scroll_to_item(i);
  }

  // ---- Drawing ----

  kindColor(t, kind) {
    // Not the "Working" amber for shell commands, the commonest kind: every finished one looked still running.
    return { read: t.ansi4, edit: t.accent, run: t.muted, search: t.ansi5, web: t.ansi6, agent: t.done }[kind] ?? t.dim;
  }

  card(t, id, child) {
    const on = id && this.cur === id;
    return v_flex().id(`dt-${id ?? "card"}`).px(12).py(10).rounded(8).bg(t.surface).border_1().border_color(on ? t.input : t.border)
      .when(Boolean(id), (el) => el.cursor_pointer().on_click((_e, cx) => { this.sel = { ...this.sel, [this.tab]: id }; this.toggle(id, cx); cx.notify(); }))
      .child(child);
  }

  label(t, text, extra) {
    return h_flex().gap(8).items_center().child(div().text_size(11.5).font_medium().text_color(t.dim).child(text))
      .when(Boolean(extra), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(extra)));
  }

  // Markdown, Herdr's own (TextView: selectable), folded to its first whole lines within `fold` characters until opened
  // (lib foldMarkdown: a cut never leaves a code fence open).
  text(t, id, body, fold, empty) {
    if (!body) return div().text_color(t.dim).child(empty);
    const whole = this.open.has(id), all = foldMarkdown(body, Infinity), part = foldMarkdown(body, fold), shown = whole ? all : part;
    return v_flex().gap(4)
      .child(h_flex().justify_end().child(div().id(`dt-copy-${id}`).role("button").accessibility_label("Copy").px(6).py(2).rounded(4).text_size(11).text_color(t.dim)
        .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.write_to_clipboard(body); this.copiedId = id; cx.notify(); cx.timer.after(1200, (cx2) => { if (this.copiedId === id) { this.copiedId = null; cx2.notify(); } }); })
        .child(this.copiedId === id ? "Copied" : "Copy")))
      .child(TextView.markdown(`md-${id}-${whole ? "all" : part.more}`, shown.text).selectable(true).scrollable(false)
        .w_full().text_size(13).text_color(t.foreground))
      .when(part.more > 0, (el) => el.child(div().pt(6).text_size(12).text_color(t.muted).cursor_pointer()
        .child(whole ? "Show less (space)" : `${part.more} more lines (space)`)));
  }

  tile(t, name, value, sub, tone) {
    return v_flex().flex_1().min_w(0).gap(2).px(12).py(10).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .child(div().text_size(11).text_color(t.dim).child(name))
      .child(div().truncate().text_size(18).font_semibold().text_color(t.foreground).child(value))
      .child(div().truncate().text_size(11).text_color(tone ?? t.dim).child(sub || " "));
  }

  overview(t, d) {
    const steps = d.steps ?? [], failed = steps.filter((s) => s.ok === false).length, m = own(d), mix = toolMix(steps);
    const span = d.startedAt != null ? (d.running ? Date.now() : d.endedAt ?? Date.now()) - d.startedAt : null;
    const tiles = h_flex().gap(8)
      .child(this.tile(t, "Tool calls", String(steps.length || m.tools), failed ? `${failed} failed` : steps.length ? "none failed" : "", failed ? t.blocked : null))
      .child(this.tile(t, d.running ? "Running for" : "Ran for", span != null ? took(span) : "–", d.startedAt ? `started ${clock(d.startedAt)}` : ""))
      .child(this.tile(t, "Tokens", m.tokens ? tokens(m.tokens) : "–", modelName(d.model) ?? ""))
      .child(this.tile(t, "Cost", costLabel(m) || "–", costNote(m, d)));
    const bar = !mix.length ? null : v_flex().gap(8)
      .child(h_flex().h(6).w_full().rounded(3).overflow_hidden().gap(2)
        .children(mix.map((x) => div().h_full().flex_grow(x.n).flex_basis(0).min_w(4).bg(this.kindColor(t, x.kind)))))
      .child(h_flex().gap(14).flex_wrap().children(mix.map((x) => h_flex().gap(6).items_center().text_size(12).text_color(t.muted)
        .child(div().size(6).rounded(3).bg(this.kindColor(t, x.kind))).child(`${WORD[x.kind]} ${x.n}`))));
    return v_flex().gap(18)
      .child(tiles)
      .when(Boolean(bar), (el) => el.child(v_flex().gap(6).child(this.label(t, "What it did")).child(bar)))
      .child(v_flex().gap(6).child(this.label(t, "Task")).child(this.card(t, "task", this.loading ? div().text_color(t.dim).child("Reading its transcript…")
        : this.text(t, "task", d.task, FOLD.task, "No task recorded."))))
      .child(v_flex().gap(6).child(this.label(t, "Result")).child(this.card(t, "result", this.loading ? div().text_color(t.dim).child("…")
        : this.text(t, "result", d.result, FOLD.result, d.running ? "Still working." : "It ended without a report."))));
  }

  // A step's dot: done, in its tool's colour; running, the "Working" amber, a size up and breathing; stopped (its agent
  // ended before an answer), a still ring in its tool's colour; failed, a red ✕.
  stepDot(t, kind, status) {
    if (status === "failed") return div().size(9).flex().items_center().justify_center().text_size(10).text_color(t.blocked).child("✕");
    if (status === "running") return div().size(9).rounded(5).bg(t.working).loop("opacity", RUN_BREATH);
    if (status === "stopped") return div().size(7).rounded(4).border_1().border_color(this.kindColor(t, kind));
    return div().size(7).rounded(4).bg(this.kindColor(t, kind));
  }

  // One timeline row: offset, its dot, what it did, on what, then how long, or running / stopped, or failed and how long.
  stepRow(t, s, depth, d) {
    const id = s.group ? s.id : s.call, on = this.cur === id, open = this.open.has(id), kind = s.kind, status = stepStatus(s, d.running);
    const bare = !s.group && s.bare && s.target; // a command with no words of its own: its program says it
    const what = s.group ? `${WORD[kind]} · ${s.steps.length} calls` : bare ? s.target : s.label;
    const target = s.group ? groupTarget(s.steps) : bare ? "" : stepTarget(s);
    const row = h_flex().id(`st-${id}`).h(28).flex_none().px(8).gap(10).items_center().rounded(4).cursor_pointer()
      .when(on, (el) => el.bg(t.hover)).hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { this.sel = { ...this.sel, steps: id }; this.followed = false; this.toggle(id, cx); cx.notify(); })
      .child(div().w(52).flex_none().text_size(11.5).text_color(t.dim).child(d.startedAt != null ? offset(s.at - d.startedAt) : ""))
      .child(div().pl(depth * 16).flex_none().child(div().w(9).flex().justify_center().child(this.stepDot(t, kind, status))))
      .child(div().flex_shrink(1).min_w(0).truncate().text_color(t.foreground).child(what))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(target ?? ""))
      .child(status === "failed" ? h_flex().flex_none().gap(8).items_center() // the tag, and still how long it took
          .child(div().px(6).py(1).rounded(4).bg(alpha(t.blocked, 0.15)).text_size(11).text_color(t.blocked).child("failed"))
          .child(div().text_size(11).text_color(t.dim).child(dur(s.ms)))
        : status === "running" ? div().flex_none().text_size(11).text_color(t.working).child("running")
        : div().flex_none().text_size(11).text_color(t.dim).child(status === "stopped" ? "stopped" : dur(s.ms)))
      .when(s.group, (el) => el.child(div().flex_none().w(10).text_size(11).text_color(t.dim).child(open ? "▾" : "▸")));
    const info = !s.group && open ? this.stepInfo[s.call] : null;
    return [row, ...(info ? [this.stepOpen(t, s, info)] : [])];
  }

  stepOpen(t, s, info) {
    // A fenced block in Herdr's markdown view: its code font, selectable (a longer fence than any in the text).
    const box = (title, body) => v_flex().gap(4).child(div().text_size(11).text_color(t.dim).child(title))
      .child(TextView.markdown(`so-${s.call}-${title}`, `${"`".repeat(6)}\n${body ?? ""}\n${"`".repeat(6)}`).selectable(true).scrollable(false)
        .w_full().text_size(12).text_color(t.foreground));
    return v_flex().id(`so-${s.call}`).flex_none().ml(62).mr(8).mb(6).gap(8)
      .child(info === "loading" ? div().text_size(12).text_color(t.dim).child("Reading…")
        : info.error ? div().text_size(12).text_color(t.muted).child(info.error)
        : v_flex().gap(8).when(Boolean(info.input), (el) => el.child(box(s.kind === "run" ? "Command" : "Input", info.input)))
          .child(info.output == null ? div().text_size(12).text_color(t.dim).child("No output yet.") : box(info.ok === false ? "Output · failed" : "Output", info.output)));
  }

  steps(t, d) {
    const rows = this.rows();
    if (!rows.length) return div().text_color(t.dim).child(this.loading ? "Reading its transcript…" : "No tool calls.");
    const kids = [], keys = [];
    const add = (s, depth) => this.stepRow(t, s, depth, d).forEach((el, i) => { kids.push(el); keys.push(i ? null : s.group ? s.id : s.call); });
    for (const r of rows) { add(r, 0); if (r.group && this.open.has(r.id)) r.steps.forEach((x) => add(x, 1)); }
    this.kids.steps = keys;
    if (this.follow && this.followed && d.running) { this.follow = false; this.scroll.steps.scroll_to_item(keys.length - 1); } // the newest call in view
    return v_flex().id("dt-steps").flex_1().min_h(0).p(4).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .overflow_y_scrollbar().track_scroll(this.scroll.steps).children(kids);
  }

  fileRow(t, id, p, dirty, dim) {
    const cut = p.lastIndexOf("/"), dir = stepTarget({ kind: "read", target: p }); // its last two folders; the whole path on hover
    return h_flex().id(`df-${id}`).h(28).flex_none().px(8).gap(8).items_center().rounded(4).cursor_pointer().tooltip(dirty ? `${p} · uncommitted` : p)
      .when(this.cur === id, (el) => el.bg(t.hover)).hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { this.sel = { ...this.sel, files: id }; this.toggle(id, cx); cx.notify(); })
      .child(div().size(6).flex_none().rounded(3).when(dirty, (el) => el.bg(t.accent)))
      .child(div().flex_shrink(1).min_w(0).truncate().text_color(dim ? t.muted : t.foreground).child(p.slice(cut + 1)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(dir)); // the accent dot: uncommitted (on hover)
  }

  // The selected file: a bar (name, folders), then Herdr's code view or rendered Markdown.
  fileView(t) {
    if (!this.file) return v_flex().flex_1();
    const { id, info } = this.file, p = id.slice(2);
    const note = (text, c = t.dim) => v_flex().flex_1().items_center().justify_center().text_size(12).text_color(c).child(text);
    const pic = info?.image;
    const body = info === "loading" ? note("Reading…") : info.error ? note(info.error, t.muted) : pic ? this.picture(t, id, pic)
      : !info.text ? note("Empty.")
      : info.code ? Editor.new(info.code).flex_1().min_h(0)
      : v_flex().id("dt-file-md").flex_1().min_h(0).px(16).py(12).overflow_y_scrollbar()
        .child(TextView.markdown(`fv-${id}-${info.text.length}`, info.text).raw_html(false).selectable(true).scrollable(false).w_full().text_size(13).text_color(t.foreground));
    return v_flex().id("dt-file").flex_1().min_w(0).min_h(0).rounded(8).bg(t.surface).border_1().border_color(t.border).overflow_hidden()
      .child(h_flex().h(34).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().max_w(320).truncate().text_color(t.foreground).child(p.slice(p.lastIndexOf("/") + 1)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(stepTarget({ kind: "read", target: p }) ?? ""))
        .when(Boolean(info.more), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`its first ${FILE.lines} lines`)))
        .when(Boolean(pic), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(imageFacts(pic)))))
      .child(body);
  }

  // A picture, fitted to the file pane (the window's width less the list; its height less the rest), on a light backdrop
  // (file-image.js pictureSize: a raster one never enlarged).
  picture(t, id, pic) {
    const win = windowSize(), w = Math.max(680, Math.min(1000, Math.round(win.width * 0.9))); // main.js opens it this wide
    const fit = pictureSize(pic, Math.max(120, w - 2 * DIALOG.pad - 260 - 8 - 32), Math.max(120, win.height * 0.9 - 260));
    return v_flex().id(`dt-pic-${id}`).flex_1().min_h(0).items_center().justify_center().p(16).overflow_y_scrollbar()
      .child(div().w(fit.width).h(fit.height).flex_none().rounded(4).overflow_hidden().bg(BACKDROP).child(image(pic.src).w(fit.width).h(fit.height)));
  }

  files(t, d) {
    const edited = d.edited ?? [], read = d.read ?? [];
    if (!edited.length && !read.length) return div().text_color(t.dim).child(this.loading ? "Reading its transcript…" : "It touched no files.");
    // One scrolling card, its rows its children (scroll_to_item counts them), each list headed inside it.
    const head = (title, n, first) => h_flex().h(28).flex_none().px(8).items_center().when(!first, (el) => el.mt(8)).child(this.label(t, title, String(n)));
    const rows = [...(edited.length ? [[null, head("Edited", edited.length, true)]] : []),
      ...edited.map((e) => [`e:${e.path}`, this.fileRow(t, `e:${e.path}`, e.rel ?? e.path.replace(home(), "~"), e.dirty, false)]),
      ...(read.length ? [[null, head("Read", read.length, !edited.length)]] : []),
      ...read.map((r) => [`r:${r.path}`, this.fileRow(t, `r:${r.path}`, r.rel ?? r.path, false, true)])];
    this.kids.files = rows.map(([k]) => k);
    return h_flex().flex_1().min_h(0).gap(8).items_stretch()
      .child(v_flex().id("dt-files").w(260).flex_none().p(4).rounded(8).bg(t.surface).border_1().border_color(t.border)
        .overflow_y_scrollbar().track_scroll(this.scroll.files).children(rows.map(([, el]) => el)))
      .child(this.fileView(t));
  }

  tabs(t, d) {
    const n = { steps: d.steps?.length || null, files: (d.edited?.length ?? 0) + (d.read?.length ?? 0) || null }, failed = this.failures(d);
    return h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.raised).border_1().border_color(t.input).self_start()
      .children(TABS.map((k) => h_flex().id(`dt-tab-${k}`).h(26).px(12).gap(6).items_center().rounded(6).text_size(12.5).cursor_pointer()
        .map((el) => (k === this.tab ? el.bg(t.background).text_color(t.foreground) : el.text_color(t.muted)))
        .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.tab = k; this.openFile(cx); cx.notify(); })
        .child(k[0].toUpperCase() + k.slice(1)).when(n[k] != null, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(n[k]))))
        .when(k === "steps" && failed > 0, (el) => el.child(div().text_size(11).text_color(t.blocked).child(`${failed} failed`)))));
  }

  failures(d) { return (d.steps ?? []).filter((s) => s.ok === false).length; }

  render() {
    const t = theme(), d = this.d ?? {}, now = Date.now(), p = props() ?? {};
    this.cur = this.selected();
    const facts = [d.type, p.ownerName && `from ${p.ownerName}`, d.worktree && `in ${d.worktree.split("/").pop()}`].filter(Boolean).join(" · ");
    const state = d.running && d.steps?.length ? `Working · ${d.steps[d.steps.length - 1].label}` : subState({ running: d.running, updatedAt: d.endedAt ?? now }, now);
    const body = this.err
      ? v_flex().flex_1().min_h(0).gap(6).child(div().text_color(t.muted).child(this.err.message))
        .when(historyHint(this.err), (el) => el.child(div().text_size(12).text_color(t.dim).child("History is kept a week at most (Emergence settings: Sub-agent history); past that, a sub-agent drops out.")))
      : this.tab === "overview" ? v_flex().id("dt-overview").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll.overview).child(this.overview(t, d))
      : this.tab === "steps" ? this.steps(t, d) : this.files(t, d);
    const button = String(p.owner ?? "").startsWith("ended:") ? div().text_size(12).text_color(t.dim).child("Its agent has ended")
      : dialogButton(t, "dt-go", "Go to agent", true, false, () => this.goToAgent());
    return v_flex().id("ag-detail").track_focus(this.h).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(DIALOG.pad).gap(DIALOG.gap).rounded(DIALOG.radius).bg(t.popover).text_size(13)
      .child(v_flex().flex_none().gap(4)
        .child(h_flex().h(DIALOG.title).items_center().gap(12)
          .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child(d.title ?? "Sub-agent"))
          .child(h_flex().flex_none().max_w(260).gap(6).items_center().text_size(12).text_color(d.running ? t.working : t.muted)
            .child(div().size(6).flex_none().rounded(3).bg(d.running ? t.working : t.dim)).child(div().truncate().child(state)))
          .child(this.dialog.escChip(t)))
        .when(Boolean(facts), (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(facts))))
      .child(this.tabs(t, d))
      .child(body)
      .child(h_flex().flex_none().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(`←/→ tabs · ↑/↓ move · space opens${this.failures(d) ? " · f next failure" : ""}`))
        .child(button));
  }
}
