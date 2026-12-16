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
export const listed = (stdout) => stdout.split("\n").map((l) => l.match(/^(\d+) (\d+) (.+)$/)).filter(Boolean)
  .map(([, size, mtime, name]) => ({ name, size: Number(size), sum: `${size}:${mtime}`, modified: Number(mtime) * 1000 }));

// f on every item, at most n running at once (reads: after an upgrade every drawing is read again).
// Is the drawing at path still the version sum (store's size:mtime)? Checked just before drawing its picture, so a picture
// made from newer content is never saved under an older version's name.
export const atVersion = async (exec, path, sum) => {
  const bsd = await exec("stat", ["-f", "%z:%m", path]).catch(() => null);
  if (bsd?.code === 0 && /^\d+:\d+$/.test(bsd.stdout.trim())) return bsd.stdout.trim() === sum;
  const gnu = await exec("stat", ["-c", "%s:%Y", path]).catch(() => null);
  if (gnu?.code === 0 && /^\d+:\d+$/.test(gnu.stdout.trim())) return gnu.stdout.trim() === sum;
  for (const py of ["python3", "python"]) {
    const r = await exec(py, ["-c", "import os,sys;s=os.stat(sys.argv[1]);print(f'{s.st_size}:{int(s.st_mtime)}')", path]).catch(() => null);
    if (r?.code === 0) return r.stdout.trim() === sum;
  }
  return false;
};
export async function eachAtMost(items, n, f) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) await f(items[next++]); }));
}
