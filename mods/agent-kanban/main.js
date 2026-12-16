// Emergence-native Kanban drawer: live Herdr agents grouped by status.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  agents,
  spaces,
  panes,
  terminals,
  focused,
  layout,
  theme,
  settings,
  props,
  shared,
  setShared,
  run,
  openOverlay,
  nextCommand,
} from "herdr";
import { holder } from "./keyboard.js";
import {
  COLUMNS,
  liveSubAgentCounts,
  cardMeta,
  filterCards,
  groupColumns,
  formatAge,
  tint,
  boardMetrics,
} from "./lib.js";

const KEY_HIDDEN = "agent-kanban.hidden";
const KEY_SCOPE = "agent-kanban.scope";
const KEY_CARDS = "agent-kanban.cards";

const ICON = (name) => `mods/agent-kanban/${name}.svg`;

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

const stop = (_e, cx) => cx.stop_propagation();

export default class AgentKanban extends View {
  init(_props, cx) {
    this.isPanel = Boolean(props()?.panel);
    this.focusHandle = cx.focus_handle();
    this.boardWidth = 0;
    this.queryText = "";
    this.searchBox = InputState.new({ placeholder: "Filter agents…" });
    this.searchBox.on("change", (_e, cx2) => {
      this.queryText = this.searchBox.value();
      cx2.notify();
    });
    this.kb = holder(
      {
        id: "kanban",
        panel: this.isPanel,
        handle: this.focusHandle,
        shown: () => this.panelShowing(),
      },
      cx
    );
    cx.spawn(async (cx2) => {
      for (;;) {
        const cmd = await nextCommand();
        this.kb.command(cmd);
        cx2.notify();
      }
    });
  }

  panelShowing() {
    if (!this.isPanel) return true;
    const panel = findNode(layout(), "panel");
    return Boolean(panel && !panel.hidden && findNode(panel, "panel-body")?.active === "kanban");
  }

  hiddenIds() {
    const raw = shared(KEY_HIDDEN);
    return Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : [];
  }

  toggleColumn(id) {
    const hidden = new Set(this.hiddenIds());
    if (hidden.has(id)) hidden.delete(id);
    else hidden.add(id);
    setShared(KEY_HIDDEN, [...hidden]);
  }

  scopeValue() {
    return shared(KEY_SCOPE) === "space" ? "space" : "all";
  }

  cardsMode() {
    return shared(KEY_CARDS) === "summary" ? "summary" : "full";
  }

  focusAgent(card) {
    if (this.isPanel) {
      setShared("panel.carry", { id: "kanban", at: Date.now() });
      run("tabs-plus.restore");
    }
    run("agent.focus", { terminal: card.address });
    run("pane.focus", { terminal: card.address });
  }

  statusColor(t, status) {
    if (status === "waiting") return t.ansi5 || t.accent;
    return t[status] ?? t.idle;
  }

