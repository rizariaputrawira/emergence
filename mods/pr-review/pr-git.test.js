// Pull requests' own Git commands (ui.js git), each as PR review really runs it, with real Git in throwaway repos
// (changes-setup.js). They answer as they would without their options, and run nothing that came with a clone.
import { describe, test, expect, beforeEach, afterEach, afterAll } from "bun:test";
import { chmodSync, readdirSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { view, cx, w, settle, realGit, everything, begin, end, NO_MAINTENANCE } from "./changes-setup.js";
import { hostile } from "./hostile-setup.js";
import { pr, go, show, says, answer } from "./tabs-setup.js";
import { SAFE_DIFF } from "./changes-lib.js";

const real = realGit(), { home, run, git, put, config, repo, commit, program, ran, forget } = real;
const { person, asPerson, clone } = hostile(real);
beforeEach(begin);
afterEach(() => { config(); forget(); put(person, { ".gitconfig": NO_MAINTENANCE }); end(); });
afterAll(real.remove);

const SAFE = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit"], NO_GPG = "--no-show-signature", END = "--end-of-options";
// The same command as it was before its options, whatever they are now: else, if they changed, it could be compared with itself.
const plain = (args) => args.slice(args.findIndex((a) => COMMANDS.some(([command]) => command === a))).filter((a) => a !== NO_GPG && a !== END && !SAFE_DIFF.includes(a));
const NONE = "This folder isn't a git repository.", BEHIND = "This branch here is behind the pull request. Fetch it to see the newest commit.";
const REGULAR_CAT = '(cd -P . && top=$PWD && cd -P -- "${1%/*}" && case "$PWD/" in "$top"/*) ;; *) exit 1;; esac) && test -f "$1" && ! test -L "$1" || exit 3; exec cat -- "$1"';
// Controls: round 2's command, which checks only the file; the folder check as first proposed, with dirname in $(…),
// which drops a final newline from the folder's name; and round 2's with $1 unquoted.
const ROUND2_CAT = 'test -f "$1" && ! test -L "$1" || exit 3; exec cat -- "$1"';
const DIRNAME_CAT = 'top=$(pwd -P) && dir=$(cd -P -- "$(dirname -- "$1")" && pwd -P) || exit 3; case "$dir/" in "$top"/*) ;; *) exit 3;; esac; ' + ROUND2_CAT;
const UNQUOTED_CAT = 'test -f "$1" && ! test -L "$1" || exit 3; exec cat -- $1';

// What Herdr's exec does here: real Git as `who`, with each command changed by `as`; the real cat and sh, with no standard
// input; and the forge's stand-in, which doesn't know the default branch. Each Git command is kept in `used`, as PR review
// runs it, and each cat or sh in `cats`.
let used = [], cats = [];
const exec = (who, as = (args) => args) => async (args, options, name) => {
  if (name === "cat" || name === "sh") {
    cats = [...cats, [name, ...args]];
    const r = Bun.spawnSync([name, ...args], { cwd: options.cwd, stdin: "ignore", timeout: 5000 });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  }
  if (name !== "git") return answer(args, options, name);
  used = [...used, { cwd: options.cwd, args }];
  return run(options.cwd, as(args), who);
};

// Opens PR review in a folder, and does everything that runs Git: the repo's lookups, this branch's compare, hidden
// lines in it, each of its commits with hidden lines, the branch picker, and a compare of two branches, with hidden
// lines. → what each shows.
async function useAll(dir, { who = home, as } = {}) {
  used = [];
  await go({ cwd: dir, gh: { "repo view": { nameWithOwner: "a/b", url: "https://github.com/a/b" } }, exec: exec(who, as) });
  const s = view.cur;
  if (!s.info) return { none: s.none };
  const d = () => s.diffs.get("local"), files = () => d().files?.map((f) => f.path) ?? d().error;
  const lines = async () => {
    const f = d().files?.find((x) => x.path === "long");
    if (!f) return null;
    view.expand(s, d(), f, [f.rows.length], cx);
    await settle();
    return [f.lines?.length, f.expandError];
  };
  view.open(s, "local", cx);
  await settle();
  const got = { name: s.name, branch: s.branch, base: s.info.defaultBranch, files: files(), commits: d().commits?.map((c) => c.headline), hidden: await lines(), each: [] };
  for (const { oid } of d().commits ?? []) {
    view.pickCommit(s, d(), oid, cx);
    await settle();
    got.each.push([files(), await lines()]);
  }
  view.openBase(s, cx, "base");
  await settle();
  const branches = s.branches.map((b) => b.ref);
  view.open(s, 7, cx); // a PR's compare only opens while that PR is the one open
  await settle();
  view.comparePR(s, { ...pr(7, "Two"), headRefName: s.branch }, cx);
  await show();
  const here = { ...pr(8, "Here"), headRefName: "main", isCrossRepository: false, headRefOid: "f".repeat(40) }, at = { ...s, prs: [here], diffs: new Map([[8, {}]]) };
  view.readHere(at, cx); // the worktrees and a PR's branches here
  await settle();
  view.showInLog(at, here, cx); // its head isn't here: which branch here holds it
  await settle();
  return { ...got, branches, two: [view.compareTitle(s), files(), d().commits?.map((c) => c.headline), await lines()], note: at.diffs.get(8).logNote };
}

const LINES = (n, changed) => Array.from({ length: n }, (_, i) => `${i === 4 ? changed : i}\n`).join("");
const origin = join(home, "origin"), top = join(home, "ordinary"), bare = join(home, "bare.git"), unborn = join(home, "no commits");
const PLACES = { "an ordinary repo": top, "a linked worktree": join(home, "linked"), "a submodule": join(top, "sub"), "a linked worktree of a bare repo": join(home, "from bare") };
let time = 1e12; // each touch's own: a diff that updates the index would hide the next one at the same time
const touch = (dir) => { time += 1000; utimesSync(join(dir, "newer"), new Date(time), new Date(time)); };
const sides = Object.fromEntries(Object.values(PLACES).map((dir, i) => [dir, [`work-${i}`, `side-${i}`]]));

// Two commits, the second in a conflict, with files changed, staged, deleted, only newer, and untracked.
function fill(dir) {
  const [work, side] = sides[dir];
  put(dir, { long: LINES(40, "work"), changed: "1\n" });
  git(dir, "commit", "-qam", `${work} one`);
  git(dir, "branch", "-q", side);
  put(dir, { clash: "work\n" });
  git(dir, "commit", "-qam", `${work} two`);
  git(dir, "switch", "-q", side);
  put(dir, { clash: "side\n" });
  git(dir, "commit", "-qam", "side");
  git(dir, "switch", "-q", work);
  expect(run(dir, ["merge", "-q", side]).code).toBe(1);
  put(dir, { changed: "2\n", staged: "new\n", untracked: "new\n" });
  git(dir, "add", "staged");
  rmSync(join(dir, "gone"));
  touch(dir);
}
let made = false;
function makePlaces() {
  if (made) return;
  made = true;
  repo("origin");
  put(origin, { long: LINES(40, "base"), changed: "0\n", clash: "base\n", gone: "1\n", newer: "1\n" });
  commit(origin);
  git(home, "clone", "-q", `file://${origin}`, top);
  git(top, "switch", "-qc", sides[top][0]);
  git(top, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", `file://${origin}`, "sub");
  git(top, "commit", "-qm", "a submodule");
  git(join(top, "sub"), "switch", "-qc", sides[join(top, "sub")][0]);
  git(home, "clone", "-q", "--bare", `file://${origin}`, bare);
  for (const [from, name] of [[top, "a linked worktree"], [bare, "a linked worktree of a bare repo"]]) git(from, "worktree", "add", "-q", "-b", sides[PLACES[name]][0], PLACES[name], "main");
  Object.values(PLACES).forEach(fill);
  repo("no commits");
  put(unborn, { newer: "1\n" });
}

const ID = /[0-9a-f]{40}/g, LOG = "--format=%H%x09%an%x09%cI%x09%s";
// Every command, in an ordinary repo on work-0, with each commit's ID as ID.
const COMMANDS = [["rev-parse", "--show-toplevel"], ["branch", "--show-current"], ["remote", "get-url", "origin"], ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
  ["merge-base", END, "origin/main", "HEAD"], ["log", NO_GPG, "--reverse", LOG, END, "ID..HEAD"], ["diff", ...SAFE_DIFF, END, "ID"],
  ["show", NO_GPG, "--format=", ...SAFE_DIFF, "--diff-merges=first-parent", END, "ID"], ["show", ...SAFE_DIFF, END, "ID:long"],
  ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(committerdate:iso-strict)", "refs/heads", "refs/remotes"],
  ["rev-parse", "--verify", "--quiet", END, "origin/work-0"], ["rev-parse", "--verify", "--quiet", END, "origin/main"],
  ["merge-base", END, "origin/main", "work-0"], ["log", NO_GPG, "--reverse", LOG, END, "ID..work-0"], ["diff", ...SAFE_DIFF, END, "ID", "work-0"], ["show", ...SAFE_DIFF, END, "work-0:long"],
  ["worktree", "list", "--porcelain"], ["for-each-ref", "--format=%(objectname) %(refname)", END, "refs/heads/main", "refs/remotes/origin/main"],
  ["for-each-ref", "--contains=ID", "--format=%(refname)", END, "refs/heads/main", "refs/remotes/origin/main"]];
async function allCommands() {
  makePlaces();
  touch(top);
  const shows = await useAll(top);
  return { shows, commands: used };
}

test("each command has the safe options, and the log and a commit's diff never check signatures", async () => {
  const { commands } = await allCommands(), seen = new Set(commands.map(({ args }) => JSON.stringify(args.map((a) => a.replace(ID, "ID")))));
  expect([...seen].sort()).toEqual(COMMANDS.map((args) => JSON.stringify([...SAFE, ...args])).sort());
}, 20000);

test("Show in Git log's read lists the branches here that hold the PR's head, none for a commit off them, and fails for one that isn't here", async () => {
  const { commands } = await allCommands(), asked = commands.find(({ args }) => args.some((a) => a.startsWith("--contains="))).args;
  const at = (oid) => run(top, asked.map((a) => (a.startsWith("--contains=") ? `--contains=${oid}` : a)));
  const [base, off] = [["rev-list", "--max-parents=0", "main"], ["rev-parse", sides[top][0]]].map((args) => git(top, ...args).trim());
  expect([at(base), at(off), at("f".repeat(40)).code > 0]).toEqual([{ code: 0, stdout: "refs/heads/main\nrefs/remotes/origin/main\n", stderr: "" }, { code: 0, stdout: "", stderr: "" }, true]);
}, 20000);

describe("each command gives the same output and code as it did without its options", () => {
  test.each([...Object.entries(PLACES), ["a repo with no commits", unborn]])("in %s", async (_place, dir) => {
    const { commands } = await allCommands();
    touch(dir);
    const shown = await useAll(dir);
    if (dir !== unborn) {
      const [work] = sides[dir], own = dir === top ? ["a submodule"] : [];
      expect(shown).toMatchObject({ branch: work, base: "main", commits: [...own, `${work} one`, `${work} two`], hidden: [40, null], note: BEHIND });
      expect(shown.files).toEqual(expect.arrayContaining(["changed", "gone", "long", "staged"]));
      for (const name of ["newer", "untracked"]) expect(shown.files).not.toContain(name); // only its time changed; not tracked
      expect(shown.each.slice(-2)).toEqual([[["changed", "long"], [40, null]], [["clash"], null]]);
      expect([shown.branches.includes(work), shown.two[0].startsWith(work), shown.two[2], shown.two[3]]).toEqual([true, true, shown.commits, [40, null]]);
    }
    // What PR review ran here, and what it ran in an ordinary repo.
    for (const { args } of [...used, ...commands]) {
      touch(dir);
      const now = run(dir, args);
      touch(dir);
      expect([args, now]).toEqual([args, run(dir, plain(args))]);
    }
    touch(dir);
    const before = await useAll(dir, { as: plain });
    expect(shown).toEqual(before);
  }, 30000);
});

test("a signed commit: the same log and diff, without gpg's text, and gpg isn't run", async () => {
  const gpg = join(home, "gpg"), dir = repo("signed");
  put(home, { gpg: `#!/bin/sh\necho gpg >> '${join(home, "ran")}'\ncase "$*" in\n*--verify*) echo 'gpg: Good signature' >&2; echo '[GNUPG:] GOODSIG A someone' ;;
*) cat > /dev/null; echo '[GNUPG:] SIG_CREATED ' >&2; printf -- '-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n' ;;\nesac\n` });
  chmodSync(gpg, 0o755);
  for (const [key, value] of [["gpg.program", gpg], ["log.showSignature", "true"]]) git(dir, "config", key, value);
  put(dir, { f: "1\n" });
  commit(dir);
  git(dir, "switch", "-qc", "work");
  put(dir, { f: "2\n" });
  git(dir, "commit", "-qam", "signed", "-S");
  expect(git(dir, "cat-file", "commit", "HEAD")).toContain("gpgsig");
  forget();
  const shown = await useAll(dir);
  expect([shown.commits, shown.each, ran()]).toEqual([["signed"], [[["f"], null]], []]);
  for (const { cwd, args } of used.filter(({ args }) => args.includes(NO_GPG))) {
    const now = run(cwd, args), as = (value) => run(cwd, ["-c", `log.showSignature=${value}`, ...plain(args)]);
    expect([args, now]).toEqual([args, as("false")]);
    expect([args, as("true").stdout]).toEqual([args, `gpg: Good signature\n${now.stdout}`]);
  }
  expect([used.filter(({ args }) => args.includes(NO_GPG)).length > 1, ran()]).toEqual([true, ["gpg"]]); // without the option, it runs
});

test("an fsmonitor program never runs, and reading a submodule doesn't write its index", async () => {
  makePlaces();
  const dir = join(home, "quiet"), sub = join(dir, "sub");
  git(home, "-c", "protocol.file.allow=always", "clone", "-q", "--recurse-submodules", `file://${top}`, dir);
  git(dir, "config", "core.fsmonitor", program("fsmonitor"));
  const inside = () => everything(join(dir, ".git", "modules", "sub"));
  touch(sub);
  const before = inside();
  await useAll(dir);
  expect([used.some(({ args }) => args.includes("diff")), ran(), inside()]).toEqual([true, [], before]);
  touch(sub);
  const again = inside();
  await useAll(dir, { as: plain });
  expect([ran(), JSON.stringify(inside()) === JSON.stringify(again)]).toEqual([["fsmonitor"], false]); // without the options, both happen
}, 20000);

describe("a new clone of a repo someone else made", () => {
  // Every command, about the commit and a file that are in each committed Git folder.
  // Use "main" rather than "HEAD" because each committed Git folder literally contains a `HEAD` file, making `git diff HEAD` ambiguous.
  const there = (commands) => commands.map(({ args }) => args.map((a) => a.replace(ID, "main").replace("work-0", "main").replace("origin/main", "main").replace(":long", ":f.t")));

  test("PR review runs nothing and writes nothing in any committed Git folder, or inside one: it says it isn't a repository", async () => {
    const commands = there((await allCommands()).commands), { dir, inTraps } = clone("clone"), snapshot = () => [...everything(dir), ...everything(person)], before = snapshot();
    for (const folder of inTraps) {
      const shown = await useAll(folder, { who: person });
      const answers = commands.map((args) => { const { code, stdout } = run(folder, args, person); return [args, code, stdout]; });
      expect([folder, ran(), snapshot()]).toEqual([folder, [], before]);
      // Once Git refuses, a diff is as it is outside any repo: it can't use one ref, and takes two for files, which aren't both there.
      const refused = commands.map((args) => [args, !args.includes("diff") ? 128 : args.at(-2) === "main" ? 1 : 129, ""]);
      expect([folder, shown, answers]).toEqual([folder, { none: NONE }, refused]);
    }
  }, 60000);

  test("that test can fail: without the options, opening PR review in one runs its programs", async () => {
    const { commands } = await allCommands(), { dir } = clone("clone without the options"), trap = join(dir, "trap");
    expect(await useAll(trap, { who: person, as: plain })).not.toEqual({ none: NONE });
    expect(ran()).toEqual(expect.arrayContaining(["clean", "fsmonitor"]));
    forget();
    for (const args of there(commands)) run(trap, plain(args), person);
    expect(ran()).toEqual(expect.arrayContaining(["clean", "fsmonitor"]));
  }, 60000);

  test("in its top folder and its submodules, which are repos, PR review works and runs nothing", async () => {
    const { tops } = clone("clone's tops");
    for (const folder of tops) {
      asPerson(folder, "config", "core.fsmonitor", program("fsmonitor"));
      const shown = await useAll(folder, { who: person });
      expect([folder, shown.base, Array.isArray(shown.files), ran()]).toEqual([folder, "main", true, []]);
    }
  }, 60000);
});

test("in a real bare repo, inside it, and inside .git, people see the same as before", async () => {
  makePlaces();
  for (const dir of [bare, join(bare, "refs"), join(top, ".git"), join(top, ".git", "refs")]) {
    const seen = [];
    for (const as of [(args) => args, plain]) {
      const shown = await useAll(dir, { as });
      seen.push([shown, used.length, says().includes(NONE), w.runs.filter((r) => r.args[0] === "repo")]);
    }
    expect([dir, seen]).toEqual([dir, Array(2).fill([{ none: NONE }, 1, true, []])]);
  }
}, 20000);

describe("a clone whose .gitattributes picks the person's own textconv driver for every file", () => {
  // The clone, on a branch with a commit of its own; the person has set the driver up, with or without cachetextconv.
  function textconvClone(name, cache) {
    const from = repo(`${name} origin`), dir = join(home, name);
    put(from, { long: LINES(40, "base"), ".gitattributes": "* diff=up\n" });
    commit(from);
    asPerson(home, "clone", "-q", `file://${from}`, dir);
    asPerson(dir, "switch", "-qc", "work");
    put(dir, { long: LINES(40, "work") });
    asPerson(dir, "-c", "user.name=p", "-c", "user.email=p@example.invalid", "commit", "-qam", "work");
    put(person, { ".gitconfig": `${NO_MAINTENANCE}[diff "up"]\n\ttextconv = "${program("textconv")}"\n${cache ? "\tcachetextconv = true\n" : ""}` });
    forget();
    return dir;
  }
  const without = (is) => (args) => (is(args) ? args.filter((a) => !SAFE_DIFF.includes(a)) : args);
  const names = (dir) => everything(dir).map(([name]) => name);
  const DIFFS = [["Compare's diff", (args) => args.includes("diff")], ["a commit's diff", (args) => args.includes("show") && args.includes("--format=")]];

  test.each([false, true])("with cachetextconv %p: PR review runs nothing and writes nothing", async (cache) => {
    const dir = textconvClone(`textconv ${cache}`, cache), before = everything(dir);
    const shown = await useAll(dir, { who: person });
    expect([shown.files, shown.each, shown.two[1], shown.two[3], ran(), everything(dir)]).toEqual([["long"], [[["long"], [40, null]]], ["long"], [40, null], [], before]);
    const diffs = used.filter(({ args }) => args.includes("diff") || args.includes("show")); // two compares, a commit, and two files' hidden lines
    expect([diffs.length, diffs.filter(({ args }) => !SAFE_DIFF.every((a) => args.includes(a)))]).toEqual([5, []]);
  }, 30000);

  // Each in its own clone: once one has filled the cache, the other would read it instead of running the driver.
  test.each([false, true].flatMap((cache) => DIFFS.map(([what], i) => [what, cache, i])))("that test can fail: %s alone, without SAFE_DIFF, runs the driver (cachetextconv %p)", async (_what, cache, i) => {
    const dir = textconvClone(`textconv control ${i} ${cache}`, cache), before = names(dir);
    await useAll(dir, { who: person, as: without(DIFFS[i][1]) });
    expect([ran(), names(dir).some((name) => !before.includes(name))]).toEqual([["textconv"], cache]); // the cache: refs/notes/textconv, or an object
  }, 30000);

  test("a file's hidden lines (show <commit>:<path>) run nothing either way: Git uses no textconv there unless asked", async () => {
    const dir = textconvClone("textconv hidden lines", true);
    await useAll(dir, { who: person, as: without((args) => args.includes("show") && !args.includes("--format=")) });
    expect([used.filter(({ args }) => args.includes("show") && !args.includes("--format=")).length, ran()]).toEqual([2, []]);
  }, 30000);
});

test("branch names that look like options, from a PR or the forge, are read as names: no command takes one as an option or writes the file it names", async () => {
  const from = repo("options origin"), dir = join(home, "options"), out = join(home, "pwned"), NAMES = ["--octopus", `--output=${out}`];
  put(from, { long: LINES(40, "base") });
  commit(from);
  git(home, "clone", "-q", `file://${from}`, dir);
  git(dir, "switch", "-qc", "side");
  put(dir, { long: LINES(40, "side") });
  git(dir, "commit", "-qam", "side");
  git(dir, "switch", "-q", "main");
  for (const name of NAMES) git(dir, "update-ref", `refs/heads/${name}`, "side"); // so Compare shows its changes once it's read as a name
  const files = () => readdirSync(home).sort(), before = files(), asked = [];
  // Compare with that branch on one side, from a PR's head or base, or the forge's default branch swapped to the head.
  const ROLES = {
    "a PR's head": (name) => [{}, (s) => view.comparePR(s, { ...pr(7, "x"), headRefName: name, baseRefName: "main" }, cx)],
    "a PR's base": (name) => [{}, (s) => view.comparePR(s, { ...pr(7, "x"), headRefName: "side", baseRefName: name }, cx)],
    "the default branch": (name) => [{ defaultBranchRef: { name }, default_branch: name }, (s) => view.swapSides(s, cx)], // as gh or glab says it: a file:// remote asks glab first
  };
  const seen = [];
  for (const name of NAMES) for (const [role, of] of Object.entries(ROLES)) {
    const [info, act] = of(name);
    used = [];
    await go({ cwd: dir, gh: { "repo view": { nameWithOwner: "a/b", url: "https://github.com/a/b", ...info } }, exec: exec(home) });
    const s = view.cur;
    view.open(s, role === "the default branch" ? "local" : 7, cx);
    await settle();
    act(s);
    await show();
    const d = s.diffs.get("local"), f = d.files?.find((x) => x.path === "long");
    if (f) { view.expand(s, d, f, [f.rows.length], cx); await settle(); }
    const named = used.filter(({ args }) => args.some((a) => a.includes(name)));
    const asOption = named.filter(({ args }) => !(args.indexOf("--end-of-options") >= 0 && args.indexOf("--end-of-options") < args.findIndex((a) => a.includes(name))));
    seen.push([name, role, d.error ?? null, d.files?.map((x) => x.path), f ? [f.lines?.length, f.expandError] : null, named.length >= 2, asOption.map(({ args }) => args.slice(5).join(" "))]);
    asked.push(...named);
  }
  const shows = (role) => (role === "a PR's base" ? [[], null] : [["long"], [40, null]]); // a base on side's commit: nothing to show
  expect(seen).toEqual(NAMES.flatMap((name) => Object.keys(ROLES).map((role) => [name, role, null, ...shows(role), true, []])));
  expect(files()).toEqual(before);
  // Control: the diff and the hidden lines' show PR review ran, without --end-of-options, each write a file.
  for (const verb of ["diff", "show"]) {
    const { args } = asked.find((c) => c.args.includes(verb) && c.args.some((a) => a.startsWith("--output=")));
    run(dir, args.filter((a) => a !== "--end-of-options"));
  }
  expect(files().filter((name) => !before.includes(name))).toEqual(["pwned", "pwned:long"]);
}, 30000);

test("hidden lines from this branch's own files: a name starting with - is that file, and a changed link is never read", async () => {
  const from = repo("cat origin"), dir = join(home, "cat"), outside = join(home, "outside cat");
  put(outside, { secret: Array.from({ length: 30 }, (_, i) => `SECRET ${i}\n`).join("") });
  put(from, { "-n": LINES(30, "base"), "-": LINES(30, "base") });
  symlinkSync("old-target", join(from, "link"));
  commit(from);
  git(home, "clone", "-q", `file://${from}`, dir);
  put(dir, { "-n": LINES(30, "dash n"), "-": LINES(30, "dash") });
  rmSync(join(dir, "link"));
  symlinkSync(join(outside, "secret"), join(dir, "link"));
  cats = [];
  await go({ cwd: dir, gh: { "repo view": { nameWithOwner: "a/b", url: "https://github.com/a/b" } }, exec: exec(home) });
  const s = view.cur;
  view.open(s, "local", cx);
  await settle();
  const d = s.diffs.get("local"), got = {};
  for (const f of d.files) {
    const rows = JSON.stringify(f.rows);
    view.expand(s, d, f, [f.rows.length], cx);
    await settle();
    got[f.path] = [f.lines?.length ?? null, f.lines?.[4] ?? null, f.expandError ?? null, JSON.stringify(f.rows) !== rows];
  }
  expect([got, cats, says().filter((x) => x.includes("SECRET"))]).toEqual([{ "-": [30, "dash", null, true], "-n": [30, "dash n", null, true], link: [null, null, null, false] },
    [["sh", "-c", REGULAR_CAT, "_", "./-"], ["sh", "-c", REGULAR_CAT, "_", "./-n"]], []]);
  // Control: cat as it was run before, with the bare name, reads the link's target, and neither file named like an option.
  const before = (path) => Bun.spawnSync(["cat", path], { cwd: dir, stdin: "ignore", timeout: 5000 }).stdout.toString();
  expect([before("link").split("\n")[4], before("-n"), before("-")]).toEqual(["SECRET 4", "", ""]);
}, 30000);

test("hidden lines from a file swapped for a link, or a pipe, after the diff was read: none are shown, nothing new is said, and the pipe doesn't wait", async () => {
  const from = repo("swap origin"), dir = join(home, "swap"), outside = join(home, "outside swap");
  put(outside, { secret: Array.from({ length: 60 }, (_, i) => `SECRET ${i}\n`).join("") });
  put(from, { link: LINES(30, "base"), pipe: LINES(30, "base") });
  commit(from);
  git(home, "clone", "-q", `file://${from}`, dir);
  put(dir, { link: LINES(30, "changed"), pipe: LINES(30, "changed") });
  cats = [];
  await go({ cwd: dir, gh: { "repo view": { nameWithOwner: "a/b", url: "https://github.com/a/b" } }, exec: exec(home) });
  const s = view.cur;
  view.open(s, "local", cx);
  await settle();
  const d = s.diffs.get("local"), got = {};
  expect(d.files.map((f) => [f.path, view.canExpand(f)])).toEqual([["link", true], ["pipe", true]]);
  rmSync(join(dir, "link"));
  symlinkSync(join(outside, "secret"), join(dir, "link"));
  rmSync(join(dir, "pipe"));
  expect(Bun.spawnSync(["mkfifo", join(dir, "pipe")]).exitCode).toBe(0);
  for (const f of d.files) {
    const rows = JSON.stringify(f.rows), t = performance.now();
    view.expand(s, d, f, [f.rows.length], cx);
    await settle();
    got[f.path] = [f.lines ?? null, f.expandError ?? null, JSON.stringify(f.rows) !== rows, view.canExpand(f), performance.now() - t < 1000];
  }
  expect([got, cats.map((c) => c.at(-1)), says().filter((x) => x.includes("SECRET"))]).toEqual([
    { link: [null, null, false, false, true], pipe: [null, null, false, false, true] }, ["./link", "./pipe"], []]);
  // Control: plain cat follows the link to the outside file, and waits on the pipe until it's stopped.
  const plain = (path, timeout) => Bun.spawnSync(["cat", "--", path], { cwd: dir, stdin: "ignore", timeout });
  expect([plain("./link", 5000).stdout.toString().split("\n")[4], plain("./pipe", 300).exitedDueToTimeout]).toEqual(["SECRET 4", true]);
}, 30000);

// Opens this branch's compare in dir, runs change(), then asks for each file's hidden lines after its last row. → each
// file's [lines read, line 4, error, rows changed, still offers more], the names sh was given, and any SECRET drawn.
async function hiddenAfter(dir, change) {
  cats = [];
  await go({ cwd: dir, gh: { "repo view": { nameWithOwner: "a/b", url: "https://github.com/a/b" } }, exec: exec(home) });
  const s = view.cur;
  view.open(s, "local", cx);
  await settle();
  const d = s.diffs.get("local"), got = {};
  change();
  for (const f of d.files) {
    const rows = JSON.stringify(f.rows);
    view.expand(s, d, f, [f.rows.length], cx);
    await settle();
    got[f.path] = [f.lines?.length ?? null, f.lines?.[4] ?? null, f.expandError ?? null, JSON.stringify(f.rows) !== rows, view.canExpand(f)];
  }
  return [got, cats.map((c) => c.at(-1)), says().filter((x) => x.includes("SECRET"))];
}
const SECRETS = Array.from({ length: 60 }, (_, i) => `SECRET ${i}\n`).join("");
// A control: what another script, run as PR review runs its own, gives as the file's line 4.
const line4 = (script, path, dir) => Bun.spawnSync(["sh", "-c", script, "_", path], { cwd: dir, stdin: "ignore", timeout: 5000 }).stdout.toString().split("\n")[4] ?? null;
const READ = [30, "changed", null, true, true], NOT_READ = [null, null, null, false, false];

test("hidden lines from a file whose folder a plain git switch made a link to outside the repo: none are read or shown", async () => {
  const from = repo("switch origin"), dir = join(home, "switch"), outside = join(home, "switch-outside"); // the repo's path starts it
  put(outside, { f: SECRETS });
  put(from, { "sub/f": LINES(30, "base"), "in/g": LINES(30, "base") });
  commit(from);
  git(home, "clone", "-q", `file://${from}`, dir);
  git(dir, "switch", "-qc", "a");
  put(dir, { "sub/f": LINES(30, "changed"), "in/g": LINES(30, "changed") });
  commit(dir, "a");
  git(dir, "switch", "-qc", "b");
  rmSync(join(dir, "sub"), { recursive: true });
  symlinkSync(outside, join(dir, "sub"));
  commit(dir, "b");
  git(dir, "switch", "-q", "a");
  expect(await hiddenAfter(dir, () => git(dir, "switch", "-q", "b"))).toEqual([{ "in/g": READ, "sub/f": NOT_READ }, ["./in/g", "./sub/f"], []]);
  // Control: round 2's command reads the outside file through the folder.
  expect(line4(ROUND2_CAT, "./sub/f", dir)).toBe("SECRET 4");
}, 30000);

test("hidden lines from a repo whose top folder is named like a pattern: a folder swapped for a link to a neighbour the pattern matches isn't read", async () => {
  const from = repo("pattern origin"), dir = join(home, "re*po"), neighbour = join(home, "rexpo");
  put(neighbour, { "sub/f": SECRETS });
  put(from, { "sub/f": LINES(30, "base"), "in/g": LINES(30, "base") });
  commit(from);
  git(home, "clone", "-q", `file://${from}`, dir);
  put(dir, { "sub/f": LINES(30, "changed"), "in/g": LINES(30, "changed") });
  const swap = () => { rmSync(join(dir, "sub"), { recursive: true }); symlinkSync(join(neighbour, "sub"), join(dir, "sub")); };
  expect(await hiddenAfter(dir, swap)).toEqual([{ "in/g": READ, "sub/f": NOT_READ }, ["./in/g", "./sub/f"], []]);
}, 30000);

test("hidden lines from folders named with a space or a final newline: each is that folder, and one swapped for a link to outside the repo isn't read", async () => {
  const from = repo("names origin"), dir = join(home, "names"), outside = join(home, "names-outside"), files = ["a b/c d", "d/f", "d\n/f"];
  put(outside, { f: SECRETS });
  put(from, Object.fromEntries(files.map((name) => [name, LINES(30, "base")])));
  commit(from);
  git(home, "clone", "-q", `file://${from}`, dir);
  put(dir, Object.fromEntries(files.map((name) => [name, LINES(30, "changed")])));
  const swap = () => { rmSync(join(dir, "d\n"), { recursive: true }); symlinkSync(outside, join(dir, "d\n")); };
  expect(await hiddenAfter(dir, swap)).toEqual([{ "a b/c d": READ, "d/f": READ, "d\n/f": NOT_READ }, ["./a b/c d", "./d\n/f", "./d/f"], []]);
  // Controls: with $1 unquoted, the name with a space isn't read; with dirname in $(…), "d\n" is checked as the folder
  // "d", and the outside file is read.
  expect([line4(UNQUOTED_CAT, "./a b/c d", dir), line4(DIRNAME_CAT, "./d\n/f", dir)]).toEqual([null, "SECRET 4"]);
}, 30000);
