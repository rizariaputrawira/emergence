// Pure helpers and constants for the sidebar Quota strip and its detail popup, kept pure for bun test.

export const HARNESSES = {
  omp: { name: "OMP", short: "OMP", icon: "mods/inbox/omp.svg", tint: false },
  antigravity: { name: "Antigravity", short: "Agy", icon: "icons/antigravity.svg", tint: false },
  claude: { name: "Claude Code", short: "Claude", icon: "icons/claude.svg", tint: false },
  codex: { name: "Codex", short: "Codex", icon: "icons/codex.svg", tint: false },
};

export const ORDER = ["omp", "antigravity", "claude", "codex"];
export const SUPPORTED = ORDER;
export const NAMES = Object.fromEntries(ORDER.map((h) => [h, HARNESSES[h].name]));

export const HEADER_H = 30;
export const GROUP_HEADER_H = 22;
export const ROW_H = 26;
export const PAD_B = 6;
export const POLL_MS = 180000;

export function enabledHarnesses(choices, known, available) {
  return ORDER.filter((h) => {
    if (choices?.[h] === false) return false;
    if (known && known[h] === false && !available?.[h]) return false;
    return true;
  });
}

export const levelOf = (usedPct) => (usedPct >= 90 ? "crit" : usedPct >= 75 ? "warn" : "ok");

export function formatReset(resetsAt, now = Date.now()) {
  if (resetsAt == null || !Number.isFinite(resetsAt)) return "";
  const diff = resetsAt - now;
  if (diff <= 0) return "now";
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "<1m";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  if (hrs < 24) return remM ? `${hrs}h ${remM}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remH = hrs % 24;
  return remH ? `${days}d ${remH}h` : `${days}d`;
}

export function checkedLabel(checkedAt, timeOnly = false) {
  if (checkedAt == null) return "Last check unknown";
  const date = new Date(checkedAt);
  const pad = (n) => String(n).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  if (timeOnly) return `Checked ${time}`;
  return `Checked ${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}

const maxUsed = (group) => Math.max(0, ...(group?.windows ?? []).map((w) => w.usedPct ?? 0));

const findWin = (group, id) => (group?.windows ?? []).find((w) => w.id === id) ?? null;

export function summarizeHarness(h, entry, now = Date.now()) {
  const meta = HARNESSES[h];
  if (!meta || !entry?.groups?.length) return null;
  let worstGroup = entry.groups[0];
  let worstScore = maxUsed(worstGroup);
  for (const g of entry.groups.slice(1)) {
    const score = maxUsed(g);
    if (score > worstScore) {
      worstScore = score;
      worstGroup = g;
    }
  }
  const w5h = findWin(worstGroup, "5h");
  const w7d = findWin(worstGroup, "7d");
  const lines = [meta.name];
  for (const g of entry.groups) {
    const parts = (g.windows ?? []).map((w) => {
      const rst = formatReset(w.resetsAt, now);
      return `${w.label}: ${Math.round(w.usedPct)}% used${rst ? ` (resets in ${rst})` : ""}`;
    });
    if (parts.length) lines.push(`${g.name}: ${parts.join(" · ")}`);
  }
  lines.push(checkedLabel(entry.checkedAt));
  if (entry.stale && entry.error) lines.push(`Stale (${entry.error})`);
  return {
    id: h,
    name: meta.name,
    short: meta.short,
    icon: meta.icon,
    tint: meta.tint,
    stale: Boolean(entry.stale),
    error: entry.error ?? null,
    checkedAt: entry.checkedAt,
    worstGroup,
    w5h,
    w7d,
    groups: entry.groups,
    tooltip: lines.join("\n"),
  };
}

export function mergeQuota(prev, next, now = Date.now()) {
  const prevHarnesses = prev?.harnesses ?? {};
  const nextHarnesses = next?.harnesses ?? {};
  const merged = {};
  const available = { ...(prev?.available ?? {}) };
  for (const h of ORDER) {
    const cur = nextHarnesses[h];
    const old = prevHarnesses[h];
    if (cur?.status === "ok" && cur.groups?.length) {
      merged[h] = { status: "ok", error: null, stale: false, checkedAt: now, groups: cur.groups };
      available[h] = true;
    } else if (old?.groups?.length) {
      const error = cur?.error || (cur?.status === "unavailable" ? "Source unavailable" : "Refresh failed");
      merged[h] = { ...old, stale: true, error };
    } else if (!available[h]) {
      available[h] = false;
    }
  }
  return {
    fetchedAt: next?.fetchedAt ?? now,
    harnesses: merged,
    available,
  };
}

export function rowsOf(state, enabled, now = Date.now()) {
  const map = state?.harnesses ?? {};
  return enabled.map((h) => summarizeHarness(h, map[h], now)).filter(Boolean);
}

export function shortGroupLabel(name) {
  return String(name ?? "")
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s+models?$/i, "")
    .replace(/\s+and\s+/gi, "/")
    .trim();
}

export function sidebarItemsOf(state, enabled, now = Date.now()) {
  const out = [];
  for (const h of rowsOf(state, enabled, now)) {
    if (h.groups.length <= 1) {
      out.push({
        kind: "single",
        rowKey: h.id,
        harnessId: h.id,
        label: h.short,
        icon: h.icon,
        stale: h.stale,
        checkedAt: h.checkedAt,
        sub: false,
        w5h: h.w5h,
        w7d: h.w7d,
        tooltip: h.tooltip,
      });
      continue;
    }
    const rows = h.groups.map((g, i) => {
      const parts = (g.windows ?? []).map((w) => {
        const rst = formatReset(w.resetsAt, now);
        return `${w.label}: ${Math.round(w.usedPct)}% used${rst ? ` (resets in ${rst})` : ""}`;
      });
      const lines = [`${h.name} · ${g.name}`, ...parts, checkedLabel(h.checkedAt)];
      if (h.stale && h.error) lines.push(`Stale (${h.error})`);
      return {
        rowKey: `${h.id}:${g.id}`,
        harnessId: h.id,
        label: shortGroupLabel(g.name) || h.short,
        icon: h.icon,
        stale: h.stale,
        sub: i > 0,
        w5h: findWin(g, "5h"),
        w7d: findWin(g, "7d"),
        tooltip: lines.join("\n"),
      };
    });
    out.push({
      kind: "group",
      harnessId: h.id,
      name: h.name,
      short: h.short,
      icon: h.icon,
      stale: h.stale,
      checkedAt: h.checkedAt,
      tooltip: h.tooltip,
      rows,
    });
  }
  return out;
}

export function sidebarRowsOf(state, enabled, now = Date.now()) {
  return sidebarItemsOf(state, enabled, now).flatMap((it) => (it.kind === "group" ? it.rows : [it]));
}

export function blockHeight({ off, hidden, folded, rowCount, groupCount = 0 }) {
  if (off || hidden || !rowCount) return 0;
  if (folded) return HEADER_H;
  return HEADER_H + rowCount * ROW_H + groupCount * GROUP_HEADER_H + PAD_B;
}

export function barFillPx(usedPct, trackW) {
  if (!Number.isFinite(usedPct) || usedPct <= 0 || trackW <= 0) return 0;
  return Math.max(2, Math.min(trackW, Math.round((usedPct / 100) * trackW)));
}
