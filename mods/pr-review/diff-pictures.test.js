import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, realpathSync, readdirSync, chmodSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitEnv } from "../../shared/hostile-repo.js";
import { parseDiff } from "./lib.js";
import { sidePicture, keepNewest, pictureRow, PICTURES, KEEP, REMEMBERED } from "./diff-pictures.js";

const SAFE = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit"];
// Two PNGs: 2 x 3 and 3 x 2 pixels.
const TALL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR4nGP4z8DwnwFBMKBzAOW+C/X0cRGrAAAAAElFTkSuQmCC", "base64");
const WIDE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAAA1BMVEUzZswgIiSpAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC", "base64");

// A repo with img/a.png committed tall, then made wide on disk: its diff, an exec with real programs, and the commands run.
function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "diff-pictures-"))), dir = join(root, "repo"), home = join(root, "app");
  mkdirSync(join(root, "home")); mkdirSync(join(dir, "img"), { recursive: true });
  const env = gitEnv(root), ran = [];
  const exec = async (cmd, args, opts = {}) => {
    ran.push([cmd, ...args]);
    const r = Bun.spawnSync([cmd, ...args], { cwd: opts.cwd ?? root, env, stdin: "ignore" });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  };
  const g = (...a) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, env });
  g("init", "-q"); writeFileSync(join(dir, "img/a.png"), TALL); g("add", "."); g("commit", "-qm", "tall");
  writeFileSync(join(dir, "img/a.png"), WIDE);
  const f = parseDiff(g("diff", "--no-color").stdout.toString())[0];
  return { root, dir, home, exec, ran, f, g, done: () => rmSync(root, { recursive: true, force: true }) };
}

const side = (r, blob, more = {}) => sidePicture({ repo: r.dir, machine: null, path: "img/a.png", blob, exec: r.exec, home: r.home, git: SAFE, ...more });

test.skipIf(process.platform !== "darwin")("sidePicture: the old side from Git by its id, the uncommitted new side from disk", async () => {
  const r = repo();
  try {
    expect(r.f.binary).toBe(true);
    const old = await side(r, r.f.blobs.old), now = await side(r, r.f.blobs.new);
    expect(old.image).toMatchObject({ kind: "png", width: 2, height: 3, src: `${PICTURES}/${r.g("rev-parse", r.f.blobs.old).stdout.toString().trim()}.png` }); // by its whole id
    expect(now.image).toMatchObject({ kind: "png", width: 3, height: 2 });
    expect(existsSync(old.image.copy) && existsSync(now.image.copy)).toBe(true);
    expect(r.ran.find((c) => c.includes("cat-file") && c.includes("blob"))).toContain("--no-lazy-fetch"); // a partial clone downloads nothing
    r.ran.length = 0;
    expect((await side(r, r.f.blobs.old)).image.copy).toBe(old.image.copy); // its copy is kept by its id: read once
    expect(r.ran.some((c) => c.includes("cat-file") && c.includes("blob"))).toBe(false);
  } finally { r.done(); }
});

test.skipIf(process.platform !== "darwin")("sidePicture: a version that isn't here, or a file changed since the diff, says so", async () => {
  const r = repo();
  try {
    expect(await side(r, "abcdef1234")).toEqual({ error: "This version isn't on this Mac." }); // a fork's PR never fetched
    writeFileSync(join(r.dir, "img/a.png"), TALL.subarray(0, 40)); // changed again after the diff was read
    expect(await side(r, r.f.blobs.new)).toEqual({ error: "This version isn't on this Mac." });
  } finally { r.done(); }
});

test("sidePicture: not a picture, another machine, or an id that isn't one: nothing runs", async () => {
  const ran = [], exec = async (...a) => { ran.push(a); return { code: 0, stdout: "" }; };
  const ask = (more) => sidePicture({ repo: "/r", machine: null, path: "img/a.png", blob: "1a2b3c4", exec, home: "/app", git: SAFE, ...more });
  expect(await ask({ path: "src/a.js" })).toBe(null);
  expect(await ask({ machine: "box" })).toEqual({ error: "Pictures from another machine aren't shown here." });
  expect(await ask({ blob: null })).toEqual({ error: "Git names no version for this side." });
  expect(await ask({ blob: "--output=x" })).toEqual({ error: "Git names no version for this side." });
  expect(await ask({ path: "../x.png", blob: "1a2b3c4" , exec: async (...a) => { ran.push(a); return { code: 1, stdout: "", stderr: "missing" }; } }))
    .toEqual({ error: "This version isn't on this machine." }); // not in Git, and a path out of the repo is never read from disk
  expect(ran.filter((c) => c[1]?.includes("hash-object"))).toEqual([]);
});

test("keepNewest: the folder keeps its newest KEEP copies", async () => {
  const ran = [], names = Array.from({ length: KEEP + 2 }, (_, i) => `${i}.png`);
  const exec = async (cmd, args) => { ran.push([cmd, ...args]); return { code: 0, stdout: cmd === "ls" ? names.join("\n") + "\n" : "" }; };
  await keepNewest(exec, "/app/data/pr-review/pictures");
  expect(ran).toEqual([["ls", "-t", "--", "/app/data/pr-review/pictures"],
    ["rm", "-f", "--", `/app/data/pr-review/pictures/${KEEP}.png`, `/app/data/pr-review/pictures/${KEEP + 1}.png`]]);
});

