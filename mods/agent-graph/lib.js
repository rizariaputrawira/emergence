// Host-free logic: terminals + git facts -> tree, tree -> positioned nodes and edges.
import { ctxMeter } from "./ctx-meter.js";

export const RANK = { blocked: 0, done: 1, working: 2, idle: 3 };
const rank = (s) => RANK[s] ?? 3;
// order: finished sub-agents newest first, the history card after the running ones.
const byRank = (a, b) => a.rank - b.rank || (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name);
const tail = (p, n = 1) => (p ?? "").split("/").filter(Boolean).slice(-n).join("/") || "/";

export { cleanTitle } from "./task.js"; // shared/task.js

// `git rev-parse --path-format=absolute --show-toplevel --git-common-dir --abbrev-ref HEAD` -> facts.
// git facts for a folder that no longer exists (a deleted worktree): its terminals draw no card.
export const GONE = Object.freeze({ gone: true });

// " in <worktree>" for an isolated sub-agent, marked once git finds its worktree deleted ("" without one).
export const worktreeNote = (path, facts) => (path ? ` in ${tail(path)}${facts?.gone ? " (worktree deleted)" : ""}` : "");

export function parseRevParse(stdout) {
  const [top, common, branch] = stdout.trim().split("\n");
  return top && common ? { top, common, branch: branch === "HEAD" ? null : branch ?? null } : null;
}

// `gh pr list --json ...` -> branch -> newest PR (highest number).
export function prsByBranch(list) {
  const m = new Map();
  for (const p of list) if (!m.has(p.headRefName) || m.get(p.headRefName).number < p.number) m.set(p.headRefName, p);
  return m;
}

// `glab mr list` JSON -> the PR fields prsByBranch and prChip read (GitLab has no review decision here).
const MR_STATE = { opened: "OPEN", merged: "MERGED", closed: "CLOSED", locked: "CLOSED" };
export const mrsAsPRs = (list) => list.map((m) => ({ number: m.iid, state: MR_STATE[m.state] ?? "OPEN", isDraft: Boolean(m.draft),
  headRefName: m.source_branch, title: m.title, url: m.web_url, reviewDecision: null }));

// The chip a worktree shows for its PR (or none).
export function prChip(pr) {
  if (!pr) return { state: "none", label: "No PR" };
  const state = pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.isDraft ? "draft" : "open";
  const review = state === "open" ? { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "review" }[pr.reviewDecision] : null;
  return { state, review: review ?? null, number: pr.number, title: pr.title ?? "", label: `#${pr.number} ${state}${review ? ` · ${review}` : ""}` };
}

const repoName = (common) => (common.endsWith("/.git") ? tail(common.slice(0, -5)) : tail(common).replace(/\.git$/, ""));

/**
 * items: [{ id, parent, machine, cwd, status, agent, name, ... }]
 * git: (machine, cwd) -> { top, common, branch, ahead, behind } | null (not a repo)
 * prs: (machine, common) -> Map branch -> PR, or undefined while unknown
 * cursor: where the sidebar's keyboard is (sidebarCursor): { kind: "agent", id } an Inbox card, { kind: "space", id },
 *   { kind: "worktree", on, path } a worktree no space has open; null: the focused terminal (focused) is where you are.
 * subs: in-process sub-agents as items (subItems): children of their agent; Active only never drops one by itself, and
 *   a finished one never keeps its agent.
 * -> repos [{ id, kind, name, machine, rank, worktrees: [{ id, kind, top, branch, path, ahead, behind, pr, rank, here, agents: [item + rank + here + children] }] }]
 * here marks where you are (the graph rings it): an agent for an Inbox card or the focused terminal, the worktrees of a
 * space's agents, an unopened worktree's own. Active only still draws what the sidebar cursor marks, so its ring has a card.
 */
