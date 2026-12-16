// Showing the sidebar ends the Git panel's full size: the real tabs-plus (its init(), commands and draws) with PR
// review's real button, which sends tabs-plus.wide, and stand-ins for Herdr's modules (mods/stand-ins.js). Every run()
// and setShared() counts at once, in order, but layout() and shared() can each be some draws behind (late), as in
// Herdr. Except for the order in which things are done, only where it all ends is checked.
import { describe, test, expect, beforeEach, afterEach, setSystemTime } from "bun:test";
import { stand, colors, initCx } from "./stand-ins.js";
import { byId, val, tick } from "./sidebar-setup.js";
const { default: Tabs } = await import("./tabs-plus/main.js");
const { default: PrReview } = await import("./pr-review/main.js");
globalThis.localStorage ??= { getItem: () => null, setItem() {} };

const DRAW = 16, SETTLED = 12; // ms a draw, and draws for everything to land
const SIDE = 300, OWN = 860, DRAGGED = 640; // px: the sidebar, PRs' usual width, and what it was dragged to just before full size
const FULL_TIP = "Full size, beside the agent", BACK_TIP = "Back to the panel";
const WAYS = [["⌘B, or the show button", "rail", "spaces-plus"], ["⌘⇧I, or \"N needs you\"", "attention", "inbox"]];
const LATE = [0, 1, 3].flatMap((layout) => [0, 1, 3].map((shared) => ({ layout, shared })));
// now: how things are. past: how they were at each draw. log: each key shared and command run, in order. sent: the
// commands tabs-plus hasn't had yet.
let now, past, late, width, tabs, pr, cx, next, log, sent, realWindow;
const seen = (behind) => (behind ? past.at(-behind) ?? past[0] : now);
const put = (id, to) => { now = { ...now, [id]: { ...now[id], ...to } }; };
const COMMANDS = {
  "layout.hide": ({ id }) => id in now && put(id, { hidden: true }),
  "layout.show": ({ id }) => id in now && put(id, { hidden: false }),
  "layout.resize": ({ id, px }) => put(id, { px }),
};
const layout = () => {
  const { sidebar, panel, body } = seen(late.layout), node = (id, n, more) => ({ id, size: { px: n.px }, ...(n.hidden && { hidden: true }), ...more });
  return { id: "root", children: [node("sidebar", sidebar),
    node("panel", panel, { children: [{ id: "panel-body", active: body.active, children: [{ id: "files" }, { id: "prs" }, { id: "usage" }] }] })] };
};
const startTabs = () => { tabs = Object.create(Tabs.prototype); tabs.init({}, cx); };
const startPr = () => { pr = Object.assign(Object.create(PrReview.prototype), { zoom: 1, panel: true }); };

