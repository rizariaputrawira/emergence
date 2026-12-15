// Spaces' delete, archive and bulk delete, with stand-ins for Herdr's modules (mods/stand-ins.js): what they read, ask
// and run, with stand-in answers and with real Git.
import { test, expect, beforeEach } from "bun:test";
import { dirname, join } from "node:path";
import { stand, colors, count, NO_COUNT } from "../stand-ins.js";
import { programsRun } from "../../shared/hostile-repo.js";
import { actionTarget, addWorktrees } from "./lib.js";
const { default: Spaces } = await import("./main.js");

beforeEach(() => {
  stand.bars = [];
  stand.herdr = { layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: 268 } }] }), theme: () => colors, spaces: () => [],
    shared: () => undefined, setShared() {}, settings: () => ({ zoom: 1.2 }), window: () => null };
});

// ---- In a folder whose committed files also make it a Git folder (shared/hostile_repo.py), with real Git ----

function spacesIn(exec) {
  const said = [], asked = [], view = Object.create(Spaces.prototype);
  Object.assign(stand.herdr, { exec, notify: (n) => said.push(n.title), openOverlay: (o) => asked.push({ ...o.props, height: o.height }) });
  Object.assign(view, { git: {}, checked: {}, unsure: new Set(), trees: {}, kb: {}, asks: 0, askShown: 0, pending: new Set(), refreshing: true, watch() {} });
  return { view, said, asked };
}

test("a repo's committed Git folder: looking at it runs none of its programs", async () => {
  const look = (kit, exec) => spacesIn(exec).view.check(JSON.stringify([null, kit]), {}), reads = ["rev-list", "for-each-ref", "for-each-ref"];
  expect(await programsRun(look)).toEqual({ ran: [], refused: reads });
  expect(await programsRun(look, true)).toEqual({ ran: reads, refused: [] }); // they would, without the option
}, 30000);

const UNCHECKED = "Couldn't check for commits that are only here.", ANY = "Delete permanently loses any uncommitted changes. Can't be undone.";

test("a repo's committed Git folder: delete and archive run none of its programs, and a failed check never looks safer", async () => {
  let shown; // in kit/refs: in kit itself, Git 2.54 stops at its HEAD file ("ambiguous argument") before rev-list reads anything
  // The row says main, kit's own HEAD. Git refuses to read the branch there; `head` answers it, to see the commands after it.
  const ask = (kind, head) => async (kit, exec) => {
    shown = spacesIn(async (cmd, args, o) => (head && args.includes("symbolic-ref") ? head : exec(cmd, args, o)));
    await shown.view.ask(kind, { on: null, path: `${kit}/refs`, label: "main", space: "s1", branch: "main" }, {});
  };
  for (const ssh of [false, true]) {
    for (const kind of ["delete", "archive"]) expect(await programsRun(ask(kind), true, ssh)).toEqual({ ran: ["status", "rev-list"], refused: [] }); // they would, without the option
    for (const [head, name, refused] of [[null, "refs", ["symbolic-ref", "status"]], [{ code: 0, stdout: "refs/heads/main\n", stderr: "" }, "main", ["status", "rev-list"]]]) {
      expect(await programsRun(ask("delete", head), false, ssh)).toEqual({ ran: [], refused });
      expect({ said: shown.said, asked: shown.asked.map((p) => [p.name, p.action, p.extra.warn, p.note]) }).toEqual({ said: [], asked: [[name, null, ANY, UNCHECKED]] });
      expect(await programsRun(ask("archive", head), false, ssh)).toEqual({ ran: [], refused });
      expect(shown.asked.map((p) => [p.name, p.extra, p.note])).toEqual([[name, null, UNCHECKED]]);
    }
  }
}, 30000);

// ---- What delete and archive say about commits that are only here (exec is a stand-in: no Git, nothing is deleted) ----

