// tabs-plus's panel keys and buttons with stand-ins for Herdr's modules (mods/stand-ins.js).
import { test, expect, beforeEach, afterEach, describe } from "bun:test";
import { stand, colors } from "../stand-ins.js";
import { all, byId, inside, val, words } from "../sidebar-setup.js";
import { OVER } from "./keyboard-lib.js";
import { taskOf } from "../inbox/task.js";
const { default: Tabs } = await import("./main.js");

const PANEL_IDS = ["files", "prs", "kanban", "graph", "excalidraw", "usage"];

// saved: what shared()/setShared() use. calls: every run() as [name] or [name, args]. orders: every setAgentOrder().
// sidebar: the layout's sidebar node (none by default). queue: the commands nextCommand hands out.
let ran, set, panel, body, saved, calls, orders, told, sidebar, queue, agentList, terminalList;
const cx = { spawn: (f) => f(cx), timer: { every() {} }, sleep: () => new Promise(() => {}), notify() {} };
globalThis.localStorage ??= { getItem: () => null, setItem() {} };
beforeEach(() => {
  ran = []; set = []; saved = {}; calls = []; orders = []; told = []; sidebar = undefined; queue = []; agentList = []; terminalList = [];
  panel = { id: "panel", hidden: true, size: { px: 400 } };
  body = { id: "panel-body", active: "files", children: ["files", "usage"].map((id) => ({ id })) };
  stand.said = [];
  stand.herdr = { run: (name, args) => { ran.push([name, ...Object.values(args ?? {})].join(" ")); calls.push(args ? [name, args] : [name]); },
    setShared: (k, v) => { saved[k] = v; if (!k.startsWith("welcome.")) set.push([k, v?.id]); }, shared: (k) => saved[k], // welcome ticks: their own test
    layout: () => ({ id: "root", children: [...(sidebar ? [{ id: "sidebar", ...sidebar }] : []), { ...panel, children: [body] }] }),
    nextCommand: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise(() => {})),
    setAgentOrder: (o) => orders.push(o), notify: (n) => told.push(n.title),
    theme: () => colors, spaces: () => [{ id: "s", tabs: [{ id: "t1", changed_at: 1 }, { id: "t2", changed_at: 9 }] }], panes: () => [], machines: () => [],
    focused: () => undefined, window: () => ({ platform: "linux" }), settings: () => ({ zoom: 1 }), keys: () => [{ action: "tabs-plus.rail", keys: "cmd-b" }],
    agents: () => agentList, terminals: () => terminalList };
});
const view = () => { const v = Object.create(Tabs.prototype); v.init({}, cx); return v; };
const drawWith = (side, v = view()) => { sidebar = side; calls.length = 0; v.render(cx); return [...calls]; };
let made; // the view callsFor started, with `more` set before the command arrives
const callsFor = async (command, side, more = {}) => {
  sidebar = side; queue = [command]; calls.length = 0;
  made = Object.assign(view(), more);
  await new Promise((r) => setTimeout(r, 0));
  return [...calls];
};
const saidWith = (side, blocked) => {
  agentList = Array.from({ length: blocked }, (_x, i) => ({ address: `a${i}`, status: "blocked", tab: "t1" }));
  stand.said = [];
  drawWith(side);
  return [...stand.said];
};
function open(...how) {
  const tabs = Object.create(Tabs.prototype);
  Object.assign(tabs, { remember() {}, widthOf: () => 400 });
  ran.length = set.length = 0;
  tabs.toggle(...how);
  return { sent: ran.filter((r) => !r.startsWith("layout.")), set: [...set], shown: ran.includes("layout.show panel") };
}

test("opening Usage signals it to take the keyboard", () => {
  expect(open("usage")).toEqual({ sent: [], set: [["emergence.opened", "usage"]], shown: true });
});

test("restoring a saved Side selection closes the panel instead of relaunching it", () => {
  stand.herdr.spaces = () => [{ id: "s", active: true, tabs: [] }];
  panel.hidden = false;
  body.children.push({ id: "side" }); // even if the live layout still has the old block during reload
  const v = Object.assign(view(), { panels: { s: "side" } });
  v.render(cx);
  expect(calls).toEqual([["layout.hide", { id: "panel" }]]);
  expect(saved["emergence.opened"]).toBeUndefined();
});

