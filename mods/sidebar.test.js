// The sidebar's sections draw to one rhythm (Spaces' rows are a little shorter), but mods can't import each other, so
// each keeps its own copy of the sizes. This holds the copies together: change one and this fails until the others match.
import { describe, test, expect } from "bun:test";
import { stand, colors, initCx } from "./stand-ins.js";
import { REPO, SECTIONS, OPENED, KEYS, herdrFor, live, calls, val, inside, all, byId, words, clickable, tick } from "./sidebar-setup.js";
import * as spaces from "./spaces-plus/lib.js";
import * as inbox from "./inbox/lib.js";
import * as side from "./side-chats/lib.js";
import * as ports from "./ports/lib.js";

test("the sidebar's sections share a header, a row, an empty line, a foot and the room under a list", () => {
  for (const m of [inbox, side, ports]) {
    expect(m.HEADER_H).toBe(41);
    expect(m.EMPTY_H).toBe(32);
  }
  for (const m of [inbox, side, ports]) expect(m.ROW_H).toBe(30);
  expect(spaces.ROW_H).toBe(28); // Spaces' own: quieter rows, all one height
  expect(ports.FOOT_H).toBe(inbox.FOOT_H);
  expect(spaces.LIST_PAD).toBe(inbox.LIST_PAD);
  expect(inbox.SPACES_FOLDED).toBe(spaces.HEADER_H); // what the inbox gives a folded Spaces is what it draws
});

// tabs-plus hides a sidebar narrower than 200 px (an old saved 48 or 20, or its edge dragged in), but its sections can
// be drawn at that width first. Each real section is drawn with something of everything it lists and the keyboard in
// it, with stand-ins for Herdr's modules (mods/stand-ins.js): the width must change nothing.
async function drawn(name, px) {
  const { default: View } = await import(`./${name}/main.js`);
  const saved = { "spaces.want": 300, "ports.want": 103, "side-chats.want": 71, "space.colors": { s1: "ansi6" },
    "side.tabs": { "side-1": { label: "Claude Code · shop", from: "main", at: 1 } } };
  const shares = {}, ran = [];
  stand.herdr = herdrFor(px, (k) => shares[k] ?? saved[k], (k, v) => { shares[k] = v; }, ran);
  globalThis.localStorage ??= { getItem: () => null, setItem() {} };
  const view = Object.create(View.prototype), cx = initCx();
  cx.focus = true;
  view.init({}, cx);
  Object.assign(view, SECTIONS[name].has);
  view.render(cx); // finds the cursor's row; the next draw says what it can do there
  Object.assign(stand, { said: [], bars: [], clicks: {} });
  view.render(cx);
  for (const [k, v] of Object.entries(shares)) if (v?.at) delete v.at; // when it was shared
  return { said: [...stand.said], bars: [...stand.bars], clicks: Object.keys(stand.clicks), list: view.drawn, shares, ran };
}

describe.each(Object.keys(SECTIONS))("%s", (name) => {
  const { says, clicks, list, shares, resizes = [] } = SECTIONS[name];
  test("open, it draws everything it lists", async () => {
    const open = await drawn(name, 268);
    for (const text of says) expect(open.said).toContain(text);
    for (const id of clicks) expect(open.clicks).toContain(id);
    expect(open.list).toEqual(list);
    expect(open.bars).toHaveLength(1);
    expect(open.shares).toMatchObject(shares);
    expect([...new Set(open.ran.filter(([cmd]) => cmd === "layout.resize").map(([, a]) => a.id))]).toEqual(resizes);
  });
  test("drawn at 199, 48 or 20 px before tabs-plus hides it, it draws, shares and resizes just the same", async () => {
    const open = await drawn(name, 268);
    for (const px of [199, 48, 20]) expect(await drawn(name, px)).toEqual(open);
  });
});

