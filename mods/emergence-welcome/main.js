// Welcome to Emergence: tabs-plus opens it once after an install or update, and Settings › Welcome reopens it. Five cards
// to try, each ticking on first real use (shared welcome.tried.<id>, written by tabs-plus, inbox and jump); what
// the agent skills let your agents do; and the setup still missing. A card runs what its key runs. lib.js decides.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, shared, keys, run, exec, settings, knownAgents, props, closeOverlay } from "herdr";
import { cards, command, setup, CARDS } from "./lib.js";
import { installedByKey } from "./harness.js";
import { holdKeyboard, DIALOG, dialogButton } from "./dialog.js";

const PROMPT = "Have Codex review this branch, read-only.";
const AGENTS = { claude: "Claude Code", codex: "Codex", pi: "Pi", agy: "Antigravity", omp: "OMP", opencode: "OpenCode" };
const ok = (p) => p.then((r) => r.code === 0, () => false); // a missing program rejects: not there
// gh reads its stored token without going online (auth status checks it with GitHub); glab installed counts too.
const signedIn = async () => await ok(exec("gh", ["auth", "token"])) || await ok(exec("glab", ["--version"]));
// The theme setting is a name, or a {light, dark} pair.
const themeName = (s) => typeof s === "string" ? s : s?.dark ?? s?.light ?? null;

