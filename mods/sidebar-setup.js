// What the sidebar's tests share (sidebar.test.js, sidebar-filter.test.js): its four sections with something of
// everything they list, what Herdr answers, a section at work, and how to read what it draws. Not a test, nor a mod.
import { stand, colors, initCx, textBox, booking, noKeyAsks } from "./stand-ins.js";

export const REPO = JSON.stringify([null, "/r/shop/.git"]);
const program = { agent: true, key: "claude", name: "Claude Code" };
export const SECTIONS = {
  "spaces-plus": {
    has: { // a repo with a worktree, and a machine in each state
      git: { [JSON.stringify([null, "/r/shop"])]: { name: "shop", branch: "spike", ahead: 1, behind: 0, repo: REPO, top: "/r/shop", linked: false } },
      trees: { [REPO]: { list: [{ path: "/r/shop", branch: "spike" }, { path: "/r/shop-x", branch: "x" }], track: {} } },
      machines: [{ name: "a-login", state: "needs_login" }, { name: "b-new", state: "unreachable", why: 'a different core answers there ("z")' },
        { name: "c-empty", state: "connected" }, { name: "d-loading", state: "connected" }, { name: "e-asleep", state: "asleep" }],
      reconnecting: { "f-again": { machine: { name: "f-again", state: "unreachable" }, busy: true, error: "No route" } },
    },
    says: ["Spaces", "← fold", "shop", "spike", "↑1", "Other worktrees", "This computer", "+", "a-login", "needs a login: run", "hc machine login a-login", "Copy",
      "New space there", "b-new", "rebuilt ·", "Connect", "c-empty", "d-loading", "Loading…", "e-asleep", "asleep", "f-again", "No route", "Connecting…"],
    clicks: ["space-new", "machine-local", "machine-add-local", "machine-login-copy-a-login", "machine-new-a-login", "machine-connect-b-new", "machine-new-c-empty"],
    list: [null, "s:s1", "o:s1", ...Array(11).fill(null)], // this computer, then a-login's 3, b's 1, c's, d's and e's 2, and f's 1
    shares: { "spaces.want": 31 + 14 + (28 + 28) + (6 + 1) * 26, "spaces.cursor": { kind: "space", id: "s1" } }, // header, pad, the rows, a head a machine
  },
  inbox: {
    has: { ownH: 400 },
    says: ["Inbox", "2", "1 needs you", "↵ go to", "Needs you", "Fix the tax", "Add a search", "Settled", "1", "Old"],
    clicks: ["card-a1", "card-a2", "inbox-settled", "shelf-t3"],
    shares: { "inbox.cursor": { kind: "agent", id: "a1" } },
    resizes: ["spaces", "ports", "side-chats"],
  },
  ports: {
    has: { rows: [{ key: "1:5173", pid: 1, port: 5173, ports: [5173], command: "node", hosts: ["127.0.0.1"], url: "http://localhost:5173", web: true, kind: "web",
      network: false, age: 60, cwd: "/r/shop", owner: { kind: "orphan" }, by: { agent: "Codex", app: null, left: false } }] },
    says: ["Ports", "1", "↵ details  ⌫ stop", ":5173", "node", "Working", "0"],
    clicks: ["port-1:5173", "ports-working"],
    shares: { "ports.want": 41 + 30 + 32 },
  },
  "side-chats": {
    has: {},
    says: ["Side chats", "1", "↵ open", "Claude Code · shop", "Working"],
    clicks: ["side-chat-side-1"],
    shares: { "side-chats.want": 41 + 30 },
  },
};

// What Herdr answers with the sidebar px wide: read and write are shared() and setShared(), ran keeps each run().
export function herdrFor(px, read, write, ran) {
  const block = (id, h) => ({ id, size: { px: h } });
  return {
    layout: () => ({ id: "root", children: [
      { id: "sidebar", size: { px }, children: [block("brand", 46), block("spaces", 75), { id: "inbox" }, block("ports", 32), block("side-chats", 0)] },
      { id: "panel", hidden: true, children: [{ id: "panel-body", active: "files" }, { id: "side-slots", children: [{ id: "side-1" }] }] }] }),
    shared: read, setShared: write, run: (...a) => { ran.push(a); },
    theme: () => colors, settings: () => ({ zoom: 1 }), window: () => ({ active: false }), keys: () => [], home: () => "/h", focused: () => null, panes: () => [],
    machines: () => [{ name: "c-empty", layout: "ready" }, { name: "a-login", layout: "failed" }, { name: "d-loading", layout: "loading" }],
    spaces: () => [{ id: "s1", name: "shop", folder: "/r/shop", active: true,
      tabs: [{ id: "t1" }, { id: "t2" }, { id: "t3", name: "Old", settled: true }] }],
    agents: () => [{ address: "a1", status: "blocked", tab: "t1", space_name: "shop", title: "Fix the tax", program },
      { address: "a2", status: "done", tab: "t2", space_name: "shop", title: "Add a search", program }],
    terminals: () => [{ name: "side-1", state: "live", status: "working", program, labels: { "side.chat": "on" } }],
    exec: async () => ({ code: 1, stdout: "", stderr: "" }), hc: async () => ({}), nextCommand: () => new Promise(() => {}), setAgentOrder() {}, watchFolder() {},
  };
}

