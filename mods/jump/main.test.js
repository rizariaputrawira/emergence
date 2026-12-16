// Jump drawn with stand-ins for Herdr's modules (mods/stand-ins.js), to see what ↵ on the new-worktree row asks Herdr
// for: its dialog creates a branch it's given at once.
import { test, expect, beforeEach } from "bun:test";
import { LIST } from "./drawing-files.js";
import { wantRecord } from "./handoff.js";
import { dirname, join } from "node:path";
import { stand, colors } from "../stand-ins.js";
import { programsRun } from "../../shared/hostile-repo.js";
import { rowKey, selected } from "./lib.js";
import { READ } from "./git-read.js";
const { default: Jump } = await import("./main.js");

const opened = [], space = { id: "s1", name: "app", folder: "/r/app", machine: null, tabs: [{ id: "t1", name: "app" }] };
let typed = "", submit = null;
beforeEach(() => {
  stand.input = { value: () => typed, focus() {}, set_selected_range() {}, on: (event, f) => { if (event === "submit") submit = f; } };
  stand.herdr = { agents: () => [], spaces: () => [space], panes: () => [{ tab: "t1", terminal: "x", cwd: "/r/app", branch: "main" }],
    focused: () => ({ tab: "t1" }), theme: () => colors, props: () => ({ overlay: "o" }), openOverlay: (o) => opened.push(o), home: () => "/home" };
});

function enter(text) {
  const view = new Jump(), cx = { timer: { after() {} }, spawn() {}, notify() {} };
  stand.said.length = opened.length = 0;
  typed = text;
  view.init({}, cx);
  view.wts = [{ path: "/r/app", key: "app", repo: "app", branch: "main", main: true, machine: null, at: 0 }];
  view.render(cx);
  submit({}, cx);
  return { said: stand.said.filter((s) => s.startsWith("New worktree")), asked: opened.map((o) => { const wt = o.layout ? o.layout.children[0].content : o; return [wt.mod, wt.props.action, wt.props.branch]; }) };
}

test("↵ on \"new\" opens Herdr's worktree dialog without a branch, so it asks for one; a name is still created as typed", () => {
  for (const text of ["new", "new worktree"]) expect({ text, ...enter(text) }).toEqual({ text, said: ["New worktree…"], asked: [["worktree", "new", null]] });
  expect(enter("fix-typo")).toEqual({ said: ["New worktree"], asked: [["worktree", "new", "fix-typo"]] });
});

test("s: searches as Jump does: s:new still opens Herdr's worktree dialog without a branch", () => {
  expect(enter("s:new")).toEqual({ said: ["New worktree…"], asked: [["worktree", "new", null]] });
  expect(enter("s:fix-typo")).toEqual({ said: ["New worktree"], asked: [["worktree", "new", "fix-typo"]] });
});

// ---- Keys: ctrl-r brings back the last search; ctrl-j/k move ----

const keyHandler = (el) => el.calls.find((c) => c[0] === "on_key_down")[1];
const ctrl = (key) => ({ key, keystroke: `ctrl-${key}`, modifiers: { control: true, platform: false, alt: false, shift: false, function: false } });
function open(text, saved) {
  const writes = [], set = [];
  stand.herdr = { ...stand.herdr, shared: (k) => (k === "jump.last" ? saved : undefined), setShared: (k, v) => writes.push([k, v]) };
  stand.input.set_value = (v) => { set.push(v); typed = v; };
  typed = text;
  const view = new Jump(), cx = { timer: { after() {} }, spawn() {}, notify() {}, stop_propagation() {} };
  view.init({}, cx);
  view.wts = [{ path: "/r/app", key: "app", repo: "app", branch: "main", main: true, machine: null, at: 0 }];
  return { view, el: view.render(cx), cx, set, last: () => writes.filter(([k]) => k === "jump.last") };
}

test("ctrl-r brings back the last search and its row", () => {
  const { view, el, cx, set } = open("", { query: "check", sel: "tab:t1" });
  keyHandler(el)(ctrl("r"), cx);
  expect(set).toEqual(["check"]);
  expect(view.sel).toBe("tab:t1");
});

test("ctrl-r with nothing saved does nothing", () => {
  const { el, cx, set } = open("", undefined);
  expect(() => keyHandler(el)(ctrl("r"), cx)).not.toThrow();
  expect(set).toEqual([]);
});

test("closing with a search saves it for ctrl-r; an empty box saves nothing", async () => {
  const typedOne = open("check");
  await typedOne.view.close();
  expect(typedOne.last()).toEqual([["jump.last", { query: "check", sel: null }]]);
  const empty = open("");
  await empty.view.close();
  expect(empty.last()).toEqual([]);
});

test("ctrl-j and ctrl-k move like ↓ and ↑ when they reach the window", () => {
  for (const key of ["j", "k"]) {
    const { view, el, cx } = open("");
    keyHandler(el)(ctrl(key), cx);
    expect(view.sel).not.toBe(null); // move() picked a row, as ↓/↑ do
  }
});

// ---- Opening it, with real Git (shared/hostile-repo.js) ----

// Opens Jump with a pane in `cwd` -> the worktrees it lists.
async function openedIn(cwd, exec) {
  const tasks = [], cx = { timer: { after() {} }, spawn: (f) => tasks.push(f(cx)), notify() {}, sleep: async () => {} }, view = new Jump();
  Object.assign(stand.herdr, { exec, panes: () => [{ tab: "t1", terminal: "x", cwd }] });
  view.init({}, cx);
  await Promise.all(tasks);
  return view.wts;
}

// Without the option, the dates read can crash Git on a Mac (after the failed download). So it's never run without it,
// even to see that it would run the download: Git's own refusal shows that the option is what stops it.
test("a repo's committed Git folder: with a pane in it, opening Jump runs none of its programs, as Git refuses to read its dates", async () => {
  const careful = (kit, exec) => openedIn(kit, async (cmd, args, o) => {
    if (args.includes("for-each-ref") && !(args[0] === "-c" && args[1] === "safe.bareRepository=explicit")) throw new Error("not run: it can crash Git");
    return exec(cmd, args, o);
  });
  for (const ssh of [false, true]) expect(await programsRun(careful, false, ssh)).toEqual({ ran: [], refused: ["for-each-ref"] });
}, 30000);

