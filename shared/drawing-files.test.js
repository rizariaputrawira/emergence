import { test, expect } from "bun:test";
import { listed, shapesIn, LIST, atVersion, listDrawings, statSum, listNames } from "./drawing-files.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("listed: stat's lines -> each drawing's name, size, sum (size:mtime, as index.json keeps it) and time; names with spaces kept", () => {
  expect(listed("120 1700000000 a b.excalidraw\njunk\n\n9 5 c.excalidraw\n")).toEqual([
    { name: "a b.excalidraw", size: 120, sum: "120:1700000000", modified: 1700000000000 }, { name: "c.excalidraw", size: 9, sum: "9:5", modified: 5000 }]);
});

test("shapesIn: shapes, not deleted ones or the words inside a shape", () => {
  expect(shapesIn([{ type: "rectangle" }, { type: "text", containerId: "r" }, { type: "text" }, { type: "ellipse", isDeleted: true }, null])).toBe(2);
});

// macOS only, like Herdr: LIST is BSD stat (-f is a format there, a file system's status on Linux CI).
test.skipIf(process.platform !== "darwin")("LIST: exits 0 with nothing for an empty folder (no drawings), 1 for a missing one, and lists only drawings", () => {
  const dir = mkdtempSync(join(tmpdir(), "drawings-"));
  const run = (d) => Bun.spawnSync(["sh", "-c", LIST, "sh", d]);
  const empty = run(dir);
  expect([empty.exitCode, empty.stdout.toString()]).toEqual([0, ""]);
  expect(run(join(dir, "missing")).exitCode).toBe(1);
  writeFileSync(join(dir, "a b.excalidraw"), "12345");
  writeFileSync(join(dir, "notes.txt"), "x");
  const one = run(dir);
  expect([one.exitCode, listed(one.stdout.toString()).map((f) => [f.name, f.size])]).toEqual([0, [["a b.excalidraw", 5]]]);
});

test.skipIf(process.platform !== "darwin")("atVersion: true only while the file is still that size:mtime (a picture is drawn for the version asked, never a newer one under its name)", async () => {
  const { mkdtempSync, writeFileSync, statSync } = await import("node:fs");
  const d = mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/at-version-`), f = `${d}/a.excalidraw`;
  writeFileSync(f, "{}");
  const st = statSync(f), sum = `${st.size}:${Math.floor(st.mtimeMs / 1000)}`;
  const exec = async (cmd, args) => { const p = Bun.spawnSync([cmd, ...args]); return { code: p.exitCode, stdout: p.stdout.toString() }; };
  expect([await atVersion(exec, f, sum), await atVersion(exec, f, "1:2"), await atVersion(exec, `${d}/gone.excalidraw`, sum)]).toEqual([true, false, false]);
});

test("listDrawings, statSum, atVersion, listNames across Native Windows, Windows+WSL, and POSIX", async () => {
  // Native Windows
  const winCalls = [];
  const winExec = async (cmd, args) => {
    winCalls.push([cmd, ...args]);
    if (cmd === "powershell" && args[2].includes("Get-ChildItem") && args[2].includes("*.excalidraw")) {
      return { code: 0, stdout: "42 1700000000 a b.excalidraw\r\n" };
    }
    if (cmd === "powershell" && args[2].includes("Get-Item")) {
      return { code: 0, stdout: "42:1700000000\r\n" };
    }
    if (cmd === "powershell" && args[2].includes("Get-ChildItem") && args[2].includes("-Name")) {
      return { code: 0, stdout: "a.png\r\nb.png\r\n" };
    }
    return { code: 1, stdout: "" };
  };
  const winOpts = { platform: "windows", wsl: false };
  expect(await listDrawings(winExec, "/mnt/c/Users/Me/.config/herdr-app/data/excalidraw", winOpts)).toEqual([
    { name: "a b.excalidraw", size: 42, sum: "42:1700000000", modified: 1700000000000 },
  ]);
  expect(winCalls[0][0]).toBe("powershell");
  expect(winCalls[0][3]).toContain("C:\\Users\\Me\\.config\\herdr-app\\data\\excalidraw");
  expect(await statSum(winExec, "C:\\Users\\Me\\a.excalidraw", winOpts)).toBe("42:1700000000");
  expect(await atVersion(winExec, "C:\\Users\\Me\\a.excalidraw", "42:1700000000", winOpts)).toBe(true);
  expect(await listNames(winExec, "C:\\Users\\Me\\.previews", winOpts)).toEqual(["a.png", "b.png"]);

  // Windows + WSL
  const wslCalls = [];
  const wslExec = async (cmd, args) => {
    wslCalls.push([cmd, ...args]);
    if (cmd === "sh") return { code: 0, stdout: "10 20 x.excalidraw\n" };
    if (cmd === "stat") return { code: 0, stdout: "10:20\n" };
    if (cmd === "ls") return { code: 0, stdout: "x-10-20.png\n" };
    return { code: 1, stdout: "" };
  };
  const wslOpts = { platform: "windows", wsl: "Ubuntu" };
  expect(await listDrawings(wslExec, "C:\\Users\\Me\\.config\\herdr-app\\data\\excalidraw", wslOpts)).toEqual([
    { name: "x.excalidraw", size: 10, sum: "10:20", modified: 20000 },
  ]);
  expect(wslCalls[0]).toEqual(["sh", "-c", LIST, "sh", "/mnt/c/Users/Me/.config/herdr-app/data/excalidraw"]);
  expect(await statSum(wslExec, "C:\\Users\\Me\\x.excalidraw", wslOpts)).toBe("10:20");
  expect(wslCalls[1]).toEqual(["stat", "-c", "%s:%Y", "/mnt/c/Users/Me/x.excalidraw"]);
  expect(await listNames(wslExec, "C:\\Users\\Me\\.previews", wslOpts)).toEqual(["x-10-20.png"]);
  expect(wslCalls[2]).toEqual(["ls", "-1", "/mnt/c/Users/Me/.previews"]);

  // POSIX / macOS
  const macCalls = [];
  const macExec = async (cmd, args) => {
    macCalls.push([cmd, ...args]);
    if (cmd === "stat" && args[0] === "-f") return { code: 0, stdout: "5:9\n" };
    return { code: 1, stdout: "" };
  };
  expect(await statSum(macExec, "/Users/me/a.excalidraw", { platform: "macos" })).toBe("5:9");
  expect(macCalls[0]).toEqual(["stat", "-f", "%z:%m", "/Users/me/a.excalidraw"]);
});
