import { test, expect } from "bun:test";
import { parseVmStat, memUsed, parseSysctl, parseSwap, parseDf, parseBattery, parseProcs, procsFromRows, cpuSample,
  localTerminals, chainOwner, byAgent, visibleAgents, topProcs, level, segments, fmtBytes,
  worktreePaths, parseDu, portsByPid, portsFromPairs, splitAgents, chipPort, ctxHarness, ctxSegment, barSegments, ctxDetail, ctxLegend, ctxGrid, CTX_GRID } from "./lib.js";
import { VM_STAT, SYSCTL, SWAP, DF, BATT_ON, BATT_AC, PS } from "./fixtures.js";

test("parseVmStat + memUsed: (active + wired + compressor) pages at the stated page size", () => {
  const vm = parseVmStat(VM_STAT);
  expect(vm).toEqual({ page: 16384, active: 240599, wired: 155379, compressed: 358253 });
  expect(memUsed(vm)).toBe((240599 + 155379 + 358253) * 16384);
  expect(parseVmStat("")).toBe(null);
});

test("parseSysctl: total bytes, cores, pressure 1/2/4 as normal/warn/critical", () => {
  expect(parseSysctl(SYSCTL)).toEqual({ total: 17179869184, cores: 10, pressure: "normal" });
  expect(parseSysctl("1\n2\n2\n").pressure).toBe("warn");
  expect(parseSysctl("1\n2\n4\n").pressure).toBe("critical");
  expect(parseSysctl("")).toBe(null);
});

test("parseSwap: the used figure in bytes", () => {
  expect(parseSwap(SWAP)).toBe(Math.round(3709.31 * 1024 * 1024));
  expect(parseSwap("total = 0.00M  used = 0.00M  free = 0.00M")).toBe(0);
  expect(parseSwap("")).toBe(null);
});

test("parseDf: size and available KB from the last line", () => {
  expect(parseDf(DF)).toEqual({ size: 482797652, free: 14447236 });
  expect(parseDf("")).toBe(null);
});

test("parseBattery: on battery or AC, and the percent", () => {
  expect(parseBattery(BATT_ON)).toEqual({ onBattery: true, percent: 72 });
  expect(parseBattery(BATT_AC)).toEqual({ onBattery: false, percent: 100 });
  expect(parseBattery("No batteries")).toBe(null);
});

test("parseProcs: comm keeps its spaces; cpu time in seconds", () => {
  const p = parseProcs(PS);
  expect(p.get(9940)).toEqual({ pid: 9940, ppid: 9939, rss: 185280, cpu: 8 * 60 + 21.42,
    comm: "/Users/shoaib/Library/Application Support/Claude/claude-code/2.1.325/485fdac4332e/claude.app/Contents/MacOS/claude" });
  expect(p.get(1).cpu).toBeCloseTo(78 * 60 + 9.72, 5);
});

const procs = (...rows) => new Map(rows.map(([pid, cpu]) => [pid, { pid, ppid: 1, rss: 1, cpu, comm: "x" }]));

test("cpuSample: null on the first poll (Review Focus 1) and when no time passed", () => {
  expect(cpuSample(null, { at: 5000, procs: procs([1, 3]) }, 10)).toBe(null);
  expect(cpuSample({ at: 5000, procs: procs([1, 3]) }, { at: 5000, procs: procs([1, 4]) }, 10)).toBe(null);
});

test("cpuSample: two cores busy for 5 s on 10 cores is 20%; per pid as a share of the machine", () => {
  const s = cpuSample({ at: 0, procs: procs([1, 10], [2, 0]) }, { at: 5000, procs: procs([1, 15], [2, 5]) }, 10);
  expect(s.total).toBe(20);
  expect(s.byPid.get(1)).toBe(10);
});

test("cpuSample: a process started since the last poll counts all its time; a reused pid (time went down) counts as new; an exited one adds nothing (review: Important 1)", () => {
  const s = cpuSample({ at: 0, procs: procs([1, 10], [3, 99], [4, 7]) }, { at: 5000, procs: procs([1, 10], [2, 2], [3, 1]) }, 10);
  expect(s.byPid.get(2)).toBe(4);          // new: 2 s of its own in 5 s on 10 cores
  expect(s.byPid.get(3)).toBe(2);          // reused pid: its 1 s, not a negative
  expect(s.byPid.has(4)).toBe(false);      // exited between the polls
  expect(s.total).toBe(6);
});

