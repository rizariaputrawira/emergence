// Jump (⌘E): your last few sessions, then every space as the sidebar nests them (lib jumpRows), a line a row: a
// repo's main checkout, its worktree spaces under it, then its worktrees nothing has open. A space with one session is
// one row (↵ goes to the session); with more, its sessions sit under it. The session you showed before this one is
// picked (tabs-plus records the order in shared "jump.recent"), so ⌘E ↵ goes back and again comes forth.
// Each session shows what its agent is on (the terminal title it sets) and how long it has been in its state.
// Type to filter: every word, anywhere in a row (names, branch, agent, what it's on, its state: "needs you"; its folder
// counts least); matches keep their parents. A branch name nothing has offers a new worktree for it, in your repo.
// ↑/↓ to pick, ↵ to go (a worktree opens as a space), Esc to leave.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { agents, spaces, panes, focused, exec, run, theme, props, shared, setShared, openOverlay, home, nextCommand, layout, readTextFile, writeTextFile, appHome, window } from "herdr";
import { holdKeyboard } from "./dialog.js";
import { jumpRows, rowKey, selected, step, STATE } from "./lib.js";
import { parseQuery, SOURCES } from "./query.js";
import { previewOf } from "./preview.js";
import { readCommits, matchCommits, windowed, LIMIT } from "./commits.js";
import { wordsOf } from "./fuzzy.js";
import { findFzf, buildIndex, searchOlder, findById } from "./older.js";
import { READ } from "./git-read.js";
import { commitWebUrl } from "./web-url.js";
import { DIR as drawingsDir, WANT, wantRecord } from "./handoff.js";
import { fitWindow } from "./window-fit.js";
import { execPath, isWsl, isNativeWindows } from "./exec-path.js";
import { parseIndex, prepDrawings, matchDrawings, pngOf, pngSize, pictureFit, toRead, drawingOf, withFolder } from "./drawings.js";
import { eachAtMost, listDrawings, listNames } from "./drawing-files.js";
import { showInPanel, openWindow } from "./open.js";

const tilde = (p) => (p && home() && (p === home() || p.startsWith(`${home()}/`)) ? `~${p.slice(home().length)}` : p ?? "");
const ago = (ms) => {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};
const ROW_H = 28, INDENT = 16, MOVE_TWICE_MS = 80;
const SHOWN_COMMITS = 200; // c: rows drawn: Jump draws every row it has
const SKETCH_W = 216, SKETCH_H = 132; // a drawing's sketch (144 × 88), as the drawings window draws it
const REAL_W = 400, REAL_H = 240, PANE_AROUND = 54, PANE_TEXT_H = 230; // its real PNG (up to 640 px), fitted to the pane: beside the list (gap, margin, padding, border), above its title, lines and what ↵ does
const POPUP = { width: 880, height: 580 }, POPUP_SHARE = { width: 0.92, height: 0.88 }, LIST_W = 400; // ⌘E: this big, or less of a small window
const ASK_PAUSE_MS = 300, ASK_LOOK_MS = 500, ASK_LOOKS = 10; // a drawing's missing picture: asked for after this pause, looked for 5 s
const READS_AT_ONCE = 6, READ_MAX = 1_000_000; // drawings the index doesn't have yet: read like the window's scan, up to readTextFile's 1 MiB
const MIXED_COMMITS = 3; // commits under the sessions when nothing narrows to one place
const OLDER_PAUSE_MS = 250; // typing paused this long: the older commits are searched (older.js)

const find = (node, id) => (node?.id === id ? node : node?.children?.map((c) => find(c, id)).find(Boolean) ?? null);
const panelShows = (block) => { const p = find(layout(), "panel"); return !!p && !p.hidden && find(p, "panel-body")?.active === block; };
// A subject as runs of [text, lit], lit: the letters c: matched (commits.js matchCommits).
function runsOf(full, fullLit) {
  const { text: subject, lit } = windowed(full, fullLit), on = new Set(lit), runs = [];
  for (let i = 0; i < subject.length; i++) {
    if (runs.length && runs.at(-1)[1] === on.has(i)) runs.at(-1)[0] += subject[i];
    else runs.push([subject[i], on.has(i)]);
  }
  return runs;
}

