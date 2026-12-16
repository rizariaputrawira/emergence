// The keyboard and Spaces' filter box, by the section's real init(), timers, commands, holder, render() and keys.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import { stand, pressInBox } from "./stand-ins.js";
import { REPO, SECTIONS, KEYS, live, calls, val, all, byId } from "./sidebar-setup.js";

const { acts } = KEYS["spaces-plus"], XY = 'p:[null,"/r/shop-xy"]', START = Date.now(), FOLDED = { spaces: true };
const ROWS = ["s:s1", "s:s2", "o:s1", XY, "c:s1"]; // the repo, its worktree in a space (x), Other worktrees, one in none (xy), Clean up
const DIALOGS = [["backspace", "s:s2", "Delete worktree?"], ["a", "s:s2", "Archive worktree?"], ["backspace", XY, "Delete worktree?"], ["a", XY, "Archive worktree?"],
  ...ROWS.map((row) => ["shift-backspace", row, "worktree-sweep"]), ["enter", "c:s1", "worktree-sweep"]]; // what keys ask, and on which row

const has = (s) => (s.cx.focus ? "list" : s.box.held ? "box" : "terminal"); // who has the keyboard
const put = (s, place) => { s.box.held = place === "box"; s.cx.focus = place === "list"; }; // it goes there by itself, with no event
const lose = (s) => put(s, "terminal"); // to a popup, a click, another section
const draw = (s) => { s.root = s.draw(); };
const press = (s, id, event = "on_click", button) => { // a handler as it was last drawn
  const on = calls(byId(s.root, id), event);
  (button ? on.find(([, b]) => b === button) : on.at(-1)).at(-1)({}, Object.assign(Object.create(s.cx), { stop_propagation() {} }));
};
const settled = async () => { for (let i = 0; i < 20; i++) await null; }; // a dialog opens once git has answered, which it does at once here
const overlays = (s) => s.ran.filter(([c]) => c === "overlay").map(([, what]) => what);

// Spaces with ROWS listed, and the pointer on its heading. s.behind(): shared() stays as it is until s.catchUp().
async function section({ from = "terminal", folds = [] } = {}) {
  const git = (branch, linked) => ({ name: "shop", branch, ahead: 0, behind: 0, repo: REPO, top: linked ? `/r/shop-${branch}` : "/r/shop", linked });
  const s = await live("spaces-plus", { has: { ...SECTIONS["spaces-plus"].has, othersOpen: new Set(["s1"]), foldedSpaces: new Set(folds), seen: new Set(["s1", "s2"]),
    git: { [JSON.stringify([null, "/r/shop"])]: git("main", false), [JSON.stringify([null, "/r/shop-x"])]: git("x", true) },
    trees: { [REPO]: { list: [{ path: "/r/shop", branch: "main" }, { path: "/r/shop-x", branch: "x" }, { path: "/r/shop-xy", branch: "xy" }], track: {} } } } });
  const [shop] = stand.herdr.spaces();
  s.view.refreshGit = () => {}; // archiving asks Git again: these spaces stay as they are
  Object.assign(stand.herdr, { spaces: () => [shop, { id: "s2", name: "x", folder: "/r/shop-x", tabs: [] }], notify: (a) => s.ran.push(["notify", a.title]),
    watchFolder: () => new Promise(() => {}), // it answers when something changes, and nothing does
    openOverlay: (o) => s.ran.push(["overlay", o.props.title ?? o.mod]), exec: async (cmd, args) => { s.ran.push([cmd, args]); return { code: 0, stdout: "", stderr: "" }; } });
  s.behind = () => { const stale = { ...s.state }; stand.herdr.shared = (k) => stale[k]; };
  s.catchUp = () => { stand.herdr.shared = (k) => s.state[k]; };
  put(s, from);
  draw(s);
  val(byId(s.root, "spaces-heading"), "on_hover")(true, s.cx);
  draw(s);
  return Object.assign(s, { took: [], afters: [] });
}
// Filter has been clicked, and nothing drawn since. late: Spaces was folded, and shared() is behind.
async function clicked({ from = "list", late = false, folds } = {}) {
  const s = await section({ from, folds });
  if (late) { s.state["sidebar.folds"] = FOLDED; draw(s); s.behind(); }
  s.view.cur = "s:s2";
  press(s, "spaces-filter");
  s.ran.length = 0;
  return s;
}
// The box has the keyboard, with text typed in it and the cursor on row n.
async function typing({ text = "", n = 0, folds } = {}) {
  const s = await clicked({ from: "terminal", folds });
  draw(s); s.fire();
  s.box.type(text);
  draw(s);
  s.rows = s.view.rows.map((r) => r.key);
  s.view.cur = s.rows[n];
  draw(s);
  expect([has(s), s.view.cur]).toEqual(["box", s.rows[n]]);
  return s;
}
// A key as it reaches the section, with no draw: what it ran (a dialog by its name), and whether it changed anything.
const state = (s) => JSON.stringify([s.view.cur, [...s.view.foldedSpaces], [...s.view.othersOpen], s.state["sidebar.folds"], s.view.filtering, s.took.length, has(s)]);
async function inList(s, k, is_held = false) {
  const was = state(s);
  s.ran.length = 0;
  val(s.root, "on_key_down")({ key: k.split("-").at(-1), keystroke: k, is_held }, s.cx);
  await settled();
  return [s.ran.filter(([c]) => c !== "layout.resize" && c !== "git").map(([c, what]) => (c === "overlay" ? what : c)), state(s) !== was];
}
const NOTHING = [[], false];
async function asks(s) { // with the box closed, every key that asks does when freshly pressed (held repeats are ignored)
  s.state["sidebar.folds"] = {};
  Object.assign(s.view, { othersOpen: new Set(["s1"]), foldedSpaces: new Set() });
  draw(s);
  for (const [k, row, dialog] of DIALOGS) {
    put(s, "list");
    s.view.cur = row;
    expect([k, row, false, await inList(s, k, false)]).toEqual([k, row, false, [[dialog], false]]);
    expect([k, row, true, await inList(s, k, true)]).toEqual([k, row, true, k === "enter" ? [[dialog], false] : NOTHING]);
  }
}