test("an ordinary repo's worktrees keep their dates; a real bare repo's worktrees are still listed, without dates", async () => {
  let ordinary, bare, at;
  await programsRun(async (kit, exec) => {
    const clone = dirname(kit), home = join(dirname(clone), "home"), git = (cwd, ...args) => exec("git", args, { cwd });
    await git(clone, "worktree", "add", "-q", "-b", "wt", join(home, "wt"));
    await git(clone, "clone", "-q", "--bare", clone, join(home, "app.git"));
    for (const b of ["main", "wt"]) await git(join(home, "app.git"), "worktree", "add", "-q", join(home, `bare-${b}`), b);
    at = Number((await git(clone, "log", "-1", "--format=%ct")).stdout) * 1000;
    ordinary = await openedIn(clone, exec);
    bare = await openedIn(join(home, "app.git"), exec);
  });
  const shown = (wts) => wts.map((w) => [w.branch, w.at]);
  expect(at).toBeGreaterThan(0);
  expect(shown(ordinary)).toEqual([["main", at], ["wt", at]]);
  expect(shown(bare)).toEqual([["main", 0], ["wt", 0]]);
}, 30000);

test("opening Jump ticks its welcome card, once", () => {
  const saved = {}, wrote = [];
  Object.assign(stand.herdr, { shared: (k) => saved[k], setShared: (k, v) => { saved[k] = v; wrote.push(k); } });
  const cx = { timer: { after() {} }, spawn() {}, notify() {} };
  new Jump().init({}, cx);
  new Jump().init({}, cx);
  expect(wrote.filter((k) => k.startsWith("welcome."))).toEqual(["welcome.tried.jump"]);
});

// ---- Review fixes ----

test("ctrl-r leaves the cursor at the end, so typing goes on after the restored search", () => {
  const ranges = [];
  const { el, cx } = open("", { query: "s:check", sel: null });
  stand.input.set_selected_range = (r) => ranges.push(r);
  keyHandler(el)(ctrl("r"), cx);
  expect(ranges).toEqual([{ start: 7, end: 7 }]);
});

test("the hint row shows the prefixes, and no colon list", () => {
  open("");
  expect(stand.said).toContain("s:");
  expect(stand.said).toContain("sessions");
  expect(stand.said.some((s) => /prefixes|^list$/.test(s))).toBe(false);
});

test("ctrl-j and ctrl-k go opposite ways, and one press that arrives twice (key and keys.json command) moves once", () => {
  const two = { ...space, tabs: [{ id: "t1", name: "app" }, { id: "t2", name: "api" }] };
  stand.herdr.spaces = () => [two];
  stand.herdr.panes = () => [{ tab: "t1", terminal: "x", cwd: "/r/app", branch: "main" }, { tab: "t2", terminal: "y", cwd: "/r/app", branch: "main" }];
  const { view, el, cx } = open("");
  const keys = () => view.list().rows.map((r) => rowKey(r));
  const start = view.list().rows[view.list().pick];
  keyHandler(el)(ctrl("j"), cx);
  const down = view.sel;
  view.command("down", cx); // the same press, through keys.json "mod:jump"
  expect(view.sel).toBe(down);
  expect(keys().indexOf(down)).not.toBe(keys().indexOf(rowKey(start)));
  keyHandler(el)(ctrl("k"), cx);
  expect(view.sel).toBe(rowKey(start));
});

// ---- c: the focused repo's commits (commits.js); ↵ opens the Git log on one (pr-review's git.goto) ----

const ID = (n) => (typeof n === "string" ? n.padEnd(40, "0") : n.toString(16).padStart(40, "0")); // a string: an ID starting with it
const record = (n, subject) => `${[ID(n), "", "ann", "2026-12-01T10:00:00Z", "2026-12-01T10:00:00Z", "", "", subject].join("\0")}\0`;
const sub = (args) => { let i = 0; while (args[i].startsWith("-")) i += args[i] === "-c" ? 2 : 1; return args[i]; };

// Jump open on `text`, with the focused pane in `cwd`. Git answers only when release() is called; reads counts the
// `git log`s. layout: Herdr's layout (null: none).
// remote: origin's address (null: no origin). older: answers older.js's calls (sh, for-each-ref, an ID's lookup), maybe as a promise; sleeps: cx.sleep resolves.
const isOlder = (cmd, args) => (cmd === "sh" && args[1] !== LIST) || args.includes("for-each-ref") || args.includes("--git-common-dir") || args.includes("-1") || args.some((a) => a.endsWith("^{commit}"));
function withCommits(text, { log = record(1, "Fix the tax") + record(2, "Add tax rounding"), cwd = "/r/app", layout = null, saved, tabPanes, older = () => ({ code: 1, stdout: "" }), sleeps = false, remote = null } = {}) {
  const writes = [], runs = [], waiting = [], asked = [], olderCalls = [];
  let reads = 0, open = false;
  const answer = (args, at) => {
    const s = sub(args);
    if (s === "rev-parse" && args.includes("--show-toplevel")) return at?.startsWith("/r/app") ? { code: 0, stdout: "/r/app\n" } : { code: 128, stdout: "", stderr: "fatal: not a git repository" };
    if (s === "rev-parse") return { code: 0, stdout: `${ID(1)}\n` };
    if (s === "worktree") return { code: 0, stdout: `worktree /r/app\nHEAD ${ID(1)}\n\n` };
    if (s === "log") { reads++; return { code: 0, stdout: log, stderr: "" }; }
    if (s === "remote") return remote ? { code: 0, stdout: `${remote}\n` } : { code: 2, stdout: "", stderr: "error: No such remote 'origin'" };
    return { code: 1, stdout: "", stderr: "" };
  };
  stand.herdr = { ...stand.herdr, focused: () => ({ tab: "t1", space: "s1", cwd }), layout: () => layout, ...(tabPanes ? { panes: () => tabPanes } : {}),
    exec: (cmd, args, o) => (isOlder(cmd, args) ? (olderCalls.push([cmd, args, o]), Promise.resolve(older(cmd, args)))
      : (asked.push(args), open ? Promise.resolve(answer(args, o?.cwd)) : new Promise((done) => waiting.push(() => done(answer(args, o?.cwd)))))),
    shared: (k) => (k === "jump.last" ? saved : undefined), setShared: (k, v) => writes.push([k, v]), run: (c, a) => runs.push([c, a]), closeOverlay() {} };
  stand.input.set_value = (v) => { typed = v; };
  typed = text;
  const tasks = [], cx = { timer: { after() {} }, notify() {}, stop_propagation() {}, sleep: () => new Promise(() => {}), spawn: (f) => tasks.push(f(cx)) };
  const view = new Jump();
  view.init({}, cx);
  tasks.length = 0; // init's own reads wait for a first frame that never comes here
  if (sleeps) cx.sleep = () => Promise.resolve(); // after init: its worktree scan stays waiting
  const release = async () => { open = true; while (waiting.length || tasks.length) { waiting.splice(0).forEach((go) => go()); await Promise.all(tasks.splice(0)); } };
  // flush: Git answers from now on, and pending work runs on as far as it can, without waiting for gated answers.
  const flush = async () => { open = true; waiting.splice(0).forEach((go) => go()); for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); tasks.length = 0; };
  return { view, cx, writes, runs, release, flush, asked, olderCalls, reads: () => reads, draw: () => view.render(cx), keys: (el) => keyHandler(el) };
}
const subjects = (l) => l.rows.map((r) => (r.kind === "commit" ? r.subject : `[${r.text}]`));

