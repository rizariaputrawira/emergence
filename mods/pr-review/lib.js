// Host-free logic for pr-review: unified diff parsing, line selection → GitHub
// review comment payload, review threads → diff rows. Tested by lib.test.js.
import { headsOf } from "./log-lib.js";

// A name with Git's quoting (as in C) undone exactly, or null if it can't be: "caf\303\251.md" (octal UTF-8), \t, \", \\.
const ESCAPED = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r", '"': '"', "\\": "\\" };
export function unquoted(name) {
  if (!name.startsWith('"')) return name;
  if (!/^"(?:[^"\\]|\\[0-3][0-7]{2}|\\[abtnvfr"\\])*"$/.test(name)) return null;
  const bytes = (text, code) => (!code ? encodeURIComponent(text) : code.length === 1 ? encodeURIComponent(ESCAPED[code])
    : `%${Number.parseInt(code, 8).toString(16).padStart(2, "0")}`);
  try { return decodeURIComponent(name.slice(1, -1).replace(/\\(\d{3}|.)|[^\\]+/g, bytes)); } catch { return null; } // it isn't UTF-8
}
// A name as git prints it: a tab ends one holding a space (on ---/+++). In one that isn't UTF-8, each octal byte is %XX.
const unquote = (p) => { const name = p.replace(/\t$/, ""); return unquoted(name) ?? asBytes(name); };
const asBytes = (name) => name.slice(1, -1).replace(/%/g, "%25")
  .replace(/\\(?:([0-7]{3})|(.))/g, (_, octal, code) => (octal ? `%${Number.parseInt(octal, 8).toString(16).padStart(2, "0")}` : ESCAPED[code] ?? code));
const strip = (p) => (p === "/dev/null" ? null : unquote(p).replace(/^[ab]\//, ""));
const BREAKS = new RegExp(`[\\r${String.fromCharCode(0x2028, 0x2029)}]`); // what "." doesn't match, besides a line feed

// Unified diff (git / gh pr diff) → files with flat rows:
// { kind: "hunk" | "context" | "add" | "del", old, new, text, hunk }. mode: only when the new side isn't a file.
export function parseDiff(text) {
  const files = [];
  let f = null, oldNo = 0, newNo = 0, hunk = -1;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      // "." stops at a CR, U+2028 or U+2029, so with one the pattern can't match: but it tries every " b/" first, which is slow.
      const m = BREAKS.test(line) ? null : line.match(/^diff --git ("?a\/.*?"?) ("?b\/.*"?)$/);
      f = { path: m ? strip(m[2]) : line.slice(11), oldPath: m ? strip(m[1]) : null, status: "modified", binary: false, additions: 0, deletions: 0, rows: [] };
      files.push(f); hunk = -1;
    } else if (!f) continue;
    else if (line.startsWith("@@")) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/); // the rest can be anything
      if (!m) continue;
      oldNo = +m[1]; newNo = +m[2]; hunk++;
      f.rows.push({ kind: "hunk", old: null, new: null, text: line, hunk });
    } else if (hunk >= 0 && line[0] === "+") { f.rows.push({ kind: "add", old: null, new: newNo++, text: line.slice(1), hunk }); f.additions++; }
    else if (hunk >= 0 && line[0] === "-") { f.rows.push({ kind: "del", old: oldNo++, new: null, text: line.slice(1), hunk }); f.deletions++; }
    else if (hunk >= 0 && line[0] === " ") f.rows.push({ kind: "context", old: oldNo++, new: newNo++, text: line.slice(1), hunk });
    else if (hunk >= 0) continue; // "\ No newline at end of file", trailing blank
    else if (line.startsWith("new file mode")) f.status = "added";
    else if (line.startsWith("deleted file mode")) f.status = "deleted";
    else if (line.startsWith("index ")) { // its two versions' ids (all zeros: that side has none), for a picture's two sides
      const m = /^index ([0-9a-f]{4,64})\.\.([0-9a-f]{4,64})/.exec(line), id = (x) => (/^0+$/.test(x) ? null : x);
      if (m) f.blobs = { old: id(m[1]), new: id(m[2]) };
      if (/ 1[26]0000$/.test(line)) f.mode = line.slice(-6); // a link's or a submodule's: no file to read
    } else if (/^new mode 1[26]0000$/.test(line)) f.mode = line.slice(-6);
    else if (line.startsWith("rename from ")) { f.status = "renamed"; f.oldPath = unquote(line.slice(12)); }
    else if (line.startsWith("rename to ")) f.path = unquote(line.slice(10));
    else if (line.startsWith("Binary files") || line.startsWith("GIT binary patch")) f.binary = true;
    else if (line.startsWith("--- ")) f.oldPath = strip(line.slice(4)) ?? f.oldPath;
    else if (line.startsWith("+++ ")) f.path = strip(line.slice(4)) ?? f.path;
  }
  for (const x of files) if (x.status !== "renamed") x.oldPath = x.status === "added" ? null : x.path;
  return files;
}

