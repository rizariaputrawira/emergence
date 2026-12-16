// An open PR or compare: its header, its commits, and which of its parts shows. They're methods of PrReview, which
// main.js adds.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { parseDiff, ago, fileTree, logRef, branchesHere } from "./lib.js";
import { icon, field, git, TIGHT, shown } from "./ui.js";
import { SAFE_DIFF } from "./changes-lib.js";
import { healthItems } from "./health.js";
import { writtenOut } from "./log-draw.js";
import { FULL_ID } from "./log-lib.js";
import { viewedCount } from "./viewed.js";

// Widths as the header guesses them, 0.6 em a character as log-draw.js does. TITLE_FLOOR: what the top line keeps for the
// title before the checks and conflicts give up their words. A state chip is its padding and its longest word; a
// button or toggle its padding, a 14 px icon and a gap; the PR header's column is its room less its padding, the list
// toggle and a gap.
const textW = (text, size) => Math.ceil(String(text).length * size * 0.6);
const TITLE_FLOOR = 120, CHIP = 16 + textW("Merged", 11), pillW = (text) => 35 + textW(text, 12), COLUMN = 8 + 16 + 28 + 12;

// Which parts of a PR's header keep their words, given its room: the checks and conflicts while the top line keeps the
// title its floor; the buttons and counts while each fits beside the author and the branches' gap, as they wrap.
function headerFit(s, d, pr, room, texts) {
  const col = room - COLUMN, author = pr ? textW(`${shown(pr.author?.login)} · ${ago(pr.updatedAt)}`, 12) : 0;
  const health = pr ? healthItems(d.health, d.at, writtenOut(pr.baseRefName)) : [];
  const top = textW(`#${s.entry}`, 13) + 8 + TITLE_FLOOR + 8 + CHIP + health.reduce((n, h) => n + 8 + 16 + textW(h.words, 12), 0);
  return { health: top <= col, line: Math.max(...texts.filter(Boolean).map(pillW)) <= col - 16 - author };
}
const RAIL_ROOM = 280 + 260 + 500; // the list, the file tree and a readable diff
const NOT_HERE = "This branch isn't on this computer.", BEHIND = "This branch here is behind the pull request. Fetch it to see the newest commit.";

