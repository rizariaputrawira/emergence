// The status bar and its context popup drawn with stand-ins for Herdr's modules (mods/stand-ins.js): the context
// segment's name, meter and text reach the draw, with the System stats switched off; a click or the command opens the
// popup with the bar's answer.
import { test, expect } from "bun:test";
import { stand, colors, initCx } from "../stand-ins.js";
const { Bar } = await import("./bar.js");
const { ContextPopup } = await import("./context-popup.js");

const ANSWER = { harness: "claude", model: "m", used: 182000, point: 367000, window: 1000000, estimate: true, source: "s",
  set_by: "autoCompactWindow in ~/.claude/settings.json" };

test.each([
  [false, "C:\\Users\\A B\\repo", "C:\\Users\\A B\\repo", "python", "C:\\Herdr App\\mods\\status-plus\\context.py"],
  ["Ubuntu", "/mnt/c/Users/A B/repo", "/mnt/c/Users/A B/repo", "python3", "/mnt/c/Herdr App/mods/status-plus/context.py"],
  ["Ubuntu", "\\\\wsl.localhost\\Ubuntu\\home\\me\\repo", "/home/me/repo", "python3", "/mnt/c/Herdr App/mods/status-plus/context.py"],
])("focused Claude context uses the selected runtime (%s %s)", async (wsl, input, cwd, python, script) => {
  const calls = [];
  stand.herdr = {
    shared: (key) => key === "status.system" ? false : undefined,
    focused: () => ({ terminal: "t1" }), agents: () => [{ address: "t1", app: "claude-code" }],
    terminals: () => [{ address: "t1", pid: 42, foreground: { cwd: input } }],
    settings: () => ({ wsl }), window: () => ({ platform: "windows" }), appHome: () => "C:\\Herdr App",
    nextCommand: () => new Promise(() => {}),
    exec: async (cmd, args) => { calls.push([cmd, args]); return { code: 0, stdout: JSON.stringify(ANSWER) }; },
  };
  const cx = initCx(), bar = new Bar(cx);
  await bar.context(cx);
  expect(calls).toEqual([[python, ["-B", script, "--json", JSON.stringify({ harness: "claude", pid: 42, cwd })]]]);
  expect(bar.ctx.answer).toEqual(ANSWER);
});

function drawn(answer, commands = []) {
  const opened = [];
  stand.herdr = { theme: () => colors, shared: (key) => (key === "status.system" ? false : undefined), focused: () => ({ terminal: "t1" }),
    spaces: () => [], agents: () => [], keys: () => [], settings: () => ({}), exec: () => Promise.resolve({ code: 1 }),
    openOverlay: (o) => opened.push(o), nextCommand: () => (commands.length ? Promise.resolve(commands.shift()) : new Promise(() => {})) };
  const cx = { timer: { every() {}, after() {} }, notify() {}, spawn: (f) => f(cx) }, bar = new Bar(cx);
  bar.ctx = { term: "t1", answer };
  stand.said = [];
  stand.tips = [];
  stand.clicks = {};
  bar.render(cx);
  return opened;
}

test("the context segment draws the agent's name and its meter, with no figures beside it", () => {
  const figures = () => stand.said.filter((s) => /\d+(\.\d+)?[kM]\b|%/.test(s));
  drawn(ANSWER);
  expect([stand.said.includes("Claude"), figures()]).toEqual([true, []]);
  drawn({ ...ANSWER, name: "Opus 5.5", effort: "high" });
  expect([stand.said.includes("Opus 5.5 · high"), figures()]).toEqual([true, []]);
});