describe("the Git panel (block prs)", () => {
  const SIDE = { size: { px: 268 } }, HIDE = ["layout.hide", { id: "panel" }];
  const showing = (id, last) => { panel.hidden = !id; body.active = id ?? "files"; if (last) saved["git.last"] = last; };
  const shown = (id, px) => [["layout.select", { stack: "panel-body", child: id }], ["layout.resize", { id: "panel", px }], ["layout.show", { id: "panel" }]];
  let real;
  beforeEach(() => {
    real = globalThis.window;
    globalThis.window = { viewport_size: () => ({ width: 2000, height: 1000 }) }; // GPUI's
    body.children = ["files", "graph", "prs"].map((id) => ({ id }));
  });
  afterEach(() => { globalThis.window = real; });

  test("its key opens it on Pull requests, whichever tab it was on, asking before it shows", async () => {
    for (const [from, last] of [[null, "changes"], ["files", "changes"], [null, undefined]]) {
      saved = {};
      showing(from, last);
      const { run } = stand.herdr, asked = [];
      stand.herdr.run = (...a) => { asked.push(saved["git.tab"]?.tab); run(...a); };
      expect(await callsFor("prs", SIDE)).toEqual(shown("prs", 860));
      stand.herdr.run = run;
      expect([asked, saved["git.tab"], saved["emergence.opened"].id]).toEqual([["prs", "prs", "prs"], { tab: "prs", at: expect.any(Number) }, "prs"]);
    }
  });
  test("its key on Changes asks for Pull requests and gives the panel the keyboard, resizing nothing, at full size too", async () => {
    for (const wide of [null, { px: 640, hid: true }]) {
      saved = {};
      showing("prs", "changes");
      expect(await callsFor("prs", SIDE, { wideFrom: wide })).toEqual([]);
      expect([saved["git.tab"], saved["emergence.opened"].id, made.wideFrom, saved["git.last"]]).toEqual([{ tab: "prs", at: expect.any(Number) }, "prs", wide, "changes"]);
    }
  });
  test("its key on Pull requests closes it, and asks for nothing", async () => {
    for (const last of ["prs", undefined]) {
      saved = {};
      showing("prs", last);
      expect(await callsFor("prs", SIDE)).toEqual([HIDE]);
      expect([saved["git.tab"], saved["emergence.opened"]]).toEqual([undefined, undefined]);
    }
  });
  test("its button opens and closes it on its last tab", () => {
    for (const last of ["changes", "prs", "log", undefined]) for (const on of [false, true]) {
      saved = {};
      showing(on && "prs", last);
      stand.clicks = {};
      view().render(cx);
      calls.length = 0;
      stand.clicks["panel-prs"]();
      expect([last, calls, saved["git.tab"], saved["git.last"]]).toEqual([last, on ? [HIDE] : shown("prs", 860), undefined, last]);
    }
  });
  test("its button is Git, with Lucide's git-graph and its key in the tooltip; Herdr's Changes has no button, even in a layout that has it", async () => {
    stand.herdr.keys = () => [{ action: "tabs-plus.prs", keys: "cmd-shift-r" }, { action: "tabs-plus.changes", keys: "cmd-shift-g" }];
    body.children = ["files", "changes", "graph", "prs"].map((id) => ({ id }));
    showing("prs");
    const root = view().render(cx), button = (id) => byId(root, `panel-${id}`), icon = (id) => inside(button(id))[0].calls[0];
    expect([val(button("prs"), "tooltip"), words(button("prs")), icon("prs")]).toEqual(["Git (Win+Shift+R)", ["Git"], ["svg", "mods/tabs-plus/git-graph.svg"]]);
    expect([button("files") !== undefined, button("changes")]).toEqual([true, undefined]);
    const svg = await Bun.file(new URL("./git-graph.svg", import.meta.url)).text();
    expect(svg).toContain('<circle cx="5" cy="6" r="3"/><path d="M5 9v6"/><circle cx="5" cy="18" r="3"/><path d="M12 3v18"/><circle cx="19" cy="6" r="3"/><path d="M16 15.7A9 9 0 0 0 19 9"/></svg>');
  });
  test("tabs-plus.git-changes (⌘⇧G) opens it on Changes, switches to Changes from Pull requests, and closes it on Changes", async () => {
    for (const [from, last, want] of [[null, "prs", shown("prs", 860)], ["files", undefined, shown("prs", 860)], ["prs", "prs", []]]) {
      saved = {};
      showing(from, last);
      expect(await callsFor("git-changes", SIDE)).toEqual(want);
      expect([saved["git.tab"], saved["emergence.opened"].id]).toEqual([{ tab: "changes", at: expect.any(Number) }, "prs"]);
    }
    saved = {};
    showing("prs", "changes");
    expect(await callsFor("git-changes", SIDE)).toEqual([HIDE]);
    expect([saved["git.tab"], saved["emergence.opened"]]).toEqual([undefined, undefined]);
  });
  test("a space saved on Herdr's old Changes opens closed, and one saved on prs on the Git panel's last tab", () => {
    for (const [id, want] of [["changes", []], ["prs", shown("prs", 860)]]) {
      saved = { "git.last": "changes" };
      showing(null);
      stand.herdr.spaces = () => [{ id: "s", active: true, tabs: [] }];
      const v = Object.assign(view(), { space: "s0", panels: { s: id } });
      expect([drawWith(SIDE, v), saved["git.tab"], saved["git.last"]]).toEqual([want, undefined, "changes"]);
    }
  });
  test("both tabs have the panel's one saved width, and full size is never saved as it", () => {
    for (const last of ["changes", "prs"]) for (const [wide, width] of [[false, 640], [true, 700]]) for (const key of [false, true]) {
      saved = {};
      showing("prs", last);
      panel.size = { px: 640 };
      const v = Object.assign(view(), { widths: { prs: 700 }, wideFrom: wide ? { px: 640, hid: true } : null });
      v.toggle("prs", key);
      expect([last, v.widths]).toEqual([last, { prs: width }]);
    }
  });
  test("keys.json: ⌘⇧G opens the Git panel's Changes; the layout has no Herdr Changes, and its other panels in order", async () => {
    const read = async (path) => JSON.parse(await Bun.file(new URL(`../../${path}`, import.meta.url)).text());
    const keys = (await read("keys.json"))["layout:emergence"], layout = await read("layouts/emergence.json");
    const blocks = JSON.stringify(layout), stack = (n) => n.id === "panel-body" ? n : (n.children ?? []).map(stack).find(Boolean);
    expect([keys["alt-shift-g"], keys["alt-shift-r"]]).toEqual(["tabs-plus.git-changes", "tabs-plus.prs"]);
    expect([blocks.includes('"changes"'), blocks.includes('"id":"prs","type":"block","content":{"mod":"pr-review","props":{"panel":true}}')]).toEqual([false, true]);
    expect(stack(layout).active).toBe("files");
    expect(stack(layout).children.map((c) => c.id)).toEqual(["kanban", "files", "graph", "excalidraw", "prs", "usage"]);
  });
});

test("⌘B: one press hides an open sidebar, and never moves the keyboard itself", async () => {
  saved["spaces.cursor"] = { id: "x" };
  expect(await callsFor("rail", { size: { px: 300 } })).toEqual([["layout.hide", { id: "sidebar" }]]);
  expect([saved["sidebar.width"], saved["spaces.cursor"], saved["inbox.cursor"]]).toEqual([300, null, undefined]); // inbox.cursor was already unset
});
test("⌘B: one press shows a hidden one at its last open width, and asks Spaces to take the keyboard", async () => {
  saved["sidebar.width"] = 300;
  expect(await callsFor("rail", { size: { px: 48 }, hidden: true })).toEqual([["layout.show", { id: "brand" }], ["layout.show", { id: "spaces" }],
    ["layout.show", { id: "sidebar-footer" }], ["layout.resize", { id: "sidebar", px: 300 }], ["layout.show", { id: "sidebar" }]]);
  expect(saved["emergence.opened"]).toMatchObject({ id: "spaces-plus" });
});
test("⌘⇧I opens a hidden sidebar and asks the Inbox to take the keyboard; with it open, it sends inbox.focus as today", async () => {
  expect(await callsFor("attention", { size: { px: 268 }, hidden: true })).toContainEqual(["layout.show", { id: "sidebar" }]);
  expect(saved["emergence.opened"]).toMatchObject({ id: "inbox" });
  expect(await callsFor("attention", { size: { px: 268 } })).toEqual([["inbox.focus"]]);
});
test("hide and show never ask anyone to take the keyboard", async () => {
  await callsFor("hide", { size: { px: 268 } });
  await callsFor("show", { size: { px: 268 }, hidden: true });
  expect(saved["emergence.opened"]).toBeUndefined();
  expect(calls).toContainEqual(["layout.show", { id: "sidebar" }]);
});
test("hide on a hidden sidebar and show on an open one do nothing", async () => {
  expect(await callsFor("hide", { size: { px: 268 }, hidden: true })).toEqual([]);
  expect(await callsFor("show", { size: { px: 268 } })).toEqual([]);
});