// The side a row is commented on: deleted lines on the old side, the rest on the new.
export const sideOf = (row) => (row.kind === "del" ? "LEFT" : "RIGHT");
export const lineOf = (row, side) => (side === "LEFT" ? row.old : row.new);

// The unchanged lines a diff leaves out before rows[at] (a hunk header), or after the last hunk (at = rows.length):
// new-side lines from..to (to null: to the file's end; to < from: none), `old` being from's old-side number.
// Between hunks both sides run in step, so the gap starts one past the last numbers seen.
export function gapBefore(rows, at) {
  let old = 0, nu = 0;
  for (let i = 0; i < at; i++) { old = rows[i].old ?? old; nu = rows[i].new ?? nu; }
  const m = rows[at]?.text.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))?/);
  return { from: nu + 1, to: m ? +m[1] - (m[2] === "0" ? 0 : 1) : null, old: old + 1 }; // "+4,0": nothing added, after line 4
}

// That gap as context rows, from the new side's lines; `extra`: not part of the diff, so not commentable.
export function hiddenRows(rows, lines, at) {
  const g = gapBefore(rows, at), out = [];
  for (let n = g.from; n <= (g.to ?? lines.length); n++) out.push({ kind: "context", old: g.old + n - g.from, new: n, text: lines[n - 1] ?? "", hunk: -1, extra: true });
  return out;
}

// A selection from anchor row to focus row (indices into file.rows), kept on the
// anchor's side and inside its hunk (GitHub refuses ranges across hunks).
// Returns { side, start, end, from, to } (from/to: row indices) or null.
export function selectRange(rows, anchor, focus = anchor) {
  const a = rows[anchor];
  if (!a || a.kind === "hunk" || a.extra) return null;
  const side = sideOf(a);
  const lo = Math.min(anchor, focus), hi = Math.max(anchor, focus);
  let from = anchor, to = anchor;
  for (let i = anchor - 1; i >= lo && rows[i].hunk === a.hunk; i--) if (lineOf(rows[i], side) != null) from = i;
  for (let i = anchor + 1; i <= hi && rows[i].hunk === a.hunk; i++) if (lineOf(rows[i], side) != null) to = i;
  return { side, start: lineOf(rows[from], side), end: lineOf(rows[to], side), from, to };
}

// Selection → the location fields of POST pulls/{n}/comments; given the rows, also both line numbers of the first and
// last row, their `pos` and the old path (GitLab places a note by old and new line; github.js drops them).
export function commentPayload(path, sel, rows, oldPath) {
  const p = { path, line: sel.end, side: sel.side };
  if (sel.start !== sel.end) Object.assign(p, { start_line: sel.start, start_side: sel.side });
  const end = (i) => ({ old: rows[i].old, new: rows[i].new, pos: linePos(rows, i) });
  if (rows) Object.assign(p, { old_path: oldPath ?? path, anchor: { start: end(sel.from), end: end(sel.to) } });
  return p;
}