const ON = { code: 0, stdout: "refs/heads/feat/x\n", stderr: "" }, DETACHED = { code: 1, stdout: "", stderr: "" };
// What asking says and opens, the Git commands it ran and what waits for the answer, for these answers (an Error: rejected).
async function askWith(kind, only, { space = null, status = { code: 0, stdout: "" }, head = ON, label = "x", branch = "feat/x" } = {}) {
  const ran = [];
  const { view, said, asked } = spacesIn(async (_cmd, args) => {
    const what = ["symbolic-ref", "status", "rev-list"].find((c) => args.includes(c)), r = { "symbolic-ref": head, status, "rev-list": only }[what];
    ran.push(what);
    if (r instanceof Error) throw r;
    return r;
  });
  await view.ask(kind, { on: null, path: "/nowhere/x", label, space, branch }, {});
  return { said, asked, ran, waits: view.asked };
}
const THREE = "3 commits are only on feat/x: not pushed or merged. The branch keeps them.";
const UNKNOWN = [new Error("a machine away"), ...NO_COUNT].map((r) => [r, UNCHECKED]);

test("delete and archive: a count shows as before; a failed check says so, never that its branch stays; nothing else changes", async () => {
  const none = {
    delete: { height: 242, action: "Delete", danger: true, command: { name: "spaces-plus.delete" }, extra: null },
    archive: { height: 263, action: "Archive", danger: false, command: { name: "spaces-plus.archive" }, extra: null },
  };
  const notes = [[count(1), "1 commit is only on feat/x: not pushed or merged. The branch keeps it."], [count(3), THREE], ...UNKNOWN];
  for (const kind of ["delete", "archive"]) for (const space of [null, "s1"]) {
    const [zero] = (await askWith(kind, count(0), { space })).asked;
    expect(zero).toMatchObject({ ...none[kind], note: null, height: none[kind].height + (space ? 28 : 0) });
    expect(zero.detail).toBe(kind === "delete" ? STAYS : HIDES);
    for (const [only, note] of notes) {
      const detail = kind === "delete" && note === UNCHECKED ? REMOVES : zero.detail;
      expect((await askWith(kind, only, { space })).asked).toEqual([{ ...zero, detail, note, height: zero.height + 40 }]);
    }
  }
});

test("delete and archive: a failed status, or changes: delete offers only Delete permanently, saying what it loses; archive is as before", async () => {
  const failed = { code: 128, stdout: "", stderr: "fatal" }, changed = { code: 0, stdout: " M a\n" };
  const force = { action: "Delete permanently", command: { name: "spaces-plus.force-delete" } };
  for (const [only, note] of [[count(0), null], [count(3), THREE], ...UNKNOWN]) {
    for (const [status, lost] of [[failed, "any uncommitted changes"], [changed, "its 1 uncommitted change"]]) {
      expect((await askWith("delete", only, { status })).asked.map((p) => [p.action, p.extra, p.note, p.height]))
        .toEqual([[null, { ...force, warn: `Delete permanently loses ${lost}. Can't be undone.` }, note, 292 + (note ? 40 : 0)]]);
      expect((await askWith("archive", only, { status })).asked.map((p) => [p.action, p.extra, p.note])).toEqual([["Archive", null, note]]);
    }
  }
});

