// The status bar: Herdr 0.1.15's workspace-status (MIT), plus on the right the focused agent's context (its model or
// name and a dot meter, from context.py; a click or the command `status-plus.context` opens
// the context popup) and this Mac's CPU, memory and disk (these two as dots), and (on battery) battery, these four each opening the System popup
// (popup.js, this mod opened as a popup) on its tab. lib.js parses and decides; this
// file polls and draws. Nothing animates; it re-renders only when a shown number or colour changes.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window as herdrWindow, keys, exec, home, openOverlay, shared, focused, terminals, nextCommand } from "herdr";
import { execPath, pythonCmd, toExecPath } from "./exec-path.js";
import { parseVmStat, memUsed, parseSysctl, parseDf, parseBattery, parseProcs, procsFromRows, cpuSample, barSegments, ctxHarness, CTX_DOTS } from "./lib.js";
import { ctxDots } from "./ctx-dots.js";
import { windowSize, zoom } from "./window-fit.js";

const FAST_MS = 5000; // ps, vm_stat, sysctl; the agent's context
const SLOW_MS = 60000; // df, pmset
const FOCUS_MS = 500; // how soon a change of focused terminal reads that agent's context
const CPU_SAMPLES = 2; // the bar's CPU is the mean of the last two samples (10 s)
const EXEC = { timeout: 4000 };
const ICON = { cpu: "cpu", mem: "memory-stick", disk: "hard-drive", battery: "battery-medium" };
const POPUP = { width: 560, height: 640, share: 0.8 }; // a centred dialog, as the port card; at most 80% of the window high
export const CTX_POPUP = { width: 560, height: 282 };

export const levelInk = (t) => ({ ok: t.muted, warn: t.working, near: t.accent, crit: t.blocked, off: t.dim }); // near: the context meter's orange

// A command's stdout, or null when it's missing, failed or timed out (that number then isn't shown).
async function run_(cmd, args) {
  const r = await exec(cmd, args, EXEC).catch(() => null);
  return r?.code === 0 ? r.stdout : null;
}

const isMac = () => herdrWindow()?.platform === "macos";