test("the meter's dots: lit in the level's ink, empty ones in the input colour, those past the compaction line dimmer", () => {
  const t = { ...Object.fromEntries(["chrome", "hover", "dim", "foreground", "working", "blocked"].map((k) => [k, "#808080"])),
    muted: "#lit", input: "#input", border: "#border" };
  stand.herdr = { theme: () => t, shared: (key) => (key === "status.system" ? false : undefined), focused: () => ({ terminal: "t1" }),
    spaces: () => [], agents: () => [], keys: () => [], settings: () => ({}), exec: () => Promise.resolve({ code: 1 }),
    nextCommand: () => new Promise(() => {}) };
  const cx = { timer: { every() {}, after() {} }, notify() {}, spawn: (f) => f(cx) }, bar = new Bar(cx);
  bar.ctx = { term: "t1", answer: { harness: "claude", model: "m", used: 182000, point: 367000, window: 1000000, estimate: true, source: "s" } };
  const all = (el) => [el, ...(el.calls ?? []).flatMap(([k, a]) => (k === "child" ? [a] : k === "children" ? a : [])).flatMap(all)];
  const look = (el) => [el.calls.find(([k]) => k === "bg")[1], el.calls.find(([k]) => k === "opacity")?.[1] ?? 1];
  const dots = all(bar.render(cx)).filter((el) => el.calls?.some(([k, v]) => k === "size" && v === 3)).map(look);
  // 182k of a 367k point in 1M: the line before column 6, so dots 0–5 lit, 6–11 empty before it, 12–31 past it
  expect(dots).toEqual([...Array(6).fill(["#lit", 1]), ...Array(6).fill(["#input", 1]), ...Array(20).fill(["#input", 0.6])]);
});

test("a click on the context segment opens its popup with the bar's answer; not read, there's nothing to click", async () => {
  const opened = drawn(ANSWER);
  stand.clicks["sys-ctx"]();
  expect(opened).toEqual([{ mod: "status-plus", kind: "window", key: "context-popup", width: 560, height: 282, props: { popup: "context", answer: ANSWER } }]);
  const omp = { ...ANSWER, harness: "omp", estimate: false };
  const ompOpened = drawn(omp, ["context"]);
  await new Promise((r) => setTimeout(r, 0));
  expect(ompOpened.map((o) => o.height)).toEqual([282]);
  drawn({ harness: "claude", error: "no ~/.claude/sessions/<pid>.json under this pane" });
  expect(stand.clicks["sys-ctx"]).toBe(undefined);
});

test("the command status-plus.context opens the same popup", async () => {
  const opened = drawn(ANSWER, ["context"]);
  await new Promise((r) => setTimeout(r, 0));
  expect(opened.map((o) => o.props)).toEqual([{ popup: "context", answer: ANSWER }]);
});


test("the context popup draws a grid of dots with a legend (used and its share, left, past the point); Esc closes it", () => {
  const closed = [], drawPopup = (answer) => {
    stand.herdr = { theme: () => colors, props: () => ({ popup: "context", answer, overlay: "o1" }), setShared() {},
      closeOverlay: (o) => closed.push(o) };
    const cx = initCx(), popup = new ContextPopup(cx);
    stand.said = [];
    return { popup, el: popup.render(cx) };
  };
  const { popup } = drawPopup(ANSWER);
  expect(stand.said).toEqual(expect.arrayContaining(["Context", "Claude Code, m", "Used", "182k · 50%", "Left before it compacts", "~185k",
    "Past the compaction point", "~633k", "Set by", ANSWER.set_by]));
  popup.key({ key: "escape" }, { stop_propagation() {} });
  expect(closed).toEqual(["o1"]);
  drawPopup({ ...ANSWER, harness: "omp", estimate: false, used: 44000, point: 174400, window: 872000 });
  expect(stand.said).toEqual(expect.arrayContaining(["OMP, m", "44k · 25%", "130k", "698k"]));
  drawPopup({ ...ANSWER, point: null });
  expect(stand.said).toEqual(expect.arrayContaining(["182k", "Left in the window", "818k"]));
  expect(stand.said).not.toContain("Past the compaction point");
});

test("Claude Code's popup says which setting in which file set it, and has no Compact at or /autocompact", () => {
  stand.herdr = { theme: () => colors, props: () => ({ popup: "context", answer: ANSWER }), setShared() {} };
  stand.said = [];
  stand.clicks = {};
  const cx = initCx();
  new ContextPopup(cx).render(cx);
  expect(stand.said).toEqual(expect.arrayContaining(["Set by", "autoCompactWindow in ~/.claude/settings.json"]));
  expect(stand.said.join(" ")).not.toMatch(/Compact at|\/autocompact/);
  expect(Object.keys(stand.clicks).filter((k) => k.startsWith("ctx-stop"))).toEqual([]);
});