// Folding: click a section's name and only its heading is left (shared sidebar.folds). Each real section, run by its
// real init(), timers, commands, render() and click, with the same of everything as above. What's drawn is read from
// what render() returns: a stand-in records an element's text and clicks when it's made, even if it's never added.
const HEADING = {
  "spaces-plus": { h: 31, name: "Spaces", weight: 0, words: ["Spaces"], clicks: ["spaces-fold", "space-new"], folded: { "spaces.want": 31 }, hint: "← fold" },
  inbox: { h: 41, name: "Inbox", weight: 1, count: "2", words: ["Inbox", "2", "1 needs you", "Win+Shift+I"], clicks: ["inbox-fold"], folded: {}, hint: "↵ go to" },
  ports: { h: 41, name: "Ports", weight: 1, count: "1", words: ["Ports", "1", "Working", "0"], clicks: ["ports-fold", "ports-working"], folded: { "ports.want": 41 + 32 }, hint: "↵ details  ⌫ stop" },
  "side-chats": { h: 41, name: "Side chats", weight: 1, count: "1", words: ["Side chats", "1"], clicks: ["side-chats-fold"], folded: { "side-chats.want": 41 }, hint: "↵ open" },
};

describe.each(Object.keys(SECTIONS))("folding %s", (name) => {
  const id = OPENED[name], H = HEADING[name], folded = { "sidebar.folds": { [id]: true } };
  const heading = (root) => inside(root)[0], title = (root) => byId(root, `${id}-fold`);

  test.each([[false, "Fold", "down"], [true, "Unfold", "right"]])("its heading has a chevron, its name and its count to click (folded: %p)", async (isFolded, tip, way) => {
    const s = await live(name, { saved: isFolded ? folded : {} }), root = s.draw(), el = title(root), [chevron, text] = inside(el), [label] = inside(text);
    expect([val(heading(root), "h"), val(heading(root), "pl"), inside(heading(root))[0]]).toEqual([H.h, 16, el]);
    expect([val(el, "tooltip"), calls(el, "cursor_pointer").length, val(el, "gap"), val(el, "px"), val(el, "pl")]).toEqual([tip, 1, 8, undefined, undefined]);
    expect([calls(el, "role"), calls(el, "accessibility_label")]).toEqual([[["role", "button"]], [["accessibility_label", H.name]]]); // its name alone
    expect([chevron.calls[0], val(chevron, "size"), calls(chevron, "flex_none").length]).toEqual([["svg", `mods/workspace-chrome/chevron-${way}.svg`], 12, 1]); // so the name starts at 16 + 12 + 8
    expect([inside(label), calls(label, "font_medium").length, words(text), val(text, "gap")]).toEqual([[H.name], H.weight, [H.name, ...(H.count ? [H.count] : [])], 6]);
    expect([el, text, label].map((e) => val(e, "min_w")).concat(calls(label, "truncate").length)).toEqual([0, 0, 0, 1]); // the name gives way, nothing after it
    expect([val(el, "text_size"), val(el, "text_color"), calls(el, "on_mouse_down").length, all(el).filter((e) => calls(e, "font_family").length)]).toEqual([12, colors.dim, 0, []]);
    const hovered = [];
    val(el, "hover")({ text_color: (c) => { hovered.push(c); } });
    expect(hovered).toEqual([colors.foreground]);
  });

  test("folded, it draws only its heading, without its hint even with the keyboard, and says how short it is", async () => {
    for (const focus of [false, true]) {
      const s = await live(name, { saved: folded, focus });
      s.draw();
      stand.bars = []; stand.clicks = {};
      const root = s.draw();
      expect([words(root), clickable(root).filter(Boolean)]).toEqual([H.words, H.clicks]);
      expect([stand.bars, Object.keys(stand.clicks).sort()]).toEqual([[], [...H.clicks].sort()]); // rows aren't even made
      expect(s.state).toMatchObject(H.folded);
      expect(byId(root, id)).toBe(root); // the keyboard's element, on_size_change and all
      expect([calls(root, "track_focus").length, calls(root, "on_key_down").length, calls(root, "on_size_change").length]).toEqual([1, 1, 1]);
    }
  });

  test("a click folds it, the next unfolds it; nothing else runs, and the keyboard stays where it is", async () => {
    const s = await live(name, { saved: { "sidebar.folds": { usage: true } } });
    s.draw(); s.draw();
    const list = s.view.list, before = { ran: s.ran.length, words: words(s.draw()) };
    s.click();
    expect(words(s.draw())).toEqual(H.words);
    s.click();
    expect(words(s.draw())).toEqual(before.words);
    expect(s.folds()).toEqual([{ usage: true, [id]: true }, { usage: true }]);
    expect([s.took, s.backs(), s.ran.filter(([c]) => c !== "layout.resize").length, s.view.list === list]).toEqual([[], [], 0, true]);
    expect(byId(s.draw(), `${id}-list`)).toBeDefined();
  });

  test("a click writes the folds of that moment, not those it was drawn with", async () => {
    const s = await live(name), root = s.draw(), other = id === "ports" ? "inbox" : "ports";
    s.state["sidebar.folds"] = { [other]: true }; // the other section's click came first
    s.click(root);
    expect(s.folds()).toEqual([{ [other]: true, [id]: true }]);
  });

  test("folding it with the keyboard here gives it back, once; unfolding it doesn't move the keyboard", async () => {
    const s = await live(name, { focus: true });
    s.draw();
    s.click();
    expect(s.backs()).toEqual([["pane.focus", { pane: "p1" }]]);
    s.draw(); s.draw();
    expect(s.backs()).toHaveLength(1);
    s.click();
    expect([s.backs().length, s.took]).toEqual([1, []]);
  });

  // shared() catches up only when catchUp() says so; what's written meanwhile is kept, in order.
  const lagging = (s) => {
    let stale = { ...s.state };
    stand.herdr.shared = (k) => stale[k];
    return () => { stale = { ...s.state }; };
  };
  test("shared() a few draws behind the click: one write and one back(), and nothing more until it catches up", async () => {
    const s = await live(name, { focus: true });
    s.draw(); s.draw();
    const open = words(s.draw()), catchUp = lagging(s);
    s.click();
    s.writes = []; // the click's own
    expect([s.state["sidebar.folds"], s.backs().length]).toEqual([{ [id]: true }, 1]);
    for (let draws = 0; draws < 4; draws++) expect(words(s.draw())).toEqual(open);
    expect([s.writes, s.backs().length]).toEqual([[], 1]);
    catchUp();
    expect(words(s.draw())).toEqual(H.words);
    catchUp(); // the height it has now shared
    for (let draws = 0; draws < 4; draws++) s.draw();
    expect([s.folds(), s.backs().length, s.writes.filter(([k]) => k.endsWith(".want")).length]).toEqual([[], 1, Object.keys(H.folded).length]);
  });
  test("shared() behind as it takes the keyboard: one write, and draws before it catches up write no fold", async () => {
    const s = await live(name, { saved: folded });
    s.draw();
    const catchUp = lagging(s);
    await s.give("focus");
    for (let draws = 0; draws < 4; draws++) expect(words(s.draw())).toEqual(H.words);
    expect([s.took.length, s.folds(), s.backs().length]).toEqual([1, [{}], 0]);
    catchUp();
    expect(words(s.draw()).length).toBeGreaterThan(H.words.length);
    expect([s.folds().length, s.backs().length]).toEqual([1, 0]);
  });

  test("the keyboard is looked at as it's clicked, not when it was drawn", async () => {
    const gone = await live(name, { focus: true }), went = gone.draw();
    gone.cx.focus = false;
    gone.click(went);
    const here = await live(name), came = here.draw();
    const s = here;
    expect(s.view.ringed).toBe(false);
    s.cx.focus = true;
    s.click(came);
    expect([gone.backs().length, s.backs().length]).toEqual([0, 1]);
  });

  test("folding another section doesn't move its keyboard", async () => {
    const s = await live(name, { focus: true });
    s.draw();
    s.state["sidebar.folds"] = { [id === "ports" ? "inbox" : "ports"]: true };
    s.draw(); s.draw();
    expect([s.backs(), s.folds(), s.took]).toEqual([[], [], []]);
  });

  const commands = ["ports", "side-chats"].includes(name) ? ["focus", "down", "up"] : ["focus"];
  test.each(commands)("folded, asked to take the keyboard (%s): it unfolds, then takes it", async (command) => {
    const s = await live(name, { saved: { "sidebar.folds": { [id]: true, usage: true } } });
    s.draw();
    await s.give(command);
    expect([s.took, s.folds()]).toEqual([[{ usage: true }], [{ usage: true }]]);
    expect(words(s.draw()).length).toBeGreaterThan(H.words.length);
  });

  test("folded, a fresh opened unfolds it, then gives it the keyboard", async () => {
    const s = await live(name, { saved: folded });
    s.draw();
    s.state["emergence.opened"] = { id: name, at: Date.now() };
    s.draw();
    expect(s.took).toEqual([]);
    s.fire();
    expect([s.took, s.folds()]).toEqual([[{}], [{}]]);
  });

  test("folded while a dialog it opened has the keyboard: the dialog closing unfolds it, and gives it back", async () => {
    const s = await live(name, { focus: true });
    s.draw();
    s.state["emergence.over"] = { at: 1, open: true };
    s.cx.focus = false;
    s.draw();
    s.state["sidebar.folds"] = { [id]: true };
    s.draw();
    s.state["emergence.over"] = { at: 2, open: false, went: false };
    s.draw();
    expect([s.took, s.folds()]).toEqual([[], []]);
    s.fire();
    expect([s.took, s.folds()]).toEqual([[{}], [{}]]);
  });

  test("not folded, taking the keyboard writes no fold", async () => {
    for (const saved of [{}, { "sidebar.folds": { usage: true } }, { "sidebar.folds": "dots" }]) {
      const s = await live(name, { saved });
      s.draw();
      await s.give("focus");
      expect([s.took.length, s.folds()]).toEqual([1, []]);
    }
  });

  test("malformed folds and the old sidebar.folded fold nothing, and are left alone", async () => {
    const open = words((await live(name)).draw());
    for (const saved of [{ "sidebar.folds": "dots" }, { "sidebar.folds": [id] }, { "sidebar.folds": { [id]: "yes" } }, { "sidebar.folds": null },
      { "sidebar.folded": "dots" }, { "sidebar.folded": { [id]: true } }]) {
      const s = await live(name, { saved });
      expect(words(s.draw())).toEqual(open);
      s.click();
      expect([s.folds(), s.state["sidebar.folded"]]).toEqual([[{ [id]: true }], saved["sidebar.folded"]]);
    }
  });
});