describe("sections folded to their headings (shared sidebar.folds)", () => {
  const hidden = { size: { px: 268 }, hidden: true }, SHOW = ["layout.show", { id: "sidebar" }];
  const wrote = (key) => set.map(([k]) => k).filter((k) => k === key).length;
  // Where each write to the folds came: before how many run()s.
  const foldedAt = () => {
    const at = [], write = stand.herdr.setShared;
    stand.herdr.setShared = (k, v) => { if (k === "sidebar.folds") at.push(calls.length); write(k, v); };
    return at;
  };
  test("⌘B with Spaces folded shows a hidden sidebar, asks no one to take the keyboard, and leaves the fold", async () => {
    saved["sidebar.folds"] = { spaces: true, ports: true };
    expect(await callsFor("rail", hidden)).toContainEqual(SHOW);
    expect([saved["emergence.opened"], typeof saved["sidebar.shown"], saved["sidebar.folds"], wrote("sidebar.folds")]).toEqual([undefined, "number", { spaces: true, ports: true }, 0]);
    expect(await callsFor("rail", { size: { px: 268 } })).toEqual([["layout.hide", { id: "sidebar" }]]);
    expect(wrote("sidebar.folds")).toBe(0);
  });
  test("⌘B with another section folded, malformed folds, or the old sidebar.folded: Spaces takes the keyboard", async () => {
    for (const folds of [{ inbox: true, ports: true }, "spaces", ["spaces"], { spaces: "yes" }, null]) {
      saved = { "sidebar.folds": folds, "sidebar.folded": { spaces: true } };
      await callsFor("rail", hidden);
      expect([saved["emergence.opened"]?.id, saved["sidebar.folds"]]).toEqual(["spaces-plus", folds]);
    }
  });
  test("⌘⇧I with the Inbox folded and the sidebar hidden unfolds it before anything is shown, even under a dialog", async () => {
    for (const over of [undefined, { at: 5, open: true }]) {
      saved = { "sidebar.folds": { inbox: true, spaces: true } };
      const at = foldedAt();
      calls.length = 0;
      queue = ["attention"];
      sidebar = hidden;
      view();
      saved[OVER] = over; // opened once this has started (starting closes an old one), before the command comes
      await new Promise((r) => setTimeout(r, 0));
      expect(calls).toContainEqual(SHOW);
      expect([saved["sidebar.folds"], at, saved["emergence.opened"].id, saved[OVER]]).toEqual([{ spaces: true }, [0], "inbox", over]);
    }
  });
  test("⌘⇧I with the Inbox open, or malformed folds, writes no fold", async () => {
    for (const folds of [undefined, { spaces: true }, "dots", { inbox: "yes" }]) {
      saved = { "sidebar.folds": folds }; set.length = 0;
      await callsFor("attention", hidden);
      expect([saved["emergence.opened"].id, wrote("sidebar.folds")]).toEqual(["inbox", 0]);
    }
  });
  test("⌘⇧I with the sidebar open, or none in the layout, leaves the fold to the Inbox's own focus", async () => {
    saved["sidebar.folds"] = { inbox: true };
    for (const side of [{ size: { px: 268 } }, undefined]) expect(await callsFor("attention", side)).toEqual([["inbox.focus"]]);
    expect(wrote("sidebar.folds")).toBe(0);
  });
  test("⌘⇧I with the Inbox folded and switched off unfolds nothing; nor do hide and show", async () => {
    saved = { "sidebar.folds": { inbox: true, spaces: true }, "sidebar.off": { inbox: true } };
    for (const side of [hidden, { size: { px: 268 } }]) await callsFor("attention", side);
    saved["sidebar.off"] = {};
    await callsFor("show", hidden);
    await callsFor("hide", { size: { px: 268 } });
    expect([saved["sidebar.folds"], wrote("sidebar.folds"), saved["emergence.opened"]]).toEqual([{ inbox: true, spaces: true }, 0, undefined]);
  });
});

describe("⌘⇧I with the Inbox off", () => {
  const sub = (address, status) => ({ address, status, state: "live", parent: "a", program: { agent: true }, cwd: "/r" });
  beforeEach(() => { saved["sidebar.off"] = { inbox: true }; });
  test("hidden: a blocked agent before a newer finished one, with no sidebar and no inbox.next", async () => {
    agentList = [{ address: "d", status: "done", tab: "t2" }, { address: "b", status: "blocked", tab: "t1" }];
    expect(await callsFor("attention", { hidden: true })).toEqual([["agent.focus", { terminal: "b" }], ["pane.focus", { terminal: "b" }]]);
  });
  test("hidden: a sub-agent's terminal is peeked at", async () => {
    terminalList = [sub("s", "blocked")];
    expect(await callsFor("attention", { hidden: true })).toEqual([["terminal.peek", { terminal: "s" }]]);
  });
  test("hidden: with none waiting it says so", async () => {
    expect(await callsFor("attention", { hidden: true })).toEqual([]);
    expect(told).toEqual(["No agent needs you"]);
  });
  test("open: it sends inbox.next as today", async () => {
    expect(await callsFor("attention", { size: { px: 268 } })).toEqual([["inbox.next"]]);
  });
});

describe("the agent order", () => {
  const blocked = (address) => ({ address, status: "blocked", tab: "t1" });
  test("hidden: set once for the same agents, again when one changes", () => {
    const v = view();
    agentList = [blocked("a")];
    drawWith({ hidden: true }, v); drawWith({ hidden: true }, v);
    expect(orders).toEqual([["a"]]);
    agentList = [blocked("a"), blocked("b")];
    drawWith({ hidden: true }, v);
    expect(orders).toEqual([["a"], ["a", "b"]]);
  });
  test("open: tabs-plus never sets it, and the next hide sets it again even if the same", () => {
    const v = view();
    agentList = [blocked("a")];
    drawWith({ hidden: true }, v);
    drawWith({ size: { px: 268 } }, v);
    expect(orders).toEqual([["a"]]);
    drawWith({ hidden: true }, v);
    expect(orders).toEqual([["a"], ["a"]]);
  });
});

describe("no sidebar node in the layout", () => {
  test("rail, hide and show do nothing at all", async () => {
    for (const c of ["rail", "hide", "show"]) expect(await callsFor(c, undefined)).toEqual([]);
    expect(saved).toEqual({});
  });
  test("attention only sends inbox.focus (inbox.next with the Inbox off), and writes nothing", async () => {
    expect(await callsFor("attention", undefined)).toEqual([["inbox.focus"]]);
    saved["sidebar.off"] = { inbox: true };
    expect(await callsFor("attention", undefined)).toEqual([["inbox.next"]]);
    expect(saved["emergence.opened"]).toBeUndefined();
  });
  test("no agent order, and neither hidden-only control, even with a blocked agent", () => {
    agentList = [{ address: "a", status: "blocked", tab: "t1" }];
    stand.clicks = {};
    expect(saidWith(undefined, 1).join()).not.toContain("need");
    expect(orders).toEqual([]);
    expect(stand.clicks["sidebar-show"]).toBeUndefined();
    expect(stand.clicks["sidebar-needs"]).toBeUndefined();
  });
});

test("an old rail or dots width is hidden once, and never saved as the open width", () => {
  const first = drawWith({ size: { px: 48 } });
  expect(first).toEqual([["layout.hide", { id: "sidebar" }]]);
  expect(saved["sidebar.width"]).toBeUndefined();
  expect(drawWith({ size: { px: 48 }, hidden: true })).toEqual([]);
});