test("c: reads the commits once, saying so while it reads; s: and an empty box read none", async () => {
  const c = withCommits("c:");
  c.draw();
  expect(subjects(c.view.list())).toEqual(["[Reading commits…]"]);
  c.draw();
  await c.release();
  c.draw();
  expect([subjects(c.view.list()), c.reads()]).toEqual([["Fix the tax", "Add tax rounding"], 1]);
  for (const text of ["", "s:tax"]) {
    const other = withCommits(text);
    other.draw();
    await other.release();
    expect(other.reads()).toBe(0);
  }
});

test("c:tax lists matches with their letters lit, and the header counts commits", async () => {
  const c = withCommits("c:tax");
  c.draw();
  await c.release();
  const l = c.view.list();
  expect(l.rows.map((r) => [r.subject, r.lit])).toEqual([["Fix the tax", [8, 9, 10]], ["Add tax rounding", [4, 5, 6]]]);
  expect([l.shown, l.total, l.noun]).toEqual([2, 2, "commits"]);
});

test("commits that land late never move the row you're on, even one ctrl-r brought back", async () => {
  const c = withCommits("", { saved: { query: "c:tax", sel: `commit:${ID(2)}` } });
  c.keys(c.draw())(ctrl("r"), c.cx);
  c.draw();
  await c.release();
  const l = c.view.list();
  expect(l.rows[selected(l, c.view.sel)].oid).toBe(ID(2));
});

test("more than 200 matches draw 200, then say how many more", async () => {
  const c = withCommits("c:fix", { log: Array.from({ length: 250 }, (_, i) => record(i + 1, `fix ${i}`)).join("") });
  c.draw();
  await c.release();
  const { rows } = c.view.list();
  expect([rows.length, rows.filter((r) => r.kind === "commit").length, rows.at(-1).text]).toEqual([201, 200, "50 more: keep typing"]);
});

test("c: with a panel focused reads the tab's terminal's repo; no repo there, or no terminal, says so", async () => {
  const fromTab = withCommits("c:", { cwd: null });
  fromTab.draw();
  await fromTab.release();
  expect(subjects(fromTab.view.list())).toEqual(["Fix the tax", "Add tax rounding"]);
  for (const [cwd, tabPanes] of [["/tmp", undefined], [null, [{ tab: "t1", terminal: null, cwd: null }]]]) {
    const c = withCommits("c:", { cwd, tabPanes });
    c.draw();
    await c.release();
    expect(subjects(c.view.list())).toEqual(["[No repo here]"]);
  }
});

test("↵ on a commit names it to the Git log, shows the Git panel or window as needed, and closes", async () => {
  const PANEL = (hidden, active) => ({ id: "root", children: [{ id: "panel", hidden, children: [{ id: "panel-body", active, children: [{ id: "prs" }] }] }] });
  const cases = [[PANEL(true, "prs"), [["tabs-plus.prs", undefined]]], [PANEL(false, "graph"), [["tabs-plus.prs", undefined]]],
    [PANEL(false, "prs"), []], [null, [["mod.open", { name: "pr-review" }]]]];
  for (const [layout, ran] of cases) {
    const c = withCommits("c:tax", { layout });
    c.draw();
    await c.release();
    const before = Date.now();
    c.view.go(c.view.list().rows[1], c.cx);
    const [[key, goto]] = c.writes.filter(([k]) => k === "git.goto");
    expect([key, goto.repo, goto.machine, goto.oid, goto.at >= before]).toEqual(["git.goto", "/r/app", null, ID(2), true]);
    expect(c.runs).toEqual(ran);
  }
});

test("every Git read c: runs starts with READ, so a repo's own Git settings can't run a program", async () => {
  const c = withCommits("c:");
  c.draw();
  await c.release();
  expect(c.asked.length).toBe(5);
  for (const args of c.asked) expect(args.slice(0, READ.length)).toEqual(READ);
  expect(c.asked.map((a) => a.slice(READ.length).join(" "))).toContain("remote get-url origin");
});

// ---- c: past the newest 1,000 (older.js): Older commits, by whole words ----

const US = "\x1f";
const oline = (n, subject) => [ID(n), "bo", "2020-01-01T10:00:00Z", subject].join(US);
const thousand = Array.from({ length: 1001 }, (_, i) => record(i + 1, `c ${i}`)).join(""); // Git reads one past the 1,000 listed: there are more
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
// older.js's calls answered by kind: the fzf check, the refs, the build, each search (by its words), an ID's lookup.
const olderOf = ({ build = { code: 0, stdout: "/t/a-b.log\n" }, search = () => ({ code: 0, stdout: "" }), byId = null } = {}) => (cmd, args) => {
  if (cmd === "sh" && args[1] === "command -v fzf") return { code: 0, stdout: "/x/fzf\n" };
  if (cmd === "git" && args.includes("for-each-ref")) return { code: 0, stdout: `${ID(1)}\n` };
  if (cmd === "git" && args.includes("--git-common-dir")) return { code: 0, stdout: ".git\n" };
  if (cmd === "sh" && args[1].includes("emergence-commits")) return typeof build === "function" ? build() : build;
  if (cmd === "sh") return search(args[3]);
  if (args.some((a) => a.endsWith("^{commit}"))) return byId ? { code: 0, stdout: `${ID(byId)}\n` } : { code: 1, stdout: "" };
  return { code: 0, stdout: `${oline(byId, "Old one")}\n` };
};
const searches = (c) => c.olderCalls.filter(([cmd, a]) => cmd === "sh" && a[1].includes("--filter")).map(([, a]) => a[3]);
const tail = (c, n) => subjects(c.view.list()).slice(-n);

