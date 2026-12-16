// The Git panel: a floating window (openWindow: centred, screen-sized, resizable), or a side-panel
// block (props { panel: true }), that follows the focused pane's repo. Its tabs are Changes (changes-view.js), and Pull
// requests, which is PR review: everything else here. Left rail: this branch vs the default branch, then the
// repo's PRs (search, Open · Closed · All). Main: the changed files as a folder tree and one file's
// unified diff at a time, drawn only where it is on screen, with GitHub review threads inline under
// their lines. Click / shift-click / drag selects lines on one side; ⌘Enter posts a review comment on
// them, optionally tagged Nit · Minor · Major · Question · Statement.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, TextareaState, ScrollHandle } from "gpui-base";
import { focused, panes, spaces, theme, props, shared, setShared, openOverlay, closeOverlay, run, layout, nextCommand } from "herdr";
import { holder } from "./keyboard.js";
import { findForge } from "./find-forge.js";
import { parseDiff, fileTree, TABS, isTab, tabArrows, settle } from "./lib.js";
import { FULL_ID } from "./log-lib.js";
import { icon, tint, STATES, BLOCK, NARROW, find, git, TALK, reason, PICKER_ROWS } from "./ui.js";
import { sameShows, dropParked } from "./places.js";
import { SAFE_DIFF } from "./changes-lib.js";
import { diffView } from "./diff-view.js";
import { commentsView } from "./comments-view.js";
import { railView } from "./rail-view.js";
import { prView } from "./pr-view.js";
import { changesView } from "./changes-view.js";
import { logView } from "./log-view.js";
import { askHealth } from "./health.js";
import { markFiles } from "./viewed.js";
import { fitWindow, centerAt, zoom } from "./window-fit.js";

const REQUEST_MS = 30000; // a request this old was meant for an earlier copy (request)
const CLEAR_MS = 1000; // how long after the panel takes a git.tab it's cleared: shared() can be a few draws behind (takeRequests)

// The floating window: 94% × 90% of the screen until resized by hand (⤢ from the panel always opens it that big),
// never bigger than the screen; opened unkeyed at the centre (a keyed window reopens wherever it was last dropped).
// One that `mod.open` put up (mod.json, Herdr-centred, so it would jump while resized) hands over to this at once.
// start: the tab it starts on, with Changes' worktree, from the panel (a shared value could still be an earlier one).
function winSize() {
  const [w, h] = shared("pr-review.wsize") ?? [Infinity, Infinity], fit = fitWindow({ width: w, height: h }, { width: 0.94, height: 0.9 });
  return [Math.max(640, fit.width), Math.max(420, fit.height)];
}
function openWindow(start) {
  const [w, h] = winSize();
  const prev = shared("pr-review.window");
  if (prev) closeOverlay(prev);
  setShared("pr-review.window", openOverlay({ kind: "window", mod: "pr-review", frame: "none", props: { placed: true, ...start }, at: centerAt({ width: w, height: h }) }));
}

export default class PrReview extends View {
  init(_props, cx) {
    this.panel = props()?.panel === true;
    if (!this.panel && !props()?.placed) {
      this.handoff = true;
      return void cx.spawn(async () => { openWindow(); closeOverlay(props().overlay); });
    }
    this.repos = new Map(); // "machine|toplevel" → per-repo state, kept while the window is open
    this.cur = null; // the shown repo's state, or { none: message }
    this.heights = new Map(); // measured thread heights
    this.expanded = new Set(); // resolved threads opened by hand
    this.filesOpen = true; // the file tree beside the diff, where there is room for both
    this.railOpen = null; // the PR list beside the open PR, once ⌘\ or its button says; until then railOn() goes by the width
    [this.W, this.H] = winSize(); // the window's size, dragged by its edges
    this.treeScroll = ScrollHandle.new(); // keeps the arrow-key file in view
    this.handle = cx.focus_handle();
    this.search = InputState.new({ placeholder: "Search pull requests" });
    this.search.on("focus", () => (this.inSearch = true));
    this.search.on("blur", () => (this.inSearch = false));
    this.search.on("change", (_e, cx) => {
      const s = this.cur;
      if (!s?.id || this.search.value() === s.search) return;
      s.search = this.search.value();
      const seq = (this.searchSeq = (this.searchSeq ?? 0) + 1);
      cx.timer.after(350, (cx) => seq === this.searchSeq && this.loadPRs(s, cx));
    });
    this.findQ = InputState.new({ placeholder: "Find in code and comments" }); // ⌘F over the diff
    this.baseQ = InputState.new({ placeholder: "Filter branches" }); // the compare's picker, either side
    this.baseQ.on("focus", () => (this.typing = true));
    this.baseQ.on("blur", () => (this.typing = false));
    this.baseQ.on("change", (_e, cx) => { this.baseCursor = 0; cx.notify(); }); // the list filters as you type
    this.baseQ.on("submit", (_e, cx) => { const s = this.cur, l = s ? this.bases(s) : []; if (l.length) this.pickBase(s, l[Math.min(this.baseCursor, l.length - 1)]?.ref ?? null, cx); cx.notify(); });
    this.baseCursor = 0; // the picker's highlighted row (↑ / ↓)
    this.baseList = ScrollHandle.new(); // keeps it in view
    this.findEvery = true; // All files; This file narrows it
    this.findQ.on("focus", () => (this.typing = this.inFind = true));
    this.findQ.on("blur", () => (this.typing = this.inFind = false));
    this.findQ.on("change", (_e, cx) => { this.jump(0); cx.notify(); });
    this.findQ.on("submit", (e, cx) => { this.jump(e.shift ? -1 : 1); cx.notify(); });
    this.composer = this.textarea("Leave a comment", (cx) => this.post(cx));
    this.talkBox = this.textarea("Comment on the pull request", (cx) => this.postTalk(cx));
    this.talkScroll = ScrollHandle.new();
    this.listScroll = ScrollHandle.new(); // these two lists keep their scroll while Changes shows
    this.commitScroll = ScrollHandle.new();
    this.initChanges(cx); // Changes' own state and timer (changes-view.js)
    this.initLog(cx); // the Git log's (log-live.js)
    this.startTab(props(), cx);
    // A hidden panel skips polling and catches up when shown again.
    this.ticks = 0;
    // The panel leaves polling to the window while one is open on top (one set of GitHub calls, not two).
    cx.timer.every(5000, (cx) => (!this.shown() || this.yields() ? (this.stale = true) : this.tab === "prs" && this.poll(this.cur, cx)));
    if (this.panel) { // the keyboard: opened, windows closing, dialogs, pane.go's focus (shared/keyboard.js)
      this.kb = holder({ id: BLOCK, panel: true, handle: this.handle, shown: () => this.shown() }, cx);
      cx.spawn(async () => { for (;;) this.kb.command(await nextCommand()); });
      return;
    }
    this.handle.focus();
    cx.timer.after(150, () => this.handle.focus());
  }

