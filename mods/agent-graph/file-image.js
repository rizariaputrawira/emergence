// A picture file shown as a picture wherever the app shows a file: agent-graph's sub-agent Files tab, the Skills
// library's files, a changed picture in Git and PR review. Herdr draws images only from its own folder, so the file is
// checked (a regular file, not too big), measured (sips; an SVG's own text) and copied to <appHome>/<folder> (each mod's
// own, data/<mod>/pictures) under a name of its path and version; whoever copied it deletes it (dropPictures).
// Source of truth: shared/; copies are made by scripts/sync-shared.sh and checked in CI.

export const IMAGE_MAX = 20 * 1048576; // past this, its facts but not the picture: decoding it would stall the window
export const PIXELS_MAX = 50e6; // nor past this many pixels: a small file can decode to gigabytes (4 bytes a pixel)
export const SVG_MAX = 2 * 1048576; // an SVG's text is parsed whole to draw it
// Whether a picture is too big to draw: by its bytes, or once measured (dims), its pixels.
export const tooBig = (kind, bytes, dims) => bytes > (kind === "svg" ? SVG_MAX : IMAGE_MAX) || (dims ? dims.width * dims.height > PIXELS_MAX : false);
const FOLDER = /^data\/[a-z0-9-]+\/pictures$/; // a mod's own folder in Herdr's home, never a path out of it
const KINDS = { png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp", svg: "svg" };
const SVG_HEAD = 65536; // an SVG's size is in its opening tag
const T = { timeout: 5000 };

export const imageKind = (path) => KINDS[/\.([A-Za-z]+)$/.exec(path ?? "")?.[1]?.toLowerCase()] ?? null;

// An SVG's size: its width and height in px (or bare), else its viewBox, else a browser's default; not an SVG, null.
export function svgSize(text) {
  const tag = /<svg\b[^>]*>/i.exec(String(text ?? "").replace(/<!--[\s\S]*?-->/g, ""))?.[0];
  if (!tag) return null;
  const attr = (name) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
  const px = (v) => (/^\s*\d+(\.\d+)?(px)?\s*$/.test(v ?? "") ? parseFloat(v) : null);
  const w = px(attr("width")), h = px(attr("height"));
  if (w > 0 && h > 0) return { width: w, height: h };
  const box = (attr("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (box.length === 4 && box[2] > 0 && box[3] > 0) return { width: box[2], height: box[3] };
  return { width: 300, height: 150 };
}

// `sips -g pixelWidth -g pixelHeight` -> its size, or null.
export function sipsSize(out) {
  const n = (k) => Number(new RegExp(`${k}:\\s*(\\d+)`).exec(out ?? "")?.[1]);
  const width = n("pixelWidth"), height = n("pixelHeight");
  return width > 0 && height > 0 ? { width, height } : null;
}

// Its size inside a box: never enlarged, its shape kept, at least 1px.
export function fitImage(w, h, maxW, maxH) {
  const k = Math.min(1, maxW / w, maxH / h);
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

// How big to draw a picture in a box: a raster one never enlarged (it would blur), an SVG grown to fit, up to SVG_GROW
// times, since a vector stays sharp and an icon's own size is tiny.
const SVG_GROW = 8;
export function pictureSize(pic, maxW, maxH) {
  const k = pic.kind === "svg" ? SVG_GROW : 1;
  return fitImage(pic.width * k, pic.height * k, maxW, maxH);
}

// Behind a picture, its own size: transparent and dark pictures (most charts and diagrams are drawn for a light page)
// show on a near-black window.
export const BACKDROP = "#f4f4f5";

// The copy's name: one per file and version (path, mtime, size), so Herdr never shows a picture it kept from before.
export function copyName(path, mtime, bytes, kind) {
  let h = 0x811c9dc5; // FNV-1a
  for (const ch of `${path}\0${mtime}\0${bytes}`) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return `${h.toString(36)}${bytes.toString(36)}.${kind === "jpeg" ? "jpg" : kind}`;
}

const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.floor(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const imageFacts = (i) => [i.kind.toUpperCase(), i.width && `${i.width} × ${i.height}`, size(i.bytes)].filter(Boolean).join(" · ");

const why = (r) => (r.stderr || r.stdout || "").trim().split("\n").pop().replace(/^[a-z]+: /, "").replace(/^[^:]*: /, "");

const isAbs = (p) => typeof p === "string" && (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p));
const isRegular = (t) => t === "Regular File" || t === "regular file" || t === "regular empty file";

const STAT_PY = "import os,stat,sys;p=sys.argv[1];s=os.stat(p);k='Regular File' if stat.S_ISREG(s.st_mode) else 'Other';print(f'{k}|{s.st_size}|{int(s.st_mtime)}')";
const DIMS_PY = "import struct,sys\np=sys.argv[1]\nwith open(p,'rb') as f: d=f.read(65536)\nif d[:8]==b'\\x89PNG\\r\\n\\x1a\\n' and len(d)>=24: w,h=struct.unpack('>II',d[16:24]); print(f'pixelWidth: {w}\\npixelHeight: {h}')\nelif d[:6] in (b'GIF87a',b'GIF89a') and len(d)>=10: w,h=struct.unpack('<HH',d[6:10]); print(f'pixelWidth: {w}\\npixelHeight: {h}')\nelif d[:4]==b'RIFF' and d[8:12]==b'WEBP' and len(d)>=30:\n c=d[12:16]\n if c==b'VP8 ': w,h=struct.unpack('<HH',d[26:30]); print(f'pixelWidth: {w&0x3fff}\\npixelHeight: {h&0x3fff}')\n elif c==b'VP8L': b0,b1,b2,b3=d[21:25]; print(f'pixelWidth: {(b0|((b1&0x3f)<<8))+1}\\npixelHeight: {((b1>>6)|(b2<<2)|((b3&0xf)<<10))+1}')\n elif c==b'VP8X': w=int.from_bytes(d[24:27],'little')+1; h=int.from_bytes(d[27:30],'little')+1; print(f'pixelWidth: {w}\\npixelHeight: {h}')\nelif d[:2]==b'\\xff\\xd8':\n i=2\n while i+4<len(d):\n  if d[i]!=0xff: i+=1; continue\n  m=d[i+1]\n  if m in (0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf) and i+9<=len(d): h,w=struct.unpack('>HH',d[i+5:i+9]); print(f'pixelWidth: {w}\\npixelHeight: {h}'); break\n  if m in (0xd8,0xd9) or 0xd0<=m<=0xd7: i+=2; continue\n  i+=2+struct.unpack('>H',d[i+2:i+4])[0]";

async function pyExec(exec, code, args, { allowEmpty = false } = {}) {
  for (const py of ["python3", "python"]) {
    const r = await exec(py, ["-c", code, ...args], T).catch(() => null);
    if (r?.code === 0 && (allowEmpty || (r.stdout ?? "").trim())) return r;
  }
  return null;
}

// A picture's size in px: sips (macOS) or Python header parse for raster, an SVG's own opening tag; null if neither can tell.
export async function measureImage(path, kind, exec) {
  if (kind === "svg") {
    const h = await exec("head", ["-c", String(SVG_HEAD), "--", path], T).catch(() => null);
    if (h?.code === 0 && h.stdout) return svgSize(h.stdout);
    const p = await pyExec(exec, `import sys;print(open(sys.argv[1],'rb').read(${SVG_HEAD}).decode('utf-8','replace'))`, [path]);
    return p ? svgSize(p.stdout) : null;
  }
  const s = await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", path], T).catch(() => null);
  const d = s && !s.code ? sipsSize(s.stdout) : null;
  if (d) return d;
  const p = await pyExec(exec, DIMS_PY, [path]);
  return p ? sipsSize(p.stdout) : null;
}

async function statImage(path, exec) {
  const bsd = await exec("stat", ["-f", "%HT|%z|%m", "--", path], T).catch((e) => ({ code: 1, stderr: String(e) }));
  if (!bsd.code && (bsd.stdout ?? "").includes("|")) return bsd;
  const gnu = await exec("stat", ["-c", "%F|%s|%Y", "--", path], T).catch(() => null);
  if (gnu && !gnu.code && (gnu.stdout ?? "").includes("|")) return gnu;
  const py = await pyExec(exec, STAT_PY, [path]);
  return py ?? bsd;
}

// path -> { image: { kind, width, height, bytes, src (for image()), copy (to delete) } } | { error, image? } | null (not
// a picture's name: read it as text). exec: Herdr's; home: appHome(); folder: the mod's, data/<mod>/pictures.
export async function readImage(path, exec, home, folder) {
  const kind = imageKind(path);
  if (!kind) return null;
  if (typeof folder !== "string" || !FOLDER.test(folder)) return { error: "No folder to show pictures from." };
  if (!isAbs(path)) return { error: "Not a file's full path." }; // so sips (which takes no "--") never reads it as an option
  const st = await statImage(path, exec);
  if (st.code) return { error: `Couldn't read it: ${why(st) || "stat failed"}` };
  const [type, b, m] = (st.stdout ?? "").trim().split("|"), bytes = Number(b);
  if (!isRegular(type) || !Number.isFinite(bytes)) return { error: "Not a regular file." }; // a FIFO would hang cp
  if (tooBig(kind, bytes)) return { error: "Too big to show here.", image: { kind, bytes } };
  const dims = await measureImage(path, kind, exec);
  if (!dims) return { error: "Can't read this picture.", image: { kind, bytes } };
  if (tooBig(kind, bytes, dims)) return { error: "Too big to show here.", image: { kind, ...dims, bytes } };
  const name = copyName(path, m, bytes, kind);
  const win = home.includes("\\") || /^[A-Za-z]:[\\/]/.test(path);
  const sep = win ? "\\" : "/";
  const dir = `${home.replace(/[\\/]+$/, "")}${sep}${win ? folder.replaceAll("/", "\\") : folder}`;
  const dst = `${dir}${sep}${name}`;
  if (win) {
    const cp = await pyExec(exec, "import os,shutil,sys;os.makedirs(sys.argv[2],exist_ok=True);shutil.copy2(sys.argv[1],sys.argv[3])", [path, dir, dst], { allowEmpty: true });
    if (!cp) return { error: "Couldn't copy it to show: copy failed", image: { kind, bytes } };
  } else {
    await exec("mkdir", ["-p", dir], T).catch(() => ({}));
    const cp = await exec("cp", ["--", path, dst], T).catch((e) => ({ code: 1, stderr: String(e) }));
    if (cp.code) return { error: `Couldn't copy it to show: ${(cp.stderr || "").trim().split("\n").pop()}`, image: { kind, bytes } };
  }
  return { image: { kind, ...dims, bytes, src: `${folder}/${name}`, copy: dst } };
}

// Deletes the copies a window or panel made (readImage's image.copy): only its own, since another may be showing its.
export async function dropPictures(exec, copies) {
  if (!copies.length) return;
  if (copies.some((c) => c.includes("\\"))) {
    await pyExec(exec, "import os,sys\nfor p in sys.argv[1:]:\n if os.path.exists(p): os.remove(p)", copies, { allowEmpty: true });
  } else {
    await exec("rm", ["-f", "--", ...copies], T).catch(() => {});
  }
}