  iconBtn(t, id, iconName, tip, active, onClick) {
    return h_flex()
      .id(id)
      .size(26)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .when(active, (el) => el.bg(tint(t.accent, "26")))
      .text_color(active ? t.accent : t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .role("button")
      .accessibility_label(tip)
      .tooltip(tip)
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .child(svg(ICON(iconName)).size(14));
  }

  renderHeader(t, total, blockedCount) {
    const scope = this.scopeValue();
    const summary = this.cardsMode() === "summary";
    const narrow = (this.boardWidth || 860) < 480;

    return h_flex()
      .id("ak-header")
      .min_h(42)
      .flex_none()
      .pl(narrow ? 10 : 14)
      .pr(8)
      .py(narrow ? 4 : 0)
      .gap(narrow ? 6 : 8)
      .when(narrow, (el) => el.flex_wrap())
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(svg(ICON("kanban")).size(15).flex_none().text_color(t.accent))
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Kanban"))
      .child(
        div()
          .h(18)
          .px(6)
          .flex_none()
          .rounded(9)
          .flex()
          .items_center()
          .text_size(11)
          .font_semibold()
          .bg(t.surface)
          .text_color(t.muted)
          .child(String(total))
      )
      .when(blockedCount > 0, (el) =>
        el.child(
          div()
            .h(18)
            .px(6)
            .flex_none()
            .rounded(9)
            .flex()
            .items_center()
            .text_size(11)
            .font_semibold()
            .bg(tint(t.blocked, "26"))
            .text_color(t.blocked)
            .child(`${blockedCount} needs you`)
        )
      )
      .child(div().flex_1().min_w(0))
      .child(
        h_flex()
          .w(narrow ? 116 : 168)
          .h(26)
          .px(7)
          .gap(5)
          .flex_none()
          .items_center()
          .rounded(6)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .child(svg(ICON("search")).size(12).flex_none().text_color(t.dim))
          .child(
            Input.new(this.searchBox)
              .flex_1()
              .min_w(0)
              .text_size(12)
              .text_color(t.foreground)
          )
          .when(Boolean(this.queryText), (el) =>
            el.child(
              div()
                .id("ak-search-clear")
                .size(16)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(4)
                .cursor_pointer()
                .text_color(t.dim)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.searchBox.set_value("");
                  this.queryText = "";
                  cx.notify();
                })
                .child(svg(ICON("x")).size(11))
            )
          )
      )
      .child(
        h_flex()
          .id("ak-scope")
          .h(26)
          .px(8)
          .gap(5)
          .flex_none()
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .text_size(11.5)
          .font_medium()
          .bg(scope === "space" ? tint(t.accent, "26") : t.surface)
          .text_color(scope === "space" ? t.accent : t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip(scope === "space" ? "Showing active space only (click for all)" : "Showing all spaces (click for active space)")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            cx.stop_propagation();
            setShared(KEY_SCOPE, scope === "space" ? "all" : "space");
          })
          .child(svg(ICON("filter")).size(12).flex_none())
          .child(scope === "space" ? "Space" : "All")
      )
      .child(
        this.iconBtn(
          t,
          "ak-cards-mode",
          "rows-2",
          summary ? "Summary cards (click for full cards)" : "Full cards (click for summary cards)",
          summary,
          () => setShared(KEY_CARDS, summary ? "full" : "summary")
        )
      )
      .child(
        this.iconBtn(t, "ak-new-agent", "plus", "New agent", false, () =>
          openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })
        )
      );
  }

  renderColumnChips(t, cards, hiddenIds) {
    const hidden = new Set(hiddenIds);
    const counts = new Map();
    for (const c of cards) counts.set(c.status, (counts.get(c.status) ?? 0) + 1);

    return h_flex()
      .id("ak-col-bar")
      .h(34)
      .flex_none()
      .px(12)
      .gap(6)
      .items_center()
      .overflow_x_scrollbar()
      .border_b(1)
      .border_color(t.border)
      .children(
        COLUMNS.map((col) => {
          const on = !hidden.has(col.id);
          const color = this.statusColor(t, col.id);
          const n = counts.get(col.id) ?? 0;
          return h_flex()
            .id(`ak-chip-${col.id}`)
            .h(22)
            .px(8)
            .gap(5)
            .flex_none()
            .items_center()
            .rounded(6)
            .cursor_pointer()
            .border_1()
            .border_color(on ? tint(color, "55") : t.border)
            .when(on, (el) => el.bg(tint(color, "1a")))
            .text_color(on ? t.foreground : t.dim)
            .hover((s) => s.bg(t.hover))
            .tooltip(on ? `Hide ${col.label} column` : `Show ${col.label} column`)
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => {
              cx.stop_propagation();
              if ((this.boardWidth || 860) < 560) {
                this.activeCol = col.id;
                cx.notify();
              } else {
                this.toggleColumn(col.id);
              }
            })
            .child(svg(ICON(col.icon)).size(12).flex_none().text_color(on ? color : t.dim))
            .child(div().text_size(11.5).font_medium().child(col.label))
            .child(
              div()
                .text_size(11)
                .font_semibold()
                .text_color(on ? color : t.dim)
                .child(String(n))
            );
        })
      );
  }

  renderCard(card, t, compact, summary) {
    const color = this.statusColor(t, card.status);
    const active = card.focused || focused()?.agent === card.address;
    const selected = this.selCard === card.address;
    const hot = card.status === "blocked";
    const age = formatAge(card.since);
    const progIcon = card.program?.icon;

    const glyph = progIcon
      ? div()
          .size(compact ? 22 : 24)
          .rounded(6)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .bg(t.surface)
          .child(card.program?.tint ? svg(progIcon).size(13).text_color(color) : image(progIcon).size(13))
      : div()
          .size(8)
          .rounded(4)
          .flex_none()
          .bg(color);

    const pinBtn = h_flex()
      .id(`ak-pin-${card.address}`)
      .size(20)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .cursor_pointer()
      .text_color(card.pinned ? t.accent : t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(card.pinned ? "Unpin agent" : "Pin agent")
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run("terminal.pin", { terminal: card.address, pinned: !card.pinned });
      })
      .child(svg(ICON("pin")).size(11));

    if (summary) {
      return v_flex()
        .id(`ak-card-${card.address}`)
        .w_full()
        .flex_none()
        .p(8)
        .gap(5)
        .rounded(9)
        .cursor_pointer()
        .bg(active || selected ? t.selected : t.raised)
        .border_1()
        .border_color(active || selected ? t.accent : hot ? tint(color, "99") : t.border)
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.focusAgent(card))
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .child(div().size(7).rounded(4).flex_none().bg(color))
            .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(card.spaceName || card.programName))
            .when(Boolean(age), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(age)))
            .child(pinBtn)
        )
        .when(Boolean(card.title) && card.title !== card.programName, (el) =>
          el.child(div().truncate().text_size(11.5).text_color(t.muted).child(card.title))
        );
    }

    return v_flex()
      .id(`ak-card-${card.address}`)
      .w_full()
      .flex_none()
      .p(compact ? 9 : 11)
      .gap(compact ? 6 : 8)
      .rounded(10)
      .cursor_pointer()
      .bg(active ? t.raised : t.surface)
      .border_1()
      .border_color(active ? t.accent : hot ? tint(color, "99") : t.border)
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.focusAgent(card))
      .when(card.status === "working", (el) =>
        el.child(div().h(2).w_full().rounded(1).bg(color).loop("opacity", { from: 0.25, to: 1, period: 1400 }))
      )
      .child(
        h_flex()
          .gap(7)
          .items_center()
          .child(glyph)
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .child(div().truncate().text_size(compact ? 12.5 : 13).font_semibold().text_color(t.foreground).child(card.spaceName || card.programName))
              .when(Boolean(card.spaceName), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(card.programName)))
          )
      )
      .when(Boolean(card.title) && card.title !== card.programName, (el) =>
        el.child(
          div()
            .max_h(34)
            .overflow_hidden()
            .text_size(11.5)
            .text_color(card.named ? t.foreground : t.muted)
            .child(card.title)
        )
      )
      .when(card.waitCount > 0 || Boolean(card.branch) || (Boolean(card.folder) && card.folder !== card.branch && card.folder !== card.spaceName), (el) =>
        el.child(
          h_flex()
            .flex_wrap()
            .gap(4)
            .items_center()
            .when(card.waitCount > 0, (e) =>
              e.child(
                h_flex()
                  .h(18)
                  .px(6)
                  .gap(4)
                  .items_center()
                  .rounded(5)
                  .bg(tint(color, "22"))
                  .text_size(10.5)
                  .text_color(color)
                  .child(svg(ICON("hourglass")).size(10))
                  .child(`${card.waitCount} waiting`)
              )
            )
            .when(Boolean(card.branch), (e) =>
              e.child(
                h_flex()
                  .h(18)
                  .max_w(140)
                  .px(6)
                  .gap(4)
                  .items_center()
                  .rounded(5)
                  .bg(t.background)
                  .border_1()
                  .border_color(t.border)
                  .text_size(10.5)
                  .text_color(t.muted)
                  .child(svg(ICON("git-branch")).size(10).flex_none())
                  .child(div().truncate().child(card.branch))
              )
            )
            .when(Boolean(card.folder) && card.folder !== card.branch && card.folder !== card.spaceName, (e) =>
              e.child(
                h_flex()
                  .h(18)
                  .max_w(130)
                  .px(6)
                  .gap(4)
                  .items_center()
                  .rounded(5)
                  .bg(t.background)
                  .border_1()
                  .border_color(t.border)
                  .text_size(10.5)
                  .text_color(t.muted)
                  .child(svg(ICON("folder")).size(10).flex_none())
                  .child(div().truncate().child(card.folder))
              )
            )
        )
      )
      .child(
        h_flex()
          .h(20)
          .gap(4)
          .items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(age))
          .child(pinBtn)
      );
  }

  renderColumn(col, t, { compact, scrollX, minCol, summary, searching }) {
    const color = this.statusColor(t, col.id);
    const urgent = col.id === "blocked" && col.cards.length > 0;
    const box = v_flex()
      .id(`ak-col-${col.id}`)
      .h_full()
      .min_h(0)
      .rounded(12)
      .overflow_hidden()
      .border_1()
      .border_color(urgent ? tint(color, "66") : tint(color, "28"))
      .bg(tint(color, "0d"));

    const sized = scrollX ? box.flex_none().w(minCol) : box.flex_1().min_w(minCol);

    return sized
      .child(
        h_flex()
          .id(`ak-col-head-${col.id}`)
          .h(38)
          .flex_none()
          .px(compact ? 8 : 10)
          .gap(6)
          .items_center()
          .child(
            div()
              .size(22)
              .rounded(6)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .bg(tint(color, "26"))
              .child(svg(ICON(col.icon)).size(12).text_color(color))
          )
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(col.label))
          .child(
            div()
              .h(18)
              .px(6)
              .flex_none()
              .rounded(9)
              .flex()
              .items_center()
              .text_size(11)
              .font_semibold()
              .bg(tint(color, "26"))
              .text_color(color)
              .child(String(col.cards.length))
          )
      )
      .child(
        v_flex()
          .id(`ak-scroll-${col.id}`)
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .px(compact ? 6 : 8)
          .pb(compact ? 6 : 8)
          .gap(summary ? 5 : 7)
          .children(col.cards.map((card) => this.renderCard(card, t, compact, summary)))
          .when(col.cards.length === 0, (el) =>
            el.child(
              v_flex()
                .h(72)
                .flex_none()
                .items_center()
                .justify_center()
                .gap(4)
                .rounded(9)
                .border_1()
                .border_dashed()
                .border_color(tint(color, "40"))
                .child(div().text_size(11.5).text_color(t.dim).child(searching ? "No matches" : "None"))
            )
          )
      );
  }

  renderEmpty(t, title, hint, actionLabel, onAction) {
    return v_flex()
      .size_full()
      .items_center()
      .justify_center()
      .gap(10)
      .p(24)
      .child(
        div()
          .size(44)
          .rounded(12)
          .flex()
          .items_center()
          .justify_center()
          .bg(tint(t.accent, "1f"))
          .child(svg(ICON("kanban")).size(22).text_color(t.accent))
      )
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(title))
      .child(div().max_w(320).text_size(12).text_color(t.dim).text_center().child(hint))
      .when(Boolean(actionLabel), (el) =>
        el.child(
          h_flex()
            .id("ak-empty-action")
            .h(30)
            .px(12)
            .items_center()
            .rounded(8)
            .cursor_pointer()
            .bg(t.accent)
            .text_color(t.accent_foreground)
            .text_size(12)
            .font_semibold()
            .on_click(onAction)
            .child(actionLabel)
        )
      );
  }

  render(cx) {
    this.kb.tick(cx);
    const t = theme();
    const allAgents = agents();
    const allSpaces = spaces();
    const activeSpaceId = allSpaces.find((s) => s.active)?.id ?? null;
    const paneById = new Map(panes().map((p) => [p.pane, p]));
    const tabById = new Map(allSpaces.flatMap((s) => (s.tabs ?? []).map((tab) => [tab.id, tab])));
    const subCounts = liveSubAgentCounts(terminals());

    const cards = allAgents.map((a) => cardMeta(a, paneById, tabById, subCounts));
    const scope = this.scopeValue();
    const filtered = filterCards(cards, { query: this.queryText, scope, activeSpaceId });
    const hidden = this.hiddenIds();
    const cols = groupColumns(filtered, hidden);
    const blockedCount = filtered.filter((c) => c.status === "blocked").length;
    const metrics = boardMetrics(this.boardWidth, cols.length);
    const summary = this.cardsMode() === "summary";
    const searching = Boolean(this.queryText.trim());
    const nonEmptyCols = cols.filter((c) => c.cards.length > 0);
    const allCards = nonEmptyCols.flatMap((c) => c.cards);
    if (this.selCard && !allCards.some((c) => c.address === this.selCard)) this.selCard = null;

    return v_flex()
      .id("agent-kanban")
      .track_focus(this.focusHandle)
      .on_key_down((e, cx2) => {
        if (e.key === "escape") {
          if (this.queryText) {
            this.searchBox.set_value("");
            this.queryText = "";
            this.searchBox.blur();
            this.focusHandle.focus();
            cx2.stop_propagation();
            cx2.notify();
          } else if (!this.focusHandle.is_focused()) {
            this.searchBox.blur();
            this.focusHandle.focus();
            cx2.stop_propagation();
            cx2.notify();
          } else if (this.isPanel) {
            cx2.stop_propagation();
            run("tabs-plus.back");
          }
          return;
        }
        if (e.key === "/" && this.focusHandle.is_focused()) {
          this.searchBox.focus();
          cx2.stop_propagation();
          return;
        }
        if (!this.focusHandle.is_focused() || !nonEmptyCols.length) return;
        const curColIdx = Math.max(0, nonEmptyCols.findIndex((c) => c.cards.some((x) => x.address === this.selCard)));
        const curCol = nonEmptyCols[curColIdx];
        const curCardIdx = curCol ? curCol.cards.findIndex((x) => x.address === this.selCard) : -1;
        if (e.key === "down" || e.key === "up") {
          const nextIdx = curCardIdx < 0 ? 0 : Math.max(0, Math.min(curCol.cards.length - 1, curCardIdx + (e.key === "down" ? 1 : -1)));
          this.selCard = curCol.cards[nextIdx]?.address ?? null;
          cx2.stop_propagation();
          cx2.notify();
        } else if (e.key === "left" || e.key === "right") {
          const nextCol = nonEmptyCols[(curColIdx + (e.key === "right" ? 1 : nonEmptyCols.length - 1)) % nonEmptyCols.length];
          this.selCard = nextCol?.cards[0]?.address ?? null;
          if ((this.boardWidth || 860) < 560 && nextCol) this.activeCol = nextCol.id;
          cx2.stop_propagation();
          cx2.notify();
        } else if (e.key === "enter" && this.selCard) {
          const card = allCards.find((x) => x.address === this.selCard);
          if (card) { this.focusAgent(card); cx2.stop_propagation(); }
        } else if (e.key === "p" && this.selCard) {
          this.togglePin(this.selCard);
          cx2.stop_propagation();
          cx2.notify();
        }
      })
      .size_full()
      .min_h(0)
      .min_w(0)
      .bg(t.background)
      .text_color(t.foreground)
      .child(this.renderHeader(t, filtered.length, blockedCount))
      .child(this.renderColumnChips(t, filtered, hidden))
      .child(
        div()
          .id("ak-board-wrap")
          .flex_1()
          .min_h(0)
          .min_w(0)
          .p(10)
          .on_size_change((size, cx2) => {
            const z = Math.max(0.5, settings()?.zoom ?? 1);
            const w = Math.round(size.width / z);
            if (w !== this.boardWidth) {
              this.boardWidth = w;
              cx2.notify();
            }
          })
          .child(
            allAgents.length === 0
              ? this.renderEmpty(
                  t,
                  "No agents running",
                  "Start an agent in any space and it will appear here by status.",
                  "New agent",
                  () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })
                )
              : cols.length === 0
              ? this.renderEmpty(
                  t,
                  "All columns hidden",
                  "Toggle one of the status chips above to show its column again.",
                  "Show all columns",
                  () => setShared(KEY_HIDDEN, [])
                )
              : (() => {
                  const singleCol = (this.boardWidth || 860) < 560 && cols.length > 1;
                  const shownCols = singleCol
                    ? [cols.find((c) => c.id === this.activeCol) ?? cols.find((c) => c.cards.length > 0) ?? cols[0]]
                    : cols;
                  return h_flex()
                    .id("ak-columns")
                    .size_full()
                    .min_h(0)
                    .gap(8)
                    .when(metrics.scrollX && !singleCol, (el) => el.overflow_x_scrollbar())
                    .children(
                      shownCols.map((col) =>
                        this.renderColumn(col, t, {
                          ...metrics,
                          minCol: singleCol ? Math.max(180, (this.boardWidth || 348) - 20) : metrics.minCol,
                          scrollX: false,
                          summary,
                          searching,
                        })
                      )
                    );
                })()
          )
      );
  }
}
