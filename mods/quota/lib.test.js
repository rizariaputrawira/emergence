import { describe, test, expect } from "bun:test";
import {
  ORDER, HEADER_H, GROUP_HEADER_H, ROW_H, PAD_B,
  enabledHarnesses, levelOf, formatReset, checkedLabel, summarizeHarness, mergeQuota, rowsOf, shortGroupLabel, sidebarItemsOf, sidebarRowsOf, blockHeight, barFillPx,
} from "./lib.js";

describe("enabledHarnesses", () => {
  test("defaults all supported harnesses on, respects false choices and known-missing", () => {
    expect(enabledHarnesses(null, null, null)).toEqual(ORDER);
    expect(enabledHarnesses({ omp: false }, null, null)).toEqual(["antigravity", "claude", "codex"]);
    expect(enabledHarnesses({}, { claude: false, codex: true }, {})).toEqual(["omp", "antigravity", "codex"]);
    // available overrides known=false (e.g. wrapper/WSL binary)
    expect(enabledHarnesses({}, { claude: false }, { claude: true })).toEqual(ORDER);
  });
});

describe("levelOf & barFillPx", () => {
  test("thresholds at 75 and 90", () => {
    expect(levelOf(0)).toBe("ok");
    expect(levelOf(74.9)).toBe("ok");
    expect(levelOf(75)).toBe("warn");
    expect(levelOf(89.9)).toBe("warn");
    expect(levelOf(90)).toBe("crit");
    expect(levelOf(100)).toBe("crit");
  });

  test("barFillPx clamps between 0 and trackW with 2px minimum when > 0", () => {
    expect(barFillPx(0, 40)).toBe(0);
    expect(barFillPx(1, 40)).toBe(2);
    expect(barFillPx(50, 40)).toBe(20);
    expect(barFillPx(120, 40)).toBe(40);
  });
});

describe("formatReset", () => {
  const now = 1_000_000_000;
  test("formats past, minutes, hours, and days", () => {
    expect(formatReset(null, now)).toBe("");
    expect(formatReset(now - 1000, now)).toBe("now");
    expect(formatReset(now + 20_000, now)).toBe("<1m");
    expect(formatReset(now + 15 * 60_000, now)).toBe("15m");
    expect(formatReset(now + (4 * 60 + 57) * 60_000, now)).toBe("4h 57m");
    expect(formatReset(now + (3 * 24 + 5) * 3600_000, now)).toBe("3d 5h");
  });
});