// The checkouts of every repo a terminal is in, each repo once, newest commit first, read in parallel:
// { path, branch, machine, repo, key (machine + git common dir: one per repo), main (the repo's own), at (last commit, ms) }.
async function worktrees() {
  const dirs = new Map(panes().filter((p) => p.terminal && p.cwd).map((p) => {
    const machine = spaces().find((s) => s.tabs.some((t) => t.id === p.tab))?.machine ?? null;
    return [`${machine ?? ""}\n${p.cwd}`, { cwd: p.cwd, machine }];
  }));
  const git = (cwd, machine, ...args) => exec("git", args, { cwd, on: machine ?? undefined }).catch(() => ({ code: 1 }));
  const commons = await Promise.all([...dirs.values()].map(async ({ cwd, machine }) => {
    const r = await git(cwd, machine, "rev-parse", "--path-format=absolute", "--git-common-dir");
    return r.code === 0 ? { cwd, machine, key: `${machine ?? ""}\n${r.stdout.trim()}` } : null;
  }));
  const repos = [...new Map(commons.filter(Boolean).map((c) => [c.key, c])).values()];
  const lists = await Promise.all(repos.map(async ({ cwd, machine, key }) => {
    const [list, refs] = await Promise.all([git(cwd, machine, "worktree", "list", "--porcelain"),
      // The option stops Git using a folder that a repo's ordinary files also make a Git folder: its author's config
      // could name a download program, which this would run. Git older than 2.38 isn't protected. Its cost: from inside
      // a real bare repo Git refuses too, so its worktrees stay listed, but with no dates (0), not newest first.
      git(cwd, machine, "-c", "safe.bareRepository=explicit", "for-each-ref", "--format=%(refname:short)%09%(committerdate:unix)", "refs/heads")]);
    if (list.code !== 0) return [];
    const when = new Map((refs.stdout ?? "").trim().split("\n").map((l) => l.split("\t")).map(([b, at]) => [b, Number(at) * 1000 || 0]));
    const out = [];
    let repo = null;
    list.stdout.trim().split(/\n\n+/).forEach((block, n) => {
      const lines = block.split("\n"), path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
      if (!path || lines.some((l) => l === "bare" || l.startsWith("prunable"))) return;
      repo ??= path.split("/").pop();
      const branch = lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
      out.push({ path, machine, repo, key, branch, main: n === 0, at: when.get(branch) ?? 0 }); // git lists the main checkout first
    });
    return out;
  }));
  return lists.flat().sort((a, b) => b.at - a.at);
}

const tried = (id) => { if (id && !shared(`welcome.tried.${id}`)) setShared(`welcome.tried.${id}`, true); }; // a welcome card's tick (mods/emergence-welcome)
export default class Jump extends View {
  init(_props, cx) {
    this.input = InputState.new({ placeholder: "Jump to a space, session or branch…" });
    this.input.on("change", (_e, cx) => { this.sel = null; cx.notify(); });
    this.input.on("submit", (e, cx) => { const l = this.list(); this.go(l.rows[selected(l, this.sel)], cx, e?.secondary === true); }); // ⌘↵: in a window
    this.dialog = holdKeyboard(cx, () => this.input.focus()); // the keyboard goes back where it was when this closes
    tried("jump");
    this.sel = null; // the highlighted row's key (lib rowKey), from ↑/↓; null: jumpRows' pick
    this.scrolled = null; // the row last scrolled to
    this.expanded = new Set(); // repos whose unopened worktrees are all shown ("N more" ↵)
    this.wts = [];
    this.commits = null; // c:'s one read (readOnce): null until c: is typed, then { reading } | { top, commits, machine, remote } | { error }
    this.older = null; // past the newest LIMIT (older.js): null (none, or fewer), { building } | { file, fzf, run } | { error }
    this.olderHits = null; // the last search: { text, commits } | { text, error }
    this.olderRun = null; // the text being searched, one at a time; null: none
    this.scroll = ScrollHandle.new();
    cx.spawn(async (cx) => { await cx.sleep(16); this.wts = await worktrees(); cx.notify(); }); // host calls before the first frame never resolve
    // keys.json "mod:jump" sends ctrl-j/k here as jump:down / jump:up, where the global pane.go would take them first
    cx.spawn(async (cx) => { for (let c; (c = await nextCommand()) != null;) this.command(c, cx); }); // Herdr always answers a command; nothing (a test's stand-in) ends it
  }

  // A search left in the box is kept for ctrl-r ("jump.last"), with the row it was on.
  async close() {
    const query = this.input.value();
    if (query.trim()) setShared("jump.last", { query, sel: this.sel });
    this.dialog.closed();
  }

  // keys.json "mod:jump": ctrl-j/k as jump.down/up. One press may also reach on_key_down: within MOVE_TWICE_MS of the
  // same move from there, it's that press again.
  command(c, cx) {
    const by = c === "down" ? 1 : c === "up" ? -1 : 0;
    if (!by || (this.keyed?.by === by && Date.now() - this.keyed.at < MOVE_TWICE_MS)) return;
    this.commanded = { by, at: Date.now() };
    this.move(by, cx);
  }

  // ↓/↑ and ctrl-j/k: the next row that goes somewhere (lib step), wrapping.
  move(by, cx) {
    const { rows, pick } = this.list(), at = selected({ rows, pick }, this.sel);
    if (rows.length) this.sel = rowKey(rows[step(rows, at, by)]);
    cx.notify();
  }