export function buildTree(items, git, prs, { activeOnly = false, cursor = null, focused = null, subs = [] } = {}) {
  const all = [...items, ...subs];
  const ids = new Set(all.map((i) => i.id));
  const kids = new Map();
  const nodes = all.map((i) => ({ ...i, children: [] }));
  for (const n of nodes) if (n.parent && ids.has(n.parent) && n.parent !== n.id) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)).push(n);
  const inSpace = (n) => cursor?.kind === "space" && n.space === cursor.id;
  const inproc = (n) => n.sub || n.history || n.shellCard || n.shell; // in-process sub-agents, their history card, shells
  // Most urgent status in a subtree; Active only drops idle ones, but not the sidebar cursor's, a space's agents, or one
  // holding them (an idle child that survived was kept).
  const settle = (n) => {
    n.children = (kids.get(n.id) ?? []).map(settle).filter(Boolean).sort(byRank);
    n.rank = Math.min(rank(n.status), ...n.children.map((c) => c.rank));
    n.here = cursor ? cursor.kind === "agent" && n.id === cursor.id : n.id === focused;
    // open shells keep their agent too: an agent that's done but left scripts running is still news
    const kept = (cursor && n.here) || inSpace(n) || n.children.some((c) => (c.rank === RANK.idle && !inproc(c)) || c.shellCard);
    return activeOnly && n.rank === RANK.idle && !kept && !inproc(n) ? null : n;
  };
  const spaceIn = (a) => inSpace(a) || a.children.some(spaceIn);
  const worktreeHere = (w) => cursor?.kind === "space" ? w.agents.some(spaceIn)
    : cursor?.kind === "worktree" && w.top != null && w.top === cursor.path && (w.machine || null) === (cursor.on || null);
  const roots = nodes.filter((n) => !(n.parent && ids.has(n.parent) && n.parent !== n.id)).map(settle).filter(Boolean);

  const repos = new Map();
  for (const n of roots) {
    const g = git(n.machine, n.cwd);
    if (g?.gone) continue;
    const rid = g ? `${n.machine ?? ""}|${g.common}` : `${n.machine ?? ""}|none`;
    const repo = repos.get(rid) ?? repos.set(rid, g
      ? { id: rid, kind: "repo", name: repoName(g.common), machine: n.machine, worktrees: new Map() }
      : { id: rid, kind: "none", name: "Not in git", machine: n.machine, worktrees: new Map() }).get(rid);
    const wid = `${n.machine ?? ""}|${g ? g.top : n.cwd ?? "?"}`;
    if (!repo.worktrees.has(wid)) {
      const list = g && prs(n.machine, g.common);
      repo.worktrees.set(wid, g
        ? { id: wid, kind: "worktree", machine: n.machine, top: g.top, branch: g.branch, name: g.branch ?? tail(g.top), path: tail(g.top, 2), ahead: g.ahead ?? 0, behind: g.behind ?? 0, pr: list ? prChip(g.branch && list.get(g.branch)) : null, agents: [] }
        : { id: wid, kind: "folder", machine: n.machine, branch: null, name: tail(n.cwd), path: n.cwd ?? "", pr: null, agents: [] });
    }
    repo.worktrees.get(wid).agents.push(n);
  }
  const out = [...repos.values()].map((r) => {
    const worktrees = [...r.worktrees.values()].map((w) => {
      w.agents.sort(byRank);
      w.rank = Math.min(...w.agents.map((a) => a.rank));
      w.here = worktreeHere(w);
      return w;
    }).sort(byRank);
    return { ...r, worktrees, rank: Math.min(...worktrees.map((w) => w.rank)) };
  });
  return out.sort((a, b) => a.rank - b.rank || (a.kind === "none") - (b.kind === "none") || a.name.localeCompare(b.name));
}

export const SIZE = { repo: { w: 200, h: 64 }, worktree: { w: 252, h: 64 }, agent: { w: 268, h: 64 } };
const GAP_X = 72, ROW = 76, REPO_GAP = 16;
const statusOf = (r) => Object.keys(RANK)[r] ?? "idle";

/**
 * Layered columns: repo | worktree | agent | sub-agent...; each leaf takes a row,
 * parents sit centred on their children. -> { nodes, edges, width, height }
 * nodes: { id, kind, x, y, w, h, data }; edges: { from, to, status, a: {x,y}, b: {x,y} } (right-mid -> left-mid).
 */
export function layout(repos) {
  const nodes = [], edges = [];
  const colX = (c) => (c === 0 ? 0 : c === 1 ? SIZE.repo.w + GAP_X : SIZE.repo.w + SIZE.worktree.w + 2 * GAP_X + (c - 2) * (SIZE.agent.w + GAP_X));
  let y = 0, right = 0;
  const place = (kind, data, col) => {
    const kids = kind === "repo" ? data.worktrees : kind === "worktree" ? data.agents : data.children;
    const placed = kids.map((c) => place(kind === "repo" ? "worktree" : "agent", c, col + 1));
    const s = SIZE[kind];
    const mid = (n) => n.y + n.h / 2;
    const cy = placed.length ? (mid(placed[0]) + mid(placed[placed.length - 1])) / 2 : y + s.h / 2;
    if (!placed.length) y += ROW;
    const n = { id: `${kind[0]}:${data.id}`, kind, x: colX(col), y: cy - s.h / 2, w: s.w, h: s.h, data };
    nodes.push(n);
    right = Math.max(right, n.x + n.w);
    for (const p of placed) edges.push({ from: n.id, to: p.id, status: statusOf(p.data.rank), a: { x: n.x + n.w, y: cy }, b: { x: p.x, y: mid(p) } });
    return n;
  };
  repos.forEach((r, i) => {
    if (i) y += REPO_GAP;
    place("repo", r, 0);
  });
  return { nodes, edges, width: right, height: Math.max(0, y - (ROW - SIZE.agent.h)) };
}