describe("folded: hidden once each time the sidebar becomes folded", () => {
  const hides = (calls) => calls.filter(([n]) => n === "layout.hide").length;
  test("two folded draws on the same view send one hide; folded, hidden, folded again sends a second", () => {
    const v = view();
    expect(hides(drawWith({ size: { px: 48 } }, v))).toBe(1);
    expect(hides(drawWith({ size: { px: 48 } }, v))).toBe(0);
    expect(hides(drawWith({ size: { px: 48 }, hidden: true }, v))).toBe(0);
    expect(hides(drawWith({ size: { px: 20 } }, v))).toBe(1);
    expect(saved["sidebar.width"]).toBeUndefined();
  });
  test("a width of 199 counts as folded and is never saved as the open width", () => {
    expect(drawWith({ size: { px: 199 } })).toEqual([["layout.hide", { id: "sidebar" }]]);
    expect(saved["sidebar.width"]).toBeUndefined();
  });
  test("cursors already null aren't written again", () => {
    drawWith({ size: { px: 48 } });
    expect(set.filter(([k]) => k.endsWith(".cursor"))).toEqual([]);
    saved["spaces.cursor"] = { id: "x" };
    drawWith({ size: { px: 48 } });
    expect(set.filter(([k]) => k.endsWith(".cursor")).map(([k]) => k)).toEqual(["spaces.cursor"]);
  });
});

describe("an open sidebar with its top row or footer hidden (saved folded, then dragged out): each is shown, once each time", () => {
  const SHOW = { brand: ["layout.show", { id: "brand" }], footer: ["layout.show", { id: "sidebar-footer" }] };
  const block = (id, hidden) => ({ id, ...(hidden && { hidden }) }); // a shown block has no `hidden` key
  const withBlocks = (brand, footer, over = {}) => ({ size: { px: 268 }, ...over, children: [block("brand", brand), block("spaces", true), block("sidebar-footer", footer)] });
  test("both hidden: one show each, however long layout() takes to catch up, and nothing else", () => {
    const v = view();
    expect(drawWith(withBlocks(true, true), v)).toEqual([SHOW.brand, SHOW.footer]);
    expect(drawWith(withBlocks(true, true), v)).toEqual([]);
    expect(drawWith(withBlocks(false, true), v)).toEqual([]); // only the first has landed
    expect(drawWith(withBlocks(false, false), v)).toEqual([]);
    expect(set).toEqual([]);
  });
  test("only one hidden: only that one is shown", () => {
    expect(drawWith(withBlocks(true, false))).toEqual([SHOW.brand]);
    expect(drawWith(withBlocks(false, true))).toEqual([SHOW.footer]);
    expect(set).toEqual([]);
  });
  test("once both are showing, one hidden again is shown again", () => {
    const v = view();
    drawWith(withBlocks(true, true), v); drawWith(withBlocks(false, false), v);
    expect(drawWith(withBlocks(false, true), v)).toEqual([SHOW.footer]);
    expect(drawWith(withBlocks(false, true), v)).toEqual([]);
  });
  test("a sidebar hidden or folded, then open again with one still hidden: it's shown again", () => {
    for (const away of [{ hidden: true }, { size: { px: 199 } }]) {
      const v = view();
      drawWith(withBlocks(true, false), v); drawWith(withBlocks(true, false, away), v);
      expect(drawWith(withBlocks(true, false), v)).toEqual([SHOW.brand]);
      expect(drawWith(withBlocks(true, false), v)).toEqual([]);
    }
  });
  test("hidden, folded or no sidebar: neither is shown (folded, its one hide is all that's sent)", () => {
    expect(drawWith(withBlocks(true, true, { hidden: true }))).toEqual([]);
    expect(drawWith(withBlocks(true, true, { size: { px: 199 } }))).toEqual([["layout.hide", { id: "sidebar" }]]);
    stand.herdr.layout = () => ({ id: "root", children: [...withBlocks(true, true).children, { ...panel, children: [body] }] });
    expect(drawWith(undefined)).toEqual([]);
    expect(set.filter(([k]) => k.startsWith("sidebar.") || k.startsWith("emergence."))).toEqual([]);
  });
  test("neither hidden, or neither in the layout: nothing is sent", () => {
    expect(drawWith(withBlocks(false, false))).toEqual([]);
    expect(drawWith({ size: { px: 268 } })).toEqual([]);
    expect(set).toEqual([]);
  });
  test("shown with ⌘B while layout() still says they're hidden: one repeat each, never a loop", async () => {
    sidebar = withBlocks(true, true, { hidden: true }); queue = ["rail"];
    const v = view();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toContainEqual(SHOW.brand);
    expect(drawWith(withBlocks(true, true), v)).toEqual([SHOW.brand, SHOW.footer]);
    for (let draws = 0; draws < 3; draws++) expect(drawWith(withBlocks(true, true), v)).toEqual([]);
  });

  // Each block on its own, as seen live: the second one hidden while layout() still has the first hidden.
  const hidden = (...ids) => withBlocks(ids.includes("brand"), ids.includes("sidebar-footer"));
  const without = (id, side) => ({ ...side, children: side.children.filter((c) => c.id !== id) });
  const show = (id) => ["layout.show", { id }];
  describe.each([["brand", "sidebar-footer"], ["sidebar-footer", "brand"]])("%s hidden first, then %s", (first, second) => {
    test("the second is shown too, and neither is shown twice", () => {
      const v = view();
      expect(drawWith(hidden(first), v)).toEqual([show(first)]);
      expect(drawWith(hidden(first, second), v)).toEqual([show(second)]);
      for (let draws = 0; draws < 3; draws++) expect(drawWith(hidden(first, second), v)).toEqual([]);
      for (let draws = 0; draws < 2; draws++) expect(drawWith(hidden(second), v)).toEqual([]); // the first has landed
      expect(drawWith(hidden(), v)).toEqual([]);
      expect(set).toEqual([]);
    });
    test("the second back and hidden again before the first lands: only the second is shown again", () => {
      const v = view();
      drawWith(hidden(first), v); drawWith(hidden(first, second), v);
      expect(drawWith(hidden(first), v)).toEqual([]); // the second has landed
      expect(drawWith(hidden(first, second), v)).toEqual([show(second)]);
      expect(drawWith(hidden(first, second), v)).toEqual([]);
    });
    test("the first gone from the layout before its show lands, then back and hidden: only it is shown again", () => {
      const v = view();
      drawWith(hidden(first, second), v);
      expect(drawWith(without(first, hidden(second)), v)).toEqual([]);
      expect(drawWith(hidden(first, second), v)).toEqual([show(first)]);
      expect(drawWith(hidden(first, second), v)).toEqual([]);
    });
    test("only the first's show sent, then the sidebar hidden, folded or gone: open again with both hidden, one show each", () => {
      for (const away of [{ ...hidden(first, second), hidden: true }, { ...hidden(first, second), size: { px: 199 } }, undefined]) {
        const v = view();
        expect(drawWith(hidden(first), v)).toEqual([show(first)]);
        drawWith(away, v);
        expect(drawWith(hidden(first, second), v)).toEqual([SHOW.brand, SHOW.footer]);
        expect(drawWith(hidden(first, second), v)).toEqual([]);
      }
    });
  });
});

describe("sidebar.shown: written on every show of a hidden sidebar, never on hide", () => {
  test("rail, attention and show each write it, before any layout.show", async () => {
    for (const c of ["rail", "attention", "show"]) {
      saved = {}; set.length = 0;
      await callsFor(c, { size: { px: 268 }, hidden: true });
      expect(typeof saved["sidebar.shown"]).toBe("number");
      expect(set.map(([k]) => k)[0]).toBe("sidebar.shown");
    }
  });
  test("hide, an open sidebar, and a layout with no sidebar never write it", async () => {
    await callsFor("hide", { size: { px: 268 } });
    await callsFor("rail", { size: { px: 268 } });
    await callsFor("attention", { size: { px: 268 } });
    for (const c of ["rail", "attention", "show"]) await callsFor(c, undefined);
    expect(saved["sidebar.shown"]).toBeUndefined();
  });
});