  // The window forgets its id when it goes, so a later open never closes some other overlay that reuses it.
  // Closed for good (not replaced by another window): the keyboard goes back to the side panel showing (emergence.back).
  async close() {
    if (!this.panel && props()?.overlay && shared("pr-review.window") === props().overlay) { setShared("pr-review.window", null); setShared("emergence.back", Date.now()); }
  }

  yields() { return this.panel && Boolean(shared("pr-review.window")); } // the window polls instead

  shown() {
    if (!this.panel) return true;
    const root = layout(), panel = find(root, "panel");
    return Boolean(panel) && !panel.hidden && find(root, "panel-body")?.active === BLOCK; // a shown panel has no `hidden` key
  }

  // Every 5 s while shown: the PR's comments and conversation, then its diff once the head has moved past the one
  // shown (this branch: the working tree, so an agent's edits land as it makes them), unless you're in a commit, a
  // selection or a draft there; it catches up after (comments for the newer head wait for it: settle). The PR list
  // every 30 s.
  poll(s, cx) {
    if (!s?.info) return;
    if (this.ticks++ % 6 === 0) this.loadPRs(s, cx, true);
    askHealth(this, s, s.entry, s.diffs.get(s.entry), cx); // the open PR's checks, every 30 s
    this.sync(s, cx);
  }

  sync(s, cx) {
    const entry = s.entry, d = s.diffs.get(entry);
    if (!d || d.loading || d.polling) return;
    d.polling = true;
    cx.spawn(async (cx) => {
      try {
        if (entry !== "local") await this.fetchThreads(s, entry);
        if ((entry === "local" || (d.at && d.headOid !== d.at)) && !d.commit && !s.sel && !this.draft) {
          const pair = entry === "local" && this.compareTitle(s), got = {}; // a side picked meanwhile reloads on its own: drop this one
          const text = await this.diffText(s, entry, got);
          if (pair === (entry === "local" && this.compareTitle(s))) {
            if (got.commits) d.commits = got.commits;
            if (text === d.text) { d.at = got.head ?? null; Object.assign(d, settle(d)); } // a new head with the same changes (base merged in, message amended)
            if (entry !== "local") d.commits = await s.api.prCommits(s.id, s.info, entry).catch(() => d.commits);
            if (text !== d.text && !d.loading && !d.commit && !s.sel) this.applyDiff(d, text, got.head); // a selection made meanwhile keeps its lines
          }
        }
      } catch { /* the next poll tries again */ }
      if (entry !== "local") markFiles(d, cx); // for Viewed (viewed.js): new files, or again after a run that failed
      d.polling = false;
      cx.notify();
    });
  }

  // A Textarea that submits on ⌘Enter and keeps the rail's keys away while focused.
  textarea(placeholder, submit, value) {
    const st = TextareaState.new({ placeholder, value, rows: 3 });
    st.on("focus", () => (this.typing = true));
    st.on("blur", () => (this.typing = false));
    st.on("submit", (e, cx) => e.secondary && !e.shift && submit(cx));
    return st;
  }

  dismiss() { closeOverlay(props().overlay); }

  // Panel → the window, carrying over the tab (with worktreeToSend, if it has a worktree) and the open PR, which may be
  // behind it (stay: it picks no tab, as a link would). focus: the window doesn't open it if the pane has moved since it
  // was chosen ("": no pane was focused, so any pane is a move). (Not `expand`: that's the hidden lines', in diff-view.js.)
  popOut() {
    const s = this.cur, shows = this.tabEntry(this.tab).worktree ? this.worktreeToSend() : null;
    this.handledAt = Date.now();
    // "This branch" too: a stale request (another PR, within 30 s) would reopen that PR instead.
    setShared("pr-review.open", typeof s?.entry === "number" ? { repo: s.id.repo, machine: s.id.machine, number: s.entry, at: this.handledAt, stay: true, focus: this.followed ?? "" } : null);
    setShared("pr-review.wsize", null); // a hand-made size stays with the window it was made in: ⤢ opens big
    openWindow({ tab: this.tab, ...(shows && { root: shows.repo, machine: shows.machine }) });
  }

  // Narrow: back from the diff to its PR, then out of the PR (as Esc in the wide view), find closed either way.
  back(s) { if (s.level === "diff") s.level = "pr"; else { s.level = "list"; s.left = s.entry; s.entry = null; } if (this.finding) this.closeFind(); }

  // ---- tabs ----

