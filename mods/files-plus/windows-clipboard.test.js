import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { windowsClipboard } from "./windows-clipboard.js";

const root = "C:\\Work space";
const oddName = "O'Brien 雪.bin";
const success = (value) => ({ code: 0, stdout: `${JSON.stringify(value)}\n`, stderr: "" });
const failure = (message) => ({ code: 1, stdout: "", stderr: message });
const jsonLines = (records) => ({ code: 0, stdout: `${records.map((row) => JSON.stringify(row)).join("\n")}\n`, stderr: "" });
const encoded = (json) => Buffer.from(JSON.stringify(json), "utf8").toString("base64");
const winPath = (name) => `${root}\\${name}`;
const descriptor = (index, name = oddName, isDir = false) => ({ index, name, path: winPath(name), isDir });

function psCall(cmd, args) {
  expect(["powershell", "powershell.exe"]).toContain(cmd);
  expect(args).toContain("-NoProfile");
  expect(args).toContain("-NonInteractive");
  expect(args).toContain("-STA");
  const script = Buffer.from(args[args.indexOf("-EncodedCommand") + 1], "base64").toString("utf16le");
  const payload = /\$payload\s*=\s*'([A-Za-z0-9+/=]+)'/i.exec(script)?.[1];
  const chunk = /\$chunk\s*=\s*'([A-Za-z0-9+/=]+)'/i.exec(script)?.[1];
  return { script, payload: JSON.parse(Buffer.from(payload, "base64").toString("utf8")), chunk };
}

function clipboardRecords(items, { sequence = 17, kind = "files" } = {}) {
  const bytes = kind === "files" ? Buffer.from(JSON.stringify(items), "utf8") : Buffer.alloc(0);
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) chunks.push({ index: chunks.length, data: bytes.subarray(offset, offset + 8192).toString("base64") });
  return [{ sequence, kind, count: items.length, bytes: bytes.length, chunks: chunks.length }, ...chunks, { sequence }];
}

function mockExec(onCall, wsl = false) {
  const calls = [];
  const exec = async (cmd, args) => {
    if (cmd === "wslpath") {
      expect(wsl).toBe(true);
      expect(args).toContain("-w");
      const path = args.at(-1);
      const drive = /^\/mnt\/c(?:\/(.*))?$/.exec(path);
      return { code: 0, stderr: "", stdout: drive ? `C:\\${(drive[1] ?? "").replaceAll("/", "\\")}\n` : `\\\\wsl.localhost\\Ubuntu${path.replaceAll("/", "\\")}\n` };
    }
    expect(cmd).toBe(wsl ? "powershell.exe" : "powershell");
    const call = psCall(cmd, args);
    calls.push(call);
    return onCall(call, calls);
  };
  return { options: { exec, wsl }, calls };
}