test("the bar says who needs you only while the sidebar is hidden", () => {
  expect(saidWith({ hidden: true }, 1)).toContain("1 needs you");
  expect(saidWith({ hidden: true }, 0).join()).not.toContain("need");
  expect(saidWith({ hidden: false, size: { px: 268 } }, 1).join()).not.toContain("needs you");
});

test("the hidden-only controls: the button shows the sidebar and names its key, the label runs attention", () => {
  stand.clicks = {};
  saidWith({ hidden: true }, 2);
  calls.length = 0;
  stand.clicks["sidebar-show"]();
  stand.clicks["sidebar-needs"]();
  expect(calls).toEqual([["tabs-plus.rail"], ["tabs-plus.attention"]]);
  stand.clicks = {};
  saidWith({ hidden: false, size: { px: 268 } }, 2);
  expect(stand.clicks["sidebar-show"]).toBeUndefined();
});

test("the hidden-only controls are named for a screen reader: the button without its key, the label with its count", () => {
  for (const [blocked, needs] of [[1, "1 needs you"], [2, "2 need you"]]) {
    agentList = Array.from({ length: blocked }, (_x, i) => ({ address: `a${i}`, status: "blocked", tab: "t1" }));
    sidebar = { hidden: true };
    const root = view().render(cx), named = (id) => ["role", "accessibility_label"].map((k) => val(byId(root, id), k));
    expect([named("sidebar-show"), named("sidebar-needs")]).toEqual([["button", "Show the sidebar"], ["button", needs]]);
    expect(val(byId(root, "sidebar-show"), "tooltip")).toBe("Show the sidebar (Win+B)");
  }
});

describe("start-up: a dialog signal left open by a crash", () => {
  const overWrites = () => set.filter(([k]) => k === OVER);
  test("an open one is closed once, as moved on", () => {
    saved[OVER] = { at: 5, open: true };
    view();
    expect(overWrites()).toHaveLength(1);
    expect(saved[OVER]).toMatchObject({ open: false, went: true });
  });
  test("a closed one, or none, is left alone", () => {
    saved[OVER] = { at: 5, open: false, went: false };
    view();
    expect(overWrites()).toEqual([]);
    delete saved[OVER];
    view();
    expect(overWrites()).toEqual([]);
  });
});

// The tab as Herdr has it, a clock run by hand, and draws only when a test asks: a covered Herdr runs timers, not draws.
describe("automatic tab names", () => {
  const WAIT = 10000;
  let tab, branch, ready, now, sleeps, redraws, v;
  const hand = { ...cx, spawn: (f) => f(hand), notify: () => { redraws++; },
    sleep: (ms) => new Promise((wake) => { sleeps = [...sleeps, { at: now + ms, wake }]; }) };
  const fresh = () => {
    saved = {}; calls = []; sleeps = []; now = 0; redraws = 0; branch = "feat/a"; ready = true;
    opened();
    v = view();
  };
  const opened = () => { tab = { id: "t1", name: "1", named: false }; };
  beforeEach(() => {
    stand.herdr = { ...stand.herdr, spaces: () => [{ id: "s", machine: "box", tabs: tab ? [tab] : [] }],
      machines: () => [{ name: "box", layout: ready ? "ready" : "unavailable" }],
      panes: () => (tab ? [{ tab: "t1", terminal: "x1", cwd: "/r", branch }] : []) };
    fresh();
  });
  // A name lands: one asked for here, or one you gave ("": its number again, as Herdr does).
  const named = (name) => { tab = { ...tab, name: name || "1", named: Boolean(name) }; };
  const draw = () => v.render(hand);
  const asks = () => calls.filter(([n]) => n === "tab.rename").map(([, a]) => a.name);
  const auto = () => saved["tabs.auto"] ?? {};
  const pass = async (ms) => {
    const until = now + ms;
    for (;;) {
      const [due] = sleeps.filter((s) => s.at <= until).sort((a, b) => a.at - b.at);
      if (!due) break;
      sleeps = sleeps.filter((s) => s !== due);
      now = due.at;
      due.wake();
      await new Promise((r) => setTimeout(r, 0));
    }
    now = until;
  };
  // Draws, then changes the branch: what tabs.auto has for the tab, and what's asked for next. Ours follows its branch.
  const next = () => {
    draw();
    const had = auto().t1, before = asks().length;
    branch = "feat/later";
    draw(); draw();
    return [had, asks().slice(before)];
  };
  const OURS = ["feat/a", ["feat/later"]], YOURS = [undefined, []];

  test("landed while covered, drawn after 10 s: recorded, the Inbox shows the agent's title, and it follows its branch", async () => {
    draw(); named("feat/a");
    await pass(WAIT);
    draw();
    expect(auto()).toEqual({ t1: "feat/a" });
    expect(taskOf({ title: "Fix the build", program: { key: "claude", name: "Claude Code" } }, tab, auto())).toBe("Fix the build");
    expect(next()).toEqual(OURS);
    named("feat/later"); draw();
    expect(auto()).toEqual({ t1: "feat/later" });
  });
  test("landed and covered for ten minutes, or drawn before the 10 s are up: ours", async () => {
    draw(); named("feat/a"); await pass(60 * WAIT);
    expect(next()).toEqual(OURS);
    fresh();
    draw(); named("feat/a"); draw(); await pass(WAIT);
    expect(next()).toEqual(OURS);
  });
  test("never lands: asked for once each 10 s, with a redraw asked for each time", async () => {
    draw(); draw(); await pass(WAIT - 1); draw();
    expect([asks().length, redraws]).toEqual([1, 0]);
    await pass(1); draw(); draw();
    expect([asks(), redraws]).toEqual([["feat/a", "feat/a"], 1]);
    await pass(WAIT); draw(); draw();
    expect([asks().length, redraws]).toEqual([3, 2]);
  });
  test("lands after the 10 s: ours if a draw asked again first, else taken as yours (a known gap)", async () => {
    draw(); await pass(WAIT); draw(); await pass(2000); named("feat/a"); await pass(WAIT);
    expect(next()).toEqual(OURS);
    fresh();
    draw(); await pass(WAIT + 2000); named("feat/a");
    expect(next()).toEqual(YOURS);
  });

  describe.each([["before it lands", false], ["after it lands", true]])("you rename it %s", (_when, landed) => {
    test.each([["a draw", true], ["no draw", false]])("%s in between, before or after the 10 s: yours", async (_draw, drawn) => {
      for (const late of [false, true]) {
        fresh();
        draw();
        if (landed) named("feat/a");
        if (late) await pass(WAIT);
        if (drawn) draw();
        named("mine");
        if (drawn) draw();
        await pass(WAIT);
        expect(next()).toEqual(YOURS);
        expect(tab.name).toBe("mine");
      }
    });
  });
  test("you give it the very name asked for, before or after that lands: it can't be told from ours", async () => {
    for (const times of [1, 2]) {
      fresh();
      draw();
      for (let i = 0; i < times; i++) named("feat/a");
      await pass(WAIT);
      expect(next()).toEqual(OURS);
    }
  });
  test("you rename it, then give it the branch's name: yours if a draw saw the first, else it can't be told from ours", async () => {
    for (const [seen, expected] of [[true, YOURS], [false, OURS]]) {
      fresh();
      draw(); named("feat/a"); await pass(WAIT);
      named("mine");
      if (seen) draw();
      named("feat/a");
      expect(next()).toEqual(expected);
    }
  });
  test("you clear a name that tabs.auto had: it's asked for again", async () => {
    draw(); named("feat/a"); draw(); await pass(WAIT);
    named(""); draw();
    expect([asks(), auto()]).toEqual([["feat/a", "feat/a"], {}]);
  });
  test("you clear a name that was first drawn after its 10 s: not asked for again until the branch changes (a known gap)", async () => {
    draw(); named("feat/a"); await pass(WAIT); draw();
    named(""); await pass(WAIT); draw();
    expect([asks(), auto()]).toEqual([["feat/a"], {}]);
    branch = "feat/b"; draw();
    expect(asks()).toEqual(["feat/a", "feat/b"]);
  });

  test("the branch changes before the next draw: the old name is recorded, and the new one asked for and recorded", async () => {
    draw(); named("feat/a"); await pass(WAIT);
    branch = "feat/b"; draw();
    expect([auto(), asks()]).toEqual([{ t1: "feat/a" }, ["feat/a", "feat/b"]]);
    named("feat/b"); await pass(WAIT);
    expect(next()).toEqual(["feat/b", ["feat/later"]]);
  });
  test("the branch changes and the rename never lands: after 10 s and a draw, the new name is asked for again", async () => {
    draw(); named("feat/a"); draw(); await pass(WAIT);
    branch = "feat/b"; draw();
    expect(asks()).toEqual(["feat/a", "feat/b"]);
    await pass(WAIT); draw(); draw();
    expect(asks()).toEqual(["feat/a", "feat/b", "feat/b"]);
  });
  test("it closes before the 10 s are up, its name landed or not: forgotten, so a new tab with its id is named too", async () => {
    for (const landed of [false, true]) {
      fresh();
      draw();
      if (landed) named("feat/a");
      tab = null;
      await pass(WAIT); draw();
      expect(auto()).toEqual({});
      opened(); draw();
      expect(asks()).toEqual(["feat/a", "feat/a"]);
    }
  });

  describe("its machine isn't ready, so its tabs aren't listed", () => {
    const away = async () => {
      const was = tab;
      tab = null; ready = false;
      await pass(WAIT); draw();
      return () => { tab = was; ready = true; };
    };
    test("once tabs.auto has the name, or after the 10 s: still ours when it's back", async () => {
      for (const drawn of [true, false]) {
        fresh();
        draw(); named("feat/a");
        if (drawn) draw(); else await pass(WAIT);
        const back = await away();
        expect(auto()).toEqual(drawn ? { t1: "feat/a" } : {});
        back();
        expect(next()).toEqual(OURS);
      }
    });
    test("the name never landed: asked for again when it's back", async () => {
      draw();
      const back = await away();
      back(); draw();
      expect(asks()).toEqual(["feat/a", "feat/a"]);
    });
    test("at the 10 s, with no draw since the name landed (a known gap: it looks closed): taken as yours", async () => {
      draw(); named("feat/a");
      const back = await away();
      back();
      expect(next()).toEqual(YOURS);
    });
  });
});

