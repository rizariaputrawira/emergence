// A picture a sub-agent touched, in its details' Files tab (file-image.js): what counts as one, its size, the copy Herdr
// can draw, and what the bar says.
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { imageKind, svgSize, sipsSize, fitImage, pictureSize, copyName, imageFacts, readImage, dropPictures, measureImage, tooBig, IMAGE_MAX, SVG_MAX, PIXELS_MAX } from "./file-image.js";

test("imageKind: PNG, JPEG, GIF, WebP and SVG by extension, any case; everything else isn't one", () => {
  expect(["a.png", "b.JPG", "c.jpeg", "d.gif", "e.webp", "f.svg"].map(imageKind)).toEqual(["png", "jpeg", "jpeg", "gif", "webp", "svg"]);
  expect(["a.pdf", "png", "a.png.txt", "a.svgz", ""].map(imageKind)).toEqual([null, null, null, null, null]);
});

test("svgSize: width and height, else the viewBox, else a browser's 300 × 150; not an SVG, null", () => {
  expect(svgSize('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="120" height="80px">')).toEqual({ width: 120, height: 80 });
  expect(svgSize("<svg viewBox='0 0 640 480' width='100%'>")).toEqual({ width: 640, height: 480 });
  expect(svgSize('<svg viewBox="0,0,24,24">')).toEqual({ width: 24, height: 24 });
  expect(svgSize("<svg xmlns='http://www.w3.org/2000/svg'><circle r='4'/></svg>")).toEqual({ width: 300, height: 150 });
  expect(svgSize("<!-- <svg width='9' height='9'> --><html>")).toBe(null);
  expect(svgSize("hello")).toBe(null);
});

test("sipsSize: its pixel width and height; anything else, null", () => {
  expect(sipsSize("/x/a.png\n  pixelWidth: 1280\n  pixelHeight: 720\n")).toEqual({ width: 1280, height: 720 });
  expect(sipsSize("/x/a.png\n  pixelWidth: <nil>\n")).toBe(null);
  expect(sipsSize("")).toBe(null);
});

test("fitImage: never larger than it is, and inside the box, keeping its shape", () => {
  expect(fitImage(4, 4, 600, 400)).toEqual({ width: 4, height: 4 });
  expect(fitImage(1200, 600, 600, 400)).toEqual({ width: 600, height: 300 });
  expect(fitImage(600, 1200, 600, 400)).toEqual({ width: 200, height: 400 });
  expect(fitImage(10000, 1, 600, 400)).toEqual({ width: 600, height: 1 }); // a sliver stays visible
});

test("copyName: one name per file and version, so a changed picture is never an old one Herdr kept", () => {
  const a = copyName("/r/a.png", 100, 5, "png");
  expect(a).toMatch(/^[0-9a-z]+\.png$/);
  expect(copyName("/r/a.png", 100, 5, "png")).toBe(a);
  expect(new Set([a, copyName("/r/a.png", 101, 5, "png"), copyName("/r/a.png", 100, 6, "png"), copyName("/r/b.png", 100, 5, "png")]).size).toBe(4);
});

test("imageFacts: format, pixels and bytes", () => {
  expect(imageFacts({ kind: "png", width: 1280, height: 720, bytes: 219_000 })).toBe("PNG · 1280 × 720 · 213 KB");
  expect(imageFacts({ kind: "svg", width: 24, height: 24, bytes: 300 })).toBe("SVG · 24 × 24 · 300 B");
  expect(imageFacts({ kind: "jpeg", bytes: 30 * 1048576 })).toBe("JPEG · 30.0 MB");
});

const DIR = "data/agent-graph/pictures"; // each mod's own folder in Herdr's home

// readImage with stand-in programs: calls is every command it ran.
function programs(answers) {
  const calls = [];
  const exec = async (cmd, args) => { calls.push([cmd, ...args]); return answers[cmd]?.(args) ?? { code: 0, stdout: "" }; };
  return { calls, exec };
}

test("readImage: a picture is checked, measured and copied where Herdr can draw it", async () => {
  const { calls, exec } = programs({ stat: () => ({ code: 0, stdout: "Regular File|78|1765000000\n" }),
    sips: () => ({ code: 0, stdout: "/r/dot.png\n  pixelWidth: 4\n  pixelHeight: 4\n" }) });
  const got = await readImage("/r/dot.png", exec, "/app", DIR);
  const name = copyName("/r/dot.png", 1765000000, 78, "png");
  expect(got).toEqual({ image: { kind: "png", width: 4, height: 4, bytes: 78, src: `data/agent-graph/pictures/${name}`, copy: `/app/data/agent-graph/pictures/${name}` } });
  expect(calls.map((c) => c[0])).toEqual(["stat", "sips", "mkdir", "cp"]);
  expect(calls[1]).toEqual(["sips", "-g", "pixelWidth", "-g", "pixelHeight", "/r/dot.png"]); // macOS sips takes no "--"
  expect(calls.at(-1)).toEqual(["cp", "--", "/r/dot.png", `/app/data/agent-graph/pictures/${name}`]);
});

