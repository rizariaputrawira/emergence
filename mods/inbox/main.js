// The sidebar's inbox, after T3 Code: a card for every agent waiting on you (blocked, finished, or idle
// for its next prompt); working ones are "Working N", the sidebar's last row (drawn by mods/ports). Settle (Herdr's
// tab.settle) puts a card on the shelf below; Herdr brings it back when its agent needs you again.
// Also sizes Spaces above to its rows. Marks stay still: an endless spin redraws the window every frame.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Scrollbar } from "gpui-base";
import { columnHeight, splitColumn, foldsShown, heightWaits, foldedPx, dragsOf, resizeTo, nextTurn, askedIn, endTurn, LANDS_MS, inboxHeight, SPACES_FOLDED, HEADER_H, ROW_H, EMPTY_H, LIST_PAD, CARD_GAP, FOOT_H, SHELF_MAX, SHELF_PAD, pastInbox } from "./lib.js";
import { taskOf } from "./task.js"; // shared/task.js
import { agents, terminals, panes, spaces, machines, keys, run, theme, setAgentOrder, layout, shared, setShared, nextCommand, focused, notify, window } from "herdr";
import { glyphs } from "./glyphs.js";
import { holder, listKey, sidebarHidden } from "./keyboard.js";
import { isFolded, withFold } from "./fold.js";
import { foldTitle } from "./fold-title.js";
import { subAgents, needYou, waiting, agentOrder } from "./waiting.js";
import { zoom } from "./window-fit.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Back to the pane the keyboard came from (as spaces-plus: pane.go doesn't release a keyboard this mod took).
function back() {
  const f = focused();
  if (f) run("pane.focus", f.pane ? { pane: f.pane } : { terminal: f.terminal });
}