test("exactly 1,000 commits: no Older heading, and older.js is never asked", async () => {
  const c = withCommits("c:c", { log: Array.from({ length: 1000 }, (_, i) => record(i + 1, `c ${i}`)).join(""), older: olderOf(), sleeps: true });
  c.draw();
  await c.flush();
  c.draw();
  await c.flush();
  expect([subjects(c.view.list()).includes("[Older commits]"), c.olderCalls.length]).toEqual([false, 0]);
});

test("fewer than 1,000 newest commits: no Older heading, and older.js is never asked", async () => {
  const c = withCommits("c:tax", { older: olderOf(), sleeps: true });
  c.draw();
  await c.flush();
  c.draw();
  await c.flush();
  expect([subjects(c.view.list()).includes("[Older commits]"), c.olderCalls.length]).toEqual([false, 0]);
});

test("1,000 newest: the file is built once in the background, then a paused search lists Older commits under them", async () => {
  const c = withCommits("c:tax", { log: thousand, sleeps: true, older: olderOf({ search: () => ({ code: 0, stdout: `${oline(5000, "Round tax once")}\n` }) }) });
  c.draw();
  await c.flush();
  c.draw();
  await c.flush();
  expect(tail(c, 2)).toEqual(["[Older commits]", "Round tax once"]);
  const l = c.view.list();
  expect([l.rows[selected(l, null)].subject, searches(c), c.olderCalls.filter(([, a]) => a[1]?.includes?.("emergence-commits")).length]).toEqual(["Round tax once", ["tax"], 1]);
});

test("while the file builds the heading says so, then 'Searching…', and nothing found says 'No older commits match'", async () => {
  const built = gate(), found = gate();
  const c = withCommits("c:tax", { log: thousand, sleeps: true, older: olderOf({ build: () => built.p, search: () => found.p }) });
  c.draw();
  await c.flush();
  c.draw();
  expect(tail(c, 2)).toEqual(["[Older commits]", "[Reading older commits…]"]);
  built.open({ code: 0, stdout: "/t/a-b.log\n" });
  await c.flush();
  c.draw();
  await c.flush();
  expect(tail(c, 2)).toEqual(["[Older commits]", "[Searching older commits…]"]);
  found.open({ code: 1, stdout: "" });
  await c.flush();
  expect(tail(c, 2)).toEqual(["[Older commits]", "[No older commits match]"]);
});

test("typing during a search starts no second one; when it ends only the latest text runs, and only its answer shows", async () => {
  const answers = {};
  const c = withCommits("c:t", { log: thousand, sleeps: true, older: olderOf({ search: (words) => (answers[words] = gate()).p }) });
  c.draw();
  await c.flush();
  c.draw();
  await c.flush();
  for (const t of ["c:ta", "c:tax"]) { typed = t; c.draw(); await c.flush(); }
  expect(searches(c)).toEqual(["t"]);
  answers.t.open({ code: 0, stdout: `${oline(5001, "t one")}\n` });
  await c.flush();
  expect(tail(c, 1)).toEqual(["[Searching older commits…]"]); // t's answer is never shown for "tax"
  c.draw();
  await c.flush();
  expect(searches(c)).toEqual(["t", "tax"]);
  answers.tax.open({ code: 0, stdout: `${oline(5002, "Round tax once")}\n` });
  await c.flush();
  expect(tail(c, 2)).toEqual(["[Older commits]", "Round tax once"]);
});

test("4+ hex finds a commit of any age by its ID, under Older commits", async () => {
  const c = withCommits("c:abc1", { log: thousand, sleeps: true, older: olderOf({ byId: "abc1" }) });
  c.draw();
  await c.flush();
  c.draw();
  await c.flush();
  expect(tail(c, 2)).toEqual(["[Older commits]", "Old one"]);
});

test("↵ on an older commit sends git.goto with start: true; on a recent one, without", async () => {
  const c = withCommits("c:c", { log: thousand, sleeps: true, older: olderOf({ search: () => ({ code: 0, stdout: `${oline(5000, "c old")}\n` }) }) });
  c.draw();
  await c.flush();
  c.draw();
  await c.flush();
  const { rows } = c.view.list();
  c.view.go(rows.find((r) => r.older), c.cx);
  c.view.go(rows.find((r) => r.kind === "commit" && !r.older), c.cx);
  expect(c.writes.filter(([k]) => k === "git.goto").map(([, g]) => [g.oid, g.start])).toEqual([[ID(5000), true], [ID(1), undefined]]);
});

test("Git failing to write the file says why under the heading, and the newest list still works", async () => {
  const c = withCommits("c:c", { log: thousand, sleeps: true, older: olderOf({ build: { code: 128, stdout: "", stderr: "fatal: bad object HEAD\n" } }) });
  c.draw();
  await c.flush();
  c.draw();
  expect(tail(c, 2)).toEqual(["[Older commits]", "[fatal: bad object HEAD]"]);
  expect(subjects(c.view.list())[0]).toBe("c 0");
});

test("older.js's commands keep exec's own time limit: a longer one gets the whole view interrupted in Herdr", async () => {
  const c = withCommits("c:tax", { log: thousand, sleeps: true, older: olderOf({ search: () => ({ code: 0, stdout: `${oline(5000, "Round tax once")}\n` }) }) });
  c.draw();
  await c.flush();
  c.draw();
  await c.flush();
  expect(c.olderCalls.length).toBeGreaterThan(2);
  expect(c.olderCalls.map(([, , o]) => o?.timeout ?? 30000).filter((ms) => ms > 30000)).toEqual([]);
});