// Two theme colours (#rrggbb) blended, k of `b`: an opaque stand-in for `b` at alpha k over `a`.
export const mix = (a, b, k) => "#" + [1, 3, 5].map((i) =>
  Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - k) + parseInt(b.slice(i, i + 2), 16) * k).toString(16).padStart(2, "0")).join("");

// Inbox and Spaces each share their cursor (null without the keyboard); while it moves between them both can be
// set for a moment, and the newer one is where it went.
export const sidebarCursor = (inbox, spaces) => (inbox && spaces ? (inbox.at > spaces.at ? inbox : spaces) : inbox ?? spaces ?? null);

// How the panel opens, each time (nothing remembered): on Active when an agent works or needs you, else on All.
export const openOnActive = (items) => items.some((i) => i.agent && (i.status === "working" || i.status === "blocked"));

// While you're on All, the Active count lights when Active has something for you: "blocked" (an agent needs you) over
// "working", else null. Not armed once you've switched yourself while agents were active: All was your choice.
export function activeNudge(items, { onAll, armed }) {
  const agents = onAll && armed ? items.filter((i) => i.agent) : [];
  return agents.some((i) => i.status === "blocked") ? "blocked" : agents.some((i) => i.status === "working") ? "working" : null;
}

// The Active | All switch's counts: Active is what the Active view shows (every agent but the idle), All every agent.
export function filterCounts(items) {
  const agents = items.filter((i) => i.agent);
  return { active: agents.filter((i) => i.status !== "idle").length, all: agents.length };
}


// ---- In-process sub-agents: Claude Code's Task/Agent and omp's task (subagents.py reads their logs) ----

export { harnessOf } from "./harness.js"; // shared/harness.js: subagents.py's harness
export const READ = ["claude", "codex", "omp", "pi"]; // the harnesses it has an adapter for (fixtures/harnesses.json); OpenCode: not yet

// What subagents.py is asked about: this computer's agents it reads (remote machines: not yet), with their git top and
// folder (a pi's session is found by its folder, never one another pane had: taken); and the agents that have ended
// (trackSessions), by the session remembered while they ran.
export const subRequests = (items, top, sessions = {}) => [
  ...items.filter((i) => !i.machine && i.agent && i.pid && READ.includes(i.harness)).map((i) => ({ address: i.id, pid: i.pid, harness: i.harness, top: top(i), cwd: i.cwd ?? null,
    ...(i.harness === "pi" ? { taken: Object.values(sessions).filter((e) => e.harness === "pi" && e.address !== i.id).map((e) => e.session) } : {}) })),
  ...Object.values(sessions).filter((e) => e.endedAt != null).map((e) => ({ address: `ended:${e.session}`, session: e.session, harness: e.harness, top: e.top ?? null, kind: e.kind ?? null })),
];

// ---- Each live agent's context in the list (status-plus context.py, by the session subagents.py found) ----

const CTX_MS = 10000;
export const CTX_COLS = 8; // the list's meter: 2 rows of 8
// Read now? In the list (view: "list" while it shows), at once, then at most every CTX_MS.
export const ctxDue = (view, last, now) => view === "list" && (last == null || now - last >= CTX_MS);
// What context.py is asked (agents: subagents.py's answer): this computer's live agents with a session, each with the
// folder (its project settings) and pid (its own environment) the bar sends, so their points agree.
export const ctxRequests = (items, agents) => items.filter((i) => !i.machine && typeof agents[i.id]?.session === "string")
  .map((i) => ({ address: i.id, harness: i.harness, session: agents[i.id].session, cwd: i.cwd ?? null, pid: i.pid ?? null }));
// A row's figure (shared/ctx-meter.js, 8 columns); nothing when its session or usage wasn't found.
export const ctxFigure = (c, name) => (Number.isInteger(c?.used) ? ctxMeter(c, CTX_COLS, name) : null);

