// Quota: live 5h & 7d plan-quota bars pinned above Settings in the Emergence sidebar.
// props().popup: the detail dialog (popup.js); otherwise the sidebar strip.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, props, run, layout, shared, setShared, knownAgents, openOverlay, nextCommand } from "herdr";
import { listKey } from "./keyboard-lib.js";
import { execPath, pythonCmd } from "./exec-path.js";
import { installedByKey } from "./harness.js";
import { isFolded, withFold } from "./fold.js";
import { foldTitle } from "./fold-title.js";
import { zoom, fitWindow } from "./window-fit.js";
import { QuotaPopup } from "./popup.js";
import {
  NAMES, ORDER, SUPPORTED, HEADER_H, GROUP_HEADER_H, ROW_H, PAD_B, POLL_MS,
  enabledHarnesses, checkedLabel, levelOf, mergeQuota, rowsOf, sidebarItemsOf, blockHeight, barFillPx,
} from "./lib.js";


const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
const sidebarHidden = () => { const s = find(layout(), "sidebar"); return !s || s.hidden; };
const inkFor = (t, level) => ({ ok: t.muted, warn: t.working, crit: t.blocked }[level] ?? t.muted);
const canRefresh = () => !sidebarHidden() && !shared("sidebar.off")?.quota;
const canPoll = () => canRefresh() && !isFolded(shared("sidebar.folds"), "quota");

const CHECK_MS = 20000;
const OWNER = "quota.sidebarGeneration";
const TIMED_OUT = "Refresh timed out";
const FAILED = "Refresh failed";

export default class Quota extends View {
  init(_props, cx) {
    if (props()?.popup) {
      this.face = new QuotaPopup(cx);
      return;
    }
    this.face = null;
    // Layout reloads can replace a sidebar without closing the previous view.
    this.generation = (shared(OWNER) ?? 0) + 1;
    setShared(OWNER, this.generation);
    this.activeCheck = null;
    this.scheduledFetch = null;
    this.lastFetchAt = null;
    this.lastRefreshReq = shared("quota.refreshAt") ?? 0;
    this.lastShownAt = shared("sidebar.shown");
    this.knownMap = null;
    this.state = shared("quota.data") ?? null;
    this.lastPx = null;
    this.fh = cx.focus_handle();
    this.cur = null;

    const offer = { names: NAMES, supported: SUPPORTED };
    if (JSON.stringify(shared("quota.supported")) !== JSON.stringify(offer)) setShared("quota.supported", offer);

    cx.spawn(async (cx) => {
      const list = await knownAgents().catch(() => []);
      this.knownMap = installedByKey(list);
      cx.notify();
    });

    cx.timer.every(POLL_MS, (cx) => {
      if (canPoll()) this.fetchQuota(cx);
    });

    this.wasVisible = canPoll();
    if (this.wasVisible) this.fetchQuota(cx);
    else this.publish("quota.fetching", false);
    cx.spawn(async (cx2) => {
      for (;;) {
        const cmd = await nextCommand();
        if (!cmd) break;
        const off = Boolean(shared("sidebar.off")?.quota);
        const hasRows = rowsOf(this.state, enabledHarnesses(shared("quota.harnesses"), this.knownMap, this.state?.available), Date.now()).length > 0;
        if (cmd === "down" || cmd === "focus") {
          if (off || sidebarHidden() || !hasRows) run("ports.up");
          else {
            if (isFolded(shared("sidebar.folds"), "quota")) setShared("sidebar.folds", withFold(shared("sidebar.folds"), "quota", false));
            this.fh.focus();
            cx2.notify();
          }
        }
      }
    });
  }

  async close(cx) {
    if (this.face) return this.face.close(cx);
    this.scheduledFetch = null;
    const owned = this.ownsSidebar();
    this.generation = null;
    const check = this.activeCheck;
    if (!check) return;
    this.activeCheck = null;
    try {
      check.timer?.cancel();
    } finally {
      if (owned) this.publish("quota.fetching", false);
    }
  }

  publish(key, value) {
    const next = JSON.stringify(value);
    if (JSON.stringify(shared(key)) === next) return;
    setShared(key, value);
  }