async function sysstats(args, opts = EXEC) {
  const r = await exec(pythonCmd(), ["-B", execPath("mods/status-plus/sysstats.py"), ...args], opts).catch(() => null);
  if (r?.code !== 0 || !r.stdout) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

const isOn = () => shared("status.system") !== false; // Emergence settings: off, nothing is shown or polled
const ctxOn = () => shared("status.context") !== false; // the same, for the agent's context

// context.py's answer for a terminal: null for a pane with no Claude Code, omp, Codex or pi, or on another machine (its pids are
// that machine's); { harness, error } when it couldn't be read.
async function readContext(term) {
  const t = terminals().find((x) => x.address === term), h = ctxHarness(t, agents().find((a) => a.address === term));
  if (!t || !h || t.machine != null || term.includes("/")) return null;
  const cwd = t.foreground?.cwd ?? null;
  const req = JSON.stringify({ harness: h, pid: t.foreground?.pid ?? t.pid, cwd: h === "claude" ? toExecPath(cwd) : cwd });
  const r = await exec(pythonCmd(), ["-B", execPath("mods/status-plus/context.py"), "--json", req], EXEC).catch(() => null);
  try {
    return r?.code === 0 ? JSON.parse(r.stdout) : { harness: h, error: "context.py didn't answer" };
  } catch {
    return { harness: h, error: "context.py's answer didn't parse" };
  }
}

export class Bar {
  constructor(cx) {
    this.cpus = []; // the last CPU_SAMPLES totals
    this.width = Infinity;
    this.fast(cx);
    this.slow(cx);
    cx.timer.every(FAST_MS, (cx) => this.fast(cx));
    cx.timer.every(SLOW_MS, (cx) => this.slow(cx));
    cx.timer.every(FAST_MS, (cx) => this.context(cx));
    cx.timer.every(FOCUS_MS, (cx) => this.watch(cx));
    cx.spawn(async () => {
      for (;;) if (await nextCommand() === "context") this.openContext();
    });
  }

  // The context popup, for the answer the bar shows (none when it shows none, or "–").
  openContext() {
    const segs = this.segs(), answer = this.ctx?.answer;
    if (!segs.some((s) => s.id === "ctx") || !answer || answer.error) return;
    openOverlay({ mod: "status-plus", kind: "window", key: "context-popup", width: CTX_POPUP.width,
      height: CTX_POPUP.height, props: { popup: "context", answer } });
  }

  // The focused terminal's context, kept with that terminal; with a panel or mod pane (no terminal) focused, the last
  // terminal's, still read.
  async context(cx) {
    const term = focused()?.terminal ?? this.ctx?.term;
    if (this.ctxBusy || !ctxOn() || !term) return;
    this.ctxBusy = true;
    try {
      this.ctx = { term, answer: await readContext(term) };
      this.changed(cx);
    } finally {
      this.ctxBusy = false;
    }
  }

  // Read at once when the focused terminal changes; switched off, forget it, so switching on reads afresh.
  watch(cx) {
    if (!ctxOn()) {
      if (this.ctx) { this.ctx = null; this.changed(cx); }
      return;
    }
    const term = focused()?.terminal;
    if (term && term !== this.ctx?.term) this.context(cx);
  }

  async fast(cx) {
    if (this.busy || !isOn()) return;
    this.busy = true;
    try {
      if (isMac()) {
        const [ps, vm, sys] = await Promise.all([
          run_("ps", ["-axo", "pid=,ppid=,rss=,time=,comm="]),
          run_("vm_stat", []),
          run_("sysctl", ["-n", "hw.memsize", "hw.ncpu", "kern.memorystatus_vm_pressure_level"]),
        ]);
        const s = sys && parseSysctl(sys), v = vm && parseVmStat(vm);
        this.mem = s && v ? { used: memUsed(v), total: s.total, pressure: s.pressure } : null;
        if (ps && s) {
          const next = { at: Date.now(), procs: parseProcs(ps) };
          const c = cpuSample(this.sample, next, s.cores);
          this.sample = next;
          if (c) this.cpus = [...this.cpus, c.total].slice(-CPU_SAMPLES);
        }
      } else {
        const d = await sysstats(["fast"]);
        this.mem = d?.mem ? { used: d.mem.used, total: d.mem.total, pressure: d.mem.pressure } : null;
        if (d?.procs && d?.cores) {
          const next = { at: Date.now(), procs: procsFromRows(d.procs) };
          const c = cpuSample(this.sample, next, d.cores);
          this.sample = next;
          if (c) this.cpus = [...this.cpus, c.total].slice(-CPU_SAMPLES);
        }
      }
      this.changed(cx);
    } finally {
      this.busy = false;
    }
  }

  async slow(cx) {
    if (!isOn()) return;
    if (isMac()) {
      const [df, batt] = await Promise.all([run_("df", ["-k", home()]), run_("pmset", ["-g", "batt"])]);
      this.disk = df && parseDf(df);
      this.battery = batt && parseBattery(batt);
    } else {
      const target = toExecPath(home());
      const d = await sysstats(target ? ["slow", target] : ["slow"]);
      this.disk = d?.disk ?? null;
      this.battery = d?.battery ?? null;
    }
    this.changed(cx);
  }

  segs() {
    const cpu = this.cpus.length ? this.cpus.reduce((a, b) => a + b, 0) / this.cpus.length : null;
    return barSegments({ system: isOn(), context: ctxOn() }, { cpu, mem: this.mem, disk: this.disk, battery: this.battery },
      this.ctx, focused()?.terminal ?? null, this.width);
  }

  // Re-render only when what the bar shows changes.
  changed(cx) {
    const sig = JSON.stringify(this.segs());
    if (sig !== this.sig) { this.sig = sig; cx.notify(); }
  }

  // The palette key as actually bound, not a hardcoded one; without a binding the hint stays useful ("commands")
  // instead of lying. (Herdr's own.)
  hint() {
    const mac = herdrWindow()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  open(tab) {
    const h = Math.min(POPUP.height, Math.round(windowSize().height * POPUP.share));
    openOverlay({ mod: "status-plus", kind: "window", key: "status-popup", width: POPUP.width, height: h, props: { popup: true, tab } });
  }

  render(cx) {
    if (isOn() && this.off) cx.timer.after(0, (cx) => { this.fast(cx); this.slow(cx); }); // back on: fresh numbers at once
    this.off = !isOn();
    const t = theme();
    const space = spaces().find((s) => s.active);
    const list = agents();
    const needs = list.filter((a) => a.status === "blocked").length;
    const label = (icon, text) => h_flex().min_w(0).gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13).flex_none()).child(div().min_w(0).truncate().child(text));
    const ink = levelInk(t);
    const segs = this.segs();
    const seg = (s) => h_flex().id(`sys-${s.id}`).h(22).px(6).gap(6).items_center().rounded(6).text_color(ink[s.level])
      .role("button").accessibility_label(s.tip || s.name || s.id)
      .when(Boolean(s.tip), (el) => el.tooltip(s.tip))
      .hover((x) => x.bg(t.hover))
      .when(s.id !== "ctx", (el) => el.cursor_pointer().on_click(() => this.open(s.id === "battery" ? "cpu" : s.id)))
      .when(s.id === "ctx" && s.level !== "off", (el) => el.cursor_pointer().on_click(() => this.openContext()))
      .children(s.id === "ctx" ? [div().text_color(t.dim).child(s.name), ctxDots(t, s, CTX_DOTS / 2)]
        : [svg(`mods/status-plus/${s.id === "battery" && s.level !== "ok" ? "battery-low" : ICON[s.id]}.svg`).size(13)])
      .children(s.dots ? [ctxDots(t, s, s.dots)] : [])
      .children(s.text ? [div().child(s.text)] : []);
    return h_flex().id("status-plus").size_full().px(14).gap(16).items_center().bg(t.chrome).text_size(12).text_color(t.muted)
      .on_size_change((size, cx) => {
        const w = Math.round(size.width / zoom());
        if (w !== this.width) { this.width = w; this.changed(cx); }
      })
      .when(Boolean(space?.machine), (el) => el.child(label("server", space.machine))) // this computer goes without saying
      .when(Boolean(space?.branch), (el) => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} agents`)
        .when(needs > 0, (el) => el.child(div().text_color(t.blocked).child(`· ${needs} needs you`))))
      .child(div().flex_1())
      .when(Boolean(space?.machine), (el) => el.child(div().text_color(t.dim).child(isMac() ? "This Mac" : "This PC")))
      .child(h_flex().gap(4).items_center().children(segs.map(seg)))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint()));
  }
}