test("cpuSample: no pid counts more than the whole interval on every core (a line ps skipped last time)", () => {
  const s = cpuSample({ at: 0, procs: procs([1, 0]) }, { at: 5000, procs: procs([1, 0], [2, 500]) }, 10);
  expect(s.byPid.get(2)).toBe(100);
  expect(s.total).toBe(100);
});

// ---- Sums, levels, segments ----

const P = (pid, ppid, rss = 1000, comm = "x") => [pid, { pid, ppid, rss, cpu: 0, comm }];
const term = (address, pid, fgPid, extra = {}) => ({ address, state: "live", machine: null, pid, foreground: { pid: fgPid }, parent: null, ...extra });

test("localTerminals: shell and agent pids of this computer's live terminals; sub-agents roll up to their parent", () => {
  const m = localTerminals([term("t1", 200, 300), term("t2", 210, 310, { parent: "t1" }), term("box/t9", 220, 320), term("t8", 230, 330, { machine: "box" }),
    term("t7", 240, 340, { state: "finished" })]);
  expect([...m.entries()].sort()).toEqual([[200, "t1"], [210, "t1"], [300, "t1"], [310, "t1"]].sort());
});

test("chainOwner: through a grandchild; a remote terminal's equal pid claims nothing (Review Focus 5); cycles end", () => {
  const procs = new Map([P(500, 400), P(400, 300), P(300, 200), P(200, 1), P(7, 8), P(8, 7)]);
  expect(chainOwner(500, procs, localTerminals([term("t1", 200, 300)]))).toBe("t1");
  expect(chainOwner(500, procs, localTerminals([term("box/t9", 200, 300)]))).toBe(null);
  expect(chainOwner(7, procs, new Map())).toBe(null);
});

test("byAgent: every process summed into its owner; the rest kept apart", () => {
  const procs = new Map([P(300, 200, 100000), P(400, 300, 50000), P(900, 1, 7000)]);
  const cpu = new Map([[300, 2], [400, 3], [900, 1]]);
  const { rows, rest } = byAgent(procs, cpu, localTerminals([term("t1", 200, 300)]));
  expect(rows).toEqual([{ address: "t1", cpu: 5, rss: 150000 }]);
  expect(rest).toEqual({ cpu: 1, rss: 7000 });
});

test("visibleAgents: by the tab's own measure, CPU ≥ 1% or Memory ≥ 100 MB, largest first (Review Focus 3)", () => {
  const rows = [{ address: "a", cpu: 0.2, rss: 40 * 1024 }, { address: "b", cpu: 3, rss: 10 }, { address: "c", cpu: 0, rss: 200 * 1024 }];
  expect(visibleAgents(rows, "cpu").map((r) => r.address)).toEqual(["b"]);
  expect(visibleAgents(rows, "rss").map((r) => r.address)).toEqual(["c"]);
});

test("topProcs: the n largest by CPU or memory", () => {
  const procs = new Map([P(1, 0, 10), P(2, 0, 30), P(3, 0, 20)]);
  expect(topProcs(procs, new Map([[1, 5], [3, 1]]), "cpu", 2).map((p) => p.pid)).toEqual([1, 3]);
  expect(topProcs(procs, new Map(), "rss", 2).map((p) => p.pid)).toEqual([2, 3]);
});

test("level: each threshold edge", () => {
  expect([level("cpu", 79), level("cpu", 80)]).toEqual(["ok", "warn"]);
  expect([level("mem", "normal"), level("mem", "warn"), level("mem", "critical")]).toEqual(["ok", "warn", "crit"]);
  expect([level("disk", 0.10), level("disk", 0.099), level("disk", 0.049)]).toEqual(["ok", "warn", "crit"]);
  expect([level("battery", 20), level("battery", 19), level("battery", 9)]).toEqual(["ok", "warn", "crit"]);
});

test("fmtBytes: MB below a GB, one decimal of GB above", () => {
  expect(fmtBytes(312 * 1024 * 1024)).toBe("312 MB");
  expect(fmtBytes(21.44 * 1024 ** 3)).toBe("21.4 GB");
});