test("pictureRow: Before and After side by side, Added or Deleted alone, sized to the width; not a picture, null", () => {
  const f = (status, more = {}) => ({ path: "img/a.png", oldPath: "img/a.png", status, binary: true, blobs: { old: "1a2b", new: "3c4d" }, ...more });
  const two = pictureRow(f("modified"), {}, 800);
  expect(two.sides).toEqual([{ key: "old", label: "Before", path: "img/a.png", blob: "1a2b" }, { key: "new", label: "After", path: "img/a.png", blob: "3c4d" }]);
  expect(two.w).toBe(392); // (800 - 16) / 2
  expect(two.h).toBe(12 + 18 + 6 + 36 + 12); // still reading: a note's height
  const loaded = { old: { image: { kind: "png", width: 2000, height: 1000 } }, new: { image: { kind: "svg", width: 20, height: 20 } } };
  expect(pictureRow(f("modified"), loaded, 800).h).toBe(12 + 18 + 6 + 196 + 12); // 2000 x 1000 into 392 wide: 196; the SVG grows to 160
  expect(pictureRow(f("added", { oldPath: null }), {}, 800).sides).toEqual([{ key: "new", label: "Added", path: "img/a.png", blob: "3c4d" }]);
  expect(pictureRow(f("deleted"), {}, 800).sides.map((x) => x.label)).toEqual(["Deleted"]);
  expect(pictureRow(f("renamed", { oldPath: "old/a.png" }), {}, 800).sides[0].path).toBe("old/a.png");
  expect(pictureRow(f("modified", { path: "a.bin", oldPath: "a.bin" }), {}, 800)).toBe(null);
  const named = pictureRow({ path: "img/a\\tb.png", file: "img/a\tb.png", status: "modified", binary: true, blobs: { old: "1a2b", new: "3c4d" } }, {}, 800);
  expect(named.sides.map((x) => x.path)).toEqual(["img/a\tb.png", "img/a\tb.png"]); // Changes' exact name, not the one written out
  expect(pictureRow(f("modified", { binary: false }), {}, 800)).toBe(null); // an SVG's text diff stays a text diff
  expect(pictureRow(f("modified", { mode: "120000" }), {}, 800)).toBe(null); // a link
  expect(pictureRow(f("modified", { blobs: undefined }), {}, 800)).toBe(null); // no index line: nothing to show, "Binary file not shown."
});

// Copies are shared by every repo, so each is named by the version's whole id and holds exactly that version: a repo
// can't put its own picture under another repo's id.
const full = (r, id) => r.g("rev-parse", id).stdout.toString().trim();

test.skipIf(process.platform !== "darwin")("sidePicture: a repo's replace refs don't change the picture an id shows", async () => {
  const r = repo();
  try {
    const wide = r.g("hash-object", "-w", "img/a.png").stdout.toString().trim();
    r.g("replace", full(r, r.f.blobs.old), wide); // the tall version's id now reads as the wide one
    const old = await side(r, r.f.blobs.old);
    expect(old.image).toMatchObject({ width: 2, height: 3, src: `${PICTURES}/${full(r, r.f.blobs.old)}.png` });
  } finally { r.done(); }
});

test.skipIf(process.platform !== "darwin")("sidePicture: a stored version whose bytes aren't its id's is refused, and leaves no copy", async () => {
  const r = repo();
  try {
    const id = full(r, r.f.blobs.old), obj = join(r.dir, ".git/objects", id.slice(0, 2), id.slice(2));
    chmodSync(obj, 0o644);
    writeFileSync(obj, deflateSync(Buffer.concat([Buffer.from(`blob ${WIDE.length}\0`), WIDE]))); // the wide bytes under the tall id
    const got = await side(r, r.f.blobs.old); // git's own check (rev-parse reads it whole) or ours, of the copy
    expect(got.error).toBeTruthy();
    expect(got.image?.src).toBeUndefined();
    expect(existsSync(join(r.home, PICTURES)) ? readdirSync(join(r.home, PICTURES)) : []).toEqual([]);
  } finally { r.done(); }
});

test.skipIf(process.platform !== "darwin")("sidePicture: a copy that isn't its version (cut short, or put there) is written again", async () => {
  const r = repo();
  try {
    const id = full(r, r.f.blobs.old);
    mkdirSync(join(r.home, PICTURES), { recursive: true });
    for (const name of [id, r.f.blobs.old]) writeFileSync(join(r.home, PICTURES, `${name}.png`), WIDE); // by either id
    expect((await side(r, r.f.blobs.old)).image).toMatchObject({ width: 2, height: 3 });
  } finally { r.done(); }
});

test("KEEP holds every copy the three Git windows' views remember (two sides each)", () => {
  expect(KEEP).toBeGreaterThanOrEqual(3 * 2 * REMEMBERED);
});
