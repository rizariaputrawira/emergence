// System's numbers, as pure functions over recorded command output: memory, pressure, swap, disk, battery, and CPU
// from two `ps` samples. main.js runs the commands and draws; lib.test.js pins every parser and rule.
import { ctxMeter, kTok } from "./ctx-meter.js";
import { harnessOf } from "./harness.js"; // shared/harness.js

const MB = 1024 * 1024;
const PRESSURE = { 1: "normal", 2: "warn", 4: "critical" };

// ---- Parsers ----

// `vm_stat` -> page counts, at the page size its first line states (16384 on Apple silicon, not 4096).
export function parseVmStat(text) {
  const page = Number(/page size of (\d+) bytes/.exec(text ?? "")?.[1]);
  if (!page) return null;
  const pages = (label) => Number(new RegExp(`^${label}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0);
  return { page, active: pages("Pages active"), wired: pages("Pages wired down"), compressed: pages("Pages occupied by compressor") };
}

// What Activity Monitor calls used: app (active), wired and compressed memory.
export const memUsed = (vm) => (vm.active + vm.wired + vm.compressed) * vm.page;

// `sysctl -n hw.memsize hw.ncpu kern.memorystatus_vm_pressure_level` -> { total, cores, pressure }.
export function parseSysctl(text) {
  const [total, cores, level] = (text ?? "").trim().split(/\s+/).map(Number);
  if (!total || !cores) return null;
  return { total, cores, pressure: PRESSURE[level] ?? "normal" };
}

// `sysctl -n vm.swapusage` -> bytes used.
export function parseSwap(text) {
  const m = /used = ([\d.]+)([MG])/.exec(text ?? "");
  return m ? Math.round(Number(m[1]) * (m[2] === "G" ? 1024 * MB : MB)) : null;
}

// `df -k <path>` -> { size, free } in KB, from the last line (size, used, available are fields 2–4).
export function parseDf(text) {
  const last = (text ?? "").trim().split("\n").pop() ?? "";
  const f = last.trim().split(/\s+/);
  const size = Number(f[1]), free = Number(f[3]);
  return size > 0 && Number.isFinite(free) ? { size, free } : null;
}

// `pmset -g batt` -> { onBattery, percent }, or null without a battery.
export function parseBattery(text) {
  const pct = /(\d+)%/.exec(text ?? "");
  if (!pct) return null;
  return { onBattery: /'Battery Power'/.test(text), percent: Number(pct[1]) };
}

// ps's cumulative CPU time (m:ss.cc, h:mm:ss[.cc], d-hh:mm:ss) -> seconds.
export function parseCpuTime(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec((s ?? "").trim());
  if (!m) return null;
  const [, d = 0, h = 0, min, sec] = m;
  return ((Number(d) * 24 + Number(h)) * 60 + Number(min)) * 60 + Number(sec);
}

// `ps -axo pid=,ppid=,rss=,time=,comm=` -> Map pid -> { pid, ppid, rss (KB), cpu (s), comm }. comm is last: on macOS
// it's a full path that may hold spaces.
export function parseProcs(text) {
  const out = new Map();
  for (const line of (text ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    const cpu = m && parseCpuTime(m[4]);
    if (!m || cpu == null) continue;
    const pid = Number(m[1]);
    out.set(pid, { pid, ppid: Number(m[2]), rss: Number(m[3]), cpu, comm: m[5].trim() });
  }
  return out;
}

// ---- CPU ----

// CPU between two samples ({ at: ms, procs }): each pid's CPU time grown over the wall time and the cores, as a share
// of the whole machine (0–100). `ps -ax` lists every process, so a pid missing from the last sample started since,
// and all its time is this interval's (as is a reused pid's, whose time went down). One pid never counts more than the
// whole interval. Null on the first poll or when no time passed.
// ponytail: children that start and exit between two polls are never seen; `ps -S` would roll them into the parent.
export function cpuSample(prev, next, cores) {
  if (!prev || !next || next.at <= prev.at || !cores) return null;
  const capacity = ((next.at - prev.at) / 1000) * cores;
  const byPid = new Map();
  let total = 0;
  for (const [pid, p] of next.procs) {
    const before = prev.procs.get(pid);
    const grown = before && p.cpu >= before.cpu ? p.cpu - before.cpu : p.cpu;
    if (grown <= 0) continue;
    const pct = (Math.min(grown, capacity) / capacity) * 100;
    byPid.set(pid, pct);
    total += pct;
  }
  return { total: Math.min(100, total), byPid };
}

// ---- Who uses it ----

const MAX_HOPS = 64;
const GB = 1024 * MB;
const VISIBLE = { cpu: 1, rssKB: 100 * 1024 }; // a By-agent row: at least 1% CPU or 100 MB

// Shell and foreground pids of this computer's live terminals -> the top-level agent's address (a sub-agent counts for
// the agent that started it). Remote terminals carry a machine and a "<machine>/" address; their pids are another
// machine's.
export function localTerminals(terminals) {
  const local = (terminals ?? []).filter((t) => t.state === "live" && t.machine == null && !String(t.address ?? "").includes("/"));
  const out = new Map();
  for (const t of local) {
    const top = t.parent ?? t.address;
    if (t.pid) out.set(t.pid, top);
    if (t.foreground?.pid) out.set(t.foreground.pid, top);
  }
  return out;
}

// The first terminal on a process's parent chain, or null.
export function chainOwner(pid, procs, byPid) {
  const seen = new Set();
  for (let p = pid, hops = 0; p > 1 && hops < MAX_HOPS && !seen.has(p); hops++) {
    if (byPid.has(p)) return byPid.get(p);
    seen.add(p);
    p = procs.get(p)?.ppid;
  }
  return null;
}

// Every process's CPU (cpu: Map pid -> %) and memory (rss KB) summed into its owning agent; the rest apart.
export function byAgent(procs, cpu, byPid) {
  const sums = new Map(), rest = { cpu: 0, rss: 0 };
  for (const [pid, p] of procs) {
    const address = chainOwner(pid, procs, byPid), c = cpu?.get(pid) ?? 0;
    if (!address) { rest.cpu += c; rest.rss += p.rss; continue; }
    const s = sums.get(address) ?? { address, cpu: 0, rss: 0 };
    sums.set(address, { ...s, cpu: s.cpu + c, rss: s.rss + p.rss });
  }
  return { rows: [...sums.values()], rest };
}

// The rows worth showing, largest first by the tab's own measure ("cpu": ≥ 1%, "rss": ≥ 100 MB).
const worth = (r, key) => (key === "cpu" ? r.cpu >= VISIBLE.cpu : r.rss >= VISIBLE.rssKB);
export const visibleAgents = (rows, key) => rows.filter((r) => worth(r, key)).sort((a, b) => b[key] - a[key]);

// The By-agent rows for a tab, and "Everything else" with the agents left out added in, so the rows add up.
export function splitAgents(rows, rest, key) {
  const left = rows.filter((r) => !worth(r, key));
  return { shown: visibleAgents(rows, key),
    rest: left.reduce((acc, r) => ({ cpu: acc.cpu + r.cpu, rss: acc.rss + r.rss }), { ...rest }) };
}

// The port a process's chip opens: the first of its ports Ports has a row for (rowKeys: "pid:port"), else none.
export const chipPort = (pid, ports, rowKeys) => (ports ?? []).find((port) => rowKeys.has(`${pid}:${port}`));

// The n processes using the most CPU (cpu: Map pid -> %) or memory.
export function topProcs(procs, cpu, key, n = 8) {
  const value = (p) => (key === "cpu" ? cpu?.get(p.pid) ?? 0 : p.rss);
  return [...procs.values()].sort((a, b) => value(b) - value(a)).slice(0, n);
}

// ---- The bar ----

const LEVELS = {
  cpu: (v) => (v >= 80 ? "warn" : "ok"),
  mem: (v) => ({ warn: "warn", critical: "crit" })[v] ?? "ok", // memory pressure, never "used"
  disk: (v) => (v < 0.05 ? "crit" : v < 0.1 ? "warn" : "ok"), // fraction free
  battery: (v) => (v < 10 ? "crit" : v < 20 ? "warn" : "ok"),
};
export const level = (kind, value) => LEVELS[kind](value);

export const fmtBytes = (b) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.round(b / MB)} MB`);

// The status bar's widths (px) below which battery, then disk, drop out.
export const WIDE = 1100, MEDIUM = 900;

// Memory and disk as a meter of `SYS_DOTS` columns of 2 dots (ctx-dots.js draws it), lit by the share used; their
// figures are in the System popup, a click away.
const SYS_DOTS = 8;
const meter = (used, total) => ({ dots: SYS_DOTS, lit: Math.round(2 * SYS_DOTS * used / total) });

// What the bar shows: cpu ("–" until two samples), memory and disk as dots, battery (only on battery). A part whose
// command failed (null) isn't shown.
export function segments({ cpu, mem, disk, battery }, width) {
  const cpuPct = cpu == null ? null : Math.round(cpu);
  const out = [{ id: "cpu", text: cpuPct == null ? "–" : `${cpuPct}%`, level: cpuPct == null ? "ok" : level("cpu", cpu),
    tip: cpuPct == null ? "CPU: measuring…" : `CPU ${cpuPct}%. Click for details.` }];
  if (mem) {
    const pct = mem.total ? Math.round((mem.used / mem.total) * 100) : 0;
    out.push({ id: "mem", ...meter(mem.used, mem.total), level: level("mem", mem.pressure),
      tip: `Memory ${pct}% (${mem.pressure ?? "normal"}). Click for details.` });
  }
  if (disk && width >= MEDIUM) {
    const used = Math.max(0, disk.size - disk.free);
    const pct = disk.size ? Math.round((used / disk.size) * 100) : 0;
    out.push({ id: "disk", ...meter(used, disk.size), level: level("disk", disk.free / disk.size),
      tip: `Disk ${pct}% used. Click for details.` });
  }
  if (battery?.onBattery && width >= WIDE) out.push({ id: "battery", text: `${battery.percent}%`, level: level("battery", battery.percent),
    tip: `Battery ${battery.percent}%` });
  return out;
}

// ---- The focused agent's context (context.py reads it) ----

const CTX_READ = ["claude", "omp", "codex", "pi"]; // the harnesses context.py reads; OpenCode: not yet
const CTX_NAMES = { claude: "Claude", omp: "OMP", codex: "Codex", pi: "Pi" };
export const CTX_DOTS = 32; // the meter: 2 rows × 16 columns, filled column by column
export function ctxHarness(term, agent) {
  const h = harnessOf(agent?.app, term?.program?.key);
  return CTX_READ.includes(h) ? h : null;
}

// context.py's answer -> the segment: the model's name (its effort from WIDE) in place of the agent's and the meter
// (ctx-meter.js), with no figures: a click opens the popup, which gives them; a one-line tooltip. No dots, "–" and dim
// ("off") with the reason when it wasn't read.
export function ctxSegment(c, width) {
  if (!c) return null;
  const agent = CTX_NAMES[c.harness];
  if (c.error) return { id: "ctx", name: agent, lit: 0, text: "–", level: "off", tip: `${agent}: ${c.error}` };
  const seg = { id: "ctx", name: c.name ? (c.effort && width >= WIDE ? `${c.name} · ${c.effort}` : c.name) : agent, lit: 0 };
  const { short, long, win, ...meter } = ctxMeter(c, CTX_DOTS / 2, agent);
  const tip = c.point ? `${c.estimate ? "~" : ""}${kTok(Math.max(0, c.point - c.used))} left before it compacts` : "Where it compacts is unknown";
  return { ...seg, ...meter, tip: `${tip}. Click for details.` };
}

const CTX_TITLES = { claude: "Claude Code", omp: "OMP", codex: "Codex", pi: "Pi" };

// context.py's answer -> the context popup's header: the harness and model, the level (the bar's) and what set the point.
export function ctxDetail(c) {
  return { title: CTX_TITLES[c.harness], model: c.model ?? "model unknown", level: ctxSegment(c, 0).level, setBy: c.set_by ?? c.source ?? "unknown" };
}

// The popup's legend, a [kind, label, value] for each part of the grid: used (with its share of the point), what's left
// before the point and the window past it ("~" on an estimate). Without a point, what's left in the window.
export function ctxLegend(c) {
  const about = c.estimate ? "~" : "", used = ["used", "Used", c.point ? `${kTok(c.used)} · ${Math.round(100 * c.used / c.point)}%` : kTok(c.used)];
  if (!c.point) return [used, ...(c.window ? [["left", "Left in the window", kTok(Math.max(0, c.window - c.used))]] : [])];
  return [used, ["left", "Left before it compacts", `${about}${kTok(Math.max(0, c.point - c.used))}`],
    ...(c.window > c.point ? [["past", "Past the compaction point", `${about}${kTok(c.window - c.point)}`]] : [])];
}

// The popup's grid: the status bar's meter in 4 rows of slightly bigger dots, kept compact (it doesn't fill the popup).
// Without a point, the dots stand for the window, with no line; with neither, no grid.
export const CTX_GRID = { rows: 4, cols: 56, size: 5, gap: 2 };
export function ctxGrid(c) {
  const g = c.point ? c : c.window ? { ...c, point: c.window, window: null } : null;
  return g && ctxMeter(g, CTX_GRID.cols, "", CTX_GRID.rows);
}

// The bar's segments, each part behind its own switch: the context read for terminal ctx.term (kept while a panel or
// mod pane, with no terminal, has focus), then the system's.
export function barSegments({ system, context }, state, ctx, focus, width) {
  const c = context && ctx && (!focus || focus === ctx.term) ? ctxSegment(ctx.answer, width) : null;
  return [...(c ? [c] : []), ...(system ? segments(state, width) : [])];
}

// ---- The popup's Disk and ports ----

// `git worktree list --porcelain` -> every worktree's path (a bare repository has none to measure).
export function worktreePaths(text) {
  return (text ?? "").split(/\n\n+/).map((block) => ({ path: /^worktree (.+)$/m.exec(block)?.[1], bare: /^bare$/m.test(block) }))
    .filter((w) => w.path && !w.bare).map((w) => w.path);
}

// `du -sk <path>` -> KB, or null.
export function parseDu(text) {
  const m = /^(\d+)\s/.exec(text ?? "");
  return m ? Number(m[1]) : null;
}

// `lsof -nP -iTCP -sTCP:LISTEN -Fpn` -> Map pid -> its listening ports, ascending, each once.
export function portsByPid(text) {
  const out = new Map();
  let pid = 0;
  for (const line of (text ?? "").split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    const port = line[0] === "n" && pid ? Number(/:(\d+)$/.exec(line)?.[1]) : 0;
    if (port) out.set(pid, [...new Set([...(out.get(pid) ?? []), port])].sort((a, b) => a - b));
  }
  return out;
}

// sysstats.py rows [[pid, ppid, rss, cpu, comm], ...] -> Map pid -> { pid, ppid, rss, cpu, comm }.
export function procsFromRows(rows) {
  const out = new Map();
  for (const r of rows ?? []) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const pid = Number(r[0]);
    if (pid > 0) out.set(pid, { pid, ppid: Number(r[1]), rss: Number(r[2]), cpu: Number(r[3]), comm: String(r[4]) });
  }
  return out;
}

// sysstats.py pairs [[pid, port], ...] -> Map pid -> sorted unique ports[].
export function portsFromPairs(pairs) {
  const out = new Map();
  for (const pair of pairs ?? []) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const pid = Number(pair[0]), port = Number(pair[1]);
    if (pid > 0 && port > 0) out.set(pid, [...new Set([...(out.get(pid) ?? []), port])].sort((a, b) => a - b));
  }
  return out;
}
