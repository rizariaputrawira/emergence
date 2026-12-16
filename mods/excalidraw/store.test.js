import { test, expect, beforeEach, afterEach } from "bun:test";
import { stand } from "../stand-ins.js";

let plat, sett, appDir, homeDir, execMock, files, origFsOps;
const store = await import("./store.js");

beforeEach(() => {
  plat = "linux";
  sett = {};
  appDir = "/home/me/.config/herdr-app";
  homeDir = "/home/me";
  files = new Map();
  execMock = async () => ({ code: 0, stdout: "", stderr: "" });
  origFsOps ??= { ...store.fsOps };
  store.fsOps.mkdir = async () => {};
  store.fsOps.writeFile = async (p, text) => { files.set(p, text); };
  store.fsOps.unlink = async (p) => { files.delete(p); };
  store.fsOps.readdir = async () => [];
  stand.herdr = {
    window: () => (plat ? { platform: plat } : null),
    settings: () => sett,
    appHome: () => appDir,
    home: () => homeDir,
    exec: (...args) => execMock(...args),
    pickFolder: async () => null,
    readTextFile: async (p) => files.get(p) ?? null,
    writeTextFile: async (p, text) => { files.set(p, text); return null; },
  };
});

afterEach(() => {
  if (origFsOps) Object.assign(store.fsOps, origFsOps);
});

test("toHerdrFilePath: keeps appHome paths on host, converts external paths for WSL and Native Windows", () => {
  plat = "windows";
  sett = { wsl: "Ubuntu" };
  appDir = "C:\\Users\\Me\\.config\\herdr-app";
  expect(store.toHerdrFilePath("/mnt/c/Users/Me/.config/herdr-app/data/excalidraw/a.excalidraw"))
    .toBe("C:\\Users\\Me\\.config\\herdr-app/data/excalidraw/a.excalidraw");
  expect(store.toHerdrFilePath("C:\\Users\\Me\\Documents\\a.excalidraw"))
    .toBe("/mnt/c/Users/Me/Documents/a.excalidraw");
  expect(store.toHerdrFilePath("\\\\wsl.localhost\\Ubuntu\\home\\me\\a.excalidraw"))
    .toBe("/home/me/a.excalidraw");

  sett = {};
  expect(store.toHerdrFilePath("/mnt/d/work/a.excalidraw")).toBe("D:\\work\\a.excalidraw");
  expect(store.toHerdrFilePath("C:\\Users\\Me\\.config\\herdr-app/data/excalidraw/a.excalidraw"))
    .toBe("C:\\Users\\Me\\.config\\herdr-app\\data\\excalidraw\\a.excalidraw");

  plat = "macos";
  appDir = "/Users/me/.config/herdr-app";
  expect(store.toHerdrFilePath("/Users/me/a.excalidraw")).toBe("/Users/me/a.excalidraw");
});

