import { describe, test, expect } from "bun:test";
import { agentIn } from "../spaces-plus/lib.js";
import { parseChanges, agentsIn, firstLine, complete, tooMany, diffOf, drawnDiff } from "./changes-lib.js";

const Z = (...rows) => rows.join("\0") + "\0";
const flat = (out) => parseChanges(out).files.map((f) => [f.letter, f.path, f.untracked]);
const one = (xy, path) => `1 ${xy} N... 100644 100644 100644 a a ${path}`;
const uu = (path) => `u UU N... 100644 100644 100644 100644 a a a ${path}`;

test("parseChanges: letters, conflicts first, and names kept exactly", () => {
  const out = Z("# branch.oid abc", "# branch.head main", "1 .M N... 100644 100644 100644 a a b.js", "1 A. N... 000000 100644 100644 a a a.js",
    "1 .D N... 100644 100644 000000 a a gone.js", "? *.js", "? line\nbreak", "u UU N... 100644 100644 100644 100644 a a a z.js");
  expect(parseChanges(out).files.map((f) => [f.letter, f.path, f.untracked])).toEqual([["U", "z.js", false], ["A", "*.js", true],
    ["A", "a.js", false], ["M", "b.js", false], ["D", "gone.js", false], ["A", "line\nbreak", true]]);
});
test("parseChanges: stops at 1,000 files and says so", () => {
  const many = parseChanges(Z(...Array.from({ length: 1001 }, (_, i) => `? f${i}`)));
  expect([many.files.length, many.limited]).toEqual([1000, true]);
});

test("parseChanges: paths are kept exactly, whatever is in them", () => {
  const paths = ["a b.js", " lead", "trail ", "tab\there", "new\nline", "-dash", "--force", "it's \"q\"", "héllo wörld/日本語.txt", "? x", "1 .M N... 100644 100644 100644 a a y", "# branch.head evil", "  "];
  const out = Z(...paths.map((p) => one(".M", p)), ...paths.map((p) => `? ${p}`));
  expect(parseChanges(out).files.map((f) => f.path).sort()).toEqual([...paths].sort());
  for (const f of parseChanges(Z(...paths.map((p) => one(".M", p)))).files) expect(f.untracked).toBe(false);
  expect(parseChanges(Z(uu("sp ace  x"))).files[0].path).toBe("sp ace  x");
});

test("parseChanges: header, initial, detached, empty and nothing changed", () => {
  expect(parseChanges(Z("# branch.oid abc", "# branch.head main"))).toEqual({ oid: "abc", branch: "main", files: [], limited: false });
  expect(parseChanges(Z("# branch.oid (initial)", "# branch.head (detached)"))).toEqual({ oid: null, branch: null, files: [], limited: false });
  expect(parseChanges("")).toEqual({ oid: null, branch: null, files: [], limited: false });
  expect(parseChanges(Z(one(".M", "a")))).toMatchObject({ oid: null, branch: null });
});

test("parseChanges: letters from the two status characters", () => {
  const cases = { ".M": "M", "M.": "M", MM: "M", ".T": "M", "T.": "M", "D.": "D", ".D": "D", MD: "D", AD: "D", "A.": "A", ".A": "A", AM: "A", AA: "A" };
  for (const [xy, letter] of Object.entries(cases)) expect([xy, flat(Z(one(xy, "f")))[0][0]]).toEqual([xy, letter]);
  // submodule columns and a type change keep the path and the M letter
  expect(flat(Z("1 .M S.M. 160000 160000 160000 a a sub mod"))).toEqual([["M", "sub mod", false]]);
  expect(flat(Z("1 T. N... 100644 120000 120000 a a link"))).toEqual([["M", "link", false]]);
});

test("parseChanges: one entry for each path", () => {
  // git rm --cached: deleted in the index, still on disk
  expect(flat(Z(one("D.", "f"), "? f"))).toEqual([["M", "f", true]]);
  expect(flat(Z("? f", one("D.", "f")))).toEqual([["M", "f", true]]);
  expect(flat(Z(one("AD", "f")))).toEqual([["D", "f", false]]);
  expect(flat(Z(one(".A", "f")))).toEqual([["A", "f", false]]);
  expect(flat(Z(one("AM", "f"), "? f"))).toEqual([["M", "f", true]]);
  // a conflict is tracked, whichever comes first
  expect(flat(Z(uu("f"), "? f"))).toEqual([["U", "f", false]]);
  expect(flat(Z("? f", uu("f")))).toEqual([["U", "f", false]]);
  expect(flat(Z(uu("f"), one(".M", "f")))).toEqual([["U", "f", false]]);
  expect(flat(Z("? f", "? f"))).toEqual([["A", "f", true]]);
});