test("segments: cpu, memory and disk as dots, battery; dropped battery → disk as the bar narrows; '–' before two samples", () => {
  const state = { cpu: 34.4, mem: { used: 21 * 1024 ** 3, total: 36 * 1024 ** 3, pressure: "normal" }, disk: { size: 482797652, free: 14447236 },
    battery: { onBattery: true, percent: 64 } };
  const ids = (w) => segments(state, w).map((s) => s.id);
  expect(segments(state, 1200)).toEqual([
    { id: "cpu", text: "34%", level: "ok", tip: "CPU 34%. Click for details." },
    { id: "mem", dots: 8, lit: 9, level: "ok", tip: "Memory 58% (normal). Click for details." },
    { id: "disk", dots: 8, lit: 16, level: "crit", tip: "Disk 97% used. Click for details." },
    { id: "battery", text: "64%", level: "ok", tip: "Battery 64%" }]);
  expect(ids(1000)).toEqual(["cpu", "mem", "disk"]);
  expect(ids(800)).toEqual(["cpu", "mem"]);
  expect(segments(state, 700).find((s) => s.id === "mem")).toEqual(segments(state, 1200).find((s) => s.id === "mem")); // dots at every width
  const lit = (st) => segments({ ...state, ...st }, 1200).filter((s) => s.dots).map((s) => s.lit);
  expect(lit({ mem: { used: 0, total: 16, pressure: "normal" }, disk: { size: 100, free: 50 } })).toEqual([0, 8]); // 16 dots, lit by the share used
  expect(lit({ mem: { used: 16, total: 16, pressure: "critical" }, disk: { size: 100, free: 100 } })).toEqual([16, 0]);
  expect(segments({ ...state, mem: { ...state.mem, pressure: "warn" } }, 1200)[1].level).toBe("warn"); // memory's colour: pressure, as before
expect(segments({ ...state, cpu: null }, 1200)[0].text).toBe("–");
  expect(segments({ ...state, battery: { onBattery: false, percent: 100 } }, 1200).map((s) => s.id)).toEqual(["cpu", "mem", "disk"]);
  expect(segments({ cpu: null, mem: null, disk: null, battery: null }, 1200)).toEqual([{ id: "cpu", text: "–", level: "ok", tip: "CPU: measuring…" }]);
});

test("worktreePaths: every worktree's path from git worktree list --porcelain, bare entries skipped", () => {
  const text = "worktree /w/app\nHEAD 1a2b\nbranch refs/heads/main\n\nworktree /w/app/.claude/worktrees/x y\nHEAD 3c4d\nbranch refs/heads/feat\n\nworktree /w/bare.git\nbare\n";
  expect(worktreePaths(text)).toEqual(["/w/app", "/w/app/.claude/worktrees/x y"]);
  expect(worktreePaths("")).toEqual([]);
});

test("parseDu: KB from du -sk (path may hold spaces); null otherwise", () => {
  expect(parseDu("1052\t/Users/me/code/x y\n")).toBe(1052);
  expect(parseDu("")).toBe(null);
});

test("portsByPid: each pid's listening ports from lsof -F, ascending, IPv4/IPv6 once", () => {
  const m = portsByPid("p10\ncnode\nf3\nn*:5173\nf4\nn[::1]:5173\nf5\nn127.0.0.1:24678\np11\ncpg\nf6\nn127.0.0.1:5432\n");
  expect(m.get(10)).toEqual([5173, 24678]);
  expect(m.get(11)).toEqual([5432]);
  expect(portsByPid("").size).toBe(0);
});

test("splitAgents: rows by the tab's own measure (CPU ≥ 1%, Memory ≥ 100 MB); the rest's sums go to Everything else (review: Important 2)", () => {
  const rows = [{ address: "idle", cpu: 0.1, rss: 400 * 1024 }, { address: "busy", cpu: 30, rss: 50 * 1024 }];
  const cpu = splitAgents(rows, { cpu: 5, rss: 1000 }, "cpu");
  expect(cpu.shown.map((r) => r.address)).toEqual(["busy"]);
  expect(cpu.rest.cpu).toBeCloseTo(5.1, 5);           // the idle agent's CPU, so the rows add up to the headline
  const mem = splitAgents(rows, { cpu: 5, rss: 1000 }, "rss");
  expect(mem.shown.map((r) => r.address)).toEqual(["idle"]);
  expect(mem.rest.rss).toBe(1000 + 50 * 1024);
});

