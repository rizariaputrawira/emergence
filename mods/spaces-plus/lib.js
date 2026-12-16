// The worktree tree, pure (no herdr import) so it can be tested.

const base = (path) => path.replace(/\/+$/, "").split("/").pop();

// `git for-each-ref --format='%(refname:short) %(upstream:track)' refs/heads`.
export function parseTrack(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const [name, ...rest] = line.split(" "), t = rest.join(" ");
    if (name) out[name] = { ahead: Number(/ahead (\d+)/.exec(t)?.[1] ?? 0), behind: Number(/behind (\d+)/.exec(t)?.[1] ?? 0) };
  }
  return out;
}

// `git for-each-ref --merged HEAD --format="%(refname:lstrip=2) %(objectname)" refs/heads` and `git rev-parse HEAD` ->
// the branches merged into the main checkout, less those still at HEAD: a new worktree (a sub-agent's) isn't done.
export function mergedBranches(refs, head) {
  const at = head.trim();
  return new Set(refs.split("\n").map((l) => l.trim().split(" ")).filter(([b, sha]) => b && sha !== at).map(([b]) => b));
}

// ordered() rows ({w, i, g, tree}) -> rows with keys, each repo's worktrees that have no space yet (greyed) after
// the nested spaces of its first main space (a bare repo has none: after its first space). An open worktree is
// matched by path or branch: git and rev-parse can print one path two ways (/tmp vs /private/tmp).
// `archived`: JSON [machine, path] -> the space closed by archiving it (or null); those aren't listed.
// The worktrees with no space fold into one "others" row (open when `othersOpen` has the repo's space id), then
// "clean": Clean up, ticking those whose branch is in the tree's `merged` (keys as worktree-sweep's items).
export function addWorktrees(rows, trees, folded, archived = {}, othersOpen = new Set()) {
  const out = [];
  const placed = new Set();
  for (let n = 0; n < rows.length; n++) {
    const r = rows[n];
    if (r.tree) continue; // drawn with its main below
    const row = { ...r, kind: "space", key: `s:${r.w.id}`, kids: 0, parent: null };
    out.push(row);
    if (!r.g || (r.g.linked && !trees[r.g.repo]?.list.some((wt) => wt.bare)) || placed.has(r.g.repo)) continue;
    placed.add(r.g.repo);
    if (!trees[r.g.repo]) row.unread = true; // its worktrees aren't read yet: ← mustn't close it (closeTarget)
    const kids = [], rest = [];
    for (let k = n + 1; k < rows.length && rows[k].tree; k++) kids.push({ ...rows[k], kind: "space", key: `s:${rows[k].w.id}`, kids: 0, parent: row.key });
    const same = rows.filter((s) => s.g?.repo === r.g.repo);
    const tops = new Set(same.map((s) => s.g.top)), branches = new Set(same.map((s) => s.g.branch));
    const on = JSON.parse(r.g.repo)[0];
    const tree = trees[r.g.repo];
    for (const wt of tree?.list ?? []) {
      if (wt.bare || wt.prunable || tops.has(wt.path) || (wt.branch && branches.has(wt.branch))) continue;
      if (JSON.stringify([on, wt.path]) in archived) continue;
      const track = (wt.branch && tree.track[wt.branch]) || { ahead: 0, behind: 0 };
      rest.push({ kind: "wt", key: `p:${JSON.stringify([on, wt.path])}`, parent: row.key, on, repo: r.g.repo, path: wt.path, label: wt.branch ?? base(wt.path), branch: wt.branch ?? null, ahead: track.ahead, behind: track.behind });
    }
    row.kids = kids.length + rest.length;
    if (rest.length) {
      const open = othersOpen.has(r.w.id), merged = tree.merged ?? new Set();
      kids.push({ kind: "others", key: `o:${r.w.id}`, parent: row.key, on, repo: r.g.repo, id: r.w.id, n: rest.length, open });
      if (open) kids.push(...rest, { kind: "clean", key: `c:${r.w.id}`, parent: row.key, on, repo: r.g.repo,
        ticks: rest.filter((w) => w.branch && merged.has(w.branch)).map((w) => JSON.stringify([w.on, w.path])) });
    }
    if (!folded.has(r.w.id)) out.push(...kids);
  }
  return out;
}