// A folded section can still hold the keyboard: there was no terminal for back() to give it to, or it was folded some
// other way. Each key is pressed on every kind of row the section can have, with the section folded and open.
const BACK = ["pane.focus", { pane: "p1" }];
const OTHERS = ["ctrl-h", "ctrl-j", "ctrl-k", "x", "tab", "space"]; // whichever of these a section doesn't use does nothing

describe.each(Object.keys(KEYS))("keys in %s, folded with the keyboard still in it", (name) => {
  const { acts, leaves } = KEYS[name], id = OPENED[name], H = HEADING[name], row = SECTIONS.ports.has.rows[0];
  // What each can list: Spaces' Other worktrees open, or closed; its repo with a worktree in a space, open or folded.
  const tree = { name: "shop", branch: "x", ahead: 0, behind: 0, repo: REPO, top: "/r/shop-x", linked: true };
  const repo = (folded) => ({ ...SECTIONS[name].has, othersOpen: new Set(), foldedSpaces: new Set(folded), seen: new Set(["s1", "s2"]),
    git: { ...SECTIONS[name].has.git, [JSON.stringify([null, "/r/shop-x"])]: tree } });
  const LISTS = { "spaces-plus": [() => ({ ...SECTIONS[name].has, othersOpen: new Set(["s1"]) }), () => ({ ...SECTIONS[name].has, othersOpen: new Set() }), () => repo([]), () => repo(["s1"])],
    ports: [() => ({ rows: [row, { ...row, key: "2:80", port: 80 }] })] }[name] ?? [() => ({})];
  const rowsOf = (view) => (view.cards ?? view.rows).map((r) => r.key ?? r.address ?? r.slot);

  // The cursor on row n. press(k) says what key k did: what it ran or opened, and what it changed.
  async function pressing({ list = LISTS[0], n, foldIt }) {
    const has = list(), s = await live(name, { has, focus: true }), [shop] = stand.herdr.spaces();
    if (has.seen) stand.herdr.spaces = () => [shop, { id: "s2", name: "x", folder: "/r/shop-x", tabs: [] }];
    if (name === "side-chats") {
      const root = stand.herdr.layout(), [chat] = stand.herdr.terminals();
      root.children[1].children[1].children = [{ id: "side-1" }, { id: "side-2" }];
      Object.assign(stand.herdr, { layout: () => root, terminals: () => [chat, { ...chat, name: "side-2" }] });
    }
    Object.assign(stand.herdr, { focused: () => null, notify: (a) => s.ran.push(["notify", a.title]),
      exec: async (cmd, args) => { s.ran.push([cmd, args]); return { code: 0, stdout: "", stderr: "" }; } });
    s.draw();
    const rows = rowsOf(s.view);
    s.view.cur = rows[n];
    s.draw();
    if (foldIt) { s.click(); s.draw(); expect([s.cx.focus, s.backs()]).toEqual([true, []]); } // back() had nowhere to send it
    stand.herdr.focused = () => ({ pane: "p1" });
    s.writes = [];
    s.took = [];
    const { view } = s, cursor = () => [view.cur, [...(view.foldedSpaces ?? [])], [...(view.othersOpen ?? [])]];
    const press = async (k) => {
      s.ran.length = 0;
      val(s.draw(), "on_key_down")({ keystroke: k }, s.cx);
      for (let i = 0; i < 20; i++) await null; // a dialog opens once git has answered, which it does at once here
      return { ran: s.ran.filter(([c]) => c !== "layout.resize"), cursor: cursor() };
    };
    return { s, rows, press, cursor };
  }

  test("every key that acts on its rows only opens it; the next press does what it does with the section open", async () => {
    const did = new Set();
    for (const list of LISTS) for (let i = 0, n = (await pressing({ list, n: 0 })).rows.length; i < n; i++) for (const k of acts) {
      expect(n).toBeGreaterThan(0); // a folded repo alone is one row
      const open = await pressing({ list, n: i }), was = open.cursor(), want = await open.press(k);
      if (want.ran.length || JSON.stringify(want.cursor) !== JSON.stringify(was)) did.add(k);
      expect(open.s.folds()).toEqual([]);
      const { s, press } = await pressing({ list, n: i, foldIt: true });
      expect([i, k, await press(k), s.folds(), s.took]).toEqual([i, k, { ran: [], cursor: was }, [{}], [{}]]);
      expect(words(s.draw()).length).toBeGreaterThan(H.words.length);
      expect([i, k, await press(k), s.folds().length]).toEqual([i, k, want, 1]);
    }
    expect([...did].sort()).toEqual([...acts].sort()); // each of them does act on some row
  });

  test("the keys that leave or change section do that without opening it, and the rest still do nothing", async () => {
    const all = { ...Object.fromEntries(OTHERS.map((k) => [k, null])), ...leaves, "ctrl-l": BACK, escape: BACK };
    for (const foldIt of [true, false]) for (const [k, ran] of Object.entries(all)) {
      const { s, press, cursor } = await pressing({ n: 0, foldIt }), was = cursor();
      expect([k, await press(k), s.folds(), s.took]).toEqual([k, { ran: ran ? [ran] : [], cursor: was }, [], []]);
      expect(s.state["sidebar.folds"]).toEqual(foldIt ? { [id]: true } : undefined);
    }
  });
});