  resizeTo(px) {
    const cur = find(layout(), "quota")?.size?.px;
    if (px === cur && px === this.lastPx) return;
    if (px === cur) { this.lastPx = px; return; }
    this.lastPx = px;
    run("layout.resize", { id: "quota", px });
  }

  ownsSidebar() {
    return this.generation != null && this.generation === shared(OWNER);
  }

  checkDue() {
    return this.lastFetchAt == null || Date.now() - this.lastFetchAt >= POLL_MS;
  }

  scheduleFetch(cx, manual) {
    if (this.activeCheck) return;
    if (this.scheduledFetch) {
      if (manual) this.scheduledFetch.manual = true;
      return;
    }
    const pending = { manual };
    this.scheduledFetch = pending;
    cx.timer.after(0, (cx2) => {
      if (this.scheduledFetch !== pending) return;
      this.scheduledFetch = null;
      if (pending.manual ? canRefresh() : canPoll() && this.checkDue()) this.fetchQuota(cx2);
    });
  }

  async fetchQuota(cx) {
    if (this.activeCheck || !this.ownsSidebar()) return;
    this.scheduledFetch = null;
    const check = { timer: null };
    this.activeCheck = check;
    this.lastFetchAt = Date.now();
    check.timer = cx.timer.after(CHECK_MS, (cx2) => {
      if (this.activeCheck !== check || !this.ownsSidebar()) return;
      check.timer = null; // The deadline is already executing.
      this.finishCheck(cx2, check, null, TIMED_OUT);
    });
    this.publish("quota.fetching", true);
    cx.notify();

    let batch = null;
    try {
      const r = await exec(pythonCmd(), [execPath("mods/quota/quota.py")], { timeout: CHECK_MS });
      if (this.activeCheck !== check || !this.ownsSidebar()) return;
      if (r?.code === 0 && r.stdout) {
        const parsed = JSON.parse(r.stdout);
        const map = parsed?.harnesses;
        if (map && typeof map === "object" && !Array.isArray(map) && Object.keys(map).length) batch = parsed;
      }
    } catch {
      // Collector failures share one UI reason; don't display command output.
    }
    this.finishCheck(cx, check, batch, batch ? null : FAILED);
  }

  finishCheck(cx, check, batch, error) {
    if (this.activeCheck !== check || !this.ownsSidebar()) return;
    this.activeCheck = null;
    try {
      check.timer?.cancel();
      if (error) batch = { harnesses: Object.fromEntries(ORDER.map((h) => [h, { status: "error", error }])) };
      const previousBatch = this.state?.fetchedAt;
      this.state = mergeQuota(this.state, batch);
      if (error) this.state.fetchedAt = previousBatch;
      this.lastError = error;
      this.sourceErrors = error ? null : ORDER.filter((h) => batch.harnesses[h]?.status === "error");
      this.publish("quota.data", this.state);
      this.publish("quota.available", this.state.available);
    } finally {
      this.publish("quota.fetching", false);
      cx.notify();
    }
  }

  bar(t, win, label, trackW) {
    if (!win) {
      return h_flex().gap(4).min_w(0).items_center()
        .child(div().flex_none().text_size(10).text_color(t.dim).child(label))
        .child(div().w(trackW).min_w(16).h(4).rounded(2).bg(t.raised))
        .child(div().w(28).flex_none().whitespace_nowrap().text_right().text_size(10).text_color(t.dim).child("–"));
    }
    const used = Math.round(win.usedPct);
    const ink = inkFor(t, levelOf(win.usedPct));
    const fill = barFillPx(win.usedPct, trackW);
    return h_flex().gap(4).min_w(0).items_center()
      .child(div().flex_none().text_size(10).text_color(t.dim).child(label))
      .child(div().w(trackW).min_w(16).h(4).rounded(2).bg(t.raised).overflow_hidden()
        .when(fill > 0, (el) => el.child(div().w(fill).h(4).rounded(2).bg(ink))))
      .child(div().w(28).flex_none().whitespace_nowrap().text_right().text_size(10).text_color(ink).child(`${used}%`));
  }

