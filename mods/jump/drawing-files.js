// herdr-mods: what a drawing's file says (its title, shapes and words) and the folder's listing, read the same way by
// Excalidraw's drawings window (store.js scan, which keeps index.json) and ⌘E's d: (Jump, which reads drawings the
// window hasn't seen yet and never writes the index), so the two searches agree. Copied by scripts/sync-shared.sh.

export const TITLE_CAP = 120;
// A drawing's words, for search: its text and labels as typed (not the wrapped copy), in drawing order, " · " between,
// at most WORDS_CAP characters: index.json holds every drawing's and Herdr reads and writes at most 1 MiB.
// A drawing's words for search: up to WORDS_CAP characters each (a lecture's fit). index.json, words and all, stays
// under INDEX_LIMIT bytes as written (library.js fitWords), below Herdr's 1 MiB read. WORDS_V marks words made this
// way: an entry without it was cut at the old 400 and is read again once.
export const WORDS_CAP = 10_000, WORDS_V = 2, INDEX_LIMIT = 900_000;
export const utf8Bytes = (s) => { let n = 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); n += c < 0x80 ? 1 : c < 0x800 || (c >= 0xd800 && c < 0xe000) ? 2 : 3; } return n; };
export const wordsIn = (elements) => elements.filter((e) => e?.type === "text" && !e.isDeleted && typeof (e.originalText ?? e.text) === "string")
  .map((e) => (e.originalText ?? e.text).replace(/\s+/g, " ").trim()).filter(Boolean).join(" · ").slice(0, WORDS_CAP);
// A drawing's own title (appState.herdr_title), else the file's name.
export const titleOf = (appState, fallback) => (typeof appState?.herdr_title === "string" && appState.herdr_title.trim() ? appState.herdr_title.trim().slice(0, TITLE_CAP) : fallback);
// Its shapes: everything but deleted ones and the words inside a shape (they're the shape's label).
export const shapesIn = (elements) => elements.filter((e) => e && !e.isDeleted && !(e.type === "text" && e.containerId)).length;

// One `stat` listing of the drawings folder ($1): each drawing's size and modified time. Its sum ("size:mtime") is what
// index.json keeps, so a drawing whose sum differs from its entry's changed since the window read it. Exits 0 whenever the
// folder is there, so an empty listing means no drawings rather than a failed one.
export const LIST = 'cd "$1" 2>/dev/null || exit 1; for f in *.excalidraw; do [ -f "$f" ] && (stat -f "%z %m %N" -- "$f" 2>/dev/null || stat -c "%s %Y %n" -- "$f" 2>/dev/null); done; exit 0';
export const listed = (stdout) => String(stdout ?? "").replace(/\r\n/g, "\n").split("\n").map((l) => l.match(/^(\d+) (\d+) (.+)$/)).filter(Boolean)
  .map(([, size, mtime, name]) => ({ name, size: Number(size), sum: `${size}:${mtime}`, modified: Number(mtime) * 1000 }));