afterEach(() => { setSystemTime(); });

// Rule 1. Nothing can tell who has the keyboard, so this must hold wherever it is and however it got there.
describe("while the box is open, no key opens a delete, archive or bulk-delete dialog", () => {
  test("the list loses the keyboard for one draw after the click, and gets it back by itself", async () => {
    for (const [k, row] of DIALOGS) for (const is_held of [false, true]) {
      const s = await clicked();
      lose(s); draw(s);
      put(s, "list"); draw(s); s.fire();
      put(s, "list");
      s.view.cur = row;
      expect([k, row, is_held, s.view.filtering, (await inList(s, k, is_held))[0]]).toEqual([k, row, is_held, true, []]);
    }
  });

  const EVENTS = {
    draw, timers: (s) => s.fire(), list: (s) => put(s, "list"), terminal: lose, // these four are tried in longer orders
    box: (s) => put(s, "box"), "focus command": (s) => s.give("focus"), "back command": (s) => s.give("back"), "1 s": () => setSystemTime(START + 1001),
    text: (s) => s.box.type("xy"), "other text": (s) => s.box.type("x"), submit: (s) => s.box.submit(), "Expand all": (s) => press(s, "spaces-expand"), "+": (s) => press(s, "space-new"),
    "late fold": (s) => { s.state["sidebar.folds"] = FOLDED; }, "shared() catches up": (s) => s.catchUp(),
    "⌘B": (s) => { s.state["emergence.opened"] = { id: "spaces-plus", at: Date.now() }; },
    "a dialog opens": (s) => { s.state["emergence.over"] = { at: Date.now(), open: true }; }, "a dialog closes": (s) => { s.state["emergence.over"] = { at: Date.now() + 1, open: false, went: false }; },
  };
  const ALL = Object.keys(EVENTS), orders = (names, n) => (n ? orders(names, n - 1).flatMap((o) => names.map((e) => [...o, e])) : [[]]);
  const STARTS = { "from the list": {}, "from a terminal": { from: "terminal" }, "from the list, folded, with shared() behind": { late: true } };

  // Every key, new and held, on every row drawn, wherever the keyboard is, with the box's own handler and the check at
  // the start of key() (a handle that always says it's focused passes it) each there and not. Returns those that ask.
  function wrong(s) {
    const { view, root, state: saved } = s, rows = view.rows.map((r) => r.key), kept = { filtering: true, opened: view.opened, next: view.next }, out = [];
    const real = view.fh.is_focused, own = val(byId(root, "spaces-box"), "on_key_down"), outer = val(root, "on_key_down");
    let stopped;
    const cx = Object.assign(Object.create(s.cx), { stop_propagation: () => { stopped = true; } });
    for (const place of ["list", "box", "terminal"]) for (const handler of [true, false]) for (const check of [true, false]) for (const row of rows) for (const k of acts) for (const is_held of [false, true]) {
      s.ran.length = 0;
      stopped = false;
      s.state = saved; // a key can open a folded Spaces, which closes a box left open in it
      Object.assign(view, kept, { cur: row });
      put(s, place);
      view.fh.is_focused = check ? real : () => true;
      const e = { key: k.split("-").at(-1), keystroke: k, is_held };
      if (place === "box" && handler) own?.(e, cx);
      if (!stopped) outer(e, cx);
      if (s.ran.some(([c]) => c === "git" || c === "overlay")) out.push({ place, handler, check, row, k, is_held }); // to delete or archive, it asks git first
    }
    view.fh.is_focused = real;
    return out;
  }
  async function tried(s, order) {
    for (const e of order) await EVENTS[e](s);
    const open = s.view.filtering;
    if (open) expect([order, wrong(s).slice(0, 3)]).toEqual([order, []]);
    else { s.catchUp(); await asks(s); } // closed: they all work again
    return open;
  }
  test.each(Object.keys(STARTS))("%s: whatever happens since the click, in any order", async (start) => {
    const opens = new Set();
    for (const order of [0, 1, 2].flatMap((n) => orders(ALL, n))) {
      setSystemTime(START);
      opens.add(await tried(await clicked(STARTS[start]), order));
    }
    expect(opens.has(true)).toBe(true);
  }, 60000);
  test("the keyboard moving between its draws and timers", async () => {
    for (const order of orders(ALL.slice(0, 4), 4)) expect([order, await tried(await clicked(), order)]).toEqual([order, true]);
  }, 60000);
  test("once the box has had the keyboard, with blank text, a folded repo and two texts", async () => {
    for (const at of [{}, { folds: ["s1"] }, { text: "x" }, { text: "xy" }]) for (const order of [0, 1].flatMap((n) => orders(ALL, n))) {
      setSystemTime(START);
      await tried(await typing(at), order);
    }
  }, 60000);

  test("in a Spaces folded late too: they do not open it, which would close the box and let the next repeat ask", async () => {
    for (const late of [false, true]) for (const [k, row] of [...DIALOGS, ...ROWS.map((r) => ["enter", r])]) {
      const s = late ? await clicked({ late }) : await typing();
      s.state["sidebar.folds"] = FOLDED;
      put(s, "list");
      s.view.cur = row;
      for (const _ of "123") expect([late, k, row, await inList(s, k, true), s.view.filtering]).toEqual([late, k, row, NOTHING, true]);
    }
  });

  test("but the right-click menus, a click on Clean up and the dialog commands still do, from the click on", async () => {
    const menu = (id) => (s) => press(s, id, "on_mouse_down", "right");
    const WAYS = { "row-menu": [menu("space-s2"), menu(`wt-${XY}`)], menu: [menu("space-s1")], "Delete worktree?": [(s) => s.give("ask-delete")],
      "Archive worktree?": [(s) => s.give("ask-archive")], "worktree-sweep": [(s) => s.give("ask-sweep"), (s) => press(s, "clean-c:s1")] };
    for (const [dialog, ways] of Object.entries(WAYS)) for (const way of ways) for (const drawn of [false, true]) for (const place of ["list", "box", "terminal"]) {
      const s = await clicked();
      s.view.menuFor = { on: null, path: "/r/shop-xy", label: "xy", branch: "xy", space: null };
      if (drawn) { draw(s); s.fire(); draw(s); }
      put(s, place);
      await way(s);
      await settled();
      expect([dialog, drawn, place, s.view.filtering, overlays(s)]).toEqual([dialog, drawn, place, true, [dialog]]);
    }
  });

  test("it ends when the box closes, however it closes: the next focus opens Spaces and goes to the list, and they all ask again, new or held", async () => {
    const tool = (id) => (s) => press(s, id);
    const WAYS = { Filter: tool("spaces-filter"), Show: tool("spaces-current"), "Collapse all": tool("spaces-collapse"), "its name": tool("spaces-fold"),
      "a late fold": (s) => { s.state["sidebar.folds"] = FOLDED; draw(s); s.fire(); }, Esc: (s) => { pressInBox(s.root, "escape", s.cx, s.box); s.fire(); } };
    for (const [way, close] of Object.entries(WAYS)) {
      const s = await typing({ text: "xy", n: 1 });
      close(s);
      expect([way, s.view.filtering]).toEqual([way, false]);
      lose(s);
      s.box.log = [];
      await s.give("focus");
      expect([way, has(s), s.box.log, s.state["sidebar.folds"] ?? {}]).toEqual([way, "list", [], {}]);
      await asks(s);
    }
  });
});