// The sessions of this computer's claude and omp agents (subagents.py gives each live one's), so an agent that ends
// keeps its sub-agents in the graph for the Sub-agent history window (endedItems). sessions: { id: { session, harness,
// address, cwd, top, name, program, space, kind, endedAt } }, endedAt null while it runs. A session no longer running
// gets endedAt now (its agent's scan failing once isn't an end); one ended before `since` goes (main.js passes the
// longest window, so lowering the setting hides ended agents rather than losing them). -> { sessions, save }: save when one is new, ended or gone (shared agent-graph.ended), not for a title change.
export function trackSessions(prev, items, scan, top, now, since) {
  const live = new Map(items.filter((i) => !i.machine && i.agent && i.pid && READ.includes(i.harness)).map((i) => [i.id, i]));
  const sessions = {};
  let save = false;
  for (const [id, i] of live) {
    const s = scan?.[id]?.session;
    if (!s) continue;
    const was = prev[s];
    sessions[s] = { session: s, harness: i.harness, address: id, cwd: i.cwd, top: top(i) ?? was?.top ?? null, name: i.name, program: i.program ?? null,
      space: i.space ?? null, kind: scan[id].costKind ?? was?.kind ?? null, endedAt: null };
    if (!was || was.endedAt != null) save = true;
  }
  for (const [s, e] of Object.entries(prev)) {
    if (sessions[s]) continue;
    // still running only if its agent couldn't be read this time (no answer, or an error); an answer with no session
    // means no Claude there now, though Herdr may keep its report on the terminal
    // (or unsure: another pi shares its folder, so it can't say which session is its)
    const running = e.endedAt == null && live.has(e.address) && (!scan?.[e.address] || !!scan[e.address].error || !!scan[e.address].unsure);
    const endedAt = e.endedAt ?? (running ? null : now);
    if (endedAt != null && endedAt < since) { save = true; continue; }
    sessions[s] = { ...e, endedAt };
    if (endedAt !== e.endedAt) save = true;
  }
  return { sessions, save };
}

// The agents that ended and still have sub-agents in the window: a quiet card each where it worked (its folder), with
// its sub-agents under it (subItems). No terminal: clicking folds it, its details open from its session.
export const endedItems = (sessions, scan, since) => Object.values(sessions ?? {})
  .filter((e) => e.endedAt != null && (scan?.[`ended:${e.session}`]?.subagents ?? []).some((x) => (x.finishedAt ?? x.updatedAt ?? 0) >= since))
  .map((e) => ({ id: `ended:${e.session}`, parent: null, machine: null, cwd: e.cwd, agent: true, ended: e.endedAt, session: e.session, top: e.top ?? null,
    harness: e.harness, program: e.program ?? null, status: "idle", name: `${e.name} · ended`, kind: null, tab: null, space: e.space ?? null, pid: null }));

// subagents.py's agents (address -> { edited, subagents, ...metrics } | { error }) -> items for buildTree's subs:
// running ones work under their agent; finished ones are idle (never done: that's news only a terminal brings), under
// one history card per agent, newest first.
// since: finished ones older than this (ms) drop out (historySince; the Sub-agent history setting).
export const subItems = (items, scan, since = 0) => items.flatMap((i) => {
  const all = (scan?.[i.id]?.subagents ?? []).filter((s) => s.running || (s.finishedAt ?? s.updatedAt ?? 0) >= since);
  const done = all.filter((s) => !s.running), hid = `${i.id}#~earlier`;
  const base = { owner: i.id, machine: i.machine, cwd: i.cwd, agent: true, program: i.program, tab: null, space: i.space ?? null };
  const card = (s, parent) => ({ ...base, id: `${i.id}#${s.id}`, parent, status: s.running ? "working" : "idle", name: s.title, sub: s,
    m: own(s), order: s.running ? 0 : -(s.finishedAt ?? s.updatedAt ?? 0) });
  return [...all.filter((s) => s.running).map((s) => card(s, i.id)),
    ...(done.length ? [{ ...base, id: hid, parent: i.id, status: "idle", name: `${done.length} earlier sub-agent${done.length > 1 ? "s" : ""}`,
      history: done.length, order: 1 }] : []),
    ...done.map((s) => card(s, hid))];
});