// rows[i]'s place on both sides, [old, new], as GitLab's line codes count: its own numbers, and on the side it isn't
// on, the next line there (one past the last seen, else the hunk's start).
function linePos(rows, i) {
  let { old, new: nu } = rows[i];
  for (let j = i - 1; j >= 0 && (old == null || nu == null); j--) {
    const m = rows[j].kind === "hunk" && rows[j].text?.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    old ??= m ? +m[1] : rows[j].old != null ? rows[j].old + 1 : null;
    nu ??= m ? +m[2] : rows[j].new != null ? rows[j].new + 1 : null;
  }
  return [old, nu];
}

// Review threads → { at: Map(rowIndex → threads), loose: threads without a row }.
// A thread hangs under its last line; an outdated one (line null) under the line its code was carried to, else loose.
export function anchorThreads(rows, threads) {
  const at = new Map(), loose = [];
  for (const t of threads) {
    const line = t.line ?? t.carried;
    const i = line == null ? -1 : rows.findIndex((r) => lineOf(r, t.diffSide) === line);
    if (i < 0) loose.push(t);
    else at.set(i, [...(at.get(i) ?? []), t]);
  }
  return { at, loose };
}

// Old-side line n through a diff to the new side: a context line's new number; a deleted line → the next new-side
// line in its hunk (what replaced it), else null; outside every hunk, n moved by the lines added and removed above.
export function carryLine(rows, n) {
  if (n == null) return null;
  let old = 0, nu = 0; // the last line seen on each side
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.kind === "hunk") {
      const m = r.text.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/);
      // "-18,0": nothing removed, after line 18; else the hunk starts at the line
      const o = +m[1] - (m[2] === "0" ? 0 : 1), w = +m[3] - (m[4] === "0" ? 0 : 1);
      if (o >= n) break; // n sits in the gap before this hunk
      old = o; nu = w;
      continue;
    }
    if (r.old === n) {
      if (r.new != null) return r.new;
      for (let j = i + 1; j < rows.length && rows[j].kind !== "hunk"; j++) if (rows[j].new != null) return rows[j].new;
      return null;
    }
    old = r.old ?? old; nu = r.new ?? nu;
  }
  return nu + n - old;
}

// The commit an outdated new-side thread was written on, to carry it from; null for any other (GitLab's have none).
export const toCarry = (t) => (t.line == null && t.diffSide === "RIGHT" && t.comments?.[0]?.originalCommit?.oid) || null;

// Each thread with `carried`: the line its code sits on at the head, through cmp(oid), the compare from that commit to
// the head ({ status, files: [{ path, oldPath, patch }] }, or null when unknown). Only a head ahead of the commit
// carries (after a force-push the compare starts at a merge-base, not the commit); a file the compare leaves out
// didn't change, unless it lists GitHub's most (300); one listed without a patch (too big) can't carry.
export function carryThreads(threads, cmp) {
  return threads.map((t) => {
    const oid = toCarry(t), c = oid && cmp(oid);
    if (!c || c.status !== "ahead") return { ...t, carried: null };
    const f = c.files.find((x) => x.oldPath === t.path || x.path === t.path);
    if (f ? f.patch == null : c.files.length >= 300) return { ...t, carried: null };
    return { ...t, carried: carryLine(f ? parseDiff(`diff --git a/f b/f\n${f.patch}`)[0].rows : [], t.originalLine) };
  });
}

// Threads fetched at a head (d.next: { at, threads }) go on the diff only once it was taken at that head (d.at): their
// lines are that head's. → the fields to set on d.
export const settle = (d) => (d.next && d.next.at === d.at ? { threads: d.next.threads, next: null } : {});