async function start({ behind = { layout: 0, shared: 0 }, w = 2000, wide = false, ...over } = {}) {
  now = { sidebar: { px: SIDE }, panel: { px: DRAGGED }, body: { active: "prs" }, shared: { "sidebar.width": SIDE, "tabs-plus.wide": wide }, ...over };
  past = [now]; late = behind; width = w; log = []; sent = [];
  stand.herdr = { layout, shared: (k) => seen(late.shared).shared[k], setShared: (k, v) => { if (!k.startsWith("welcome.")) log.push(k); put("shared", { [k]: v }); },
    run: (name, args) => { log.push([name, args]); COMMANDS[name]?.(args); if (name.startsWith("tabs-plus.")) sent.push(name.slice(10)); },
    nextCommand: () => new Promise((r) => { next = r; }), setAgentOrder() {}, theme: () => colors, panes: () => [], machines: () => [],
    spaces: () => [{ id: "s1", active: true, tabs: [] }], focused: () => ({ pane: "p1" }), window: () => ({ platform: "linux" }),
    settings: () => ({ zoom: 1 }), keys: () => [], agents: () => [], terminals: () => [] };
  cx = Object.assign(initCx(), { sleep: () => new Promise(() => {}) });
  startTabs();
  if (wide) { tabs.wideFrom = { px: OWN, hid: true }; put("shared", { "tabs-plus.wide": true }); } // full size since (init() ends it)
  startPr();
  await settle();
  log = [];
}
// What's been sent to tabs-plus arrives, with no draw between.
const arrive = async () => { while (sent.length) { next(sent.shift()); await tick(); } };
const command = async (name) => { sent.push(name); await arrive(); };
const settle = async () => {
  for (let i = 0; i < SETTLED; i++) { past = [...past, now]; tabs.render(cx); await arrive(); setSystemTime(Date.now() + DRAW); }
  setSystemTime(Date.now() + 1000); // the next press counts
};
const button = () => byId(pr.header(colors, null, "list"), "pr-widen");
const press = async () => { val(button(), "on_click")({}, cx); await arrive(); await settle(); };
const ends = () => ({ panel: now.panel.px, sidebar: now.sidebar.hidden ? "hidden" : "shown", wide: now.shared["tabs-plus.wide"], button: val(button(), "tooltip") });
const terminal = () => width - 25 - now.panel.px - (now.sidebar.hidden ? 0 : now.sidebar.px);
const resizes = () => log.filter(([name, a]) => name === "layout.resize" && a.id === "panel").map(([, a]) => a.px);
const atFull = (w = width) => ({ panel: w - 25 - SIDE, sidebar: "hidden", wide: true, button: BACK_TIP });

beforeEach(() => {
  realWindow = globalThis.window;
  globalThis.window = { viewport_size: () => ({ width, height: 1000 }) };
  setSystemTime(new Date());
});
afterEach(() => { setSystemTime(); globalThis.window = realWindow; });

const FULL_SIZE = { wide: true, sidebar: { px: SIDE, hidden: true }, panel: { px: 2000 - 25 - SIDE } };

test.each(WAYS)("%s: it ends full size and makes the panel smaller before anything shows", async (_way, name, section) => {
  await start(FULL_SIZE);
  tabs.widths = { prs: 700 };
  await command(name);
  expect(log).toEqual(["sidebar.shown", "tabs-plus.wide", ["layout.resize", { id: "panel", px: 700 }], "emergence.opened",
    ...["brand", "spaces", "sidebar-footer"].map((id) => ["layout.show", { id }]), ["layout.resize", { id: "sidebar", px: SIDE }], ["layout.show", { id: "sidebar" }]]);
  expect([now.shared["tabs-plus.wide"], now.shared["emergence.opened"].id]).toEqual([false, section]);
});

test.each([
  ["with full size off", "rail", { wide: false }, false],
  ["with another panel showing", "rail", { body: { active: "usage" } }, true],
  ["with the panel hidden", "rail", { panel: { ...FULL_SIZE.panel, hidden: true } }, true],
  ["from tabs-plus.show", "show", {}, true],
])("%s, the panel isn't resized as the sidebar is shown", async (_when, name, over, ended) => {
  await start({ ...FULL_SIZE, ...over });
  await command(name);
  expect([resizes(), log.includes("tabs-plus.wide"), now.shared["tabs-plus.wide"], now.sidebar.hidden]).toEqual([[], ended, false, false]);
});

test.each(["changes", "prs"])("with the Git panel on %s: its key from Changes leaves it full size, and showing the sidebar ends that", async (tab) => {
  await start();
  now = { ...now, shared: { ...now.shared, "git.last": tab } };
  Object.assign(pr, { tab, changesPane: { cur: null } });
  await press();
  expect(ends()).toEqual(atFull());
  if (tab === "changes") {
    await command("prs");
    await settle();
    expect([ends(), now.shared["git.tab"].tab]).toEqual([atFull(), "prs"]);
  }
  await command("rail");
  await settle();
  expect(ends()).toEqual({ panel: OWN, sidebar: "shown", wide: false, button: FULL_TIP });
});