// The machine a row is on (null: this computer).
export const machineOf = (r) => (r.w ? r.w.machine : r.on) ?? null;

// The repo a row is in, or under (null: none).
export const repoOf = (r) => r?.g?.repo ?? r?.repo ?? null;

// Whether a row itself matches Spaces' filter: a space's name, or the label of a worktree with none, contains the text
// as plain text, ignoring case and the blanks around it. "Other worktrees" and "Clean up…" never do.
export function isMatch(r, text) {
  const name = r.kind === "space" ? r.w.name : r.kind === "wt" ? r.label : null;
  return name !== null && name.toLowerCase().includes(text.trim().toLowerCase());
}

// addWorktrees' rows, filtered: each match and its parent, in the same order. Blank text: every row.
export function matchSpaces(rows, text) {
  if (!text.trim()) return rows;
  const keep = new Set(rows.filter((r) => isMatch(r, text)).flatMap((r) => [r.key, r.parent]));
  return rows.filter((r) => keep.has(r.key));
}

// The cursor after a refresh: kept if still there, else the nearest row before it that is, else the first.
export function nearest(keys, old, cur) {
  if (keys.includes(cur)) return cur;
  for (let i = old.indexOf(cur) - 1; i >= 0; i--) if (keys.includes(old[i])) return old[i];
  return keys[0] ?? null;
}

// The worktree a row stands for, for archive and delete: a greyed worktree, or an open space in a linked worktree.
// null for a main checkout (git can't remove it) or a folder outside git.
export function actionTarget(r) {
  if (r.kind === "wt") return { repo: r.repo, on: r.on, path: r.path, label: r.label, branch: r.branch ?? null, space: null };
  if (!r.g?.linked) return null;
  return { repo: r.g.repo, on: JSON.parse(r.g.repo)[0], path: r.g.top, label: r.g.branch, branch: r.g.branch ?? null, space: r.w.id };
}

// The space ← closes (close-key.js): a space row with no worktree for ← to delete and no rows under it to fold: a folder
// Git said is no repo, or a main checkout with nothing listed under it. null for any other row, and while Git hasn't
// answered, or a main checkout's worktrees haven't been read (it could still be a worktree, or have rows to fold).
export function closeTarget(r) {
  if (r?.kind !== "space" || r.kids || r.unread || actionTarget(r) || !(r.g || r.noRepo)) return null;
  return { id: r.w.id, name: r.w.name, folder: r.w.folder };
}

// What the keys do on the cursor's row (main.js key(), in its order), for the header while the list has the keyboard.
export function hintOf(r, folded) {
  if (!r) return "";
  if (r.kind === "others") return r.open ? "← hide" : "→ show";
  if (r.kind === "clean") return "↵ choose";
  if (actionTarget(r)) return "⌫ delete  a archive";
  if (closeTarget(r)) return "⌫ close  ↵ open";
  return r.kids ? (folded ? "→ unfold" : "← fold") : "↵ open";
}

// Archived worktrees open again in a space (from ⌘E Jump): not the space the archive closed, which can still be
// on its way out. Their keys leave the archive.
export function reopened(archived, rows) {
  return rows.filter((r) => r.g?.linked).map((r) => [JSON.stringify([JSON.parse(r.g.repo)[0], r.g.top]), r.w.id])
    .filter(([k, id]) => k in archived && archived[k] !== id).map(([k]) => k);
}

// What a row is for the Agents graph's ring (agent-graph lib's ringed): a space, or a worktree no space has open.
export function cursorOf(r) {
  if (r?.kind === "wt") return { kind: "worktree", on: r.on, path: r.path };
  return r?.w ? { kind: "space", id: r.w.id } : null;
}

// `git status --porcelain`'s exec result -> how many files have uncommitted changes (untracked too); null: git failed.
export function changeCount(st) {
  return st.code === 0 ? st.stdout.split("\n").filter(Boolean).length : null;
}