test("when older.js hands back as many lines as it may, the list ends saying more may match, never 'No older commits match'", async () => {
  const { CANDIDATES } = await import("./older.js");
  const lines = (subject) => `${Array.from({ length: CANDIDATES }, (_, i) => oline(5000 + i, `${subject} ${i}`)).join("\n")}\n`;
  for (const [subject, before] of [["Round tax", "Round tax 199"], ["Add tests", "[Older commits]"]]) {
    const c = withCommits("c:tax", { log: thousand, sleeps: true, older: olderOf({ search: () => ({ code: 0, stdout: lines(subject) }) }) });
    c.draw();
    await c.flush();
    c.draw();
    await c.flush();
    expect(tail(c, 2)).toEqual([before, "[More may match: type more]"]);
  }
});

// ---- typed with no prefix: sessions first, then a few commits (spec step 3) ----

const taxes = Array.from({ length: 5 }, (_, i) => record(i + 1, `Round tax ${i}`)).join("");
const before = (l, text) => l.rows.slice(0, l.rows.findIndex((r) => r.kind === "label" && r.text === text));

test("no prefix: sessions first as they were, then Commits with the best 3 and how to see all; ↵ stays on the sessions' pick", async () => {
  const apps = Array.from({ length: 5 }, (_, i) => record(i + 1, `Round app ${i}`)).join("");
  const sessions = withCommits("app", { log: apps }).view.list(); // nothing read yet: sessions only
  const c = withCommits("app", { log: apps });
  c.draw();
  await c.release();
  const l = c.view.list(), at = l.rows.findIndex((r) => r.kind === "label" && r.text === "Commits");
  expect(sessions.rows.some((r) => r.kind === "space" || r.kind === "tab")).toBe(true);
  expect(before(l, "Commits").map(rowKey)).toEqual(sessions.rows.map(rowKey));
  expect(subjects({ rows: l.rows.slice(at) })).toEqual(["[Commits]", "Round app 0", "Round app 1", "Round app 2", "[c: shows all 5]"]);
  expect([rowKey(l.rows[l.pick]), l.noun ?? "spaces"]).toEqual([rowKey(sessions.rows[sessions.pick]), "spaces"]);
  expect(c.reads()).toBe(1);
});

test("no prefix: when only commits match, ↵ goes to the first commit, never the heading", async () => {
  const c = withCommits("round tax", { log: taxes });
  c.draw();
  await c.release();
  const l = c.view.list();
  expect(l.rows[l.pick].subject).toBe("Round tax 0");
  submit({}, c.cx);
  expect(c.writes.filter(([k]) => k === "git.goto").map(([, g]) => g.oid)).toEqual([ID(1)]);
});

test("no prefix: no Commits heading when none match, or while there's no repo", async () => {
  for (const [text, cwd] of [["qqq", "/r/app"], ["tax", "/tmp"]]) {
    const c = withCommits(text, { log: taxes, cwd });
    c.draw();
    await c.release();
    expect(c.view.list().rows.some((r) => r.kind === "commit" || (r.kind === "label" && r.text === "Commits"))).toBe(false);
  }
});

test("no prefix never builds the older commits' file, even when Git has more; typing c: then does", async () => {
  const c = withCommits("round", { log: thousand, older: olderOf(), sleeps: true });
  c.draw();
  await c.flush();
  c.draw();
  await c.flush();
  expect(c.olderCalls.length).toBe(0);
  typed = "c:round";
  c.draw();
  await c.flush();
  c.draw();
  await c.flush();
  expect(c.olderCalls.some(([, a]) => a[1]?.includes?.("emergence-commits"))).toBe(true);
});

// ---- ⌘↵ opens in a window; ctrl-y copies (spec: as its source) ----

test("⌘↵ on a commit opens the Git window on it, even with the Git panel showing", async () => {
  const layout = { id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "panel-body", active: "prs", children: [{ id: "prs" }] }] }] };
  for (const text of ["c:tax", "tax"]) {
    const c = withCommits(text, { layout });
    c.draw();
    await c.release();
    const l = c.view.list();
    c.view.sel = rowKey(l.rows.find((r) => r.kind === "commit" && r.oid === ID(2)));
    submit({ secondary: true }, c.cx);
    expect(c.writes.filter(([k]) => k === "git.goto").map(([, g]) => g.oid)).toEqual([ID(2)]);
    expect(c.runs).toEqual([["mod.open", { name: "pr-review" }]]);
  }
});

test("⌘↵ on a session goes to it, as ↵ does", async () => {
  const c = withCommits("s:app");
  c.draw();
  submit({ secondary: true }, c.cx);
  expect(c.runs.map(([k]) => k)).toEqual(["tab.select"]);
});

test("ctrl-y copies a commit's whole ID, or a session's branch, says so, and keeps ⌘E open", async () => {
  const c = withCommits("c:tax");
  c.draw();
  await c.release();
  const copied = [], cx = { ...c.cx, write_to_clipboard: (t) => copied.push(t) };
  c.view.sel = rowKey(c.view.list().rows[1]);
  c.keys(c.draw())(ctrl("y"), cx);
  expect(copied).toEqual([ID(2)]);
  stand.said.length = 0;
  c.draw();
  expect(stand.said).toContain(`Copied ${ID(2).slice(0, 7)}`);
  expect(c.runs).toEqual([]);
  const s = withCommits("s:app");
  const sc = { ...s.cx, write_to_clipboard: (t) => copied.push(t) };
  s.keys(s.draw())(ctrl("y"), sc);
  expect(copied.at(-1)).toBe("main");
});

test("the key line names ⌘↵ and ctrl-y", () => {
  const c = withCommits("");
  stand.said.length = 0;
  c.draw();
  expect(stand.said.some((t) => t.includes("Ctrl+Enter window · Ctrl+Y copy"))).toBe(true);
});

test("⌘↵ with the Git window already open names the commit to it and opens no second one (its comment stays)", async () => {
  const c = withCommits("c:tax");
  const shared = stand.herdr.shared;
  stand.herdr.shared = (k) => (k === "pr-review.window" ? "w1" : shared(k));
  c.draw();
  await c.release();
  c.view.sel = rowKey(c.view.list().rows[1]);
  submit({ secondary: true }, c.cx);
  expect(c.writes.filter(([k]) => k === "git.goto").map(([, g]) => g.oid)).toEqual([ID(2)]);
  expect(c.runs).toEqual([]);
});