describe("where it ends, with layout() and shared() each 0, 1 or 3 draws late", () => {
  test.each(WAYS)("%s at full size: PRs has its usual width, and the next press goes to full size, then back to that", async (_way, name) => {
    for (const behind of LATE) for (const w of [2000, 2600]) { // 2600: wider since it went full
      await start({ behind });
      await press();
      width = w;
      await command(name);
      await settle();
      expect([behind, ends(), terminal() >= 200]).toEqual([behind, { panel: OWN, sidebar: "shown", wide: false, button: FULL_TIP }, true]);
      await press();
      expect([behind, ends()]).toEqual([behind, atFull()]);
      await press();
      expect([behind, ends()]).toEqual([behind, { panel: OWN, sidebar: "shown", wide: false, button: FULL_TIP }]);
    }
  });
  test.each(WAYS)("%s, with too little room for PRs' usual width beside the sidebar: it's as wide as fits", async (_way, name) => {
    for (const behind of LATE) {
      await start({ behind, w: 1200 });
      await press();
      expect([behind, ends()]).toEqual([behind, atFull()]);
      await command(name);
      await settle();
      expect([behind, ends(), terminal()]).toEqual([behind, { panel: 1200 - SIDE - 25 - 200, sidebar: "shown", wide: false, button: FULL_TIP }, 200]);
    }
  });
  test("opened and then closed again: it stays closed, PRs has its usual width, and so it does after another full size and back", async () => {
    for (const behind of LATE) {
      await start({ behind });
      await press();
      for (const _ of "12") { await command("rail"); await settle(); }
      const closed = { panel: OWN, sidebar: "hidden", wide: false, button: FULL_TIP };
      expect([behind, ends()]).toEqual([behind, closed]);
      await press();
      expect([behind, ends()]).toEqual([behind, atFull()]);
      await press();
      expect([behind, ends()]).toEqual([behind, closed]);
    }
  });
  test("a normal full size and back, twice, with the sidebar open or hidden first: both are as they were, and the keyboard isn't moved", async () => {
    for (const behind of LATE) for (const hidden of [false, true]) {
      await start({ behind, sidebar: { px: SIDE, hidden } });
      for (const _ of "12") {
        await press();
        expect([behind, ends()]).toEqual([behind, atFull()]);
        await press();
        expect([behind, ends()]).toEqual([behind, { panel: DRAGGED, sidebar: hidden ? "hidden" : "shown", wide: false, button: FULL_TIP }]);
      }
      expect([resizes(), log.includes("emergence.opened"), log.filter(([name]) => name === "pane.focus")]).toEqual([[1675, DRAGGED, 1675, DRAGGED], false, []]);
    }
  });
});

describe("a reload at full size", () => {
  test("tabs-plus, which ends it as it starts: the width stays until the sidebar is shown", async () => {
    await start();
    await press();
    startTabs();
    await settle();
    expect(ends()).toEqual({ ...atFull(), wide: false, button: FULL_TIP });
    await command("rail");
    await settle();
    expect(ends()).toEqual({ panel: OWN, sidebar: "shown", wide: false, button: FULL_TIP });
  });
  test("PR review: it's still full size, and the next press goes back", async () => {
    await start();
    await press();
    startPr();
    await settle();
    expect(ends()).toEqual(atFull());
    await press();
    expect(ends()).toEqual({ panel: DRAGGED, sidebar: "shown", wide: false, button: FULL_TIP });
  });
});

test("pr-widen is hidden while tabs-plus.mainHidden is true and shown when false", async () => {
  await start();
  expect(button()).toBeDefined();
  put("shared", { "tabs-plus.mainHidden": true });
  expect(button()).toBeUndefined();
  put("shared", { "tabs-plus.mainHidden": false });
  expect(button()).toBeDefined();
});