  // What that tab does its own way, so nothing else has to ask which tab it is. A tab that isn't here has an empty entry:
  // it draws nothing, reads nothing and has no keys. (__proto__: null, so that's true of "toString" too.)
  // - show(on, cx): it's been picked, or another has. follow(cx): each draw while it shows, the first one too.
  // - body(t, cx), refresh(cx), and key(e, cx): whether it used the key, never a promise. A key it uses, it stops and
  //   redraws. If not, Esc steps out.
  // - head(), once the body is drawn: name (else the tab's label), branch, machine, and busy, which turns Refresh.
  //   ownBack: the body has Back, so there are no tabs. back: { title, press }, a panel's Back, instead of all but busy.
  // - worktree: the one Changes shows goes with it to a window, and one that comes with it is shown.
  tabEntry(tab) {
    return { __proto__: null,
      changes: {
        show: (on, cx) => this.showChanges(on, cx),
        follow: (cx) => { if (!this.changesOn) this.showChanges(true, cx); }, // a copy that started on it, if nothing has asked for another
        body: (t, cx) => this.drawChanges(t, cx), // it never waits for the forge (empty)
        refresh: (cx) => this.refreshChanges(cx),
        key: (e, cx) => this.changesKey(e, cx),
        head: () => { const c = this.changesPane.cur; return { name: c?.name, machine: c?.id.machine, busy: c?.lanes.list.busy, // its body says its branch
          ownBack: c?.level === "diff" && (this.width ?? NARROW) < NARROW }; },
        worktree: true,
      },
      log: { // the worktree Changes shows or has pinned
        show: (on, cx) => this.logShow(on, cx),
        follow: (cx) => { if (!this.followOn) this.followWorktree(true, cx); this.logWake(cx); }, // followOn: a copy that started on it
        body: (t, cx) => this.logBody(t, cx),
        refresh: (cx) => { this.refreshChanges(cx); this.refreshLog(cx); },
        key: (e, cx) => this.logKey(e, cx),
        head: () => ({ busy: this.log?.loading }),
        worktree: true,
      },
      prs: {
        show: (on) => { if (on) Object.assign(this, { returned: true, ticks: 0 }); }, // followRepo reads it once, its list too
        follow: (cx) => this.followRepo(cx),
        body: (t) => this.prBody(t, this.cur, this.prLevel()),
        refresh: (cx) => this.refresh(cx),
        key: (e, cx) => this.prKey(e, cx),
        head: () => this.prHead(),
      },
    }[tab] ?? {};
  }

  // The tab a copy starts on: the one its window was given (popOut), else the panel's last, else Pull requests.
  startTab(given, cx) {
    this.tab = [given.tab, shared("git.last"), "prs"].find(isTab);
    this.showWorktree(given, cx);
  }

  // Shows that tab in this copy. A panel's is kept in git.last, only as it's picked: tabs-plus goes by it, and the next
  // copy starts on it. The tab left keeps all it has, so there's no leave() or enter(): they're for another repo, drop
  // some of it (errors, the branch picker), and a repo left twice would park empty boxes over what's half-written.
  // Only what the pointer or keyboard was doing there ends.
  pickTab(tab, cx) {
    if (this.panel) setShared("git.last", tab);
    if (tab === this.tab) return;
    const left = this.tabEntry(this.tab);
    Object.assign(this, { tab, typing: false, inFind: false, inSearch: false, dragging: false, bar: null });
    Object.assign(this.changesPane, { typing: false, inFind: false });
    left.show?.(false, cx);
    this.tabEntry(tab).show?.(true, cx);
  }

  // The worktree that came with a tab that has one. It's read at once, so not before the copy's first frame (as in
  // syncTarget). By then, another tab may have been picked: it picks none.
  showWorktree(to, cx) {
    if (this.tabEntry(to.tab).worktree && to.root) cx.spawn(async (cx) => { await cx.sleep(16); this.pinWorktree(to, cx); });
  }

  // Another mod's request, unless this copy has had it (seen: that one's `at`) or it's too old.
  request(key, seen) {
    const req = shared(key);
    return req?.at && req.at !== seen && Date.now() - req.at < REQUEST_MS ? req : null;
  }

  // A link to a PR (pr-review.open), and, for the panel only, a tab that a key or a link asks for (git.tab): a window
  // gets its tab as it opens (startTab). The later one picks the tab: a link picks Pull requests, but what Open in window
  // sends (stay) picks none, so its PR opens once Pull requests shows. The panel clears the git.tab it took a second
  // later, and the link at once (see below).
  takeRequests(cx) {
    const link = this.request("pr-review.open", this.handledAt), asked = this.panel ? this.request("git.tab", this.tabAt) : null;
    if (asked) {
      this.tabAt = asked.at;
      cx.spawn(async (cx) => { // unless there's a newer one, once shared() has caught up
        await cx.sleep(CLEAR_MS);
        if (shared("git.tab")?.at === asked.at) setShared("git.tab", null);
      });
    }
    if (link) {
      // The panel clears the link at once, with no wait: while it's there, any other copy that's drawn opens its PR too,
      // over what's half-written on another PR of that repo. It doesn't look at what it clears, so a newer link, or what
      // Open in window sends, that comes before this starts goes with it.
      if (this.panel) cx.spawn(async () => setShared("pr-review.open", null));
      const f = this.focusInfo();
      this.handledAt = link.at;
      // Any mod can write a link: a number that isn't a whole number of 1 or more (gh reads text as a URL or a branch) opens no PR, but still shows its repo.
      this.pin = { dir: link.repo, machine: link.machine ?? null, number: Number.isSafeInteger(link.number) && link.number > 0 ? link.number : null, at: link.at, focus: link.focus ?? (f && `${f.machine}|${f.dir}`) };
    }
    this.takeGoto(cx);
    const [to] = [link && !link.stay && { tab: "prs", at: link.at }, asked].filter((r) => isTab(r?.tab)).sort((a, b) => b.at - a.at);
    if (!to) return;
    this.pickTab(to.tab, cx);
    this.showWorktree(to, cx);
  }

