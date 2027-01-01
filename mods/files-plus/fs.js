// Host & OS filesystem operations for files-plus: lazy directory listing, git status cache,
// cross-platform stat/image inspection, atomic file mutations, and external OS open/reveal.
import {
  TEXT_LIMIT,
  IMAGE_MAX,
  PIXELS_MAX,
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
import { pythonCmd, toExecPath } from "./exec-path.js";
import { NOTEBOOK_LIMIT, notebookTooLarge, parseNotebook, prepareNotebookPlots } from "./notebook.js";
import { WINDOWS_FILE_ID } from "./windows-clipboard.js";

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

const IMAGE_DIMS_PY = String.raw`import struct,sys
def dimensions(d):
 if len(d)>=33 and d[:16]==b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR':
  return 'png',*struct.unpack('>II',d[16:24])
 if d[:6] in (b'GIF87a',b'GIF89a') and len(d)>=13:
  return 'gif',*struct.unpack('<HH',d[6:10])
 if d[:4]==b'RIFF' and d[8:12]==b'WEBP' and len(d)>=25:
  c=d[12:16]
  if c==b'VP8 ' and len(d)>=30 and d[23:26]==b'\x9d\x01\x2a':
   w,h=struct.unpack('<HH',d[26:30]); return 'webp',w&0x3fff,h&0x3fff
  if c==b'VP8L' and d[20]==0x2f:
   bits=int.from_bytes(d[21:25],'little'); return 'webp',(bits&0x3fff)+1,((bits>>14)&0x3fff)+1
  if c==b'VP8X' and len(d)>=30:
   return 'webp',int.from_bytes(d[24:27],'little')+1,int.from_bytes(d[27:30],'little')+1
 if d[:2]==b'\xff\xd8':
  i=2
  while i+4<=len(d) and d[i]==0xff:
   i+=1
   if d[i]==0xff: continue
   m=d[i]; i+=1
   if m in (0xda,0xd9,0): break
   if m in (1,0xd8) or 0xd0<=m<=0xd7: continue
   ln=struct.unpack('>H',d[i:i+2])[0]
   if ln<2: break
   if m in (0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf) and ln>=8 and i+ln<=len(d):
    h,w=struct.unpack('>HH',d[i+3:i+7]); return 'jpeg',w,h
   i+=ln
 return None`;

const HTML_IMAGES_PY = IMAGE_DIMS_PY + String.raw`
import json,os,re,stat
root,dest,prefix,remaining,requests=sys.argv[1:]
root=os.path.realpath(root)
remaining=int(remaining)
os.makedirs(dest,exist_ok=True)
win=os.name=='nt'
def safe_parts(rel):
 parts=rel.split('/')
 for p in parts:
  if p in ('','.','..') or re.search(r'[\\:\x00-\x1f\x7f-\x9f]',p):
   raise ValueError('unsafe path')
  if win and (p.endswith(('.', ' ')) or re.fullmatch(r'(?i:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])',p.split('.')[0].rstrip(' '))):
   raise ValueError('reserved path')
 return parts
def check_components(parts):
 p=root
 for part in parts:
  p=os.path.join(p,part)
  s=os.lstat(p)
  if stat.S_ISLNK(s.st_mode) or getattr(s,'st_file_attributes',0)&1024:
   raise ValueError('redirected path')
 if not stat.S_ISREG(s.st_mode):
  raise ValueError('not a regular file')
 return p
def open_source(parts):
 if win:
  p=check_components(parts)
  return os.open(p,os.O_RDONLY|os.O_BINARY)
 flags=os.O_RDONLY|os.O_NOFOLLOW
 parent=os.open(root,flags|os.O_DIRECTORY)
 try:
  for part in parts[:-1]:
   child=os.open(part,flags|os.O_DIRECTORY,dir_fd=parent)
   os.close(parent)
   parent=child
  return os.open(parts[-1],flags|os.O_NONBLOCK,dir_fd=parent)
 finally:
  os.close(parent)
def check_handle(fd,parts):
 import ctypes,msvcrt
 from ctypes import wintypes
 getpath=ctypes.windll.kernel32.GetFinalPathNameByHandleW
 getpath.argtypes=(wintypes.HANDLE,wintypes.LPWSTR,wintypes.DWORD,wintypes.DWORD)
 getpath.restype=wintypes.DWORD
 buf=ctypes.create_unicode_buffer(32768)
 n=getpath(msvcrt.get_osfhandle(fd),buf,len(buf),0)
 if not 0<n<len(buf):
  raise ValueError('unresolved handle')
 p=buf.value
 if p.startswith('\\\\?\\UNC\\'): p='\\\\'+p[8:]
 elif p.startswith('\\\\?\\'): p=p[4:]
 expected=check_components(parts)
 if os.path.normcase(p)!=os.path.normcase(expected) or os.path.normcase(os.path.commonpath([root,p]))!=os.path.normcase(root):
  raise ValueError('outside workspace')
result=[]
for index,rel,kind,count in json.loads(requests):
 item=None
 try:
  parts=safe_parts(rel)
  with os.fdopen(open_source(parts),'rb') as f:
   s=os.fstat(f.fileno())
   if not stat.S_ISREG(s.st_mode) or not 0<s.st_size<=${IMAGE_MAX}:
    raise ValueError('not a bounded regular file')
   if win: check_handle(f.fileno(),parts)
   head=f.read(65536)
   detected=dimensions(head)
   if not detected or detected[0]!=kind:
    raise ValueError('unexpected image type')
   _,w,h=detected
   pixels=w*h
   if min(w,h)<=0 or pixels>${PIXELS_MAX} or pixels*count>remaining:
    raise ValueError('too many pixels')
   tail=f.read(${IMAGE_MAX}+1-len(head))
   if len(head)+len(tail)>${IMAGE_MAX}:
    raise ValueError('image grew')
  name=f'{prefix}-{index}.{kind}'
  with open(os.path.join(dest,name),'xb') as out:
   out.write(head)
   out.write(tail)
  remaining-=pixels*count
  item=[w,h,'${PICTURES_FOLDER}/'+name]
 except (OSError,ValueError,OverflowError,struct.error):
  pass
 result.append(item)
print(json.dumps(result))`;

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
  const py = await exec("python3", ["-c", `${IMAGE_DIMS_PY}
with open(sys.argv[1],'rb') as f: info=dimensions(f.read(65536))
if info: print(f'{info[1]}|{info[2]}')`, fullPath], { on, ...T }).catch(() => null);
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

// The caller owns the reserved names immediately, even if exec times out after writing a copy.
export function prepareHtmlImages(blocks, { root, on, exec, appHome, platform, wsl }) {
  const copies = [];
  const opts = { platform, wsl };
  const result = (async () => {
    const images = new Map();
    if (on || !root) return images;
    const requests = new Map();
    for (const { src } of blocks) {
      if (!src || !isInsideRoot(root, src)) continue;
      const kind = imageKind(src);
      if (!["png", "jpeg", "gif", "webp"].includes(kind)) continue;
      const entry = requests.get(src);
      if (entry) entry[3]++;
      else requests.set(src, [requests.size, src, kind, 1]);
    }
    if (!requests.size) return images;
    const home = toExecPath(appHome(), opts);
    if (!home) return images;
    const dir = joinPath(home, PICTURES_FOLDER);
    const prefix = `html-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const execRoot = toExecPath(root, opts);
    let remaining = 16e6, batch = [], entries = [], length = 0;
    // JSON escapes non-ASCII so its length bounds argv size in either execution mode.
    const maxArgs = 16384 - HTML_IMAGES_PY.length * 3 - (execRoot.length + dir.length) * 3 - 128;
    async function send() {
      const paths = entries.map(([i, , kind]) => joinPath(dir, `${prefix}-${i}.${kind}`));
      copies.push(...paths);
      const output = await exec(pythonCmd(opts), ["-I", "-c", HTML_IMAGES_PY, execRoot, dir, prefix, String(remaining), `[${batch.join(",")}]`], T).catch(() => null);
      let rows;
      try { if (output?.code === 0) rows = JSON.parse(output.stdout); } catch {}
      const failed = [];
      for (const [j, [i, src, kind, count]] of entries.entries()) {
        const row = rows?.[j];
        const name = `${PICTURES_FOLDER}/${prefix}-${i}.${kind}`;
        if (Array.isArray(row) && row[2] === name && Number.isInteger(row[0]) && Number.isInteger(row[1])
          && row[0] > 0 && row[1] > 0 && row[0] * row[1] * count <= remaining) {
          const [width, height] = row;
          remaining -= width * height * count;
          images.set(src, { width, height, src: name });
        } else failed.push(paths[j]);
      }
      await dropImageCopies(exec, failed, opts);
      batch = []; entries = []; length = 0;
    }
    for (const entry of requests.values()) {
      const json = JSON.stringify(entry).replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
      if (json.length + 1 > maxArgs) continue;
      if (length + json.length + 1 > maxArgs) await send();
      batch.push(json);
      entries.push(entry);
      length += json.length + 1;
    }
    if (batch.length) await send();
    return images;
  })();
  return { copies, result };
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

const WINDOWS_CROSS_MOVE = `${WINDOWS_FILE_ID}
function Id($p) {
  if ([IO.File]::Exists($p) -or [IO.Directory]::Exists($p)) { [ClipFs]::Id($p) }
}
function Reserve($p) {
  if (![ClipFs]::CreateDirectory($p,[IntPtr]::Zero)) { throw "Cannot reserve $p" }
}
function RenameExact($from,$to) {
  if ([IO.Directory]::Exists($from)) { [IO.Directory]::Move($from,$to) } else { [IO.File]::Move($from,$to) }
}
function CopyExact($from,$to) {
  $attrs = [IO.File]::GetAttributes($from)
  if ($attrs -band [IO.FileAttributes]::ReparsePoint) { throw "Cannot move a reparse point across volumes: $from" }
  if ($attrs -band [IO.FileAttributes]::Directory) {
    Reserve $to
    foreach ($child in [IO.Directory]::EnumerateFileSystemEntries($from)) {
      CopyExact $child ([IO.Path]::Combine($to,[IO.Path]::GetFileName($child)))
    }
  } else { [IO.File]::Copy($from,$to,$false) }
}
function VerifyExact($from,$to,$hash) {
  $a = [IO.File]::GetAttributes($from); $b = [IO.File]::GetAttributes($to)
  $dir = [IO.FileAttributes]::Directory; $link = [IO.FileAttributes]::ReparsePoint
  if (($a -band $link) -or ($b -band $link) -or ($a -band $dir) -ne ($b -band $dir)) { throw 'Move source changed while staging' }
  if ($a -band $dir) {
    $children = [IO.Directory]::GetFileSystemEntries($from)
    if ($children.Length -ne [IO.Directory]::GetFileSystemEntries($to).Length) { throw 'Move source changed while staging' }
    foreach ($child in $children) { VerifyExact $child ([IO.Path]::Combine($to,[IO.Path]::GetFileName($child))) $hash }
  } else {
    $left = [IO.File]::Open($from,'Open','Read','Read')
    try {
      $right = [IO.File]::Open($to,'Open','Read','Read')
      try {
        if ($left.Length -ne $right.Length -or
            [Convert]::ToBase64String($hash.ComputeHash($left)) -cne [Convert]::ToBase64String($hash.ComputeHash($right))) {
          throw 'Move source changed while staging'
        }
      } finally { $right.Dispose() }
    } finally { $left.Dispose() }
  }
}
$s = [IO.Path]::GetFullPath($s); $d = [IO.Path]::GetFullPath($d)
$holding = [IO.Path]::Combine([IO.Path]::GetDirectoryName($s), '.files-move-source-' + $id)
$writing = [IO.Path]::Combine([IO.Path]::GetDirectoryName($d), '.files-move-dest-' + $id)
$original = [IO.Path]::Combine($holding,'entry')
$staged = [IO.Path]::Combine($writing,'entry')
if ($action -eq 'prepare') {
  $sourceId = [ClipFs]::Id($s)
  Reserve $writing
  try {
    CopyExact $s $staged
    if ((Id $s) -cne $sourceId) { throw 'Move source changed while copying' }
    $proof = $sourceId + '|' + [ClipFs]::Id($writing) + '|' + [ClipFs]::Id($staged)
    Write-Output $proof
  } catch {
    try { [IO.Directory]::Delete($writing,$true) } catch {}
    throw
  }
  return
}
$sourceId,$stageId,$entryId = $proof.Split('|')
if ((Id $writing) -cne $stageId) { throw 'Move staging identity changed' }
if ($action -eq 'publish') {
  if ((Id $s) -cne $sourceId -or (Id $staged) -cne $entryId) { throw 'Move source or staged entry changed' }
  Reserve $holding
  RenameExact $s $original
  # The source stayed writable during the long copy. Check the parked bytes
  # before publication so an in-place save or new child can't be lost.
  $hash = [Security.Cryptography.SHA256]::Create()
  try { VerifyExact $original $staged $hash } finally { $hash.Dispose() }
  RenameExact $staged $d
  Write-Output 'published'
  return
}
if ($action -eq 'recover') {
  $stagedId = Id $staged
  if ($stagedId -ceq $entryId) {
    if ((Id $original) -ceq $sourceId -and !(Id $s)) { RenameExact $original $s }
    if ((Id $s) -cne $sourceId -or (Id $original)) { throw 'Could not restore original move source' }
    Write-Output 'unpublished'
  } elseif (!$stagedId -and (Id $d) -ceq $entryId -and (Id $original) -ceq $sourceId) {
    Write-Output 'published'
  } else { throw 'Could not verify move outcome' }
  return
}
if ($action -eq 'cleanup-published') {
  if ((Id $d) -cne $entryId -or (Id $original) -cne $sourceId -or (Id $staged)) { throw 'Temporary move ownership changed' }
  [IO.Directory]::Delete($writing,$false)
  [IO.Directory]::Delete($holding,$true)
} else {
  if ((Id $s) -cne $sourceId -or (Id $original) -or (Id $staged) -cne $entryId) { throw 'Temporary move ownership changed' }
  [IO.Directory]::Delete($writing,$true)
  if (Id $holding) { [IO.Directory]::Delete($holding,$false) }
}
`;

async function crossVolumeWindowsMove(src, dst, exec) {
  // Copy while the original is still visible. Publication and retirement are
  // separate processes: loss of the latter cannot turn a move into a failure.
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const places = [
    `${src.slice(0, Math.max(src.lastIndexOf("/"), src.lastIndexOf("\\")) + 1)}.files-move-source-${id}`,
    `${dst.slice(0, Math.max(dst.lastIndexOf("/"), dst.lastIndexOf("\\")) + 1)}.files-move-dest-${id}`,
  ].join(" and ");
  const call = async (action, proof = "") => {
    const inputs = [src, dst, id, action, proof].map((arg) => `'${psQuote(arg)}'`).join(" ");
    const cmd = `& { param($s,$d,$id,$action,$proof) $ErrorActionPreference='Stop'\n${WINDOWS_CROSS_MOVE}\n} ${inputs}`;
    const res = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", cmd], { timeout: 300000 });
    if (res.code !== 0) throw new Error(res.stderr || "Windows move helper did not respond");
    return res.stdout?.trim();
  };
  let proof;
  try {
    proof = await call("prepare");
    if (!/^(?:[0-9a-f]{8}:[0-9a-f]{16}\|){2}[0-9a-f]{8}:[0-9a-f]{16}$/.test(proof)) throw new Error("Unverified move staging identity");
  } catch (error) {
    return { code: 1, stderr: `${error.message}; original not moved. Temporary data, if any: ${places}` };
  }
  let state, problem;
  try {
    state = await call("publish", proof);
    if (state !== "published") throw new Error("No publication receipt");
  } catch (error) {
    problem = error;
    try { state = await call("recover", proof); }
    catch (recovery) {
      return { code: 1, stderr: `Move outcome uncertain: ${recovery.message}. Inspect ${places} before retrying.` };
    }
  }
  if (state !== "published" && state !== "unpublished") {
    return { code: 1, stderr: `Move outcome uncertain. Inspect ${places} before retrying.` };
  }
  let warning;
  try { await call(state === "published" ? "cleanup-published" : "cleanup-unpublished", proof); }
  catch (error) { warning = `${places}: ${error.message}`; }
  if (state === "published") return { code: 0, stdout: warning };
  return { code: 1, stderr: warning ? `${problem.message}; couldn't clean ${warning}` : problem.message };
}

function windowsVolumeRoot(path) {
  const normalized = path.replaceAll("/", "\\")
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\(?=[a-z]:)/i, "");
  return /^(?:[a-z]:|\\\\[^\\]+\\[^\\]+)/i.exec(normalized)?.[0].toLowerCase();
}

// A destination directory is a conflict, not a container into which to move.
async function moveWithoutReplace(src, dst, { platform, wsl, exec }) {
  if (platform === "windows" && !wsl) {
    if (windowsVolumeRoot(src) !== windowsVolumeRoot(dst)) {
      return crossVolumeWindowsMove(src, dst, exec);
    }
    const cmd = `& { param($s,$d)
      $ErrorActionPreference = 'Stop'
      if ([IO.Directory]::Exists($s)) { [IO.Directory]::Move($s,$d) } else { [IO.File]::Move($s,$d) }
    } '${psQuote(src)}' '${psQuote(dst)}'`;
    return exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", cmd], T);
  }
  if (platform === "macos" && !wsl) {
    const script = `ObjC.import('Foundation');
function run([source, destination]) {
  const error = Ref();
  if (!$.NSFileManager.defaultManager.moveItemAtPathToPathError($(source), $(destination), error)) {
    throw new Error(ObjC.unwrap(error[0].localizedDescription));
  }
}`;
    return exec("/usr/bin/osascript", ["-l", "JavaScript", "-e", script, src, dst], T);
  }
  const result = await exec("mv", ["-nT", "--", src, dst], T);
  if (result.code === 0 && (await statFile(src, null, { platform, wsl }, exec)).exists) {
    return { code: 1, stderr: "An entry with that name already exists" };
  }
  return result;
}

function completedMove(result, effect, failure) {
  if (result.code !== 0) return { error: result.stderr || failure };
  const cleanupWarning = result.stdout?.trim();
  return cleanupWarning ? { ...effect, cleanupWarning } : effect;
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
  const result = await moveWithoutReplace(src, dst, { platform, wsl, exec });
  return completedMove(result, { path: newRel }, "Could not move entry");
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
  await ensureParentDir(stashPath, { platform, wsl, exec });
  const result = await moveWithoutReplace(fullPath, stashPath, { platform, wsl, exec });
  return completedMove(result, { stashPath }, "Could not trash entry");
}

export async function restoreStash(stashPath, root, relPath, { platform, wsl, exec }) {
  if (!stashPath || !isInsideRoot(root, relPath)) return { error: "Invalid restore target" };
  const dst = joinPath(root, relPath);
  const dstSt = await statFile(dst, null, { platform, wsl }, exec);
  if (dstSt.exists) return { error: "An entry with that name already exists" };
  await ensureParentDir(dst, { platform, wsl, exec });
  const result = await moveWithoutReplace(stashPath, dst, { platform, wsl, exec });
  return completedMove(result, { path: relPath }, "Could not restore entry");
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