describe("the welcome page (mods/emergence-welcome)", () => {
  test("opens once ever, without the keyboard, and never without a window", () => {
    const opened = [];
    stand.herdr.openOverlay = (spec) => { opened.push(spec); return "o1"; };
    const v = Object.create(Tabs.prototype);
    v.welcome();
    v.welcome();
    expect(opened.map((s) => [s.mod, s.key, s.props.auto])).toEqual([["emergence-welcome", "emergence-welcome", true]]);
    expect(saved["welcome.shown"]).toBe(true);
    saved = {};
    stand.herdr.window = () => null;
    v.welcome();
    expect(opened.length).toBe(1);
  });

  test("a card ticks when its panel opens or Inbox is asked for, never on close", async () => {
    body.children.push({ id: "graph" }, { id: "prs" });
    open("usage");
    open("graph");
    expect([saved["welcome.tried.usage"], saved["welcome.tried.agents"], saved["welcome.tried.git"]]).toEqual([true, true, undefined]);
    saved = {};
    panel.hidden = false;
    body.active = "prs";
    open("prs");
    expect(saved["welcome.tried.git"]).toBeUndefined();
    await callsFor("attention");
    expect(saved["welcome.tried.inbox"]).toBe(true);
  });
});

describe("the Kanban panel (block kanban)", () => {
  test("the wide top bar renders all six panel buttons and Kanban opens at 860 px", async () => {
    body.children = PANEL_IDS.map((id) => ({ id }));
    stand.herdr.keys = () => [{ action: "tabs-plus.kanban", keys: "alt-shift-b" }];
    const v = view();
    v.barWidth = 1200;
    const drawn = v.render(cx);
    const barIds = all(drawn).map((n) => val(n, "id")).filter((id) => typeof id === "string" && id.startsWith("panel-"));
    expect(barIds).toEqual(PANEL_IDS.map((id) => `panel-${id}`));
    expect(val(byId(drawn, "panel-kanban"), "tooltip")).toBe("Kanban (Alt+Shift+B)");

    const realWin = globalThis.window;
    globalThis.window = { viewport_size: () => ({ width: 2000, height: 1000 }) };
    try {
      const got = await callsFor("kanban", { size: { px: 268 } });
      expect(got).toEqual([["layout.select", { stack: "panel-body", child: "kanban" }], ["layout.resize", { id: "panel", px: 860 }], ["layout.show", { id: "panel" }]]);
      expect(saved["emergence.opened"]?.id).toBe("kanban");
    } finally {
      globalThis.window = realWin;
    }
  });

  test("keys.json binds alt-shift-b to tabs-plus.kanban and ctrl-h in mod:agent-kanban", async () => {
    const keys = JSON.parse(await Bun.file(new URL("../../keys.json", import.meta.url)).text());
    expect(keys["layout:emergence"]["alt-shift-b"]).toBe("tabs-plus.kanban");
    expect(keys["mod:agent-kanban"]).toEqual({ "ctrl-h": "tabs-plus.back" });
  });
});