// The red line under the delete confirm's Delete permanently (`git worktree remove --force`): what it loses.
export function forceWarn(n) {
  const what = n === null ? "any uncommitted changes" : `its ${n} uncommitted change${n === 1 ? "" : "s"}`;
  return `Delete permanently loses ${what}. Can't be undone.`;
}

// The delete confirm's sentence, for headOf's answer and onlyHereCount's. HEAD can name a branch that doesn't exist, so
// its branch stays only if its commits check gave a number (that check fails without one).
export function removes({ known, branch }, n) {
  if (known && !branch) return "Removes this folder from disk. It isn't on a branch.";
  return `Removes this folder from disk.${branch && typeof n === "number" ? " Its branch stays." : ""}`;
}

// git's args for commits on a worktree's HEAD that no remote and no other local branch has: what lives only there.
// --exclude takes the bare branch name under --branches. (A worktree's own branch is kept on delete; detached, they'd
// be left behind.)
export const onlyHereArgs = (branch) => ["rev-list", "--count", "HEAD", "--not", "--remotes", ...(branch ? [`--exclude=${branch}`] : []), "--branches"];

// onlyHereArgs' exec result -> how many commits; null: couldn't check (it failed, or its output isn't a number to
// trust), which is never 0. worktree-sweep lib has both, and null's words below (a test keeps them equal).
export function onlyHereCount(r) {
  const n = r.code === 0 && /^\d+\n?$/.test(r.stdout) ? Number(r.stdout) : null;
  return Number.isSafeInteger(n) ? n : null;
}

// The amber line on a delete or archive confirm for those commits (n from onlyHereCount), or null when there are none.
export function keptNote(n, branch) {
  if (n === null) return "Couldn't check for commits that are only here.";
  if (!n) return null;
  const [c, are, them] = n === 1 ? ["1 commit", "is", "it"] : [`${n} commits`, "are", "them"];
  return branch ? `${c} ${are} only on ${branch}: not pushed or merged. The branch keeps ${them}.`
    : `${c} here ${are} on no branch or remote: deleting leaves ${them} behind.`;
}

// A repo's name from its git folder: /x/app/.git -> app, /x/app.git (bare) -> app.
export const repoName = (repo) => repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");

// The bulk delete dialog's list (worktree-sweep): every linked worktree in one repo's `list`, archived ones too, never
// a main checkout (git lists it first; a bare repo's own entry too), a bare or a prunable one. `opens`: the open spaces in
// linked worktrees, [{repo, top, branch, id}], matched by path or branch as addWorktrees does: the space to close.
export function sweepItems(repo, list, opens, archived = {}) {
  const [on, dir] = JSON.parse(repo);
  return list.slice(1).filter((wt) => !wt.bare && !wt.prunable).map((wt) => {
    const key = JSON.stringify([on, wt.path]);
    const open = opens.find((o) => o.repo === repo && (o.top === wt.path || (wt.branch && o.branch === wt.branch)));
    return { key, on, path: wt.path, label: wt.branch ?? base(wt.path), branch: wt.branch ?? null, repo: repoName(dir), space: open?.id ?? null, archived: key in archived };
  });
}

// The notice after a bulk delete: labels removed, labels skipped (they could lose work: changes, commits on no branch,
// or a check that failed), [label, git's error] refused. Never that branches stay: nothing has just read them.
export function sweepReport(removed, skipped, failed) {
  const n = removed.length;
  const body = [skipped.length ? `Skipped ${skipped.length} that could lose work: ${skipped.join(", ")}.` : "",
    ...failed.map(([label, err]) => `Couldn't delete ${label}: ${err.replace(/\.$/, "")}.`)].filter(Boolean).join(" ");
  return { title: n ? `Deleted ${n} worktree${n === 1 ? "" : "s"}` : "No worktrees deleted", body,
    level: failed.length ? "error" : skipped.length ? "warning" : "success" };
}

