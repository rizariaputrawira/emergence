// A section hidden with the sidebar isn't drawn, so its ring can't be brought up to date: its 250 ms check must not ask
// for a redraw then (every redraw redraws the whole window), and must still ask while it is showing. Each section's
// real init() and timer are run, with stand-ins for Herdr's modules (mods/stand-ins.js).
import { describe, test, expect, beforeEach } from "bun:test";
import { stand, initCx, colors, textBox } from "./stand-ins.js";

const SECTIONS = { inbox: "./inbox/main.js", ports: "./ports/main.js", "side-chats": "./side-chats/main.js", "spaces-plus": "./spaces-plus/main.js" };
let sidebar;
beforeEach(() => {
  sidebar = undefined;
  globalThis.localStorage ??= { getItem: () => null, setItem() {} };
  stand.herdr = { layout: () => ({ id: "root", children: sidebar ? [{ id: "sidebar", ...sidebar }] : [] }), shared: () => undefined, setShared() {},
    theme: () => colors, settings: () => ({ zoom: 1 }), spaces: () => [{ id: "new", tabs: [] }], panes: () => [], machines: () => [], agents: () => [], terminals: () => [],
    keys: () => [], window: () => ({ active: false }), home: () => "/h", exec: async () => ({ code: 1, stdout: "", stderr: "" }), run() {}, nextCommand: () => new Promise(() => {}),
    hc: async () => ({}), watchFolder() {}, props: () => ({}) };
});

// The section as Herdr starts it, its keyboard ring out of date: it believes it holds the keyboard, which has gone.
async function stale(name) {
  const { default: View } = await import(SECTIONS[name]);
  const view = Object.create(View.prototype), cx = initCx();
  view.init({}, cx);
  view.ringed = true;
  view.seen = new Set(["new"]); // spaces-plus: it has seen the one space the stand-in lists, so only the ring can ask
  cx.view = view;
  view.refreshGit = () => {}; // spaces-plus: its git reading answers later, and redraws for its own reasons
  await new Promise((r) => setTimeout(r, 0)); // what init started (spaces-plus asks for its machines) has answered
  cx.notified = 0;
  return cx;
}

describe("spaces-plus: a space it hasn't seen yet, ring up to date", () => {
  const fresh = async () => {
    const cx = await stale("spaces-plus");
    Object.assign(cx, { focus: true }); // is_focused matches ringed (true)
    cx.view.seen = new Set(); // the space the stand-in lists ("new") is unseen
    return cx;
  };
  test("hidden: no redraw", async () => {
    sidebar = { size: { px: 268 }, hidden: true };
    const cx = await fresh();
    cx.every(250);
    expect(cx.notified).toBe(0);
    expect(cx.view.born.new).toBeDefined(); // the rest of checkNew still runs
  });
  test("showing: a redraw", async () => {
    sidebar = { size: { px: 268 } };
    const cx = await fresh();
    cx.every(250);
    expect(cx.notified).toBeGreaterThan(0);
  });
});

// Folded, it draws none of its rows but is still drawn: each draw must find out what's new, or the check never stops.
test("spaces-plus, folded: a space made then is asked for once drawn, and not again", async () => {
  sidebar = { size: { px: 268 } };
  stand.herdr.shared = (k) => ({ "sidebar.folds": { spaces: true } })[k];
  const cx = await stale("spaces-plus"), view = cx.view;
  Object.assign(view, { ringed: false, git: { '[null,"/r/new"]': null } }); // its git is known: it needn't wait for it
  stand.herdr.spaces = () => [{ id: "new", folder: "/r/new", tabs: [] }, { id: "newer", folder: "/r/new", tabs: [] }];
  cx.every(250);
  expect(cx.notified).toBe(1);
  view.render(cx);
  for (let checks = 0; checks < 3; checks++) cx.every(250);
  expect([cx.notified, view.rows.map((r) => r.w.id)]).toEqual([1, ["new", "newer"]]);
});

// A side panel hidden (or showing another panel) isn't drawn either: its copy's ring check, which shared/keyboard.js's
// holder runs, must not ask for a redraw then (not yet drawn, it would ask on every check).
const PANELS = { "agent-graph": ["./agent-graph/main.js", "graph"], "agent-kanban": ["./agent-kanban/main.js", "kanban"], "files-plus": ["./files-plus/main.js", "files"], usage: ["./usage/main.js", "usage"], "pr-review": ["./pr-review/main.js", "prs"] };
for (const [name, [file, block]] of Object.entries(PANELS)) {
  test(`${name}'s panel copy: one ring check, which never asks while hidden, and no keyboard as it loads`, async () => {
    const { default: View } = await import(file);
    Object.assign(stand.herdr, { props: () => ({ panel: true }), exec: () => new Promise(() => {}), // what it reads never answers
      layout: () => ({ id: "root", children: [{ id: "panel", hidden: true, children: [{ id: "panel-body", active: block }] }] }) });
    const view = Object.create(View.prototype), cx = initCx(), real = globalThis.window;
    let took = 0; // a panel copy loading doesn't take the keyboard (only the holder hands it over)
    cx.focus_handle = () => ({ is_focused: () => cx.focus, focus: () => { took++; } });
    globalThis.window = { viewport_size: () => ({ width: 2000, height: 1000 }) }; // GPUI's: pr-review sizes its window
    stand.input = textBox(cx); // pr-review's comment boxes
    try { view.init({}, cx); } finally { globalThis.window = real; stand.input = null; }
    await new Promise((r) => setTimeout(r, 0));
    cx.notified = 0;
    for (let checks = 0; checks < 8; checks++) cx.every(250); // 2 s
    expect([cx.timers.filter((t) => t.ms === 250).length, cx.notified, took]).toEqual([1, 0, 0]);
  });
}

for (const name of Object.keys(SECTIONS)) {
  describe(name, () => {
    // Ports looks for the System popup's request too, but only while hidden, so it always asks.
    test(`with nothing to redraw, its check ${name === "ports" ? "asks layout() once" : "never asks layout()"}`, async () => {
      for (const now of [{ size: { px: 268 } }, { size: { px: 268 }, hidden: true }]) {
        sidebar = now;
        const cx = await stale(name), { layout } = stand.herdr;
        cx.focus = true; // as it believes
        let asked = 0;
        stand.herdr.layout = () => { asked++; return layout(); };
        cx.every(250);
        stand.herdr.layout = layout;
        expect([asked, cx.notified]).toEqual([name === "ports" ? 1 : 0, 0]);
      }
    });
    test("hidden with the sidebar: its check never asks for a redraw", async () => {
      sidebar = { size: { px: 268 }, hidden: true };
      const cx = await stale(name);
      cx.every(250);
      expect(cx.notified).toBe(0);
    });
    test("showing: a ring out of date asks for a redraw", async () => {
      sidebar = { size: { px: 268 } };
      const cx = await stale(name);
      cx.every(250);
      expect(cx.notified).toBeGreaterThan(0);
    });
    test("a layout with no sidebar node counts as showing", async () => {
      const cx = await stale(name);
      cx.every(250);
      expect(cx.notified).toBeGreaterThan(0);
    });
  });
}
