// Spaces' ← on a space with no worktree to delete and nothing to fold (close-key.js): it asks before closing the space,
// with stand-ins for Herdr's modules (mods/stand-ins.js).
import { test, expect, beforeEach } from "bun:test";
import { stand, initCx, textBox, booking } from "../stand-ins.js";
const { default: Spaces } = await import("./main.js");

const key = (folder, on = null) => JSON.stringify([on, folder]);
const SHOP = key("/r/shop/.git"), TAX = key("/w/tax");
const IDS = ["shop", "checkout", "hotfix", "notes", "docs"];
let saved, ran, opened, list, view, cx, next, timers;

beforeEach(() => {
  saved = {}; ran = []; opened = []; timers = [];
  list = IDS.map((id) => ({ id, name: id, folder: `/r/${id}`, active: id === "shop", status: "idle", tabs: [] }));
  globalThis.localStorage ??= { getItem: () => null, setItem() {} };
  stand.bars = [];
  stand.herdr = { layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: 268 } }] }), settings: () => ({ zoom: 1.2 }), window: () => null,
    panes: () => [], machines: () => [], agents: () => [], theme: () => new Proxy({}, { get: (_t, name) => name }), spaces: () => list, hc: async () => ({}),
    nextCommand: () => new Promise((r) => { next = r; }), shared: (k) => saved[k], setShared: (k, v) => { saved[k] = v; },
    run: (...a) => { ran.push(a); }, openOverlay: (o) => { opened.push(o); }, notify() {}, exec: async () => ({ code: 0, stdout: "", stderr: "" }) };
  cx = Object.assign(initCx(), { stop_propagation() {}, focus_handle: () => ({ is_focused: () => cx.focus, focus: () => { cx.focus = true; } }) });
  cx.timer.after = booking(() => timers);
  stand.input = textBox(cx);
  view = Object.create(Spaces.prototype);
  view.init({}, cx);
  const git = (name, branch, more = {}) => ({ name, branch, ahead: 0, behind: 0, repo: SHOP, top: `/r/${name}`, linked: false, ...more });
  Object.assign(view, {
    foldedSpaces: new Set(), folded: new Set(), othersOpen: new Set(["shop"]), reconnecting: {}, machines: [],
    git: {
      [key("/r/shop")]: git("shop", "spike"),
      [key("/r/checkout")]: git("shop", "feat/checkout", { linked: true, top: "/r/checkout" }),
      [key("/r/hotfix")]: git("billing", "fix/totals", { linked: true, repo: key("/r/billing/.git"), top: "/r/hotfix" }),
      [key("/r/notes")]: null, // no repo
      [key("/r/docs")]: git("shop", "spike", { top: "/r/shop" }), // a second space on shop's main checkout: listed alone
    },
    trees: { [SHOP]: { list: [{ path: "/r/shop", branch: "spike" }, { path: "/r/checkout", branch: "feat/checkout" }, { path: "/w/tax", branch: "feat/tax" }], track: {} } },
  });
});

const press = (cur, k, held = false) => { cx.focus = true; view.cur = cur; view.render(cx); view.key(k, cx, held); };
const settle = () => new Promise((r) => setTimeout(r, 0));
const closeDialog = (name) => ({ mod: "confirm-safe", kind: "window", key: "confirm-safe", width: 440, height: 242, props: {
  title: "Close space?", name, detail: "Its terminals end. The folder stays.", path: `/r/${name}`,
  action: "Close", danger: true, command: { name: "spaces-plus.close" } } });

test("⌫ on a space with no repo, or a second space on a main checkout, asks before closing it; nothing closes yet", () => {
  press("s:notes", "backspace");
  press("s:docs", "backspace");
  expect([ran, opened]).toEqual([[], [closeDialog("notes"), closeDialog("docs")]]);
});