  // ctrl-r: the last search and its row, as they were when Jump last closed. set_value doesn't fire "change".
  restore(cx) {
    const last = shared("jump.last");
    if (!last?.query) return;
    this.input.set_value(last.query); // the cursor after it, so typing goes on; set_value doesn't fire "change"
    this.input.set_selected_range({ start: last.query.length, end: last.query.length });
    this.sel = last.sel ?? null;
    cx.notify();
  }

  // The sessions (a tab each, in space order), then the list (lib jumpRows) and the row ↵ goes to first. "s:"
  // (query.js) searches what Jump has always shown.
  list() {
    const q = parseQuery(this.input.value());
    if (q.source === "c") return this.commitList(q.text);
    if (q.source === "d") return this.drawingList(q.text);
    if (q.source === null && q.text.trim()) { // typed, no prefix: the sessions, then a few commits under them
      const l = this.sessionList(q.text), rows = [...l.rows, ...this.someCommits(q.text), ...this.someDrawings(q.text)];
      const none = !l.rows[l.pick] || ["label", "repo"].includes(l.rows[l.pick].kind); // no session to go to: the first commit or drawing
      return { ...l, rows, pick: none ? Math.max(0, rows.findIndex((r) => r.kind === "commit" || r.kind === "drawing")) : l.pick };
    }
    return this.sessionList(q.text);
  }

  sessionList(text) {
    const all = panes(), ags = agents(), here = focused()?.tab, sp = spaces();
    const tabs = sp.flatMap((s) => s.tabs.map((tb) => {
      const p = all.find((x) => x.tab === tb.id && x.terminal && x.cwd), mine = ags.filter((a) => a.tab === tb.id);
      const lead = mine.find((a) => a.status === tb.status) ?? mine[0]; // the agent the tab's state is from
      return { kind: "tab", s, tb, cwd: p?.cwd, branch: p?.branch, program: (lead ?? p)?.program, on: lead?.title, here: tb.id === here,
        state: tb.status, who: [...new Set(mine.map((a) => a.program?.name ?? "agent"))].join(" · ") };
    }));
    return jumpRows({ spaces: sp, tabs, wts: this.wts, recent: shared("jump.recent") ?? [], query: text, expanded: this.expanded,
      archived: new Set(Object.keys(shared("spaces.archived") ?? {})) });
  }

  // Typed with no prefix: the best MIXED_COMMITS of the newest list, under a heading, then how to see them all.
  someCommits(text) {
    const c = this.commits, hits = c?.commits?.length ? matchCommits(c.commits, text) : [];
    if (!hits.length) return [];
    const rows = hits.slice(0, MIXED_COMMITS).map(({ commit, lit }) => ({ ...commit, kind: "commit", lit, top: c.top, machine: c.machine, depth: 0 }));
    return [{ kind: "label", text: "Commits" }, ...rows, ...(hits.length > MIXED_COMMITS ? [{ kind: "label", text: `c: shows all ${hits.length}` }] : [])];
  }

  // Typed with no prefix: the best MIXED_COMMITS drawings, under a heading, then how to see them all.
  someDrawings(text) {
    const hits = this.drawings?.drawings?.length ? matchDrawings(this.drawings.drawings, text) : [];
    if (!hits.length) return [];
    const rows = hits.slice(0, MIXED_COMMITS).map(({ drawing, lit, found }) => ({ ...drawing, kind: "drawing", lit, found, depth: 0 }));
    return [{ kind: "label", text: "Drawings" }, ...rows, ...(hits.length > MIXED_COMMITS ? [{ kind: "label", text: `d: shows all ${hits.length}` }] : [])];
  }

  // The drawings, read once: the first time d:, or text with no prefix, is typed (render calls this). Excalidraw's
  // index, then the folder's listing; drawings the index doesn't have as they are now are read here, READS_AT_ONCE at a
  // time, each up to readTextFile's 1 MiB (a bigger one, with pasted images, by its name until the window reads it).
  readDrawingsOnce(cx) {
    const q = parseQuery(this.input.value());
    if (this.drawings || !(q.source === "d" || (q.source === null && q.text.trim()))) return;
    this.drawings = { reading: true };
    cx.spawn(async (cx) => {
      const dir = drawingsDir(appHome()), readText = async (path) => { try { return await readTextFile(path); } catch { return null; } };
      const hostOpts = { wsl: isWsl(), platform: window()?.platform };
      const parsed = parseIndex(await readText(`${dir}/index.json`), dir);
      const listing = await listDrawings(exec, dir, hostOpts);
      const fresh = [];
      await eachAtMost(listing ? toRead(parsed, listing) : [], READS_AT_ONCE, async (f) => {
        fresh.push(drawingOf(f, f.size <= READ_MAX ? await readText(`${dir}/${f.name}`) : null, dir));
      });
      const got = withFolder(parsed, listing, fresh);
      prepDrawings(got.drawings);
      this.pngs = got.drawings.length ? (await listNames(exec, `${dir}/.previews`, hostOpts)) ?? [] : []; // the real previews (pngOf)
      this.drawings = got;
      cx.notify();
    });
  }