test("parseChanges: renames are not expected, but never list the old path", () => {
  const out = Z("2 R. N... 100644 100644 100644 a a R100 new name.js", "old name.js", "? other");
  expect(flat(out)).toEqual([["M", "new name.js", false], ["A", "other", true]]);
  expect(flat(Z("2 R. N... 100644 100644 100644 a a R100 n", "? o", "? p"))).toEqual([["M", "n", false], ["A", "p", true]]);
});

test("parseChanges: ignored, unknown and malformed records are skipped, and it never throws", () => {
  const bad = ["! ignored.log", "x what", "1", "1 .M", "1 .M N... 100644 100644 100644 a a", "1 .M N... 100644 100644 100644 a a ", "1 M N... 100644 100644 100644 a a p",
    "u UU N... 100644 100644 100644 100644 a a a", "u UU N... 100644 100644 100644 100644 a a a ", "?", "? ", "", "# branch.ab +1 -2", "# other"];
  expect(flat(Z(...bad, one(".M", "ok")))).toEqual([["M", "ok", false]]);
  expect(flat("1 .M N... 100644 100644 100644 a a cut")).toEqual([["M", "cut", false]]); // no trailing NUL
  expect(flat(Z("u UU N... 100644 100644 100644 100644 a a"))).toEqual([]); // cut-off u record
  expect(flat(Z("1 .M N... 100644 100644"))).toEqual([]);
});

test("parseChanges: conflicts first, then by code unit, never by locale", () => {
  const out = Z("? b", "? B", "? a", "? é", "? z", "? Z", uu("zz"), uu("aa"), one(".M", "m"));
  expect(flat(out).map((f) => f[1])).toEqual(["aa", "zz", "B", "Z", "a", "b", "m", "z", "é"]);
});

test("parseChanges: the limit is on distinct paths, after sorting", () => {
  const n = (k) => Array.from({ length: k }, (_, i) => `? f${String(i).padStart(4, "0")}`);
  expect(parseChanges(Z(...n(1000)))).toMatchObject({ limited: false, files: { length: 1000 } });
  expect(parseChanges(Z(...n(1001)))).toMatchObject({ limited: true, files: { length: 1000 } });
  // a duplicate at the limit: 1000 distinct paths with one repeated is not limited
  expect(parseChanges(Z(...n(1000), one(".M", "f0000")))).toMatchObject({ limited: false, files: { length: 1000 } });
  expect(parseChanges(Z(...n(999), one(".M", "f0000"), one(".M", "f0000")))).toMatchObject({ limited: false, files: { length: 999 } });
  // the cut comes after the sort: the last paths are the ones dropped
  const cut = parseChanges(Z(...n(1001).reverse()));
  expect([cut.files[0].path, cut.files[999].path]).toEqual(["f0000", "f0999"]);
  // conflicts survive the cut
  const late = parseChanges(Z(...n(1001), uu("zzz")));
  expect([late.files.length, late.limited, late.files[0].path, late.files[0].letter]).toEqual([1000, true, "zzz", "U"]);
  const many = parseChanges(Z(...Array.from({ length: 1001 }, (_, i) => uu(`c${i}`))));
  expect([many.files.length, many.limited, many.files.every((f) => f.letter === "U")]).toEqual([1000, true, true]);
});

test("parseChanges: gives fresh objects and leaves its input alone", () => {
  const out = Z("# branch.oid a", one(".M", "f"));
  const copy = String(out);
  const a = parseChanges(out), b = parseChanges(out);
  expect(out).toBe(copy);
  expect(a.files).not.toBe(b.files);
  expect(a.files[0]).not.toBe(b.files[0]);
});

test("parseChanges: files called __proto__ and constructor are files like any other", () => {
  expect(flat(Z(one(".M", "__proto__"), one(".D", "constructor"), "? toString", uu("hasOwnProperty"))))
    .toEqual([["U", "hasOwnProperty", false], ["M", "__proto__", false], ["D", "constructor", false], ["A", "toString", true]]);
  expect(flat(Z("_ x", "constructor x"))).toEqual([]); // not a kind of record
});