describe("the list's keys while the box is open", () => {
  const OPENS = { "s:s1": ["space.select"], "s:s2": ["space.select"], [XY]: ["space.new"] };
  test("a held Enter does nothing, from the click on; a new one acts. With the box closed, both act", async () => {
    for (const start of [typing, clicked, async () => { const s = await clicked(); draw(s); return s; }]) for (const row of ROWS) {
      const s = await start();
      put(s, "list");
      s.view.cur = row;
      expect([row, await inList(s, "enter", true), await inList(s, "enter", true)]).toEqual([row, NOTHING, NOTHING]);
      expect([row, await inList(s, "enter")]).toEqual([row, [OPENS[row] ?? [], row === "o:s1"]]); // Other worktrees opens or closes
      press(s, "spaces-filter");
      put(s, "list");
      for (const is_held of [false, true]) expect([row, is_held, (await inList(s, "enter", is_held))[0]]).toEqual([row, is_held, row === "c:s1" ? ["worktree-sweep"] : OPENS[row] ?? []]);
    }
  });
  test("no key changes a saved fold: ←, → and l do nothing, and h only goes to a row's repo. ↑, ↓, j, k and the keys that leave work", async () => {
    for (const folds of [[], ["s1"]]) for (const text of ["", "x"]) for (const k of ["left", "right", "shift-left", "backspace", "delete", "shift-backspace", "a", "h", "l"]) {
      const s = await typing({ text, folds });
      for (const row of s.rows) for (const is_held of [false, true]) {
        put(s, "list");
        s.view.cur = row;
        const [ran] = await inList(s, k, is_held);
        expect([folds, text, k, row, ran, s.view.cur, [...s.view.foldedSpaces], [...s.view.othersOpen]]).toEqual([folds, text, k, row, [], k === "h" ? "s:s1" : row, folds, ["s1"]]);
      }
    }
    const s = await typing();
    put(s, "list");
    for (const [k, cur] of [["down", "s:s2"], ["j", "o:s1"], ["k", "s:s2"], ["up", "s:s1"]]) { await inList(s, k); expect([k, s.view.cur]).toEqual([k, cur]); }
    for (const [k, ran] of [["ctrl-j", "inbox.focus"], ["ctrl-l", "pane.focus"], ["escape", "pane.focus"]]) expect([k, await inList(s, k)]).toEqual([k, [[ran], false]]);
    press(s, "fold-s1", "on_mouse_down", "left"); // blank text: its chevron still folds it
    expect([...s.view.foldedSpaces]).toEqual(["s1"]);
  });
});