// ---- ⌘O opens a commit's page on the web (shared/web-url.js) ----

const cmd = (key) => ({ key, keystroke: `cmd-${key}`, modifiers: { control: false, platform: true, alt: false, shift: false, function: false } });
// Jump on `text` with origin at `remote`, read; ⌘O on the row `pick` chooses -> what was opened, and the key line.
async function cmdO(text, remote, pick = (rows) => rows.find((r) => r.kind === "commit" && r.oid === ID(2))) {
  const c = withCommits(text, { remote }), urls = [];
  c.cx.open_url = (u) => urls.push(u);
  c.draw();
  await c.release();
  const row = pick(c.view.list().rows);
  if (row) c.view.sel = rowKey(row);
  c.keys(c.draw())(cmd("o"), c.cx);
  stand.said.length = 0;
  c.draw();
  return { urls, said: [...stand.said], runs: c.runs };
}

test("⌘O on a commit opens its page: GitHub's /commit/ from an SSH remote, GitLab's /-/commit/ from https; ⌘E stays open", async () => {
  const gh = await cmdO("c:tax", "git@github.com:own/shop.git");
  expect([gh.urls, gh.runs]).toEqual([[`https://github.com/own/shop/commit/${ID(2)}`], []]);
  const gl = await cmdO("tax", "https://gitlab.com/grp/sub/shop.git");
  expect(gl.urls).toEqual([`https://gitlab.com/grp/sub/shop/-/commit/${ID(2)}`]);
});

test("⌘O with no web address, or on a session, opens nothing and says why on the key line", async () => {
  for (const remote of [null, "/srv/git/shop.git"]) {
    const none = await cmdO("c:tax", remote);
    expect([none.urls, none.said.includes("No web address for this repo")]).toEqual([[], true]);
  }
  const session = await cmdO("s:app", "git@github.com:own/shop.git", (rows) => rows.find((r) => r.kind === "tab" || r.kind === "space"));
  expect([session.urls, session.said.includes("Win+O opens a commit's page")]).toEqual([[], true]);
});

test("the key line names ⌘O only on a commit", async () => {
  const c = withCommits("c:tax");
  c.draw();
  await c.release();
  stand.said.length = 0;
  c.draw();
  expect(stand.said.some((t) => t.includes("Ctrl+Enter window · Ctrl+Y copy · Ctrl+O web"))).toBe(true);
  const s = withCommits("s:app");
  stand.said.length = 0;
  s.draw();
  expect(stand.said.some((t) => t.includes("Ctrl+O"))).toBe(false);
});

// ---- d: drawings (Excalidraw's index.json); ↵ the panel, ⌘↵ a window, ctrl-y the file ----

const DDIR = "/app/data/excalidraw";
const drawingsIndex = (files) => JSON.stringify({ v: 1, files });
const DE = (title, o = {}) => ({ title, nodes: 4, sum: "1:2", preview: ".previews/a-1-2.svg", repos: [], tags: [], modified: 1, words: "", wordsV: 2, ...o });
const EXC_PANEL = { id: "root", children: [{ id: "panel", hidden: true, children: [{ id: "panel-body", active: "prs", children: [{ id: "excalidraw" }] }] }] };
// folder: the drawings folder's stat lines (null: it can't be listed, so the index as it is); files: drawings' text by name.
function withDrawings(text, { index = drawingsIndex({ "pay.excalidraw": DE("Payments", { words: "retry the webhook" }), "chk.excalidraw": DE("Checkout flow", { modified: 2 }) }), layout = null, folder = null, files = {}, sleeps = false } = {}) {
  const c = withCommits(text, { layout, sleeps }), reads = [], wrote = [], exec0 = stand.herdr.exec;
  Object.assign(stand.herdr, { appHome: () => "/app", writeTextFile: async (p, t) => { wrote.push([p, t]); },
    readTextFile: async (p) => { reads.push(p); return p.endsWith("/index.json") ? index : files[p.slice(DDIR.length + 1)] ?? null; },
    exec: (cmd, args, o) => (cmd === "sh" && args[1] === LIST && folder !== null ? Promise.resolve({ code: 0, stdout: folder }) : exec0(cmd, args, o)),
    openOverlay: (o) => { opened.push(o); return "o1"; } });
  opened.length = 0;
  return { ...c, reads, wrote };
}
const titles = (l) => l.rows.map((r) => (r.kind === "drawing" ? r.title : `[${r.text}]`));

test("d: reads Excalidraw's index once and lists the drawings, newest first; the header counts drawings", async () => {
  const d = withDrawings("d:");
  d.draw();
  expect(titles(d.view.list())).toEqual(["[Reading drawings…]"]);
  await d.release();
  d.draw();
  await d.release();
  const l = d.view.list();
  expect([titles(l), l.noun, l.total, d.reads]).toEqual([["Checkout flow", "Payments"], "drawings", 2, [`${DDIR}/index.json`]]);
  expect(titles(d.view.list())).toEqual(["Checkout flow", "Payments"]);
});

test("d:webhook finds a drawing by the words inside, with the phrase", async () => {
  const d = withDrawings("d:webhook");
  d.draw();
  await d.release();
  const [r] = d.view.list().rows;
  expect([r.title, r.found]).toEqual(["Payments", "retry the webhook"]);
});

test("d: finds a drawing the drawings window hasn't read yet by the words inside, and drops one deleted outside it", async () => {
  const kafka = JSON.stringify({ elements: [{ type: "text", text: "Kafka topic: orders" }] });
  const d = withDrawings("d:kafka", { folder: "1 2 pay.excalidraw\n40 7 pipeline.excalidraw\n", files: { "pipeline.excalidraw": kafka } });
  d.draw();
  await d.release();
  const l = d.view.list();
  expect([titles(l), l.rows[0].found, l.total]).toEqual([["pipeline"], "Kafka topic: orders", 2]); // chk.excalidraw is gone from the folder
  expect(d.reads).toEqual([`${DDIR}/index.json`, `${DDIR}/pipeline.excalidraw`]); // pay.excalidraw is as the index has it (1:2): not read again
});