// What f gives, and what each call it makes of that function is called on. This counts its work, however long it takes.
function counted(object, name, f) {
  const real = object[name], on = [];
  object[name] = function (...args) { on.push(this); return real.apply(this, args); };
  try { return [f(), on]; } finally { object[name] = real; }
}

test("tooMany: over 10,000 NULs. Each row has one, the header's too, and a rename has two. It stops counting there", () => {
  const head = ["# branch.oid abc", "# branch.head main"], rename = "2 R. N... 100644 100644 100644 a a R100 new\0old";
  for (const [row, most] of [["? f", 9998], [one(".M", "f"), 9998], [uu("f"), 9998], [rename, 4999]])
    expect([row, tooMany(Z(...head, ...Array(most).fill(row))), tooMany(Z(...head, ...Array(most + 1).fill(row)))]).toEqual([row, false, true]);
  expect([tooMany(""), tooMany("x".repeat(2796202)), tooMany("\0".repeat(10000)), tooMany("\0".repeat(10001))]).toEqual([false, false, false, true]);
  const [many, searches] = counted(String.prototype, "indexOf", () => tooMany("\0".repeat(2796202)));
  expect([many, searches.length <= 10002]).toEqual([true, true]);
});

test("firstLine: the first that says something, however many don't, without reading the rest", () => {
  for (const [text, line] of [["", "other"], [" \n\t\r\n", "other"], [null, "other"], [undefined, "other"], [7, "7"], ["one", "one"], ["\n\n \t one two \r\nthree\n", "one two"], ["\u2028 a\u2028b \u00a0\nc", "a\u2028b"]])
    expect([text, firstLine(text, "other")]).toEqual([text, line]);
  const [line, trims] = counted(String.prototype, "trim", () => firstLine(`${"\n".repeat(1000)} one${"\nmore".repeat(1000)}`, "other"));
  expect([line, trims.length]).toEqual(["one", 1]);
});

describe("agentsIn", () => {
  const at = (cwd, more, i = 0) => ({ agent: { address: `t${i}`, pane: `p${i}`, status: "working", ...more }, pane: { pane: `p${i}`, cwd } });
  const found = (root, machine, list, worktrees) => {
    const all = list.map(([cwd, more], i) => at(cwd, more, i));
    return agentsIn(root, machine, all.map((x) => x.agent), all.map((x) => x.pane), worktrees).map((a) => a.pane);
  };
  test("those whose folder is root or inside it, by whole names", () => {
    expect(found("/r/shop", null, [["/r/shop"], ["/r/shop/"], ["/r/shop/sub/deep"], ["/r/shop-2"], ["/r/shop-2/sub"], ["/r"], ["/"], ["shop"]])).toEqual(["p0", "p1", "p2"]);
    expect(found("/r/shop/", null, [["/r/shop"], ["/r/shop-2"]])).toEqual(["p0"]);
    expect(found("/", null, [["/x"]])).toEqual(["p0"]);
  });
  test("on that machine only", () => {
    const both = [["/r/shop", { address: "t1" }], ["/r/shop", { address: "box/t2" }], ["/r/shop", { address: "box-2/t3" }]];
    expect(found("/r/shop", null, both)).toEqual(["p0"]);
    expect(found("/r/shop", undefined, both)).toEqual(["p0"]);
    expect(found("/r/shop", "box", both)).toEqual(["p1"]);
  });
  test("in any state, and nowhere when its folder isn't known", () => {
    expect(found("/r", null, [["/r", { status: "blocked" }], ["/r", { status: "idle" }], [null], [""], [7], ["/r", { pane: "gone" }]])).toEqual(["p0", "p1"]);
  });
  test("an agent in a worktree inside this one is only there, as in the sidebar", () => {
    const list = [["/r/shop"], ["/r/shop/.claude/worktrees/x/src"], ["/r/shop/.claude/worktrees/x-2"]], tops = ["/r/shop", "/r/shop/.claude/worktrees/x", "/r"];
    expect(found("/r/shop", null, list, tops)).toEqual(["p0", "p2"]);
    expect(found("/r/shop/.claude/worktrees/x", null, list, tops)).toEqual(["p1"]);
  });
  test("for a picker of every worktree, only those with an agent go through the others, and only once", () => {
    const tops = Array.from({ length: 100 }, (_, i) => `/r/shop/trees/${i}`);
    const looked = (...list) => {
      const all = list.map(([cwd, more], i) => at(cwd, more, i)), agents = all.map((x) => x.agent), panes = all.map((x) => x.pane);
      let n = 0;
      const counted = new Proxy(tops, { get(all, key) { if (typeof key === "string" && /^\d+$/.test(key)) n++; return all[key]; } });
      const found = tops.flatMap((top) => agentsIn(top, null, agents, panes, counted));
      return [n, found.length];
    };
    const twenty = (cwd, more) => Array.from({ length: 20 }, (_, i) => [cwd(i), more]);
    expect(looked()).toEqual([0, 0]);
    expect(looked(...twenty(() => "/r/other"))).toEqual([0, 0]);
    expect(looked(...twenty(() => "/r/shop/trees/7", { address: "box/t" }))).toEqual([0, 0]);
    expect(looked(...twenty(() => "/r/shop/trees/7/src"))).toEqual([100, 20]);
    expect(looked(...twenty((i) => `/r/shop/trees/${i}`))).toEqual([2000, 20]);
  });
  // spaces-plus' agentIn gives the first working one, and finds its machine by its space
  test("it agrees with the sidebar's agentIn", () => {
    const tops = ["/a/b", "/a/b/.claude/worktrees/x", "/a/bc"], spaces = [{ id: "s", machine: null }, { id: "r", machine: "box" }];
    for (const cwd of ["/a/b", "/a/b/", "/a/b/src", "/a/bc", "/a", "", null, "/a/b/.claude/worktrees/x", "/a/b/.claude/worktrees/xy"]) for (const machine of [null, "box"]) {
      const agent = { address: machine ? "box/t" : "t", pane: "p", space: machine ? "r" : "s", status: "working" }, panes = [{ pane: "p", cwd }];
      for (const top of tops) for (const on of [null, "box"])
        expect([cwd, machine, top, on, agentsIn(top, on, [agent], panes, tops)[0] ?? null])
          .toEqual([cwd, machine, top, on, agentIn(JSON.stringify([on, top]), tops.map((x) => [on, x]), { agents: [agent], panes, spaces })]);
    }
  });
});