// A row's note: the repo its first terminal is in and its branch, each only where it says something new. The repo goes
// when it's the name, or under its main checkout (`tree`); main and master go (nearly every space is on one), and a
// branch that is the name, or whose part after the last slash is.
export function branchNote({ name, repo, branch, tree }) {
  const same = (a) => a.toLowerCase() === name.toLowerCase();
  const on = branch ?? "detached";
  const said = on === "main" || on === "master" || same(on) || same(on.split("/").pop());
  return [tree || same(repo) ? "" : repo, said ? "" : on].filter(Boolean).join(" \u00b7 ");
}

// The Git a row's card reads: JSON [machine, folder] of its worktree, the same for a space's row and a greyed worktree's
// at one place. null: not in a Git repo (or not a place at all), so nothing to read.
export function hoverKey(r) {
  const path = r.kind === "wt" ? r.path : r.kind === "space" ? r.g?.top : null;
  return path ? JSON.stringify([machineOf(r), path]) : null;
}

// What a row's card is about: its hoverKey, else for a space that isn't a Git repo (or not known to be one) JSON
// ["space", id], a card that reads nothing. null: no card ("others", "clean").
export const cardKeyOf = (r) => hoverKey(r) ?? (r.kind === "space" ? JSON.stringify(["space", r.w.id]) : null);

// Whether a pointer move is past the edges of the element that heard it. On an edge is inside, and so is a move that
// can't be judged (no box yet). It uses local_position and the box's size, as they are: Herdr's docs give positions in
// window px and don't say for the box, but its own win98 mod takes both to be the same.
export function isOutside(e) {
  const { x, y } = e?.local_position ?? {}, { width, height } = e?.bounds ?? {};
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return false;
  return x < 0 || y < 0 || x > width || y > height;
}

// Whether a window this wide (layout px) has room for the card beside a row of a sidebar this wide. Without room, Herdr
// would move the card left, over its own row. If the window's width isn't known, there's room. If the sidebar's isn't,
// it counts as the widest it can be.
export function hasRoom(width, sidebar) {
  const from = (Number.isFinite(sidebar) ? sidebar : SIDEBAR_MAX) - LIST_SIDE; // the rows' right edge
  return !Number.isFinite(width) || width <= 0 || width >= from + CARD_GAP + CARD_W + CARD_EDGE;
}

// The first working agent (of agents(), in its order) in the worktree at hoverKey `key`. An agent is where its pane's
// folder is, on its space's machine: in the deepest of `worktrees` ([machine, folder]) that holds it, by whole names
// (/a/b doesn't hold /a/bc). One whose folder or machine isn't known is nowhere.
export function agentIn(key, worktrees, { agents, panes, spaces }) {
  const [on, place] = JSON.parse(key);
  const tops = worktrees.filter(([machine]) => machine === on).map(([, top]) => top);
  const holds = (top, cwd) => `${cwd}/`.startsWith(`${top.replace(/\/+$/, "")}/`);
  return agents.find((a) => {
    if (a.status !== "working") return false;
    const cwd = panes.find((p) => p.pane === a.pane)?.cwd, space = spaces.find((s) => s.id === a.space);
    if (!cwd || typeof cwd !== "string" || !space || (space.machine ?? null) !== on) return false;
    return tops.filter((top) => holds(top, cwd)).reduce((a, b) => (b.length > a.length ? b : a), "") === place;
  }) ?? null;
}

// Spaces' sizes (px): its header (shorter than the other sections': it tops the sidebar), a row (all alike, a
// worktree's too), and the room under the list, which the inbox leaves under its cards too
// (mods/sidebar.test.js holds the sections' copies together).
export const HEADER_H = 31, ROW_H = 28, LIST_PAD = 14;
// The room at each side of the list's rows, and the widest the sidebar can be (layouts/emergence.json's max).
export const LIST_SIDE = 8, SIDEBAR_MAX = 480;
// The card beside a row: from the row to the card, its width (card.js draws it with this, and hover.test.js checks it's drawn so),
// and the least room from there to the window's edge.
export const CARD_GAP = 24, CARD_W = 300, CARD_EDGE = 8;
// The filter box, while it's open, and the room under it.
export const BOX_H = 30, BOX_GAP = 6;