  // A drawing's real preview: its PNG (pngOf) and size (read from the file's header the first time it's shown, so
  // render never waits); null until then, or with none, and the preview shows the sketch.
  realOf(r, cx) {
    const file = r?.kind === "drawing" && this.pngs ? pngOf(this.pngs, r) : null;
    this.shown = r?.kind === "drawing" ? `${r.name}|${r.sum}` : null;
    if (!file) { if (this.shown && r.sum && this.pngs) this.askPicture(r, cx); return null; }
    this.sizes ??= new Map();
    const got = this.sizes.get(file);
    if (got !== undefined) return typeof got === "object" ? { file, ...got } : null;
    this.sizes.set(file, "reading");
    cx.spawn(async (cx) => {
      const target = execPath(file);
      let od;
      if (isNativeWindows()) {
        const psQuote = (s) => String(s ?? "").replace(/['‘’‚‛]/g, "$&$&");
        od = await exec("powershell", ["-NoProfile", "-Command", `& { param($p) ([System.IO.File]::ReadAllBytes($p)[0..23]) -join ' ' } '${psQuote(target)}'`]).catch(() => null);
      } else {
        od = await exec("od", ["-An", "-tu1", "-N24", target]).catch(() => null);
      }
      this.sizes.set(file, (od?.code === 0 && pngSize(od.stdout)) || "none");
      cx.notify();
    });
    return null;
  }

  // No picture for this version yet (made by an agent, or edited since the drawings window drew it): once it's been
  // shown ASK_PAUSE_MS, ask Excalidraw for one (handoff.js WANT), once per version, and look for it a few times.
  askPicture({ name, sum }, cx) {
    const key = `${name}|${sum}`;
    if ((this.asked ??= new Set()).has(key)) return;
    this.asked.add(key);
    cx.timer.after(ASK_PAUSE_MS, (cx) => {
      if (this.shown !== key) return this.asked.delete(key); // moved on: ask again if it comes back
      cx.spawn((cx) => this.fetchPicture(name, sum, cx));
    });
  }
  // The ask itself (want.json), then a look for the picture every ASK_LOOK_MS, ASK_LOOKS times.
  async fetchPicture(name, sum, cx) {
    const dir = drawingsDir(appHome());
    const path = WANT(appHome()), was = await readTextFile(path).catch(() => null); // over what's there only, as open.js does
    await writeTextFile(path, wantRecord(name, sum), was ?? null).catch(() => {});
    for (let i = 0; i < ASK_LOOKS; i++) {
      await cx.sleep(ASK_LOOK_MS);
      const names = await listNames(exec, `${dir}/.previews`, { wsl: isWsl(), platform: window()?.platform });
      if (names && pngOf(names, { name, sum })) { this.pngs = names; return cx.notify(); }
    }
    this.asked.delete(`${name}|${sum}`); // never came (another ask replaced it, or no panel yet): ask again next time
  }

  // d:'s list: the matches (drawings.js), at most SHOWN_COMMITS; else one line saying why there are none.
  drawingList(text) {
    const d = this.drawings, say = (line) => ({ rows: [{ kind: "label", text: line }], pick: 0, shown: 0, total: 0, noun: "drawings" });
    if (!d || d.reading) return say("Reading drawings…");
    if (!d.drawings.length) return say("No drawings yet");
    const hits = matchDrawings(d.drawings, text);
    const rows = hits.slice(0, SHOWN_COMMITS).map(({ drawing, lit, found }) => ({ ...drawing, kind: "drawing", lit, found, depth: 0 }));
    return { rows, pick: Math.max(0, rows.findIndex((r) => r.kind === "drawing")), shown: hits.length, total: d.drawings.length, noun: "drawings" };
  }

  // The focused repo's commits, and origin's address for ⌘O, read once: the first time c:, or text with no prefix,
  // is typed (render calls this).
  readOnce(cx) {
    const q = parseQuery(this.input.value());
    if (this.commits || !(q.source === "c" || (q.source === null && q.text.trim()))) return;
    const f = focused(), machine = spaces().find((s) => s.id === f?.space)?.machine ?? null;
    const cwd = f?.cwd ?? panes().find((p) => p.tab === f?.tab && p.terminal && p.cwd)?.cwd; // a panel has the keyboard: the tab's terminal
    if (!cwd) { this.commits = { error: "No repo here" }; return; }
    this.commits = { reading: true };
    const git = (args, cwd) => exec("git", [...READ, ...args], { cwd, on: machine ?? undefined }).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
    cx.spawn(async (cx) => {
      const [got, origin] = await Promise.all([readCommits(git, cwd).catch(() => ({ error: "Git couldn't read the log" })), git(["remote", "get-url", "origin"], cwd)]);
      this.commits = { ...got, machine, remote: origin.code === 0 ? origin.stdout.trim() : null };
      cx.notify();
      if (got.more && parseQuery(this.input.value()).source === "c") await this.buildOlder(got, machine, cx);
    });
  }

  // c: only, never a plain search: the whole history's file, when c: is typed after the read (render calls this).
  buildOlderOnce(cx) {
    const c = this.commits;
    if (this.older || !c?.more || parseQuery(this.input.value()).source !== "c") return;
    this.older = { building: true };
    cx.spawn((cx) => this.buildOlder(c, c.machine, cx));
  }

  // The newest list is full, so there may be more: the whole history's file, in the background (older.js).
  async buildOlder({ top, head, heads }, machine, cx) {
    this.older = { building: true };
    cx.notify();
    // exec's own 30 s limit: a longer timeout gets the whole view "interrupted" in Herdr (seen live, 2026-12-08)
    const run = (cmd, args) => exec(cmd, args, { cwd: top, on: machine ?? undefined });
    const fzf = await findFzf(run), built = await buildIndex(run, { top, head, heads, fzf });
    this.older = built.error ? { error: built.error } : { file: built.file, fzf, run };
    cx.notify();
  }

  // Once typing has paused, the older commits for what's typed (render calls this). One search at a time: when it ends,
  // the next draw searches the text typed by then, and an answer for other text is never shown (olderRows).
  searchOlderSoon(cx) {
    const o = this.older, q = parseQuery(this.input.value()), text = q.text.trim();
    if (!o?.file || q.source !== "c" || this.olderRun != null || !wordsOf(text).length || this.olderHits?.text === text) return;
    this.olderRun = text;
    cx.spawn(async (cx) => {
      await cx.sleep(OLDER_PAUSE_MS);
      if (parseQuery(this.input.value()).text.trim() === text) {
        const recent = new Set(this.commits.commits.map((c) => c.oid));
        const [one, got] = await Promise.all([findById(o.run, text), searchOlder(o.run, { file: o.file, fzf: o.fzf, typed: text, recent })]);
        const byId = one && !recent.has(one.oid) && !got.commits?.some((c) => c.oid === one.oid) ? [one] : [];
        this.olderHits = got.error && !byId.length ? { text, error: got.error } : { text, commits: [...byId, ...(got.commits ?? [])], more: got.more === true };
      }
      this.olderRun = null;
      cx.notify();
    });
  }

  // The "Older commits" heading and its rows, or one line saying where it's at; none while there's nothing to search.
  olderRows(text) {
    const o = this.older, h = this.olderHits, t = text.trim(), say = (line) => [{ kind: "label", text: "Older commits" }, { kind: "label", text: line }];
    if (!o || !wordsOf(t).length) return [];
    if (o.error || o.building) return say(o.error ?? "Reading older commits…");
    if (h?.text !== t) return say("Searching older commits…");
    const more = h.more ? [{ kind: "label", text: "More may match: type more" }] : []; // older.js stopped at its line cap
    if (h.error || (!h.commits.length && !more.length)) return say(h.error ?? "No older commits match");
    const { top, machine } = this.commits;
    return [{ kind: "label", text: "Older commits" }, ...h.commits.map((c) => ({ ...c, kind: "commit", older: true, top, machine, depth: 0 })), ...more];
  }

  // c:'s list: the matches (commits.js), at most SHOWN_COMMITS; else one line saying why there are none.
  commitList(text) {
    const c = this.commits, say = (line) => ({ rows: [{ kind: "label", text: line }], pick: 0, shown: 0, total: 0, noun: "commits" });
    if (!c || c.reading) return say("Reading commits…");
    if (c.error) return say(c.error);
    if (!c.commits.length) return say("No commits yet");
    const hits = matchCommits(c.commits, text);
    const rows = hits.slice(0, SHOWN_COMMITS).map(({ commit, lit }) => ({ ...commit, kind: "commit", lit, top: c.top, machine: c.machine, depth: 0 }));
    if (hits.length > SHOWN_COMMITS) rows.push({ kind: "label", text: `${hits.length - SHOWN_COMMITS} more: keep typing` });
    const all = [...rows, ...this.olderRows(text)];
    return { rows: all, pick: Math.max(0, all.findIndex((r) => r.kind === "commit")), shown: hits.length, total: c.commits.length, noun: "commits" };
  }

  // What the key line says in place of the keys, until the row or text changes ("Copied …").
  say(r, text, cx) {
    this.said = { key: r ? rowKey(r) : null, query: this.input.value(), text };
    cx.notify();
  }

  // ctrl-y: a commit's whole ID, or a session's branch.
  copy(cx) {
    const l = this.list(), r = l.rows[selected(l, this.sel)];
    const text = r?.kind === "commit" ? r.oid : r?.kind === "drawing" ? r.file : ["tab", "space", "wt"].includes(r?.kind) ? (r.tab ?? r).branch ?? r.wt?.branch : null;
    if (!text) return;
    cx.write_to_clipboard(text);
    this.say(r, `Copied ${r.kind === "commit" ? text.slice(0, 7) : r.kind === "drawing" ? r.name : text}`, cx);
  }

  // ⌘O: a commit's page on the web, from origin's address (shared/web-url.js); ⌘E stays open, as for ctrl-y.
  openWeb(cx) {
    const l = this.list(), r = l.rows[selected(l, this.sel)];
    if (r?.kind !== "commit") return this.say(r, `${window()?.platform === "macos" ? "⌘O" : "Win+O"} opens a commit's page`, cx);
    const url = commitWebUrl(this.commits?.remote, r.oid);
    if (url) cx.open_url(url);
    else this.say(r, "No web address for this repo", cx);
  }

  go(r, cx, window = false) {
    if (!r || r.kind === "label" || r.kind === "repo") return; // a heading only names what's under it
    if (r.kind === "more") { this.expanded.add(r.key); this.sel = null; cx?.notify(); return; }
    if (r.kind === "drawing") { // as the drawings window opens one: the work first, then ⌘E closes
      cx.spawn(async () => {
        const inPanel = !window && (await showInPanel(r.file)); // the Excalidraw panel (open.json), else its big window
        if (!inPanel) openWindow(r.file);
        else setShared("emergence.back", Date.now()); // the panel takes the keyboard, as after the drawings window
        this.dialog.dismiss(true);
      });
      return;
    }
    this.dialog.dismiss(true); // went: a row was picked, so the keyboard follows it
    if (r.kind === "commit") { // pr-review's git.goto picks it in the Git log; with no Git panel in the layout, its window opens
      setShared("git.goto", { repo: r.top, machine: r.machine, oid: r.oid, at: Date.now(), ...(r.older ? { start: true } : {}) }); // older: the log starts at it
      // An open Git window takes git.goto itself: opening one again would replace it, and what's being written in it.
      if (window || !find(layout(), "prs")) { if (!shared("pr-review.window")) run("mod.open", { name: "pr-review" }); }
      else if (!panelShows("prs")) run("tabs-plus.prs");
      return;
    }
    if (r.kind === "tab" || r.tab) run("tab.select", { id: (r.tab ?? r).tb.id });
    else if (r.kind === "space") run("space.select", { id: r.s.id });
    else if (r.kind === "wt") run("space.new", { folder: r.path, machine: r.machine ?? "" });
    else openOverlay({ kind: "dialog", width: 560, height: 480, layout: { type: "column", children: [{ type: "block", content: { mod: "worktree", props: { space: r.space.id, folder: r.cwd, action: "new", branch: r.branch } } }, { type: "block", size: { px: 0 }, content: { mod: "dialog-return" } }] } });
  }

  render(cx) {
    this.readOnce(cx);
    this.readDrawingsOnce(cx);
    this.buildOlderOnce(cx);
    this.searchOlderSoon(cx);
    const t = theme(), l = this.list(), { rows } = l, at = selected(l, this.sel), noun = l.noun ?? "spaces";
    const c = this.said, said = c && c.query === this.input.value() && c.key === (rows[at] ? rowKey(rows[at]) : null) ? c.text : null;
    if (rows[at] && rowKey(rows[at]) !== this.scrolled) { this.scrolled = rowKey(rows[at]); this.scroll.scroll_to_item(at); } // it follows its row as the list shifts
    const dim = (x) => div().flex_none().text_size(12).text_color(t.dim).child(x);
    const mark = (p) => (p?.icon ? (p.tint ? svg(p.icon).size(14).text_color(t.muted) : image(p.icon).size(14)) : null);
    // What a session shows at the right: its state and how long (working 2m, needs you 4m), else its agent.
    const state = (r) => {
      const st = r.tb.status, since = st === "working" ? r.tb.working_since : r.tb.changed_at;
      if (r.here) return dim("you're here");
      if (!st) return dim(r.who);
      return h_flex().flex_none().gap(5).items_center().text_size(11.5).text_color(st === "blocked" ? t.blocked : st === "done" ? t.done : t.muted)
        .when(st === "working", (y) => y.child(svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.working).spin(900)))
        .when(st === "blocked" || st === "done", (y) => y.child(div().size(6).rounded(3).bg(t[st])))
        .child(since ? `${STATE[st]} ${ago(since)}` : STATE[st]);
    };
    // One line: indent, mark, name (and dim words after it), what it's on (cut), then the right-hand note.
    const line = (r, on, icon, name, after, middle, right) => h_flex().h(ROW_H).mx(6).pr(10).pl(10 + (r.depth ?? 0) * INDENT).gap(8).items_center()
      .rounded(6).when(r.kind !== "repo", (x) => x.cursor_pointer()).when(on, (x) => x.bg(t.selected)).when(!on && r.kind !== "repo", (x) => x.hover((h) => h.bg(t.hover)))
      .child(div().size(14).flex_none().flex().items_center().justify_center().when(Boolean(icon), (x) => x.child(icon)))
      .child(div().flex_none().max_w(180).truncate().text_size(13).text_color(r.dim ? t.dim : t.foreground).when(Boolean(r.here), (x) => x.font_semibold()).child(name))
      .children(after.filter(Boolean).map((a) => div().min_w(0).max_w(110).truncate().text_size(12).text_color(t.dim).child(a))) // the 400px list keeps the state on the right
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(middle ?? ""))
      .when(Boolean(right), (x) => x.child(right));
    const row = (r, i) => {
      const on = i === at;
      if (r.kind === "commit") return h_flex().h(ROW_H).mx(6).px(10).gap(8).items_center().rounded(6).cursor_pointer()
        .when(on, (x) => x.bg(t.selected)).when(!on, (x) => x.hover((h) => h.bg(t.hover)))
        .child(svg("mods/pr-review/git-commit.svg").size(14).flex_none().text_color(t.muted))
        .child(h_flex().flex_1().min_w(0).overflow_hidden().text_size(13) // the subject, matched letters bright; the last run truncates
          .children(runsOf(r.subject, r.lit).map(([text, lit], i, all) => div().when(i < all.length - 1, (x) => x.flex_none()).when(i === all.length - 1, (x) => x.flex_1().min_w(0).truncate())
            .text_color(lit ? t.foreground : t.muted).when(lit, (x) => x.font_semibold()).child(text))))
        .child(dim(r.oid.slice(0, 7)))
        .child(dim(ago(Date.parse(r.at)))); // the author is in the preview: the 400px list has no room
      if (r.kind === "drawing") return h_flex().h(ROW_H).mx(6).px(10).gap(8).items_center().rounded(6).cursor_pointer()
        .when(on, (x) => x.bg(t.selected)).when(!on, (x) => x.hover((h) => h.bg(t.hover)))
        .child(svg("mods/tabs-plus/excalidraw.svg").size(14).flex_none().text_color(t.muted))
        .child(h_flex().flex_none().max_w(r.found ? 170 : 300).overflow_hidden().text_size(13)
          .children(runsOf(r.title, r.lit).map(([text, lit], i, all) => div().when(i < all.length - 1, (x) => x.flex_none()).when(i === all.length - 1, (x) => x.min_w(0).truncate())
            .text_color(lit || !r.lit.length ? t.foreground : t.muted).when(lit, (x) => x.font_semibold()).child(text))))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(r.found ?? "")) // found by the words inside
        .when(r.modified > 0, (x) => x.child(dim(ago(r.modified))));
      if (r.kind === "label") return div().h(24).px(16).pt(8).text_size(11).font_medium().text_color(t.dim).child(r.text);
      if (r.kind === "repo") return line(r, false, null, r.repo, [r.machine, "not open"], null, null);
      if (r.kind === "more") return line(r, on, null, `${r.count} worktrees not open`, [], null, on ? dim("↵ show them") : null);
      if (r.kind === "new") return line(r, on, div().text_size(14).text_color(t.accent).child("+"), r.branch ? "New worktree" : "New worktree…", [r.branch, `from ${r.repo}`], null, null); // …: Herdr asks its name
      if (r.kind === "wt") return line(r, on, svg("mods/agent-graph/branch.svg").size(14).text_color(t.muted), r.branch ?? "(detached)",
        [r.repo !== r.branch ? r.repo : null], tilde(r.path), dim(on ? "↵ open as space" : r.at > 0 ? `committed ${ago(r.at)}` : "not open"));
      if (r.kind === "tab") return line(r, on, mark(r.program), r.tb.name, [r.recent && r.s.name !== r.tb.name ? r.s.name : null, r.branch !== r.tb.name ? r.branch : null],
        r.on || tilde(r.cwd), state(r));
      const s = r.tab; // a space: one session's row, or the heading over its sessions
      return line(r, on, s ? mark(s.program) : svg(r.wt && !r.wt.main ? "mods/agent-graph/branch.svg" : "mods/workspace-chrome/folder.svg").size(13).text_color(t.dim),
        r.s.name, [r.wt?.branch, r.s.machine], s ? s.on || "" : "", s ? state(s) : r.here ? dim("you're here") : null);
    };
    const box = fitWindow(POPUP, POPUP_SHARE), list = Math.min(LIST_W, Math.round(box.width * 0.45)); // a small Herdr: smaller
    return v_flex().id("jump").w(box.width).h(box.height).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => { // ctrl keys read from the modifiers: GPUI spells chords its own way
        const ctrl = e.modifiers?.control && !e.modifiers?.platform && !e.modifiers?.alt && !e.modifiers?.shift;
        const cmd = e.modifiers?.platform && !e.modifiers?.control && !e.modifiers?.alt && !e.modifiers?.shift;
        if (e.key === "escape") return this.dialog.dismiss();
        const by = e.key === "down" || (ctrl && e.key === "j") ? 1 : e.key === "up" || (ctrl && e.key === "k") ? -1 : 0;
        if (by && !(this.commanded?.by === by && Date.now() - this.commanded.at < MOVE_TWICE_MS)) { this.keyed = { by, at: Date.now() }; this.move(by, cx); }
        if (by) cx.stop_propagation();
        else if (ctrl && e.key === "r") { cx.stop_propagation(); this.restore(cx); }
        else if (ctrl && e.key === "y") { cx.stop_propagation(); this.copy(cx); }
        else if ((cmd || ctrl) && e.key === "o") { cx.stop_propagation(); this.openWeb(cx); }
      })
      .child(h_flex().h(52).flex_none().px(16).gap(10).items_center().border_b(1).border_color(t.border)
        .child(svg("mods/workspace-chrome/search.svg").size(16).flex_none().text_color(t.dim))
        .child(Input.new(this.input).id("jump-input").flex_1().min_w(0).h_full().text_size(15).text_color(t.foreground))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(parseQuery(this.input.value()).text.trim() ? `${l.shown} of ${l.total} ${noun}` : `${l.total} ${noun}`))
        .child(this.dialog.escChip(t)))
      .child(h_flex().flex_none().px(16).py(6).gap(12).items_center().text_size(12).text_color(t.muted) // the prefixes (query.js), as board B1
        .child("Filter:")
        .children(SOURCES.map((p) => [`${p.key}:`, p.label]).map(([k, what]) => {
          const cur = this.input.value().trimStart();
          const on = cur.startsWith(k);
          return h_flex().id(`jump-src-${k[0]}`).gap(5).items_center().cursor_pointer()
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              const v = this.input.value();
              const next = on ? v.replace(new RegExp(`^\\s*${k}\\s*`), "") : `${k} ${v.replace(/^\s*[scd]:\s*/i, "")}`;
              this.input.set_value(next);
              this.input.focus();
              this.sel = null;
              cx.notify();
            })
            .child(div().px(5).rounded(4).border_1().border_color(on ? t.accent : t.border).when(on, (x) => x.bg(t.selected)).text_size(11).text_color(on ? t.accent : t.foreground).child(k))
            .child(div().text_color(on ? t.foreground : t.muted).child(what));
        })))
      .child(h_flex().flex_1().min_h(0).items_start().gap(12).pr(16).pb(8)
        .child(v_flex().id("jump-list").w(list).flex_none().h_full().py(6).overflow_y_scrollbar().track_scroll(this.scroll)
          .children(rows.map((r, i) => div().id(`jump-${i}`).on_click((_e, cx) => this.go(r, cx)).child(row(r, i))))
          .when(!rows.length, (x) => x.child(div().p(16).text_center().text_size(13).text_color(t.muted).child("Nothing matches."))))
        .child(this.preview(t, rows[at], this.realOf(rows[at], cx), { width: box.width - list - PANE_AROUND, height: box.height - PANE_TEXT_H })))
      .child(h_flex().h(28).flex_none().px(16).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child(said ?? `↑↓ · ↵ go · Ctrl+Enter window · Ctrl+Y copy${rows[at]?.kind === "commit" ? " · Ctrl+O web" : ""} · Ctrl+R last search`));
  }

  // The pane beside the list (preview.js): the highlighted row's title, a few lines, and what ↵ does.
  preview(t, r, real, room = { width: Infinity, height: Infinity }) {
    const p = previewOf(r, { ago, tilde }), fit = real ? pictureFit(real, { width: Math.min(REAL_W, room.width), height: Math.min(REAL_H, room.height) }) : null;
    return v_flex().id("jump-preview").flex_1().min_w(0).h_full().mt(6).p(14).gap(8).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .when(Boolean(p), (x) => x
        .when(Boolean(real), (x) => x.child(image(real.file).w(fit.width).h(fit.height).flex_none()))
        .when(!real && Boolean(p?.image), (x) => x.child(image(p.image).w(SKETCH_W).h(SKETCH_H).flex_none()))
        .child(v_flex().gap(4).pb(8).border_b(1).border_color(t.border)
          .child(div().text_size(14).font_semibold().text_color(t.foreground).truncate().child(p?.title ?? ""))
          .children((p?.lines ?? []).map((line) => div().text_size(12).text_color(t.muted).truncate().child(line))))
        .child(div().flex_1())
        .child(div().text_size(11.5).text_color(t.dim).child(p?.action ?? "")));
  }
}