describe("a file's diff", () => {
  const file = (path, letter = "M", untracked = false) => ({ path, letter, untracked });
  const PLAIN = ["--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "--src-prefix=a/", "--dst-prefix=b/"];
  test("what's read, or what's said with nothing read", () => {
    expect(diffOf(file("-n"), "abc")).toEqual({ noIndex: false, args: ["-c", "diff.suppressBlankEmpty=false", "--literal-pathspecs", "diff", ...PLAIN, "--no-renames", "HEAD", "--", "-n"] });
    expect(diffOf(file("gone", "D"), "abc").args.slice(-3)).toEqual(["HEAD", "--", "gone"]);
    expect(diffOf(file("clash", "U"), "abc").args.slice(-3)).toEqual(["HEAD", "--", "clash"]);
    const fresh = { noIndex: true, args: ["-c", "diff.suppressBlankEmpty=false", "--literal-pathspecs", "diff", "--no-index", ...PLAIN, "--", "/dev/null", "./-"] };
    expect(diffOf(file("-", "A", true), "abc")).toEqual(fresh);
    expect(diffOf(file("-", "M"), null)).toEqual(fresh); // no commits
    expect(diffOf(file("gone", "D"), null)).toEqual({ say: "Deleted before its first commit" });
    expect(diffOf(file("inner/", "A", true), null)).toEqual({ say: "A separate Git repo" });
  });
  test("a name that isn't UTF-8, or may not have been, is never asked about; a separate repo's still says what it is", () => {
    for (const path of ["caf\ufffd.txt", "\ufffd", "in\ufffd/x"]) for (const letter of ["M", "A", "D", "U"]) for (const untracked of [false, true]) for (const oid of ["abc", null])
      expect([path, letter, untracked, oid, diffOf(file(path, letter, untracked), oid)]).toEqual([path, letter, untracked, oid, { say: "No preview" }]);
    for (const oid of ["abc", null]) expect(diffOf(file("caf\ufffd/", "D", true), oid)).toEqual({ say: "A separate Git repo" });
  });
  const diff = (header, ...rows) => [`diff --git ${header}`, ...rows].join("\n");
  const answer = (code, stdout = "", stderr = "") => ({ code, stdout, stderr });
  const NEW = diff("a/./n b/./n", "new file mode 100644", "--- /dev/null", "+++ b/./n", "@@ -0,0 +1 @@", "+hi\n");
  test("--no-index: 1 is a difference, but only when it printed one", () => {
    const fresh = diffOf(file("n", "A", true), "abc");
    for (const code of [0, 1]) expect(drawnDiff(file("n"), fresh, answer(code, NEW))).toMatchObject({ status: "added", additions: 1, rows: [{ kind: "hunk" }, { text: "hi" }] });
    expect(() => drawnDiff(file("n"), fresh, answer(1, "", "\nerror: Could not access './n'\nmore"))).toThrow(/^error: Could not access '\.\/n'$/);
    expect(() => drawnDiff(file("n"), fresh, answer(128, NEW, "fatal: no"))).toThrow(/^fatal: no$/);
    expect(() => drawnDiff(file("n"), diffOf(file("n"), "abc"), answer(1, NEW, ""))).toThrow("Git stopped with code 1"); // a tracked file's
  });
  test("a folder, or a link to one: never what's inside it", () => {
    const plan = diffOf(file("link", "A", true), "abc"), say = "A folder, or a link to one";
    expect(drawnDiff(file("link"), plan, answer(1, "", "error: Could not access './link/null'\n"))).toEqual({ say });
    expect(drawnDiff(file("link"), plan, answer(1, NEW.replaceAll("./n", "./link/null")))).toEqual({ say });
    expect(drawnDiff(file("null"), diffOf(file("null", "A", true), "abc"), answer(1, NEW.replaceAll("./n", "./null")))).toMatchObject({ additions: 1 }); // a file called null
  });
  test("complete: under 8 MiB even at 3 bytes a character, and with nul, ending in NUL", () => {
    const most = "x".repeat(2796202);
    expect([complete(""), complete(most), complete(`${most}x`), complete("", { nul: true }), complete("a\0", { nul: true }), complete("a\0b", { nul: true }),
      complete(`${most}\0`, { nul: true })]).toEqual([true, true, false, true, true, false, false]);
  });
  test("a diff that may be cut off says only that, but a failed read still says why", () => {
    const fresh = diffOf(file("link", "A", true), "abc"), long = NEW.padEnd(2796203, "x"), say = "Too large to preview";
    expect(drawnDiff(file("link"), fresh, answer(1, long, "error: Could not access './link/null'\n"))).toEqual({ say });
    expect(drawnDiff(file("link"), fresh, answer(1, long.replaceAll("./n", "./link/null")))).toEqual({ say });
    expect(() => drawnDiff(file("n"), diffOf(file("n"), "abc"), answer(128, long, "fatal: no"))).toThrow(/^fatal: no$/);
  });
  test("what's said in place of a diff that can't be drawn", () => {
    const tracked = diffOf(file("f"), "abc"), fresh = diffOf(file("f", "A", true), "abc");
    expect(drawnDiff(file("f"), tracked, answer(0))).toEqual({ say: "Same as the last commit" });
    expect(drawnDiff(file("f", "D"), tracked, answer(0))).toEqual({ say: "Deleted before its first commit" });
    expect(drawnDiff(file("f"), fresh, answer(1, diff("a/./f b/./f", "new file mode 100644", "")))).toEqual({ say: "Empty file" });
    expect(drawnDiff(file("f"), tracked, answer(0, diff("a/f b/f", "new file mode 100644", "")))).toEqual({ say: "Empty file" });
    expect(drawnDiff(file("f"), tracked, answer(0, "Submodule f 1..2:\n"))).toEqual({ say: "No preview" });
    expect(drawnDiff(file("n"), tracked, answer(0, MADE.padEnd(400001, "x")))).toEqual({ say: "Too large to preview" });
    expect(drawnDiff(file("n"), tracked, answer(0, MADE.padEnd(400000, "x")))).toMatchObject({ additions: 1 });
    expect(drawnDiff(file("f"), tracked, answer(0, diff("a/f b/f", "Binary files a/f and b/f differ", "")))).toMatchObject({ binary: true, rows: [] });
    expect(drawnDiff(file("f"), tracked, answer(0, diff("a/f b/f", "old mode 100644", "new mode 100755", "")))).toMatchObject({ status: "modified", rows: [] });
  });

  const MADE = NEW.replaceAll("./n", "n"), tracked = { noIndex: false };
  const gone = (header, ...lines) => diff(header, "deleted file mode 100644", `--- ${header.split(" ")[0]}`, "+++ /dev/null", `@@ -1,${lines.length} +0,0 @@`, ...lines.map((l) => `-${l}`), "");
  const own = (path, stdout) => drawnDiff(file(path), tracked, answer(0, stdout));
  test("every patch of this path is one file's: its hunks numbered on, its counts added up", () => {
    const got = own("n", gone("a/n b/n", "one", "two") + MADE);
    expect(got).toMatchObject({ status: "modified", binary: false, additions: 1, deletions: 2, text: gone("a/n b/n", "one", "two") + MADE });
    expect(got.rows.map((r) => [r.kind, r.hunk, r.old, r.new])).toEqual([["hunk", 0, null, null], ["del", 0, 1, null], ["del", 0, 2, null], ["hunk", 1, null, null], ["add", 1, null, 1]]);
    const binary = diff("a/n b/n", "deleted file mode 100644", "Binary files a/n and /dev/null differ", "");
    expect(own("n", binary + MADE)).toMatchObject({ status: "modified", binary: true, additions: 1, rows: [] });
    expect(own("n", gone("a/n b/n", "one"))).toMatchObject({ status: "deleted", deletions: 1 }); // only one: its own status
  });
  test("another path's patch is never drawn, and doesn't count in the limits", () => {
    const other = gone("a/n/x b/n/x", "NOT THIS"), mine = { additions: 1, deletions: 0, rows: [{ kind: "hunk" }, { text: "hi" }], text: MADE };
    expect(own("n", other + MADE)).toMatchObject(mine);
    expect(own("n", MADE + other)).toMatchObject({ ...mine, text: MADE.slice(0, -1) });
    expect(own("n", gone("a/n/x b/n/x", "y".repeat(400000)) + MADE)).toMatchObject(mine);
    expect(own("n", gone("a/n/x b/n/x", ...Array(20001).fill("y")) + MADE)).toMatchObject(mine);
    expect(own("n", gone("a/n/x b/n/x", "y".repeat(2796203)) + MADE)).toEqual({ say: "Too large to preview" }); // it may be cut off
    expect(own("n", other)).toEqual({ say: "No preview" });
    expect(drawnDiff(file("n"), { noIndex: true }, answer(1, MADE))).toEqual({ say: "No preview" }); // it isn't ./n
    for (const end of ["\r", " ", " "]) // only a line feed ends a line
      expect(own("n", MADE.replace("+hi", `+hi${end}diff --git a/n/x b/n/x`))).toMatchObject({ additions: 1, rows: [{}, { text: `hi${end}diff --git a/n/x b/n/x` }] });
  });
  test("a path is taken from the header's two equal halves, with Git's quoting undone exactly", () => {
    const named = (header) => MADE.replace("a/n b/n", header);
    const names = [["a b/c", "a/a b/c b/a b/c"], ["x b/x", "a/x b/x b/x b/x"], [" ", "a/  b/ "], ["%41", "a/%41 b/%41"], ["a\x07b\bc\vd\fe", "\"a/a\\ab\\bc\\vd\\fe\" \"b/a\\ab\\bc\\vd\\fe\""],
      ["t\tn\nr\r\"\\", "\"a/t\\tn\\nr\\r\\\"\\\\\" \"b/t\\tn\\nr\\r\\\"\\\\\""], ["café\x01%", "\"a/caf\\303\\251\\001%\" \"b/caf\\303\\251\\001%\""], ["日本\t", "\"a/日本\\t\" \"b/日本\\t\""],
      ["\\a", "\"a/\\\\a\" \"b/\\\\a\""], ["\\101", "\"a/\\\\101\" \"b/\\\\101\""]];
    for (const [path, header] of names) expect([header, own(path, named(header))]).toMatchObject([header, { additions: 1 }]);
    for (const [path, header] of [["aab", "\"a/a\\ab\" \"b/a\\ab\""], ["c", "a/a b/c b/a b/c"], ["n", "a/n b/n b/n"]]) expect([header, own(path, named(header))]).toEqual([header, { say: "No preview" }]);
  });
  test("if any header can't be read for certain, there's no preview", () => {
    for (const header of ["a/m b/n", "a/nb/n", "n n", "x/n y/n", "b/n a/n", "\"a/n\" b/n", "\"a/\\q\" \"b/\\q\"", "\"a/\\377\" \"b/\\377\"", "\"a/\\400\" \"b/\\400\"", "\"a/\"n\" \"b/\"n\"", ""])
      expect([header, own("n", MADE + gone(header, "?"))]).toEqual([header, { say: "No preview" }]);
  });
  test("over 20,000 rows, hunk headers too, it's too large: counted before any is kept", () => {
    const long = (n) => MADE.replace("+hi\n", `${"+\n".repeat(n - 1)}\\ No newline at end of file\n`);
    expect(own("n", long(20000)).rows.length).toBe(20000);
    expect(own("n", long(20001))).toEqual({ say: "Too large to preview" });
    const two = (n) => gone("a/n b/n", ...Array(9999).fill("-- x")) + long(n); // lines like a header's
    expect(own("n", two(10000)).rows.length).toBe(20000);
    expect(own("n", two(10001))).toEqual({ say: "Too large to preview" });
  });

  const LARGE = { say: "Too large to preview" };
  // A patch whose first line is that long. A real one's is always even: an odd one can't be read.
  const headed = (length) => { const half = "x".repeat(Math.floor((length - 20) / 2)); return gone(`"a/${half}" "b/${half}"${length % 2 ? "x" : ""}`, "?"); };
  test.each([[99998, { additions: 1 }, 4], [99999, { say: "No preview" }, 2], [100000, { additions: 1 }, 4], [100001, LARGE, 0], [100002, LARGE, 0]])(
    "all the patches' first lines are added up before any name is worked out: %i characters", (length, got, names) => {
      const stdout = MADE + headed(50000) + headed(length - 50000 - "diff --git a/n b/n".length);
      expect(stdout.split("\n").filter((line) => line.startsWith("diff --git ")).reduce((n, line) => n + line.length, 0)).toBe(length);
      const [said, worked] = counted(globalThis, "decodeURIComponent", () => own("n", stdout));
      expect([said, worked.length]).toMatchObject([got, names]);
    });
  test.each([["as many patches as there can be", "diff --git \n".repeat(233016)], ["one first line, as long as it can be", `diff --git "a/${"\\t".repeat(1398088)}`]])(
    "%s: it stops at the limit, and splits nothing", (_what, stdout) => {
      expect([stdout.length <= 2796202, complete(stdout)]).toEqual([true, true]);
      const [[said, searches], splits] = counted(String.prototype, "split", () => counted(String.prototype, "indexOf", () => own("n", stdout)));
      expect([said, splits.length, searches.length <= 2 * 9092]).toEqual([LARGE, 0, true]);
    });
  test("the lines are parsed without their header's name, which can be slow to match", () => {
    const path = `${" b/".repeat(1000)}x\u2028x`;
    const [said, matched] = counted(String.prototype, "match", () => own(path, MADE.replace("a/n b/n", `a/${path} b/${path}`)));
    expect([said, matched.filter((line) => line.length > 20)]).toMatchObject([{ status: "added", additions: 1, rows: [{ kind: "hunk" }, { text: "hi" }] }, []]);
  });
});

test("drawnDiff keeps a changed file's two version ids, for a picture's two sides", () => {
  const png = ["diff --git a/img/a.png b/img/a.png", "index 42b6fd1..163c19b 100644", "Binary files a/img/a.png and b/img/a.png differ", ""].join("\n");
  expect(drawnDiff({ path: "img/a.png", letter: "M" }, { noIndex: false }, { code: 0, stdout: png, stderr: "" }).blobs).toEqual({ old: "42b6fd1", new: "163c19b" });
  const swapped = ["diff --git a/x.png b/x.png", "deleted file mode 120000", "index 1111111..0000000", "--- a/x.png", "+++ /dev/null", "@@ -1 +0,0 @@", "-t",
    "diff --git a/x.png b/x.png", "new file mode 100644", "index 0000000..2222222", "Binary files /dev/null and b/x.png differ", ""].join("\n");
  expect(drawnDiff({ path: "x.png", letter: "T" }, { noIndex: false }, { code: 0, stdout: swapped, stderr: "" }).blobs).toEqual({ old: "1111111", new: "2222222" });
});