// A key pressed in the box goes from it out to the section's own on_key_down. The box's handler stops arrows, Enter and
// Esc (never a letter, which would then not be typed), and the check at the start of key() the rest. Each is tried alone.
describe("keys pressed in the box", () => {
  const MOVES = ["left", "right", "up", "down", "enter", "escape"], mods = ["cmd", "ctrl", "alt", "shift", "cmd-shift", "fn"].flatMap((m) => MOVES.map((k) => `${m}-${k}`));
  const others = ["ctrl-j", "ctrl-l", "ctrl-k", "ctrl-h", "delete", "backspace", "cmd-backspace", "home", "end", "pageup", "pagedown", "tab", "space", "x", "X", "5"];
  const every = [...new Set([...acts, ...MOVES, ...mods, ...others])];
  async function places() { // every row of each list: blank text, a folded repo, and two that filter
    const out = [];
    for (const at of [{ text: "" }, { text: "", folds: ["s1"] }, { text: "x" }, { text: "xy" }]) out.push(...(await typing(at)).rows.map((_, n) => ({ ...at, n })));
    return out;
  }
  async function pressed(s, k, skip) {
    const was = state(s);
    s.ran.length = 0;
    const stopped = pressInBox(s.root, k, s.cx, s.box, { skip });
    await settled();
    return { stopped, ran: s.ran.filter(([c]) => c !== "layout.resize"), same: state(s) === was };
  }

  test.each([["both protections", []], ["only the check in key()", ["spaces-box"]]])("%s: no key runs, opens, folds or moves anything", async (_what, skip) => {
    for (const at of await places()) {
      const s = await typing(at);
      for (const k of every) {
        expect([at, k, await pressed(s, k, skip)]).toEqual([at, k, { stopped: !skip.length && MOVES.includes(k.split("-").at(-1)), ran: [], same: true }]);
        expect([k, s.box.value()]).toEqual([k, k.length === 1 ? at.text + k : at.text]); // a character is still typed
        s.box.type(at.text);
      }
      expect([s.took, has(s)]).toEqual([[], "box"]);
    }
  });
  test("only the box's handler: only letters, ctrl-j and ctrl-l can act on the list, and no letter opens anything", async () => {
    const did = new Set();
    for (const at of await places()) for (const k of every) {
      const s = await typing(at);
      s.view.fh.is_focused = () => true;
      const { ran, same } = await pressed(s, k);
      if (ran.length || !same) did.add(k);
      expect([at, k, ran.filter(([what]) => what !== "inbox.focus" && what !== "pane.focus")]).toEqual([at, k, []]);
    }
    expect([...did].sort()).toEqual(["ctrl-j", "ctrl-l", "h", "j", "k"]);
  });

  // Enter sends submit, before or after it arrives as a key (if it does). during: the timer that gives the list the
  // keyboard fires after each step of the press, not once it's over.
  test.each([["after the press", false], ["before the press reaches the section", true]])("one press never both gives the list the keyboard and acts on a row: the timer %s", async (_when, during) => {
    for (const [text, n] of [["x", 0], ["xy", 1], ["", 1]]) for (const [k, submit] of [["down"], ["escape"], ["enter", "first"], ["enter", "last"], ["enter", "only"]]) {
      const s = await typing({ text, n });
      let stopped = false;
      const event = { key: k, keystroke: k }, cx = Object.assign(Object.create(s.cx), { stop_propagation: () => { stopped = true; } });
      const steps = [["first", "only"].includes(submit) && (() => s.box.submit()), submit !== "only" && (() => val(byId(s.root, "spaces-box"), "on_key_down")(event, cx)),
        submit !== "only" && (() => { if (!stopped) val(s.root, "on_key_down")(event, cx); }), submit === "last" && (() => s.box.submit())];
      s.ran.length = 0;
      for (const step of steps.filter(Boolean)) { step(); if (during) s.fire(); }
      s.fire();
      await settled();
      expect([text, k, submit, s.took.length > 0, has(s), s.ran.filter(([c]) => c !== "layout.resize")]).toEqual([text, k, submit, true, "list", []]);
    }
  });
  test("with only the check in key(), Enter's submit and its key do no more than give the list the keyboard", async () => {
    for (const first of [true, false]) {
      const s = await typing({ text: "xy", n: 1 });
      if (first) s.box.submit();
      expect((await pressed(s, "enter", ["spaces-box"])).ran).toEqual([]);
      if (!first) s.box.submit();
      expect(has(s)).toBe("box");
      s.fire();
      expect([has(s), s.took.length, s.ran, s.view.cur]).toEqual(["list", 1, [], XY]);
    }
  });
  test("with the box closed, nothing else in Spaces can have the keyboard", async () => {
    const { root } = await section();
    expect(all(root).filter((e) => calls(e, "track_focus").length || calls(e, "on_key_down").length)).toEqual([root]);
    expect(all(root).filter((e) => ["Input", "Textarea", "Editor"].includes(e.calls?.[0][0]) || calls(e, "tab_index").length || calls(e, "tab_stop").length)).toEqual([]);
  });
});