  key(k, cx, rows) {
    k = listKey(k);
    if (k === "ctrl-k") return run("ports.up");
    if (k === "ctrl-l" || k === "escape") return run("tabs-plus.back");
    if (k === "r") { this.fetchQuota(cx); return; }
    const i = rows.findIndex((r) => r.rowKey === this.cur);
    if (k === "up" || k === "down") {
      const j = Math.max(0, Math.min(rows.length - 1, (i < 0 ? 0 : i) + (k === "up" ? -1 : 1)));
      this.cur = rows[j]?.rowKey ?? null;
      cx.notify();
    } else if (k === "enter" && (i >= 0 || rows.length)) {
      const target = rows[i >= 0 ? i : 0];
      if (target) openOverlay({ mod: "quota", props: { popup: true, harness: target.harnessId, snapshot: this.state }, kind: "dialog", ...fitWindow(440, 420) });
    }
  }

  row(t, r, trackW, compact, ringed) {
    const sel = ringed && this.cur === r.rowKey;
    return h_flex().id(`quota-row-${r.rowKey}`).h(ROW_H).px(compact ? 6 : 10).gap(compact ? 4 : 6).flex_none().items_center().rounded(6).cursor_pointer().overflow_hidden()
      .tooltip(r.tooltip)
      .when(sel, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .when(r.stale, (el) => el.opacity(0.55))
      .on_click(() => openOverlay({ mod: "quota", props: { popup: true, harness: r.harnessId, snapshot: this.state }, kind: "dialog", ...fitWindow(440, 420) }))
      .child(image(r.icon).w(14).h(14).flex_none().rounded(4))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(r.stale ? t.working : t.foreground).child(r.stale ? `! ${r.label}` : r.label))
      .child(this.bar(t, r.w5h, "5h", trackW))
      .child(this.bar(t, r.w7d, "7d", trackW));
  }

  childRow(t, r, trackW, compact, ringed) {
    const sel = ringed && this.cur === r.rowKey;
    return h_flex().id(`quota-row-${r.rowKey}`).h(ROW_H).pl(4).pr(compact ? 6 : 10).gap(compact ? 4 : 6).flex_none().items_center().rounded(6).cursor_pointer().overflow_hidden()
      .tooltip(r.tooltip)
      .when(sel, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .when(r.stale, (el) => el.opacity(0.55))
      .on_click(() => openOverlay({ mod: "quota", props: { popup: true, harness: r.harnessId, snapshot: this.state }, kind: "dialog", ...fitWindow(440, 420) }))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(r.label))
      .child(this.bar(t, r.w5h, "5h", trackW))
      .child(this.bar(t, r.w7d, "7d", trackW));
  }

