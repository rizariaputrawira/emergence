// Host & OS filesystem operations for files-plus: lazy directory listing, git status cache,
// cross-platform stat/image inspection, atomic file mutations, and external OS open/reveal.
import {
  TEXT_LIMIT,
  fileCategory,
  imageKind,
  tooBigImage,
  svgSize,
  copyName,
  formatBytes,
  joinPath,
  isInsideRoot,
  isDescendantOrSame,
  validateEntryName,
  defaultAppCommand,
  revealCommand,
} from "./lib.js";
import { toExecPath } from "./exec-path.js";
import { NOTEBOOK_LIMIT, notebookTooLarge, parseNotebook, prepareNotebookPlots } from "./notebook.js";

export const PICTURES_FOLDER = "data/files-plus/pictures";
export const TRASH_FOLDER = "data/files-plus/trash";
const SVG_HEAD = 65536;
const T = { timeout: 5000 };
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

export function location(spacesList, panesList, focusedPane) {
  const space = spacesList.find((s) => s.active);
  const pane = focusedPane?.pane ? panesList.find((p) => p.pane === focusedPane.pane) : null;
  const on = focusedPane?.pane === null
    ? (focusedPane.terminal?.includes("/") ? focusedPane.terminal.split("/")[0] : null)
    : space?.machine ?? null;
  return { cwd: pane?.cwd || focusedPane?.cwd || space?.folder, on, space: space?.id };
}