// Not an answer to "which branch": failed, odd, rejected, or not a branch.
const NO_HEAD = [new Error("a machine away"), { code: 1 }, { code: null, stdout: "", stderr: "" }, { code: 128, stdout: "", stderr: "fatal: cannot use bare repository" },
  { code: 1, stdout: "refs/heads/feat/x\n", stderr: "" }, { code: 1, stdout: "", stderr: "odd" }, { code: 0, stdout: "", stderr: "" },
  { code: 0, stdout: "refs/heads/a\nrefs/heads/b\n", stderr: "" }, { code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" }];
const STAYS = "Removes this folder from disk. Its branch stays.", LOOSE = "Removes this folder from disk. It isn't on a branch.", REMOVES = "Removes this folder from disk.";
const HIDES = "Hides it from the sidebar; the folder stays. Reopen it from Alt+E Jump.";
const lost = (n) => (n === 1 ? "1 commit here is on no branch or remote: deleting leaves it behind." : `${n} commits here are on no branch or remote: deleting leaves them behind.`);

test("delete and archive go by the branch just read, never the row's: detached has none, and unknown says nothing about one", async () => {
  const cases = [[ON, "feat/x", STAYS, count(3), THREE], [ON, "feat/x", REMOVES, { code: 1 }, UNCHECKED], [DETACHED, "x", LOOSE, count(1), lost(1)], [DETACHED, "x", LOOSE, count(3), lost(3)],
    [DETACHED, "x", LOOSE, count(0), null], [DETACHED, "x", LOOSE, { code: 1 }, UNCHECKED], ...NO_HEAD.map((head) => [head, "x", REMOVES, count(0), UNCHECKED])];
  for (const [head, name, detail, only, note] of cases) for (const was of ["old", "(detached)"]) for (const kind of ["delete", "archive"]) {
    const open = { head, space: "s1", label: was, branch: was };
    const { asked: [shown], ran, waits } = await askWith(kind, only, open);
    expect([head, shown.name, shown.detail, shown.note]).toEqual([head, name, kind === "delete" ? detail : HIDES, note]);
    expect(ran).toEqual(["symbolic-ref", "status", ...([ON, DETACHED].includes(head) ? ["rev-list"] : [])]);
    expect(waits).toEqual({ kind, target: { on: null, path: "/nowhere/x", label: name, space: "s1", branch: was }, keys: undefined });
    const [grey] = (await askWith(kind, only, { head, label: "its label", branch: was })).asked; // a greyed row keeps its label
    expect([grey.name, grey.detail, grey.note]).toEqual(["its label", shown.detail, note]);
  }
});

test("delete's Delete permanently dialog has the name just read, and a machine that's away never looks safe or mentions a branch", async () => {
  for (const [head, name] of [[ON, "feat/x"], [DETACHED, "x"], ...NO_HEAD.map((h) => [h, "x"])]) {
    const row = { head, space: "s1", label: "(detached)", branch: "(detached)" };
    for (const status of [{ code: 128, stdout: "", stderr: "fatal" }, { code: 0, stdout: "?? f\n" }]) {
      expect(await askWith("delete", count(0), { ...row, status })).toMatchObject({ said: [], asked: [{ name, action: null }] });
    }
  }
  const gone = new Error("away"), away = { head: gone, status: gone, space: "s1", label: "old", branch: "old" };
  const { asked: [del] } = await askWith("delete", gone, away);
  expect([del.name, del.detail, del.note, del.action, del.extra.warn]).toEqual(["x", REMOVES, UNCHECKED, null, ANY]);
  const { asked: [shown] } = await askWith("archive", gone, away);
  expect([shown.name, shown.detail, shown.note, shown.extra]).toEqual(["x", HIDES, UNCHECKED, null]);
});

test("every read and delete runs on the worktree's own machine", async () => {
  const ran = [], words = ["--show-toplevel", "--git-common-dir", "rev-parse", "symbolic-ref", "status", "rev-list", "for-each-ref", "list", "remove"];
  const out = { "--show-toplevel": "/r\n", "--git-common-dir": "/r/.git\n", "rev-list": "0\n", "symbolic-ref": "refs/heads/x\n" }, { view } = spacesIn(async (_cmd, args, options) => {
    const word = words.find((w) => args.includes(w));
    ran.push([word, options.on]);
    return { code: 0, stdout: out[word] ?? "", stderr: "" };
  });
  const onBox = (...all) => all.map((word) => [word, "box"]), asks = ["symbolic-ref", "status", "rev-list"];
  for (const [kind, then] of [["delete", "delete"], ["delete", "force-delete"], ["archive", "force-delete"]]) {
    await view.ask(kind, { on: "box", path: "/w", label: "w", space: null, branch: "x" }, {});
    await view.act(then, {});
  }
  expect(ran.splice(0)).toEqual(onBox(...asks, "remove", ...asks, "remove", ...asks)); // the archive confirm has no Delete permanently
  stand.herdr.shared = (key) => (key === "spaces.sweep" ? { at: Date.now(), remove: [{ key: "k", on: "box", path: "/w", label: "w", space: null, force: false }], skip: [] } : undefined);
  await view.sweep({});
  expect(ran.splice(0)).toEqual(onBox("remove"));
  await view.check(JSON.stringify(["box", "/r"]), {});
  expect(ran).toEqual(onBox("--show-toplevel", "--git-common-dir", "symbolic-ref", "rev-list", "list", "for-each-ref", "for-each-ref", "rev-parse"));
});

test("delete's and archive's reads start with the option that keeps Git out of a folder's own Git files", async () => {
  const ran = [], words = ["symbolic-ref", "status", "rev-list"], out = { "symbolic-ref": "refs/heads/x\n", status: "", "rev-list": "0\n" };
  const { view } = spacesIn(async (_cmd, args) => {
    const word = words.find((w) => args.includes(w));
    ran.push([...args.slice(0, 2), word]);
    return { code: 0, stdout: out[word], stderr: "" };
  });
  for (const kind of ["delete", "archive"]) await view.ask(kind, { on: null, path: "/w", label: "w", space: null, branch: "x" }, {});
  expect(ran).toEqual([...words, ...words].map((word) => ["-c", "safe.bareRepository=explicit", word]));
});

test("two asked at once: each opens when its checks finish, but an older one never replaces a newer one", async () => {
  const outcome = async (slow, command) => { // `command` in the worktree `slow` answers last
    let answer;
    const last = new Promise((go) => { answer = go; });
    const { view, asked } = spacesIn(async (_cmd, args) => {
      if (args.includes(slow) && args.includes(command)) await last;
      return args.includes("symbolic-ref") ? ON : args.includes("status") ? { code: 0, stdout: "" } : count(0);
    });
    const asks = ["/older", "/newer"].map((path) => view.ask("delete", { on: null, path, label: path, space: null, branch: null }, {}));
    await Bun.sleep(1);
    answer();
    await Promise.all(asks);
    return [...asked.map((p) => p.path), `waits: ${view.asked.target.path}`];
  };
  for (const command of ["symbolic-ref", "status", "rev-list"]) {
    expect([command, await outcome("/newer", command)]).toEqual([command, ["/older", "/newer", "waits: /newer"]]);
    expect([command, await outcome("/older", command)]).toEqual([command, ["/newer", "waits: /newer"]]);
  }
});

test("with the filter box open, asking still opens its dialog: the box's `opened` (a time) is not the count of dialogs shown", async () => {
  const { view, asked } = spacesIn(async (_cmd, args) => (args.includes("symbolic-ref") ? ON : args.includes("status") ? { code: 0, stdout: "" } : count(0)));
  view.opened = Date.now(); // what opening the box sets
  await view.ask("delete", { on: null, path: "/w", label: "w", space: null, branch: null }, {});
  await view.ask("archive", { on: null, path: "/w", label: "w", space: null, branch: null }, {});
  expect(asked.map((p) => p.title)).toEqual(["Delete worktree?", "Archive worktree?"]);
});

test("the bulk delete's notice never says that branches stay, and still says what was skipped or refused", async () => {
  const notices = [], locked = { code: 128, stdout: "", stderr: "fatal: locked.\n" }, { view } = spacesIn(async (_cmd, args) => (args.includes("/nowhere/locked") ? locked : { code: 0, stdout: "", stderr: "" }));
  const item = (label, branch) => ({ key: label, on: null, path: `/nowhere/${label}`, label, branch, space: null, force: false });
  for (const [remove, skip] of [[[item("w", "w")], []], [[item("w", null)], []], [[item("w", "w"), item("locked", "x")], ["c"]]]) {
    Object.assign(stand.herdr, { notify: (n) => notices.push(n), shared: (key) => (key === "spaces.sweep" ? { at: Date.now(), remove, skip } : undefined) });
    await view.sweep({});
  }
  const gone = { title: "Deleted 1 worktree", body: "", level: "success" };
  expect(notices).toEqual([gone, gone, { ...gone, body: "Skipped 1 that could lose work: c. Couldn't delete locked: fatal: locked.", level: "error" }]);
});

// ---- Which branch delete and archive say, with real Git in ordinary worktrees of the test's own clone ----

// Runs use(clone, exec, git, add) there, and none of kit's programs may run. add(name, …) makes a worktree with one commit of its own.
async function inClone(use) {
  const { ran } = await programsRun(async (kit, exec) => {
    const clone = dirname(kit);
    const git = async (cwd, ...args) => {
      const r = await exec("git", args, { cwd });
      if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const add = async (name, ...args) => {
      const path = join(dirname(clone), "home", name);
      await git(clone, "worktree", "add", "-q", ...args, path);
      await git(path, "commit", "-q", "--allow-empty", "-m", `work in ${name}`); // its own: two alike in one second are the same commit
      return path;
    };
    await use(clone, exec, git, add);
  });
  expect(ran).toEqual([]);
}

// Spaces once it has looked at `dirs`, and what its rows stand for: open(dir), a space there; grey(path), a listed worktree.
async function looked(exec, ...dirs) {
  const s = spacesIn(exec), key = (dir) => JSON.stringify([null, dir]), row = (dir) => ({ w: { id: "s1" }, g: s.view.git[key(dir)], tree: null });
  for (const dir of dirs) await s.view.check(key(dir), {});
  const listed = () => addWorktrees([row(dirs[0])], s.view.trees, new Set(), {}, new Set(["s1"]));
  return { ...s, open: (dir) => actionTarget({ kind: "space", ...row(dir) }), grey: (path) => actionTarget(listed().find((r) => r.path === path)) };
}

const keeps = (b) => `1 commit is only on ${b}: not pushed or merged. The branch keeps it.`;
// Both dialogs, whole. On a branch, they're as they were at 11cf205.
const dialogs = (path, name, detail, note, open) => [["Delete", "delete", detail, 242, null],
  ["Archive", "archive", HIDES, 263, null]].map(([action, kind, says, height, extra]) => ({
  title: `${action} worktree?`, name, detail: says, path, warn: open ? "Its open space and terminals close." : null, note, action, danger: kind === "delete",
  command: { name: `spaces-plus.${kind}` }, extra, height: height + (open ? 28 : 0) + (note ? 40 : 0) }));
async function bothDialogs({ view, asked }, target) {
  asked.length = 0;
  for (const kind of ["delete", "archive"]) await view.ask(kind, target, {});
  return [...asked];
}

test("real Git: in an ordinary repo, looking at it gives its real ahead/behind, worktrees, and which branches are merged", async () => {
  await inClone(async (clone, exec, git, add) => {
    const feat = await add("feat", "-b", "feat"), start = await git(clone, "rev-parse", "HEAD");
    await git(clone, "branch", "-q", "--set-upstream-to=origin/main", "feat");
    await git(clone, "commit", "-q", "--allow-empty", "-m", "main's own");
    await git(clone, "branch", "done", start);
    const { view } = await looked(exec, clone, feat), repo = JSON.stringify([null, join(clone, ".git")]);
    expect([clone, feat].map((dir) => view.git[JSON.stringify([null, dir])])).toMatchObject([{ branch: "main", ahead: 1, behind: 0 }, { branch: "feat", ahead: 1, behind: 0 }]);
    expect(view.trees[repo].list.map((wt) => [wt.path, wt.branch])).toEqual([[clone, "main"], [feat, "feat"]]);
    expect(view.trees[repo].track).toEqual({ done: { ahead: 0, behind: 0 }, feat: { ahead: 1, behind: 0 }, main: { ahead: 1, behind: 0 } });
    expect([...view.trees[repo].merged]).toEqual(["done"]);
  });
}, 60000);

test("real Git: on a branch, whatever its name, the dialogs are as before; detached, they never say a branch keeps anything", async () => {
  await inClone(async (clone, exec, git, add) => {
    const on = [];
    for (const branch of ["feat/x", "(detached)", "x-(detached)"]) on.push([branch, await add(`on${on.length}`, "-b", branch)]);
    const loose = await add("loose", "--detach"), s = await looked(exec, clone, loose, ...on.map(([, path]) => path));
    for (const [branch, path] of on) expect(await bothDialogs(s, s.open(path))).toEqual(dialogs(path, branch, STAYS, keeps(branch), true));
    expect(s.open(loose).label).toBe("(detached)"); // what its row says
    expect(await bothDialogs(s, s.open(loose))).toEqual(dialogs(loose, "loose", LOOSE, lost(1), true));
    const listed = await looked(exec, clone); // with no space open in them: greyed rows
    for (const [branch, path] of on) expect(await bothDialogs(listed, listed.grey(path))).toEqual(dialogs(path, branch, STAYS, keeps(branch), false));
    expect(await bothDialogs(listed, listed.grey(loose))).toEqual(dialogs(loose, "loose", LOOSE, lost(1), false));
  });
}, 60000);

test("real Git: a worktree whose branch doesn't exist never says that its branch stays, as its commits are on no ref", async () => {
  await inClone(async (clone, exec, git, add) => {
    const orphan = await add("orphan", "--detach"), gone = await add("gone", "-b", "gone");
    await git(gone, "rm", "-rq", "."); // with files left, they'd be changes without the branch, and delete would stop there
    await git(gone, "commit", "-qm", "no files");
    const commits = [await git(orphan, "rev-parse", "HEAD"), await git(gone, "rev-parse", "HEAD")];
    await git(orphan, "switch", "-q", "--orphan", "new");
    await git(clone, "update-ref", "-d", "refs/heads/gone");
    for (const commit of commits) expect(await git(clone, "for-each-ref", "--contains", commit)).toBe("");
    const s = await looked(exec, clone, orphan, gone);
    for (const [path, name] of [[orphan, "new"], [gone, "gone"]]) {
      expect(await bothDialogs(s, s.open(path))).toEqual(dialogs(path, name, REMOVES, UNCHECKED, true));
      expect(await bothDialogs(s, s.grey(path))).toEqual(dialogs(path, name, REMOVES, UNCHECKED, false));
    }
  });
}, 60000);

test("real Git: a branch that changed since the row was read, to and from detached", async () => {
  await inClone(async (clone, exec, git, add) => {
    const left = await add("left", "-b", "was"), joined = await add("joined", "--detach"), s = await looked(exec, clone, left, joined);
    const rows = [left, joined].flatMap((path) => [s.open(path), s.grey(path)]);
    expect(rows.map((r) => r.label)).toEqual(["was", "was", "(detached)", "joined"]);
    await git(left, "switch", "-q", "--detach");
    await git(left, "commit", "-q", "--allow-empty", "-m", "more");
    await git(joined, "switch", "-q", "-c", "now");
    const shown = [];
    for (const row of rows) shown.push(...await bothDialogs(s, row));
    expect(shown).toEqual([...dialogs(left, "left", LOOSE, lost(1), true), ...dialogs(left, "was", LOOSE, lost(1), false),
      ...dialogs(joined, "now", STAYS, keeps("now"), true), ...dialogs(joined, "joined", STAYS, keeps("now"), false)]);
  });
}, 60000);

test("real Git: deleting a detached worktree leaves its commit on no branch, remote or tag, as the dialog says", async () => {
  await inClone(async (clone, exec, git, add) => {
    const W = await add("W", "--detach"), locked = await add("locked", "--detach"), commit = await git(W, "rev-parse", "HEAD");
    const s = await looked(exec, clone, W, locked);
    expect(await bothDialogs(s, s.open(W))).toEqual(dialogs(W, "W", LOOSE, lost(1), true));
    await s.view.ask("delete", s.open(W), {});
    await s.view.act("delete", {});
    expect(await git(clone, "worktree", "list", "--porcelain")).not.toContain(`${W}\n`);
    expect(await git(clone, "for-each-ref", "--contains", commit)).toBe("");
    await git(clone, "worktree", "lock", locked); // Git won't remove this one: its error has the dialog's name
    await s.view.ask("delete", s.open(locked), {});
    await s.view.act("delete", {});
    expect(s.said).toEqual(["Couldn't delete locked"]);
  });
}, 60000);

test("real Git: a space in W/kit, whose config acts on W: the branch is W's, never the one kit names", async () => {
  for (const [args, name, detail, note] of [[["--detach"], "W", LOOSE, lost(1)], [["-b", "feat"], "feat", STAYS, keeps("feat")]]) {
    await inClone(async (clone, exec, git, add) => {
      const W = await add("W", ...args), kit = join(W, "kit");
      await git(W, "config", "-f", join(kit, "config"), "core.worktree", "..");
      await git(W, "commit", "-q", "--amend", "-am", "kit acts on W"); // still W's one commit
      const s = await looked(exec, kit), commit = await git(W, "rev-parse", "HEAD");
      expect(s.open(kit)).toMatchObject({ path: W, label: "main" }); // what its row says
      expect(await bothDialogs(s, s.open(kit))).toEqual(dialogs(W, name, detail, note, true));
      await s.view.ask("delete", s.open(kit), {});
      await s.view.act("delete", {});
      expect(await git(clone, "worktree", "list", "--porcelain")).not.toContain(`${W}\n`);
      expect(await git(clone, "for-each-ref", "--contains", commit, "--format=%(refname)")).toBe(name === "feat" ? "refs/heads/feat" : "");
    });
  }
}, 60000);