  group(t, g, trackW, compact, ringed) {
    return v_flex().id(`quota-group-${g.harnessId}`).flex_none()
      .child(h_flex().id(`quota-group-head-${g.harnessId}`).h(GROUP_HEADER_H).px(compact ? 6 : 10).gap(compact ? 4 : 6).flex_none().items_center().rounded(6).cursor_pointer().overflow_hidden()
        .tooltip(g.tooltip)
        .hover((s) => s.bg(t.hover))
        .when(g.stale, (el) => el.opacity(0.55))
        .on_click(() => openOverlay({ mod: "quota", props: { popup: true, harness: g.harnessId, snapshot: this.state }, kind: "dialog", ...fitWindow(440, 420) }))
        .child(image(g.icon).w(14).h(14).flex_none().rounded(4))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(g.stale ? t.working : t.muted).child(g.stale ? `! ${g.name}` : g.name)))
      .child(v_flex().ml(compact ? 12 : 16).pl(compact ? 6 : 8).border_l_1().border_color(t.border)
        .children(g.rows.map((r) => this.childRow(t, r, trackW, compact, ringed))));
  }

  render(cx) {
    if (this.face) return this.face.render(cx);
    const t = theme();
    const off = Boolean(shared("sidebar.off")?.quota);
    const hidden = sidebarHidden();
    const folded = isFolded(shared("sidebar.folds"), "quota");
    const visible = !off && !hidden && !folded;

    const reqAt = shared("quota.refreshAt") ?? 0;
    if (reqAt > this.lastRefreshReq) {
      this.lastRefreshReq = reqAt;
      if (!off && !hidden) this.scheduleFetch(cx, true);
    }
    const shownAt = shared("sidebar.shown");
    if (visible && (!this.wasVisible || shownAt !== this.lastShownAt) && this.checkDue()) this.scheduleFetch(cx, false);
    this.wasVisible = visible;
    this.lastShownAt = shownAt;

    const enabled = enabledHarnesses(shared("quota.harnesses"), this.knownMap, this.state?.available);
    const items = off || hidden ? [] : sidebarItemsOf(this.state, enabled, Date.now());
    const rows = items.flatMap((it) => (it.kind === "group" ? it.rows : [it]));
    const groupCount = items.filter((it) => it.kind === "group").length;
    const noRowError = this.lastError ?? (enabled.some((h) => this.sourceErrors?.includes(h)) ? FAILED : null);
    const hasError = !off && !hidden && !rows.length && Boolean(noRowError);
    const checking = Boolean(this.activeCheck);
    const headerOnly = folded || (checking && !rows.length && !hasError);
    const px = headerOnly && !off && !hidden ? HEADER_H
      : blockHeight({ off, hidden, folded, rowCount: hasError ? 1 : rows.length, groupCount });
    this.resizeTo(px);

    const ringed = this.fh.is_focused();
    if (!rows.some((r) => r.rowKey === this.cur)) this.cur = rows[0]?.rowKey ?? null;
    const root = v_flex().id("quota").size_full().min_h(0).bg(t.chrome).text_size(12)
      .track_focus(this.fh).on_key_down((e, cx2) => this.key(e.keystroke, cx2, rows));
    if (px === 0) return root;

    const sidePx = Math.round(find(layout(), "sidebar")?.size?.px ?? 268);
    const compact = sidePx < 240;
    const trackW = Math.max(18, Math.min(80, Math.floor((sidePx - (compact ? 196 : 228)) / 2)));

    const stale = items.some((it) => it.stale);
    let latest;
    for (const { checkedAt } of items) {
      if (checkedAt != null && (latest == null || checkedAt > latest)) latest = checkedAt;
    }
    const status = checking ? "Checking…" : stale ? "Stale · Retry" : checkedLabel(latest, true);
    const refreshLabel = !checking && (stale || hasError) ? "Retry quota check" : "Refresh quota";

    const header = h_flex().h(HEADER_H).px(16).flex_none().items_center().border_t_1().border_color(t.border)
      .child(foldTitle(t, {
        id: "quota-fold",
        label: "Quota",
        medium: true,
        folded,
        toggle: () => {
          setShared("sidebar.folds", withFold(shared("sidebar.folds"), "quota", !folded));
          cx.notify();
        },
      }))
      .child(div().flex_1())
      .child(h_flex().id("quota-refresh").min_w(0).items_center().gap(4).p(4).rounded(4).cursor_pointer()
        .tooltip(refreshLabel).role("button").accessibility_label(refreshLabel)
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.fetchQuota(cx))
        .child(div().min_w(0).truncate().text_size(10).text_color(stale && !checking ? t.working : t.dim).child(status))
        .child(svg("mods/quota/refresh.svg").size(12).flex_none().text_color(t.dim).when(checking, (el) => el.spin(900))));

    if (headerOnly) return root.child(header);

    if (hasError) {
      return root.child(header)
        .child(h_flex().id("quota-error").h(ROW_H).px(16).gap(6).flex_none().items_center().cursor_pointer()
          .tooltip(noRowError).on_click(() => this.fetchQuota(cx))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.blocked).child("Quota unavailable"))
          .child(div().flex_none().text_size(11).text_color(t.muted).child("Retry")));
    }

    return root.child(header)
      .child(v_flex().id("quota-rows").px(6).pb(PAD_B).flex_none()
        .children(items.map((it) => (it.kind === "group" ? this.group(t, it, trackW, compact, ringed) : this.row(t, it, trackW, compact, ringed)))));
  }
}
