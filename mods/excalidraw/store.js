// herdr-mods: the Excalidraw library's folder on disk (ported from the retired Diagrams library). <appHome>/data/excalidraw
// holds the drawings agents and the library make, index.json (library.js: titles, repos, pins, dates), .previews/ (a
// small SVG per drawing, renamed whenever it changes so an image is never stale) and .trash/ (deleted drawings, kept
// library.js TRASH_DAYS). The panel and the library window both write the index, so every write is compare-and-swap.

import { exec, appHome, home, readTextFile, writeTextFile, window as herdrWindow, settings } from "herdr";
import { observe, declaredRepos, repoKey, expired, freeName, seenTarget, mergeScanned, needsRead, fitWords } from "./library.js";
import { titleOf, wordsIn, shapesIn, eachAtMost, WORDS_V, listDrawings, statSum } from "./drawing-files.js";
import { isWsl, isNativeWindows, toExecPath } from "./exec-path.js";
import { samePath } from "./handoff.js";
import { previewSvg } from "./preview.js";
import * as fs from "fs/promises";

export const fsOps = {
  mkdir: (...a) => fs.mkdir(...a),
  writeFile: (...a) => fs.writeFile(...a),
  unlink: (...a) => fs.unlink(...a),
  readdir: (...a) => fs.readdir(...a),
};

