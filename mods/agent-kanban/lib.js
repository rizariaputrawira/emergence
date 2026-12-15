// Pure helpers for mods/agent-kanban, kept separate for bun test.

export const COLUMNS = [
  { id: "blocked", label: "Needs you", icon: "bell" },
  { id: "working", label: "Working", icon: "zap" },
  { id: "waiting", label: "Waiting", icon: "hourglass" },
  { id: "done", label: "Done", icon: "check" },
  { id: "idle", label: "Idle", icon: "moon" },
];

const KNOWN_STATUS = new Set(["blocked", "working", "done", "idle"]);

/** Counts live child sub-agent/shell terminals that are still active per parent address. */
export function liveSubAgentCounts(terminals) {
  const counts = new Map();
  for (const t of terminals ?? []) {
    if (!t || t.state !== "live" || !t.parent) continue;
    const isAgentOrWork = Boolean(t.program?.agent || t.report || t.status === "working" || t.status === "blocked");
    if (!isAgentOrWork) continue;
    if (t.status !== "working" && t.status !== "blocked") continue;
    counts.set(t.parent, (counts.get(t.parent) ?? 0) + 1);
  }
  return counts;
}

/** Resolves an agent's board column id, including derived "waiting" when sub-agents are active. */
export function effectiveStatus(agent, subCounts) {
  if (agent?.status === "error") return "blocked";
  const waitCount = subCounts?.get(agent?.address) ?? 0;
  if ((agent?.status === "done" || agent?.status === "idle") && waitCount > 0) return "waiting";
  return KNOWN_STATUS.has(agent?.status) ? agent.status : "idle";
}

function folderBase(cwd) {
  if (!cwd || typeof cwd !== "string") return "";
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

/** Normalizes an agent + its pane/tab metadata into a card view model. */
export function cardMeta(agent, paneById, tabById, subCounts) {
  const pane = paneById?.get(agent.pane);
  const tab = tabById?.get(agent.tab);
  const status = effectiveStatus(agent, subCounts);
  const waitCount = subCounts?.get(agent.address) ?? 0;
  const programName = agent.program?.name || agent.app || "Agent";
  const agentTitle = agent.title || pane?.title || "";
  const named = Boolean(tab?.named && tab?.name && !/^tb\d+$/.test(tab.name));
  const title = named ? tab.name : (agentTitle || programName);
  const branch = pane?.branch || "";
  const folder = folderBase(pane?.cwd);
  const since = status === "working" ? (tab?.working_since ?? tab?.changed_at ?? 0) : (tab?.changed_at ?? 0);
  return {
    address: agent.address,
    space: agent.space,
    spaceName: agent.space_name || "",
    program: agent.program || null,
    programName,
    status,
    waitCount,
    title,
    named,
    agentTitle,
    branch,
    folder,
    since,
    seq: agent.seq ?? 0,
    pinned: Boolean(agent.pinned),
    focused: Boolean(agent.focused),
  };
}

/** Filters cards by active space scope and free-text query. */
export function filterCards(cards, { query = "", scope = "all", activeSpaceId = null } = {}) {
  const q = String(query ?? "").trim().toLowerCase();
  return (cards ?? []).filter((c) => {
    if (scope === "space" && activeSpaceId && c.space !== activeSpaceId) return false;
    if (!q) return true;
    const hay = [c.spaceName, c.programName, c.title, c.agentTitle, c.branch, c.folder, c.address]
      .filter(Boolean)
      .join("\n")
      .toLowerCase();
    return hay.includes(q);
  });
}

/** Groups cards into visible columns, sorting pinned first, then most recent, then seq. */
export function groupColumns(cards, hiddenIds = []) {
  const hidden = hiddenIds instanceof Set ? hiddenIds : new Set(hiddenIds ?? []);
  return COLUMNS.filter((col) => !hidden.has(col.id)).map((col) => ({
    ...col,
    cards: (cards ?? [])
      .filter((c) => c.status === col.id)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.since ?? 0) - (a.since ?? 0) || (b.seq ?? 0) - (a.seq ?? 0)),
  }));
}

/** Formats a relative age string ("now", "4m", "2h", "1d"). */
export function formatAge(ms, now = Date.now()) {
  if (!ms) return "";
  const m = Math.max(0, Math.floor((now - ms) / 60000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/** Appends a 2-hex-digit alpha channel to #rrggbb theme colors. */
export function tint(hex, alpha) {
  return typeof hex === "string" && /^#[0-9a-fA-F]{6}$/.test(hex) ? `${hex}${alpha}` : hex;
}

/** Computes responsive column sizing and horizontal scroll behavior for the drawer width. */
export function boardMetrics(boardWidth, colCount) {
  const cols = Math.max(1, colCount);
  const compact = boardWidth > 0 && boardWidth / cols < 220;
  const minCol = compact ? 156 : 196;
  const gaps = Math.max(0, cols - 1) * 8;
  const scrollX = boardWidth > 0 && boardWidth < cols * minCol + gaps;
  return { compact, scrollX, minCol };
}
