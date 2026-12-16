// The export's pure part: PathBuilder calls -> SVG path data, colours, and the SVG document.
import { expect, test } from "bun:test";
import { pathData, splitColor, toSvg, boxOf, groundPaths, pngSize, pickScope, saveExport } from "./export.js";

test("pathData: records the PathBuilder calls a piece emits, as SVG path data", () => {
  const d = pathData((b) => b.move_to(0, 0).line_to(10, 0).cubic_bezier_to(20, 20, 12, 2, 18, 8).curve_to(30, 0, 25, 5).close());
  expect(d).toBe("M0 0 L10 0 C12 2 18 8 20 20 Q25 5 30 0 Z");
  expect(pathData((b) => b.move_to(1.23456, 2))).toBe("M1.23 2");
});

test("splitColor: #rrggbbaa into a colour and an opacity SVG viewers all read", () => {
  expect(splitColor("#1e1e1e")).toEqual({ color: "#1e1e1e", opacity: 1 });
  expect(splitColor("#1e1e1e80")).toEqual({ color: "#1e1e1e", opacity: 0.502 });
});

const rect = { bounds: [10, 20, 110, 70], images: [], texts: [],
  pieces: [{ fill: false, width: 2, color: "#1971c2", dash: [8, 10], emit: (b) => b.move_to(10, 20).line_to(110, 20).close() },
    { fill: true, width: 0, color: "#a5d8ff80", dash: null, emit: (b) => b.move_to(10, 20).line_to(110, 70).close() }] };
const label = { bounds: [0, 100, 80, 125], pieces: [], images: [],
  texts: [{ x: 0, y: 100, w: 80, h: 25, lines: ["a <b> & c"], fontSize: 20, lineHeight: 1.25, font: "Excalifont", color: "#1e1e1e", align: "center" }] };

test("toSvg: the drawing's bounds plus padding; strokes and fills as the canvas draws them", () => {
  const { svg, width, height } = toSvg([rect], { background: "#ffffff", pad: 10 });
  expect([width, height]).toEqual([120, 70]);
  expect(svg).toContain('viewBox="0 10 120 70"');
  expect(svg).toContain('<rect x="0" y="10" width="120" height="70" fill="#ffffff"/>');
  expect(svg).toContain('<path d="M10 20 L110 20 Z" fill="none" stroke="#1971c2" stroke-width="2" stroke-dasharray="8 10"');
  expect(svg).toContain('<path d="M10 20 L110 70 Z" fill="#a5d8ff" fill-opacity="0.502"/>');
});

test("toSvg: opened on its own, the SVG fits the window and zooms; the square one qlmanage renders has no script", () => {
  const { svg } = toSvg([rect], { background: "#ffffff", pad: 10 });
  expect(svg).toContain('width="120" height="70">'); // its natural size, wherever scripts don't run
  expect(svg).toMatch(/<script><!\[CDATA\[[\s\S]*\]\]><\/script><\/svg>$/);
  new Function(svg.match(/CDATA\[([\s\S]*)\]\]>/)[1]); // parses as JavaScript
  expect(toSvg([rect], { background: "#ffffff", square: true }).svg).not.toContain("<script>");
});

test("toSvg: text per line, escaped, centred in its line box; the font embedded only when given and used", () => {
  const { svg } = toSvg([label], { background: "#ffffff", pad: 0, font: "QUJD" });
  expect(svg).toContain('<text x="40" y="112.5" font-family="Excalifont" font-size="20" fill="#1e1e1e" text-anchor="middle" dominant-baseline="central" xml:space="preserve">a &lt;b&gt; &amp; c</text>');
  expect(svg).toContain("url(data:font/ttf;base64,QUJD)");
  expect(toSvg([rect], { background: "#ffffff", pad: 0, font: "QUJD" }).svg).not.toContain("@font-face");
});

test("toSvg square: the drawing centred in a square (for qlmanage's square PNG, cropped back after)", () => {
  const { svg, width, height, side } = toSvg([rect], { background: "#ffffff", pad: 0, square: true });
  expect([width, height, side]).toEqual([100, 50, 100]);
  expect(svg).toContain('viewBox="10 -5 100 100"');
});