  // Another mod naming a commit (git.goto { repo: a worktree's top, machine, oid, at, start? }; ⌘E's c:): the Git log
  // opens on it, with a blank filter (openLog), or with start: true its Branch set to that commit, for one older than
  // the log lists. The copy you see takes it: the Git window while it's open (the panel under it yields), else the
  // panel, else a window when the layout has none. Each once, cleared a second later as git.tab is. openLog runs a
  // frame after this draw, so it's never in one and comes after git.tab's tab.
  takeGoto(cx) {
    const seen = this.panel ? !this.yields() : shared("pr-review.window") === props()?.overlay || !find(layout(), BLOCK);
    const goto = seen ? this.request("git.goto", this.gotoAt) : null;
    if (!goto) return;
    this.gotoAt = goto.at;
    cx.spawn(async (cx) => {
      await cx.sleep(CLEAR_MS);
      if (shared("git.goto")?.at === goto.at) setShared("git.goto", null);
    });
    const { repo, machine = null, oid, start } = goto;
    if (typeof repo !== "string" || !repo || typeof oid !== "string" || !FULL_ID.test(oid)) return; // another mod's: never trusted
    cx.spawn(async (cx) => { await cx.sleep(16); this.openLog({ id: { repo, machine } }, { ref: start === true ? oid : null, oid }, cx); cx.notify(); });
  }

  // Each draw while it's showing.
  follow(cx) {
    this.takeRequests(cx);
    this.tabEntry(this.tab).follow?.(cx);
    if (this.panel) this.kb.tick(cx); // the keyboard (shared/keyboard.js)
  }

  // Pull requests' repo is followed, and read, only while that tab shows.
  followRepo(cx) {
    const was = this.wantKey;
    // Shown again after a while: re-resolve the target and poll it once.
    if (this.stale && !this.yields()) { this.stale = false; this.wantKey = null; this.repoll = true; }
    this.syncTarget(cx);
    if (this.returned && !this.yields()) { // back from another tab: once too, and if the repo has changed, that one
      this.returned = false;
      if (this.wantKey === was && !this.repoll) this.pollBack(this.cur, cx);
      else this.repoll = true;
    }
  }

  // Polls it once this draw is over: with nothing to wait for, a poll asks for a redraw at once, and a draw can't. One
  // waits at a time. If it's hidden or under a window by then, that's for when it's back (returned). It's also left to
  // what will read it next: the draw after a newer switch (returned), or the repo being found (repoll).
  pollBack(s, cx) {
    if (!s?.info || this.backWaits) return;
    this.backWaits = true;
    cx.spawn(async (cx) => {
      try { await cx.sleep(16); } finally { this.backWaits = false; } // rejected: nothing's read until the next return, or the 5 s timer
      if (this.tab !== "prs" || this.cur !== s || this.returned || this.repoll) return;
      if (this.shown() && !this.yields()) this.poll(s, cx);
      else this.returned = true;
    });
  }

  // ---- target: the focused pane's repo, or a deep link ----

  focusInfo() {
    const f = focused();
    const cwd = f && (f.cwd ?? (f.pane && panes().find((p) => p.pane === f.pane)?.cwd));
    return cwd ? { dir: cwd, machine: spaces().find((s) => s.id === f.space)?.machine ?? null } : null;
  }