test("Ports takes the keyboard with an error showing, and the next good look folds it: the next key only opens it", async () => {
  for (const k of KEYS.ports.acts) {
    const s = await live("ports", { has: { rows: SECTIONS.ports.has.rows, error: "Couldn't read ports" }, saved: { "sidebar.folds": { ports: true } } });
    s.draw();
    await s.give("focus");
    expect([s.took.length, s.folds()]).toEqual([1, []]); // no heading yet, so nothing to open
    stand.herdr.exec = async (cmd, args) => ({ code: 0, stderr: "", stdout: cmd === "ps" ? "    7     1 01:00 /usr/bin/node\n"
      : args.includes("cwd") ? "p7\nn/h/shop\n" : "p7\ncnode\nn127.0.0.1:5173\n" });
    s.cx.every(5000);
    await tick();
    expect([words(s.draw()), s.cx.focus, s.backs(), s.folds()]).toEqual([["Ports", "1", "Working", "0"], true, [], []]);
    const press = (key) => { val(s.draw(), "on_key_down")({ keystroke: key }, s.cx); };
    press(k);
    expect([k, s.ran, s.folds(), s.view.cur]).toEqual([k, [], [{}], "7:5173"]);
    expect(words(s.draw())).toContain(":5173");
    press("enter");
    expect([s.ran, s.folds().length]).toEqual([[["overlay", "port-card"]], 1]);
  }
});