test("memory and disk draw their icon and 16 dots each, with no figures; CPU keeps its figure", () => {
  const t = new Proxy({ muted: "#lit", input: "#input" }, { get: (o, k) => o[k] ?? "#808080" });
  stand.herdr = { theme: () => t, shared: () => undefined, focused: () => ({ terminal: "t1" }), home: () => "/h",
    spaces: () => [], agents: () => [], keys: () => [], settings: () => ({}), exec: () => Promise.resolve({ code: 1 }),
    nextCommand: () => new Promise(() => {}) };
  const cx = { timer: { every() {}, after() {} }, notify() {}, spawn: (f) => f(cx) }, bar = new Bar(cx);
  bar.cpus = [32];
  bar.mem = { used: 12, total: 16, pressure: "normal" };
  bar.disk = { size: 1000, free: 400 };
  stand.said = [];
  const all = (el) => [el, ...(el.calls ?? []).flatMap(([k, a]) => (k === "child" ? [a] : k === "children" ? a : [])).flatMap(all)];
  const lit = (el) => el.calls.find(([k]) => k === "bg")[1] === "#lit";
  const dots = all(bar.render(cx)).filter((el) => el.calls?.some(([k, v]) => k === "size" && v === 3));
  expect([dots.length, dots.filter(lit).length]).toEqual([32, 12 + 10]); // memory 12 of 16 lit, disk 60% used: 10 of 16
  expect(stand.said).toContain("32%");
  expect(stand.said.filter((s) => /GB/.test(s))).toEqual([]);
});

test("the bar's items show informative tooltips for context and system metrics", () => {
  drawn(ANSWER);
  expect(stand.tips.some((t) => /before it compacts/.test(t))).toBe(true);
});

test("Bar.fast and Bar.slow use sysstats.py with python3 on WSL and python on native Windows", async () => {
  for (const [mode, wsl, app, homeDir, wantCmd, wantScript, wantSlowArg] of [
    ["WSL", "Ubuntu", "C:\\Users\\Me\\.config\\herdr-app", "/home/me", "python3", "/mnt/c/Users/Me/.config/herdr-app/mods/status-plus/sysstats.py", "/home/me"],
    ["Windows", undefined, "C:\\Users\\Me\\.config\\herdr-app", "C:\\Users\\Me", "python", "C:\\Users\\Me\\.config\\herdr-app\\mods\\status-plus\\sysstats.py", "C:\\Users\\Me"],
  ]) {
    const calls = [];
    let procCpu = 1.0;
    stand.herdr = {
      theme: () => colors,
      shared: () => undefined,
      focused: () => null,
      spaces: () => [],
      agents: () => [],
      keys: () => [],
      window: () => ({ platform: "windows" }),
      settings: () => (wsl ? { wsl } : {}),
      appHome: () => app,
      home: () => homeDir,
      nextCommand: () => new Promise(() => {}),
      exec: async (cmd, args) => {
        calls.push([cmd, args]);
        if (args[2] === "fast") {
          procCpu += 1.0;
          return {
            code: 0,
            stdout: JSON.stringify({
              cores: 8,
              mem: { used: 4000, total: 16000, pressure: "normal", swap: 0 },
              procs: [[100, 1, 2048, procCpu, "claude"]],
            }),
          };
        }
        return {
          code: 0,
          stdout: JSON.stringify({
            disk: { size: 500000, free: 250000 },
            battery: { onBattery: true, percent: 80 },
          }),
        };
      },
    };
    const cx = { timer: { every() {}, after() {} }, notify() {}, spawn() {} };
    const bar = new Bar(cx);
    await new Promise((r) => setTimeout(r, 10));
    bar.sample = { at: Date.now() - 1000, procs: new Map([[100, { pid: 100, ppid: 1, rss: 2048, cpu: 1.0, comm: "claude" }]]) };
    await bar.fast(cx);
    expect([mode, calls[0][0], calls[0][1][1]]).toEqual([mode, wantCmd, wantScript]);
    expect(calls.some(([, a]) => a[2] === "slow" && a[3] === wantSlowArg)).toBe(true);
    expect(bar.mem).toEqual({ used: 4000, total: 16000, pressure: "normal" });
    expect(bar.cpus.length).toBeGreaterThan(0);
    expect(bar.disk).toEqual({ size: 500000, free: 250000 });
    expect(bar.battery).toEqual({ onBattery: true, percent: 80 });
  }
});