test("chipPort: a chip only for a port Ports has a row for, so it never closes the popup for nothing (review: Important 3)", () => {
  const rowKeys = new Set(["10:5173"]);
  expect(chipPort(10, [5173, 24678], rowKeys)).toBe(5173);
  expect(chipPort(10, [24678], rowKeys)).toBe(undefined);
  expect(chipPort(11, [5000], rowKeys)).toBe(undefined);
  expect(chipPort(10, undefined, rowKeys)).toBe(undefined);
});

// ---- The focused agent's context ----

const CLAUDE = { harness: "claude", model: "claude-opus-5-5", name: "Opus 5.5", effort: "high", used: 182000, point: 367000, window: 1000000, estimate: true, source: "autoCompactWindow 400k, less 33k" };
const OMP = { harness: "omp", model: "anthropic/claude-opus-5-5", name: "claude-opus-5-5", effort: null, used: 44000, point: 174400, window: 872000, estimate: false, source: "compaction.thresholdPercent 20%" };

test("ctxHarness: Claude Code, omp, Codex and pi, by the agent's report or the terminal's program", () => {
  expect(ctxHarness({ program: { key: "shell" } }, { app: "claude-code" })).toBe("claude");
  expect(ctxHarness({ program: { key: "omp" } }, null)).toBe("omp");
  expect(ctxHarness({ program: { key: "codex" } }, { app: "codex" })).toBe("codex");
  expect(ctxHarness({ program: { key: "pi" } }, null)).toBe("pi");
  expect(ctxHarness({ program: { key: "opencode" } }, { app: "opencode" })).toBe(null);
  expect(ctxHarness(undefined, undefined)).toBe(null);
});

test("ctxSegment: Codex and pi, exact; pi with compaction off or no window lights no dots", () => {
  const codex = { harness: "codex", model: "gpt-6.2-sol", used: 305713, point: 427500, window: 475000, estimate: false, source: "Codex's default, 90% of the window" };
  expect(ctxSegment(codex, 1200)).toMatchObject({ name: "Codex", level: "ok", line: 14 });
  expect(ctxSegment({ ...codex, used: 420000 }, 1200).level).toBe("near");
  const pi = { harness: "pi", model: "gpt-5.5", used: 71347, point: 255616, window: 272000, estimate: false, source: "pi's default, 16k below the window" };
  expect(ctxSegment(pi, 1200)).toMatchObject({ name: "Pi", line: 15 });
  expect(ctxSegment({ ...pi, point: null, source: "compaction is off (compaction.enabled: false)" }, 1200))
    .toMatchObject({ lit: 0, line: null, tip: "Where it compacts is unknown. Click for details." });
  expect(ctxSegment({ harness: "codex", error: "no Codex session file open in this pane" }, 1200))
    .toMatchObject({ name: "Codex", text: "–", level: "off", tip: "Codex: no Codex session file open in this pane" });
});

test("ctxSegment: the bar shows the dots and no figures at any width (the popup gives them); '–' only when not read", () => {
  const figures = (s) => [s.text, s.of];
  for (const c of [CLAUDE, OMP, { ...CLAUDE, point: null, window: null, source: "no window known for this model" }])
    for (const w of [1200, 900, 700]) expect(figures(ctxSegment(c, w))).toEqual([undefined, undefined]);
  expect(ctxSegment(CLAUDE, 1200)).toMatchObject({ id: "ctx", name: "Opus 5.5 · high", level: "ok" });
  expect(ctxSegment(CLAUDE, 1200).tip).toBe("~185k left before it compacts. Click for details."); // one line; the popup has the rest
  expect(ctxSegment(CLAUDE, 900).tip).toBe(ctxSegment(CLAUDE, 1200).tip);
  expect(ctxSegment(OMP, 1100)).toMatchObject({ name: "claude-opus-5-5" });
  expect(ctxSegment(OMP, 1100).tip).toBe("130k left before it compacts. Click for details."); // exact: no "~"
  expect(ctxSegment({ ...OMP, used: 200000 }, 1100).tip).toBe("0k left before it compacts. Click for details.");
  expect(ctxSegment(null, 1200)).toBe(null);
});