test("listFolderDrawings, readDrawingText, fileExists, moveFile: Windows+WSL vs Native Windows", async () => {
  // Windows + WSL
  plat = "windows";
  sett = { wsl: "Ubuntu" };
  appDir = "C:\\Users\\Me\\.config\\herdr-app";
  const wslCalls = [];
  execMock = async (cmd, args) => {
    wslCalls.push([cmd, ...args]);
    if (cmd === "sh" && args[1].includes("for f in *")) return { code: 0, stdout: "b.excalidraw\n.hidden.excalidraw\na.excalidraw\nnote.txt\n" };
    if (cmd === "sh" && args[1].includes("cat \"$1\"")) return { code: 0, stdout: "{\"type\":\"excalidraw\",\"elements\":[]}" };
    if (cmd === "test") return { code: 0, stdout: "" };
    return { code: 0, stdout: "" };
  };
  expect(await store.listFolderDrawings("C:\\Users\\Me\\drawings")).toEqual(["a.excalidraw", "b.excalidraw"]);
  expect(wslCalls[0]).toEqual(["sh", "-c", expect.any(String), "sh", "/mnt/c/Users/Me/drawings"]);
  expect(await store.readDrawingText("C:\\Users\\Me\\drawings\\a.excalidraw")).toBe("{\"type\":\"excalidraw\",\"elements\":[]}");
  expect(wslCalls[1][4]).toBe("/mnt/c/Users/Me/drawings/a.excalidraw");
  expect(await store.fileExists("C:\\Users\\Me\\drawings\\a.excalidraw")).toBe(true);
  await store.moveFile("C:\\Users\\Me\\a.excalidraw", "C:\\Users\\Me\\b.excalidraw");
  expect(wslCalls[3]).toEqual(["mv", "-f", "--", "/mnt/c/Users/Me/a.excalidraw", "/mnt/c/Users/Me/b.excalidraw"]);

  // Native Windows
  sett = {};
  const winCalls = [];
  execMock = async (cmd, args) => {
    winCalls.push([cmd, ...args]);
    if (cmd === "powershell" && args[2].includes("Get-ChildItem")) return { code: 0, stdout: "b.excalidraw\r\na.excalidraw\r\n" };
    if (cmd === "powershell" && args[2].includes("ReadAllText")) return { code: 0, stdout: "{\"elements\":[]}" };
    if (cmd === "powershell" && args[2].includes("Test-Path")) return { code: 0, stdout: "" };
    return { code: 0, stdout: "" };
  };
  expect(await store.listFolderDrawings("/mnt/d/drawings")).toEqual(["a.excalidraw", "b.excalidraw"]);
  expect(winCalls[0][0]).toBe("powershell");
  expect(winCalls[0][3]).toContain("D:\\drawings");
  expect(await store.readDrawingText("/mnt/d/drawings/a.excalidraw")).toBe("{\"elements\":[]}");
  expect(winCalls[1][3]).toContain("D:\\drawings\\a.excalidraw");
  expect(await store.fileExists("/mnt/d/drawings/a.excalidraw")).toBe(true);
  await store.moveFile("/mnt/d/a.excalidraw", "/mnt/d/b.excalidraw");
  expect(winCalls[3][0]).toBe("powershell");
  expect(winCalls[3][3]).toContain("Move-Item");
});

test("repoOf, scan, and markSeen handle Windows+WSL and Native Windows", async () => {
  plat = "windows";
  sett = { wsl: "Ubuntu" };
  appDir = "C:\\Users\\Me\\.config\\herdr-app";
  const doc = JSON.stringify({ type: "excalidraw", elements: [{ id: "1", type: "rectangle" }], appState: {} });
  execMock = async (cmd, args) => {
    if (cmd === "sh" && args[1].includes("git rev-parse")) return { code: 0, stdout: "/mnt/d/repo/.git\n/mnt/d/repo\nmain\nhttps://github.com/acme/app.git\n" };
    if (cmd === "sh" && args[1].includes("*.excalidraw")) return { code: 0, stdout: `${doc.length} 1700000000 a.excalidraw\n` };
    if (cmd === "sh" && args[1].includes("cat \"$1\"")) return { code: 0, stdout: doc };
    if (cmd === "stat") return { code: 0, stdout: `${doc.length}:1700000000\n` };
    return { code: 0, stdout: "" };
  };
  expect(await store.repoOf("D:\\repo")).toMatchObject({ key: "github.com/acme/app", branch: "main" });
  const ix = await store.scan(1700000001000);
  expect(ix.files["a.excalidraw"]).toMatchObject({ sum: `${doc.length}:1700000000`, nodes: 1 });
  await store.markSeen("/mnt/c/Users/Me/.config/herdr-app/data/excalidraw/a.excalidraw");
  const updated = JSON.parse(files.get("C:\\Users\\Me\\.config\\herdr-app/data/excalidraw/index.json"));
  expect(updated.files["a.excalidraw"].seenSum).toBe(`${doc.length}:1700000000`);
});