// Every way Spaces takes the keyboard back, through its real command loop, holder and timers.
describe("Spaces takes the keyboard back", () => {
  const worktree = { key: "k", on: null, path: "/r/gone", label: "gone", space: "s9" };
  const ASKS = {
    "focus (pane.go, ctrl-k in the Inbox, or sent again after a popup)": (s) => s.give("focus"),
    "⌘B (a fresh opened)": (s) => { s.state["emergence.opened"] = { id: "spaces-plus", at: Date.now() }; draw(s); s.fire(); },
    "a dialog from the list closing": (s) => {
      put(s, "list"); draw(s); lose(s); // what the last draw saw
      for (const over of [{ at: 1, open: true }, { at: 2, open: false, went: false }]) { s.state["emergence.over"] = over; draw(s); }
      s.fire();
    },
    "300 ms after archiving": async (s) => { s.view.asked = { kind: "archive", target: worktree, keys: true }; await s.give("archive"); s.cx.notified = 0; s.fire(); expect(s.cx.notified).toBe(1); },
    "300 ms after a bulk delete": async (s) => { s.view.sweepKeys = true; s.state["spaces.sweep"] = { at: Date.now(), remove: [worktree], skip: [] }; await s.give("sweep"); s.cx.notified = 0; s.fire(); expect(s.cx.notified).toBe(1); },
  };
  const toList = (s) => { pressInBox(s.root, "down", s.cx, s.box); s.fire(); expect(has(s)).toBe("list"); draw(s); };
  const given = (s) => [has(s), s.took.length, focuses(s)];
  const focuses = (s) => s.box.log.filter(([what]) => what === "focus").length;
  const fresh = (s) => { Object.assign(s, { took: [], afters: [] }); s.box.log = []; };

  test.each(Object.keys(ASKS))("%s: with the box open it gets it, whichever part had it last", async (ask) => {
    for (const last of ["box", "list", "terminal"]) for (const text of ["", "xy"]) {
      const s = await typing({ text });
      if (last === "list") toList(s); else put(s, last);
      draw(s);
      lose(s);
      fresh(s);
      await ASKS[ask](s);
      expect([ask, last, text, given(s), s.view.filtering, s.box.value()]).toEqual([ask, last, text, ["box", 0, 1], true, text]);
    }
  });
  test.each(Object.keys(ASKS))("%s: with it closed, the list gets it, as before, and held keys act", async (ask) => {
    for (const opened of [false, true]) {
      const s = opened ? await typing() : await section();
      if (opened) { press(s, "spaces-filter"); draw(s); }
      lose(s);
      fresh(s);
      await ASKS[ask](s);
      expect([ask, opened, given(s)]).toEqual([ask, opened, ["list", 1, 0]]);
      await asks(s);
    }
  });
  test("with the sidebar hidden, neither gets it; once it's shown again, the box does", async () => {
    const s = await typing({ text: "xy" }), { layout } = stand.herdr;
    lose(s);
    fresh(s);
    stand.herdr.layout = () => ({ id: "root", children: [{ id: "sidebar", hidden: true, children: [] }] });
    for (const ask of ["focus (pane.go, ctrl-k in the Inbox, or sent again after a popup)", "300 ms after archiving", "300 ms after a bulk delete"]) {
      await ASKS[ask](s);
      expect([ask, given(s)]).toEqual([ask, ["terminal", 0, 0]]);
    }
    stand.herdr.layout = layout;
    await s.give("focus");
    expect(given(s)).toEqual(["box", 0, 1]);
  });
  test.each(Object.keys(ASKS).filter((ask) => !ask.includes("⌘B") && !ask.includes("dialog")))("%s: a late fold, with no draw since: the box closes with blur(), then Spaces opens and the list gets it", async (ask) => {
    for (const place of ["box", "terminal", "list"]) {
      const s = place === "list" ? await clicked() : await typing({ text: "xy" });
      draw(s); // clicked: its timer hasn't come yet
      put(s, place);
      s.state["sidebar.folds"] = FOLDED;
      Object.assign(s, { took: [] });
      s.box.log = [];
      await ASKS[ask](s);
      s.fire();
      expect([place, s.box.log, s.view.filtering, s.took, has(s)]).toEqual([place, [["blur"], ["set_value", ""]], false, [{}], "list"]);
      await asks(s);
    }
  });
  test("a box that hasn't been drawn yet is left to that draw, and one just drawn is given it only once", async () => {
    for (const late of [false, true]) for (const from of ["list", "terminal"]) {
      const s = await clicked({ from, late });
      fresh(s);
      await s.give("focus");
      expect([late, from, given(s), s.view.filtering]).toEqual([late, from, [from, 0, 0], true]);
      s.catchUp();
      draw(s); s.fire();
      expect([late, from, given(s)]).toEqual([late, from, ["box", 0, 1]]);

      const t = await clicked({ from });
      fresh(t);
      draw(t);
      await t.give("focus"); // just before its timer
      expect(given(t)).toEqual(["box", 0, 1]);
      lose(t);
      t.fire();
      expect(given(t)).toEqual(["terminal", 0, 1]);
    }
  });
  test("a box that hasn't been drawn, and was told not to take it (Expand all): it's left alone; once drawn, it gets it", async () => {
    const s = await clicked({ late: true });
    fresh(s);
    press(s, "spaces-expand");
    await s.give("focus");
    s.catchUp();
    draw(s); s.fire();
    expect([given(s), s.view.filtering]).toEqual([["list", 0, 0], true]);
    await s.give("focus");
    expect(given(s)).toEqual(["box", 0, 1]);
  });
  test("it leaves a waiting scroll alone", async () => {
    const s = await typing({ text: "xy" }), scrolled = [];
    s.view.list = { scroll_to_item: (at) => scrolled.push(s.view.drawn[at]) };
    pressInBox(s.root, "down", s.cx, s.box); s.fire();
    await s.give("focus");
    draw(s); draw(s);
    expect([has(s), scrolled]).toEqual(["box", [XY]]);
  });
});

