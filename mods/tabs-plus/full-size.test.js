// The Git panel's full size (tabs-plus.wide), through the real Tabs view, with stand-ins for Herdr's modules
// (mods/stand-ins.js). As in Herdr, layout() doesn't change when wide() runs a command: lands() moves it by hand, when
// Herdr would have caught up. HIDE and SHOW are what tabs-plus runs to hide and show the sidebar.
import { describe, test, expect, beforeEach, afterEach, setSystemTime } from "bun:test";
import { stand } from "../stand-ins.js";
import { tick } from "../sidebar-setup.js";
const { default: Tabs } = await import("./main.js");
globalThis.localStorage ??= { getItem: () => null, setItem() {} };

const START = Date.now(), LATER = 5000; // LATER: long after layout() has caught up
// calls: what the last press ran; wrote: the keys it shared. shut: the panel is hidden; active: panel-body's block.
let sidebar, panel, shut, active, zoom, saved, calls, wrote, view, next, realWindow;
const cx = { spawn: (f) => f(cx), timer: { every() {} }, sleep: () => new Promise(() => {}), notify() {} };
const lands = (to) => { if ("sidebar" in to) sidebar = to.sidebar; if ("panel" in to) panel = to.panel; };
const clock = (ms) => setSystemTime(START + ms);
const press = () => { calls = []; wrote = []; view.wide(); return calls; };
const command = async (name) => { calls = []; wrote = []; next(name); await tick(); };
const resize = (px) => ["layout.resize", { id: "panel", px }];
const HIDE = [["layout.hide", { id: "sidebar" }]];
const SHOW = [...["brand", "spaces", "sidebar-footer"].map((id) => ["layout.show", { id }]), ["layout.resize", { id: "sidebar", px: 300 }], ["layout.show", { id: "sidebar" }]];
const OPEN = { size: { px: 300 } }, HIDDEN = { size: { px: 300 }, hidden: true };
const FULL = 1675; // 2000 - 25 - the sidebar's 300, which the terminal keeps

beforeEach(() => {
  realWindow = globalThis.window;
  globalThis.window = { viewport_size: () => ({ width: 2000, height: 1000 }) }; // GPUI's
  clock(0);
  sidebar = OPEN; panel = 860; shut = false; active = "prs"; zoom = 1; saved = {}; calls = []; wrote = [];
  stand.herdr = {
    layout: () => ({ id: "root", children: [...(sidebar ? [{ id: "sidebar", ...sidebar }] : []),
      { id: "panel", size: { px: panel }, ...(shut && { hidden: true }), children: [{ id: "panel-body", active, children: [{ id: "kanban" }, { id: "files" }, { id: "prs" }, { id: "usage" }] }] }] }),
    shared: (k) => saved[k], setShared: (k, v) => { saved[k] = v; if (!k.startsWith("welcome.")) wrote.push(k); },
    run: (...a) => { calls.push(a); if (a[1]?.id === "panel") calls.wide = Boolean(view.wideFrom); }, // what remember() and the clamp read as the panel resizes
    settings: () => ({ zoom }), nextCommand: () => new Promise((r) => { next = r; }),
  };
  view = Object.create(Tabs.prototype);
  view.init({}, cx);
});
afterEach(() => { setSystemTime(); globalThis.window = realWindow; });

test("it does nothing unless the panel is showing with a wide panel in it, and its command does the press", async () => {
  for (const [hidden, block] of [[true, "prs"], [false, "usage"]]) {
    shut = hidden; active = block;
    await command("wide");
    expect([calls, wrote, view.wideFrom]).toEqual([[], [], null]);
  }
  shut = false; active = "prs";
  await command("wide");
  expect([calls, saved["tabs-plus.wide"]]).toEqual([[...HIDE, resize(FULL)], true]);
});

describe("full size and back", () => {
  test("an open sidebar is hidden, the terminal keeps its width, and back puts both back", () => {
    expect([...press()]).toEqual([...HIDE, resize(FULL)]);
    expect([calls.wide, saved["tabs-plus.wide"]]).toEqual([true, true]);
    lands({ sidebar: HIDDEN, panel: FULL }); clock(LATER);
    expect([...press()]).toEqual([resize(860), ...SHOW]);
    expect([calls.wide, saved["tabs-plus.wide"]]).toEqual([false, false]);
  });
  test("at 120% the window's width is in layout px", () => {
    zoom = 1.2;
    expect([...press()]).toEqual([...HIDE, resize(1667 - 25 - 300)]);
  });
  test("one already hidden stays hidden: the terminal gets the width it opens at (268 when the saved one is too narrow)", () => {
    for (const [width, term] of [[330, 330], [48, 268], [undefined, 268]]) {
      lands({ sidebar: HIDDEN, panel: 860 }); saved["sidebar.width"] = width;
      expect([...press()]).toEqual([resize(2000 - 25 - term)]);
      lands({ panel: 2000 - 25 - term }); clock(Date.now() - START + LATER);
      expect([...press()]).toEqual([resize(860)]);
      clock(Date.now() - START + LATER);
    }
  });
  test("a folded one is left to render(), which hides it, on the way there and back", () => {
    for (const px of [199, 48]) {
      lands({ sidebar: { size: { px } }, panel: 860 }); saved["sidebar.width"] = 330;
      expect([...press()]).toEqual([resize(2000 - 25 - 330)]);
      lands({ sidebar: { size: { px }, hidden: true }, panel: 1645 }); clock(Date.now() - START + LATER); // render hid it
      expect([...press()]).toEqual([resize(860)]);
      clock(Date.now() - START + LATER);
    }
  });
  test("a layout with no sidebar, or one that has lost it since, only resizes the panel", () => {
    sidebar = undefined;
    expect([...press()]).toEqual([resize(2000 - 25 - 268)]);
    lands({ panel: 1707 }); clock(LATER);
    expect([...press()]).toEqual([resize(860)]);
    lands({ sidebar: OPEN, panel: 860 }); clock(2 * LATER);
    press();
    lands({ sidebar: undefined, panel: FULL }); clock(3 * LATER);
    expect([...press()]).toEqual([resize(860)]);
  });
});