// A thread's header: where it is now ({ at }, null when nowhere in the diff) and, outdated, where it was ({ was }).
export function threadLines(th) {
  const span = (a, b, word) => (a && a !== b ? `${word}s ${a}–${b}` : `${word} ${b}`);
  const now = th.line ?? th.carried, at = now == null ? null : th.line != null ? span(th.startLine, th.line, "Line") : `Line ${now}`;
  return { at, was: th.isOutdated && th.originalLine != null ? span(th.originalStartLine, th.originalLine, "was line") : null };
}

// The last n lines of a comment's diff hunk (GitHub's diffHunk: the lines up to the one commented on), as { kind, text }.
export const hunkTail = (hunk, n = 4) => (hunk ?? "").split("\n").filter((l) => !l.startsWith("@@") && l).slice(-n)
  .map((l) => ({ kind: { "+": "add", "-": "del" }[l[0]] ?? "context", text: l.slice(1) }));

export function ago(iso, now = Date.now()) {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  if (s < 86400 * 365) return `${Math.floor(s / 86400 / 30)}mo`;
  return `${Math.floor(s / 86400 / 365)}y`;
}

// First index whose top + height passes y (tops ascending).
export function firstVisible(tops, heights, y) {
  let lo = 0, hi = tops.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (tops[m] + heights[m] <= y) lo = m + 1; else hi = m; }
  return lo;
}

// A diff line as drawn: tabs as four spaces.
export const shown = (text) => text.replace(/\t/g, "    ");

// A line as drawn, wrapped: its pieces of at most `cols` columns, as [{ start, end }], cut by columns, not at spaces. At
// most `most` pieces: a last one that ends before the text does is where it was cut. An empty line is one piece.
// ponytail: a unit at or above U+1100 counts two columns (CJK, emoji); other fallback glyphs (Arabic, Thai, some
// symbols) can still run a few px past a piece's end. Measure each glyph if that shows.
export function wrapped(text, cols, most) {
  const out = [];
  let start = 0, used = 0, i = 0;
  while (i < text.length && out.length < most) {
    const code = text.charCodeAt(i), width = code >= 0x1100 ? 2 : 1, units = code >= 0xd800 && code < 0xdc00 && i + 1 < text.length ? 2 : 1;
    if (used + width > cols && i > start) { out.push({ start, end: i }); start = i; used = 0; continue; }
    used += width;
    i += units;
  }
  if (out.length < most) out.push({ start, end: text.length });
  return out;
}

// Find in a diff: every match of q in the lines as drawn, files in `order` (the tree's), hunk headers skipped,
// and each review comment whose author or text has q, where its card sits (loose ones first, as drawn).
// Smart case: an upper-case letter in q makes it exact. → [{ fi, ri, start, end } | { fi, th, ci }].
export function findAll(files, q, order = files.map((_, i) => i), threads = []) {
  if (!q) return [];
  const exact = q !== q.toLowerCase(), low = (s) => (exact ? s : s.toLowerCase()), has = (s) => low(s).includes(q), out = [];
  const say = (fi, th) => th.comments.forEach((c, ci) => { if (has(`${c.author?.login ?? ""}\n${splitTag(c.body).text}`)) out.push({ fi, th: th.id, ci }); });
  for (const fi of order) {
    const { at, loose } = anchorThreads(files[fi].rows, threads.filter((t) => t.path === files[fi].path));
    loose.forEach((th) => say(fi, th));
    files[fi].rows.forEach((r, ri) => {
      const hay = r.kind === "hunk" ? "" : low(shown(r.text));
      for (let i = hay.indexOf(q); i >= 0; i = hay.indexOf(q, i + q.length)) out.push({ fi, ri, start: i, end: i + q.length });
      (at.get(ri) ?? []).forEach((th) => say(fi, th));
    });
  }
  return out;
}