test("deleteDrawingFile, resolveProjectRoot, ensureDrawingFolder, and pickFolderAt across Windows+WSL and Native Windows", async () => {
  plat = "windows";
  sett = { wsl: "Ubuntu" };
  appDir = "C:\\Users\\Me\\.config\\herdr-app";
  const wslCalls = [];
  execMock = async (cmd, args) => {
    wslCalls.push([cmd, ...args]);
    if (cmd === "sh" && args[1].includes("git rev-parse --show-toplevel")) return { code: 0, stdout: "/mnt/d/repo\n" };
    if (cmd === "test") return { code: args[1] === "/mnt/d/repo" ? 0 : 1, stdout: "" };
    if (cmd === "wslpath") return { code: 0, stdout: "D:\\repo\n" };
    if (cmd === "powershell.exe") return { code: 0, stdout: "D:\\repo\\docs\r\n" };
    return { code: 0, stdout: "" };
  };
  expect(await store.resolveProjectRoot("/mnt/d/repo/sub")).toBe("/mnt/d/repo");
  expect(await store.listFolderDrawings("/mnt/d/repo/.excalidraw")).toEqual([]);
  await store.ensureDrawingFolder("/mnt/d/repo/.excalidraw");
  expect(wslCalls.some((c) => c[0] === "mkdir" && c[3] === "/mnt/d/repo/.excalidraw")).toBe(true);
  expect(wslCalls.some((c) => c[0] === "sh" && c[2].includes("info/exclude") && c[4] === "/mnt/d/repo")).toBe(true);

  const pickedWsl = await store.pickFolderAt("/mnt/d/repo/.excalidraw", "Folder with drawings", "/mnt/d/repo");
  expect(pickedWsl).toBe("/mnt/d/repo/docs");
  const psWsl = wslCalls.find((c) => c[0] === "powershell.exe");
  expect(psWsl[6]).toContain("ExcalidrawFolderDialog");
  expect(psWsl[6]).toContain("Run('D:\\repo'");

  expect(await store.deleteDrawingFile("D:\\repo\\diagram.excalidraw")).toEqual({ trashed: false });
  expect(wslCalls.some((c) => c[0] === "rm" && c[3] === "/mnt/d/repo/diagram.excalidraw")).toBe(true);

  // Library drawing goes to .trash/ and updates index.json
  files.set("C:\\Users\\Me\\.config\\herdr-app/data/excalidraw/index.json", JSON.stringify({ v: 1, files: { "lib.excalidraw": { title: "Lib" } } }));
  expect(await store.deleteDrawingFile("C:\\Users\\Me\\.config\\herdr-app/data/excalidraw/lib.excalidraw")).toEqual({ trashed: true });
  const ix = JSON.parse(files.get("C:\\Users\\Me\\.config\\herdr-app/data/excalidraw/index.json"));
  expect(typeof ix.files["lib.excalidraw"].deleted).toBe("number");

  // Native Windows
  sett = {};
  const winCalls = [];
  execMock = async (cmd, args) => {
    winCalls.push([cmd, ...args]);
    if (cmd === "git" && args[2] === "rev-parse" && args[3] === "--show-toplevel") return { code: 0, stdout: "D:\\repo\r\n" };
    if (cmd === "git" && args.includes("info/exclude")) return { code: 0, stdout: ".git/info/exclude\r\n" };
    if (cmd === "powershell" && args[1] === "-STA") return { code: 0, stdout: "D:\\repo\\assets\r\n" };
    if (cmd === "powershell" && args[2]?.includes("Test-Path") && !args[2]?.includes("Remove-Item")) return { code: args[2].includes("D:\\repo'") ? 0 : 1, stdout: "" };
    return { code: 0, stdout: "" };
  };
  expect(await store.resolveProjectRoot("D:\\repo\\sub")).toBe("D:\\repo");
  await store.ensureDrawingFolder("D:\\repo\\.excalidraw");
  expect(winCalls.some((c) => c[0] === "powershell" && c[3].includes("New-Item") && c[3].includes("D:\\repo\\.excalidraw"))).toBe(true);
  expect(winCalls.some((c) => c[0] === "powershell" && c[3].includes(".excalidraw/"))).toBe(true);
  const pickedWin = await store.pickFolderAt("D:\\repo\\.excalidraw", "Folder with drawings", "D:\\repo");
  expect(pickedWin).toBe("D:\\repo\\assets");
  expect(await store.deleteDrawingFile("/mnt/d/repo/diagram.excalidraw")).toEqual({ trashed: false });
  expect(winCalls.some((c) => c[0] === "powershell" && c[3].includes("Remove-Item") && c[3].includes("D:\\repo\\diagram.excalidraw"))).toBe(true);
});