const psQuote = (s) => String(s ?? "").replace(/['‘’‚‛]/g, "$&$&");

function toExecArg(p, { wsl = false, platform = "" } = {}) {
  if (typeof p !== "string" || !p) return p;
  if (wsl) {
    const unc = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i.exec(p);
    if (unc) return (unc[1] || "/").replace(/\\/g, "/");
    return p.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/mnt/${d.toLowerCase()}/`).replace(/\\/g, "/");
  }
  if (platform === "windows") {
    const mnt = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(p);
    if (mnt) return `${mnt[1].toUpperCase()}:\\${(mnt[2] ?? "").replace(/\//g, "\\")}`;
    if (/^[A-Za-z]:[\\/]/.test(p)) return p.replace(/\//g, "\\");
  }
  return p;
}

export async function listDrawings(exec, dir, opts = {}) {
  const { wsl = false, platform = "" } = opts;
  const target = toExecArg(dir, opts);
  if (platform === "windows" && !wsl) {
    const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($d) if (-not (Test-Path -LiteralPath $d -PathType Container)) { exit 1 }; Get-ChildItem -LiteralPath $d -File -Filter '*.excalidraw' -ErrorAction SilentlyContinue | ForEach-Object { '{0} {1} {2}' -f $_.Length, ([int64]([DateTimeOffset]$_.LastWriteTimeUtc).ToUnixTimeSeconds()), $_.Name } } '${psQuote(target)}'`;
    const r = await exec("powershell", ["-NoProfile", "-Command", script]).catch(() => null);
    return r?.code === 0 ? listed(r.stdout) : null;
  }
  const r = await exec("sh", ["-c", LIST, "sh", target]).catch(() => null);
  return r?.code === 0 ? listed(r.stdout) : null;
}

export async function statSum(exec, path, opts = {}) {
  const { wsl = false, platform = "" } = opts;
  const target = toExecArg(path, opts);
  if (platform === "windows" && !wsl) {
    const script = `& { param($p) if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { exit 1 }; $i = Get-Item -LiteralPath $p -Force; '{0}:{1}' -f $i.Length, ([int64]([DateTimeOffset]$i.LastWriteTimeUtc).ToUnixTimeSeconds()) } '${psQuote(target)}'`;
    const ps = await exec("powershell", ["-NoProfile", "-Command", script]).catch(() => null);
    const out = ps?.code === 0 ? ps.stdout.trim() : "";
    if (/^\d+:\d+$/.test(out)) return out;
    const py = await exec("python", ["-c", "import os,sys;s=os.stat(sys.argv[1]);print(f'{s.st_size}:{int(s.st_mtime)}')", target]).catch(() => null);
    const pyOut = py?.code === 0 ? py.stdout.trim() : "";
    return /^\d+:\d+$/.test(pyOut) ? pyOut : null;
  }
  const flags = platform === "macos" ? [["-f", "%z:%m"], ["-c", "%s:%Y"]] : [["-c", "%s:%Y"], ["-f", "%z:%m"]];
  for (const flag of flags) {
    const r = await exec("stat", [...flag, target]).catch(() => null);
    const out = r?.code === 0 ? r.stdout.trim() : "";
    if (/^\d+:\d+$/.test(out)) return out;
  }
  for (const py of ["python3", "python"]) {
    const r = await exec(py, ["-c", "import os,sys;s=os.stat(sys.argv[1]);print(f'{s.st_size}:{int(s.st_mtime)}')", target]).catch(() => null);
    const out = r?.code === 0 ? r.stdout.trim() : "";
    if (/^\d+:\d+$/.test(out)) return out;
  }
  return null;
}

export async function listNames(exec, dir, opts = {}) {
  const { wsl = false, platform = "" } = opts;
  const target = toExecArg(dir, opts);
  if (platform === "windows" && !wsl) {
    const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($d) if (-not (Test-Path -LiteralPath $d -PathType Container)) { exit 1 }; Get-ChildItem -LiteralPath $d -Name -ErrorAction SilentlyContinue } '${psQuote(target)}'`;
    const r = await exec("powershell", ["-NoProfile", "-Command", script]).catch(() => null);
    return r?.code === 0 ? String(r.stdout ?? "").replace(/\r\n/g, "\n").split("\n").filter(Boolean) : null;
  }
  const r = await exec("ls", ["-1", target]).catch(() => null);
  return r?.code === 0 ? String(r.stdout ?? "").replace(/\r\n/g, "\n").split("\n").filter(Boolean) : null;
}

// f on every item, at most n running at once (reads: after an upgrade every drawing is read again).
// Is the drawing at path still the version sum (store's size:mtime)? Checked just before drawing its picture, so a picture
// made from newer content is never saved under an older version's name.
export const atVersion = async (exec, path, sum, opts) => (await statSum(exec, path, opts)) === sum;
export async function eachAtMost(items, n, f) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) await f(items[next++]); }));
}