// subagents.py's shells (a live Claude agent's background shells still open) -> items for buildTree's subs: one group
// card per agent ("7 shells", folded at first like the history card) and a row per shell under it, oldest first.
export const shellItems = (items, scan) => items.flatMap((i) => {
  const all = [...(scan?.[i.id]?.shells ?? [])].sort((a, b) => a.startedAt - b.startedAt), gid = `${i.id}#~shells`;
  if (!all.length) return [];
  const base = { owner: i.id, machine: i.machine, cwd: i.cwd, agent: true, program: i.program, tab: null, space: i.space ?? null, status: "idle" };
  return [{ ...base, id: gid, parent: i.id, name: `${all.length} shell${all.length > 1 ? "s" : ""}`, shellCard: all.length, oldest: all[0].startedAt,
    overran: all.filter((s) => s.overran).length, lastOutput: Math.max(...all.map((s) => s.outputAt ?? -Infinity)), order: 2 },
    ...all.map((s) => ({ ...base, id: `${gid}#${s.id}`, parent: gid, name: s.label, shell: s, order: s.startedAt }))];
});

// A shell row's line: "open 11h · output 3m ago · ran past its time limit". Facts, not a verdict: no "idle"/"running".
export const shellLine = (s, now) => [`open ${ago(s.startedAt, now)}`, s.outputAt ? `output ${ago(s.outputAt, now)} ago` : "no output",
  s.overran && "ran past its time limit", s.byDone && "its sub-agent finished"].filter(Boolean).join(" · ");

// A shell blinks while it's writing: output in the last few minutes (outputAt is to the minute, so 2–3). One that
// printed nothing for hours (a wait loop, a stuck command) sits still, however long it's been open.
export const WRITING_MS = 3 * 60_000;
export const shellWriting = (outputAt, now) => Number.isFinite(outputAt) && now - outputAt < WRITING_MS;
// Which shells blink now, "t1:b1 t3:c1": the graph reads again while any does, and redraws when this changes (the scan's
// answer doesn't, when a shell just goes quiet).
export const writingShells = (subs, now) => Object.entries(subs ?? {})
  .flatMap(([a, o]) => (Array.isArray(o?.shells) ? o.shells : []).filter((s) => shellWriting(s.outputAt, now)).map((s) => `${a}:${s.id}`)).join(" ");

// A shells card's line: "oldest 11h · 2 ran past their time limit" ("open 3h" for one shell).
export const shellsLine = (d, now) => [d.shellCard > 1 ? `oldest ${ago(d.oldest, now)}` : `open ${ago(d.oldest, now)}`,
  d.overran && (d.shellCard > 1 ? `${d.overran} ran past their time limit` : "ran past its time limit")].filter(Boolean).join(" · ");

export { PATTERNS, backdrop, grainOpacity, DOTS_DEFAULT, dotsAlpha } from "./backdrop.js"; // shared/backdrop.js: the canvas backdrop

// The oldest finished sub-agent shown: Emergence settings' Sub-agent history (shared agent-graph.history: 1, 3 or 7
// days), a week unless chosen and at most (an old saved 30 reads as a week).
export const historySince = (days, now) => now - ([1, 3, 7].includes(days) ? days : 7) * 86_400_000;

// The agents' own metrics from subagents.py, as m on their items.
export const metered = (items, scan) => items.map((i) => (scan?.[i.id] && !scan[i.id].error ? { ...i, m: own(scan[i.id]) } : i));

export const ago = (at, now) => { const m = Math.floor((now - at) / 60000); return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`; };

// A sub-agent card's state line.
export const subState = (s, now) => (s.running ? (s.action ? `Working · ${s.action}` : "Working") : `Finished ${ago(s.updatedAt, now)}`);

export const OVERLAP = 15 * 60000;

// Files two live writers (an agent, or a running sub-agent) both edited within OVERLAP and that are still uncommitted:
// path -> { rel, who: [ids] }. Same path, same worktree. Finished sub-agents are history, not writers; so is an agent that
// has ended ("ended:" address): its own edits are not counted, but its running sub-agents still are.
export function overlaps(scan, now, window = OVERLAP) {
  const by = new Map();
  const add = (id, edited) => { for (const e of edited ?? []) if (e.dirty && now - e.at <= window) {
    const o = by.get(e.path) ?? by.set(e.path, { rel: e.rel ?? e.path, who: [] }).get(e.path);
    if (!o.who.includes(id)) o.who.push(id);
  } };
  for (const [address, a] of Object.entries(scan ?? {})) {
    if (!address.startsWith("ended:")) add(address, a.edited);
    for (const s of a.subagents ?? []) if (s.running) add(`${address}#${s.id}`, s.edited);
  }
  return new Map([...by].filter(([, o]) => o.who.length > 1));
}

// The overlapping files any of `mine` (an id test) is writing.
export const conflictsOf = (ov, mine) => [...ov.values()].filter((o) => o.who.some(mine)).map((o) => o.rel);


// ---- Metrics: tool calls and cost, summed up the tree, and folding ----