test("d: with no index yet lists the folder's drawings; an index from before words gets them read; an empty folder says so", async () => {
  const none = withDrawings("d:", { index: null, folder: "3 4 a.excalidraw\n", files: { "a.excalidraw": JSON.stringify({ elements: [], appState: { herdr_title: "Alpha" } }) } });
  none.draw();
  await none.release();
  expect(titles(none.view.list())).toEqual(["Alpha"]);
  const old = withDrawings("d:beta", { index: drawingsIndex({ "a.excalidraw": (({ words, ...e }) => e)(DE("Alpha")) }), folder: "1 2 a.excalidraw\n", files: { "a.excalidraw": JSON.stringify({ elements: [{ type: "text", text: "beta" }] }) } });
  old.draw();
  await old.release();
  expect(titles(old.view.list())).toEqual(["a"]);
  const empty = withDrawings("d:", { folder: "" });
  empty.draw();
  await empty.release();
  expect(titles(empty.view.list())).toEqual(["[No drawings yet]"]);
});

test("↵ on a drawing opens it in the Excalidraw panel (open.json), else a window; ⌘↵ always a window; never a worktree dialog", async () => {
  const d = withDrawings("d:pay", { layout: EXC_PANEL });
  d.draw();
  await d.release();
  submit({}, d.cx);
  await d.release();
  expect(d.wrote).toEqual([[`${DDIR}/open.json`, `${JSON.stringify({ file: `${DDIR}/pay.excalidraw` }, null, 1)}\n`]]);
  expect(d.runs).toEqual([["layout.select", { stack: "panel-body", child: "excalidraw" }], ["layout.show", { id: "panel" }]]);
  expect(opened).toEqual([]);
  for (const [layout, secondary] of [[null, false], [EXC_PANEL, true]]) {
    const w = withDrawings("d:pay", { layout });
    w.draw();
    await w.release();
    submit({ secondary }, w.cx);
    await w.release();
    expect(opened.map((o) => [o.mod, o.key, o.props.file])).toEqual([["excalidraw", "excalidraw-big", `${DDIR}/pay.excalidraw`]]);
  }
});

test("ctrl-y on a drawing copies its file's path", async () => {
  const d = withDrawings("d:pay");
  d.draw();
  await d.release();
  const copied = [];
  d.keys(d.draw())(ctrl("y"), { ...d.cx, write_to_clipboard: (t) => copied.push(t) });
  expect(copied).toEqual([`${DDIR}/pay.excalidraw`]);
});

test("a drawing's preview: its sketch, title, shapes, where its words matched, and what ↵ and ⌘↵ do", async () => {
  const { previewOf } = await import("./preview.js");
  const p = previewOf({ kind: "drawing", title: "Payments", nodes: 4, found: "retry the webhook", modified: 5, sketch: "data/excalidraw/.previews/a.svg" }, { ago: () => "2d", tilde: (x) => x });
  expect(p).toEqual({ title: "Payments", image: "data/excalidraw/.previews/a.svg", lines: ["4 shapes · changed 2d", "“retry the webhook”"], action: "↵ open · Ctrl+Enter in a window" });
});

test("↵ on a drawing writes open.json (only over what it read), gives the panel the keyboard, and closes ⌘E last", async () => {
  const d = withDrawings("d:pay", { layout: EXC_PANEL }), log = [];
  const read0 = stand.herdr.readTextFile;
  Object.assign(stand.herdr, {
    readTextFile: async (p) => (p.endsWith("open.json") ? '{"file":"/old.excalidraw"}\n' : read0(p)),
    writeTextFile: async (p, t, was) => { log.push(["write", p.split("/").pop(), was]); },
    setShared: (k, v) => log.push(["shared", k]), closeOverlay: () => log.push(["close"]),
  });
  d.draw();
  await d.release();
  submit({}, d.cx);
  await d.release();
  expect(log.filter(([k, v]) => k !== "shared" || v === "emergence.back")).toEqual([["write", "open.json", '{"file":"/old.excalidraw"}\n'], ["shared", "emergence.back"], ["close"]]);
});

test("a drawing with no time shows no age", async () => {
  const { previewOf } = await import("./preview.js");
  expect(previewOf({ kind: "drawing", title: "x", nodes: 0, modified: 0, sketch: null }, { ago: () => "20796d", tilde: (x) => x }).lines).toEqual(["0 shapes"]);
});

test("a drawing's preview is the drawings window's real PNG once one exists for its version, sized from its header; else the sketch", async () => {
  const d = withDrawings("d:pay");
  const exec0 = stand.herdr.exec, ran = [];
  const head = "137 80 78 71 13 10 26 10 0 0 0 13 73 72 68 82 0 0 2 128 0 0 1 104";
  stand.herdr.exec = (cmd, args, o) => (cmd === "ls" ? (ran.push(cmd), Promise.resolve({ code: 0, stdout: "pay-1-2-121212.png\npay-1-2.svg\n" }))
    : cmd === "od" ? (ran.push(cmd), Promise.resolve({ code: 0, stdout: head })) : exec0(cmd, args, o));
  d.draw();
  await d.release();
  const r = d.view.list().rows[0];
  expect(d.view.realOf(r, d.cx)).toBeNull(); // asks for its size
  await d.release();
  expect(d.view.realOf(r, d.cx)).toEqual({ file: "data/excalidraw/.previews/pay-1-2-121212.png", width: 640, height: 360 });
  expect(ran).toEqual(["ls", "od"]);
  const none = d.view.list().rows.find((x) => x.name === "chk.excalidraw") ?? { ...r, name: "chk.excalidraw" };
  expect(d.view.realOf(none, d.cx)).toBeNull();
});

