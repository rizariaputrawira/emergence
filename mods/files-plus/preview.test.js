import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../stand-ins.js";
import { htmlBlocks, htmlImagePath } from "./html-preview.js";
import { indexDelimited, tablePage, parseStructured, treePage, recordsPage } from "./data-preview.js";
const { prepareHtmlImages, dropImageCopies, PICTURES_FOLDER } = await import("./fs.js");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR4nGP4z8DwnwFBMKBzAOW+C/X0cRGrAAAAAElFTkSuQmCC", "base64");

test("delimited tables keep quoted fields, physical line endings, ragged rows and literal values", () => {
  const csv = indexDelimited('\ufeffname,note\r\nA,"x,y"\r\nB,"one\ntwo"\rC,"a""b"', ",");
  expect(tablePage(csv, 0, 0, true).values).toEqual([["A", "x,y"], ["B", "one\ntwo"], ["C", 'a"b']]);
  const tsv = indexDelimited('a\t\t\n\n001\t=<b>\t\nlast\tdata', "\t");
  expect(tablePage(tsv, 0, 0, true)).toMatchObject({
    labels: ["a", "Column 2", "Column 3"], values: [["", "", ""], ["001", "=<b>", ""], ["last", "data", ""]],
  });
  expect(tablePage(indexDelimited("\t", "\t"), 0, 0, false).values).toEqual([["", ""]]);
  expect(tablePage(indexDelimited("a,b\n", ","), 0, 0, true).values).toEqual([]);
  expect(indexDelimited('a,b\r\nx,"first\nline"oops', ",")).toEqual({ kind: "invalid", format: "csv", line: 3 });
  expect(indexDelimited('a,b\r\nx,"unmatched', ",")).toEqual({ kind: "invalid", format: "csv", line: 2 });
  expect(indexDelimited('a"b', ",")).toMatchObject({ kind: "invalid", line: 1 });
  const wide = Array.from({ length: 5000 }, (_, i) => `c${i}`).join(",");
  expect(tablePage(indexDelimited(wide, ","), 0, 624, false).values[0].at(-1)).toBe("c4999");
});

test("structured trees page visible branches, distinguish scalars, and do not resolve aliases", () => {
  const show = (model, paths = [], page = 0) => treePage(model, new Set(paths), page);
  const json = parseStructured("json", '{"a":[true,null,{"n":2}],"a.2":{"n":"different"},"__proto__":{"safe":true}}');
  expect(show(json).rows.map(({ label, type, count }) => [label, type, count])).toEqual([
    ["a", "Array", 3], ["a.2", "Object", 1], ["__proto__", "Object", 1],
  ]);
  expect(show(json, ["/0", "/0/2"]).rows.map(({ id, text }) => [id, text])).toContainEqual(["/0/2/0", "2"]);
  expect(show(json, ["/1"]).rows.map(({ id, text }) => [id, text])).toContainEqual(["/1/0", '"different"']);
  expect(show(parseStructured("json", '\ufeff"<tag>"')).rows[0].text).toBe('"<tag>"');
  expect(show(parseStructured("json", "{}")).rows[0]).toMatchObject({ type: "Object", count: 0 });
  expect(show(parseStructured("json", "[]")).rows[0]).toMatchObject({ type: "Array", count: 0 });

  const many = parseStructured("json", JSON.stringify({ a: Array.from({ length: 50 }, (_, i) => i), last: "end" }));
  expect(show(many, ["/0"], 1).rows.map((row) => row.label)).toEqual(["49", "last"]);
  expect(show(many, [], 1).range).toEqual({ start: 0, end: 2, total: 2 });
  const wide = parseStructured("json", JSON.stringify(Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, i]))));
  expect(show(wide, [], 1).rows).toMatchObject([{ label: "k50", text: "50" }]);
  expect(parseStructured("json", "[".repeat(129) + "0" + "]".repeat(129)).kind).toBe("complex");

  const yaml = parseStructured("yaml", "items: &loop\n  - 9007199254740993\n  - *loop\n---\nsecond: [yes, false]\n");
  const yamlRows = show(yaml, ["/0", "/0/0", "/1", "/1/0"]).rows;
  expect(yamlRows).toMatchObject([
    { label: "Document 1" }, { label: "items", count: 2 }, { text: "9007199254740993" }, { type: "alias", text: "*loop" },
    { label: "Document 2" }, { label: "second" }, { text: '"yes"' }, { text: "false" },
  ]);
  const toml = parseStructured("toml", "[server]\nports = [80,443]\ndate = 2026-01-02\nlimit = 9007199254740993");
  expect(show(toml, ["/0", "/0/0"]).rows).toMatchObject([
    { label: "server", count: 3 }, { label: "ports", count: 2 }, { text: "80" }, { text: "443" },
    { label: "date", type: "date/time", text: "2026-01-02" }, { label: "limit", text: "9007199254740993" },
  ]);
  expect(parseStructured("toml", "__proto__.polluted = true").kind).toBe("invalid");
  expect(parseStructured("yaml", "foo: [\n")).toMatchObject({ kind: "invalid", line: 2, column: 1 });
  expect(parseStructured("toml", "[oops\n")).toMatchObject({ kind: "invalid", line: 1 });
  expect(parseStructured("json", "{").kind).toBe("invalid");
});