test("ctxSegment: dots are the window, a line at the point; lit by used / point before it, past it by the rest of the window", () => {
  const dots = (c) => { const s = ctxSegment(c, 1200); return [s.line, s.lit]; };
  expect(dots(CLAUDE)).toEqual([6, 6]); // 12 dots before the line, half lit
  expect(dots(OMP)).toEqual([3, 2]); // 6 before the line
  expect(dots({ ...OMP, used: 174000 })).toEqual([3, 5]); // the last dot before the line waits for the point
  expect(dots({ ...OMP, used: 174400 })).toEqual([3, 6]);
  expect(dots({ ...OMP, used: 200000 })).toEqual([3, 7]); // past it: 26 dots for the 697.6k after the point
  expect(dots({ ...OMP, used: 523200 })).toEqual([3, 19]);
  expect(dots({ ...OMP, used: 900000 })).toEqual([3, 32]);
  expect(ctxSegment({ ...OMP, used: 200000 }, 1200).level).toBe("crit");
  expect(dots({ ...CLAUDE, used: 370000, point: 967000, source: "the model's full window, less 33k" })).toEqual([15, 11]); // past the estimate
  expect(dots({ ...OMP, point: 10000, used: 5000 })).toEqual([1, 1]); // the line always shows
  expect(dots({ ...CLAUDE, window: null })).toEqual([null, 16]); // no window: 32 dots for the point, no line
  expect(dots({ ...CLAUDE, window: null, used: 400000 })).toEqual([null, 32]);
  expect(ctxSegment({ ...CLAUDE, window: null }, 1200).tip).toBe("~185k left before it compacts. Click for details.");
});

test("ctxSegment: the model's name in place of the agent's at every width, with its effort from WIDE", () => {
  const name = (c, w) => ctxSegment(c, w).name;
  expect([name(CLAUDE, 1100), name(CLAUDE, 1099), name(CLAUDE, 700)]).toEqual(["Opus 5.5 · high", "Opus 5.5", "Opus 5.5"]);
  expect(name(CLAUDE, 1057)).toBe("Opus 5.5");
  expect(name({ ...CLAUDE, effort: null }, 1200)).toBe("Opus 5.5");
  expect(name({ ...CLAUDE, name: null, model: null }, 1200)).toBe("Claude");
  expect(name({ ...CLAUDE, point: null, window: null, source: "no window known for this model" }, 1200)).toBe("Opus 5.5 · high");
});

test("ctxSegment: not read is no dots lit, '–', dim, with the reason", () => {
  expect(ctxSegment({ harness: "omp", error: "no ~/.omp/agent/terminal-sessions/<tty> for this pane" }, 1200))
    .toEqual({ id: "ctx", name: "OMP", lit: 0, text: "–", level: "off", tip: "OMP: no ~/.omp/agent/terminal-sessions/<tty> for this pane" });
});

test("ctxSegment: yellow from 80% of the point, orange from 95% up to it, red past it; an estimate too", () => {
  const at = (c, share) => ctxSegment({ ...c, used: Math.round(c.point * share) }, 1200).level;
  for (const c of [OMP, CLAUDE]) {
    expect([at(c, 0.79), at(c, 0.8), at(c, 0.94), at(c, 0.95), at(c, 1)]).toEqual(["ok", "warn", "warn", "near", "near"]);
    expect([at(c, 1.01), at(c, 1.5)]).toEqual(["crit", "crit"]);
  }
});

test("barSegments: context first, each behind its own switch; kept while a panel has focus; the tooltip is in the sig", () => {
  const state = { cpu: 12, mem: null, disk: null, battery: null }, ctx = { term: "t1", answer: OMP };
  const ids = (on, focus) => barSegments(on, state, ctx, focus, 1200).map((s) => s.id);
  expect(ids({ system: true, context: true }, "t1")).toEqual(["ctx", "cpu"]);
  expect(ids({ system: false, context: true }, "t1")).toEqual(["ctx"]);
  expect(ids({ system: true, context: false }, "t1")).toEqual(["cpu"]);
  expect(ids({ system: true, context: true }, null)).toEqual(["ctx", "cpu"]); // a panel or mod pane: the last figure stays
  expect(ids({ system: true, context: true }, "t2")).toEqual(["cpu"]); // another terminal, not read yet
  const sig = (answer) => JSON.stringify(barSegments({ system: true, context: true }, state, { term: "t1", answer }, "t1", 1200));
  const c = { ...OMP, used: 43600 }; // the same text as OMP's, 131k left in place of 130k
  expect([ctxSegment(c, 1200).text, ctxSegment(c, 1200).tip === ctxSegment(OMP, 1200).tip]).toEqual([ctxSegment(OMP, 1200).text, false]);
  expect(sig(OMP)).not.toBe(sig(c));
  const a = { ...OMP, used: 72800 }, b = { ...OMP, used: 72600 };
  expect(sig(a)).not.toBe(sig(b)); // same text, one dot fewer lit
  expect(ctxSegment(a, 1200).text).toBe(ctxSegment(b, 1200).text);
});