test("readImage: an SVG is measured from its own text", async () => {
  const { exec } = programs({ stat: () => ({ code: 0, stdout: "Regular File|90|1\n" }), head: () => ({ code: 0, stdout: "<svg width='50' height='20'>" }) });
  expect((await readImage("/r/c.svg", exec, "/app", DIR)).image).toMatchObject({ kind: "svg", width: 50, height: 20 });
});

test("readImage: not a regular file, too big, unreadable or uncopyable says so and copies nothing", async () => {
  const cases = [
    [{ stat: () => ({ code: 0, stdout: "Fifo File|0|1\n" }) }, "Not a regular file."],
    [{ stat: () => ({ code: 1, stdout: "", stderr: "stat: /r/x.png: No such file or directory" }) }, "Couldn't read it: No such file or directory"],
    [{ stat: () => ({ code: 0, stdout: `Regular File|${IMAGE_MAX + 1}|1\n` }) }, "Too big to show here."],
    [{ stat: () => ({ code: 0, stdout: "Regular File|9|1\n" }), sips: () => ({ code: 13, stdout: "Error: not an image" }) }, "Can't read this picture."],
    [{ stat: () => ({ code: 0, stdout: "Regular File|9|1\n" }), sips: () => ({ code: 0, stdout: "pixelWidth: 2\npixelHeight: 2\n" }), cp: () => ({ code: 1, stderr: "cp: denied" }) }, "Couldn't copy it to show: cp: denied"],
  ];
  for (const [answers, error] of cases) {
    const { calls, exec } = programs(answers);
    const got = await readImage("/r/x.png", exec, "/app", DIR);
    expect(got.error).toBe(error);
    if (error !== cases.at(-1)[1]) expect(calls.some((c) => c[0] === "cp")).toBe(false);
  }
});

test("readImage: only an absolute path, so a file's name is never read as a program's option", async () => {
  for (const bad of ["-g.png", "dot.png", "./dot.png"]) {
    const { calls, exec } = programs({});
    expect(await readImage(bad, exec, "/app", DIR)).toEqual({ error: "Not a file's full path." });
    expect(calls).toEqual([]);
  }
});

test("readImage: its folder must be a folder of Herdr's data, named plainly", async () => {
  for (const bad of ["../x", "/abs", "data/../../x", "", null, "data/a b"]) {
    const { calls, exec } = programs({});
    expect(await readImage("/r/dot.png", exec, "/app", bad)).toEqual({ error: "No folder to show pictures from." });
    expect(calls).toEqual([]);
  }
});

test("dropPictures: deletes only the copies it is given, in one rm", async () => {
  const { calls, exec } = programs({});
  await dropPictures(exec, []);
  await dropPictures(exec, ["/app/data/skills/pictures/a.png", "/app/data/skills/pictures/b.svg"]);
  expect(calls).toEqual([["rm", "-f", "--", "/app/data/skills/pictures/a.png", "/app/data/skills/pictures/b.svg"]]);
});

test("readImage: not a picture's name, null (the text view reads it)", async () => {
  expect(await readImage("/r/a.py", async () => { throw new Error("ran"); }, "/app", DIR)).toBe(null);
});