// The conversation's entries whose author or text holds q, as { ti: index, id }; the same smart case as findAll.
export function findTalk(talk, q) {
  const exact = q !== q.toLowerCase();
  return talk.flatMap((c, ti) => { const s = `${c.author ?? ""}\n${splitTag(c.body).text}`; return (exact ? s : s.toLowerCase()).includes(q) ? [{ ti, id: c.id }] : []; });
}

// GitHub @mentions (users, org/teams) as profile links, so people stand apart from the prose; code is left alone.
export const mentions = (md) => md.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|<[^>\n]+>|https?:\/\/\S+)/).map((p, i) => (i % 2 ? p
  : p.replace(/(^|[^\w`/[@.-])@([A-Za-z0-9][A-Za-z0-9-]*)(?:\/([\w.-]*\w))?(?![\w-])/g, (_, pre, u, team) =>
    `${pre}[@${u}${team ? `/${team}` : ""}](https://github.com/${team ? `orgs/${u}/teams/${team}` : u})`))).join("");

/** Changed files → folder-tree rows: folders first, then files, each by name; a folder holding only one
 *  folder folds into it ("src/lib"). Rows: { dir: true, name, depth } | { fi, name, depth } (fi: index in files). */
export function fileTree(files) {
  const node = () => ({ dirs: new Map(), files: [] }), root = node();
  files.forEach((f, fi) => {
    const parts = f.path.split("/"), name = parts.pop();
    let n = root;
    for (const p of parts) n = n.dirs.get(p) ?? n.dirs.set(p, node()).get(p);
    n.files.push({ fi, name });
  });
  const rows = [], byName = (a, b) => (a[0] ?? a.name).localeCompare(b[0] ?? b.name);
  const walk = (n, depth) => {
    for (let [name, d] of [...n.dirs].sort(byName)) {
      while (!d.files.length && d.dirs.size === 1) { const [[k, v]] = d.dirs; name += `/${k}`; d = v; }
      rows.push({ dir: true, name, depth });
      walk(d, depth + 1);
    }
    for (const f of n.files.sort(byName)) rows.push({ fi: f.fi, name: f.name, depth });
  };
  walk(root, 0);
  return rows;
}

/** Review labels, sent as a shields.io badge on its own line above the comment so GitHub shows it:
 *  [key, label, badge colour, the theme colour that matches it]. */
export const TAGS = [["statement", "Statement", "green", "ansi2"], ["question", "Question", "blue", "ansi4"], ["nit", "Nit", "purple", "ansi5"], ["minor", "Minor", "yellow", "ansi3"], ["major", "Major", "red", "ansi1"]];
const BADGE = /^!\[(statement|question|nit|minor|major)\]\(https:\/\/img\.shields\.io\/badge\/[^)\s]*\)\s*/;
export const tagBody = (tag, text) => (tag ? `![${tag}](https://img.shields.io/badge/${tag}-${TAGS.find(([k]) => k === tag)[2]})\n${text}` : text);
export function splitTag(body) {
  const m = BADGE.exec(body ?? "");
  return m ? { tag: m[1], text: body.slice(m[0].length) } : { tag: null, text: body ?? "" };
}

// Side by side: each row's place as { l, r } (row indices, null for blank) or { hunk }. Context sits on both sides;
// a run of deletions pairs line for line with the additions that follow it.
export function pairRows(rows) {
  const out = [];
  let dels = [], adds = [];
  const flush = () => { for (let i = 0; i < Math.max(dels.length, adds.length); i++) out.push({ l: dels[i] ?? null, r: adds[i] ?? null }); dels = []; adds = []; };
  rows.forEach((r, i) => {
    if (r.kind === "del") { if (adds.length) flush(); dels.push(i); }
    else if (r.kind === "add") adds.push(i);
    else { flush(); out.push(r.kind === "hunk" ? { hunk: i } : { l: i, r: i }); }
  });
  flush();
  return out;
}

// The Git panel's tabs, in order: [key, label].
export const TABS = [["changes", "Changes"], ["log", "Git log"], ["prs", "Pull requests"]];
export const isTab = (tab) => TABS.some(([key]) => key === tab);

// ← / → walk the PR list's Open · Closed · All only while ↑ / ↓ walk that list: once a PR's files are open (the rail
// may still show beside them) the arrows are the files', and the search box keeps ← / → for its caret.
export const tabArrows = ({ listShows, filesOpen, inSearch }) => listShows && !filesOpen && !inSearch;

// The compare's branch picker. for-each-ref "%(refname)\t%(committerdate:iso-strict)" lines -> branches, newest first as
// given: ref (what a pick saves: the short ref, `main` or `origin/main`), name (shown: a remote's without its remote),
// tag ("local" or the remote's name), at. A remote's HEAD is skipped.
export const parseBranches = (out) => out.split("\n").filter(Boolean).map((l) => l.split("\t")).flatMap(([full, at]) => {
  if (full.startsWith("refs/heads/")) { const name = full.slice(11); return [{ ref: name, name, tag: "local", at }]; }
  const [remote, ...rest] = full.replace(/^refs\/remotes\//, "").split("/"), name = rest.join("/");
  return !name || name === "HEAD" ? [] : [{ ref: `${remote}/${name}`, name, tag: remote, at }];
});

// The picker's rows: branches whose ref holds q (any case), without the other side's ref or (head side) this branch,
// each with hit: where q sits in its name ([start, end], bold) or null. The head side starts with this branch, with
// its uncommitted work (null), when its name holds q.
export function pickerRows(branches, q, { other, here, head }) {
  const k = q.trim().toLowerCase(), at = (s) => (k ? s.toLowerCase().indexOf(k) : -1);
  const rows = branches.filter((b) => b.ref !== other && !(head && b.ref === here) && b.ref.toLowerCase().includes(k))
    .map((b) => ({ ...b, hit: at(b.name) >= 0 ? [at(b.name), at(b.name) + k.length] : null }));
  return head && here.toLowerCase().includes(k) ? [null, ...rows] : rows;
}

// A PR's branch here is only its own if the PR isn't from a fork. Unknown counts as a fork: the branch here could be
// someone else's of the same name.
const ownBranch = (pr) => pr?.isCrossRepository === false && Boolean(pr.headRefName);
const URGENCY = ["blocked", "working", "done"]; // ui.js URGENT's order

// The most urgent state of the agents in this computer's worktrees on an open PR's branch, or null. worktrees: the repo's
// { path, branch } (git-read parseWorktrees). agents: each worktree's agents' most urgent state, by its path (log-nav
// agentStates): only those on the repo's machine, and not those in a worktree inside it.
export function agentOnPR(pr, worktrees, agents) {
  if (pr?.state !== "OPEN" || !ownBranch(pr)) return null;
  const here = new Set(worktrees.filter((w) => w.branch === pr.headRefName).map((w) => agents.get(w.path)));
  return URGENCY.find((state) => here.has(state)) ?? null;
}

// The PR's branch here, of refs ([{ ref, oid }] read here): its local branch, then origin's copy; only whole names count.
export function branchesHere(pr, refs) {
  if (!ownBranch(pr)) return [];
  // A limit: when origin is a fork and the forge is its parent, agent marks and this match origin's branch by name, as Compare branches does.
  return [`refs/heads/${pr.headRefName}`, `refs/remotes/origin/${pr.headRefName}`].flatMap((name) => refs.filter((r) => r.ref === name));
}

// The full ref Show in Git log filters by, or null: origin's copy of the PR's branch, else the local branch, and of the
// two the one at the PR's head if there is one, as the Git log's Pull requests group picks it (headsOf, in refname order).
export function logRef(pr, refs) {
  const here = branchesHere(pr, refs);
  return (headsOf(here).get(pr.headRefOid) ?? here.at(-1))?.ref ?? null;
}