// subagents.py's {tools, tokens, cost, costKind} -> a total that adds up: cost sums what has a price; unpriced: some
// tokens had none (the sum is then a floor); estimate: some of it is Claude at API prices on a subscription.
export const own = (x) => ({ tools: x?.tools ?? 0, tokens: x?.tokens ?? 0, cost: x?.cost ?? 0,
  unpriced: x?.cost == null && (x?.tokens ?? 0) > 0, estimate: x?.costKind === "estimate", agents: 0, subs: 0, shells: 0 });
const NONE = own(null);
export const addUp = (a, b) => ({ tools: a.tools + b.tools, tokens: a.tokens + b.tokens, cost: a.cost + b.cost,
  unpriced: a.unpriced || b.unpriced, estimate: a.estimate || b.estimate, agents: a.agents + b.agents, subs: a.subs + b.subs,
  shells: (a.shells ?? 0) + (b.shells ?? 0) });

// "$0.42", "$12", "$1.2k", "$15k".
export const money = (x) => (x < 9.995 ? `$${x.toFixed(2)}` : x < 999.5 ? `$${Math.round(x)}` : x < 9950 ? `$${(x / 1000).toFixed(1)}k` : `$${Math.round(x / 1000)}k`);
// "980", "1.2k", "12k", "1.2M", "12M", "1.2B".
export const tokens = (n) => (n < 1000 ? String(n) : n < 9950 ? `${(n / 1e3).toFixed(1)}k` : n < 999500 ? `${Math.round(n / 1e3)}k`
  : n < 9.95e6 ? `${(n / 1e6).toFixed(1)}M` : n < 999.5e6 ? `${Math.round(n / 1e6)}M` : `${(n / 1e9).toFixed(1)}B`);
// "≈ $1.20" (an estimate), "$1.20", "$1.20+" (some had no price), "1.2M tok" (none had), "" (nothing yet).
export const costLabel = (t) => (t.cost > 0 || (!t.unpriced && t.tokens > 0)
  ? `${t.estimate ? "≈ " : ""}${money(t.cost)}${t.unpriced ? "+" : ""}` : t.tokens > 0 ? `${tokens(t.tokens)} tok` : "");
// A card's metrics: "⚒ 66 · ≈ $1.20".
export const metricLine = (t) => [t.tools ? `⚒ ${t.tools}` : "", costLabel(t)].filter(Boolean).join(" · ");
// What a folded card hides: "3 agents · 5 sub-agents · ≈ $14".
export const summary = (t) => [t.agents && `${t.agents} agent${t.agents > 1 ? "s" : ""}`, t.subs && `${t.subs} sub-agent${t.subs > 1 ? "s" : ""}`,
  t.shells && `${t.shells} shell${t.shells > 1 ? "s" : ""}`, costLabel(t)].filter(Boolean).join(" · ");

const under = (n) => n.agents ?? n.children ?? [];
// Folded or not: the person's choice (id -> true folded / false open), else history and shells fold, live work stays open.
export const isFolded = (n, choices) => choices?.[n.id] ?? Boolean(n.history || n.shellCard);
// Earlier sub-agents and shells can be many: an opened history or shells card folds again each time the panel opens.
// Other choices stay.
export const refold = (choices) => Object.fromEntries(Object.entries(choices).filter(([id, v]) => !(v === false && (id.endsWith("#~earlier") || id.endsWith("#~shells")))));

/**
 * repos (buildTree) -> the same tree with, on every worktree and agent card: total (its own metrics plus everything
 * under it, with agents and sub-agents counted), below (what's under it alone), foldable (something is), folded, ids. A
 * folded card's subtree is gone, so layout and the list draw it as a leaf with below on its chip.
 */
export function fold(repos, choices) {
  const walk = (n) => {
    const kids = under(n).map(walk);
    const self = { ...(n.m ?? NONE), agents: n.agent && !n.sub && !n.history && !n.shellCard && !n.shell ? 1 : 0, subs: n.sub ? 1 : 0,
      shells: n.shellCard ?? 0 };
    const below = kids.reduce((t, k) => addUp(t, k.total), NONE);
    const foldable = kids.length > 0, folded = foldable && isFolded(n, choices);
    const shown = folded ? [] : kids;
    return { ...n, ...(n.agents ? { agents: shown } : { children: shown }), total: addUp(self, below), below, foldable, folded,
      ids: [n.id, ...kids.flatMap((k) => k.ids)] }; // its own and every id under it, folded or not (overlaps)
  };
  return repos.map((r) => ({ ...r, worktrees: r.worktrees.map(walk) }));
}

