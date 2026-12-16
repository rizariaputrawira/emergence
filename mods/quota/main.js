// Quota: live 5h & 7d plan-quota bars pinned above Settings in the Emergence sidebar.
// props().popup: the detail dialog (popup.js); otherwise the sidebar strip.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome, settings, theme, props, run, layout, shared, setShared, knownAgents, openOverlay } from "herdr";
import { isFolded, withFold } from "./fold.js";
import { foldTitle } from "./fold-title.js";
import { zoom } from "./window-fit.js";
import { QuotaPopup } from "./popup.js";
import {
  NAMES, SUPPORTED, HEADER_H, ROW_H, PAD_B, POLL_MS,
  enabledHarnesses, levelOf, mergeQuota, rowsOf, blockHeight, barFillPx,
} from "./lib.js";

const execHome = () => {
  const h = appHome();
  return settings()?.wsl ? h.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/mnt/${d.toLowerCase()}/`).replace(/\\/g, "/") : h;
};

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

    const offer = { names: NAMES, supported: SUPPORTED };
    if (JSON.stringify(shared("quota.supported")) !== JSON.stringify(offer)) setShared("quota.supported", offer);

    cx.spawn(async (cx) => {
      const list = await knownAgents().catch(() => []);
      this.knownMap = Object.fromEntries(list.map((a) => [a.key, a.installed]));
      cx.notify();
    });

    cx.timer.every(POLL_MS, (cx) => {
      const off = Boolean(shared("sidebar.off")?.quota);
      const folded = isFolded(shared("sidebar.folds"), "quota");
      if (sidebarHidden() || off || folded) return;
      this.fetchQuota(cx);
    });

    if (!sidebarHidden() && !shared("sidebar.off")?.quota) this.fetchQuota(cx);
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
      const r = await exec("python3", [`${execHome()}/mods/quota/quota.py`], { timeout: 20000 }).catch(() => null);
      if (r?.code === 0 && r.stdout) {
        const parsed = JSON.parse(r.stdout);
        this.state = mergeQuota(this.state, parsed, Date.now());
        this.publish("quota.data", this.state);
        this.publish("quota.available", this.state.available);
      }
    } catch {
      // keep last known state on parse/exec failure
    } finally {
      this.fetching = false;
      this.publish("quota.fetching", false);
      cx.notify();
    }
  }

  bar(t, win, label, trackW) {
    if (!win) {
      return h_flex().gap(4).items_center()
        .child(div().text_size(10).text_color(t.dim).child(label))
        .child(div().w(trackW).h(4).rounded(2).bg(t.raised))
        .child(div().w(26).text_size(10).text_color(t.dim).child("–"));
    }
    const used = Math.round(win.usedPct);
    const ink = inkFor(t, levelOf(win.usedPct));
    const fill = barFillPx(win.usedPct, trackW);
    return h_flex().gap(4).items_center()
      .child(div().text_size(10).text_color(t.dim).child(label))
      .child(div().w(trackW).h(4).rounded(2).bg(t.raised).overflow_hidden()
        .when(fill > 0, (el) => el.child(div().w(fill).h(4).rounded(2).bg(ink))))
      .child(div().w(26).text_size(10).text_color(ink).child(`${used}%`));
  }

  row(t, r, trackW) {
    return h_flex().id(`quota-row-${r.id}`).h(ROW_H).px(10).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
      .tooltip(r.tooltip)
      .hover((s) => s.bg(t.hover))
      .when(r.stale, (el) => el.opacity(0.55))
      .on_click(() => openOverlay({ mod: "quota", props: { popup: true, harness: r.id, snapshot: this.state }, kind: "dialog", width: 460, height: 420 }))
      .child(image(r.icon).w(14).h(14).flex_none().rounded(4))
      .child(div().w(44).flex_none().truncate().text_size(12).text_color(t.foreground).child(r.short))
      .child(div().flex_1())
      .child(this.bar(t, r.w5h, "5h", trackW))
      .child(this.bar(t, r.w7d, "7d", trackW));
  }

  render(cx) {
    if (this.face) return this.face.render(cx);
    const t = theme();
    const off = Boolean(shared("sidebar.off")?.quota);
    const hidden = sidebarHidden();
    const folded = isFolded(shared("sidebar.folds"), "quota");

    const reqAt = shared("quota.refreshAt") ?? 0;
    if (reqAt > this.lastRefreshReq) {
      this.lastRefreshReq = reqAt;
      if (!off && !hidden) this.fetchQuota(cx);
    }

    const enabled = enabledHarnesses(shared("quota.harnesses"), this.knownMap, this.state?.available);
    const rows = off || hidden ? [] : rowsOf(this.state, enabled, Date.now());
    const px = blockHeight({ off, hidden, folded, rowCount: rows.length });
    this.resizeTo(px);

    const root = v_flex().id("quota").size_full().min_h(0).bg(t.chrome).text_size(12);
    if (px === 0) return root;

    const sidePx = Math.round((find(layout(), "sidebar")?.size?.px ?? 268) / zoom());
    const trackW = Math.max(24, Math.min(80, Math.floor((sidePx - 180) / 2)));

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
        .child(svg("mods/agent-graph/refresh.svg").size(12).text_color(t.dim).when(this.fetching, (el) => el.spin(900))));

    if (folded) return root.child(header);

    return root.child(header)
      .child(v_flex().id("quota-rows").px(6).pb(PAD_B).flex_none()
        .children(rows.map((r) => this.row(t, r, trackW))));
  }
}
