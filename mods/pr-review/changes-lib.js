// What changed in a worktree, how each file's diff is read, and its agents. Pure: nothing here runs Git.
import { parseDiff, unquoted } from "./lib.js";

const MAX_FILES = 1000;
// In what `git status -z --no-renames` prints: more take too long. Each row has one, the few header rows too: so about
// 10,000 rows. In Herdr a turn took at most 231 ms at that size, measured with two worktrees (292 ms at 20,000): its
// sort ignores Git's order.
const MAX_NULS = 10000;
const MAX_NAMES = 250000; // in the listed names together, in characters: control characters in them are slow to rewrite (ui.js writtenOut)
const MAX_DIFF = 400000, MAX_ROWS = 20000; // in a file: its characters, and its rows (hunk headers too)
// In a diff: the first lines of all its patches together, in characters. Undoing the quoting of their names is slow, and
// a file that replaced a folder has a patch for everything that was in it. It's at most 9,090 patches too, as each first
// line has HEADER's 11 characters, so splitting them is quick.
const MAX_HEADERS = 100000;
// Fields before the path (the kind included) in `git status --porcelain=v2 -z`: "1 XY sub mH mI mW hH hI path", "2 XY sub mH mI mW hH hI Xscore path" + old path
// as the next NUL field, "u XY sub m1 m2 m3 mW h1 h2 h3 path", "? path".
const BEFORE_PATH = { 1: 8, 2: 9, u: 10, "?": 1 };

// [status, path] for a record, or null if it is cut off. The path is everything after the fixed fields, exactly as it is.
function fields(row, n) {
  let at = 2; // past "<kind> "
  for (let i = 1; i < n; i++) {
    const next = row.indexOf(" ", at);
    if (next < 0) return null;
    at = next + 1;
  }
  const path = row.slice(at);
  const xy = n > 1 ? row.slice(2, 4) : "";
  return path && (n < 2 || /^[^ ]{2}$/.test(xy)) ? [xy, path] : null;
}

const letterOf = (xy) => (xy.includes("D") ? "D" : xy.includes("A") ? "A" : "M");

export function parseChanges(out) {
  let oid = null, branch = null;
  const seen = new Map(); // path -> { tracked: letter | null, conflict, untracked }
  const note = (path, patch) => seen.set(path, { tracked: null, conflict: false, untracked: false, ...seen.get(path), ...patch });
  const rows = String(out ?? "").split("\0");
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], kind = row[0];
    if (row.startsWith("# branch.oid ")) oid = row.slice(13) === "(initial)" ? null : row.slice(13);
    else if (row.startsWith("# branch.head ")) branch = row.slice(14) === "(detached)" ? null : row.slice(14);
    else if (row[1] === " " && BEFORE_PATH[kind]) { // kind is one character
      if (kind === "2") i++; // the next field is the old path, never a file of its own
      const f = fields(row, BEFORE_PATH[kind]);
      if (!f) continue;
      if (kind === "u") note(f[1], { conflict: true });
      else if (kind === "?") note(f[1], { untracked: true });
      else note(f[1], { tracked: kind === "2" ? "M" : letterOf(f[0]) });
    }
  }
  const all = [...seen].map(([path, s]) => ({
    path,
    letter: s.conflict ? "U" : s.tracked && s.untracked ? "M" : s.tracked ?? "A",
    untracked: s.untracked && !s.conflict,
  })).sort((a, b) => (a.letter === "U") !== (b.letter === "U") ? (a.letter === "U" ? -1 : 1) : a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { oid, branch, files: all.slice(0, MAX_FILES), limited: all.length > MAX_FILES };
}

const holds = (top, folder) => `${folder}/`.startsWith(`${top.replace(/\/+$/, "")}/`);
const machineOf = ({ address }) => { const [machine, ...rest] = String(address ?? "").split("/"); return rest.length ? machine : null; };