describe("at full size, the person showed the sidebar: back only resizes the panel", () => {
  beforeEach(() => {
    press();
    lands({ sidebar: HIDDEN, panel: FULL });
  });
  test("another way, not through tabs-plus", () => { clock(500); sidebar = OPEN; expect([...press()]).toEqual([resize(860)]); });
  test("and is dragging it narrow, so tabs-plus is about to hide it", () => { clock(500); sidebar = { size: { px: 199 } }; expect([...press()]).toEqual([resize(860)]); });
});

describe("the person showed the sidebar, which ends full size: the next press goes to full size", () => {
  beforeEach(() => {
    press();
    lands({ sidebar: HIDDEN, panel: FULL });
  });
  const shows = async () => { await command("rail"); lands({ sidebar: OPEN, panel: 860 }); }; // ⌘B
  test("with ⌘B", async () => { clock(LATER); await shows(); expect([...press()]).toEqual([...HIDE, resize(FULL)]); });
  test("with ⌘B, at once", async () => { clock(100); await shows(); clock(500); expect([...press()]).toEqual([...HIDE, resize(FULL)]); });
  test("and hid it again: now it's theirs", async () => { clock(LATER); await shows(); clock(LATER + 2000); sidebar = HIDDEN; expect([...press()]).toEqual([resize(FULL)]); });
});

describe("a press within 500 ms of the last one that counted is ignored", () => {
  const ignored = () => { const wide = saved["tabs-plus.wide"]; expect([...press()]).toEqual([]); expect(wrote).toEqual([]); expect(saved["tabs-plus.wide"]).toBe(wide); };
  test("after going full: at 499 ms it stays full size, at 500 ms it goes back", () => {
    press();
    lands({ sidebar: HIDDEN, panel: FULL }); clock(499);
    ignored();
    expect(view.wideFrom).toBeTruthy();
    clock(500);
    expect([...press()]).toEqual([resize(860), ...SHOW]);
  });
  test("after going back: at 499 ms it stays back, at 500 ms it goes full, and the next back restores the panel and the sidebar", () => {
    press();
    lands({ sidebar: HIDDEN, panel: FULL }); clock(LATER);
    press();
    lands({ sidebar: OPEN, panel: 860 }); clock(LATER + 499);
    ignored();
    expect(view.wideFrom).toBeFalsy();
    clock(LATER + 500);
    expect([...press()]).toEqual([...HIDE, resize(FULL)]);
    lands({ sidebar: HIDDEN, panel: FULL }); clock(LATER + 1000);
    expect([...press()]).toEqual([resize(860), ...SHOW]);
  });
  test("an ignored press doesn't restart the 500 ms", () => {
    press();
    lands({ sidebar: HIDDEN, panel: FULL }); clock(400);
    ignored();
    clock(500);
    expect([...press()]).toEqual([resize(860), ...SHOW]);
  });
  test("full, back, full, back, 500 ms apart: our own show doesn't end the next full size", () => {
    press();
    lands({ sidebar: HIDDEN, panel: FULL }); clock(500);
    press();
    lands({ sidebar: OPEN, panel: 860 }); clock(1000);
    press();
    lands({ sidebar: HIDDEN, panel: FULL }); clock(1500);
    expect([...press()]).toEqual([resize(860), ...SHOW]);
  });
  test("the first press counts whatever the clock says, and so does one after the clock was set back", () => {
    setSystemTime(new Date(100));
    expect([...press()]).toEqual([...HIDE, resize(FULL)]);
    lands({ sidebar: HIDDEN, panel: FULL }); clock(0);
    expect([...press()]).toEqual([resize(860), ...SHOW]);
    lands({ sidebar: OPEN, panel: 860 }); clock(-LATER);
    expect([...press()]).toEqual([...HIDE, resize(FULL)]);
  });
});

describe("any other press goes by layout() alone", () => {
  test("a panel dragged and a sidebar hidden since the last back are kept", () => {
    press();
    lands({ sidebar: HIDDEN, panel: FULL }); clock(500);
    press();
    lands({ sidebar: HIDDEN, panel: 700 }); clock(1000);
    expect([...press()]).toEqual([resize(FULL)]); // the terminal gets the sidebar's last open width
    lands({ panel: FULL }); clock(1500);
    expect([...press()]).toEqual([resize(700)]);
  });
});

test("kanban also supports tabs-plus.wide full size and back", async () => {
  active = "kanban";
  await command("wide");
  expect(calls).toEqual([...HIDE, resize(FULL)]);
  expect(saved["tabs-plus.wide"]).toBe(true);
  lands({ sidebar: HIDDEN, panel: FULL }); clock(LATER);
  await command("wide");
  expect(calls).toEqual([resize(860), ...SHOW]);
  expect(saved["tabs-plus.wide"]).toBe(false);
});

test("files also supports tabs-plus.wide full size and back", async () => {
  active = "files";
  await command("wide");
  expect(calls).toEqual([...HIDE, resize(FULL)]);
  expect(saved["tabs-plus.wide"]).toBe(true);
  lands({ sidebar: HIDDEN, panel: FULL }); clock(LATER);
  await command("wide");
  expect(calls).toEqual([resize(860), ...SHOW]);
  expect(saved["tabs-plus.wide"]).toBe(false);
});