export const prView = {
  // Narrow the entry to one commit's own changes (oid), or back to all of them (null). Comments stay on all changes:
  // their lines are the whole PR's. A file shown stays shown when the commit touches it.
  pickCommit(s, d, oid, cx) {
    if (d.loading) return; // the whole diff first: it's what "All changes" goes back to
    d.pane = null;
    s.sel = null;
    if (oid === d.commit) return;
    const keep = d.files?.[d.fi]?.path, show = (v) => { const at = v.files.findIndex((f) => f.path === keep); Object.assign(d, v, { fi: at >= 0 ? at : v.order[0] ?? 0 }); s.scroll[s.entry] = 0; };
    d.full ??= { files: d.files, order: d.order };
    d.commit = oid;
    if (!oid) { show(d.full); d.full = null; return; }
    const had = d.byCommit?.get(oid);
    if (had) return show(had);
    d.commitLoading = true;
    cx.spawn(async (cx) => {
      try {
        const files = parseDiff(s.entry === "local" ? await git(s.id, ["show", "--no-show-signature", "--format=", ...SAFE_DIFF, "--diff-merges=first-parent", "--end-of-options", oid]) : await s.api.commitDiff(s.id, s.info, oid));
        const v = { files, order: fileTree(files).filter((r) => !r.dir).map((r) => r.fi) };
        (d.byCommit ??= new Map()).set(oid, v);
        if (d.commit === oid) show(v);
        d.commitError = null;
      } catch (e) { d.commitError = e.message; }
      d.commitLoading = false;
      cx.notify();
    });
  },

  // The comment box, a reply or edit, and the find bar are drawn only with the diff. Each draw: if the layout step has
  // changed (narrow, the tree over the diff, the tree beside it) while lines are selected, a reply or edit is open or
  // find is, the diff shows. Only on the change, so the narrow Back still goes back. The step is the repo's: one crossed
  // while another repo shows is seen when it's back.
  diffStays() {
    const s = this.cur;
    if (!s) return;
    const step = this.narrow ? "narrow" : this.side() ? "side" : "stacked", was = s.step;
    s.step = step;
    const d = was && was !== step && s.entry != null && (s.sel || this.draft || this.finding) && s.diffs.get(s.entry);
    if (d) d.view = s.level = "diff";
  },

  // The PR list beside an open PR: in a panel by its width (from RAIL_ROOM there's room for the list, the files and the
  // diff), in a window always, until ⌘\ or its button is pressed, then by the press.
  railOn() { return this.railOpen ?? (!this.panel || (this.width ?? Infinity) >= RAIL_ROOM); },
  toggleRail() { this.railOpen = !this.railOn(); },

  // ---- main: entry header, files, diff ----

  // The selected entry's diff state, PR, files, title and branch line.
  entryInfo(s) {
    const d = s.diffs.get(s.entry);
    const local = s.entry === "local";
    const pr = local ? null : s.prs?.find((p) => p.number === s.entry) ?? d.pr;
    const base = local ? this.baseOf(s) : pr?.baseRefName ?? s.info.defaultBranch, head = local && this.headOf(s);
    return {
      d, local, pr, files: d.files ?? [],
      title: shown(pr?.title ?? (local ? `Changes on ${head ?? s.branch ?? "this branch"}` : "Pull request")),
      // what the compare holds: only what the head adds since the two split (the merge-base); the base's own changes since don't show
      sub: pr ? `${shown(pr.headRefName)} → ${shown(base)}` : head ? `What it adds to ${base}, since they split` : local ? `What it adds to ${base}, since they split · includes uncommitted` : "",
      quiet: d.loading && !d.files ? "Loading diff…" : d.error ?? (d.files?.length ? null : "No changes."),
    };
  },

  threadsBanner(t, d) {
    return div().px(16).py(8).text_size(12).text_color(t.blocked).border_b(1).border_color(t.border).child(`Comments unavailable: ${d.threadsError}`);
  },

  // bare: the drill-down's diff level, without the entry header and file tree.
  // With room the tree sits beside the diff; without, it stands alone until a file is picked.
  main(t, s, bare) {
    // Centred on the whole panel, not just the room beside the 280px list (+1 border) that's always shown here.
    if (s.entry == null) return this.quiet(t, "Pick a pull request, or Compare branches, to see its changes.").pr(281);
    const { d, local, pr, files, title, sub, quiet } = this.entryInfo(s);
    const side = !bare && this.side();
    const treeOn = side ? this.filesOpen : !bare && d.view !== "diff";
    const rail = this.railOn(), railBtn = this.iconBtn("rail-toggle", rail ? "panel-left-close" : "panel-left-open", rail ? "Hide pull requests  Ctrl+\\" : "Show pull requests  Ctrl+\\", () => this.toggleRail());
    // the room the header has: the panel less the 281px list beside it
    const room = (this.width ?? Infinity) - (rail && !bare ? 281 : 0), compact = !this.narrow && room < TIGHT;
    const nFiles = `${files.length} file${files.length === 1 ? "" : "s"}`, seen = this.viewedOf(s, d);
    const fit = local ? null : headerFit(s, d, pr, room, ["Compare branches", nFiles, seen && `${seen.viewed} of ${seen.of} files viewed`,
      d.talk && `${d.talk.length - 1} comments`, d.commits?.length && `${d.commits.length} commits`]);
    const short = fit ? !fit.line : compact;
    const stats = [
      files.length > 0 && this.counts(t, files.reduce((a, f) => a + f.additions, 0), files.reduce((a, f) => a + f.deletions, 0)),
      files.length > 0 && h_flex().id("files-toggle").h(28).px(8).gap(4).flex_none().items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted)
        .hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip(`${short ? `${nFiles}: ` : ""}${treeOn ? (short ? "hide" : "Hide") : (short ? "show" : "Show")} the file tree`)
        .on_click((_e, cx) => { if (side) this.filesOpen = !treeOn; else d.view = treeOn ? "diff" : "files"; cx.notify(); })
        .child(icon(treeOn ? "chevron-down" : "chevron-right").size(14))
        .child(short ? String(files.length) : nFiles),
      seen && this.viewedTally(t, seen, short),
      d.talk && this.paneToggle(t, d, "talk", short),
      d.commits?.length > 0 && this.paneToggle(t, d, "commits", short),
    ].filter(Boolean);
    const label = (text) => div().flex_none().text_size(13).text_color(t.muted).child(text);
    // The compare: its two branches get the whole top line (long names stay whole), what it holds and the counts the
    // line under. A PR: prTop, the counts in its second line.
    const head = bare ? null : local
      ? h_flex().flex_none().pt(10).pb(8).pl(8).pr(16).gap(12).items_start().border_b(1).border_color(t.border)
        .child(railBtn)
        .child(v_flex().flex_1().min_w(0).gap(6)
          .child(h_flex().min_w(0).gap(8).items_center()
            .child(label("Changes on"))
            .child(this.sideChip(t, s, "head"))
            .child(h_flex().id("swap-sides").size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_size(14)
              .text_color(t.dim).hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip("Swap: show what the other branch adds")
              .on_mouse_down("left", field).on_click((_e, cx) => { this.swapSides(s, cx); cx.notify(); }).child("⇄"))
            .child(label("against"))
            .child(this.sideChip(t, s, "base")))
          .child(h_flex().min_w(0).h(28).gap(12).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(sub))
            .child(h_flex().flex_none().gap(12).items_center().children(stats))))
      : this.prTop(t, s, { d, pr, title, sub, fit, railBtn, stats });
    const top = v_flex().flex_1().min_w(0).h_full().when(!bare, (el) => el.child(head))
      .when(!bare && Boolean(pr) && Boolean(d.logNote), (el) => el.child(div().id("pr-log-note").px(16).py(8).text_size(12).text_color(t.muted)
        .border_b(1).border_color(t.border).child(d.logNote)))
      .when(!bare && local && Boolean(this.basePick), (el) => el.child(div().mx(12).mt(8).w_full().max_w(480).flex_none().rounded(8).overflow_hidden()
        .border_1().border_color(t.border).shadow_lg().child(this.basePicker(t, s)))) // under the header's pickers
      .when(Boolean(d.commit), (el) => el.child(this.commitBar(t, s, d)));
    if (d.pane) return top.child(this.paneView(t, s, d));
    if (quiet) return top.child(this.quiet(t, quiet));
    if (treeOn && !side) return top.when(Boolean(d.threadsError), (el) => el.child(this.threadsBanner(t, d))).child(this.treeColumn(t, s, d, true));
    const L = this.layout(s, d);
    return top.when(Boolean(d.threadsError), (el) => el.child(this.threadsBanner(t, d)))
      .child(h_flex().flex_1().min_h(0)
        .when(side && treeOn, (el) => el.child(this.treeColumn(t, s, d, false)))
        .child(v_flex().flex_1().min_w(0).h_full().child(this.fileHead(t, s, d)).when(Boolean(this.finding), (el) => el.child(this.findBar(t, d))).child(this.diff(t, s, d, L))
          .when(Boolean(L.range) && !this.dragging && !d.commit, (el) => el.child(this.composerCard(t, s, d, L.range)))));
  },

  // A PR's header. Its top line, across the whole header: the number, title, state, checks and conflicts, where only the
  // title shrinks. Then its branches, author, Compare branches, Show in Git log and the counts (stats): the branches
  // shrink first, then the buttons and counts go under each other, whole, and the header grows. fit (headerFit) says
  // which keep their words; the others draw icons, their words in their tooltips.
  prTop(t, s, { d, pr, title, sub, fit, railBtn, stats }) {
    return h_flex().min_h(56).py(4).flex_none().pl(8).pr(16).gap(12).items_center().border_b(1).border_color(t.border)
      .child(railBtn)
      .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(4)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_none().text_size(13).text_color(t.dim).child(`#${s.entry}`))
          .child(div().min_w(0).truncate().text_size(15).font_semibold().child(title))
          .when(Boolean(pr), (el) => el.child(this.stateChip(t, pr)).children(this.health(t, d, pr, !fit.health).map((h) => h.flex_none()))))
        .child(h_flex().gap(8).items_center().text_size(12).text_color(t.muted)
          .child(div().min_w(0).flex_shrink(10000).truncate().text_size(11).text_color(t.dim).child(sub))
          .when(Boolean(pr), (el) => el.child(div().flex_none().child(`${shown(pr.author?.login)} · ${ago(pr.updatedAt)}`))
            .child(h_flex().min_w(0).flex_wrap().gap_x(8).gap_y(4).items_center()
              .child(h_flex().id("pr-compare").h(22).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer().text_size(12)
                .text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
                .tooltip(`Open ${shown(pr.headRefName)} against ${shown(pr.baseRefName)} in Compare branches, to swap them or pick another base`)
                .on_click((_e, cx) => this.comparePR(s, pr, cx))
                .child(icon("git-compare").size(13)).when(fit.line, (x) => x.child("Compare branches")))
              .when(this.logShows(s, pr), (x) => x.child(this.logBtn(t, s, pr, !fit.line)))
              .children(stats)))
          .when(!pr, (el) => el.children(stats))));
  },

  // Show in Git log, beside Compare branches. A PR not from a fork has it once its branches here are read (rail-view.js
  // readHere); a fork's at once, as its branch here isn't its own.
  logShows(s, pr) { return pr.isCrossRepository !== false || Boolean(s.here?.names.has(pr.headRefName)); },

  logBtn(t, s, pr, compact) {
    return h_flex().id("pr-log").h(22).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer().text_size(12)
      .text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
      .tooltip(`Show ${shown(pr.headRefName)} in the Git log, at the PR's head commit`)
      .on_click((_e, cx) => { this.showInLog(s, pr, cx); cx.notify(); })
      .child(icon("git-commit").size(13)).when(!compact, (x) => x.child("Show in Git log"));
  },

  // The Git log with only the PR's branch here (lib logRef) in its Branch filter, at the PR's head commit. With none, a
  // note under the header instead: nothing is run or fetched. If that branch isn't at the head, one read asks which of
  // its refs hold the head, as the log would otherwise pick another commit; with none, a note says to fetch. The head is
  // the comments' (d.headOid, read every 5 s, even while a selection or a draft holds the diff back), else the diff's,
  // else the PR list's, which can be 30 s old.
  showInLog(s, pr, cx) {
    const d = s.diffs.get(pr.number) ?? {}, oid = [d.headOid, d.at].find((o) => FULL_ID.test(o ?? "")) ?? pr.headRefOid;
    const refs = s.here?.refs ?? [], ref = logRef({ ...pr, headRefOid: oid }, refs);
    d.logNote = ref ? null : NOT_HERE;
    if (!ref) return;
    if (refs.some((r) => r.ref === ref && r.oid === oid)) return void this.openLog(s, { ref, oid }, cx);
    if (!FULL_ID.test(oid ?? "")) return void (d.logNote = BEHIND);
    cx.spawn(async (cx) => {
      const out = await git(s.id, ["for-each-ref", `--contains=${oid}`, "--format=%(refname)", "--end-of-options", ...branchesHere(pr, refs).map((r) => r.ref)]).catch(() => "");
      const held = logRef(pr, out.split("\n").filter(Boolean).map((name) => ({ ref: name })));
      if (!held) d.logNote = BEHIND;
      else if (this.cur === s && s.entry === pr.number && this.tab === "prs") this.openLog(s, { ref: held, oid }, cx); // still on this PR
      cx.notify();
    });
  },

  // A PR's checks and conflicts, for the head its diff shows (health.js): a 12 px icon of its own for each, then its words,
  // or under TIGHT (compact) the icon alone, its words in its tooltip. The words shrink before the row would run over.
  health(t, d, pr, compact) {
    return healthItems(d.health, d.at, writtenOut(pr.baseRefName)).map((h) => h_flex().id(h.id).min_w(0).gap(4).items_center().text_size(12).text_color(t.muted)
      .when(compact, (el) => el.flex_none().tooltip(h.words))
      .child(icon(h.icon).size(12).flex_none().text_color(t[h.tone]))
      .when(!compact, (el) => el.child(div().min_w(0).truncate().child(h.words))));
  },

  // How many of the PR's own files that can be ticked are ticked (viewed.js), or null: none yet, or not a PR's own changes.
  viewedOf(s, d) { const key = this.viewedKeyOf(s, d); return key && viewedCount(this.viewedAll(), key, d.files); },

  // "1 of 3 files viewed", or compact (under TIGHT + TALLY_WORDS of room) a tick and "1/3", the words in its tooltip.
  viewedTally(t, n, compact) {
    const words = `${n.viewed} of ${n.of} file${n.of === 1 ? "" : "s"} viewed`;
    return h_flex().id("files-viewed").h(28).px(8).gap(4).flex_none().items_center().text_size(12).text_color(t.muted)
      .when(compact, (el) => el.tooltip(words))
      .child(icon("check").size(14).text_color(n.viewed === n.of ? t.done : t.dim))
      .child(compact ? `${n.viewed}/${n.of}` : words);
  },

  // The header's Conversation and Commits buttons: each swaps the changes for its list, and back.
  paneToggle(t, d, pane, compact) {
    const talk = pane === "talk", n = talk ? d.talk.length - 1 : d.commits.length, on = d.pane === pane;
    const word = `${n} ${talk ? "comment" : "commit"}${n === 1 ? "" : "s"}`;
    const tip = on ? "Back to the changes" : talk ? "The conversation: the description, comments on the PR and reviews" : "Commit history: review one commit at a time";
    return h_flex().id(`${pane}-toggle`).h(28).px(8).gap(5).flex_none().items_center().rounded(6).cursor_pointer().text_size(12)
      .when(on, (x) => x.bg(t.selected)).text_color(on || (!talk && d.commit) ? t.foreground : t.muted)
      .hover((x) => x.bg(t.hover).text_color(t.foreground))
      .tooltip(compact ? `${word}: ${tip[0].toLowerCase()}${tip.slice(1)}` : tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        d.pane = on ? null : pane;
        if (!on && talk) this.talkScroll.scroll_to_item(d.talk.length - 1);
        else if (!on) this.commitScroll.scroll_to_item(0); // opened, it starts at the top
        cx.notify();
      })
      .child(icon(talk ? "message" : "git-commit").size(14)).child(compact ? String(n) : word);
  },

  paneView(t, s, d) { return d.pane === "talk" ? this.talkView(t, s, d) : this.commitList(t, s, d); },

  // The commits, oldest first, under "All changes"; one opens its own diff.
  commitList(t, s, d) {
    const cs = d.commits, w = String(cs.length).length;
    const row = (id, on, n, sha, title, meta, oid) => h_flex().id(id).h(40).flex_none().px(16).gap(12).items_center().cursor_pointer().border_b(1).border_color(t.border)
      .when(on, (x) => x.bg(t.selected)).when(!on, (x) => x.hover((h) => h.bg(t.hover)))
      .on_click((_e, cx) => { this.pickCommit(s, d, oid, cx); cx.notify(); })
      .child(div().w(8 + w * 8).flex_none().text_size(11).text_color(t.dim).child(n))
      .child(div().w(64).flex_none().text_size(11).text_color(on ? t.accent : t.dim).child(sha))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).when(on, (x) => x.font_medium()).child(title))
      .child(div().flex_none().text_size(12).text_color(t.muted).child(meta));
    return v_flex().id("commits").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.commitScroll)
      .child(row("commit-all", !d.commit, "", "", "All changes", `${cs.length} commit${cs.length === 1 ? "" : "s"}, with comments`, null))
      .children(cs.map((c, i) => row(`commit-${c.oid}`, d.commit === c.oid, String(i + 1), c.oid.slice(0, 7), shown(c.headline), `${shown(c.author)} · ${ago(c.at)}`, c.oid)));
  },

  // Over a commit's diff: which one, the previous and next, and the way back to all changes.
  commitBar(t, s, d) {
    const cs = d.commits, i = cs.findIndex((c) => c.oid === d.commit), step = (by) => (cx) => this.pickCommit(s, d, cs[i + by].oid, cx);
    return h_flex().h(36).flex_none().pl(16).pr(8).gap(8).items_center().bg(t.surface).border_b(1).border_color(t.border).text_size(12)
      .child(icon("git-commit").size(14).flex_none().text_color(t.accent))
      .child(div().flex_none().text_color(t.muted).child(`Commit ${i + 1} of ${cs.length}`))
      .child(div().flex_none().text_size(11).text_color(t.accent).child(d.commit.slice(0, 7)))
      .child(div().flex_1().min_w(0).truncate().text_color(d.commitError ? t.blocked : t.foreground)
        .child(d.commitError ? `Couldn't load it: ${d.commitError}` : d.commitLoading ? "Loading…" : shown(cs[i]?.headline)))
      .when(i > 0, (el) => el.child(this.iconBtn("commit-prev", "chevron-left", "Previous commit  [", step(-1))))
      .when(i >= 0 && i < cs.length - 1, (el) => el.child(this.iconBtn("commit-next", "chevron-right", "Next commit  ]", step(1))))
      .child(h_flex().id("commit-all").h(26).px(8).items_center().rounded(6).cursor_pointer().text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
        .tooltip("The whole PR, with its comments").on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { this.pickCommit(s, d, null, cx); cx.notify(); }).child("All changes"));
  },

  // Drill-down level 2: the entry's title and meta, then its file tree; a file opens its diff there.
  detail(t, s) {
    const { d, local, pr, files, title, sub, quiet } = this.entryInfo(s), seen = this.viewedOf(s, d);
    return v_flex().flex_1().min_w(0).h_full()
      .child(v_flex().flex_none().px(16).py(12).gap(8).border_b(1).border_color(t.border)
        .when(local, (el) => el.child(h_flex().flex_wrap().gap(6).items_center()
          .child(this.sideChip(t, s, "head"))
          .child(h_flex().id("swap-sides").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_size(13)
            .text_color(t.dim).hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip("Swap: show what the other branch adds")
            .on_mouse_down("left", field).on_click((_e, cx) => { this.swapSides(s, cx); cx.notify(); }).child("⇄"))
          .child(this.sideChip(t, s, "base"))))
        .when(!local, (el) => el.child(div().text_size(15).font_semibold().child(title)))
        .child(h_flex().flex_wrap().gap(8).items_center()
          .when(Boolean(pr), (el) => el.child(this.stateChip(t, pr)).children(this.health(t, d, pr, false)))
          .when(!local, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child(`#${s.entry}`)))
          .when(Boolean(pr), (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child(`${shown(pr.author?.login)} · ${ago(pr.updatedAt)}`)))
          .when(Boolean(pr), (el) => el.child(h_flex().id("pr-compare").h(22).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer().text_size(12)
            .text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
            .tooltip(`Open ${shown(pr.headRefName)} against ${shown(pr.baseRefName)} in Compare branches`)
            .on_click((_e, cx) => this.comparePR(s, pr, cx))
            .child(icon("git-compare").size(13)).child("Compare")))
          .when(Boolean(pr) && this.logShows(s, pr), (el) => el.child(this.logBtn(t, s, pr, true)))
          .when(files.length > 0, (el) => el.child(this.counts(t, files.reduce((a, f) => a + f.additions, 0), files.reduce((a, f) => a + f.deletions, 0))))
          .when(Boolean(seen), (el) => el.child(this.viewedTally(t, seen, false)))
          .when(Boolean(d.talk), (el) => el.child(this.paneToggle(t, d, "talk")))
          .when(d.commits?.length > 0, (el) => el.child(this.paneToggle(t, d, "commits"))))
        .child(div().text_size(11).text_color(t.dim).child(sub)))
      .when(local && Boolean(this.basePick), (el) => el.child(div().mx(12).mt(8).w_full().max_w(480).flex_none().rounded(8).overflow_hidden()
        .border_1().border_color(t.border).shadow_lg().child(this.basePicker(t, s))))
      .when(Boolean(pr) && Boolean(d.logNote), (el) => el.child(div().id("pr-log-note").px(16).py(8).text_size(12).text_color(t.muted)
        .border_b(1).border_color(t.border).child(d.logNote)))
      .when(Boolean(d.commit), (el) => el.child(this.commitBar(t, s, d)))
      .when(Boolean(d.threadsError), (el) => el.child(this.threadsBanner(t, d)))
      .when(Boolean(d.pane), (el) => el.child(this.paneView(t, s, d)))
      .when(!d.pane && Boolean(quiet), (el) => el.child(this.quiet(t, quiet)))
      .when(!d.pane && !quiet, (el) => el.child(div().px(16).pt(10).text_size(11).text_color(t.dim).child(`${files.length} file${files.length === 1 ? "" : "s"} changed`))
        .child(this.treeColumn(t, s, d, true)));
  },
};