export default class EmergenceWelcome extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    // Opened by itself (props.auto, tabs-plus after an install): it takes no keyboard and raises no dialog signal (the
    // sidebar's lists would wait on it); a click inside gives it the keyboard, so Esc works.
    this.dialog = props()?.auto ? this.quiet() : holdKeyboard(cx, () => this.handle.focus());
    this.checks = null;
    this.found = null;
    this.copied = false;
    this.cur = 0;
    cx.spawn(async (cx) => {
      const [gh, dot, known] = await Promise.all([signedIn(), ok(exec("dot", ["-V"])), knownAgents().catch(() => [])]);
      this.checks = { gh, dot };
      this.found = Object.entries(installedByKey(known))
        .filter(([key, installed]) => installed && Object.hasOwn(AGENTS, key))
        .map(([key]) => AGENTS[key]);
      cx.notify();
    });
  }

  async close() { this.dialog.closed(); }

  quiet() {
    const dismiss = () => closeOverlay(props().overlay);
    return { dismiss, closed() {}, escChip: (t) => div().id("dialog-esc").flex_none().px(6).py(2).rounded(5).text_size(11)
      .text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(dismiss).child("Esc") };
  }

  // A card runs what its key runs; the welcome steps aside so the panel it opens has the keyboard.
  go(action) { this.dialog.dismiss(true); run(...command(action)); }

  card(t, c, i) {
    const sel = i === this.cur;
    return v_flex().id(`ew-${c.id}`).flex_1().min_w(0).p(14).gap(10).rounded(10).cursor_pointer().border_1()
      .border_color(sel ? t.accent : c.done ? t.border : t.input).bg(sel ? t.selected : c.done ? t.popover : t.surface).hover((s) => s.bg(t.hover))
      .on_click(() => this.go(c.action))
      .child(h_flex().items_center().justify_between()
        .child(div().w(32).h(32).flex().items_center().justify_center().rounded(8).bg(t.raised)
          .child(svg(c.icon).size(16).text_color(c.done ? t.done : t.accent)))
        .child(h_flex().gap(8).items_center()
          .when(c.done, (el) => el.child(div().text_size(12).text_color(t.done).child("Tried")))
          .when(Boolean(c.key), (el) => el.child(div().h(20).px(6).flex().items_center().rounded(4).bg(t.raised).border_1()
            .border_color(t.input).text_size(11).text_color(t.foreground).child(c.key)))))
      .child(v_flex().gap(4)
        .child(div().text_size(14).font_medium().text_color(t.foreground).child(c.name))
        .child(div().text_size(12).text_color(t.muted).child(c.what)));
  }

  box(t, title, ...kids) {
    return v_flex().p(16).gap(12).rounded(10).bg(t.surface).border_1().border_color(t.border)
      .child(div().text_size(13).font_medium().text_color(t.foreground).child(title)).children(kids);
  }

  agents(t, cx) {
    const line = (color, name, rest) => v_flex().gap(2)
      .child(div().text_size(12.5).text_color(color).child(name)).child(div().text_size(12).text_color(t.muted).child(rest));
    return this.box(t, "Your agents can now",
      line(t.accent, "Run other agents", "In a tab you can watch, then report back."),
      line(t.working, "Explain with a drawing", "On the whiteboard: simple parts, then the whole."),
      h_flex().p(10).gap(10).items_center().rounded(8).bg(t.background).border_1().border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).child(`“${PROMPT}”`))
        .child(dialogButton(t, "ew-copy", this.copied ? "Copied" : "Copy", false, false, () => {
          cx.write_to_clipboard(PROMPT); this.copied = true; cx.notify();
        })),
      div().text_size(11.5).text_color(t.dim).child(this.found === null ? "Looking for agents…"
        : this.found.length ? `Found here: ${this.found.join(", ")}` : "No agents found on this machine yet."));
  }

  setupBox(t) {
    const rows = setup(this.checks && { ...this.checks, theme: themeName(settings().theme) });
    const dot = { ok: t.done, missing: t.working, off: t.input, checking: t.input };
    return this.box(t, "Setup", ...rows.map((r) => h_flex().gap(10).items_start()
      .child(div().w(8).h(8).mt(5).flex_none().rounded(4).bg(dot[r.state]))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(12.5).text_color(t.foreground).child(r.name))
        .when(Boolean(r.note), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(r.note)))) // a fine row needs no note
      .when(Boolean(r.fix), (el) => el.child(dialogButton(t, `ew-fix-${r.id}`, "Turn on", false, false, () => run(...r.fix))))));
  }

  render(cx) {
    const t = theme(), tried = Object.fromEntries(CARDS.map((c) => [c.id, shared(`welcome.tried.${c.id}`)]));
    const list = cards(keys(), tried), n = list.filter((c) => c.done).length;
    const pairs = [];
    for (let i = 0; i < list.length; i += 2) {
      pairs.push(h_flex().gap(12).child(this.card(t, list[i], i))
        .child(i + 1 < list.length ? this.card(t, list[i + 1], i + 1) : div().flex_1()));
    }
    return v_flex().id("emergence-welcome").track_focus(this.handle)
      .on_mouse_down("left", () => this.handle.focus()).on_key_down((e, cx) => {
        if (e.key === "escape") { this.dialog.dismiss(); return; }
        else if (e.key === "right") this.cur = Math.min(list.length - 1, this.cur + 1);
        else if (e.key === "left") this.cur = Math.max(0, this.cur - 1);
        else if (e.key === "down") this.cur = Math.min(list.length - 1, this.cur + 2);
        else if (e.key === "up") this.cur = Math.max(0, this.cur - 2);
        else if (e.key === "enter" && list[this.cur]) { this.go(list[this.cur].action); return; }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .size_full().min_h(0).p(28).gap(20).rounded(DIALOG.radius).bg(t.popover).text_size(13)
      .child(h_flex().gap(20).items_center()
        .child(v_flex().flex_1().min_w(0).gap(6)
          .child(div().text_size(12).text_color(t.done).child("Installed · mods, keys and agent skills"))
          .child(div().text_size(26).font_semibold().text_color(t.foreground).child("Welcome to Emergence"))
          .child(div().text_size(13).text_color(t.muted).child("Run many coding agents at once without losing track of them. Try each of these once; they tick off as you go.")))
        .child(v_flex().items_end().gap(8)
          .child(h_flex().items_center().gap(12)
            .child(div().text_size(22).font_semibold().text_color(t.foreground).child(`${n} / ${list.length}`))
            .child(this.dialog.escChip(t)))
          .child(div().w(120).h(4).rounded(2).bg(t.border).child(div().h(4).rounded(2).bg(t.accent).w(Math.round(120 * n / list.length))))))
      .child(h_flex().id("ew-body").flex_1().min_h(0).overflow_y_scrollbar().gap(20).items_start() // a short window scrolls
        .child(v_flex().flex_1().min_w(0).gap(12).children(pairs))
        .child(v_flex().w(300).flex_none().gap(16).child(this.agents(t, cx)).child(this.setupBox(t))))
      .child(h_flex().pt(14).gap(20).border_t_1().border_color(t.border).text_size(12).text_color(t.dim)
        .child("Alt+Shift+/ every key").child("Alt+Shift+, settings").child(div().flex_1().child("Ctrl+Shift+L back to your old layout"))
        .child("Opens once. Settings › Welcome brings it back."));
  }
}
