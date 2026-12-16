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
  if (entry.stale && entry.error) lines.push(`Stale (${entry.error})`);
  return {
    id: h,
    name: meta.name,
    short: meta.short,
    icon: meta.icon,
    tint: meta.tint,
    stale: Boolean(entry.stale),
    error: entry.error ?? null,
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
    if (!cur) {
      if (old) merged[h] = old;
      continue;
    }
    if (cur.status === "ok" && cur.groups?.length) {
      merged[h] = { status: "ok", error: null, stale: false, groups: cur.groups };
      available[h] = true;
    } else if (cur.status === "unavailable") {
      available[h] = false;
    } else if (cur.status === "error") {
      if (old?.groups?.length) {
        merged[h] = { ...old, stale: true, error: cur.error || "Refresh failed" };
      }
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

export function blockHeight({ off, hidden, folded, rowCount }) {
  if (off || hidden || !rowCount) return 0;
  if (folded) return HEADER_H;
  return HEADER_H + rowCount * ROW_H + PAD_B;
}

export function barFillPx(usedPct, trackW) {
  if (!Number.isFinite(usedPct) || usedPct <= 0 || trackW <= 0) return 0;
  return Math.max(2, Math.min(trackW, Math.round((usedPct / 100) * trackW)));
}