// Every card that folds, folded or not, from buildTree's tree (expand all / collapse all set them all).
export const foldables = (repos) => repos.flatMap((r) => r.worktrees.flatMap(function ids(n) {
  const kids = under(n);
  return kids.length ? [n.id, ...kids.flatMap(ids)] : [];
}));

// An isolated sub-agent's worktree (machine|top, a worktree card's id) -> who works there, a running sub-agent before
// finished ones: an orchestrator's worktrees otherwise show no agent, since its sub-agents sit under it (subItems).
export function worktreeOwners(items, subs) {
  const name = new Map(items.map((i) => [i.id, i.name]));
  const out = new Map();
  for (const s of subs.filter((s) => s.sub?.worktree).sort((a, b) => Number(!!b.sub.running) - Number(!!a.sub.running))) {
    const k = `${s.machine ?? ""}|${s.sub.worktree}`;
    if (!out.has(k)) out.set(k, { agent: name.get(s.owner), task: s.name, running: s.sub.running });
  }
  return out;
}

// The graph's terminals: live ones, minus the side chat slots (layout block side-slots, mods/side). A side chat is in
// the sidebar's Side chats; here, a click on it would swap the panel the graph is in for the Side view.
export const graphTerminals = (terminals, sideSlots) => terminals.filter((x) => x.state === "live" && !sideSlots.includes(x.name));

// ---- A sub-agent's details (the dialog a sub-agent card opens: detail.js) ----

// What subagents.py --detail needs to find one sub-agent: its agent's pid and harness, the worktree top, its id (scan:
// subagents.py's last answer, by agent).
// null: not one it reads (a history card, another machine, a harness it doesn't read).
export function detailRequest(card, items, top, scan = {}) {
  const o = card?.sub && items.find((i) => i.id === card.owner);
  if (!o || o.machine || !READ.includes(o.harness)) return null;
  if (o.session && !o.pid) return { session: o.session, harness: o.harness, top: o.top ?? top(o), id: card.sub.id }; // an ended agent (endedItems)
  if (!o.pid) return null;
  const session = o.harness === "pi" ? scan[o.id]?.session : null; // a pi: the session its scan found (found by folder: the same one)
  return { pid: o.pid, harness: o.harness, top: top(o), cwd: o.cwd ?? null, ...(session ? { session } : {}), id: card.sub.id };
}

// A shell row's window request: its agent's session, by the shell's task id. Only a local Claude agent that's running
// (subagents.py --shell reads the shells open under its process now).
export const SHELLS = ["claude", "codex", "omp"]; // harnesses with background shells: Claude's Bash calls, omp's services, Codex's exec sessions (pi has none)
export function shellRequest(card, items, top) {
  const o = card?.shell && items.find((i) => i.id === card.owner);
  return o && !o.machine && SHELLS.includes(o.harness) && o.pid ? { pid: o.pid, harness: o.harness, top: top(o), task: card.shell.id } : null;
}

