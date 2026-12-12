// A changed picture's two sides, for the diff view: each version by the id its diff names (parseDiff's blobs, from the
// index line), read from Git, or, when Git hasn't stored it (the working tree's side), from the file on disk if Git
// gives that file the same id. Herdr draws only from its own folder, so each is copied to PICTURES under its id: a
// version read once is read from there again, and the folder keeps its newest KEEP. Only this computer's repos.
// No Herdr import: the caller gives exec, Herdr's home and Git's safe options (ui.js SAFE).
import { imageKind, measureImage, readImage, pictureSize, IMAGE_MAX } from "./file-image.js";

export const PICTURES = "data/pr-review/pictures";
export const KEEP = 60;
const ID = /^[0-9a-f]{4,64}$/; // a Git object id, whole or shortened: never an option in argv
const UP = /(^|\/)\.\.(\/|$)/;
const T = { timeout: 15000 };
const WRITE = 'out=$1; shift; "$@" > "$out" || { rm -f -- "$out"; exit 1; }'; // Git's bytes straight to the file: exec's stdout is text
const gone = { error: "This version isn't on this Mac." };
const ROW = { pad: 12, label: 18, gap: 6, note: 36, between: 16, tall: 360 }; // px: a picture row's parts

// A binary file whose name is a picture's (an SVG's text change stays a text diff): its sides, each side's width, and
// the row's height once `got` ({ old, new }: sidePicture's answers so far) is drawn. null: not a picture row.
export function pictureRow(f, got, width) {
  if (!f?.binary || f.mode || !f.blobs) return null; // no index line: no versions to show
  const name = f.file ?? f.path; // Changes' exact name (its path is written out to be shown)
  const old = { key: "old", path: f.oldPath ?? name, blob: f.blobs?.old ?? null }, now = { key: "new", path: name, blob: f.blobs?.new ?? null };
  const sides = f.status === "added" ? [{ ...now, label: "Added" }] : f.status === "deleted" ? [{ ...old, label: "Deleted" }]
    : [{ ...old, label: "Before" }, { ...now, label: "After" }];
  if (!sides.some((x) => imageKind(x.path))) return null;
  const w = Math.max(120, Math.floor((width - ROW.between * (sides.length - 1)) / sides.length));
  const tall = Math.max(ROW.note, ...sides.map((x) => (got?.[x.key]?.image?.width ? pictureSize(got[x.key].image, w, ROW.tall).height : ROW.note)));
  return { sides: sides.map(({ key, label, path, blob }) => ({ key, label, path, blob })), w, h: ROW.pad * 2 + ROW.label + ROW.gap + tall, tall: ROW.tall };
}

// One side: { image: { kind, width, height, bytes, src, copy } } | { error, image? } | null (not a picture's name).
export async function sidePicture({ repo, machine, path, blob, exec, home, git }) {
  const kind = imageKind(path);
  if (!kind) return null;
  if (machine) return { error: "Pictures from another machine aren't shown here." };
  if (typeof blob !== "string" || !ID.test(blob)) return { error: "Git names no version for this side." };
  const dir = `${home}/${PICTURES}`, copy = `${dir}/${blob}.${kind === "jpeg" ? "jpg" : kind}`, src = `${PICTURES}/${blob}.${kind === "jpeg" ? "jpg" : kind}`;
  const run = (args) => exec("git", [...git, "--no-lazy-fetch", ...args], { cwd: repo, ...T }).catch((e) => ({ code: 1, stderr: String(e) }));
  const size = await run(["cat-file", "-s", blob]);
  if (size.code) return fromDisk({ repo, path, blob, exec, home, git, kind });
  const bytes = Number(size.stdout.trim());
  if (!(bytes <= IMAGE_MAX)) return { error: "Too big to show here.", image: { kind, bytes } };
  const kept = await exec("test", ["-f", copy], T).catch(() => ({ code: 1 }));
  if (kept.code) {
    await exec("mkdir", ["-p", dir], T).catch(() => ({}));
    const w = await exec("sh", ["-c", WRITE, "_", copy, "git", ...git, "--no-lazy-fetch", "cat-file", "blob", blob], { cwd: repo, ...T }).catch((e) => ({ code: 1, stderr: String(e) }));
    if (w.code) return { error: `Couldn't read it from Git: ${(w.stderr || "").trim().split("\n").pop() || "it failed"}`, image: { kind, bytes } };
    await keepNewest(exec, dir);
  } else await exec("touch", ["--", copy], T).catch(() => ({})); // read again: the newest
  const dims = await measureImage(copy, kind, exec);
  return dims ? { image: { kind, ...dims, bytes, src, copy } } : { error: "Can't read this picture.", image: { kind, bytes } };
}

// The working tree's side: the file on disk, only if Git gives it the id the diff names (no filters run: they're the
// repo's own programs). A path out of the repo is never read.
async function fromDisk({ repo, path, blob, exec, home, git, kind }) {
  if (path.startsWith("/") || UP.test(path)) return gone;
  const h = await exec("git", [...git, "hash-object", "--no-filters", "--", `./${path}`], { cwd: repo, ...T }).catch(() => ({ code: 1 }));
  if (h.code || !h.stdout.trim().startsWith(blob)) return gone;
  const pic = await readImage(`${repo}/${path}`, exec, home, PICTURES);
  if (pic?.image?.copy) await keepNewest(exec, `${home}/${PICTURES}`);
  return pic ?? { error: "Can't read this picture.", image: { kind } };
}

// Deletes all but the newest KEEP copies in the folder.
export async function keepNewest(exec, dir) {
  const ls = await exec("ls", ["-t", "--", dir], T).catch(() => ({ code: 1 }));
  const old = ls.code ? [] : ls.stdout.split("\n").filter(Boolean).slice(KEEP);
  if (old.length) await exec("rm", ["-f", "--", ...old.map((n) => `${dir}/${n}`)], T).catch(() => {});
}
