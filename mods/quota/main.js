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
  NAMES, SUPPORTED, HEADER_H, GROUP_HEADER_H, ROW_H, PAD_B, POLL_MS,
  enabledHarnesses, levelOf, mergeQuota, rowsOf, sidebarItemsOf, blockHeight, barFillPx,
} from "./lib.js";


const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean));
const sidebarHidden = () => { const s = find(layout(), "sidebar"); return !s || s.hidden; };
const inkFor = (t, level) => ({ ok: t.muted, warn: t.working, crit: t.blocked }[level] ?? t.muted);

export default class Quota extends View {
  init(_props, cx) {
    if (props()?.popup) {
      this.face = new QuotaPopup(cx);
      return;
    }
    this.face = null;
    this.fetching = false;
    this.lastFetchAt = 0;
    this.lastRefreshReq = shared("quota.refreshAt") ?? 0;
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
      const off = Boolean(shared("sidebar.off")?.quota);
      const folded = isFolded(shared("sidebar.folds"), "quota");
      if (sidebarHidden() || off || folded) return;
      this.fetchQuota(cx);
    });

    if (!sidebarHidden() && !shared("sidebar.off")?.quota) this.fetchQuota(cx);
    cx.spawn(async (cx2) => {
      for (;;) {
        const cmd = await nextCommand();
        if (!cmd) break;
        const off = Boolean(shared("sidebar.off")?.quota);
        const hasRows = rowsOf(this.state, enabledHarnesses(shared("quota.harnesses"), this.knownMap, this.state?.available), Date.now()).length > 0;
        if (cmd === "down" || cmd === "focus") {
          if (off || sidebarHidden() || !hasRows) run("side-chats.up");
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
    await this.face?.close?.(cx);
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

  async fetchQuota(cx) {
    if (this.fetching) return;
    this.fetching = true;
    this.lastFetchAt = Date.now();
    this.publish("quota.fetching", true);
    cx.notify();
    try {
      const r = await exec(pythonCmd(), [execPath("mods/quota/quota.py")], { timeout: 20000 }).catch(() => null);
      if (r?.code === 0 && r.stdout) {
        const parsed = JSON.parse(r.stdout);
        this.state = mergeQuota(this.state, parsed, Date.now());
        this.lastError = null;
        this.publish("quota.data", this.state);
        this.publish("quota.available", this.state.available);
      } else {
        this.lastError = (r?.stderr || "Could not read quota").trim().split("\n").pop();
      }
    } catch (err) {
      this.lastError = String(err?.message ?? err ?? "Could not read quota");
    } finally {
      this.fetching = false;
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
    if (k === "ctrl-k") return run("side-chats.up");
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
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(r.label))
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
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.muted).child(g.name)))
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
      if (!off && !hidden && !this.scheduledFetch) {
        this.scheduledFetch = true;
        cx.timer.after(0, (cx2) => { this.scheduledFetch = false; this.fetchQuota(cx2); });
      }
    }
    if (visible && this.wasVisible === false && !this.fetching && !this.scheduledFetch) {
      this.scheduledFetch = true;
      cx.timer.after(0, (cx2) => { this.scheduledFetch = false; this.fetchQuota(cx2); });
    }
    this.wasVisible = visible;

    const enabled = enabledHarnesses(shared("quota.harnesses"), this.knownMap, this.state?.available);
    const items = off || hidden ? [] : sidebarItemsOf(this.state, enabled, Date.now());
    const rows = items.flatMap((it) => (it.kind === "group" ? it.rows : [it]));
    const groupCount = items.filter((it) => it.kind === "group").length;
    const hasError = !off && !hidden && !rows.length && Boolean(this.lastError);
    const px = blockHeight({ off, hidden, folded, rowCount: hasError ? 1 : rows.length, groupCount: hasError ? 0 : groupCount });
    this.resizeTo(px);

    const ringed = this.fh.is_focused();
    if (!rows.some((r) => r.rowKey === this.cur)) this.cur = rows[0]?.rowKey ?? null;
    const root = v_flex().id("quota").size_full().min_h(0).bg(t.chrome).text_size(12)
      .track_focus(this.fh).on_key_down((e, cx2) => this.key(e.keystroke, cx2, rows));
    if (px === 0) return root;

    const sidePx = Math.round(find(layout(), "sidebar")?.size?.px ?? 268);
    const compact = sidePx < 240;
    const trackW = Math.max(18, Math.min(80, Math.floor((sidePx - (compact ? 196 : 228)) / 2)));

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
      .child(div().id("quota-refresh").p(4).rounded(4).cursor_pointer().tooltip("Refresh quota").role("button").accessibility_label("Refresh quota")
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.fetchQuota(cx))
        .child(svg("mods/quota/refresh.svg").size(12).text_color(t.dim).when(this.fetching, (el) => el.spin(900))));

    if (folded) return root.child(header);

    if (hasError) {
      return root.child(header)
        .child(h_flex().id("quota-error").h(ROW_H).px(16).gap(6).flex_none().items_center().cursor_pointer()
          .tooltip(this.lastError).on_click(() => this.fetchQuota(cx))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.blocked).child("Quota unavailable"))
          .child(div().flex_none().text_size(11).text_color(t.muted).child("Retry")));
    }

    return root.child(header)
      .child(v_flex().id("quota-rows").px(6).pb(PAD_B).flex_none()
        .children(items.map((it) => (it.kind === "group" ? this.group(t, it, trackW, compact, ringed) : this.row(t, it, trackW, compact, ringed)))));
  }
}