test("ctxDetail: the popup's header (harness and model), its level and what set the point", () => {
  const set_by = "modelSettings.claude-opus-5-5.autoCompactWindow in ~/.claude/settings.json";
  expect(ctxDetail({ ...CLAUDE, set_by })).toEqual({ title: "Claude Code", model: "claude-opus-5-5", level: "ok", setBy: set_by });
  expect(ctxDetail({ ...OMP, set_by: "omp's default" })).toEqual({ title: "OMP", model: "anthropic/claude-opus-5-5", level: "ok", setBy: "omp's default" });
  expect(ctxDetail({ ...OMP, used: 200000 }).level).toBe("crit");
  expect(ctxDetail({ ...CLAUDE, point: null, window: null, model: null, source: null }))
    .toEqual({ title: "Claude Code", model: "model unknown", level: "ok", setBy: "unknown" });
  // Codex and pi have no set_by: the popup shows the source, which names the key (the bar's tooltip no longer does)
  expect(ctxDetail({ ...OMP, harness: "codex", set_by: null, source: "model_auto_compact_token_limit 300k" }))
    .toMatchObject({ title: "Codex", setBy: "model_auto_compact_token_limit 300k" });
  expect(ctxDetail({ ...OMP, harness: "pi", set_by: null }).title).toBe("Pi");
});

test("ctxLegend: used with its share, left before the point, the window past it; no point: what's left in the window", () => {
  expect(ctxLegend(CLAUDE)).toEqual([["used", "Used", "182k · 50%"], ["left", "Left before it compacts", "~185k"], ["past", "Past the compaction point", "~633k"]]);
  expect(ctxLegend({ ...OMP, used: 200000 })).toEqual([["used", "Used", "200k · 115%"], ["left", "Left before it compacts", "0k"], ["past", "Past the compaction point", "698k"]]);
  expect(ctxLegend({ ...CLAUDE, point: null })).toEqual([["used", "Used", "182k"], ["left", "Left in the window", "818k"]]);
  expect(ctxLegend({ ...CLAUDE, window: null })).toEqual([["used", "Used", "182k · 50%"], ["left", "Left before it compacts", "~185k"]]);
  expect(ctxLegend({ ...CLAUDE, point: null, window: null })).toEqual([["used", "Used", "182k"]]);
});

test("ctxGrid: the popup's 4 rows of dots cut at the point; no point: used of the window, no line; neither: no grid", () => {
  expect(ctxGrid(CLAUDE)).toMatchObject({ lit: 42, line: 21 });
  expect(ctxGrid({ ...OMP, used: 200000 })).toMatchObject({ lit: 51, line: 11 }); // past it: 7 dots after the line
  expect(ctxGrid({ ...CLAUDE, point: null })).toMatchObject({ lit: 41, line: null });
  expect(ctxGrid({ ...CLAUDE, point: null, window: null })).toBe(null);
  // cols dots, a gap after each (the line adds one) and the line with its margins, inside the popup: an overfull row
  // would shrink the line away
  expect(CTX_GRID.cols * (CTX_GRID.size + CTX_GRID.gap) + 5).toBeLessThanOrEqual(560 - 48 - 10);
});

test("procsFromRows and portsFromPairs: convert sysstats.py JSON arrays into Map shapes", () => {
  const m = procsFromRows([[10, 1, 2048, 1.5, "claude"], [0, 0, 0, 0, "bad"]]);
  expect([...m.entries()]).toEqual([[10, { pid: 10, ppid: 1, rss: 2048, cpu: 1.5, comm: "claude" }]]);
  const p = portsFromPairs([[10, 8080], [10, 3000], [10, 8080], [20, 5173]]);
  expect([...p.entries()]).toEqual([[10, [3000, 8080]], [20, [5173]]]);
});

