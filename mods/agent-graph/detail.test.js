// The details dialog drawn with stand-ins for Herdr's modules (mods/stand-ins.js), to count its work: Herdr stops a
// draw that takes too long ("interrupted"), and then the view shows nothing else.
import { test, expect, beforeEach } from "bun:test";
import { stand, colors } from "../stand-ins.js";
const { Detail } = await import("./detail.js");
const { RUN_BREATH } = await import("./lib.js");

const handle = { focus() {}, is_focused: () => false };
beforeEach(() => {
  stand.herdr = { props: () => ({ detail: {}, owner: "ended:x" }), theme: () => colors, exec: async () => ({}), appHome: () => "/app", home: () => "/home" };
});

// How many times one draw of `tab` looks at a step, or a file it read, among n (no three of a kind in a row: none fold).
function looks(tab, n, sel = null) {
  let count = 0;
  const counted = (list) => new Proxy(list, { get: (t, k) => { if (typeof k === "string" && /^\d+$/.test(k)) count++; return t[k]; } });
  const view = new Detail({ focus_handle: () => handle, spawn() {}, timer: { after() {} }, notify() {} });
  const steps = Array.from({ length: n }, (_, i) => ({ call: `c${i}`, at: i, tool: i % 2 ? "Read" : "Bash", kind: i % 2 ? "read" : "run",
    label: "x", target: "a/b", ok: true, ms: 1 }));
  const read = Array.from({ length: n }, (_, i) => ({ path: `/r/${i}`, rel: `${i}` }));
  view.d = { running: false, startedAt: 0, steps: counted(steps), read: counted(read), edited: [] };
  view.tab = tab;
  view.sel = { ...view.sel, [tab]: sel };
  view.render();
  return count;
}

test("a draw looks at each row a few times however many there are, so a long sub-agent still draws", () => {
  for (const [tab, sel] of [["steps", null], ["steps", "gone"], ["files", null]]) { // gone: a selection no longer there
    const some = looks(tab, 100, sel), many = looks(tab, 1000, sel);
    expect(some).toBeGreaterThan(0);
    expect({ tab, sel, perRow: Math.round(many / 1000) }).toEqual({ tab, sel, perRow: Math.round(some / 100) });
  }
});

// A step's dot says how the call went, and when it's done what kind of tool: done, still in its tool's colour; running,
// the "Working" amber, a size up and breathing; stopped (its agent ended before an answer), a ring; failed, a red ✕.
// No done step is amber: shell commands were, and every finished one looked still running.
function drawSteps(running, steps) {
  const tone = { working: "#aa0001", blocked: "#aa0002", ansi4: "#aa0003", muted: "#aa0004", dim: "#aa0005" };
  stand.herdr.theme = () => new Proxy(tone, { get: (o, k) => o[k] ?? "#808080" });
  stand.said = [];
  const view = new Detail({ focus_handle: () => handle, spawn() {}, timer: { after() {} }, notify() {} });
  view.d = { running, startedAt: 0, read: [], edited: [], steps: steps.map(([call, kind, ok]) => ({ call, at: Number(call.slice(1)), tool: kind === "read" ? "Read" : "Bash",
    kind, label: call, target: "a/b", ok, ms: ok == null ? null : 5 })) };
  view.tab = "steps";
  const root = view.render();
  const kids = (el) => (el.calls ?? []).flatMap(([k, a]) => (k === "child" ? [a] : k === "children" ? a : [])).filter((x) => x?.calls);
  const all = (el) => [el, ...kids(el).flatMap(all)];
  const row = (id) => all(root).find((el) => el.calls.some(([k, a]) => k === "id" && a === `st-${id}`));
  const said = (id) => all(row(id)).flatMap((el) => el.calls.filter(([k, a]) => k === "child" && typeof a === "string").map(([, a]) => a));
  const dot = (id) => kids(kids(kids(row(id))[1])[0])[0]; // offset, then the indent, its 9px slot, the dot
  const call = (d, name) => d.calls.find(([k, a]) => k === name && (name !== "child" || typeof a === "string"))?.slice(1) ?? null;
  const look = (id) => { const d = dot(id); return { size: call(d, "size")?.[0], fill: call(d, "bg")?.[0] ?? null, ring: call(d, "border_color")?.[0] ?? null,
    pulse: call(d, "loop"), mark: call(d, "child")?.[0] ?? null, color: call(d, "text_color")?.[0] ?? null }; };
  return { tone, look, said, rowEls: (id) => all(row(id)) };
}

test("a step's dot: done in its tool's colour, running amber, bigger and breathing, failed a red ✕ beside its time", () => {
  const { tone, look, said, rowEls } = drawSteps(true, [["c1", "run", true], ["c2", "read", false], ["c3", "read", null]]);
  expect(look("c1")).toEqual({ size: 7, fill: tone.muted, ring: null, pulse: null, mark: null, color: null }); // a finished shell command: grey
  expect(look("c2")).toMatchObject({ fill: null, ring: null, pulse: null, mark: "✕", color: tone.blocked });
  expect(said("c2")).toEqual(expect.arrayContaining(["failed", "5ms"])); // a failure still says how long it took
  expect(look("c3")).toEqual({ size: 9, fill: tone.working, ring: null, pulse: ["opacity", RUN_BREATH], mark: null, color: null });
  expect(RUN_BREATH.from).toBeGreaterThanOrEqual(0.6); // amber at 0.4 on black is a mud close to a grey done dot
  expect(said("c3")).toContain("running");
  expect(["c1", "c2"].flatMap(rowEls).some((el) => el.calls.some(([k, a]) => k === "bg" && a === tone.working))).toBe(false); // the header's "Working" keeps it
});