function ago(ms) {
  const m = Math.floor(ms / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

const isOff = () => Boolean(shared("sidebar.off")?.inbox); // Emergence settings
const PORTS_FALLBACK = 32; // Ports' empty height (Working alone) until it says what it needs
const MISMATCH_MS = 300; // a section still not drawn at its size this long after: the column can't hold it (fitSpaces)

const tried = (id) => { if (id && !shared(`welcome.tried.${id}`)) setShared(`welcome.tried.${id}`, true); }; // a welcome card's tick (mods/emergence-welcome)
export default class Inbox extends View {
  init(_props, cx) {
    this.shelf = true; // the Settled shelf is open
    cx.timer.every(30000, (cx) => { if (!sidebarHidden() && !isOff() && !isFolded(shared("sidebar.folds"), "inbox")) cx.notify(); }); // the ages
    // The keyboard (mod.json focusable), as in spaces-plus.
    this.fh = cx.focus_handle();
    this.kb = holder({ id: "inbox", panel: false, focus: () => this.takeKeys(), held: () => this.fh.is_focused() }); // dialogs give the keyboard back (shared/keyboard.js)
    this.cur = null; // the cursor's agent address
    this.list = ScrollHandle.new();
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus" || c === "next") tried("inbox");
        if (c === "focus") isOff() ? run(pastInbox(shared("sidebar.keys"))) : this.takeKeys();
        else if (c === "next") this.cards?.length ? this.go(this.cards[0]) : notify({ title: "No agent needs you" }); // ⌘⇧I with the inbox off
        else if (c === "back") back(); // ctrl-l (keys.json mod:inbox: a binding beats on_key_down)
        cx.notify();
      }
    });
    cx.timer.every(250, (cx) => { if (this.fh.is_focused() !== this.ringed && !sidebarHidden()) cx.notify(); }); // no blur event
  }

  // Folded to its heading: saved (shared sidebar.folds, written by each section's heading), and not switched off.
  sectionFolded() { return !isOff() && isFolded(shared("sidebar.folds"), "inbox"); }

  // Its heading was clicked. Folding gives back a keyboard that was here.
  toggleSection() {
    const fold = !this.sectionFolded();
    setShared("sidebar.folds", withFold(shared("sidebar.folds"), "inbox", fold));
    if (fold && this.fh.is_focused()) back();
  }

  // Every way we take the keyboard here: folded, it opens first.
  takeKeys() {
    if (this.sectionFolded()) setShared("sidebar.folds", withFold(shared("sidebar.folds"), "inbox", false));
    this.fh.focus();
  }

  key(k, cx) {
    k = listKey(k); // h/j/k/l beside the arrows
    if (k === "ctrl-k") return run("spaces-plus.focus");
    if (k === "ctrl-l" || k === "escape") return back();
    if (["up", "down", "enter"].includes(k) && this.sectionFolded()) return this.takeKeys(); // the keys below: folded, with the keyboard still here, they only open it
    const i = this.cards.findIndex((a) => a.address === this.cur);
    if (k === "up" || k === "down") {
      const j = Math.max(0, Math.min(this.cards.length - 1, i + (k === "up" ? -1 : 1)));
      this.cur = this.cards[j]?.address ?? null;
      if (this.cur) this.list.scroll_to_item(j);
    } else if (k === "enter" && i >= 0) this.go(this.cards[i]);
    cx.notify();
  }

  // The Agents graph rings where this cursor is (agent-graph lib's ringed): shared only while this list has the
  // keyboard, and only when it changes (setShared writes to disk and redraws every mod).
  shareCursor(key, value) {
    const k = JSON.stringify(value);
    if (k === this.cursorShared) return;
    this.cursorShared = k;
    setShared(key, value && { ...value, at: Date.now() });
  }

  // To an agent: its tab (pane.focus releases our keyboard), or a sub-agent's terminal peeked over the tab (it has none).
  go(a) {
    if (a.sub) run("terminal.peek", { terminal: a.address });
    else { run("agent.focus", { terminal: a.address }); run("pane.focus", { terminal: a.address }); }
  }

  // The column is shared by Spaces, this inbox, Side chats and Ports (lib.js splitColumn): Side chats exactly what its
  // rows need (side-chats.want); Spaces the height its rows ask for (spaces.want) while the inbox's content still fits;
  // Ports what its rows need (ports.want) plus the slack under the inbox's cards, so Working stays last.
  // A folded section is asked for its want (the inbox's need) or its layout node's min, if that's more. A folded Ports
  // also fills spare room, and a folded inbox gets what's left.
  fitSpaces(cx, need) {
    const ms = machines().length, sp = find(layout(), "spaces"), po = find(layout(), "ports"), sc = find(layout(), "side-chats");
    if (!sp || sp.hidden) return;
    const spacesWant = shared("spaces.want") ?? 45 + (Math.max(spaces().length, 1) + (ms > 1 ? ms : 0)) * 28;
    const portsWant = po ? shared("ports.want") ?? PORTS_FALLBACK : 0, sideAsks = sc ? shared("side-chats.want") ?? 0 : 0;
    const inboxOff = isOff(), folds = foldsShown(shared("sidebar.folds"), { portsWant, sideWant: sideAsks, inboxOff });
    const portsMin = folds.ports ? foldedPx(po, portsWant) : portsWant, sideWant = folds["side-chats"] ? foldedPx(sc, sideAsks) : sideAsks;
    // What they share: this block's height plus Spaces', Side chats' and Ports' as drawn (lib columnHeight); none while one
    // of them hasn't drawn its new size yet: the next pass fits. The same mismatch MISMATCH_MS on isn't on its way (the
    // column can't hold what was asked): it's taken as drawn. A look is booked then, as nothing else may redraw.
    // A section the person dragged keeps that size (shared sidebar.sized; lib dragsOf tells a drag from our own resize),
    // but not in a turn (lib nextTurn), nor one whose dragged size waits (lib heightWaits): those are put back.
    const sections = [[sp, "spaces"], [sc, "side-chats"], [po, "ports"]].filter(([n]) => n && !n.hidden);
    let sized = shared("sidebar.sized") ?? {};
    const now = Date.now();
    this.turn = nextTurn(this.turn, folds, now);
    const d = dragsOf(this.sent ?? {}, Object.fromEntries(sections.map(([n, id]) => [id, n.size?.px ?? 0])));
    this.sent = d.sent; // kept while the sidebar is hidden: nothing is drawn or sized then, and this copy comes back
    const drags = Object.entries(d.drags).filter(([id]) => this.turn.at === null && !heightWaits(id, folds, inboxOff));
    if (drags.length) setShared("sidebar.sized", (sized = { ...sized, ...Object.fromEntries(drags) })); // used below as is: shared() may lag
    const block = (n, key) => ({ px: n.size?.px ?? 0, shown: shared(key) ?? undefined });
    const blocks = [[sp, "spaces.h"], [sc, "side-chats.h"], [po, "ports.h"]].filter(([n]) => n && !n.hidden).map(([n, k]) => block(n, k));
    const sig = JSON.stringify(blocks);
    if (this.mismatch?.sig !== sig) this.mismatch = null;
    const H = columnHeight(this.ownH, blocks, Boolean(this.mismatch) && Date.now() - this.mismatch.at >= MISMATCH_MS);
    if (H === null) {
      if (!this.mismatch) { this.mismatch = { sig, at: Date.now() }; cx.timer.after(MISMATCH_MS + 50, (cx) => cx.notify()); }
      return;
    }
    this.mismatch = null;
    const { spaces: px, side, ports } = splitColumn({ H, spacesWant, need, portsMin, sideWant, sized, inboxOff, folds,
      spacesFolded: foldedPx(sp, SPACES_FOLDED), inboxFolded: foldedPx(find(layout(), "inbox"), HEADER_H) });
    // Against the layout's own sizes, not the last ones sent: a size changed elsewhere is put back (a drag, saved above,
    // as itself), unless only a pixel off (lib resizeTo). Each send is noted for dragsOf. A folded section asks once: the
    // same ask as at the last fit, with nothing it depends on changed, is on its way or was refused (a min that layout()
    // doesn't show), and asking on every draw could redraw forever. One that landed (applied) asks again: it has moved.
    const tried = {};
    const resize = (n, id, to) => {
      const exact = folds[id] && !(id === "ports" && to > portsMin); // above portsMin, Ports fills measured spare room
      if (!n || (exact ? to === n.size?.px : resizeTo(to, n.size?.px) === null)) return;
      if (folds[id]) {
        tried[id] = JSON.stringify([to, n.size?.px, n.min, H]);
        if (tried[id] === this.tried?.[id] && !this.sent[id]?.applied) return;
      }
      run("layout.resize", { id, px: to });
      this.turn = askedIn(this.turn, id, to, now);
      const was = this.sent?.[id];
      this.sent = { ...this.sent, [id]: { px: to, prev: was && !was.applied ? was.px : undefined, from: n.size?.px ?? 0, applied: false } };
    };
    resize(sp, "spaces", px);
    resize(po, "ports", ports);
    resize(sc, "side-chats", side);
    this.tried = tried;
    this.turn = endTurn(this.turn, now);
    // Nothing else may draw as a turn runs out, so a look is booked to end it, one at a time (a mismatch above books its own).
    if (this.turn.at !== null && !this.booked) {
      this.booked = true;
      cx.timer.after(this.turn.at + LANDS_MS + 50 - now, (cx) => { this.booked = false; cx.notify(); });
    }
  }

  // This block's own height, measured after every layout pass (fitSpaces adds Spaces' and Ports').
  measured(el) {
    return el.on_size_change((size, cx) => {
      const h = Math.round(size.height / zoom());
      if (h !== this.ownH) { this.ownH = h; cx.notify(); }
    });
  }

  // The program's mark (programs.json): its glyph on its own colored tile where it has one, else its icon.
  mark(t, p, size) {
    if (!p?.icon) return div().size(size).flex_none().rounded(5).border(1).border_color(t.border);
    if (p.tint && p.tile) return h_flex().size(size).flex_none().rounded(5).bg(p.tile).items_center().justify_center()
      .child(svg(p.icon).size(Math.round(size * 0.66)).text_color(p.color ?? t.foreground));
    return p.tint ? svg(p.icon).size(size).flex_none().text_color(t.foreground) : image(p.icon).w(size).h(size).flex_none().rounded(5);
  }

  // A two-line row: the program's mark, its branch (else its folder) and Needs you or its age (Settle on
  // hover); under it the task.
  card(t, a, tab, pane, now) {
    const over = this.hovered === a.address;
    const settle = div().id(`settle-${a.address}`).h(18).px(6).gap(4).flex().flex_none().items_center().rounded(5)
      .border(1).border_color(t.border).text_size(11).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Put it away until its agent needs you again")
      .on_click((_e, cx) => { cx.stop_propagation(); run("tab.settle", { id: a.tab }); this.hovered = null; cx.notify(); })
      .child(svg("mods/workspace-chrome/check.svg").size(11)).child("Settle");
    return v_flex().id(`card-${a.address}`).px(10).py(7).gap(2).flex_none().rounded(8).cursor_pointer()
      .when(a.focused, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .when(this.ringed && this.cur === a.address, (el) => el.border_1().border_color(t.accent))
      .on_hover((on, cx) => { if (on) this.hovered = a.address; else if (this.hovered === a.address) this.hovered = null; cx.notify(); })
      .on_click(() => this.go(a))
      .child(h_flex().h(18).gap(6).items_center()
        .child(this.mark(t, a.program, 14))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(pane?.branch || pane?.cwd?.split("/").filter(Boolean).pop() || a.space_name))
        .child(a.status === "blocked"
          ? div().flex_none().text_size(11).font_medium().text_color(t.blocked).child("Needs you")
          : over ? settle : div().flex_none().text_size(11).text_color(t.dim).child(tab?.changed_at ? ago(now - tab.changed_at) : "")))
      .child(div().pl(20).truncate().text_size(12).text_color(t.muted).child(taskOf(a, tab, shared("tabs.auto"))));
  }

  // A quiet row at the foot: the Settled shelf's header.
  foot(t, id, icon, label, n, onClick, open) {
    return h_flex().id(id).h(FOOT_H).px(16).gap(8).flex_none().items_center().text_size(12).text_color(t.muted).cursor_pointer()
      .hover((s) => s.text_color(t.foreground)).on_click(onClick)
      .child(icon).child(label).child(div().text_size(11).text_color(t.dim).child(String(n))).child(div().flex_1())
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).text_color(t.dim));
  }

  render(cx) {
    const t = theme();
    const now = Date.now();
    const tabs = new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
    const parent = new Map(terminals().map((x) => [x.address, x.parent]));
    const pane = new Map(panes().map((p) => [p.pane, p]));
    const tabbed = agents(), all = [...tabbed, ...subAgents(terminals(), new Set(tabbed.map((a) => a.address)))]; // + sub-agents (no tab)
    const cards = waiting(all, tabs, parent); // blocked anywhere, else done or idle in an unsettled tab (shared/waiting.js)
    // The cursor stays on its agent; when that card goes (answered, settled) it takes the card now in its place.
    let i = cards.findIndex((a) => a.address === this.cur);
    if (i < 0) i = Math.min(this.curI ?? 0, cards.length - 1);
    this.cards = cards;
    this.cur = cards[i]?.address ?? null;
    this.curI = Math.max(i, 0);
    this.kb.tick(cx);
    this.ringed = this.fh.is_focused();
    this.shareCursor("inbox.cursor", this.ringed && this.cur ? { kind: "agent", id: this.cur } : null);
    if (!cards.some((a) => a.address === this.hovered)) this.hovered = null; // gone without a hover-out
    setAgentOrder(agentOrder(cards, all)); // ⌘] / ⌘[ walk the inbox first
    const settled = [...tabs.values()].filter((tab) => tab.settled).sort((x, y) => (y.settled_at ?? 0) - (x.settled_at ?? 0));
    const lead = (tab) => all.find((a) => a.tab === tab.id && !parent.get(a.address));
    const root = v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .track_focus(this.fh).on_key_down((e, cx) => this.key(e.keystroke, cx));

    if (isOff()) { // switched off (Emergence settings): draws nothing, but still sizes the column and orders the agents
      if (this.ringed) back();
      this.fitSpaces(cx, 0);
      return this.measured(root.id("inbox-off"));
    }
    const folded = this.sectionFolded();
    // Header, the list's content (cards are alike: one is measured), the feet and the open shelf.
    this.fitSpaces(cx, folded ? HEADER_H : inboxHeight({ cards: cards.length, cardH: this.cardH, settled: settled.length, shelf: this.shelf }));
    const bound = keys().find((k) => k.action === "tabs-plus.attention")?.keys, needs = needYou(tabbed, terminals());
    // Header and inset line up with Herdr's Spaces list above (16px, 11.5px label).
    const section = this.measured(root.id("inbox")) // the id: on_size_change needs one
      .child(h_flex().h(HEADER_H).pt(10).pl(16).pr(12).gap(6).flex_none().items_center().text_size(12).text_color(t.dim)
        .child(foldTitle(t, { id: "inbox-fold", label: "Inbox", count: cards.length, medium: true, folded, toggle: () => this.toggleSection() }))
        .child(div().flex_1())
        .when(needs > 0, (el) => el.child(div().flex_none().font_medium().text_color(t.blocked).child(`${needs} need${needs === 1 ? "s" : ""} you`)))
        .when(this.ringed && !folded && cards.length > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child("↵ go to")))
        .when(Boolean(bound) && (folded || !this.ringed), (el) => el.child(div().id("inbox-key").h(18).flex().items_center()
          .text_size(11).tooltip("Next agent that needs you")
          .child(glyphs(bound, window()?.platform)))));
    if (folded) return section;
    return section
      .child(div().relative().flex_1().min_h(0).child(v_flex().id("inbox-list").size_full().px(6).pb(LIST_PAD).gap(CARD_GAP).overflow_y_scroll().track_scroll(this.list)
        .when(cards.length === 0, (el) => el.child(h_flex().h(EMPTY_H).flex_none().px(10).gap(8).items_center().text_size(12).text_color(t.dim)
          .child(svg("mods/workspace-chrome/circle-check.svg").size(14).flex_none()).child("All caught up")))
        .children(cards.map((a, n) => this.card(t, a, tabs.get(a.tab), pane.get(a.pane), now)
          .when(n === 0, (el) => el.on_size_change((size, cx) => { const h = Math.round(size.height / zoom()); if (h !== this.cardH) { this.cardH = h; cx.notify(); } })))))
        .child(div().absolute().top(0).bottom(0).right(0).w(5).overflow_hidden().child(Scrollbar.vertical("inbox-list").absolute().inset_0()))) // thin, as Spaces'
      .when(settled.length > 0, (el) => el
        .child(this.foot(t, "inbox-settled", svg("mods/workspace-chrome/archive.svg").size(12), "Settled", settled.length,
          (_e, cx) => { this.shelf = !this.shelf; cx.notify(); }, this.shelf))
        .when(this.shelf, (el) => el.child(v_flex().id("inbox-shelf").flex_none().max_h(SHELF_MAX).px(6).pb(SHELF_PAD).overflow_y_scrollbar()
          .children(settled.map((tab) => {
            const a = lead(tab);
            return h_flex().id(`shelf-${tab.id}`).h(ROW_H).px(10).gap(8).flex_none().items_center().rounded(8).cursor_pointer()
              .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Bring it back").on_click(() => run("tab.select", { id: tab.id }))
              .child(this.mark(t, a?.program, 14))
              .child(div().flex_1().min_w(0).truncate().child(taskOf(a, tab, shared("tabs.auto")) || tab.name))
              .child(div().flex_none().text_size(11).text_color(t.dim).child(tab.settled_at ? ago(now - tab.settled_at) : ""));
          })))));
  }
}