// The real programs on a real picture: stand-ins can't say what macOS's own sips, stat, head and cp accept.
test.skipIf(process.platform !== "darwin")("readImage: macOS's own programs read a real PNG and SVG", async () => {
  const dir = mkdtempSync(`${tmpdir()}/file-image-`), app = `${dir}/app`;
  const exec = async (cmd, args) => { const r = Bun.spawnSync([cmd, ...args]); return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }; };
  try {
    writeFileSync(`${dir}/dot.png`, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR4nGP4z8DwnwFBMKBzAOW+C/X0cRGrAAAAAElFTkSuQmCC", "base64"));
    writeFileSync(`${dir}/c.svg`, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"></svg>');
    const png = await readImage(`${dir}/dot.png`, exec, app, DIR), svg = await readImage(`${dir}/c.svg`, exec, app, DIR);
    expect(png.image).toMatchObject({ kind: "png", width: 2, height: 3 });
    expect(svg.image).toMatchObject({ kind: "svg", width: 40, height: 30 });
    expect(existsSync(png.image.copy)).toBe(true);
    await dropPictures(exec, [png.image.copy, svg.image.copy]);
    expect(existsSync(png.image.copy)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("pictureSize: a raster picture is never enlarged; an SVG, a vector, grows to fit, up to 8 times", () => {
  expect(pictureSize({ kind: "png", width: 100, height: 100 }, 800, 600)).toEqual({ width: 100, height: 100 });
  expect(pictureSize({ kind: "png", width: 2000, height: 1000 }, 800, 600)).toEqual({ width: 800, height: 400 });
  expect(pictureSize({ kind: "svg", width: 20, height: 20 }, 800, 600)).toEqual({ width: 160, height: 160 });
  expect(pictureSize({ kind: "svg", width: 20, height: 20 }, 100, 90)).toEqual({ width: 90, height: 90 });
  expect(pictureSize({ kind: "svg", width: 300, height: 150 }, 800, 600)).toEqual({ width: 800, height: 400 });
});

// A picture small on disk can be huge in pixels: Herdr would decode every one (40000 × 40000 is 6.4 GB). Nor is a big
// SVG drawn: its text is parsed whole.
test("readImage: too many pixels, or an SVG past SVG_MAX, says so and copies nothing", async () => {
  const huge = programs({ stat: () => ({ code: 0, stdout: "Regular File|4700000|1\n" }), sips: () => ({ code: 0, stdout: "pixelWidth: 40000\npixelHeight: 40000\n" }) });
  expect(await readImage("/r/bomb.png", huge.exec, "/app", DIR)).toEqual({ error: "Too big to show here.", image: { kind: "png", width: 40000, height: 40000, bytes: 4700000 } });
  expect(huge.calls.some((c) => c[0] === "cp")).toBe(false);
  const wide = programs({ stat: () => ({ code: 0, stdout: "Regular File|90|1\n" }), head: () => ({ code: 0, stdout: "<svg width='100000' height='100000'>" }) });
  expect((await readImage("/r/w.svg", wide.exec, "/app", DIR)).error).toBe("Too big to show here.");
  const big = programs({ stat: () => ({ code: 0, stdout: `Regular File|${SVG_MAX + 1}|1\n` }) });
  expect((await readImage("/r/b.svg", big.exec, "/app", DIR)).error).toBe("Too big to show here.");
  expect(big.calls.map((c) => c[0])).toEqual(["stat"]);
  const ok = programs({ stat: () => ({ code: 0, stdout: "Regular File|9|1\n" }), sips: () => ({ code: 0, stdout: `pixelWidth: ${PIXELS_MAX / 1000}\npixelHeight: 1000\n` }) });
  expect((await readImage("/r/ok.png", ok.exec, "/app", DIR)).image.copy).toBeTruthy(); // up to PIXELS_MAX is fine
});

test("measureImage: a raster picture by sips, an SVG by its own tag; null if neither can tell", async () => {
  const { calls, exec } = programs({ sips: () => ({ code: 0, stdout: "  pixelWidth: 7\n  pixelHeight: 5\n" }), head: () => ({ code: 0, stdout: '<svg width="9" height="4">' }) });
  expect(await measureImage("/r/a.webp", "webp", exec)).toEqual({ width: 7, height: 5 });
  expect(await measureImage("/r/b.svg", "svg", exec)).toEqual({ width: 9, height: 4 });
  expect(calls).toEqual([["sips", "-g", "pixelWidth", "-g", "pixelHeight", "/r/a.webp"], ["head", "-c", "65536", "--", "/r/b.svg"]]);
  expect(await measureImage("/r/c.png", "png", async () => ({ code: 1, stdout: "" }))).toBe(null);
});

test("tooBig: past IMAGE_MAX bytes (SVG_MAX for an SVG), or once measured, past PIXELS_MAX pixels", () => {
  expect([tooBig("png", IMAGE_MAX), tooBig("png", IMAGE_MAX + 1), tooBig("svg", SVG_MAX + 1)]).toEqual([false, true, true]);
  expect([tooBig("png", 9, { width: 10000, height: 5000 }), tooBig("png", 9, { width: 10001, height: 5000 })]).toEqual([false, true]);
});

test("readImage: falls back to GNU stat -c and python3 when macOS stat -f / sips fail", async () => {
  const { calls, exec } = programs({
    stat: (args) => (args[0] === "-f" ? { code: 1, stderr: "invalid option" } : { code: 0, stdout: "regular file|120|1765000000\n" }),
    sips: () => ({ code: 1, stderr: "not found" }),
    python3: () => ({ code: 0, stdout: "pixelWidth: 32\npixelHeight: 16\n" }),
  });
  const got = await readImage("/r/linux.png", exec, "/app", DIR);
  expect(got.image).toMatchObject({ kind: "png", width: 32, height: 16, bytes: 120 });
  expect(calls.some((c) => c[0] === "python3")).toBe(true);
});