describe("Windows clipboard transport", () => {
  for (const wsl of [false, true]) {
    test(`exports ordered literal paths through bounded chunks (${wsl ? "WSL" : "native"})`, async () => {
      const paths = Array.from({ length: 128 }, (_, i) => `/mnt/c/Work space/${i} ${oddName}${"雪".repeat(40)}`);
      const expected = paths.map((path) => path.replace(/^\/mnt\/c\//, "C:/").replaceAll("/", "\\"));
      const pieces = [];
      let manifest, published;
      const { options, calls } = mockExec(({ payload, script, chunk }) => {
        expect(script).not.toContain(paths[0]);
        expect(script).not.toContain(expected[0]);
        switch (payload.action) {
          case "copyBegin": manifest = payload; break;
          case "copyChunk": {
            expect(payload.id).toBe(manifest.id);
            expect(payload.index).toBe(pieces.length);
            const bytes = Buffer.from(chunk, "base64");
            expect(bytes.length).toBeGreaterThan(0);
            expect(bytes.length).toBeLessThanOrEqual(8192);
            pieces.push(bytes);
            break;
          }
          case "copy": {
            expect(payload.id).toBe(manifest.id);
            const bytes = Buffer.concat(pieces);
            expect(manifest.count).toBe(128);
            expect(manifest.bytes).toBe(bytes.length);
            expect(manifest.chunks).toBe(pieces.length);
            published = JSON.parse(bytes.toString("utf8"));
            break;
          }
          case "copyDiscard": expect(payload.id).toBe(manifest.id); break;
          default: throw new Error(`Unexpected action ${payload.action}`);
        }
        return success({ ok: true });
      }, wsl);
      await windowsClipboard("copy", { root: wsl ? "/mnt/c/Work space" : root, paths: wsl ? paths : expected }, options);
      expect(published).toEqual(expected);
      expect(calls.at(-1).payload.action).toBe("copyDiscard");
    });

    test(`reads all framed descriptors, not a partial list (${wsl ? "WSL" : "native"})`, async () => {
      const items = Array.from({ length: 128 }, (_, index) => descriptor(index, `${index} ${oddName}${"雪".repeat(30)}`, index % 2 === 0));
      const { options } = mockExec(({ payload }) => {
        expect(payload.action).toBe("read");
        return jsonLines(clipboardRecords(items));
      }, wsl);
      expect(await windowsClipboard("read", {}, options)).toMatchObject({ kind: "files", sequence: 17, items });
    });
  }

  test("rejects excess file counts and metadata before publication on both routes", async () => {
    for (const wsl of [false, true]) {
      const { options, calls } = mockExec(() => success({ ok: true }), wsl);
      const workspace = wsl ? "/mnt/c/Work space" : root;
      const sep = wsl ? "/" : "\\";
      const paths = Array.from({ length: 129 }, (_, index) => `${workspace}${sep}${index}.bin`);
      await expect(windowsClipboard("copy", { root: workspace, paths }, options)).rejects.toThrow();
      const deep = Array.from({ length: 45 }, () => "x".repeat(230)).join(sep);
      const huge = paths.slice(0, 128).map((path) => `${path}${sep}${deep}`);
      await expect(windowsClipboard("copy", { root: workspace, paths: huge }, options)).rejects.toThrow();
      expect(calls.some(({ payload }) => payload.action === "copy")).toBe(false);
    }
  });

  test("drops malformed, reordered, truncated, and stale metadata", async () => {
    const items = Array.from({ length: 128 }, (_, i) => descriptor(i, `${i} ${oddName}${"雪".repeat(30)}`));
    const records = clipboardRecords(items);
    expect(records.length).toBeGreaterThan(3);
    const cases = [
      records.slice(0, -1),
      records.filter((_, index) => index !== 1),
      [records[0], records[2], records[1], ...records.slice(3)],
      [{ ...records[0], bytes: 1048577 }, ...records.slice(1)],
      [{ ...records[0], count: 129 }, ...records.slice(1)],
      [...records.slice(0, -1), { sequence: 18 }],
      clipboardRecords([descriptor(2)]),
    ];
    for (const rows of cases) {
      const { options } = mockExec(() => jsonLines(rows));
      await expect(windowsClipboard("read", {}, options)).rejects.toThrow();
    }
    const { options } = mockExec(() => ({ code: 0, stdout: '{"sequence":17', stderr: "" }));
    await expect(windowsClipboard("read", {}, options)).rejects.toThrow();
  });

  test("decodes image and empty headers without accepting image bytes or phantom descriptors", async () => {
    for (const kind of ["image", "empty"]) {
      const { options } = mockExec(() => jsonLines(clipboardRecords([], { kind })));
      expect(await windowsClipboard("read", {}, options)).toMatchObject({ kind, sequence: 17 });
    }
    const { options } = mockExec(() => jsonLines(clipboardRecords([descriptor(0)], { kind: "image" })));
    await expect(windowsClipboard("read", {}, options)).rejects.toThrow();
  });

  test("cleans an interrupted export without calling SetFileDropList on either route", async () => {
    for (const wsl of [false, true]) {
      let current = true;
      const { options, calls } = mockExec(({ payload }) => {
        if (payload.action === "copyChunk") current = false;
        return success({ ok: true });
      }, wsl);
      const workspace = wsl ? "/mnt/c/Work space" : root, path = wsl ? `${workspace}/${oddName}` : winPath(oddName);
      await expect(windowsClipboard("copy", { root: workspace, paths: [path], current: () => current }, options)).rejects.toThrow();
      expect(calls.map(({ payload }) => payload.action)).toEqual(["copyBegin", "copyChunk", "copyDiscard"]);
    }
  });

  test("a 30-second metadata deadline prevents late publication and still discards the manifest", async () => {
    const originalNow = Date.now;
    let now = originalNow();
    const { options, calls } = mockExec(({ payload }) => {
      if (payload.action === "copyChunk") now += 30_001;
      return success({ ok: true });
    });
    Date.now = () => now;
    try {
      await expect(windowsClipboard("copy", { root, paths: [winPath(oddName)] }, options)).rejects.toThrow();
      expect(calls.map(({ payload }) => payload.action)).toEqual(["copyBegin", "copyChunk", "copyDiscard"]);
    } finally {
      Date.now = originalNow;
    }
  });

  test("reconciles a lost commit once and never deletes or retries an uncertain one", async () => {
    for (const state of ["committed", "uncertain"]) {
      let receipt;
      const source = { ...descriptor(0), kind: "file" };
      const { options, calls } = mockExec(({ payload }) => {
        if (payload.action === "sequence") return success({ sequence: 17 });
        if (payload.action === "stage") {
          receipt = { id: payload.id, root: payload.root, path: payload.path, identities: { stage: "fixture:stage", object: "fixture:object" } };
          return success(receipt);
        }
        if (payload.action === "commit") throw new Error("Disconnected during commit");
        if (payload.action === "inspect") return success(state === "committed" ? { state, receipt } : { state });
        if (payload.action === "discard") return success({ ok: true });
        throw new Error(`Unexpected action ${payload.action}`);
      });
      const staged = await windowsClipboard("stage", { root, id: "test-recover", path: "output.bin", sequence: 17, item: source }, options);
      const commit = windowsClipboard("commit", { receipt: staged }, options);
      if (state === "committed") expect(await commit).toMatchObject({ committed: true });
      else {
        try {
          await commit;
          throw new Error("An uncertain commit reported success");
        } catch (error) {
          expect(error.uncertain).toBe(true);
          expect(error.message).toContain("output.bin");
        }
      }
      const actions = calls.map(({ payload }) => payload.action);
      expect(actions.filter((action) => action === "commit")).toHaveLength(1);
      expect(actions.filter((action) => action === "inspect")).toHaveLength(1);
      if (state === "uncertain") expect(actions).not.toContain("discard");
    }
  });

  test("known publication remains successful when its temporary files cannot be discarded", async () => {
    const { options } = mockExec(({ payload }) => {
      const { action, id, root, path } = payload;
      if (action === "copyDiscard" || action === "discard") return success({ error: "temporary path is busy" });
      if (action === "stage") return success({ id, root, path, identities: { stage: "fixture", object: "fixture-object" } });
      if (action === "commit") return success({ committed: true });
      return success({ ok: true });
    });
    expect(await windowsClipboard("copy", { root, paths: [winPath(oddName)] }, options))
      .toMatchObject({ ok: true, cleanupWarning: expect.stringContaining("temporary path is busy") });
    const receipt = await windowsClipboard("stage", {
      root, id: "test-cleanup", path: "output.bin", sequence: 17, item: { ...descriptor(0), kind: "file" },
    }, options);
    expect(await windowsClipboard("commit", { receipt }, options))
      .toMatchObject({ committed: true, cleanupWarning: expect.stringContaining("temporary path is busy") });
  });

  test("does not authorize an unverified stage receipt", async () => {
    const { options, calls } = mockExec(({ payload }) => {
      if (payload.action === "sequence") return success({ sequence: 17 });
      if (payload.action === "stage") return success({ id: payload.id, root: payload.root, path: payload.path, identities: null });
      if (payload.action === "inspect") return success({ state: "uncertain" });
      throw new Error(`Unexpected action ${payload.action}`);
    });
    await expect(windowsClipboard("stage", {
      root, id: "test-unverified", path: "unsafe.bin", sequence: 17, item: { ...descriptor(0), kind: "file" },
    }, options)).rejects.toThrow();
    expect(calls.some(({ payload }) => payload.action === "commit" || payload.action === "discard")).toBe(false);
  });

  test("a failed export or Windows clipboard read does not report success", async () => {
    const { options, calls } = mockExec(({ payload }) => payload.action === "copyChunk" ? failure("chunk missing") : success({ ok: true }));
    await expect(windowsClipboard("copy", { root, paths: [winPath(oddName)] }, options)).rejects.toThrow();
    expect(calls.map(({ payload }) => payload.action)).toEqual(["copyBegin", "copyChunk", "copyDiscard"]);
    const denied = mockExec(() => failure("clipboard is busy"));
    await expect(windowsClipboard("read", {}, denied.options)).rejects.toThrow();
    const zero = mockExec(() => success({ sequence: 0 }));
    await expect(windowsClipboard("sequence", {}, zero.options)).rejects.toThrow();
  });
});

const python3 = process.platform === "linux" ? Bun.which("python3") : null;
const linuxFileTest = python3 ? test : test.skip;

linuxFileTest("real WSL filesystem guards with isolated clipboard replies", async () => {
  const temp = await mkdtemp(join(tmpdir(), "files-wsl-identity-"));
  try {
    const src = join(temp, "source"), workspace = join(temp, "workspace"), shim = join(temp, "bin");
    await Promise.all([mkdir(src), mkdir(join(workspace, "dest"), { recursive: true }), mkdir(shim)]);
    const original = join(src, oddName), contents = Buffer.from([0, 223, 85, 14]);
    await writeFile(original, contents);
    // The Python commit's final clipboard sequence probe must never reach the real desktop in this test.
    await writeFile(join(shim, "powershell.exe"), `#!/bin/sh
set -eu
if [ -n "\${FILES_FIXTURE_SWAP:-}" ]; then
  mv -- "$FILES_FIXTURE_SWAP/dest" "$FILES_FIXTURE_SWAP/parked"
  mkdir -- "$FILES_FIXTURE_SWAP/dest"
fi
printf '%s\\n' '{"sequence":17,"ok":true}'
`, { mode: 0o700 });
    let swapDuringCommit = false;
    const unc = (path, alias = "wsl.localhost") => `\\\\${alias}\\TestDistro${path.replaceAll("/", "\\")}`;
    const opts = {
      wsl: true,
      exec: async (cmd, args, options) => {
        if (cmd === "wslpath") {
          expect(args).toContain("-w");
          return { code: 0, stdout: `${unc(args.at(-1))}\n`, stderr: "" };
        }
        if (cmd === "powershell.exe") {
          const { payload } = psCall(cmd, args);
          expect(payload.action).toBe("sequence");
          return success({ sequence: 17 });
        }
        expect(cmd).toBe("python3");
        return liveExec(python3, args, {
          ...options,
          env: { ...process.env, PATH: `${shim}:${process.env.PATH}`, WSL_DISTRO_NAME: "TestDistro", FILES_FIXTURE_SWAP: swapDuringCommit ? workspace : "" },
        });
      },
    };
    const item = { index: 0, name: oddName, isDir: false, path: unc(original) };
    const source = { sequence: 17, kind: "files", items: [item] };
    const first = await stageFile(workspace, "dest/accepted.bin", source, 0, opts);
    await expect(readFile(join(workspace, "dest", "accepted.bin"))).rejects.toThrow();
    expect(await windowsClipboard("commit", { receipt: first }, opts)).toMatchObject({ committed: true });
    expect(await readFile(join(workspace, "dest", "accepted.bin"))).toEqual(contents);

    const stale = await stageFile(workspace, "dest/stale.bin", source, 0, opts);
    swapDuringCommit = true;
    await expect(windowsClipboard("commit", { receipt: stale }, opts)).rejects.toThrow();
    swapDuringCommit = false;
    expect(await readdir(join(workspace, "parked"))).not.toContain("stale.bin");
    await expect(windowsClipboard("discard", { receipt: stale }, opts)).rejects.toThrow();
    expect(await readdir(join(workspace, "dest"))).toEqual([]);
    await rm(join(workspace, "dest"), { recursive: true });
    await rename(join(workspace, "parked"), join(workspace, "dest"));
    await windowsClipboard("discard", { receipt: stale }, opts);

    await symlink(src, join(workspace, "link"), "dir");
    await expect(stageFile(workspace, "link/unsafe.bin", source, 0, opts)).rejects.toThrow();
    await symlink(original, join(src, "child-link"), "file");
    const directory = { sequence: 17, kind: "files", items: [{ index: 0, name: "source", isDir: true, path: unc(src, "wsl$") }] };
    await expect(stageFile(workspace, "dest/unsafe-dir", directory, 0, opts)).rejects.toThrow();
    await expect(stageFile(src, "recursive", directory, 0, opts)).rejects.toThrow();
    await rm(join(src, "child-link"));
    await mkdir(join(src, ".GiT"));
    await expect(stageFile(workspace, "dest/unsafe-dir", directory, 0, opts)).rejects.toThrow();
    expect(await readdir(join(workspace, "dest"))).toEqual(["accepted.bin"]);
    expect(await readFile(original)).toEqual(contents);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

// Only opt in on a disposable desktop with a test clipboard. This intentionally replaces its clipboard.
const live = process.env.FILES_WINDOWS_LIVE === "1" ? test : test.skip;
const wsl = process.platform !== "win32";
async function liveExec(cmd, args, { timeout = 30000, env } = {}) {
  const child = Bun.spawn([cmd, ...args], { stdout: "pipe", stderr: "pipe", env });
  const timer = setTimeout(() => child.kill(), timeout);
  try {
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}
const liveOptions = { exec: liveExec, wsl };

async function livePowerShell(script) {
  const command = Buffer.from(script, "utf16le").toString("base64");
  const result = await liveExec(wsl ? "powershell.exe" : "powershell", ["-STA", "-NoProfile", "-NonInteractive", "-EncodedCommand", command]);
  if (result.code !== 0) throw new Error(result.stderr || `PowerShell exit ${result.code}`);
  return result.stdout.trim();
}

async function nativePath(path) {
  if (!wsl) return path;
  const result = await liveExec("wslpath", ["-w", path]);
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

// Run the native move helper in a private directory without reading the
// desktop clipboard. Alias only the test's app home to exercise two roots.
const nativeExec = process.platform === "win32" ? Bun.which("powershell") : Bun.which("wslpath") && Bun.which("powershell.exe");
const nativeFsTest = nativeExec ? test : test.skip;

nativeFsTest("native cross-volume move preserves an in-place edit made while a folder is staged", async () => {
  await import("../stand-ins.js");
  const { stashEntry } = await import("./fs.js");
  const windowsTemp = await livePowerShell("[IO.Path]::GetTempPath()");
  const tempPath = wsl ? await liveExec("wslpath", ["-u", "--", windowsTemp]) : { code: 0, stdout: windowsTemp };
  expect(tempPath.code).toBe(0);
  const temp = await mkdtemp(join(tempPath.stdout.trim(), "files-move-concurrent-"));
  try {
    const root = await nativePath(temp);
    const app = `${root}\\app`;
    const alias = `${root[0].toUpperCase() === "Z" ? "Y" : "Z"}:\\fixture-app`;
    const uncRoot = "\\\\?\\UNC\\fixture-server\\workspace", uncApp = "\\\\?\\UNC\\fixture-server\\app";
    const child = join(temp, "folder", "child");
    await mkdir(join(temp, "folder"));
    await writeFile(child, "old bytes");
    let change = true;
    const exec = async (_cmd, args) => {
      const raw = args.at(-1);
      const cross = raw.includes("param($s,$d,$id,$action,$proof)");
      if (!cross && raw.includes("[IO.Directory]::Move($s,$d)") && raw.includes(uncRoot) && raw.includes(uncApp)) {
        return failure("Cannot rename between distinct shares");
      }
      let script = raw;
      for (const [fixture, actual] of [[alias, app], [uncRoot, root], [uncApp, app]]) {
        script = script.replaceAll(fixture, actual.replaceAll("'", "''"));
      }
      const action = cross ? [...script.slice(script.lastIndexOf("\n") + 1).matchAll(/'((?:[^']|'')*)'/g)].at(-2)[1] : "";
      const result = await liveExec(nativeExec, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")]);
      if (change && action === "prepare" && result.code === 0) await writeFile(child, "new bytes");
      return result;
    };
    const opts = { platform: "windows", wsl: false, exec, appHome: () => alias };
    const aborted = await stashEntry(root, "folder", "raced", opts);
    expect(aborted.error).toContain("Move source changed while staging");
    expect(await readFile(child, "utf8")).toBe("new bytes");

    change = false;
    const moved = await stashEntry(uncRoot, "folder", "finished", { ...opts, appHome: () => uncApp });
    const trash = join(temp, "app", "data", "files-plus", "trash");
    expect(moved.error).toBeUndefined();
    expect(await readFile(join(trash, "finished", "child"), "utf8")).toBe("new bytes");
    expect(await readdir(trash)).toEqual(["finished"]);
    expect(await readdir(temp)).toEqual(["app"]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}, 30000);

let liveSerial = 0;
const stageId = () => `files-live-${process.pid}-${++liveSerial}`;

async function readFiles(source, paths = [source]) {
  await windowsClipboard("copy", { root: dirname(source), paths }, liveOptions);
  const content = await windowsClipboard("read", {}, liveOptions);
  expect(content.kind).toBe("files");
  return content;
}

function stageFile(workspace, dest, content, index = 0, options = liveOptions) {
  return windowsClipboard("stage", {
    id: stageId(), root: workspace, path: dest, sequence: content.sequence, item: { ...content.items[index], kind: "file" },
  }, options);
}

live("isolated Windows clipboard round trip, conflicts, lost commits, and cleanup", async () => {
  const temp = await mkdtemp(join(tmpdir(), "files-clipboard-live-"));
  try {
    const src = join(temp, "Source"), workspace = join(temp, "Workspace");
    await mkdir(src);
    await mkdir(join(workspace, "target"), { recursive: true });
    const original = join(src, oddName), originalBytes = Buffer.from([0, 9, 127, 128, 255]);
    await writeFile(original, originalBytes);
    await writeFile(join(temp, "unrelated"), "sentinel");
    const content = await readFiles(src, [original]);
    const cancelled = await stageFile(workspace, "target/cancelled.bin", content);
    await expect(windowsClipboard("commit", { receipt: cancelled, current: () => false }, liveOptions)).rejects.toThrow();
    await windowsClipboard("discard", { receipt: cancelled }, liveOptions);
    expect(await readdir(join(workspace, "target"))).toEqual([]);

    const first = await stageFile(workspace, "target/raced.bin", content);
    await writeFile(join(workspace, "target", "raced.bin"), "winner");
    await expect(windowsClipboard("commit", { receipt: first }, liveOptions)).rejects.toThrow();
    await windowsClipboard("discard", { receipt: first }, liveOptions);
    expect(await readFile(join(workspace, "target", "raced.bin"), "utf8")).toBe("winner");

    const second = await stageFile(workspace, "target/lost.bin", content);
    let lost = false;
    const loseReply = async (cmd, args, opts) => {
      const result = await liveExec(cmd, args, opts);
      if (!lost && /"committed"\s*:\s*true/.test(result.stdout)) {
        lost = true;
        throw new Error("fixture lost the receipt after publication");
      }
      return result;
    };
    expect(await windowsClipboard("commit", { receipt: second }, { ...liveOptions, exec: loseReply })).toMatchObject({ committed: true });
    expect(lost).toBe(true);
    expect(await readFile(join(workspace, "target", "lost.bin"))).toEqual(originalBytes);

    const movedAncestor = await stageFile(workspace, "target/stale.bin", content);
    await rename(join(workspace, "target"), join(workspace, "original-target"));
    await mkdir(join(workspace, "target"));
    await expect(windowsClipboard("commit", { receipt: movedAncestor }, liveOptions)).rejects.toThrow();
    expect(await readdir(join(workspace, "target"))).toEqual([]);
    await rm(join(workspace, "target"), { recursive: true });
    await rename(join(workspace, "original-target"), join(workspace, "target"));
    await windowsClipboard("discard", { receipt: movedAncestor }, liveOptions);
    expect((await readdir(join(workspace, "target"))).sort()).toEqual(["lost.bin", "raced.bin"]);
    expect(await readFile(original)).toEqual(originalBytes);
    expect(await readFile(join(temp, "unrelated"), "utf8")).toBe("sentinel");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}, 120000);

live("isolated Windows clipboard prioritizes file lists and saves lossless pixel data", async () => {
  const temp = await mkdtemp(join(tmpdir(), "files-clipboard-pixels-"));
  try {
    const original = join(temp, oddName);
    await writeFile(original, "file list wins");
    const escapedPath = encoded(await nativePath(original));
    const color = "$bitmap.SetPixel(0,0,[Drawing.Color]::FromArgb(255,12,34,56)); $bitmap.SetPixel(1,0,[Drawing.Color]::FromArgb(255,222,128,9))";
    const makeBitmap = `
      $ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName System.Windows.Forms
      Add-Type -AssemblyName System.Drawing
      $bitmap = New-Object Drawing.Bitmap 2,1
      ${color}
    `;
    await livePowerShell(`${makeBitmap}
      $path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${escapedPath}')) | ConvertFrom-Json
      $paths = New-Object Collections.Specialized.StringCollection
      [void] $paths.Add($path)
      $data = New-Object Windows.Forms.DataObject
      $data.SetFileDropList($paths)
      $data.SetImage($bitmap)
      [Windows.Forms.Clipboard]::SetDataObject($data,$true)
      $bitmap.Dispose()
    `);
    const both = await windowsClipboard("read", {}, liveOptions);
    expect(both.kind).toBe("files");
    expect(both.items.map(({ name }) => name)).toEqual([oddName]);

    await livePowerShell(`${makeBitmap}
      [Windows.Forms.Clipboard]::SetImage($bitmap)
      $bitmap.Dispose()
    `);
    const image = await windowsClipboard("read", {}, liveOptions);
    expect(image.kind).toBe("image");
    const receipt = await windowsClipboard("stage", {
      id: stageId(), root: temp, path: "Screenshot.png", sequence: image.sequence, item: { kind: "image" },
    }, liveOptions);
    await windowsClipboard("commit", { receipt }, liveOptions);
    const png = join(temp, "Screenshot.png");
    expect((await readFile(png)).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const pngPath = encoded(await nativePath(png));
    const pixels = await livePowerShell(`
      $ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName System.Drawing
      $path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${pngPath}')) | ConvertFrom-Json
      $bitmap = New-Object Drawing.Bitmap $path
      $a = $bitmap.GetPixel(0,0)
      $b = $bitmap.GetPixel(1,0)
      @($bitmap.Width,$bitmap.Height,$a.R,$a.G,$a.B,$b.R,$b.G,$b.B) | ConvertTo-Json -Compress
      $bitmap.Dispose()
    `);
    expect(JSON.parse(pixels)).toEqual([2, 1, 12, 34, 56, 222, 128, 9]);
    expect(await readFile(original, "utf8")).toBe("file list wins");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}, 120000);

const liveWsl = process.env.FILES_WINDOWS_LIVE === "1" && wsl ? test : test.skip;

liveWsl("isolated WSL import stages a Windows-drive binary and nested directory into a Linux workspace", async () => {
  const windowsTemp = await livePowerShell("[IO.Path]::GetTempPath()");
  const driveMount = await liveExec("wslpath", ["-u", "--", windowsTemp]);
  expect(driveMount.code).toBe(0);
  const windowsSource = await mkdtemp(join(driveMount.stdout.trim(), "files-explorer-src-"));
  let workspace;
  try {
    workspace = await mkdtemp("/tmp/files-wsl-workspace-");
    const original = join(windowsSource, oddName), folder = join(windowsSource, "nested folder");
    const bytes = Buffer.from([0, 41, 131, 255]);
    await mkdir(join(folder, "child"), { recursive: true });
    await writeFile(original, bytes);
    await writeFile(join(folder, "child", "file"), "inner");
    const content = await readFiles(windowsSource, [original, folder]);
    expect(content.items.every(({ path }) => /^[A-Za-z]:\\/.test(path))).toBe(true);
    expect(await nativePath(workspace)).toMatch(/^\\\\wsl(?:\.localhost|\$)\\/i);
    for (const [index, name] of [oddName, "nested folder"].entries()) {
      const receipt = await stageFile(workspace, name, content, index);
      await windowsClipboard("commit", { receipt }, liveOptions);
    }
    expect(await readFile(join(workspace, oddName))).toEqual(bytes);
    expect(await readFile(join(workspace, "nested folder", "child", "file"), "utf8")).toBe("inner");
    expect(await readFile(original)).toEqual(bytes);
    expect(await readFile(join(folder, "child", "file"), "utf8")).toBe("inner");
    expect((await readdir(workspace)).sort()).toEqual([oddName, "nested folder"].sort());
  } finally {
    if (workspace) await rm(workspace, { recursive: true, force: true });
    await rm(windowsSource, { recursive: true, force: true });
  }
}, 120000);

live("isolated Windows clipboard skips links, vanished sources, recursive copies, and oversized lists", async () => {
  const temp = await mkdtemp(join(tmpdir(), "files-clipboard-safety-"));
  try {
    const src = join(temp, "Source"), workspace = join(temp, "Workspace"), unrelated = join(temp, "Unrelated");
    await Promise.all([mkdir(src), mkdir(workspace), mkdir(unrelated)]);
    await writeFile(join(unrelated, "sentinel"), "preserve");
    await symlink(unrelated, join(src, "link"), wsl ? "dir" : "junction");
    const unsafe = await readFiles(src);
    await expect(stageFile(workspace, "copied", unsafe)).rejects.toThrow();
    await expect(stageFile(src, "recursive", unsafe)).rejects.toThrow();
    const paths = [];
    for (let i = 0; i < 129; i++) paths.push(join(src, `${i} ${oddName}`));
    await Promise.all(paths.map((path) => writeFile(path, "one")));
    const many = await readFiles(src, paths.slice(0, 128));
    expect(many.items).toHaveLength(128);
    await expect(windowsClipboard("copy", { root: src, paths }, liveOptions)).rejects.toThrow();
    expect(await windowsClipboard("sequence", {}, liveOptions)).toBe(many.sequence);
    await rm(paths[0]);
    await expect(stageFile(workspace, "vanished.bin", many)).rejects.toThrow();
    expect(await readdir(workspace)).toEqual([]);
    expect(await readFile(join(unrelated, "sentinel"), "utf8")).toBe("preserve");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}, 120000);