// Its window's output heading. read: the output is what its agent last read of it (Codex keeps no output file).
export const shellSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.floor(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const shellOutputHead = (d, now) => !d ? "Output"
  : `${d.read ? "The last output its agent read" : d.more ? "Its last lines" : "Output"} · ${shellSize(d.bytes)}${d.outputAt != null ? ` · ${d.read ? "read" : "output"} ${ago(d.outputAt, now)} ago` : ""}`;

// "45s", "6m 26s", "1h 13m".
export function took(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

// "opus-5-5" from "claude-opus-5-5" or omp's "anthropic/claude-opus-5-5".
export const modelName = (m) => m?.replace(/^.*\//, "").replace(/^claude-/, "").replace(/:[a-z]+$/, "") || null; // pi: model:thinking
// What a cost tile's figure is: an estimate, an API key's bill, or the figure its agent recorded (omp, pi).
export const costNote = (m, d) => (m.estimate ? "at API prices" : d.costKind === "api" ? "API key" : d.costKind === "recorded" ? "its agent's own figure" : "");

// ---- A sub-agent's steps (its tool calls, the dialog's Steps tab) ----
// A step's kind (read, edit, run, search, web, agent, other) comes with it: each harness's adapter knows its own tools.

// [{ kind, n }], most first (ties as they first came).
export function toolMix(steps) {
  const n = new Map();
  for (const s of steps) n.set(s.kind, (n.get(s.kind) ?? 0) + 1);
  return [...n].map(([kind, k]) => ({ kind, n: k })).sort((a, b) => b.n - a.n);
}

// Rows for the timeline: a run of GROUP or more calls of one kind folds into { group, id, kind, steps, at, ms, ok }
// (ok/ms null while one runs); a failed call is never folded away.
const GROUP = 3;
export function groupSteps(steps) {
  const rows = [];
  for (let i = 0; i < steps.length;) {
    let j = i;
    while (j < steps.length && steps[j].ok !== false && steps[j].kind === steps[i].kind) j++;
    if (steps[i].ok !== false && j - i >= GROUP) {
      const run = steps.slice(i, j), open = run.some((s) => s.ok == null);
      rows.push({ group: true, id: `g:${run[0].call}`, kind: run[0].kind, steps: run, at: run[0].at,
        ms: open ? null : run.reduce((a, s) => a + (s.ms ?? 0), 0), ok: open ? null : true });
      i = j;
    } else rows.push(steps[i++]);
  }
  return rows;
}

// A pulse for work still going: the Agents graph's working dot and a running step's (Herdr's native loop, no timer).
export const BREATH = { from: 0.4, to: 1, period: 1600 };

// A running step's: a higher floor, as the "Working" amber at 0.4 on black is a mud close to a grey done dot.
export const RUN_BREATH = { from: 0.6, to: 1, period: 1600 };

// How a step (or a folded run) went: "failed"; with no answer yet, "running" while its agent runs and "stopped" once it
// has ended; else "done".
export function stepStatus(s, running) {
  return s.ok === false ? "failed" : s.ok == null ? (running ? "running" : "stopped") : "done";
}

// The next failed step after `cur` in the Steps list's ids, round to the first; null with none. A failed call never
// folds (groupSteps), so each is in the list.
export function nextFailed(ids, failed, cur) {
  const at = ids.indexOf(cur);
  for (let k = 1; k <= ids.length; k++) { const id = ids[(at + k) % ids.length]; if (failed.has(id)) return id; }
  return null;
}

// "+0:04", "+12:34", "+1:02:03".
export function offset(ms) {
  const s = Math.max(0, Math.round(ms / 1000)), p = (n) => String(n).padStart(2, "0");
  return s < 3600 ? `+${Math.floor(s / 60)}:${p(s % 60)}` : `+${Math.floor(s / 3600)}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

// Beside a step's label: a file's folder (its name is in the label), the last two folders at most; else its target.
export function stepTarget(s) {
  const t = s.target ?? "";
  if (!["read", "edit"].includes(s.kind)) return t;
  const dir = t.slice(0, Math.max(0, t.lastIndexOf("/"))), parts = dir.split("/").filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : dir;
}

// Beside a folded run: what it touched, each once (files by name), four at most.
export function groupTarget(steps) {
  const seen = [...new Set(steps.map((s) => (["read", "edit"].includes(s.kind) ? s.target?.split("/").pop() : s.target)).filter(Boolean))];
  return seen.slice(0, 4).join(", ") + (seen.length > 4 ? ` +${seen.length - 4}` : "");
}


// A sub-agent's task or result folded for its details: whole lines within `fold` characters (the first line always),
// never leaving a code fence open: a cut inside one closes it, so what follows doesn't render as one long code block.
// -> { text, more: lines left out }.
export function foldMarkdown(body, fold) {
  const lines = String(body ?? "").replace(/\s+$/, "").split("\n");
  let n = 0, chars = 0;
  while (n < lines.length && (n === 0 || chars + lines[n].length <= fold)) chars += lines[n++].length;
  let fence = null; // the open fence's marker (``` or ~~~, at least that long)
  for (const l of lines.slice(0, n)) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(l); // further in is an indented code block's text, not a fence
    if (!m) continue;
    if (!fence) fence = m[1];
    else if (m[1][0] === fence[0] && m[1].length >= fence.length && !l.trim().slice(m[1].length).trim()) fence = null;
  }
  return { text: lines.slice(0, n).join("\n") + (fence ? `\n${fence}` : ""), more: lines.length - n };
}

// The start of a file, for its opened row in Files: `lines` lines at most, `chars` characters at most (a minified file
// is one long line); a NUL means it isn't text.
export function filePreview(raw, lines, chars) {
  if (raw.includes("\0")) return { error: "Not a text file." };
  const all = raw.replace(/\s+$/, "").split("\n"), text = all.slice(0, lines).join("\n");
  return { text: text.slice(0, chars), more: all.length > lines || text.length > chars };
}

// Whether the Sub-agent history setting explains a details error from subagents.js: its agent's session or the
// transcript is gone (the codes subagents.py gives), not a harness it can't read, a bad request or a crash.
export const historyHint = (error) => ["gone", "no-session"].includes(error?.code);