const hostOpts = () => ({ wsl: isWsl(), platform: herdrWindow()?.platform });
const psQuote = (s) => String(s ?? "").replace(/['‘’‚‛]/g, "$&$&");

const normPrefix = (p) => String(p ?? "")
  .replace(/^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i, (_, rest) => rest || "/")
  .replace(/\\/g, "/")
  .replace(/^([A-Za-z]):\//, (_, d) => `/mnt/${d.toLowerCase()}/`)
  .replace(/\/+$/, "");

export function isUnderAppHome(path) {
  const base = appHome();
  if (!base || !path) return false;
  if (samePath(path, base)) return true;
  const nb = normPrefix(base), np = normPrefix(path);
  return np.toLowerCase().startsWith(`${nb.toLowerCase()}/`) && (
    np.startsWith(`${nb}/`) || /^[A-Za-z]:[\\/]/.test(base)
  );
}

export function toHerdrFilePath(path) {
  if (typeof path !== "string" || !path) return path;
  const base = appHome();
  if (base && isUnderAppHome(path)) {
    const cleanBase = base.replace(/[\\/]+$/, "");
    if (samePath(path, cleanBase)) return cleanBase;
    const rel = normPrefix(path).slice(normPrefix(cleanBase).length + 1);
    return isNativeWindows() ? `${cleanBase}\\${rel.replace(/\//g, "\\")}` : `${cleanBase}/${rel}`;
  }
  if (isWsl() || isNativeWindows()) return toExecPath(path);
  return path;
}

export async function fileExists(path) {
  const ep = toExecPath(path);
  if (isNativeWindows()) {
    const r = await exec("powershell", ["-NoProfile", "-Command", `& { param($p) if (Test-Path -LiteralPath $p) { exit 0 } else { exit 1 } } '${psQuote(ep)}'`]).catch(() => null);
    return r?.code === 0;
  }
  const r = await exec("test", ["-e", ep]).catch(() => null);
  return r?.code === 0;
}

export async function moveFile(src, dst) {
  const es = toExecPath(src), ed = toExecPath(dst);
  if (isNativeWindows()) {
    return exec("powershell", ["-NoProfile", "-Command", `& { param($s,$d) Move-Item -LiteralPath $s -Destination $d -Force } '${psQuote(es)}' '${psQuote(ed)}'`]);
  }
  return exec("mv", ["-f", "--", es, ed]);
}

export async function listFolderDrawings(folder, max = 300) {
  const ep = toExecPath(folder);
  let r;
  if (isNativeWindows()) {
    const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($d) if (-not (Test-Path -LiteralPath $d -PathType Container)) { exit 0 }; Get-ChildItem -LiteralPath $d -File -ErrorAction Stop | ForEach-Object { $_.Name } } '${psQuote(ep)}'`;
    r = await exec("powershell", ["-NoProfile", "-Command", script]);
  } else {
    r = await exec("sh", ["-c", '[ -d "$1" ] || exit 0; cd "$1" || exit 1; for f in *; do [ -f "$f" ] && printf "%s\\n" "$f"; done; exit 0', "sh", ep]);
  }
  if (r.code !== 0) throw new Error((r.stderr || "can't list this folder").trim());
  return String(r.stdout ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((name) => name && !name.startsWith(".") && name.toLowerCase().endsWith(EXT))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, max);
}

const parentDirOf = (p) => {
  if (!p) return null;
  let s = String(p).trim();
  if (s === "/" || /^[A-Za-z]:[\\/]?$/.test(s)) return null;
  s = s.replace(/[\\/]+$/, "");
  const i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  if (i < 0) return null;
  if (i === 2 && /^[A-Za-z]:/.test(s)) return s.slice(0, 3);
  if (i === 0) return "/";
  return s.slice(0, i);
};

export async function resolveProjectRoot(cwd) {
  if (!cwd) return null;
  const ep = toExecPath(cwd);
  let r;
  if (isNativeWindows()) {
    r = await exec("git", ["-C", ep, "rev-parse", "--show-toplevel"]).catch(() => null);
  } else {
    r = await exec("sh", ["-c", 'cd "$1" 2>/dev/null && git rev-parse --show-toplevel 2>/dev/null', "sh", ep]).catch(() => null);
  }
  const top = r?.code === 0 ? String(r.stdout ?? "").replace(/\r\n/g, "\n").trim() : "";
  return toHerdrFilePath(top || cwd);
}

export async function ensureDrawingFolder(folder) {
  const hp = toHerdrFilePath(folder);
  const ep = toExecPath(hp);
  if (isNativeWindows()) {
    const r = await exec("powershell", ["-NoProfile", "-Command", `& { param($d) New-Item -ItemType Directory -Force -Path $d | Out-Null } '${psQuote(ep)}'`]);
    if (r.code !== 0) throw new Error((r.stderr || "couldn't create folder").trim());
  } else {
    const r = await exec("mkdir", ["-p", "--", ep]);
    if (r.code !== 0) throw new Error((r.stderr || "couldn't create folder").trim());
  }
  const base = ep.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  if (base.toLowerCase() !== ".excalidraw") return;
  const parent = parentDirOf(ep);
  if (!parent) return;
  let gitExclude;
  if (isNativeWindows()) {
    const gr = await exec("git", ["-C", parent, "rev-parse", "--git-path", "info/exclude"]).catch(() => null);
    if (gr?.code !== 0 || !gr.stdout?.trim()) return;
    const rel = gr.stdout.replace(/\r\n/g, "\n").trim().replace(/\//g, "\\");
    gitExclude = /^[A-Za-z]:\\/.test(rel) ? rel : `${parent.replace(/[\\/]+$/, "")}\\${rel}`;
    const ps = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($f) $dir = Split-Path -Parent $f; if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }; $lines = if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -ErrorAction SilentlyContinue } else { @() }; if (-not ($lines | Where-Object { $_ -match '^/?\\.excalidraw/?$' })) { Add-Content -LiteralPath $f -Value '.excalidraw/' -Encoding UTF8 } } '${psQuote(gitExclude)}'`;
    await exec("powershell", ["-NoProfile", "-Command", ps]).catch(() => {});
  } else {
    const sh = 'cd "$1" 2>/dev/null || exit 0; ex=$(git rev-parse --git-path info/exclude 2>/dev/null) || exit 0; [ -n "$ex" ] || exit 0; mkdir -p "$(dirname "$ex")"; grep -qE "^/?\\.excalidraw/?$" "$ex" 2>/dev/null || printf "%s\\n" ".excalidraw/" >> "$ex"';
    await exec("sh", ["-c", sh, "sh", parent]).catch(() => {});
  }
}

async function existingStartDir(initialDir, fallbackDir) {
  const candidates = [];
  for (const start of [initialDir, fallbackDir]) {
    let cur = start ? toHerdrFilePath(start) : null;
    for (let i = 0; cur && i < 6; i++) {
      candidates.push(cur);
      cur = parentDirOf(cur);
    }
  }
  for (const c of candidates) {
    if (await fileExists(c)) return c;
  }
  return null;
}

const WIN_PICKER_CS = [
  "using System;",
  "using System.Runtime.InteropServices;",
  "public static class ExcalidrawFolderDialog {",
  '  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class DialogCom {}',
  '  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  "  interface IFolderDlg {",
  "    [PreserveSig] int Open(IntPtr hwnd);",
  "    void _1(); void _2(); void _3(); void _4(); void _5();",
  "    void PutFlags(uint flags); void ReadFlags(out uint flags);",
  "    void _8(); void PutDir(IItem dir);",
  "    void _10(); void _11(); void _12(); void _13();",
  "    void PutHeading([MarshalAs(UnmanagedType.LPWStr)] string heading);",
  "    void _15(); void _16();",
  "    void ReadChoice(out IItem item);",
  "  }",
  '  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  "  interface IItem {",
  "    void _0(); void _1();",
  "    void ReadPath(uint mode, [MarshalAs(UnmanagedType.LPWStr)] out string text);",
  "  }",
  '  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]',
  "  static extern int SHCreateItemFromParsingName(string path, IntPtr ctx, ref Guid iid, out IItem item);",
  '  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();',
  "  public static int Run(string startDir, string heading, out string chosen) {",
  "    chosen = null;",
  "    var dlg = (IFolderDlg)new DialogCom();",
  "    uint flags; dlg.ReadFlags(out flags);",
  "    dlg.PutFlags(flags | 0x20u | 0x40u);",
  "    if (!string.IsNullOrEmpty(heading)) dlg.PutHeading(heading);",
  "    if (!string.IsNullOrEmpty(startDir)) {",
  '      var iid = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");',
  "      IItem initial;",
  "      if (SHCreateItemFromParsingName(startDir, IntPtr.Zero, ref iid, out initial) == 0 && initial != null) dlg.PutDir(initial);",
  "    }",
  "    int hr = dlg.Open(GetForegroundWindow());",
  "    if (hr != 0) return hr;",
  "    IItem picked; dlg.ReadChoice(out picked);",
  "    picked.ReadPath(0x80058000u, out chosen);",
  "    return 0;",
  "  }",
  "}",
].join("\n");

export async function pickFolderAt(initialDir, prompt = "Folder with drawings", fallbackDir = null, fallbackPickFolder = null) {
  const start = await existingStartDir(initialDir, fallbackDir);
  const plat = herdrWindow()?.platform;
  if (isNativeWindows() || isWsl()) {
    let winStart = start ? toExecPath(start) : "";
    if (isWsl() && start) {
      const wr = await exec("wslpath", ["-w", toExecPath(start)]).catch(() => null);
      if (wr?.code === 0 && wr.stdout.trim()) winStart = wr.stdout.trim();
      else winStart = /^[A-Za-z]:/.test(start) ? start.replace(/\//g, "\\") : "";
    }
    const psCmd = isWsl() ? "powershell.exe" : "powershell";
    const psScript = [
      "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);",
      `Add-Type -TypeDefinition @'\n${WIN_PICKER_CS}\n'@;`,
      `$out = $null; $hr = [ExcalidrawFolderDialog]::Run('${psQuote(winStart)}', '${psQuote(prompt)}', [ref]$out);`,
      "if ($hr -eq 0 -and $out) { Write-Output $out } elseif ($hr -eq -2147023673) { exit 2 } else { exit 1 }",
    ].join("\n");
    const r = await exec(psCmd, ["-NoProfile", "-STA", "-InputFormat", "None", "-Command", psScript], { timeout: 600000 }).catch(() => null);
    if (r?.code === 0) {
      const picked = String(r.stdout ?? "").replace(/\r\n/g, "\n").trim();
      return picked ? toHerdrFilePath(picked) : null;
    }
    if (r?.code === 2) return null;
  } else if (plat === "macos" && start) {
    const r = await exec("osascript", [
      "-e",
      "on run argv",
      "-e",
      "POSIX path of (choose folder with prompt (item 1 of argv) default location (POSIX file (item 2 of argv)))",
      "-e",
      "end run",
      prompt,
      start,
    ], { timeout: 600000 }).catch(() => null);
    if (r?.code === 0) {
      const picked = r.stdout.trim().replace(/\/+$/, "") || "/";
      return picked;
    }
    if (r && /User canceled|\(-128\)/i.test(r.stderr ?? "")) return null;
  } else if (plat === "linux" && start) {
    const z = await exec("zenity", ["--file-selection", "--directory", `--title=${prompt}`, `--filename=${start.replace(/\/+$/, "")}/`], { timeout: 600000 }).catch(() => null);
    if (z?.code === 0 && z.stdout.trim()) return z.stdout.trim();
    if (z?.code === 1) return null;
  }
  const picked = fallbackPickFolder ? await fallbackPickFolder({ prompt }) : null;
  return picked ? toHerdrFilePath(picked) : null;
}

export async function deleteDrawingFile(path) {
  const hp = toHerdrFilePath(path);
  const libName = seenTarget(hp, dir());
  if (libName) {
    await trash(libName);
    return { trashed: true };
  }
  const ep = toExecPath(hp);
  let r;
  if (isNativeWindows()) {
    const script = `& { param($p) if (Test-Path -LiteralPath $p -PathType Leaf) { Remove-Item -LiteralPath $p -Force -ErrorAction Stop } } '${psQuote(ep)}'`;
    r = await exec("powershell", ["-NoProfile", "-Command", script]);
  } else {
    r = await exec("rm", ["-f", "--", ep]);
  }
  if (r.code !== 0) throw new Error((r.stderr || "couldn't delete it").trim());
  return { trashed: false };
}

// herdr-mods: a drawing's text, up to 8 MB (exec's output is capped at 8 MiB) where readTextFile stops at 1 MiB, so a
// drawing with pasted images (stored in the file) still opens. null when the file isn't there; past 8 MB it throws
// saying so, never an empty read that looks like a missing or empty drawing.
const DRAWING_MAX = 8_000_000;
export async function readDrawingText(path) {
  const ep = toExecPath(path);
  let r;
  if (isNativeWindows()) {
    const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p,[int]$max) if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { exit 3 }; $len = (Get-Item -LiteralPath $p -Force).Length; if ($len -gt $max) { [Console]::Error.WriteLine($len); exit 4 }; [Console]::Out.Write([System.IO.File]::ReadAllText($p, [System.Text.UTF8Encoding]::new($false))) } '${psQuote(ep)}' ${DRAWING_MAX}`;
    r = await exec("powershell", ["-NoProfile", "-Command", script]);
  } else {
    r = await exec("sh", ["-c", 'test -e "$1" || exit 3; n=$(wc -c < "$1") || exit 5; [ "$n" -le "$2" ] || { echo "$n" >&2; exit 4; }; cat "$1"', "sh", ep, String(DRAWING_MAX)]);
  }
  if (r.code === 3) return null;
  if (r.code === 4) throw new Error(`it's ${(parseInt(r.stderr, 10) / 1e6).toFixed(1)} MB, and drawings up to 8 MB open`); // 5: wc couldn't read it: its error below
  if (r.code !== 0) throw new Error((r.stderr || "can't read it").trim());
  return r.stdout;
}

// herdr-mods: writes text of any size: Herdr's writeTextFile refuses past 1 MiB ("Text file exceeds 1 MiB", reading the
// file for its `expected` check too). Small text goes through it as before. Bigger text under the app home (where a
// mod may write) gets the same check here, the file must still be what was last read (null: not there), then it's
// written beside and moved over, so a half-written drawing never replaces a whole one. Elsewhere: writeTextFile's limit.
const SMALL = 900_000; // characters: drawings are ASCII JSON (pasted images are base64), so well under 1 MiB in bytes
export async function writeText(path, text, expected) {
  const hp = toHerdrFilePath(path);
  if (text.length < SMALL && (expected ?? "").length < SMALL) return writeTextFile(hp, text, expected);
  if (!isUnderAppHome(hp)) throw new Error("Text file exceeds 1 MiB, and only files in Herdr's own folder save past that");
  const now = await readDrawingText(hp);
  if ((expected == null && now != null) || (expected != null && now !== expected)) throw new Error("The file changed outside Herdr. Reload before saving.");
  const tmp = `${hp}.${Date.now()}.saving`;
  await fsOps.writeFile(tmp, text);
  const r = await moveFile(tmp, hp);
  if (r.code !== 0) { await fsOps.unlink(tmp).catch(() => {}); throw new Error((r.stderr || "couldn't save it").trim()); }
}

export const dir = () => `${appHome()}/data/excalidraw`;
export const EXT = ".excalidraw";

// --- the index ---
export async function readIndex() {
  const raw = await readTextFile(`${dir()}/index.json`);
  let index = { v: 1, files: {} };
  try { if (raw) index = { v: 1, files: {}, ...JSON.parse(raw) }; } catch { /* a broken index is rebuilt from the files */ }
  return { raw, index };
}
async function updateIndex(change) {
  for (let tries = 0; ; tries++) {
    const { raw, index } = await readIndex();
    const next = change(JSON.parse(JSON.stringify(index)));
    const text = JSON.stringify(next, null, 1) + "\n";
    if (text === raw) return next;
    try { await writeTextFile(`${dir()}/index.json`, text, raw ?? null); return next; }
    catch (e) { if (tries >= 3) throw e; } // someone else wrote it meanwhile: read again
  }
}
export const setEntry = (name, patch) => updateIndex((ix) => ({ ...ix, files: { ...ix.files, [name]: { ...(ix.files[name] ?? {}), ...patch } } }));

// --- repos: the git checkout a folder is in, keyed by remote (library.js repoKey) ---
const repos = new Map();
export function repoOf(folder) {
  if (!folder) return Promise.resolve(null);
  if (!repos.has(folder)) repos.set(folder, (async () => {
    const ep = toExecPath(folder);
    let common, top, branch, remote;
    if (isNativeWindows()) {
      const r1 = await exec("git", ["-C", ep, "rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel", "--abbrev-ref", "HEAD"]).catch(() => null);
      if (r1?.code !== 0) return null;
      [common, top, branch] = r1.stdout.replace(/\r\n/g, "\n").split("\n");
      const r2 = await exec("git", ["-C", ep, "remote", "get-url", "origin"]).catch(() => null);
      remote = r2?.code === 0 ? r2.stdout.replace(/\r\n/g, "\n").trim() : "";
    } else {
      const r = await exec("sh", ["-c", 'cd "$1" 2>/dev/null && git rev-parse --path-format=absolute --git-common-dir --show-toplevel --abbrev-ref HEAD 2>/dev/null && git remote get-url origin 2>/dev/null', "sh", ep]);
      [common, top, branch, remote] = r.stdout.replace(/\r\n/g, "\n").split("\n");
    }
    if (!common) return null;
    return { key: repoKey(remote, common), path: top, remote: remote || null, branch: branch || null };
  })());
  return repos.get(folder);
}

// --- reading the folder into the index ---
// One `stat` listing gives each drawing's size and modified time: unchanged ones cost nothing; changed or new ones are
// read for their shape count and declared repos and get a fresh preview. One too big to read (Herdr reads up to 1 MiB)
// or not Excalidraw's JSON stays listed, marked broken. Gone files lose their entries; trash past its time is removed.
const READS_AT_ONCE = 6;
export async function scan(now = Date.now()) {
  const files = (await listDrawings(exec, dir(), hostOpts())) ?? [];
  const { index } = await readIndex();
  const seen = {};
  await eachAtMost(files, READS_AT_ONCE, async ({ name, sum, modified }) => {
    const prev = index.files[name];
    if (!needsRead(prev, sum)) { seen[name] = { ...prev, modified }; return; }
    const fallback = name.slice(0, -EXT.length);
    try {
      const text = await readDrawingText(`${dir()}/${name}`);
      const doc = JSON.parse(text ?? "");
      if (!Array.isArray(doc?.elements)) throw new Error("not an Excalidraw drawing");
      const shapes = shapesIn(doc.elements);
      const declared = (await Promise.all(declaredRepos(doc.appState ?? {}, home()).map(repoOf))).filter(Boolean);
      const entry = observe(prev, { sum, title: titleOf(doc.appState, fallback), nodes: shapes, repos: declared, tags: [], now, modified });
      seen[name] = { ...entry, broken: undefined, words: wordsIn(doc.elements), wordsV: WORDS_V, preview: await preview(name, sum, doc.elements, prev?.preview) };
    } catch (e) {
      seen[name] = { ...(prev ?? observe(undefined, { sum, title: fallback, nodes: 0, now, modified })), sum, modified, preview: prev?.preview ?? null, words: prev?.words ?? "", wordsV: WORDS_V, broken: String(e?.message ?? e).slice(0, 80) };
    }
  });
  const next = await updateIndex((ix) => {
    const out = {};
    for (const [n, e] of Object.entries(ix.files)) if (e.deleted != null && !expired(e, now)) out[n] = e; // the trash stays until its time
    for (const [n, e] of Object.entries(seen)) out[n] = mergeScanned(ix.files[n], e); // a drawing in the folder isn't in the trash
    return fitWords({ ...ix, files: out });
  });
  const gone = Object.entries(index.files).filter(([, e]) => e.deleted != null && expired(e, now)).map(([n]) => n);
  for (const n of gone) await fsOps.unlink(`${dir()}/.trash/${n}`).catch(() => {});
  return next;
}

// The person has seen this drawing as it is on disk now: its entry's seenSum becomes the file's sum (library.js unseen).
// Only drawings in the folder; a stub entry when the scan hasn't listed it yet (the next scan merges over it).
export async function markSeen(path) {
  const name = seenTarget(path, dir());
  if (!name) return;
  const sum = await statSum(exec, `${dir()}/${name}`, hostOpts());
  if (!sum) return;
  await updateIndex((ix) => (ix.files[name]?.seenSum === sum ? ix : { ...ix, files: { ...ix.files, [name]: { ...ix.files[name], seenSum: sum } } }));
}

// The drawing's preview file, renamed with its fingerprint; the old one goes.
async function preview(name, sum, elements, old) {
  const file = `.previews/${name.slice(0, -EXT.length)}-${sum.replace(":", "-")}.svg`;
  await fsOps.mkdir(`${dir()}/.previews`, { recursive: true }).catch(() => {});
  try { await writeTextFile(`${dir()}/${file}`, previewSvg(elements), null); } catch { /* already there */ }
  if (old && old !== file) await fsOps.unlink(`${dir()}/${old}`).catch(() => {});
  return file;
}

// --- moving files (the file's path never changes on a rename: open.json and agents hold it) ---
export async function trash(name) {
  await fsOps.mkdir(`${dir()}/.trash`, { recursive: true }).catch(() => {});
  await moveFile(`${dir()}/${name}`, `${dir()}/.trash/${name}`);
  await setEntry(name, { deleted: Date.now() });
}
// Back from the trash, under its name, or a free one if a drawing has taken it since. Returns the name it got.
export async function restore(name) {
  const taken = await fsOps.readdir(dir()).catch(() => []);
  const back = taken.includes(name) ? freeName(null, name.slice(0, -EXT.length), taken) : name;
  const r = await moveFile(`${dir()}/.trash/${name}`, `${dir()}/${back}`);
  if (r.code) throw new Error((r.stderr || "couldn't restore it").trim());
  await updateIndex((ix) => {
    const { [name]: was, ...files } = ix.files;
    return { ...ix, files: { ...files, [back]: { ...was, deleted: null, updated: Date.now() } } };
  });
  return back;
}
// Out of the trash for good: the file, its preview and its entry.
export async function deleteForever(name) {
  const { index } = await readIndex(), previewFile = index.files[name]?.preview;
  await fsOps.unlink(`${dir()}/.trash/${name}`).catch(() => {});
  if (previewFile) await fsOps.unlink(`${dir()}/${previewFile}`).catch(() => {});
  await updateIndex((ix) => { const { [name]: _gone, ...files } = ix.files; return { ...ix, files }; });
}
export async function duplicate(name, copy, entry) {
  const raw = await readDrawingText(`${dir()}/${name}`);
  await writeText(`${dir()}/${copy}`, raw ?? "", null);
  await setEntry(copy, { ...entry, title: `${entry.title} copy`, named: true, by: "user", created: Date.now(), updated: Date.now(), pinned: false, preview: undefined, sum: null });
}
export async function create(name, title, repo) {
  await fsOps.mkdir(dir(), { recursive: true }).catch(() => {});
  const doc = { type: "excalidraw", version: 2, source: "herdr-excalidraw", elements: [], appState: { viewBackgroundColor: "#ffffff" }, files: {} };
  await writeTextFile(`${dir()}/${name}`, JSON.stringify(doc, null, 1) + "\n", null);
  await setEntry(name, { title, named: true, by: "user", repos: repo ? [repo] : [], created: Date.now(), updated: Date.now(), pinned: false, tags: [] });
}