test("the dialog's Close closes the space asked about, once; the keyboard comes back to Spaces after Herdr moves it", async () => {
  press("s:notes", "backspace");
  next("close");
  await settle();
  expect(ran).toEqual([["space.close", { id: "notes", confirmed: true }]]);
  cx.focus = false; // Herdr gave the next space's terminal the keyboard
  expect(timers.map((t) => t.ms)).toEqual([300]);
  timers.shift().fn(cx);
  expect(cx.focus).toBe(true);
  next("close"); // nothing asked now
  await settle();
  expect(ran.length).toBe(1);
});

test("← on a main checkout with rows under it folds; ⌫ on worktrees asks to delete", async () => {
  press("s:shop", "left");
  expect([[...view.foldedSpaces], opened]).toEqual([["shop"], []]);
  press("s:shop", "backspace"); // folded: still never closes
  expect(opened).toEqual([]);
  view.foldedSpaces = new Set();
  view.ask = (kind, t) => opened.push([kind, t.path]);
  for (const cur of ["s:checkout", "s:hotfix", `p:${TAX}`]) press(cur, "backspace");
  expect(opened).toEqual([["delete", "/r/checkout"], ["delete", "/r/hotfix"], ["delete", "/w/tax"]]);
});

test("→, h, and ⌫ with the filter box open close nothing", () => {
  for (const k of ["right", "h"]) press("s:notes", k);
  view.openBox();
  press("s:notes", "backspace");
  expect([ran, opened]).toEqual([[], []]);
});

test("the hint names ⌫ close on the rows it closes", async () => {
  const { hintOf } = await import("./lib.js");
  press("s:notes", "down"); // draws the rows
  const row = (k) => view.rows.find((r) => r.key === k);
  expect(["s:notes", "s:docs", "s:shop", "s:checkout"].map((k) => hintOf(row(k), false)))
    .toEqual(["⌫ close  ↵ open", "⌫ close  ↵ open", "← fold", "⌫ delete  a archive"]);
});

test("a delete asked just before, still reading Git, never opens over the close dialog", async () => {
  let open;
  const gate = new Promise((r) => { open = r; });
  stand.herdr.exec = async (_cmd, args) => { await gate; return { code: 0, stdout: args.includes("symbolic-ref") ? "refs/heads/feat/checkout\n" : "", stderr: "" }; };
  press("s:checkout", "backspace"); // delete: waits on Git
  press("s:notes", "backspace");
  open();
  for (let i = 0; i < 5; i++) await settle();
  expect(opened.map((o) => o.props.title)).toEqual(["Close space?"]);
  press("s:checkout", "backspace"); // a delete asked after it still opens
  for (let i = 0; i < 5; i++) await settle();
  expect(opened.map((o) => o.props.title)).toEqual(["Close space?", "Delete worktree?"]);
});

test("a space whose Git hasn't answered yet closes nothing: it could still be a repo or a worktree", () => {
  delete view.git[JSON.stringify([null, "/r/notes"])];
  press("s:notes", "backspace");
  expect([ran, opened]).toEqual([[], []]);
});

test("a main checkout whose worktree list hasn't been read yet closes nothing: it may have worktrees to fold", () => {
  list = list.filter((s) => s.id !== "checkout");
  view.trees = {};
  press("s:shop", "backspace");
  expect([ran, opened]).toEqual([[], []]);
});

test("a space whose terminal moved to another folder outside Git still closes on ⌫: Git answered for that folder", () => {
  list = list.map((s) => (s.id === "notes" ? { ...s, tabs: [{ id: "tb-notes" }] } : s));
  stand.herdr.panes = () => [{ tab: "tb-notes", cwd: "/r/elsewhere" }];
  view.git = { ...view.git, [key("/r/elsewhere")]: null };
  press("s:notes", "backspace");
  expect(opened.map((o) => [o.props.title, o.props.name, o.props.path])).toEqual([["Close space?", "notes", "/r/notes"]]);
});
