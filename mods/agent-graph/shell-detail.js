// One background shell's window: what a shell card opens (agent-graph's own mod, props { shell, owner, ownerName, name,
// info, panel }; info: the scan's facts, shown while it reads). Its whole command and the end of its output, as code,
// read by subagents.py --shell when it opens and every 5 s while it's open (the output grows); nothing is kept.
// ↵ goes to its agent (which can stop it), Esc closes.

import { div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextView } from "gpui-base";
import { run, props, theme, setShared } from "herdr";
import { ago, shellOutputHead } from "./lib.js";
import { holdKeyboard, DIALOG, dialogButton } from "./dialog.js";
import { shell as readShell } from "./subagents.js";

const LIVE_MS = 5000;
// A code block whose fence is longer than any run of backticks in the text, so the text can't close it (a shell's
// output is anyone's: a page it fetched, a file it printed).
const code = (text) => { const f = "`".repeat(Math.max(6, ...(text.match(/`+/g) ?? []).map((r) => r.length + 1))); return `${f}\n${text}\n${f}`; };

export class ShellDetail {
  constructor(cx) {
    const p = props() ?? {};
    this.info = p.info ?? {};
    this.d = null; // subagents.py's answer: { command, by, output, more, bytes, outputAt } (a refresh's has no command, by)
    this.err = null; // the first read failed: nothing to show
    this.ended = null; // it ended, or stopped updating, after it showed something: that stays, with this note
    this.scroll = ScrollHandle.new();
    this.h = cx.focus_handle();
    this.dialog = holdKeyboard(cx, () => this.h.focus()); // the keyboard goes back where it was when this closes
    cx.spawn(async (cx) => {
      await cx.sleep(16); // host calls made before a copy's first frame never resolve
      let misses = 0; // refreshes that failed in a row: three end the live loop
      for (;;) {
        const out = await readShell(this.d ? { ...p.shell, command: false } : p.shell); // its command once: it never changes
        if (this.closed) return;
        const wrote = out?.shell && out.shell.bytes !== this.d?.bytes;
        if (out?.shell) { this.d = { ...this.d, ...out.shell }; misses = 0; }
        else if (!this.d) this.err = out?.error ?? { code: "failed", message: "Couldn't read it." };
        else if (out?.error?.code === "gone") this.ended = `${out.error.message} What it wrote is below.`;
        else if (++misses >= 3) this.ended = `Stopped updating: ${out?.error?.message ?? "Couldn't read it."}`;
        cx.notify();
        if (wrote && this.follow !== false) this.scroll.scroll_to_item(1); // to its newest lines, only when following & there are new ones
        if (this.err || this.ended) return;
        await cx.sleep(LIVE_MS);
        if (this.closed) return;
      }
    });
  }

  // Herdr's close hook, forwarded by AgentGraph (this copy isn't the View).
  async close() {
    this.closed = true;
    this.dialog.closed();
  }

  goToAgent() {
    if (props().panel) setShared("panel.carry", { id: "graph", at: Date.now() });
    run("agent.focus", { terminal: props().owner });
    this.dialog.dismiss(true); // went: the agent's terminal has the keyboard
  }

  key(e, cx) {
    if (e.key === "escape") this.dialog.dismiss();
    else if (e.key === "enter") this.goToAgent();
    else return;
    cx.stop_propagation();
  }

  // Its command: whole, selectable, or why it isn't there.
  command(t) {
    const c = this.d ? this.d.command : undefined;
    return v_flex().flex_none().gap(6)
      .child(h_flex().items_center().justify_between()
        .child(div().text_size(12).font_medium().text_color(t.muted).child("Command"))
        .when(Boolean(c), (el) => el.child(div().id("sh-copy-cmd").role("button").accessibility_label("Copy command").px(6).py(2).rounded(4).text_size(11).text_color(t.dim)
          .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.write_to_clipboard(c); this.copied = "cmd"; cx.notify(); cx.timer.after(1200, (cx2) => { if (this.copied === "cmd") { this.copied = null; cx2.notify(); } }); })
          .child(this.copied === "cmd" ? "Copied" : "Copy"))))
      .child(c ? TextView.markdown(`sh-cmd-${c.length}`, code(c)).selectable(true).scrollable(false).w_full().text_size(13)
        : div().text_size(12).text_color(t.dim).child(c === null ? "Its command isn't in a transcript Emergence can read." : "Reading…"));
  }

  // The end of its output, scrolled to its newest line.
  output(t, now) {
    const d = this.d;
    const head = shellOutputHead(d, now);
    const following = this.follow !== false;
    return v_flex().flex_1().min_h(0).gap(6)
      .child(h_flex().flex_none().items_center().justify_between()
        .child(div().text_size(12).font_medium().text_color(t.muted).child(head))
        .when(Boolean(d?.output), (el) => el.child(h_flex().gap(6).items_center()
          .child(div().id("sh-follow").role("button").accessibility_label("Auto-scroll").px(6).py(2).rounded(4).text_size(11)
            .text_color(following ? t.accent : t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.follow = !following; if (this.follow) this.scroll.scroll_to_item(1); cx.notify(); })
            .child(following ? "Following" : "Paused"))
          .child(div().id("sh-copy-out").role("button").accessibility_label("Copy output").px(6).py(2).rounded(4).text_size(11).text_color(t.dim)
            .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.write_to_clipboard(d.output); this.copied = "out"; cx.notify(); cx.timer.after(1200, (cx2) => { if (this.copied === "out") { this.copied = null; cx2.notify(); } }); })
            .child(this.copied === "out" ? "Copied" : "Copy")))))
      .child(!d ? div().text_size(12).text_color(t.dim).child("Reading…")
        : !d.output ? div().text_size(12).text_color(t.dim).child("It hasn't written anything yet.")
        : v_flex().id("sh-out").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
          .on_scroll_wheel((_e, cx) => { if (this.follow !== false) { this.follow = false; cx.notify(); } })
          .child(TextView.markdown(`sh-out-${d.bytes}`, code(d.output)).selectable(true).scrollable(false).w_full().text_size(13))
          .child(div().h(1)));
  }

  render() {
    const t = theme(), p = props() ?? {}, i = this.info, now = Date.now(), by = this.d?.by ?? i.by;
    const facts = [p.ownerName && `from ${p.ownerName}`, by ? `started by its sub-agent: ${by}` : null,
      i.overran && "ran past its time limit", i.byDone && "its sub-agent finished"].filter(Boolean).join(" · ");
    return v_flex().id("ag-shell").track_focus(this.h).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(DIALOG.pad).gap(DIALOG.gap).rounded(DIALOG.radius).bg(t.popover).text_size(13)
      .child(v_flex().flex_none().gap(4)
        .child(h_flex().h(DIALOG.title).items_center().gap(12)
          .child(div().flex_none().text_size(13).text_color(t.dim).child(">_"))
          .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child(p.name ?? "Shell"))
          .when(i.startedAt != null, (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child(`open ${ago(i.startedAt, now)}`)))
          .child(this.dialog.escChip(t)))
        .when(Boolean(facts), (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(facts)))
        .when(Boolean(this.ended), (el) => el.child(div().truncate().text_size(12).text_color(t.foreground).child(this.ended))))
      .child(this.err ? div().flex_1().text_color(t.muted).child(this.err.message)
        : v_flex().flex_1().min_h(0).gap(DIALOG.gap).child(this.command(t)).child(this.output(t, now)))
      .child(h_flex().flex_none().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child("↵ go to its agent, which can stop it · Esc closes"))
        .child(dialogButton(t, "sh-go", "Go to agent", true, false, () => this.goToAgent())));
  }
}