test("JSONL keeps physical line numbers and bad records on both sides of its page boundary", () => {
  const lines = ['{"ok":1}', 'bad', '{"ok":3}', ...Array(21).fill('true'), 'bad', '', 'oops', '{"last":true}'];
  const model = parseStructured("jsonl", lines.join("\r\n"));
  const first = recordsPage(model, 0).records;
  expect(first.slice(0, 3).map(({ line, value }) => [line, value.kind])).toEqual([[1, "tree"], [2, "invalid"], [3, "tree"]]);
  expect(first.at(-1)).toMatchObject({ line: 25, value: { kind: "invalid" } });
  const last = recordsPage(model, 1).records;
  expect(last).toMatchObject([{ line: 27, value: { kind: "invalid" } }, { line: 28, value: { kind: "tree" } }]);
  expect(treePage(last[1].value, new Set(), 0).rows).toMatchObject([{ label: "last", text: "true" }]);
});

test("HTML emits balanced inert fragments around local image slots", () => {
  const result = htmlBlocks(`<head><title>Hidden</title></head><h1 style="color:red">A &amp; B</h1>
    <script>hidden()</script><svg><text>hidden</text></svg><iframe>hidden</iframe>
    <div><a href="https://example.org">read</a></div><strong>&lt;img&gt;<img src="../images/pic.png?x#y" alt="plot">tail`, "docs/index.htm");
  expect(result.pages).toHaveLength(1);
  const [before, img, after] = result.pages[0];
  expect(before.html).toContain("<h1>A &amp; B</h1>");
  expect(before.html).toContain("read");
  expect(before.html).toContain("<strong>&lt;img&gt;</strong>");
  expect(before.html).not.toMatch(/hidden|href|style|example.org|script/);
  expect(img).toEqual({ src: "images/pic.png", alt: "plot" });
  expect(after.html).toBe("<strong>tail</strong>");
  expect(htmlBlocks('<div>'.repeat(129), "a.html")).toEqual({ kind: "complex" });
});

test("HTML pages by image slots and retains Unicode and formatting across text pages", () => {
  const text = "a".repeat(32767) + "😀tail";
  const paged = htmlBlocks(`<em>${text}</em>`, "index.html").pages;
  expect(paged.map(([b]) => b.html)).toEqual([`<em>${"a".repeat(32767)}</em>`, "<em>😀tail</em>"]);
  expect(htmlBlocks('<img src="i.gif">'.repeat(13), "index.html").pages.map((page) => page.length)).toEqual([12, 1]);
});

test.each(["", "https://host/a.png", "data:image/png,xx", "/a.png", "//host/a.png", "C:/a.png", "a\\b.png", "c%3A/a.png", "%2f/a.png", "../../a.png", "../%2e%2e/a.png", "a%GG.png", "a%00.png", "a.svg"])("HTML refuses image source %j", (src) => {
  expect(htmlImagePath(src, "docs/index.html")).toBeNull();
});

test("HTML copies only contained matching bounded rasters; copies are page-owned", async () => {
  const dir = await mkdtemp(join(tmpdir(), "html-preview-"));
  const root = join(dir, "workspace"), home = join(dir, "home");
  const calls = [];
  const exec = async (cmd, args, opts) => {
    calls.push([cmd, args, opts]);
    const p = Bun.spawn([cmd, ...args], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([p.stdout.text(), p.stderr.text(), p.exited]);
    return { stdout, stderr, code };
  };
  try {
    await mkdir(root);
    const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
    const webp = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAAAfQ//73v/+BiOh/AAA=", "base64");
    const jpeg = Buffer.from("ffd8ffc0000b080003000201011100ffd9", "hex");
    const large = Buffer.from(png);
    large.writeUInt32BE(5001, 16);
    large.writeUInt32BE(3200, 20);
    await Promise.all(Object.entries({ "ok.png": png, "ok.gif": gif, "ok.webp": webp, "ok.jpeg": jpeg, "other.png": gif,
      "fake.png": "<svg/>", "pixels.png": large, "bytes.png": png }).map(([p, bytes]) => writeFile(join(root, p), bytes)));
    await truncate(join(root, "bytes.png"), 20 * 1048576 + 1);
    await writeFile(join(dir, "outside.png"), png);
    await symlink(join(dir, "outside.png"), join(root, "link.png"));
    await symlink(dir, join(root, "subdir"));
    const files = ["ok.png", "ok.png", "ok.gif", "ok.webp", "ok.jpeg", "missing.png", "fake.png", "other.png", "pixels.png", "bytes.png", "link.png", "subdir/outside.png"];
    const opts = { root, on: null, appHome: () => home, exec, platform: "linux", wsl: false };
    const job = prepareHtmlImages(files.map((src) => ({ src })), opts);
    const result = await job.result;
    expect([...result.keys()]).toEqual(["ok.png", "ok.gif", "ok.webp", "ok.jpeg"]);
    expect(result.get("ok.webp")).toMatchObject({ width: 1, height: 1 });
    expect(result.get("ok.jpeg")).toMatchObject({ width: 2, height: 3 });
    expect(await readFile(join(home, result.get("ok.png").src))).toEqual(png);
    const helpers = calls.filter(([cmd]) => cmd === "python3");
    expect(helpers).toHaveLength(1);
    expect(helpers[0][1][0]).toBe("-I");
    expect(helpers[0][2]).toEqual({ timeout: 5000 });
    expect((await prepareHtmlImages([{ src: "ok.png" }], { ...opts, on: "remote" }).result).size).toBe(0);
    const other = join(home, PICTURES_FOLDER, "standalone.png");
    await writeFile(other, png);
    await dropImageCopies(exec, job.copies, opts);
    expect(await readdir(join(home, PICTURES_FOLDER))).toEqual(["standalone.png"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
