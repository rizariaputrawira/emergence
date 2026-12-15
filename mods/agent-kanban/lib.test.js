import { describe, test, expect } from "bun:test";
import {
  COLUMNS,
  liveSubAgentCounts,
  effectiveStatus,
  cardMeta,
  filterCards,
  groupColumns,
  formatAge,
  tint,
  boardMetrics,
} from "./lib.js";

describe("liveSubAgentCounts & effectiveStatus", () => {
  test("counts live working/blocked child terminals per parent and derives waiting", () => {
    const terms = [
      { address: "p1", state: "live", status: "done" },
      { address: "c1", state: "live", parent: "p1", status: "working", program: { agent: true } },
      { address: "c2", state: "live", parent: "p1", status: "blocked", report: "needs approval" },
      { address: "c3", state: "live", parent: "p1", status: "done", program: { agent: true } },
      { address: "c4", state: "dead", parent: "p2", status: "working", program: { agent: true } },
    ];
    const counts = liveSubAgentCounts(terms);
    expect(counts.get("p1")).toBe(2);
    expect(counts.get("p2")).toBeUndefined();

    expect(effectiveStatus({ address: "p1", status: "done" }, counts)).toBe("waiting");
    expect(effectiveStatus({ address: "p1", status: "idle" }, counts)).toBe("waiting");
    expect(effectiveStatus({ address: "p1", status: "working" }, counts)).toBe("working");
    expect(effectiveStatus({ address: "p2", status: "done" }, counts)).toBe("done");
    expect(effectiveStatus({ address: "p2", status: "error" }, counts)).toBe("blocked");
    expect(effectiveStatus({ address: "p2", status: "unknown" }, counts)).toBe("idle");
  });
});

describe("cardMeta", () => {
  test("prefers user-named tab title and handles POSIX/Windows cwd paths", () => {
    const paneById = new Map([
      ["pane1", { pane: "pane1", branch: "feat/kanban", cwd: "/mnt/d/user/personal/project/emergence" }],
      ["pane2", { pane: "pane2", branch: "main", cwd: "C:\\Users\\Personal\\code\\repo" }],
    ]);
    const tabById = new Map([
      ["tab1", { id: "tab1", named: true, name: "Custom Tab", changed_at: 1000, working_since: 2000 }],
      ["tab2", { id: "tab2", named: false, name: "tb2", changed_at: 500 }],
    ]);
    const subCounts = new Map([["a2", 1]]);

    const c1 = cardMeta(
      { address: "a1", pane: "pane1", tab: "tab1", status: "working", space: "s1", space_name: "Emergence", program: { name: "Claude" }, title: "Agent title", pinned: true, seq: 3 },
      paneById,
      tabById,
      subCounts
    );
    expect(c1).toMatchObject({
      title: "Custom Tab",
      named: true,
      agentTitle: "Agent title",
      branch: "feat/kanban",
      folder: "emergence",
      since: 2000,
      status: "working",
      pinned: true,
    });

    const c2 = cardMeta(
      { address: "a2", pane: "pane2", tab: "tab2", status: "idle", space: "s2", program: { name: "Codex" }, title: "Fix tests", seq: 1 },
      paneById,
      tabById,
      subCounts
    );
    expect(c2).toMatchObject({
      title: "Fix tests",
      named: false,
      folder: "repo",
      since: 500,
      status: "waiting",
      waitCount: 1,
    });
  });
});

describe("filterCards & groupColumns", () => {
  const sample = [
    { address: "a1", space: "s1", spaceName: "App", programName: "Claude", title: "Auth bug", agentTitle: "", branch: "fix/auth", folder: "app", status: "blocked", pinned: false, since: 100, seq: 1 },
    { address: "a2", space: "s2", spaceName: "Docs", programName: "Codex", title: "Write README", agentTitle: "", branch: "main", folder: "docs", status: "done", pinned: false, since: 300, seq: 2 },
    { address: "a3", space: "s1", spaceName: "App", programName: "Pi", title: "Refactor", agentTitle: "", branch: "chore/clean", folder: "app", status: "done", pinned: true, since: 200, seq: 3 },
  ];

  test("filters by space scope and query", () => {
    expect(filterCards(sample, { scope: "space", activeSpaceId: "s1" }).map((c) => c.address)).toEqual(["a1", "a3"]);
    expect(filterCards(sample, { query: "fix/auth" }).map((c) => c.address)).toEqual(["a1"]);
    expect(filterCards(sample, { query: "codex" }).map((c) => c.address)).toEqual(["a2"]);
  });

  test("groups into non-hidden columns and sorts pinned then recency", () => {
    const groups = groupColumns(sample, ["idle", "waiting"]);
    expect(groups.map((g) => g.id)).toEqual(["blocked", "working", "done"]);
    const done = groups.find((g) => g.id === "done");
    expect(done.cards.map((c) => c.address)).toEqual(["a3", "a2"]);
    expect(COLUMNS).toHaveLength(5);
  });
});

describe("formatAge, tint & boardMetrics", () => {
  test("formatAge formats minutes, hours, days", () => {
    const now = 10_000_000;
    expect(formatAge(0, now)).toBe("");
    expect(formatAge(now - 20_000, now)).toBe("now");
    expect(formatAge(now - 5 * 60_000, now)).toBe("5m");
    expect(formatAge(now - 3 * 3600_000, now)).toBe("3h");
    expect(formatAge(now - 2 * 86400_000, now)).toBe("2d");
  });

  test("tint appends alpha only to 6-digit hex", () => {
    expect(tint("#112233", "26")).toBe("#11223326");
    expect(tint("#11223344", "26")).toBe("#11223344");
    expect(tint("red", "26")).toBe("red");
  });

  test("boardMetrics switches to compact and scrollX based on drawer width", () => {
    expect(boardMetrics(860, 5)).toEqual({ compact: true, scrollX: false, minCol: 156 });
    expect(boardMetrics(1200, 5)).toEqual({ compact: false, scrollX: false, minCol: 196 });
    expect(boardMetrics(500, 5)).toEqual({ compact: true, scrollX: true, minCol: 156 });
  });
});