describe("folded Spaces", () => {
  const folded = { "sidebar.folds": { spaces: true } };
  test("it still works out its rows and its cursor's row, and shares no cursor without the keyboard", async () => {
    const open = await live("spaces-plus"), s = await live("spaces-plus", { saved: folded });
    open.draw(); s.draw();
    expect(s.view.rows.map((r) => r.key)).toEqual(open.view.rows.map((r) => r.key));
    expect([s.view.rows.length > 0, s.view.cur, s.view.drawn]).toEqual([true, "s:s1", []]);
    expect(s.state["spaces.cursor"]).toBe(null);
  });
  // Archiving (or a bulk delete) from the list closes a space, whose terminal takes the keyboard: Spaces takes it back 300 ms later.
  test.each([["archive", (s) => { s.view.asked = { kind: "archive", target: { on: null, path: "/r/x", label: "x", space: "s2" }, keys: true }; }],
    ["sweep", (s) => { s.view.sweepKeys = true; s.state["spaces.sweep"] = { at: Date.now(), remove: [{ key: "k", on: null, path: "/r/x", label: "x", space: "s2" }], skip: [] }; }]])(
    "taking the keyboard back after its dialog closed a space (%s) unfolds it", async (command, ask) => {
      const s = await live("spaces-plus", { saved: folded });
      s.draw();
      ask(s);
      s.afters = [];
      await s.give(command);
      expect(s.afters.map((t) => t.ms)).toEqual([300]);
      s.fire();
      expect([s.took, s.folds()]).toEqual([[{}], [{}]]);
    });
  test("+ still makes a space", async () => {
    const s = await live("spaces-plus", { saved: folded });
    val(byId(s.draw(), "space-new"), "on_click")();
    expect(s.ran).toContainEqual(["space.new"]);
  });
});