export const calls = (el, name) => (el?.calls ?? []).filter(([k]) => k === name);
export const val = (el, name) => calls(el, name).at(-1)?.[1];
export const inside = (el) => (el?.calls ?? []).flatMap(([k, a]) => (k === "child" ? [a] : k === "children" ? a : []));
export const all = (el) => [el, ...inside(el).flatMap(all)];
export const byId = (el, id) => all(el).find((e) => val(e, "id") === id);
export const words = (el) => all(el).filter((e) => typeof e === "string");
export const clickable = (el) => all(el).filter((e) => calls(e, "on_click").length || calls(e, "on_mouse_down").length).map((e) => val(e, "id"));
export const tick = () => new Promise((r) => setTimeout(r, 0));

export const OPENED = { "spaces-plus": "spaces", inbox: "inbox", ports: "ports", "side-chats": "side-chats" }; // mod -> fold (and element) id

// A section at work. state: shared (setShared writes it); writes: each write; ran: each run(); took: how many times it
// took the keyboard, with the folds saved by then; afters: timers set with cx.timer.after. give(command) sends it one.
// box: Spaces' filter box's text state (the others have none).
export async function live(name, { saved = {}, has = SECTIONS[name].has, focus = false } = {}) {
  const { default: View } = await import(`./${name}/main.js`);
  const s = { state: { "side.tabs": { "side-1": { label: "Claude Code · shop", from: "main", at: 1 } }, ...saved }, writes: [], ran: [], took: [], afters: [], orders: [] };
  let next;
  stand.herdr = { ...herdrFor(268, (k) => s.state[k], (k, v) => { s.state = { ...s.state, [k]: v }; s.writes.push([k, v]); }, s.ran),
    keys: () => [{ action: "tabs-plus.attention", keys: "cmd-shift-i" }], focused: () => ({ pane: "p1" }),
    nextCommand: () => new Promise((r) => { next = r; }), setAgentOrder: (o) => s.orders.push(o), openOverlay: (o) => s.ran.push(["overlay", o.mod]) };
  globalThis.localStorage ??= { getItem: () => null, setItem() {} };
  const cx = initCx(), view = Object.create(View.prototype), box = (stand.input = textBox(cx));
  Object.assign(cx, { focus, focus_handle: () => ({ is_focused: () => cx.focus, focus: () => { s.took.push(s.state["sidebar.folds"]); cx.focus = true; box.held = false; } }) });
  cx.timer.after = booking(() => s.afters);
  view.init({}, cx);
  if (name === "spaces-plus") noKeyAsks(view);
  await tick();
  Object.assign(view, has);
  s.afters = [];
  const draw = () => view.render(cx);
  return Object.assign(s, { view, cx, draw, box, give: async (c) => { next(c); await tick(); },
    fire: () => s.afters.splice(0).forEach((t) => t.fn(cx)), click: (root = draw()) => val(byId(root, `${OPENED[name]}-fold`), "on_click")({}, cx),
    folds: () => s.writes.filter(([k]) => k === "sidebar.folds").map(([, v]) => v), backs: () => s.ran.filter(([c]) => c === "pane.focus") });
}

// acts: the keys that act on its rows. leaves: those that leave or change section, and what each runs.
export const KEYS = {
  "spaces-plus": { acts: ["up", "down", "left", "right", "enter", "backspace", "shift-backspace", "a", "h", "j", "k", "l", "n", "o", "r"], leaves: { "ctrl-j": ["inbox.focus"] } },
  inbox: { acts: ["up", "down", "enter", "j", "k"], leaves: { "ctrl-k": ["spaces-plus.focus"] } },
  ports: { acts: ["up", "down", "enter", "backspace", "j", "k"], leaves: { "ctrl-k": ["inbox.focus"], "ctrl-j": ["side-chats.down"] } },
  "side-chats": { acts: ["up", "down", "enter", "j", "k"], leaves: { "ctrl-j": ["quota.down"] } },
};