  syncTarget(cx) {
    const f = this.focusInfo();
    const fk = f && `${f.machine}|${f.dir}`;
    if (this.pin && f && fk !== this.pin.focus) this.pin = null;
    const want = this.pin ?? f;
    if (!want) return;
    const key = `${want.machine}|${want.dir}|${want.at ?? ""}`;
    if (key === this.wantKey) return;
    this.wantKey = key;
    cx.spawn(async (cx) => {
      await cx.sleep(16); // host calls started before a copy's first frame never resolve
      const top = (await git({ repo: want.dir, machine: want.machine }, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim();
      if (this.wantKey !== key) return;
      this.followed = want.focus ?? fk; // what cur is chosen by: a pin's focus, or this one. Set with cur, not before (popOut)
      if (!top) { this.leave(); this.cur = { none: "This folder isn't a git repository." }; cx.notify(); return; }
      const rk = `${want.machine}|${top}`;
      let s = this.repos.get(rk), fresh = !s;
      if (fresh) this.repos.set(rk, (s = { id: { repo: top, machine: want.machine }, name: top.split("/").pop(), state: "open", search: "", diffs: new Map(), scroll: {}, entry: null, cursor: 0 }));
      // Before anything loads: a half-written comment stays with its repo's PR.
      if (this.cur !== s) { this.leave(); this.enter(s); this.cur = s; }
      const { number } = want;
      want.number = null; // a link opens its PR once: shown again, it would drop what's half-written on another since
      if (number) {
        s.link = s.info ? null : number; // until its repo loads, the latest link waits for loadRepo
        if (s.info) this.open(s, number, cx);
        s.level = "pr";
      }
      if (fresh) this.loadRepo(s, cx);
      if (this.repoll) { this.repoll = false; this.poll(s, cx); }
      this.search.set_value(s.search);
      cx.notify();
    });
  }

  // ---- reads ----

  loadRepo(s, cx) {
    s.loading = true;
    cx.spawn(async (cx) => {
      const branch = (await git(s.id, ["branch", "--show-current"]).catch(() => "")).trim() || "detached HEAD";
      if (!s.info) s.branch = branch; // shown while it loads
      try {
        // The repo's forge (findForge); the rest of the panel calls s.api. Refresh can start a second lookup while the
        // first is slow: the first that works decides the forge, with its branch, and a later one changes neither, nor
        // sets an error. Else what's written on an open PR would go to the same number on another forge.
        const found = await findForge(s.id).then((f) => f, (e) => ({ failed: true, e }));
        if (!s.info && found.failed) throw found.e;
        if (!s.info) Object.assign(s, { info: found.info, api: found.api, branch });
        const named = s.info.defaultBranch ?? (await git(s.id, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).catch(() => "main")).trim().replace(/^origin\//, "");
        s.info.defaultBranch ??= named; // two lookups can both have asked: the first answer stays
      } catch (e) {
        const text = reason(e);
        s.error = /no.*remote|remote.*not found|could not read from remote|does not appear to be a git repository|not a github|no known/i.test(text) ? "No GitHub or GitLab remote for this repository." : text;
      }
      s.loading = false;
      if (s.info) { // the first lookup to end with the repo loaded uses up the link; a later one never changes the PR open
        this.loadPRs(s, cx);
        if (s.link && s.entry == null) { s.level = "pr"; this.open(s, s.link, cx); } // level: the PR shows in a narrow panel, whatever was opened and left meanwhile
        s.link = null;
      }
      cx.notify();
    });
  }

  loadPRs(s, cx, quiet) {
    if (!quiet) s.prsLoading = true;
    const ask = `${s.state}|${s.search}`;
    cx.spawn(async (cx) => {
      try {
        const prs = await s.api.listPRs(s.id, s.info, s.state, s.search.trim());
        if (ask !== `${s.state}|${s.search}`) return;
        const rank = (p) => (p.state === "OPEN" ? 0 : 1);
        s.prs = prs.sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt));
        s.prsError = null;
        this.readHere(s, cx); // their worktrees and branches on this computer (rail-view.js)
      } catch (e) { s.prsError = e.message; }
      s.prsLoading = false;
      cx.notify();
    });
  }

  open(s, entry, cx, reload) {
    if (s.entry !== entry) { if (s.left !== entry) { s.sel = null; if (this.cur === s) this.dropWork(s); else dropParked(s); } Object.assign(s, { entry, left: null }); } // left: the PR just left (Esc, Back) keeps what's unsent
    const d = s.diffs.get(entry) ?? {};
    d.pr = s.prs?.find((p) => p.number === entry) ?? d.pr; // kept so the header survives filtering the PR out of the list
    askHealth(this, s, entry, d, cx, reload);
    if (s.diffs.has(entry) && !reload) return;
    d.loading = true;
    if (d.full) Object.assign(d, d.full); // never a commit's diff as the whole PR's while the new one loads
    Object.assign(d, { commit: null, full: null, byCommit: null, at: null }); // a refresh shows all changes again
    s.diffs.set(entry, d);
    cx.spawn(async (cx) => {
      try {
        const got = {}, text = await this.diffText(s, entry, got);
        if (got.commits) d.commits = got.commits;
        this.applyDiff(d, text, got.head);
        if (entry !== "local") markFiles(d, cx);
      } catch (e) { d.error = e.message; }
      d.loading = false;
      cx.notify();
    });
    if (entry === "local") return;
    this.loadThreads(s, entry, cx);
    if (!d.pr) cx.spawn(async (cx) => { d.pr = await s.api.viewPR(s.id, s.info, entry).catch(() => null); cx.notify(); });
    cx.spawn(async (cx) => { d.commits = await s.api.prCommits(s.id, s.info, entry).catch(() => d.commits); cx.notify(); });
  }

  // The entry's diff; for the compare, since the merge-base of its two sides (uncommitted work included when the head
  // is this branch), with its commits. The default branch is taken from origin when it can be (a stale local main
  // would add others' work); a picked one, as is. A PR's head is read just before its diff (got.head): a push in
  // between only makes the diff newer than the head it's marked with, which the next poll refetches.
  async diffText(s, entry, got) {
    if (entry !== "local") { got.head = (await s.api.viewPR(s.id, s.info, entry)).headRefOid; return s.api.prDiff(s.id, s.info, entry); }
    const base = this.baseOf(s), head = this.headOf(s), to = head ?? "HEAD", picked = base !== s.info.defaultBranch;
    const mergeBase = (from) => git(s.id, ["merge-base", "--end-of-options", from, to]); // names come from Git and the forge: after --end-of-options
    const mb = (await (picked ? mergeBase(base) : mergeBase(`origin/${base}`).catch(() => mergeBase(base)))).trim();
    got.commits = (await git(s.id, ["log", "--no-show-signature", "--reverse", "--format=%H%x09%an%x09%cI%x09%s", "--end-of-options", `${mb}..${to}`])).split("\n").filter(Boolean)
      .map((l) => { const [oid, author, at, ...h] = l.split("\t"); return { oid, author, at, headline: h.join("\t") }; });
    return git(s.id, ["diff", ...SAFE_DIFF, "--end-of-options", mb, ...(head ? [head] : [])]);
  }

  // A diff in place, taken at head `at` (null for this branch): it stays on the same file, wherever that now sits.
  // Comments waiting for that head go on it.
  applyDiff(d, text, at = null) {
    const MAX_TEXT = 2_000_000;
    const truncated = Boolean(text && text.length > MAX_TEXT);
    const capped = truncated ? text.slice(0, MAX_TEXT) : text;
    const keep = d.files?.[d.fi]?.path, hx = new Map(d.files?.map((f) => [f.path, f.hx])); // the file shown and the sideways scrolls stay
    d.text = capped;
    d.truncated = truncated;
    d.files = parseDiff(capped);
    for (const f of d.files) f.hx = hx.get(f.path);
    d.order = fileTree(d.files).filter((r) => !r.dir).map((r) => r.fi); // the tree's (and the arrows') file order
    const fi = d.files.findIndex((f) => f.path === keep);
    Object.assign(d, { fi: fi >= 0 ? fi : d.order[0] ?? 0, error: null, at });
    Object.assign(d, settle(d));
  }

  refresh(cx) {
    const s = this.cur;
    if (!s?.id) return;
    if (!s.info) { s.error = null; this.loadRepo(s, cx); return; }
    this.loadPRs(s, cx);
    if (s.entry != null) this.open(s, s.entry, cx, true);
  }

  // Another repo shows: what's half-written here (the comment and conversation boxes, tags, a reply or edit) waits
  // on this repo, its line selection too (s.sel), and comes back with it. So do the errors shown, and any error a
  // write has while it waits (keepError). No handle.focus(): the keyboard went wherever you clicked.
  leave() {
    const s = this.cur;
    if (!s?.id) return;
    s.parked = { composer: this.composer.value(), talk: this.talkBox.value(), tag: this.tag, talkTag: this.talkTag, draft: this.draft,
      actError: this.actError, composeError: this.composeError, talkError: this.talkError };
    this.draft = this.actError = null;
    this.typing = this.basePick = false;
    this.tag = this.talkTag = this.talkError = this.composeError = this.confirm = null;
    this.composer.set_value("");
    this.talkBox.set_value("");
  }

  enter(s) {
    const p = s.parked;
    if (!p) return;
    s.parked = null;
    this.composer.set_value(p.composer);
    this.talkBox.set_value(p.talk);
    Object.assign(this, { tag: p.tag, talkTag: p.talkTag, draft: p.draft, actError: p.actError, composeError: p.composeError, talkError: p.talkError });
  }

  // Everything half-written or pending about the shown PR, dropped when another PR shows.
  dropWork(s = this.cur) {
    this.unfocus();
    if (s) s.sel = null;
    this.tag = this.talkTag = this.talkError = this.composeError = this.confirm = null;
    this.basePick = false;
    this.dropDraft();
    this.composer.set_value("");
    this.talkBox.set_value("");
    if (this.actError?.thread === TALK.id) this.actError = null;
  }

  // A focused text box that goes away takes the keyboard with it: hand it back to the view.
  unfocus() { if (this.typing) { this.typing = false; this.handle.focus(); } }

  // ---- input ----

  // Esc, with nothing left to step out of: the window closes, the panel gives the keyboard back to the terminal.
  stepOut() { return this.panel ? run("tabs-plus.back") : this.dismiss(); }

  // Every key is the showing tab's own. Of those it doesn't use, only Esc does anything: none reaches another tab.
  key(e, cx) {
    if (!this.tabEntry(this.tab).key?.(e, cx) && e.key === "escape") this.stepOut();
  }

  // Pull requests' Esc: steps out of one thing. Returns whether there was one.
  prEscape(s) {
    if (this.basePick) this.closeBase();
    else if (this.finding && (this.inFind || !this.typing)) this.closeFind();
    else if (this.draft) this.dropDraft();
    else if (this.confirm) this.confirm = null;
    else if (s?.sel) { s.sel = null; this.tag = null; this.unfocus(); }
    else if (s?.diffs.get(s.entry)?.pane) { s.diffs.get(s.entry).pane = null; this.unfocus(); }
    else if (this.narrow && s?.entry != null && (s.level ?? "list") !== "list") this.back(s);
    // Wide: back from a stacked diff to its tree, then out of the entry (the arrows walk the PR list again).
    else if (!this.narrow && s?.entry != null) { const d = s.diffs.get(s.entry); if (!this.side() && d?.view === "diff") d.view = "files"; else { s.left = s.entry; s.entry = null; } }
    else return false;
    return true;
  }

  // Pull requests' keys. Returns true if it used this one.
  prKey(e, cx) {
    const s = this.cur?.info ? this.cur : null;
    const k = e.key;
    if (k === "f" && (e.modifiers.platform || e.modifiers.control) && s && this.findable(s)) this.openFind(s);
    else if (k === "\\" && (e.modifiers.platform || e.modifiers.control) && s && s.entry != null && !this.narrow) this.toggleRail(); // Ctrl+\: the PR list beside the diff
    else if (k === "escape") {
      if (!this.prEscape(s)) return;
    } else if (this.basePick && this.cur && (k === "up" || k === "down")) { // the picker's rows, its input keeps the caret
      const n = Math.min(this.bases(this.cur).length, PICKER_ROWS);
      if (n) { this.baseCursor = (this.baseCursor + (k === "down" ? 1 : n - 1)) % n; this.baseList.scroll_to_item(this.baseCursor); }
    } else if (this.typing) return;
    // The PR list's search, and ← / → over its Open / Closed / All only while ↑ / ↓ walk the list too (lib tabArrows).
    else if (k === "/" && !this.inSearch && s && this.listShows(s)) this.search.focus();
    else if (s && (e.keystroke === "left" || e.keystroke === "right") && tabArrows({ listShows: this.listShows(s), filesOpen: !!this.openFiles(s), inSearch: this.inSearch })) {
      const i = STATES.findIndex(([x]) => x === s.state);
      s.state = STATES[(i + (k === "right" ? 1 : STATES.length - 1)) % STATES.length][0];
      this.loadPRs(s, cx);
    }
    // [ / ]: the previous / next commit, from all changes (before the first) to the last.
    else if (s && (k === "[" || k === "]") && !e.modifiers.platform && !this.inSearch && s.diffs.get(s.entry)?.commits?.length) {
      const d = s.diffs.get(s.entry), cs = d.commits, j = cs.findIndex((c) => c.oid === d.commit) + (k === "]" ? 1 : -1);
      if (j < -1 || j >= cs.length) return;
      this.pickCommit(s, d, j < 0 ? null : cs[j].oid, cx);
    }
    else if (s && (k === "up" || k === "down") && !s.diffs.get(s.entry)?.pane) { // a pane over the files keeps them still
      const d = this.openFiles(s);
      if (d) this.stepFile(s, d, k === "down" ? 1 : -1);
      else {
        const n = 1 + (s.prs?.length ?? 0);
        s.cursor = (s.cursor + (k === "down" ? 1 : n - 1)) % n;
      }
    } else if (s && k === "enter" && !s.diffs.get(s.entry)?.pane) {
      const d = this.openFiles(s);
      if (d && (this.narrow ? s.level === "pr" : !this.side() && d.view !== "diff")) this.pickFile(s, d, d.fi);
      else if (d) return; // the file is already showing
      else {
        const entry = s.cursor === 0 ? "local" : s.prs?.[s.cursor - 1]?.number;
        if (entry != null) { this.open(s, entry, cx); s.level = "pr"; this.searchGone(); }
      }
    } else return;
    cx.stop_propagation();
    cx.notify();
    return true;
  }

  listShows(s) { return this.narrow ? s.entry == null : this.railOn() || s.entry == null; }

  // Room for the file tree beside a readable diff (rail 280 + tree 260 + diff ≥ 500).
  side() { return !this.narrow && (this.width ?? Infinity) - (this.railOn() ? 280 : 0) >= 760; }

  mouseUp(cx) {
    this.bar = null;
    if (this.rs) { this.rs = null; setShared("pr-review.wsize", [this.W, this.H]); cx.notify(); }
    if (!this.dragging) return;
    this.dragging = false;
    this.reveal = true; // the comment box docks under the diff: keep the selection's last line above it
    if (this.cur?.sel && this.cur.entry !== "local" && !this.cur.diffs.get(this.cur.entry)?.commit) this.composer.focus();
    cx.notify();
  }

  barMove(e, cx) {
    const s = this.cur, b = this.bar;
    if (!b || s?.entry !== b.entry) return;
    if (b.f) b.f.hx = b.from + ((e.position.x - b.x) / this.zoom) * b.k; // the sideways bar; render clamps both
    else s.scroll[s.entry] = b.scroll + ((e.position.y - b.y) / this.zoom) * b.k;
    cx.notify();
  }

  // The window's right and bottom edges: a press records where it started; moves (see render's halo) grow or
  // shrink it. ax / ay: 1 when that edge moves. Herdr can't place a window, so the left and top edges stay put.
  grip(id, ax, ay, place) {
    return place(div().id(id).absolute())[ax && ay ? "cursor_nwse_resize" : ax ? "cursor_ew_resize" : "cursor_ns_resize"]()
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.handle.focus(); this.rs = { x: e.position.x, y: e.position.y, w: this.W, h: this.H, ax, ay }; cx.notify(); });
  }

  resizeMove(e, cx) {
    const r = this.rs;
    if (!r) return;
    if (r.ax) this.W = Math.max(640, Math.round(r.w + (r.ax * (e.position.x - r.x)) / this.zoom));
    if (r.ay) this.H = Math.max(420, Math.round(r.h + (r.ay * (e.position.y - r.y)) / this.zoom));
    cx.notify();
  }

  // ---- render ----

  render(cx) {
    if (this.handoff) return div();
    if (this.shown()) this.follow(cx);
    else this.stale = true;
    const t = theme();
    this.zoom = zoom();
    if (!this.panel) this.width = this.W;
    this.narrow = this.panel && (this.width ?? NARROW) < NARROW;
    this.diffStays();
    const body = this.tabEntry(this.tab).body?.(t, cx) ?? []; // first: it reads the scroll the diff clamps
    const ui = v_flex().id("pr-review").track_focus(this.handle).min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .rounded(10).overflow_hidden().border_1().border_color(t.border)
      .when(this.panel, (el) => el.size_full()
        .on_size_change((size, cx) => { const w = size.width / this.zoom; if (Math.abs(w - (this.width ?? 0)) > 0.5) { this.navResize(w); this.searchGone(); cx.notify(); } }))
      .when(!this.panel, (el) => el.relative().w(this.W).h(this.H).shadow_lg())
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_up("left", (_e, cx) => this.mouseUp(cx))
      .on_mouse_move((e, cx) => this.barMove(e, cx))
      .child(this.header(t))
      // The window drags by any press nobody stops: only the header bar drags it. A press here gives the view the
      // keyboard (a layout panel doesn't get it by being clicked); text boxes stop their own presses first.
      .child(h_flex().flex_1().min_h(0).on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.handle.focus(); }).children([body].flat()))
      // ponytail: Herdr drags both ways, so a slanted left or top drag also nudges the window along the other axis.
      .when(!this.panel, (el) => el
        .child(this.grip("grip-r", 1, 0, (g) => g.top(14).bottom(14).right(0).w(4)))
        .child(this.grip("grip-b", 0, 1, (g) => g.left(14).right(14).bottom(0).h(4)))
        .child(this.grip("grip-rb", 1, 1, (g) => g.right(0).bottom(0).size(14))));
    if (this.panel) return ui;
    // Herdr windows are as big as their content and don't resize themselves. While an edge is held, a
    // transparent halo (frame "none") grows the window to the screen's edges so the pointer stays on it.
    // ponytail: a release outside Herdr is missed; the next press anywhere ends the resize instead.
    return div().when(Boolean(this.rs), (el) => el.pr(4000).pb(4000).cursor_nwse_resize()
      .on_mouse_move((e, cx) => this.resizeMove(e, cx))
      .on_mouse_up("left", (_e, cx) => this.mouseUp(cx))
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.mouseUp(cx); }))
      .child(ui);
  }

  // What a narrow Pull requests shows: its "list", a "pr" or a "diff". Wide, or with no forge, it's null.
  prLevel() { const s = this.cur; return this.narrow && s?.info ? (s.entry == null ? "list" : s.level ?? "list") : null; }

  prBody(t, s, view) {
    return !s?.info ? this.empty(t, s)
      : view === "list" ? this.rail(t, s, true)
      : view === "pr" ? this.detail(t, s)
      : view === "diff" ? this.main(t, s, true)
      : [this.railOn() || s.entry == null ? this.rail(t, s) : null, this.main(t, s)].filter(Boolean);
  }

  iconBtn(id, name, tip, onClick, spin) {
    const t = theme();
    return h_flex().id(id).size(28).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { onClick(cx); cx.notify(); })
      .child(spin ? icon("spinner").size(14).spin(900) : icon(name).size(15));
  }

  // Pull requests' part of the header. A narrow PR or diff has Back.
  prHead() {
    const s = this.cur, view = this.prLevel(), d = s?.diffs?.get(s.entry);
    const title = () => (view === "diff" ? d?.files?.[d.fi]?.path.split("/").pop() ?? "Changes" : this.entryInfo(s).title);
    return { name: s?.name, branch: s?.branch, machine: s?.id?.machine, busy: s?.loading || s?.prsLoading || d?.loading,
      back: view === "pr" || view === "diff" ? { title: title(), press: () => this.back(s) } : null };
  }

  // The showing tab's repo and the tabs, or its Back (tabEntry's head).
  header(t) {
    const btn = (...a) => this.iconBtn(...a), entry = this.tabEntry(this.tab), label = TABS.find(([tab]) => tab === this.tab)?.[1];
    const { name = label, branch, machine, busy, ownBack, back } = entry.head?.() ?? {};
    const refresh = btn("pr-refresh", "refresh", "Refresh", (cx) => entry.refresh?.(cx), Boolean(busy));
    const start = (el, size) => el.child(this.repoLine(t, size, name, branch, machine)).when(!ownBack, (el) => el.child(this.tabBar(t)));
    if (this.panel) {
      const wide = Boolean(shared("tabs-plus.wide")), mainHidden = Boolean(shared("tabs-plus.mainHidden")); // full size is tabs-plus' (its wide)
      const tight = (this.width ?? 800) < 430;
      return h_flex().min_h(42).flex_none().pl(back ? 8 : tight ? 10 : 14).pr(tight ? 6 : 8).py(tight && !back ? 4 : 0).gap(tight ? 4 : 8).when(tight && !back, (el) => el.flex_wrap()).items_center().border_b(1).border_color(t.border)
        .when(Boolean(back), (el) => el.child(btn("pr-back", "chevron-left", "Back", back.press))
          .child(div().min_w(0).truncate().font_semibold().child(back.title))
          .child(div().flex_1()))
        .when(!back, (el) => start(el, 13))
        .child(refresh)
        .when(!mainHidden, (el) => el.child(btn("pr-widen", wide ? "chevrons-right" : "chevrons-left", wide ? "Back to the panel" : "Full size, beside the agent", () => run("tabs-plus.wide"))))
        .child(btn("pr-expand", "maximize-2", "Open in window", () => this.popOut()));
    }
    return start(h_flex().h(40).flex_none().pl(16).pr(6).gap(8).items_center().bg(t.surface).border_b(1).border_color(t.border)
      .child(icon("git-compare").size(15).flex_none().text_color(t.dim)), 15)
      .child(refresh)
      .child(btn("pr-close", "x", "Close · Esc", () => this.dismiss()));
  }

  // The header's names take the room the tabs and buttons leave. The branch shortens first, then the machine, then the
  // repo (by how much each shrinks), and the tabs only once there's no room for any.
  repoLine(t, size, name, branch, machine) {
    const part = (text, shrink) => div().min_w(0).truncate().flex_shrink(shrink).child(text);
    return h_flex().flex_1().min_w(0).gap(8).items_center()
      .child(part(name, 1).text_size(size).font_semibold())
      .when(Boolean(branch), (el) => el.child(part(branch, 10000).text_size(12).text_color(t.muted)))
      .when(Boolean(machine), (el) => el.child(part(`on ${machine}`, 100).text_size(11).text_color(t.dim)));
  }

  // Drawn as the PR list's Open · Closed · All. A press gives the view the keyboard, as in the body, and doesn't drag the window.
  tabBar(t) {
    return h_flex().id("git-tabs").role("tab_list").min_w(0).h(28).p(2).gap(2).rounded(8).bg(t.raised)
      .children(TABS.map(([tab, label]) => h_flex().id(`git-tab-${tab}`).role("tab").aria_selected(this.tab === tab)
        .min_w(0).h_full().px(8).items_center().justify_center().rounded(6).text_size(12).cursor_pointer()
        .when(this.tab === tab, (el) => el.bg(t.background).text_color(t.foreground).font_medium())
        .when(this.tab !== tab, (el) => el.text_color(t.muted).hover((x) => x.text_color(t.foreground)))
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.handle.focus(); })
        .on_click((_e, cx) => { this.pickTab(tab, cx); cx.notify(); })
        .child(div().min_w(0).truncate().child(label))));
  }

  quiet(t, text, action) {
    return v_flex().flex_1().min_w(0).h_full().items_center().justify_center().gap(12)
      .child(div().px(16).text_center().text_size(13).text_color(t.muted).child(text))
      .when(Boolean(action), (el) => el.child(action));
  }

  empty(t, s) {
    if (!s) return this.quiet(t, "Focus a terminal in a git repository to see its pull requests.");
    if (s.none || s.loading) return this.quiet(t, s.none ?? "Loading repository…");
    return this.quiet(t, s.error, this.button(t, "pr-retry", "Try again", (cx) => this.refresh(cx)));
  }

  button(t, id, label, onClick, primary, disabled) {
    const same = sameShows(this);
    return h_flex().id(id).h(28).px(12).flex_none().items_center().rounded(6).text_size(12)
      .when(primary, (el) => el.bg(t.accent).text_color(t.accent_foreground).font_medium())
      .when(!primary, (el) => el.border_1().border_color(t.input).hover((x) => x.bg(t.hover)))
      .when(disabled, (el) => el.opacity(0.45))
      .when(!disabled, (el) => el.cursor_pointer().on_click((_e, cx) => { if (same()) onClick(cx); cx.notify(); }))
      .child(label);
  }

  link(t, id, label, onClick, color) {
    const same = sameShows(this);
    return div().id(id).text_size(12).text_color(color ?? t.muted).cursor_pointer().hover((x) => x.text_color(t.foreground))
      .on_click((_e, cx) => { if (same()) onClick(cx); cx.notify(); }).child(label);
  }

  chip(t, label, color) {
    return h_flex().h(20).px(8).flex_none().items_center().rounded(6).text_size(11).bg(tint(color, "1f")).text_color(color).child(label);
  }

  stateChip(t, p) {
    if (p.isDraft && p.state === "OPEN") return this.chip(t, "Draft", t.idle);
    return this.chip(t, { OPEN: "Open", MERGED: "Merged", CLOSED: "Closed" }[p.state] ?? p.state, { OPEN: t.working, MERGED: t.done }[p.state] ?? t.idle);
  }

  counts(t, add, del) {
    if (add == null) return div(); // GitLab's MR list has no line counts
    return h_flex().gap(6).flex_none().text_size(11)
      .child(div().text_color(t.done).child(`+${add}`))
      .child(div().text_color(t.blocked).child(`−${del}`));
  }
}

Object.assign(PrReview.prototype, diffView, commentsView, railView, prView, changesView, logView);