describe("opening the box gives it the keyboard", () => {
  const given = (s) => [has(s), s.box.log.filter(([what]) => what === "focus").length];
  const MOMENTS = { "before the draw": () => {}, "between its draws and its timer": (s) => { for (let n = 0; n < 3; n++) { draw(s); expect(s.afters.map((t) => t.ms)).toEqual([0]); } } };
  const over = (s) => { for (let n = 0; n < 2; n++) { s.catchUp(); draw(s); s.fire(); } };

  test("once: one 0 ms timer however often it's drawn, nothing written until then, and one redraw", async () => {
    setSystemTime(START);
    for (const from of ["list", "terminal"]) for (const late of [false, true]) {
      const s = await clicked({ from, late });
      if (late) { for (let n = 0; n < 3; n++) draw(s); expect([given(s), s.afters.map((t) => t.ms)]).toEqual([[from, 0], [1001]]); s.catchUp(); }
      s.afters = [];
      draw(s);
      Object.assign(s, { writes: [] });
      s.cx.notified = 0;
      for (let n = 0; n < 5; n++) { draw(s); expect([s.afters.map((t) => t.ms), s.writes, s.cx.notified]).toEqual([[0], [], 0]); }
      s.fire();
      expect([from, late, given(s), s.took, s.afters, s.cx.notified]).toEqual([from, late, ["box", 1], [], [], 1]);
      lose(s);
      over(s);
      expect([from, late, given(s)]).toEqual([from, late, ["terminal", 1]]);
    }
  });
  test("however the keyboard has moved since the click, and whatever was open", async () => {
    for (const place of ["list", "terminal"]) for (const at of Object.values(MOMENTS)) {
      const s = await clicked();
      at(s);
      put(s, place);
      for (const id of ["emergence.over", "emergence.opened"]) s.state[id] = { at: Date.now(), open: true, id: "inbox" };
      draw(s); s.fire();
      expect([place, given(s)]).toEqual([place, ["box", 1]]);
    }
  });
  test("within 1 s of the click, when its timer comes", async () => {
    for (const drawnAt of [0, 999, 1000, 1001]) for (const firedAt of [999, 1000, 1001]) if (firedAt >= drawnAt) {
      setSystemTime(START);
      const s = await clicked();
      setSystemTime(START + drawnAt);
      draw(s);
      setSystemTime(START + firedAt);
      s.fire();
      const in1s = firedAt <= 1000;
      expect([drawnAt, firedAt, given(s)]).toEqual([drawnAt, firedAt, in1s ? ["box", 1] : ["list", 0]]);
      if (!in1s) { over(s); expect([given(s), s.view.next]).toEqual([["list", 0], null]); }
    }
  });
  const tool = (id) => (s) => press(s, id);
  const CANCELS = { "Expand all": tool("spaces-expand"), "+": tool("space-new"), "Show the current space": tool("spaces-current"), "Filter again": tool("spaces-filter"),
    "Collapse all": tool("spaces-collapse"), "Spaces' name": tool("spaces-fold"), "spaces-plus.back": (s) => s.give("back") };
  test.each(Object.keys(CANCELS))("%s cancels it", async (what) => {
    for (const [moment, at] of Object.entries(MOMENTS)) for (const from of ["list", "terminal"]) {
      const s = await clicked({ from });
      at(s);
      await CANCELS[what](s);
      s.state["sidebar.folds"] = {};
      over(s);
      expect([what, moment, from, given(s)]).toEqual([what, moment, from, [from, 0]]);
    }
  });
  test("spaces-plus.back leaves a waiting scroll alone", async () => {
    const s = await section(), scrolled = [];
    s.view.list = { scroll_to_item: (at) => scrolled.push(s.view.drawn[at]) };
    press(s, "spaces-current");
    await s.give("back");
    draw(s);
    expect(scrolled).toEqual(["s:s1"]);
  });
  test("closed and opened again before its timer comes: that timer does nothing, and the new one's does", async () => {
    setSystemTime(START); // both are opened in the same millisecond
    const s = await clicked();
    draw(s);
    press(s, "spaces-filter"); press(s, "spaces-filter");
    s.fire();
    expect([given(s), s.view.filtering]).toEqual([["list", 0], true]);
    draw(s); s.fire();
    expect(given(s)).toEqual(["box", 1]);
  });
  test("an old timer that comes after the reopened box was drawn does nothing, and the new one's gives the box the keyboard once", async () => {
    setSystemTime(START);
    const s = await clicked();
    draw(s); // the first box's timer
    press(s, "spaces-filter"); press(s, "spaces-filter");
    draw(s); // the second box's timer
    expect(s.afters.map((t) => t.ms)).toEqual([0, 0]);
    s.afters.shift().fn(s.cx);
    expect([given(s), s.view.filtering]).toEqual([["list", 0], true]);
    s.afters.shift().fn(s.cx);
    expect(given(s)).toEqual(["box", 1]);
  });
  test("with the sidebar hidden or Spaces folded when its timer comes, it isn't given it, then or later", async () => {
    for (const [what, stop] of [["hidden", () => { stand.herdr.layout = () => ({ id: "root", children: [{ id: "sidebar", hidden: true, children: [] }] }); }],
      ["folded", (s) => { s.state["sidebar.folds"] = FOLDED; }]]) {
      const s = await clicked(), { layout } = stand.herdr;
      draw(s);
      stop(s);
      lose(s);
      s.cx.notified = 0;
      s.fire();
      expect([what, given(s), s.cx.notified]).toEqual([what, ["terminal", 0], 0]);
      stand.herdr.layout = layout;
      s.state["sidebar.folds"] = {};
      over(s);
      expect([what, given(s)]).toEqual([what, ["terminal", 0]]);
    }
  });
});