describe("summarizeHarness & mergeQuota & rowsOf", () => {
  const now = 1_000_000_000;
  test("picks the most-constrained group and builds full tooltip", () => {
    const entry = {
      status: "ok",
      groups: [
        { id: "g1", name: "Claude", windows: [{ id: "5h", label: "5h", usedPct: 0, resetsAt: null }] },
        { id: "g2", name: "Gemini", windows: [{ id: "5h", label: "5h", usedPct: 12, resetsAt: now + 3600_000 }, { id: "7d", label: "7d", usedPct: 45, resetsAt: now + 86400_000 }] },
      ],
    };
    const s = summarizeHarness("antigravity", entry, now);
    expect(s.worstGroup.id).toBe("g2");
    expect(s.w5h.usedPct).toBe(12);
    expect(s.w7d.usedPct).toBe(45);
    expect(s.tooltip).toContain("Antigravity");
    expect(s.tooltip).toContain("Gemini: 5h: 12% used (resets in 1h) · 7d: 45% used (resets in 1d)");
    expect(s.tooltip).toContain("Last check unknown");
    const legacy = { fetchedAt: now, harnesses: { antigravity: entry } };
    const [group] = sidebarItemsOf(legacy, ["antigravity"], now);
    expect(group.rows[0].tooltip).toContain("Last check unknown");
    expect(checkedLabel(new Date(2026, 0, 2, 3, 4, 5).getTime())).toBe("Checked 2026-01-02 03:04:05");
  });

  test("failed checks retain readings and only a successful source advances its check time", () => {
    const prev = mergeQuota(null, {
      fetchedAt: 100,
      harnesses: {
        omp: { status: "ok", groups: [{ id: "g", name: "openai", windows: [{ id: "5h", label: "5h", usedPct: 20 }] }] },
        claude: { status: "ok", groups: [{ id: "all", name: "All", windows: [{ id: "5h", label: "5h", usedPct: 10 }] }] },
      },
    }, 100);
    const next = mergeQuota(prev, {
      fetchedAt: 200,
      harnesses: {
        omp: { status: "error", error: "timed out" },
        claude: { status: "unavailable" },
        codex: { status: "unavailable" },
      },
    }, 200);
    const [omp, claude] = rowsOf(next, ["omp", "claude", "codex"], 200);
    expect(omp).toMatchObject({ checkedAt: 100, stale: true, error: "timed out", w5h: { usedPct: 20 } });
    expect(claude).toMatchObject({ checkedAt: 100, stale: true, error: "Source unavailable", w5h: { usedPct: 10 } });
    expect(next.harnesses.codex).toBeUndefined();
    expect(next.available).toMatchObject({ omp: true, claude: true, codex: false });

    const later = mergeQuota(next, { fetchedAt: 200, harnesses: { omp: prev.harnesses.omp } }, 300);
    const [checked, omitted] = rowsOf(later, ["omp", "claude"], 300);
    expect(checked).toMatchObject({ checkedAt: 300, stale: false, error: null, w5h: { usedPct: 20 } });
    expect(omitted).toMatchObject({ checkedAt: 100, stale: true, error: "Refresh failed", w5h: { usedPct: 10 } });
    expect(later.fetchedAt).toBe(200);

    const empty = mergeQuota(later, { harnesses: { omp: { status: "ok", groups: [] } } }, 400);
    expect(rowsOf(empty, ["omp"], 400)[0]).toMatchObject({ checkedAt: 300, stale: true, error: "Refresh failed", w5h: { usedPct: 20 } });
  });

  test("shortGroupLabel & sidebarRowsOf expand multi-group harnesses into one row per group", () => {
    expect(shortGroupLabel("Gemini Models")).toBe("Gemini");
    expect(shortGroupLabel("Claude and GPT models")).toBe("Claude/GPT");
    expect(shortGroupLabel("All models")).toBe("All");

    const state = {
      harnesses: {
        omp: { status: "ok", groups: [{ id: "g1", name: "openai-codex (plus)", windows: [{ id: "5h", label: "5h", usedPct: 10 }, { id: "7d", label: "7d", usedPct: 59 }] }] },
        antigravity: {
          status: "ok",
          groups: [
            { id: "gemini-models", name: "Gemini Models", windows: [{ id: "5h", label: "5h", usedPct: 14 }, { id: "7d", label: "7d", usedPct: 60 }] },
            { id: "claude-and-gpt-models", name: "Claude and GPT models", windows: [{ id: "5h", label: "5h", usedPct: 100 }, { id: "7d", label: "7d", usedPct: 50 }] },
          ],
        },
      },
    };
    const rows = sidebarRowsOf(state, ["omp", "antigravity"], now);
    expect(rows.map((r) => [r.rowKey, r.harnessId, r.label, r.sub, r.w5h?.usedPct, r.w7d?.usedPct])).toEqual([
      ["omp", "omp", "OMP", false, 10, 59],
      ["antigravity:gemini-models", "antigravity", "Gemini", false, 14, 60],
      ["antigravity:claude-and-gpt-models", "antigravity", "Claude/GPT", true, 100, 50],
    ]);
  });
});

describe("blockHeight", () => {
  test("computes 0 when off, hidden, or empty; HEADER_H when folded; full height when open", () => {
    expect(blockHeight({ off: true, hidden: false, folded: false, rowCount: 2 })).toBe(0);
    expect(blockHeight({ off: false, hidden: true, folded: false, rowCount: 2 })).toBe(0);
    expect(blockHeight({ off: false, hidden: false, folded: false, rowCount: 0 })).toBe(0);
    expect(blockHeight({ off: false, hidden: false, folded: true, rowCount: 2 })).toBe(HEADER_H);
    expect(blockHeight({ off: false, hidden: false, folded: false, rowCount: 3 })).toBe(HEADER_H + 3 * ROW_H + PAD_B);
    expect(blockHeight({ off: false, hidden: false, folded: false, rowCount: 3, groupCount: 1 })).toBe(HEADER_H + 3 * ROW_H + GROUP_HEADER_H + PAD_B);
  });
});