describe("folded Inbox", () => {
  const folded = { "sidebar.folds": { inbox: true } };
  test("it still orders the agents, keeps its cards and cursor, and sizes the column; a card's measured height stays", async () => {
    const s = await live("inbox", { saved: folded });
    s.view.cardH = 57;
    s.draw();
    expect(s.orders.at(-1)).toEqual(["a1", "a2"]);
    expect([s.view.cards.map((a) => a.address), s.view.cur, s.view.cardH]).toEqual([["a1", "a2"], "a1", 57]);
    expect(s.ran.filter(([c]) => c === "layout.resize").map(([, a]) => a.id)).toContain("spaces");
    expect(s.state["inbox.cursor"]).toBe(null);
  });
  test("switched off, it draws nothing, passes the keyboard on, and its fold is kept", async () => {
    const s = await live("inbox", { saved: { ...folded, "sidebar.off": { inbox: true } } });
    expect([words(s.draw()), val(s.draw(), "id")]).toEqual([[], "inbox-off"]);
    await s.give("focus");
    expect([s.ran.at(-1), s.took, s.folds()]).toEqual([["spaces-plus.focus"], [], []]);
    s.state["emergence.opened"] = { id: "inbox", at: Date.now() };
    s.draw();
    s.fire();
    expect(s.folds()).toEqual([]);
    s.state["sidebar.off"] = {};
    expect(words(s.draw())[0]).toBe("Inbox");
    expect([words(s.draw()).includes("Fix the tax"), s.state["sidebar.folds"]]).toEqual([false, { inbox: true }]);
  });
});