test("boxOf: the drawing's bounds plus padding, the area the backdrop and grain cover", () => {
  expect(boxOf([rect, label], 10)).toEqual({ x0: -10, y0: 10, width: 130, height: 125 });
});

test("groundPaths: backdrop layers (dots as polys, grid lines as segs) as paths in the canvas's dot ink at its strength", () => {
  const layers = [{ alpha: 1, polys: [[[0, 0], [2, 0], [2, 2]]], off: [5, 5] }, { alpha: 0.45, stroke: 1, segs: [[0, 0, 0, 10]] }, { alpha: 0.001, polys: [[[0, 0], [1, 1], [0, 1]]] }];
  expect(groundPaths(layers, "#ffffff", 0.5)).toEqual([
    { d: "M5 5 L7 5 L7 7 Z", fill: true, width: 0, color: "#ffffff80" },
    { d: "M0 0 L0 10", fill: false, width: 1, color: "#ffffff39" },
  ]); // the third rounds to nothing: left out
});

test("toSvg: the canvas's background, grain and backdrop under the drawing", () => {
  const { svg } = toSvg([rect], { background: "#000000", pad: 0, grain: { data: "R1JO", opacity: 0.1 },
    ground: [{ d: "M0 0 L1 1", fill: false, width: 1, color: "#ffffff40" }] });
  expect(svg).toContain('<rect x="10" y="20" width="100" height="50" fill="#000000"/>');
  expect(svg).toContain('<pattern id="grain" width="256" height="256" patternUnits="userSpaceOnUse"><image href="data:image/png;base64,R1JO" width="256" height="256"/></pattern>');
  expect(svg).toContain('<rect x="10" y="20" width="100" height="50" fill="url(#grain)" opacity="0.1"/>');
  expect(svg).toContain('<g transform="translate(10 20)"><path d="M0 0 L1 1" fill="none" stroke="#ffffff" stroke-width="1" stroke-opacity="0.251"');
  expect(svg.indexOf("url(#grain)")).toBeLessThan(svg.indexOf("M10 20 L110 20"));
});

test("groundPaths: an ink that isn't a colour draws nothing (never a broken colour)", () => {
  expect(groundPaths([{ alpha: 1, polys: [[[0, 0], [1, 0], [1, 1]]] }], undefined, 0.5)).toEqual([]);
  expect(groundPaths([{ alpha: 1, polys: [[[0, 0], [1, 0], [1, 1]]] }], "red", 0.5)).toEqual([]);
});

test("pngSize: 2× the drawn size, the longest side capped at 4096", () => {
  expect(pngSize(10, 5)).toEqual({ width: 20, height: 10, scale: 2 });
  const big = pngSize(2502, 10730);
  expect(big.height).toBe(4096);
  expect(big.width).toBe(955);
  expect(big.scale).toBeCloseTo(4096 / 10730, 5);
});

test("pickScope: the selection (its labels already added: withBoundText), in drawing order; no selection is the whole drawing", () => {
  const els = [{ id: "box" }, { id: "label" }, { id: "other" }];
  expect(pickScope(els, new Set(["label", "box"])).map((e) => e.id)).toEqual(["box", "label"]);
  expect(pickScope(els, new Set())).toBe(els);
  expect(pickScope(els, null)).toBe(els);
});

const fakeHerdr = (osa = { code: 0, stdout: "", stderr: "" }) => {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "test") return { code: args[1].includes("/Downloads/") ? 1 : 0, stdout: "", stderr: "" };
    if (cmd === "osascript") return osa;
    return { code: 0, stdout: "", stderr: "" };
  };
  return { calls, herdr: { exec, appHome: () => "/app", home: () => "/home", writeTextFile: async () => {} } };
};
const ITEM = [{ bounds: [0, 0, 100, 50], pieces: [], texts: [], images: [] }];

test("saveExport copy: the PNG goes to the clipboard, nothing to Downloads", async () => {
  const { calls, herdr } = fakeHerdr();
  expect(await saveExport("png", ITEM, { name: "d", background: "#ffffff" }, herdr, { copy: true })).toBe("clipboard");
  const osa = calls.find((c) => c[0] === "osascript");
  expect(osa.join(" ")).toContain("«class PNGf»");
  expect(calls.some((c) => c.join(" ").includes("/home/Downloads"))).toBe(false);
});