export async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current, exec, windowState) {
  const repo = JSON.stringify([on, root]);
  const now = Date.now();
  for (const [k, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(k);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable =
      scan?.status?.code === 0 &&
      Date.now() < scan.pollAt &&
      (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && windowState()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async (cx2) => {
        await cx2.sleep(25);
        if (!allowInactive && windowState()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec(
            "git",
            ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"],
            { cwd: root, on }
          );
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now();
          const duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue;
    return scan;
  }
  return null;
}

const psQuote = (s) => String(s ?? "").replace(/['‘’‚‛]/g, "$&$&");

export async function listDirectory(path, on, { platform, wsl }, exec) {
  const windowsDirectory = async () => {
    const r = await exec(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" +
          psQuote(path) +
          "'",
      ],
      { on }
    );
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && platform === "windows" && !wsl) return windowsDirectory();
  const script =
    'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try {
    r = await exec("sh", ["-c", script, "files", path], { on });
  } catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0");
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  }
  return out;
}

export async function statFile(fullPath, on, { platform, wsl }, exec) {
  if (!on && platform === "windows" && !wsl) {
    const r = await exec(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "& { param($p) if (-not (Test-Path -LiteralPath $p)) { 'missing' } else { $i = Get-Item -LiteralPath $p -Force; if ($i.PSIsContainer) { 'dir|0|0' } else { 'file|' + $i.Length + '|' + ([int64]([DateTimeOffset]$i.LastWriteTimeUtc).ToUnixTimeSeconds()) } } } '" +
          psQuote(fullPath) +
          "'",
      ],
      T
    ).catch(() => ({ code: 1, stdout: "" }));
    const raw = (r.stdout ?? "").trim();
    if (r.code !== 0 || !raw || raw === "missing") return { exists: false, isFile: false, isDir: false, bytes: 0, mtime: 0 };
    const [kind, b, m] = raw.split("|");
    return { exists: true, isFile: kind === "file", isDir: kind === "dir", bytes: Number(b) || 0, mtime: Number(m) || 0 };
  }
  const py =
    "import os,sys,stat\np=sys.argv[1]\nif not os.path.exists(p): print('missing'); sys.exit(0)\nst=os.stat(p)\nk='dir' if stat.S_ISDIR(st.st_mode) else 'file' if stat.S_ISREG(st.st_mode) else 'other'\nprint(f'{k}|{st.st_size}|{int(st.st_mtime)}')";
  let r = await exec("python3", ["-c", py, fullPath], { on, ...T }).catch(() => null);
  if (!r || r.code !== 0) {
    const flag = platform === "macos" ? ["-f", "%HT|%z|%m"] : ["-c", "%F|%s|%Y"];
    r = await exec("stat", [...flag, "--", fullPath], { on, ...T }).catch(() => ({ code: 1, stdout: "" }));
    if (r.code !== 0) return { exists: false, isFile: false, isDir: false, bytes: 0, mtime: 0 };
    const [t, b, m] = (r.stdout ?? "").trim().split("|");
    const isFile = t === "Regular File" || t === "regular file" || t === "regular empty file";
    const isDir = t === "Directory" || t === "directory";
    return { exists: true, isFile, isDir, bytes: Number(b) || 0, mtime: Number(m) || 0 };
  }
  const raw = (r.stdout ?? "").trim();
  if (!raw || raw === "missing") return { exists: false, isFile: false, isDir: false, bytes: 0, mtime: 0 };
  const [kind, b, m] = raw.split("|");
  return { exists: true, isFile: kind === "file", isDir: kind === "dir", bytes: Number(b) || 0, mtime: Number(m) || 0 };
}

const IMAGE_DIMS_PY = `import struct,sys
p=sys.argv[1]
with open(p,'rb') as f: d=f.read(65536)
if d[:8]==b'\\x89PNG\\r\\n\\x1a\\n' and len(d)>=24:
 w,h=struct.unpack('>II',d[16:24]); print(f'{w}|{h}')
elif d[:6] in (b'GIF87a',b'GIF89a') and len(d)>=10:
 w,h=struct.unpack('<HH',d[6:10]); print(f'{w}|{h}')
elif d[:4]==b'RIFF' and d[8:12]==b'WEBP' and len(d)>=30:
 c=d[12:16]
 if c==b'VP8 ': w,h=struct.unpack('<HH',d[26:30]); print(f'{w&0x3fff}|{h&0x3fff}')
 elif c==b'VP8L': b0,b1,b2,b3=d[21:25]; print(f'{(b0|((b1&0x3f)<<8))+1}|{(b1>>6)|(b2<<2)|((b3&0xf)<<10)+1}')
 elif c==b'VP8X': w=int.from_bytes(d[24:27],'little')+1; h=int.from_bytes(d[27:30],'little')+1; print(f'{w}|{h}')
elif d[:2]==b'\\xff\\xd8':
 i=2
 while i+4<len(d):
  if d[i]!=0xff: i+=1; continue
  m=d[i+1]
  if m in (0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf) and i+9<=len(d):
   h,w=struct.unpack('>HH',d[i+5:i+9]); print(f'{w}|{h}'); break
  if m in (0xd8,0xd9) or 0xd0<=m<=0xd7: i+=2; continue
  ln=struct.unpack('>H',d[i+2:i+4])[0]; i+=2+ln`;

async function measureImageDims(fullPath, kind, { exec, platform, wsl, on }) {
  if (kind === "svg") {
    if (!on && platform === "windows" && !wsl) {
      const r = await exec("powershell", ["-NoProfile", "-Command", `& { param($p) Get-Content -LiteralPath $p -Raw -TotalCount 200 } '${psQuote(fullPath)}'`], T).catch(() => ({}));
      return svgSize(r?.stdout);
    }
    const r = await exec("head", ["-c", String(SVG_HEAD), "--", fullPath], { on, ...T }).catch(() => ({}));
    return svgSize(r?.stdout);
  }
  if (!on && platform === "windows" && !wsl) {
    const r = await exec(
      "powershell",
      ["-NoProfile", "-Command", `& { param($p) Add-Type -AssemblyName System.Drawing; $img=[System.Drawing.Image]::FromFile($p); Write-Output ($img.Width.ToString()+'|'+$img.Height.ToString()); $img.Dispose() } '${psQuote(fullPath)}'`],
      T
    ).catch(() => null);
    const [w, h] = (r?.stdout ?? "").trim().split("|").map(Number);
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  const py = await exec("python3", ["-c", IMAGE_DIMS_PY, fullPath], { on, ...T }).catch(() => null);
  const [pw, ph] = (py?.stdout ?? "").trim().split("|").map(Number);
  if (pw > 0 && ph > 0) return { width: pw, height: ph };
  if (platform === "macos") {
    const sips = await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", fullPath], { on, ...T }).catch(() => null);
    if (sips?.code === 0) {
      const w = Number(/pixelWidth:\s*(\d+)/.exec(sips.stdout ?? "")?.[1]);
      const h = Number(/pixelHeight:\s*(\d+)/.exec(sips.stdout ?? "")?.[1]);
      if (w > 0 && h > 0) return { width: w, height: h };
    }
  }
  return null;
}

export async function inspectAndCopyImage(fullPath, kind, { exec, appHome, platform, wsl, on }) {
  if (on) return { error: "Image preview is available for local workspaces only", image: { kind } };
  const st = await statFile(fullPath, on, { platform, wsl }, exec);
  if (!st.exists) return { error: "This file is no longer available" };
  if (!st.isFile) return { error: "Not a regular file" };
  if (tooBigImage(kind, st.bytes)) return { error: `Image is too large (${formatBytes(st.bytes)})`, image: { kind, bytes: st.bytes } };
  const dims = await measureImageDims(fullPath, kind, { exec, platform, wsl, on });
  if (!dims) return { error: "Cannot read image dimensions", image: { kind, bytes: st.bytes } };
  if (tooBigImage(kind, st.bytes, dims)) return { error: `Image dimensions too large (${dims.width} × ${dims.height})`, image: { kind, ...dims, bytes: st.bytes } };

  const name = copyName(fullPath, st.mtime, st.bytes, kind);
  const homeDir = toExecPath(appHome(), { wsl, platform });
  const dir = joinPath(homeDir, PICTURES_FOLDER);
  const dst = joinPath(dir, name);
  if (platform === "windows" && !wsl) {
    const cp = await exec(
      "powershell",
      ["-NoProfile", "-Command", `& { param($s,$d,$dir) New-Item -ItemType Directory -Force -Path $dir | Out-Null; Copy-Item -LiteralPath $s -Destination $d -Force } '${psQuote(fullPath)}' '${psQuote(dst)}' '${psQuote(dir)}'`],
      T
    ).catch((e) => ({ code: 1, stderr: String(e) }));
    if (cp.code !== 0) return { error: "Could not prepare image preview", image: { kind, ...dims, bytes: st.bytes } };
  } else {
    await exec("mkdir", ["-p", dir], T).catch(() => ({}));
    const cp = await exec("cp", ["--", fullPath, dst], T).catch((e) => ({ code: 1, stderr: String(e) }));
    if (cp.code !== 0) return { error: "Could not prepare image preview", image: { kind, ...dims, bytes: st.bytes } };
  }
  return {
    image: {
      kind,
      ...dims,
      bytes: st.bytes,
      src: `${PICTURES_FOLDER}/${name}`,
      copy: dst,
    },
  };
}

export async function dropImageCopies(exec, copies, { platform, wsl } = {}) {
  const list = (copies ?? []).filter(Boolean);
  if (!list.length) return;
  if (platform === "windows" && !wsl) {
    for (const c of list) {
      await exec("powershell", ["-NoProfile", "-Command", `& { param($p) Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue } '${psQuote(c)}'`], T).catch(() => {});
    }
    return;
  }
  await exec("rm", ["-f", "--", ...list], T).catch(() => {});
}

async function loadNotebook(fullPath, { on, exec, appHome, platform, wsl }) {
  const st = await statFile(fullPath, on, { platform, wsl }, exec);
  if (!st.exists) return { kind: "error", reason: "This file is no longer available" };
  if (!st.isFile) return { kind: "error", reason: "Not a regular file" };
  const incompatible = (reason) => ({ kind: "incompatible", reason, bytes: st.bytes });
  const tooLarge = () => incompatible("Notebook exceeds the 4 MiB limit");
  if (st.bytes > NOTEBOOK_LIMIT) return tooLarge();

  // Bound the actual read as well as the stat check: the file may have changed.
  const limit = NOTEBOOK_LIMIT + 1;
  const result = await (!on && platform === "windows" && !wsl
    ? exec("powershell", ["-NoProfile", "-Command",
      `& { param($p) $r = [IO.BinaryReader]::new([IO.File]::OpenRead($p)); try { $b = $r.ReadBytes(${limit}); [Console]::OpenStandardOutput().Write($b, 0, $b.Length) } finally { $r.Dispose() } } '${psQuote(fullPath)}'`], T)
    : exec("head", ["-c", String(limit), "--", fullPath], { on, ...T })).catch(() => null);
  if (result?.code !== 0) return incompatible("Cannot read this notebook");
  const raw = result.stdout ?? "";
  if (notebookTooLarge(raw)) return tooLarge();
  const book = parseNotebook(raw);
  return {
    kind: "notebook",
    bytes: st.bytes,
    text: raw,
    notebook: book ? await prepareNotebookPlots(book, appHome()) : null,
    reason: book ? null : "Invalid or unsupported Jupyter notebook (expected nbformat 4)",
  };
}

export async function loadTabContent(root, relPath, { on, exec, readTextFile, appHome, platform, wsl }) {
  const fullPath = joinPath(root, relPath);
  const category = fileCategory(relPath);
  if (category === "notebook") return loadNotebook(fullPath, { on, exec, appHome, platform, wsl });
  const imgKind = imageKind(relPath);

  if (category === "binary") {
    const st = await statFile(fullPath, on, { platform, wsl }, exec);
    if (!st.exists) return { kind: "error", reason: "This file is no longer available" };
    return {
      kind: "incompatible",
      reason: "Binary file · cannot be displayed in the editor",
      bytes: st.bytes,
    };
  }

  if (category === "image") {
    const pic = await inspectAndCopyImage(fullPath, imgKind, { exec, appHome, platform, wsl, on });
    if (pic.error) {
      return {
        kind: "incompatible",
        reason: pic.error,
        bytes: pic.image?.bytes ?? 0,
        image: pic.image ?? null,
      };
    }
    return { kind: "image", image: pic.image, bytes: pic.image.bytes };
  }

  if (category === "svg") {
    const pic = await inspectAndCopyImage(fullPath, "svg", { exec, appHome, platform, wsl, on });
    let text = null;
    try {
      text = await readTextFile(fullPath, { on });
    } catch {}
    if (pic.error && text === null) {
      return { kind: "incompatible", reason: pic.error, bytes: pic.image?.bytes ?? 0 };
    }
    return {
      kind: "svg",
      image: pic.image ?? null,
      text: text && !text.includes("\0") ? text : null,
      bytes: pic.image?.bytes ?? text?.length ?? 0,
      reason: pic.error ?? null,
    };
  }

  // "text" or "md"
  const st = await statFile(fullPath, on, { platform, wsl }, exec);
  if (st.exists && st.bytes > TEXT_LIMIT) {
    return {
      kind: "incompatible",
      reason: `File is ${formatBytes(st.bytes)} (larger than 1 MB limit) · cannot be opened in the editor`,
      bytes: st.bytes,
    };
  }

  let text = null;
  try {
    text = await readTextFile(fullPath, { on });
  } catch {
    return {
      kind: "incompatible",
      reason: "Cannot read this file in the editor",
      bytes: st.bytes ?? 0,
    };
  }
  if (text === null) return { kind: "error", reason: "This file is no longer available" };
  if (text.includes("\0")) {
    return {
      kind: "incompatible",
      reason: "Binary file · cannot be displayed in the editor",
      bytes: st.bytes || text.length,
    };
  }
  return { kind: category, text, bytes: st.bytes || text.length };
}

export async function createFile(root, relPath, { platform, wsl, exec, writeTextFile }) {
  const v = validateEntryName(relPath, { allowNested: true });
  if (v.error) return { error: v.error };
  if (!isInsideRoot(root, v.name)) return { error: "Invalid path" };
  const fullPath = joinPath(root, v.name);
  const st = await statFile(fullPath, null, { platform, wsl }, exec);
  if (st.exists) return { error: "A file or folder with that name already exists" };
  const parent = fullPath.slice(0, fullPath.lastIndexOf(v.name.includes("/") && !fullPath.includes("\\") ? "/" : fullPath.includes("\\") ? "\\" : "/"));
  if (parent && parent !== root) {
    if (platform === "windows" && !wsl) {
      await exec("powershell", ["-NoProfile", "-Command", `& { param($d) New-Item -ItemType Directory -Force -Path $d | Out-Null } '${psQuote(parent)}'`], T).catch(() => {});
    } else {
      await exec("mkdir", ["-p", "--", parent], T).catch(() => {});
    }
  }
  try {
    await writeTextFile(fullPath, "", null);
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
  return { path: v.name };
}

export async function createFolder(root, relPath, { platform, wsl, exec }) {
  const v = validateEntryName(relPath, { allowNested: true });
  if (v.error) return { error: v.error };
  if (!isInsideRoot(root, v.name)) return { error: "Invalid path" };
  const fullPath = joinPath(root, v.name);
  const st = await statFile(fullPath, null, { platform, wsl }, exec);
  if (st.exists) return { error: "A file or folder with that name already exists" };
  if (platform === "windows" && !wsl) {
    const r = await exec("powershell", ["-NoProfile", "-Command", `& { param($d) New-Item -ItemType Directory -Force -Path $d | Out-Null } '${psQuote(fullPath)}'`], T);
    if (r.code !== 0) return { error: r.stderr || "Could not create folder" };
  } else {
    const r = await exec("mkdir", ["-p", "--", fullPath], T);
    if (r.code !== 0) return { error: r.stderr || "Could not create folder" };
  }
  return { path: v.name };
}

export async function renameEntry(root, oldRel, newName, { platform, wsl, exec }) {
  const v = validateEntryName(newName, { allowNested: false });
  if (v.error) return { error: v.error };
  const slash = oldRel.lastIndexOf("/");
  const newRel = slash > 0 ? `${oldRel.slice(0, slash)}/${v.name}` : v.name;
  if (!isInsideRoot(root, oldRel) || !isInsideRoot(root, newRel)) return { error: "Invalid path" };
  const src = joinPath(root, oldRel);
  const dst = joinPath(root, newRel);
  if (src === dst) return { path: newRel };
  const st = await statFile(dst, null, { platform, wsl }, exec);
  if (st.exists) return { error: "An entry with that name already exists" };
  if (platform === "windows" && !wsl) {
    const r = await exec("powershell", ["-NoProfile", "-Command", `& { param($s,$d) Rename-Item -LiteralPath $s -NewName $d -ErrorAction Stop } '${psQuote(src)}' '${psQuote(v.name)}'`], T);
    if (r.code !== 0) return { error: r.stderr || "Could not rename entry" };
  } else {
    const r = await exec("mv", ["--", src, dst], T);
    if (r.code !== 0) return { error: r.stderr || "Could not rename entry" };
  }
  return { path: newRel };
}

export async function deleteEntry(root, relPath, { platform, wsl, exec }) {
  if (!isInsideRoot(root, relPath)) return { error: "Invalid path" };
  const fullPath = joinPath(root, relPath);
  if (fullPath === root) return { error: "Cannot delete workspace root" };
  if (platform === "windows" && !wsl) {
    const r = await exec("powershell", ["-NoProfile", "-Command", `& { param($p) Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop } '${psQuote(fullPath)}'`], T);
    if (r.code !== 0) return { error: r.stderr || "Could not delete entry" };
  } else {
    const r = await exec("rm", ["-rf", "--", fullPath], T);
    if (r.code !== 0) return { error: r.stderr || "Could not delete entry" };
  }
  return { ok: true };
}

export async function openInDefaultApp(fullPath, { platform, wsl, exec }) {
  const { cmd, args } = defaultAppCommand(fullPath, { platform, wsl });
  const r = await exec(cmd, args, T);
  if (r.code !== 0) return { error: r.stderr || `Failed to open with ${cmd}` };
  return { ok: true };
}

export async function revealInFileManager(fullPath, { platform, wsl, isDir, exec }) {
  const { cmd, args, allowExitOne } = revealCommand(fullPath, { platform, wsl, isDir });
  const r = await exec(cmd, args, { timeout: 10000 });
  if (r.code !== 0 && !(allowExitOne && r.code === 1 && !r.stderr?.trim())) {
    return { error: r.stderr || `Failed to reveal with ${cmd}` };
  }
  return { ok: true };
}

async function ensureParentDir(fullPath, { platform, wsl, exec }) {
  const sepIdx = Math.max(fullPath.lastIndexOf("/"), fullPath.lastIndexOf("\\"));
  if (sepIdx <= 0) return;
  const parent = fullPath.slice(0, sepIdx);
  if (platform === "windows" && !wsl) {
    await exec(
      "powershell",
      ["-NoProfile", "-Command", `& { param($d) New-Item -ItemType Directory -Force -Path $d | Out-Null } '${psQuote(parent)}'`],
      T
    ).catch(() => {});
  } else {
    await exec("mkdir", ["-p", "--", parent], T).catch(() => {});
  }
}

export async function moveEntry(root, oldRel, newRel, { platform, wsl, exec }) {
  if (!isInsideRoot(root, oldRel) || !isInsideRoot(root, newRel)) return { error: "Invalid path" };
  if (oldRel === newRel) return { path: newRel, noop: true };
  if (isDescendantOrSame(oldRel, newRel)) return { error: "Cannot move a folder into itself" };
  const src = joinPath(root, oldRel);
  const dst = joinPath(root, newRel);
  const srcSt = await statFile(src, null, { platform, wsl }, exec);
  if (!srcSt.exists) return { error: "Source no longer exists" };
  const dstSt = await statFile(dst, null, { platform, wsl }, exec);
  if (dstSt.exists) return { error: "An entry with that name already exists" };
  await ensureParentDir(dst, { platform, wsl, exec });
  if (platform === "windows" && !wsl) {
    const r = await exec(
      "powershell",
      ["-NoProfile", "-Command", `& { param($s,$d) Move-Item -LiteralPath $s -Destination $d -ErrorAction Stop } '${psQuote(src)}' '${psQuote(dst)}'`],
      T
    );
    if (r.code !== 0) return { error: r.stderr || "Could not move entry" };
  } else {
    const r = await exec("mv", ["--", src, dst], T);
    if (r.code !== 0) return { error: r.stderr || "Could not move entry" };
  }
  return { path: newRel };
}

export async function copyEntry(root, srcRel, dstRel, { platform, wsl, exec }) {
  if (!isInsideRoot(root, srcRel) || !isInsideRoot(root, dstRel)) return { error: "Invalid path" };
  if (isDescendantOrSame(srcRel, dstRel)) return { error: "Cannot copy a folder into itself" };
  const src = joinPath(root, srcRel);
  const dst = joinPath(root, dstRel);
  const srcSt = await statFile(src, null, { platform, wsl }, exec);
  if (!srcSt.exists) return { error: "Source no longer exists" };
  const dstSt = await statFile(dst, null, { platform, wsl }, exec);
  if (dstSt.exists) return { error: "An entry with that name already exists" };
  await ensureParentDir(dst, { platform, wsl, exec });
  if (platform === "windows" && !wsl) {
    const r = await exec(
      "powershell",
      ["-NoProfile", "-Command", `& { param($s,$d) Copy-Item -LiteralPath $s -Destination $d -Recurse -ErrorAction Stop } '${psQuote(src)}' '${psQuote(dst)}'`],
      T
    );
    if (r.code !== 0) return { error: r.stderr || "Could not copy entry" };
  } else {
    const r = await exec("cp", ["-RP", "--", src, dst], T);
    if (r.code !== 0) return { error: r.stderr || "Could not copy entry" };
  }
  return { path: dstRel };
}

export async function stashEntry(root, relPath, stashId, { platform, wsl, exec, appHome }) {
  if (!isInsideRoot(root, relPath)) return { error: "Invalid path" };
  const fullPath = joinPath(root, relPath);
  if (fullPath === root) return { error: "Cannot trash workspace root" };
  const st = await statFile(fullPath, null, { platform, wsl }, exec);
  if (!st.exists) return { error: "This entry no longer exists" };
  const homeDir = toExecPath(appHome(), { wsl, platform });
  const trashDir = joinPath(homeDir, TRASH_FOLDER);
  const stashPath = joinPath(trashDir, stashId);
  if (platform === "windows" && !wsl) {
    const cmd = `& { param($s,$d,$dir) New-Item -ItemType Directory -Force -Path $dir | Out-Null; try { Move-Item -LiteralPath $s -Destination $d -ErrorAction Stop } catch { Copy-Item -LiteralPath $s -Destination $d -Recurse -ErrorAction Stop; Remove-Item -LiteralPath $s -Recurse -Force -ErrorAction Stop } } '${psQuote(fullPath)}' '${psQuote(stashPath)}' '${psQuote(trashDir)}'`;
    const r = await exec("powershell", ["-NoProfile", "-Command", cmd], T);
    if (r.code !== 0) return { error: r.stderr || "Could not trash entry" };
  } else {
    await exec("mkdir", ["-p", "--", trashDir], T).catch(() => {});
    const r = await exec("mv", ["--", fullPath, stashPath], T);
    if (r.code !== 0) return { error: r.stderr || "Could not trash entry" };
  }
  return { stashPath };
}

export async function restoreStash(stashPath, root, relPath, { platform, wsl, exec }) {
  if (!stashPath || !isInsideRoot(root, relPath)) return { error: "Invalid restore target" };
  const dst = joinPath(root, relPath);
  const dstSt = await statFile(dst, null, { platform, wsl }, exec);
  if (dstSt.exists) return { error: "An entry with that name already exists" };
  await ensureParentDir(dst, { platform, wsl, exec });
  if (platform === "windows" && !wsl) {
    const cmd = `& { param($s,$d) try { Move-Item -LiteralPath $s -Destination $d -ErrorAction Stop } catch { Copy-Item -LiteralPath $s -Destination $d -Recurse -ErrorAction Stop; Remove-Item -LiteralPath $s -Recurse -Force -ErrorAction Stop } } '${psQuote(stashPath)}' '${psQuote(dst)}'`;
    const r = await exec("powershell", ["-NoProfile", "-Command", cmd], T);
    if (r.code !== 0) return { error: r.stderr || "Could not restore entry" };
  } else {
    const r = await exec("mv", ["--", stashPath, dst], T);
    if (r.code !== 0) return { error: r.stderr || "Could not restore entry" };
  }
  return { path: relPath };
}

export async function dropTrashStashes(exec, stashPaths, { platform, wsl } = {}) {
  const list = (stashPaths ?? []).filter(Boolean);
  if (!list.length) return;
  if (platform === "windows" && !wsl) {
    for (const p of list) {
      await exec(
        "powershell",
        ["-NoProfile", "-Command", `& { param($p) Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue } '${psQuote(p)}'`],
        T
      ).catch(() => {});
    }
    return;
  }
  await exec("rm", ["-rf", "--", ...list], T).catch(() => {});
}