test("a call its agent ended before answering: a still ring in its tool's colour, and it says stopped, not a blank time", () => {
  const { tone, look, said } = drawSteps(false, [["c1", "read", null]]);
  expect(look("c1")).toEqual({ size: 7, fill: null, ring: tone.ansi4, pulse: null, mark: null, color: null });
  expect(said("c1")).toContain("stopped");
});

// With 155 steps and two failures, f jumps to the next failure (from any tab), and the Steps tab and the footer say so.
test("f jumps from failure to failure, round to the first; the Steps tab counts them and the footer names the key", () => {
  stand.said = [];
  const view = new Detail({ focus_handle: () => handle, spawn() {}, timer: { after() {} }, notify() {} });
  const steps = ["run", "read", "run", "read", "edit"].map((kind, i) => ({ call: `c${i}`, at: i, tool: "x", kind, label: `s${i}`, target: "a/b", ok: i === 1 || i === 3 ? false : true, ms: 5 }));
  view.d = { running: true, startedAt: 0, steps, read: [], edited: [] };
  view.tab = "overview";
  view.render();
  expect(stand.said).toContain("2 failed");
  expect(stand.said.some((x) => /f next failure/.test(x))).toBe(true);
  const cx = { stop_propagation() {}, notify() {} };
  const press = () => { view.key({ key: "f", key_char: "f" }, cx); view.render(); return [view.tab, view.selected()]; };
  expect([press(), press(), press()]).toEqual([["steps", "c1"], ["steps", "c3"], ["steps", "c1"]]);
  view.d = { ...view.d, steps: steps.map((x) => ({ ...x, ok: true })) };
  stand.said = [];
  view.render();
  expect(stand.said.some((x) => /failed|f next failure/.test(x))).toBe(false); // none: no count, no key named
  expect(press()).toEqual(["steps", "c1"]); // and f does nothing
});

// The Files tab on a picture: drawn from the copy Herdr can read, with its facts; the copy goes when another file
// opens or the window closes.
test("a picture in Files shows itself and its facts, and its copy is deleted after", async () => {
  const ran = [], tasks = [];
  stand.herdr = { ...stand.herdr, appHome: () => "/app", exec: async (cmd, args) => {
    ran.push([cmd, ...args]);
    if (cmd === "stat") return { code: 0, stdout: "Regular File|78|5\n" };
    if (cmd === "sips") return { code: 0, stdout: "pixelWidth: 4\npixelHeight: 4\n" };
    if (cmd === "head") return { code: 0, stdout: "print('hi')\n" };
    return { code: 0, stdout: "" };
  } };
  const cx = { focus_handle: () => handle, spawn: (f) => tasks.push(f({ sleep: async () => {}, notify() {}, spawn() {} })), timer: { after() {} }, notify() {} };
  const view = new Detail(cx);
  view.d = { running: false, startedAt: 0, steps: [], read: [], edited: [{ path: "/r/dot.png", rel: "dot.png" }, { path: "/r/a.py", rel: "a.py" }] };
  view.tab = "files";
  view.openFile(cx, "e:/r/dot.png");
  await Promise.all(tasks);
  const img = view.file.info.image;
  expect(img).toMatchObject({ kind: "png", width: 4, height: 4, src: expect.stringMatching(/^data\/agent-graph\/pictures\/.+\.png$/) });
  stand.said = [];
  view.err = null; // its transcript (the stand-in exec has none): this is about the Files tab
  view.render();
  expect(stand.said).toContain("PNG · 4 × 4 · 78 B");
  view.openFile(cx, "e:/r/a.py");
  await Promise.all(tasks);
  expect(ran).toContainEqual(["rm", "-f", "--", img.copy]); // the picture this window copied, not the folder
  await view.close();
  expect(ran.filter((c) => c[0] === "rm").length).toBe(1); // nothing left to delete
});

// A slow read that another file's read overtook deletes nothing: the picture now shown is the other's.
test("an outdated picture read leaves the shown picture's copy alone", async () => {
  const ran = [], tasks = [];
  let release;
  const slow = new Promise((r) => (release = r));
  stand.herdr = { ...stand.herdr, appHome: () => "/app", exec: async (cmd, args) => {
    ran.push([cmd, ...args]);
    if (cmd === "stat") return { code: 0, stdout: "Regular File|78|5\n" };
    if (cmd === "sips") { if (args.at(-1) === "/r/a.png") await slow; return { code: 0, stdout: "pixelWidth: 4\npixelHeight: 4\n" }; }
    return { code: 0, stdout: "" };
  } };
  const cx = { focus_handle: () => handle, spawn: (f) => tasks.push(f({ sleep: async () => {}, notify() {}, spawn() {} })), timer: { after() {} }, notify() {} };
  const view = new Detail(cx);
  view.d = { running: false, startedAt: 0, steps: [], read: [], edited: [{ path: "/r/a.png", rel: "a.png" }, { path: "/r/b.png", rel: "b.png" }] };
  view.tab = "files";
  await Promise.all(tasks.splice(0)); // the window's own first reads
  view.openFile(cx, "e:/r/a.png", true); // read now, whatever the window had picked
  view.openFile(cx, "e:/r/b.png");
  await tasks[1]; // b's read
  const shown = view.file.info.image.copy;
  release();
  await Promise.all(tasks);
  expect(view.file.info.image.copy).toBe(shown);
  expect(ran.filter((c) => c[0] === "rm").flat()).not.toContain(shown); // still on screen
  await view.close();
  expect(ran.filter((c) => c[0] === "rm").flat()).toContain(shown); // and gone with the window
});