// The agents whose pane's folder is root or inside it, by whole names (/a/b doesn't hold /a/bc), on that machine (null:
// this computer), in any state. worktrees: the repo's worktree folders, if they're known. An agent in one that's inside
// root (.claude/worktrees/x) is only there. One whose folder isn't known is nowhere. The sidebar's rules (agentIn in
// spaces-plus), but an agent's machine is the start of its address.
export function agentsIn(root, machine, agents, panes, worktrees = []) {
  let inner; // only once an agent is in root, as the worktree picker asks this for every worktree
  return agents.filter((a) => {
    const cwd = panes.find((p) => p.pane === a.pane)?.cwd;
    if (!cwd || typeof cwd !== "string" || machineOf(a) !== (machine ?? null) || !holds(root, cwd)) return false;
    inner ??= worktrees.filter((top) => holds(root, top) && !holds(top, root));
    return !inner.some((top) => holds(top, cwd));
  });
}

// The first `max` worktrees, with the open one in place of the last if it's past them.
export function firstWith(worktrees, open, max) {
  const shown = worktrees.slice(0, max), here = worktrees.find((w, i) => i >= max && w.path === open);
  return here ? [...shown.slice(0, max - 1), here] : shown;
}

// The first line that says something in what Git or Herdr answered, or else `other`. It doesn't go through the rest.
export const firstLine = (text, other) => String(text ?? "").trimStart().split("\n", 1)[0].trim() || other;

// Whether that's all a command printed. Past 8 MiB, Herdr's exec drops the rest and doesn't say so, and a character can
// take 3 bytes, so some whole answers are refused too. nul: each record ends in NUL, so a cut-off last one shows.
const EXEC_BYTES = 8388608;
export const complete = (stdout, { nul = false } = {}) => stdout.length * 3 < EXEC_BYTES && (!nul || !stdout || stdout.endsWith("\0"));

// Whether a list has over MAX_NULS, for before it's parsed. It stops counting there.
export function tooMany(stdout) {
  let nuls = 0;
  for (let at = stdout.indexOf("\0"); at >= 0 && nuls <= MAX_NULS; at = stdout.indexOf("\0", at + 1)) nuls++;
  return nuls > MAX_NULS;
}

// Whether the listed files' names come to over MAX_NAMES, for before any is worked out.
export const longNames = (files) => files.reduce((n, f) => n + f.path.length, 0) > MAX_NAMES;

// For every diff, whatever the settings. --no-color: no colour codes in its lines. --no-ext-diff: no diff.external, nor
// a driver's command. --no-textconv: no driver's textconv, nor the notes it can save (refs/notes/textconv).
// --submodule=short: with diff.submodule=diff, Git starts a second diff inside a changed submodule, without these
// options, and a list of its commits (log) can't be drawn; this shows its two commits' IDs. These don't turn off filters.
export const SAFE_DIFF = ["--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short"];

// For every diff too, but before the word diff, as Git's own option: whatever the settings, a blank unchanged line still
// starts with its space. Without it, parseDiff would leave the line out, and number the ones after it too low.
export const SAFE_LINES = ["-c", "diff.suppressBlankEmpty=false"];

// The names in each patch's header start a/ and b/, as patchPath needs, whatever the person's diff.*Prefix settings say.
export const PREFIXES = ["--src-prefix=a/", "--dst-prefix=b/"];

// How a listed file's diff is read ({ args, noIndex }), or what to say when there's nothing to read ({ say }). oid is
// null in a repo with no commits. Paths are literal, after --; --no-index gets ./ first, so "-" isn't standard input.
// In a name that isn't UTF-8, what can't be decoded becomes U+FFFD. To Git, that's another name, so its answer (often
// nothing) could look like a deleted or unchanged file. A name that really has U+FFFD in it isn't read either.
// Known limit: two names that decode to the same one share a row in the list.
export function diffOf({ path, letter, untracked }, oid) {
  if (path.endsWith("/")) return { say: "A separate Git repo" };
  if (path.includes("\ufffd")) return { say: "No preview" };
  if (!oid && letter === "D") return { say: "Deleted before its first commit" };
  if (untracked || !oid) return { noIndex: true, args: [...SAFE_LINES, "--literal-pathspecs", "diff", "--no-index", ...SAFE_DIFF, ...PREFIXES, "--", "/dev/null", `./${path}`] };
  return { noIndex: false, args: [...SAFE_LINES, "--literal-pathspecs", "diff", ...SAFE_DIFF, ...PREFIXES, "--no-renames", "HEAD", "--", path] };
}

// A diff's patches, each from its header. Only a line feed ends a line, so nothing in a file's lines can look like one.
const HEADER = "diff --git ";
const patchesIn = (stdout) => `\n${stdout}`.split(`\n${HEADER}`).slice(1).map((patch) => HEADER + patch);