describe("minimizing the terminal area (main block)", () => {
  let mainNode, realWin;
  const withMainLayout = () => ({
    id: "root",
    children: [
      ...(sidebar ? [{ id: "sidebar", ...sidebar }] : []),
      { id: "work", children: [mainNode, { ...panel, children: [body] }] },
    ],
  });

  beforeEach(() => {
    mainNode = { id: "main", hidden: false };
    stand.herdr.layout = withMainLayout;
    stand.herdr.keys = () => [{ action: "tabs-plus.minimize", keys: "alt-shift-m" }];
    realWin = globalThis.window;
    globalThis.window = { viewport_size: () => ({ width: 2000, height: 1000 }) };
  });

  afterEach(() => {
    globalThis.window = realWin;
  });

  test("unified panel-sizing control adapts across non-wide, wide-capable, wide-active, and main-hidden states", () => {
    stand.herdr.theme = () => ({ ...colors, selected: "#111111", foreground: "#ffffff", chrome: "#222222", muted: "#888888" });
    const opened = [];
    stand.herdr.openOverlay = (spec) => opened.push(spec);
    panel.hidden = true;
    expect(byId(view().render(cx), "terminal-minimize")).toBeUndefined();

    // Non-wide panel (usage): direct hide-terminal toggle
    panel.hidden = false;
    body.active = "usage";
    const nonWideBtn = byId(view().render(cx), "terminal-minimize");
    expect(nonWideBtn).toBeDefined();
    expect(val(nonWideBtn, "tooltip")).toBe("Hide terminal (Alt+Shift+M)");
    expect([val(nonWideBtn, "role"), val(nonWideBtn, "accessibility_label")]).toEqual(["button", "Hide terminal"]);
    expect([val(nonWideBtn, "bg"), val(nonWideBtn, "text_color")]).toEqual(["#222222", "#888888"]);
    expect(words(nonWideBtn)).toEqual([]);

    // Wide-capable panel (files) in split view: quiet icon, click opens unified row-menu
    body.active = "files";
    stand.clicks = {};
    const splitWideBtn = byId(view().render(cx), "terminal-minimize");
    expect(val(splitWideBtn, "tooltip")).toBe("Panel size (Alt+Shift+M for full width)");
    expect([val(splitWideBtn, "role"), val(splitWideBtn, "accessibility_label")]).toEqual(["button", "Panel size"]);
    stand.clicks["terminal-minimize"]();
    expect(opened.at(-1)).toMatchObject({ mod: "row-menu", kind: "popup" });
    expect(opened.at(-1).props.items.map((x) => [x[0], x[1]])).toEqual([
      ["Wide (beside terminal)", "tabs-plus.wide"],
      ["Full width (hide terminal)", "tabs-plus.minimize"],
    ]);

    // Wide-active (wideFrom set): highlighted Wide pill, click opens row-menu with Split view
    const wideView = Object.assign(view(), { wideFrom: { px: 860, hid: true, id: "files" } });
    stand.clicks = {};
    const activeWideBtn = byId(wideView.render(cx), "terminal-minimize");
    expect(val(activeWideBtn, "tooltip")).toBe("Panel size: Wide");
    expect([val(activeWideBtn, "role"), val(activeWideBtn, "accessibility_label")]).toEqual(["button", "Panel size, wide"]);
    expect([val(activeWideBtn, "bg"), val(activeWideBtn, "text_color")]).toEqual(["#111111", "#ffffff"]);
    expect(words(activeWideBtn)).toEqual(["Wide"]);
    stand.clicks["terminal-minimize"]();
    expect(opened.at(-1).props.items.map((x) => [x[0], x[1]])).toEqual([
      ["Split view", "tabs-plus.wide"],
      ["Full width (hide terminal)", "tabs-plus.minimize"],
    ]);

    // mainHidden: highlighted Show terminal pill, click restores main directly
    mainNode.hidden = true;
    stand.clicks = {};
    const restoreBtn = byId(view().render(cx), "terminal-minimize");
    expect(restoreBtn).toBeDefined();
    expect(val(restoreBtn, "tooltip")).toBe("Show terminal (Alt+Shift+M)");
    expect([val(restoreBtn, "role"), val(restoreBtn, "accessibility_label")]).toEqual(["button", "Show terminal"]);
    expect([val(restoreBtn, "bg"), val(restoreBtn, "text_color")]).toEqual(["#111111", "#ffffff"]);
    expect(words(restoreBtn)).toEqual(["Show terminal"]);
    calls.length = 0;
    stand.clicks["terminal-minimize"]();
    expect(calls).toEqual([["layout.resize", { id: "panel", px: 860 }], ["layout.show", { id: "main" }]]);
  });

  test("Wide -> Full width -> Show terminal restores panel px and the sidebar hidden by wide", () => {
    sidebar = { id: "sidebar", size: { px: 280 }, hidden: false };
    saved["sidebar.width"] = 280;
    body.children = [{ id: "files" }];
    body.active = "files";
    panel.hidden = false;
    panel.size = { px: 860 };

    const v = Object.assign(view(), { wideFrom: { px: 640, hid: true, id: "files" } });
    sidebar.hidden = true;
    calls.length = 0;
    v.toggleMain();
    expect(calls).toEqual([["layout.hide", { id: "main" }], ["layout.resize", { id: "panel", weight: 1 }]]);
    expect(saved["tabs-plus.wide"]).toBe(false);

    mainNode.hidden = true;
    calls.length = 0;
    v.toggleMain();
    expect(calls).toEqual([
      ["layout.resize", { id: "panel", px: 640 }],
      ["layout.show", { id: "main" }],
      ["layout.show", { id: "brand" }],
      ["layout.show", { id: "spaces" }],
      ["layout.show", { id: "sidebar-footer" }],
      ["layout.resize", { id: "sidebar", px: 280 }],
      ["layout.show", { id: "sidebar" }],
    ]);
  });

  test("tabs.off moves turned-off panels into ⋯ overflow menu, preserves shortcuts, and shows active panel pill while open", async () => {
    body.children = [{ id: "files" }, { id: "prs" }, { id: "usage" }];
    stand.herdr.keys = () => [{ action: "tabs-plus.usage", keys: "alt-shift-u" }];
    const opened = [];
    stand.herdr.openOverlay = (spec) => opened.push(spec);
    saved["tabs.off"] = { usage: true };
    panel.hidden = true;
    stand.clicks = {};

    const root = view().render(cx);
    expect(byId(root, "panel-files")).toBeDefined();
    expect(byId(root, "panel-prs")).toBeDefined();
    expect(byId(root, "panel-usage")).toBeUndefined();
    const moreBtn = byId(root, "panel-more");
    expect(moreBtn).toBeDefined();
    expect(val(moreBtn, "tooltip")).toBe("More panels");
    expect([val(moreBtn, "role"), val(moreBtn, "accessibility_label")]).toEqual(["button", "More panels"]);

    stand.clicks["panel-more"]();
    expect(opened.at(-1)).toMatchObject({ mod: "row-menu", kind: "popup" });
    expect(opened.at(-1).props.items).toEqual([
      ["Usage", "tabs-plus.usage", {}, "mods/tabs-plus/usage.svg", "Alt+Shift+U", false, false],
    ]);

    // While hidden panel is open (e.g. via shortcut), its active pill renders in the bar
    panel.hidden = false;
    body.active = "usage";
    const openRoot = view().render(cx);
    expect(byId(openRoot, "panel-usage")).toBeDefined();
    expect(byId(openRoot, "panel-more")).toBeDefined();

    // Shortcut command still opens a panel hidden via tabs.off
    panel.hidden = true;
    const got = await callsFor("usage");
    expect(got).toEqual([["layout.select", { stack: "panel-body", child: "usage" }], ["layout.resize", { id: "panel", px: 760 }], ["layout.show", { id: "panel" }]]);
  });

  test("tabs-plus.mainHidden shared flag tracks toggleMain and restoreMain", async () => {
    body.children = [{ id: "kanban" }, { id: "files" }];
    body.active = "kanban";
    panel.hidden = false;
    panel.size = { px: 860 };

    await callsFor("minimize");
    expect(saved["tabs-plus.mainHidden"]).toBe(true);

    mainNode.hidden = true;
    await callsFor("restore");
    expect(saved["tabs-plus.mainHidden"]).toBe(false);
  });

  test("external tab change restores main while panel switch in same space keeps main hidden", () => {
    let activeTab = "t1";
    stand.herdr.spaces = () => [{
      id: "s",
      active: true,
      tabs: [
        { id: "t1", active: activeTab === "t1", changed_at: 1 },
        { id: "t2", active: activeTab === "t2", changed_at: 9 },
      ],
    }];
    body.children = [{ id: "kanban" }, { id: "files" }];
    body.active = "kanban";
    panel.hidden = false;
    mainNode.hidden = true;

    const v = view();
    v.render(cx);
    calls.length = 0;

    // Switching panel in the same space must not restore main
    body.active = "files";
    v.render(cx);
    expect(calls).toEqual([]);

    // External tab change (e.g. Jump / Inbox / +) must restore main
    activeTab = "t2";
    v.render(cx);
    expect(calls).toEqual([["layout.resize", { id: "panel", px: 860 }], ["layout.show", { id: "main" }]]);
  });

  test("space switch while main is hidden restores main and resizes new space panel to px", () => {
    let currentSpace = "s1";
    stand.herdr.spaces = () => [{ id: currentSpace, active: true, tabs: [{ id: "t1", active: true }] }];
    body.children = [{ id: "kanban" }, { id: "files" }];
    body.active = "kanban";
    panel.hidden = false;
    mainNode.hidden = true;

    const v = Object.assign(view(), { panels: { s1: "kanban", s2: "files" } });
    v.render(cx);
    calls.length = 0;

    currentSpace = "s2";
    v.render(cx);
    expect(calls).toEqual([
      ["layout.show", { id: "main" }],
      ["layout.select", { stack: "panel-body", child: "files" }],
      ["layout.resize", { id: "panel", px: 860 }],
      ["layout.show", { id: "panel" }],
    ]);
    expect(saved["tabs-plus.mainHidden"]).toBe(false);
  });

  test("top-right buttons have dynamic shortcut tooltips and accessibility labels", () => {
    stand.herdr.keys = () => [
      { action: "tabs-plus.files", keys: "alt-shift-f" },
      { action: "mod.open:emergence-keys", keys: "ctrl-shift-k" },
      { action: "mod.open:emergence-settings", keys: "ctrl-shift-s" },
    ];
    stand.herdr.window = () => ({ platform: "linux", buttons: true, maximized: false });
    panel.hidden = false;
    body.active = "files";

    const root = view().render(cx);
    expect(val(byId(root, "emergence-keys"), "tooltip")).toBe("Emergence keys (Ctrl+Shift+K)");
    expect(val(byId(root, "emergence-settings"), "tooltip")).toBe("Emergence settings (Ctrl+Shift+S)");

    for (const id of ["tab-new", "panel-files", "emergence-keys", "emergence-settings", "minimize", "maximize", "close-window"]) {
      const node = byId(root, id);
      expect(val(node, "role")).toBe("button");
      expect(typeof val(node, "accessibility_label")).toBe("string");
      expect(val(node, "accessibility_label").length).toBeGreaterThan(0);
      expect(typeof val(node, "tooltip")).toBe("string");
      expect(val(node, "tooltip").length).toBeGreaterThan(0);
    }
  });

  test("tabs-plus.minimize is a no-op when panel is hidden", async () => {
    panel.hidden = true;
    expect(await callsFor("minimize")).toEqual([]);
  });

  test("tabs-plus.minimize hides main with panel weight 1, then restores panel px and shows main", async () => {
    body.children = [{ id: "kanban" }, { id: "files" }];
    body.active = "kanban";
    panel.hidden = false;
    panel.size = { px: 860 };

    const hideCalls = await callsFor("minimize");
    expect(hideCalls).toEqual([["layout.hide", { id: "main" }], ["layout.resize", { id: "panel", weight: 1 }]]);

    mainNode.hidden = true;
    const showCalls = await callsFor("minimize");
    expect(showCalls).toEqual([["layout.resize", { id: "panel", px: 860 }], ["layout.show", { id: "main" }]]);
  });

  test("closing the open panel while main is hidden restores main before hiding panel", async () => {
    body.children = [{ id: "kanban" }, { id: "files" }];
    body.active = "kanban";
    panel.hidden = false;
    mainNode.hidden = true;

    const got = await callsFor("kanban");
    expect(got).toEqual([["layout.show", { id: "main" }], ["layout.hide", { id: "panel" }]]);
  });

  test("tabs-plus.restore restores main when hidden and is a no-op when visible", async () => {
    panel.hidden = false;
    body.active = "files";
    expect(await callsFor("restore")).toEqual([]);

    mainNode.hidden = true;
    expect(await callsFor("restore")).toEqual([["layout.resize", { id: "panel", px: 860 }], ["layout.show", { id: "main" }]]);
  });

  test("clicking a top-bar tab while main is hidden restores main and selects the tab", () => {
    stand.herdr.spaces = () => [{ id: "s", active: true, tabs: [{ id: "t1", changed_at: 1 }, { id: "t2", changed_at: 9 }] }];
    panel.hidden = false;
    body.active = "files";
    mainNode.hidden = true;
    const root = view().render(cx);
    const tab = byId(root, "tab-t1");
    calls.length = 0;
    tab.calls.find(([k]) => k === "on_mouse_up")[2]({}, cx);
    expect(calls).toEqual([["layout.resize", { id: "panel", px: 860 }], ["layout.show", { id: "main" }], ["tab.select", { id: "t1" }]]);
  });

  test("keys.json binds alt-shift-m to tabs-plus.minimize", async () => {
    const keys = JSON.parse(await Bun.file(new URL("../../keys.json", import.meta.url)).text());
    expect(keys["layout:emergence"]["alt-shift-m"]).toBe("tabs-plus.minimize");
  });

  test("the narrow top bar keeps the active Files button and overflows only the five other panels", () => {
    panel.hidden = false;
    body.active = "files";
    body.children = PANEL_IDS.map((id) => ({ id }));
    const opened = [];
    stand.herdr.openOverlay = (spec) => opened.push(spec);
    stand.clicks = {};
    const v = view();
    v.barWidth = 300;
    const root = v.render(cx);
    const barIds = all(root).map((n) => val(n, "id")).filter((id) => typeof id === "string" && id.startsWith("panel-"));
    expect(barIds).toEqual(["panel-files", "panel-more"]);
    stand.clicks["panel-more"]();
    expect(opened[0].props.items.map(([, action]) => action)).toEqual(PANEL_IDS.slice(1).map((id) => `tabs-plus.${id}`));
  });
});