test("saveExport copy: osascript's reason when it can't", async () => {
  const { herdr } = fakeHerdr({ code: 1, stdout: "", stderr: "execution error\nNot authorised" });
  await expect(saveExport("png", ITEM, { name: "d", background: "#ffffff" }, herdr, { copy: true })).rejects.toThrow("Not authorised");
});

test("saveExport save: still to Downloads", async () => {
  const { calls, herdr } = fakeHerdr();
  expect(await saveExport("png", ITEM, { name: "d", background: "#ffffff" }, herdr)).toBe("/home/Downloads/d.png");
  expect(calls.some((c) => c[0] === "osascript")).toBe(false);
});

test("saveExport save: makes ~/Downloads when it's missing, so the file lands inside it", async () => {
  const { mkdtempSync, existsSync, statSync } = await import("node:fs");
  const home = mkdtempSync(`${require("node:os").tmpdir()}/export-home-`);
  const exec = async (cmd, args) => { const p = Bun.spawnSync([cmd, ...args]); return { code: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() }; };
  const herdr = { exec, appHome: () => home, home: () => home, writeTextFile: (path, text) => Bun.write(path, text) };
  expect(await saveExport("svg", ITEM, { name: "d", background: "#ffffff" }, herdr)).toBe(`${home}/Downloads/d.svg`);
  expect(statSync(`${home}/Downloads`).isDirectory()).toBe(true);
  expect(existsSync(`${home}/Downloads/d.svg`)).toBe(true);
});

test("pngSize: a smaller cap for the drawings window's preview", () => {
  expect(pngSize(1000, 500, 640)).toEqual({ width: 640, height: 320, scale: 0.64 });
  expect(pngSize(100, 50, 640)).toEqual({ width: 200, height: 100, scale: 2 }); // small drawings still 2×
});

test("saveExport to: the PNG goes to that path at that cap, not to Downloads", async () => {
  const { calls, herdr } = fakeHerdr();
  const out = "/app/data/excalidraw/.previews/d-1-2.png";
  expect(await saveExport("png", ITEM, { name: "d", background: "#ffffff" }, herdr, { to: out, maxPx: 64 })).toBe(out);
  const sips = calls.find((c) => c[0] === "sips");
  expect(sips.slice(-2)).toEqual(["--out", out]);
  expect(calls.some((c) => c.join(" ").includes("/home/Downloads"))).toBe(false);
});

test("saveExport svg on Windows+WSL: converts paths to /mnt and uses GNU base64 without -i", async () => {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "test") return { code: 1, stdout: "", stderr: "" };
    if (cmd === "base64") return { code: 0, stdout: "QUJD\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const herdr = { exec, appHome: () => "C:\\Users\\Me\\.config\\herdr-app", home: () => "C:\\Users\\Me", writeTextFile: async () => {}, platform: "windows", wsl: "Ubuntu" };
  const out = await saveExport("svg", [label], { name: "d", background: "#ffffff" }, herdr);
  expect(out).toBe("C:\\Users\\Me/Downloads/d.svg");
  expect(calls.find((c) => c[0] === "base64")).toEqual(["base64", "/mnt/c/Users/Me/.config/herdr-app/mods/excalidraw/fonts/Excalifont-Regular.ttf"]);
  expect(calls.find((c) => c[0] === "cp")[2]).toBe("/mnt/c/Users/Me/Downloads/d.svg");
});

test("saveExport svg on Native Windows: uses PowerShell and rejects PNG export cleanly", async () => {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "powershell" && args[2].includes("Test-Path")) return { code: 1, stdout: "", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const herdr = { exec, appHome: () => "C:\\Users\\Me\\.config\\herdr-app", home: () => "C:\\Users\\Me", writeTextFile: async () => {}, platform: "windows", wsl: false };
  const out = await saveExport("svg", ITEM, { name: "d", background: "#ffffff" }, herdr);
  expect(out).toBe("C:\\Users\\Me/Downloads/d.svg");
  expect(calls.every((c) => c[0] === "powershell")).toBe(true);
  await expect(saveExport("png", ITEM, { name: "d", background: "#ffffff" }, herdr)).rejects.toThrow("PNG export is only supported on macOS");
});
