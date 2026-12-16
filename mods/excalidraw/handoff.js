// herdr-mods: how agents (and the library-less picker) tell the Excalidraw panel what to show. The panel keeps
// <appHome>/data/excalidraw/open.json naming the drawing it has open; writing another path there opens that one.
// So an agent draws on what the user sees by editing that file (the panel reloads it), or starts a new drawing and
// points open.json at it. The panel copy reads it; the library and ⌘E's d: (Jump) write it. Copied by scripts/sync-shared.sh.

export const DIR = (appHome) => `${appHome}/data/excalidraw`;
export const OPEN = (appHome) => `${DIR(appHome)}/open.json`;

export const isAbsolutePath = (p) => typeof p === "string" && (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]+\\[^\\]+/.test(p));

const isWinDrive = (p) => /^[A-Za-z]:[\\/]/.test(p);

function normalizeForSame(p) {
  let s = String(p ?? "").trim();
  const unc = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i.exec(s);
  if (unc) s = unc[1] || "/";
  s = s.replace(/\\/g, "/");
  s = s.replace(/^\/private(?=\/)/, "");
  s = s.replace(/^([A-Za-z]):\//, (_, d) => `/mnt/${d.toLowerCase()}/`);
  if (s.length > 1) s = s.replace(/\/+$/, "");
  return s;
}

export function samePath(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const na = normalizeForSame(a), nb = normalizeForSame(b);
  if (isWinDrive(a) && isWinDrive(b)) return na.toLowerCase() === nb.toLowerCase();
  return na === nb;
}

// open.json's text -> the drawing it asks for, when that's a usable path other than the one open; else null.
export function requestedFile(text, current, home) {
  let file;
  try { file = JSON.parse(text)?.file; } catch { return null; }
  if (typeof file !== "string" || !file.trim()) return null;
  const trimmed = file.trim();
  let path = trimmed;
  if (trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const cleanHome = String(home ?? "").replace(/[\\/]+$/, "");
    path = cleanHome + trimmed.slice(1);
  }
  if (!isAbsolutePath(path) || (current && samePath(path, current))) return null;
  return path;
}
export const openRecord = (file) => JSON.stringify({ file }, null, 1) + "\n";

// The drawings window's real preview of one version of a drawing, in .previews beside it: <base>-<sum>-<bg>.png, the
// sum's ":" as "-" (Excalidraw writes it, ⌘E's d: shows it). One rule for both, so "untitled" never takes or deletes
// "untitled-2"'s picture: after "<base>-" come exactly the sum's two numbers and a hex background.
export const previewName = (base, sum, background) => `${base}-${sum.replace(":", "-")}-${background.replace("#", "")}.png`;
const isPreviewOf = (name, base) => name.startsWith(`${base}-`) && /^\d+-\d+-[0-9a-f]+\.png$/i.test(name.slice(base.length + 1));
export const stalePreviews = (names, base, keep) => names.filter((n) => n !== keep && isPreviewOf(n, base));
export const previewOf = (names, base, sum) =>
  (sum && names.find((n) => isPreviewOf(n, base) && n.startsWith(`${base}-${sum.replace(":", "-")}-`))) || null;

// ⌘E asks for a drawing's real picture when it has none for the version it shows: want.json names the drawing and that
// version (its size:mtime sum). The panel copy draws it, only while the file is still that version, then clears the ask.
// That copy runs once the panel has shown since Herdr started; before that nothing answers, and ⌘E keeps the outline.
export const WANT = (appHome) => `${DIR(appHome)}/want.json`;
export const wantRecord = (name, sum) => JSON.stringify({ name, sum }) + "\n";
export function wanted(text) {
  let w;
  try { w = JSON.parse(text); } catch { return null; }
  return typeof w?.name === "string" && /^[^/\\\0]+\.excalidraw$/.test(w.name) && typeof w.sum === "string" && /^\d+:\d+$/.test(w.sum) ? { name: w.name, sum: w.sum } : null;
}