test("a drawing with no picture for its version: after a pause on it, ⌘E asks Excalidraw once (want.json), then shows the picture when it lands", async () => {
  const d = withDrawings("d:pay", { sleeps: true });
  d.cx.timer.after = (ms, f) => d.cx.spawn(async (cx) => f(cx)); // the pause passes
  let listing = "pay-0-0-121212.png\n"; // an older version's picture
  const exec0 = stand.herdr.exec, head = "137 80 78 71 13 10 26 10 0 0 0 13 73 72 68 82 0 0 2 128 0 0 1 104";
  stand.herdr.exec = (cmd, args, o) => (cmd === "ls" ? Promise.resolve({ code: 0, stdout: listing }) : cmd === "od" ? Promise.resolve({ code: 0, stdout: head }) : exec0(cmd, args, o));
  d.draw();
  await d.release();
  const r = d.view.list().rows[0];
  expect([d.view.realOf(r, d.cx), d.view.realOf(r, d.cx)]).toEqual([null, null]); // drawn twice: still one ask
  listing = "pay-1-2-121212.png\n"; // Excalidraw drew it
  await d.release();
  expect(d.wrote.filter(([p]) => p.endsWith("want.json"))).toEqual([[`${DDIR}/want.json`, wantRecord("pay.excalidraw", "1:2")]]);
  d.view.realOf(r, d.cx); // reads its size
  await d.release();
  expect(d.view.realOf(r, d.cx)).toEqual({ file: "data/excalidraw/.previews/pay-1-2-121212.png", width: 640, height: 360 });
});

test("⌘E's ask replaces only what it read in want.json (Herdr writes over the expected text, never blind)", async () => {
  const d = withDrawings("d:pay", { sleeps: true }), writes = [];
  d.cx.timer.after = (ms, f) => d.cx.spawn(async (cx) => f(cx));
  const read0 = stand.herdr.readTextFile;
  stand.herdr.readTextFile = async (p) => (p.endsWith("want.json") ? "" : read0(p)); // Excalidraw cleared the last ask
  stand.herdr.writeTextFile = async (p, t, was) => { writes.push([p.split("/").pop(), was]); };
  stand.herdr.exec = ((exec0) => (cmd, args, o) => (cmd === "ls" ? Promise.resolve({ code: 0, stdout: "" }) : exec0(cmd, args, o)))(stand.herdr.exec);
  d.draw();
  await d.release();
  d.view.realOf(d.view.list().rows[0], d.cx);
  await d.release();
  expect(writes).toEqual([["want.json", ""]]);
});

test("⌘E asks again for a picture that never came, the next time the drawing is shown", async () => {
  const d = withDrawings("d:pay", { sleeps: true });
  d.cx.timer.after = (ms, f) => d.cx.spawn(async (cx) => f(cx));
  stand.herdr.exec = ((exec0) => (cmd, args, o) => (cmd === "ls" ? Promise.resolve({ code: 0, stdout: "" }) : exec0(cmd, args, o)))(stand.herdr.exec);
  d.draw();
  await d.release();
  const r = d.view.list().rows[0];
  d.view.realOf(r, d.cx);
  await d.release(); // asked; the panel never answered
  d.view.realOf(r, d.cx);
  await d.release();
  expect(d.wrote.filter(([p]) => p.endsWith("want.json")).length).toBe(2);
});

test("⌘E doesn't ask for a drawing it has moved past before the pause ends", async () => {
  const d = withDrawings("d:", { sleeps: true });
  const pauses = [];
  d.cx.timer.after = (ms, f) => pauses.push(f); // the pause ends after both are shown
  stand.herdr.exec = ((exec0) => (cmd, args, o) => (cmd === "ls" ? Promise.resolve({ code: 0, stdout: "" }) : exec0(cmd, args, o)))(stand.herdr.exec);
  d.draw();
  await d.release();
  const [a, b] = d.view.list().rows;
  d.view.realOf(a, d.cx);
  d.view.realOf(b, d.cx); // moved on: only b is still shown when the pause ends
  pauses.forEach((f) => f(d.cx));
  await d.release();
  expect(d.wrote.filter(([p]) => p.endsWith("want.json")).map(([, t]) => JSON.parse(t).name)).toEqual([b.name]);
});

test("no prefix: drawings follow the commits, the best 3 and how to see all; ↵ on the first when nothing else matches", async () => {
  const many = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`w${i}.excalidraw`, DE(`Webhook ${i}`, { modified: 10 - i })]));
  const d = withDrawings("webhook", { index: drawingsIndex(many) });
  d.draw();
  await d.release();
  const l = d.view.list(), at = l.rows.findIndex((r) => r.kind === "label" && r.text === "Drawings");
  expect(titles({ rows: l.rows.slice(at) })).toEqual(["[Drawings]", "Webhook 0", "Webhook 1", "Webhook 2", "[d: shows all 5]"]);
  expect(l.rows[l.pick].title).toBe("Webhook 0");
  expect(d.reads).toEqual([`${DDIR}/index.json`]);
});

test("no prefix: no Drawings heading while there's no index, or nothing matches", async () => {
  for (const [text, index] of [["webhook", null], ["zzq", undefined]]) {
    const d = withDrawings(text, index === undefined ? {} : { index });
    d.draw();
    await d.release();
    expect(d.view.list().rows.some((r) => r.kind === "drawing" || (r.kind === "label" && /Drawings/.test(r.text)))).toBe(false);
  }
});

test("the preview draws the real PNG fitted into the pane (640 × 360 → 400 × 225)", () => {
  const d = withDrawings("d:pay");
  const el = d.view.preview(colors, { kind: "drawing", title: "P", nodes: 1, modified: 5, sketch: "data/excalidraw/.previews/p.svg" },
    { file: "data/excalidraw/.previews/p-1-2-000000.png", width: 640, height: 360 });
  const images = (e) => e.calls.flatMap(([k, ...a]) => (k === "image" ? [e.calls] : k === "child" && a[0]?.calls ? images(a[0]) : []));
  expect(images(el).map((c) => [c[0][1], c.find(([k]) => k === "w")[1], c.find(([k]) => k === "h")[1]]))
    .toEqual([["data/excalidraw/.previews/p-1-2-000000.png", 400, 225]]);
  const narrow = d.view.preview(colors, { kind: "drawing", title: "P", nodes: 1, modified: 5, sketch: null }, { file: "p.png", width: 640, height: 360 }, { width: 250, height: Infinity }); // a small window's pane
  expect(images(narrow).map((c) => [c.find(([k]) => k === "w")[1], c.find(([k]) => k === "h")[1]])).toEqual([[250, 141]]);
  const short = d.view.preview(colors, { kind: "drawing", title: "P", nodes: 1, modified: 5, sketch: null }, { file: "p.png", width: 200, height: 800 }, { width: 400, height: 150 }); // tall picture, short window: its title still shows
  expect(images(short).map((c) => [c.find(([k]) => k === "w")[1], c.find(([k]) => k === "h")[1]])).toEqual([[38, 150]]);
});