describe("folded Ports", () => {
  test("two rapid clicks reopen Ports even if the first save is not visible yet", async () => {
    const s = await live("ports");
    const root = s.draw(), snapshot = { ...s.state };
    stand.herdr.shared = (k) => snapshot[k];
    s.click(root);
    s.click(root);
    expect(s.folds()).toEqual([{ ports: true }]);
    stand.herdr.shared = (k) => s.state[k];
    s.state["sidebar.folds"] = { ports: true, inbox: true };
    s.draw();
    expect(s.folds()).toEqual([{ ports: true }, { inbox: true }]);
    expect(byId(s.draw(), "ports-list")).toBeDefined();
  });
  const folded = { "sidebar.folds": { ports: true } }, rows = SECTIONS.ports.has.rows;
  test("Working stays last, with the spare height above it", async () => {
    const root = (await live("ports", { saved: folded })).draw(), [head, spare, working, ...more] = inside(root);
    expect([val(head, "h"), calls(spare, "flex_1").length, inside(spare), val(working, "id"), val(working, "h"), more]).toEqual([41, 1, [], "ports-working", 32, []]);
  });
  test("with no ports, or an error, it's as if it had no fold: the same drawn, the same height, and no fold written", async () => {
    for (const [has, want] of [[{ rows: [] }, 32], [{ rows: [], error: "lsof not found" }, 64], [{ rows, error: "Couldn't read ports" }, 64]]) {
      const open = await live("ports", { has }), s = await live("ports", { has, saved: folded });
      expect([words(s.draw()), s.state["ports.want"]]).toEqual([words(open.draw()), want]);
      expect(byId(s.draw(), "ports-fold")).toBeUndefined();
      await s.give("focus");
      s.state["emergence.opened"] = { id: "ports", at: Date.now() };
      s.draw();
      s.fire();
      expect(s.folds()).toEqual([]);
    }
  });
  test("with no ports, down and up still pass the keyboard on", async () => {
    const s = await live("ports", { has: { rows: [] }, saved: folded });
    s.draw();
    await s.give("down");
    await s.give("up");
    expect([s.ran, s.took, s.folds()]).toEqual([[["side-chats.down"], ["inbox.focus"]], [], []]);
  });
  test("it still looks for ports and shares them, and comes back folded when there are some", async () => {
    const s = await live("ports", { has: { rows: [] }, saved: folded });
    s.draw();
    stand.herdr.exec = async (cmd, args) => ({ code: 0, stderr: "", stdout: cmd === "ps" ? "    7     1 01:00 /usr/bin/node\n"
      : args.includes("cwd") ? "p7\nn/h/shop\n" : "p7\ncnode\nn127.0.0.1:5173\n" });
    s.cx.every(5000);
    await tick();
    expect([s.state["ports.rows"], s.cx.notified > 0]).toEqual([["7:5173"], true]);
    expect([words(s.draw()), s.state["ports.want"]]).toEqual([["Ports", "1", "Working", "0"], 73]);
    stand.herdr.exec = async () => ({ code: 1, stdout: "", stderr: "" });
    s.cx.every(5000);
    await tick();
    expect([s.state["ports.rows"], words(s.draw()), s.state["ports.want"], s.folds()]).toEqual([[], ["Working", "0"], 32, []]);
  });
  test("asked for a port's card, it opens the card and stays folded", async () => {
    const s = await live("ports", { saved: folded });
    s.draw();
    s.state["ports.open"] = { key: "1:5173", at: 5 };
    s.draw();
    s.fire();
    expect([s.ran, s.folds(), s.took]).toEqual([[["overlay", "port-card"]], [], []]);
  });
  test("its height is shared once, however often it's drawn", async () => {
    const s = await live("ports", { saved: folded });
    for (let i = 0; i < 5; i++) s.draw();
    expect(s.writes.filter(([k]) => k === "ports.want")).toEqual([["ports.want", 73]]);
  });
});

describe("folded Side chats", () => {
  const folded = { "sidebar.folds": { "side-chats": true } };
  test("its last chat ends while it's folded: it goes; a chat later comes back to it folded", async () => {
    const s = await live("side-chats", { saved: folded }), chats = stand.herdr.terminals;
    expect([words(s.draw()), s.state["side-chats.want"]]).toEqual([["Side chats", "1"], 41]);
    stand.herdr.terminals = () => [];
    expect([words(s.draw()), inside(s.draw()), s.state["side-chats.want"]]).toEqual([[], [], 0]);
    await s.give("down");
    await s.give("up");
    s.state["emergence.opened"] = { id: "side-chats", at: Date.now() };
    s.draw();
    s.fire();
    expect([s.ran, s.folds()]).toEqual([[["ports.up"]], []]);
    stand.herdr.terminals = chats;
    s.cx.focus = false;
    expect([words(s.draw()), s.state["side-chats.want"], s.view.rows.length]).toEqual([["Side chats", "1"], 41, 1]);
  });
  test("switched off, it's gone, and its fold is kept", async () => {
    const s = await live("side-chats", { saved: { ...folded, "sidebar.off": { "side-chats": true } } });
    expect([words(s.draw()), s.state["side-chats.want"], s.state["sidebar.folds"]]).toEqual([[], 0, { "side-chats": true }]);
  });
});