// Whether the patches' first lines come to over MAX_HEADERS. It finds them as patchesIn does, but stops there.
function longHeaders(stdout) {
  const text = `\n${stdout}`, next = (from) => text.indexOf(`\n${HEADER}`, from);
  let length = 0;
  for (let at = next(0), end; at >= 0 && length <= MAX_HEADERS; at = next(end)) {
    end = text.indexOf("\n", at + 1);
    if (end < 0) end = text.length;
    length += end - at - 1;
  }
  return length > MAX_HEADERS;
}

// The path in a patch's header, or null if that isn't certain. Without renames, its two names are the same after a/ and
// b/, so each is exactly half, whatever is in them.
function patchPath(patch) {
  const names = patch.split("\n", 1)[0].slice(HEADER.length), half = (names.length - 1) / 2;
  const from = names[half] === " " ? unquoted(names.slice(0, half)) : null, path = from?.slice(2);
  return from === `a/${path}` && unquoted(names.slice(half + 1)) === `b/${path}` ? path : null;
}

// How many rows parseDiff would make of a patch, without making any.
function rowCount(patch) {
  let n = 0;
  for (let at = patch.indexOf("\n@@ "); at >= 0; at = patch.indexOf("\n", at + 1)) if (["@", "+", "-", " "].includes(patch[at + 1])) n++;
  return n;
}

// One file's patches as one. There are two when its type changes: it's deleted, then added. Hunks are numbered on, and
// rows are numbered by their place.
function joined(parts) {
  const sum = (key) => parts.reduce((n, part) => n + part[key], 0), binary = parts.some((part) => part.binary);
  const numbered = ({ rows }, i) => {
    const before = parts.slice(0, i).flatMap((part) => part.rows).filter((r) => r.kind === "hunk").length;
    return rows.map((r) => ({ ...r, hunk: r.hunk + before }));
  };
  const blobs = { old: parts[0].blobs?.old ?? null, new: parts.at(-1).blobs?.new ?? null }; // a picture's two sides (diff-pictures.js)
  return { status: parts.length > 1 ? "modified" : parts[0].status, binary, additions: sum("additions"), deletions: sum("deletions"), blobs,
    rows: binary ? [] : parts.length > 1 ? parts.flatMap(numbered) : parts[0].rows };
}

// That read's answer, to draw: its lines and its own part of the answer (text), or what to say instead ({ say }). Throws
// Git's first line if it failed. Other paths' patches are left out: given a path that's been both a file and a folder,
// Git prints those of what's in the folder too.
// --no-index answers 1 for a difference, and prints it. It also answers 1 when it can't read the file, and prints
// nothing. Given a folder, or a link to one, it reads a file named "null" in there (after /dev/null): never show that.
export function drawnDiff({ path, letter }, { noIndex }, { code, stdout, stderr }) {
  const name = noIndex ? `./${path}` : path, inside = `${name}/null`;
  const folder = { say: "A folder, or a link to one" }, large = { say: "Too large to preview" };
  const worked = code === 0 || (noIndex && code === 1 && stdout);
  if (worked && !complete(stdout)) return large;
  if (noIndex && stderr.includes(`'${inside}'`)) return folder;
  if (!worked) throw new Error(firstLine(stderr, `Git stopped with code ${code}`));
  if (!stdout) return { say: letter === "D" ? "Deleted before its first commit" : "Same as the last commit" };
  if (longHeaders(stdout)) return large;
  const patches = patchesIn(stdout), paths = patches.map(patchPath), own = patches.filter((_, i) => paths[i] === name);
  if (noIndex && paths.includes(inside)) return folder;
  if (!own.length || paths.includes(null)) return { say: "No preview" };
  const text = own.join("\n");
  if (text.length > MAX_DIFF || own.reduce((n, patch) => n + rowCount(patch), 0) > MAX_ROWS) return large;
  // Without its names, which aren't needed: with a line separator (U+2028) in one, parseDiff can take seconds to match them.
  const f = joined(parseDiff(own.map((patch) => HEADER + patch.slice(patch.indexOf("\n"))).join("\n")));
  if (f.status === "added" && !f.rows.length && !f.binary) return { say: "Empty file" };
  return { ...f, text };
}