// The dialog is for the worktree that was right-clicked; asks keep counting when the box opens.
describe("delete and archive dialogs, with the box and the cursor", () => {
  const confirms = () => { const out = []; Object.assign(stand.herdr, { openOverlay: (o) => { if (o.mod === "confirm-safe") out.push([o.props.title, o.props.path]); } }); return out; }; // the row menu is no dialog
  const removed = (s) => s.ran.filter(([c, a]) => c === "git" && a.includes("remove")).map(([, a]) => a);

  test("the dialog's worktree is acted on, not the one the cursor has moved to", async () => {
    for (const [ask, choice] of [["ask-delete", "delete"], ["ask-archive", "archive"], ["ask-delete", "force-delete"]]) {
      const s = await section({ from: "list" }), shown = confirms();
      press(s, `wt-${XY}`, "on_mouse_down", "right");
      s.view.cur = "s:s2"; // the worktree in space x, another one
      draw(s);
      await s.give(ask);
      await settled();
      expect([ask, shown]).toEqual([ask, [[ask === "ask-delete" ? "Delete worktree?" : "Archive worktree?", "/r/shop-xy"]]]);
      s.view.cur = "s:s2";
      await s.give(choice);
      await settled();
      expect([choice, removed(s), s.ran.filter(([c]) => c === "space.close")]).toEqual([choice,
        choice === "archive" ? [] : [["-C", "/r/shop-xy", "worktree", "remove", ...(choice === "force-delete" ? ["--force"] : []), "/r/shop-xy"]], []]);
      expect([choice, s.state["spaces.archived"]]).toEqual([choice, choice !== "archive" ? undefined : { [JSON.stringify([null, "/r/shop-xy"])]: null }]);
    }
  });

  test("two asks, then the box opens: the next ask's dialog still opens, and is the one acted on", async () => {
    const s = await section({ from: "list" }), shown = confirms();
    for (const [id, ask] of [[`wt-${XY}`, "ask-archive"], ["space-s2", "ask-delete"]]) {
      press(s, id, "on_mouse_down", "right");
      await s.give(ask);
      await settled();
    }
    expect(shown.length).toBe(2);
    press(s, "spaces-filter");
    draw(s); s.fire(); draw(s);
    expect(s.view.filtering).toBe(true);
    press(s, `wt-${XY}`, "on_mouse_down", "right");
    await s.give("ask-delete");
    await settled();
    expect(shown.at(-1)).toEqual(["Delete worktree?", "/r/shop-xy"]);
    expect(shown.length).toBe(3);
    await s.give("delete");
    await settled();
    expect(removed(s)).toEqual([["-C", "/r/shop-xy", "worktree", "remove", "/r/shop-xy"]]);
  });
});
