import { test, expect } from "bun:test";
import { sections, toggles, choose } from "./lib.js";
import { decide, withoutStale } from "../side/lib.js";

const OFFER = { names: { claude: "Claude Code", opencode: "OpenCode", codex: "Codex" }, supported: ["claude", "opencode"] };
const of = (store) => (k) => store[k];
const row = (secs, id) => secs.flatMap((s) => s.rows).find((r) => r.id === id);

test("Git and Library: each switch reads its shared key and writes the flip", () => {
  const off = sections(of({}), null);
  expect(off.find((s) => s.rows.some((r) => r.id === "prs.split")).title).toBe("Git");
  expect(row(off, "prs.split")).toMatchObject({ on: false, writes: [["pr-review.split", true]] });
  expect(row(off, "skills.big")).toMatchObject({ on: false, writes: [["skills.big", true], ["skills.wsize", null]] });
  const on = sections(of({ "pr-review.split": true, "skills.big": true }), null);
  expect(row(on, "prs.split").writes).toEqual([["pr-review.split", false]]);
  expect(row(on, "skills.big").writes[0]).toEqual(["skills.big", false]);
});

test("the sidebar has no narrow size to choose: no sidebar.dots row, and an old saved sidebar.folded is neither read nor written", () => {
  for (const saved of [undefined, "rail", "dots"]) {
    const asked = [], secs = sections((k) => { asked.push(k); return { "sidebar.folded": saved }[k]; }, null), all = secs.flatMap((s) => s.rows);
    expect(all.map((r) => r.id)).not.toContain("sidebar.dots");
    expect([...asked, ...all.flatMap((r) => r.writes ?? []).map(([k]) => k)]).not.toContain("sidebar.folded");
  }
});

test("side chats: a row per harness the side mod names; only installed, supported ones switch", () => {
  const secs = sections(of({ "side.supported": OFFER, "side.harnesses": { opencode: false } }), { claude: true, opencode: true, codex: true });
  expect(row(secs, "side.claude")).toMatchObject({ name: "Claude Code", on: true });
  expect(row(secs, "side.opencode")).toMatchObject({ on: false });
  expect(row(secs, "side.codex").note).toBe("coming");
  expect(row(secs, "side.codex").writes).toBeUndefined();
  const missing = sections(of({ "side.supported": OFFER }), { claude: false });
  expect(row(missing, "side.claude")).toMatchObject({ on: false, note: "not installed" });
  expect(row(sections(of({ "side.supported": OFFER }), null), "side.claude").note).toBe("checking…");
});

test("side chats: before the side mod has said what it supports, a line instead of rows", () => {
  const side = sections(of({}), {}).find((s) => s.title === "Side chats");
  expect(side.rows).toEqual([]);
  expect(side.empty).toBeTruthy();
});

test("side chats: a flip writes only supported harnesses, and side's decide follows it", () => {
  const store = { "side.supported": OFFER, "side.harnesses": { codex: false } }, known = { claude: true, opencode: true };
  const [[key, value]] = row(sections(of(store), known), "side.claude").writes;
  expect(key).toBe("side.harnesses");
  expect(value).toEqual({ claude: false });
  expect(withoutStale(value, OFFER.supported)).toEqual(value);
  expect(decide("claude", value, OFFER.supported).action).toBe("notice");
  expect(decide("opencode", value, OFFER.supported).action).toBe("open"); // never switched: on, no chooser
  const back = row(sections(of({ ...store, "side.harnesses": value }), known), "side.claude").writes[0][1];
  expect(decide("claude", back, OFFER.supported).action).toBe("open");
});

test("toggles: the rows the keyboard walks, in drawn order", () => {
  const secs = sections(of({ "side.supported": OFFER }), { claude: true, opencode: true });
  expect(toggles(secs).map((r) => r.id)).toEqual(["agents.pattern", "agents.dots", "agents.grain", "show.inbox", "show.ports", "show.side-chats", "show.quota", "tabs.names", "status.system", "status.context", "panel.files", "panel.prs", "panel.kanban", "panel.graph", "panel.side", "panel.excalidraw", "panel.skills", "panel.usage", "prs.split", "skills.big", "side.claude", "side.opencode", "welcome"]);
});

test("quota: a row per harness quota supports; installed or available ones switch, and empty before it loads", () => {
  expect(sections(of({}), {}).find((s) => s.title === "Quota").empty).toBeTruthy();
  const qOffer = { names: { omp: "OMP", antigravity: "Antigravity", claude: "Claude Code" }, supported: ["omp", "antigravity", "claude"] };
  const secs = sections(of({ "quota.supported": qOffer, "quota.harnesses": { omp: false }, "quota.available": { antigravity: true } }), { omp: true, claude: false });
  expect(row(secs, "quota.omp")).toMatchObject({ name: "OMP", on: false, writes: [["quota.harnesses", { omp: true }]] });
  expect(row(secs, "quota.antigravity")).toMatchObject({ name: "Antigravity", on: true });
  expect(row(secs, "quota.claude")).toMatchObject({ on: false, note: "not installed" });
});

test("sub-agent history: shown only once the Agents graph offers it; 1 day, 3 days or 1 week, a week unless chosen", () => {
  expect(row(sections(of({}), null), "agents.history")).toBeUndefined();
  const r = row(sections(of({ "agent-graph.historyOffered": true }), null), "agents.history");
  expect(r).toMatchObject({ kind: "choice", value: 7 });
  expect(r.options.map((o) => o.label)).toEqual(["1 day", "3 days", "1 week"]);
  expect(r.options[1].writes).toEqual([["agent-graph.history", 3]]);
  expect(r.value).toBe(7);
  expect(row(sections(of({ "agent-graph.historyOffered": true, "agent-graph.history": 7 }), null), "agents.history").value).toBe(7);
  expect(row(sections(of({ "agent-graph.historyOffered": true, "agent-graph.history": 30 }), null), "agents.history").value).toBe(7); // the old 30 days: a week now
  expect(toggles(sections(of({ "agent-graph.historyOffered": true }), null)).map((x) => x.id)).toContain("agents.history");
});

test("background: under Agents & Canvas; seven styles, sparse dots unless chosen, the same names agent-graph draws", async () => {
  expect(row(sections(of({}), null), "agents.pattern").value).toBe("sparse");
  const r = row(sections(of({ "agent-graph.historyOffered": true }), null), "agents.pattern");
  expect(r).toMatchObject({ kind: "choice", value: "sparse", name: "Background" });
  expect(r.options.map((o) => o.label)).toEqual(["None", "Sparse dots", "Gravity", "Fading dots", "Isometric dots", "Graph paper", "Topographic"]);
  expect(r.options[2].writes).toEqual([["agent-graph.pattern", "gravity"]]);
  expect(row(sections(of({ "agent-graph.historyOffered": true, "agent-graph.pattern": "dots" }), null), "agents.pattern").value).toBe("sparse");
  expect(row(sections(of({ "agent-graph.historyOffered": true }), null), "agents.dots").name).toBe("Background strength");
  const { PATTERNS } = await import("../agent-graph/lib.js");
  expect(r.options.map((o) => o.value)).toEqual(Object.keys(PATTERNS));
});

test("grain: under Agents, Off to 25% in steps of 5, 10% unless chosen, the same default agent-graph draws", async () => {
  const r = row(sections(of({ "agent-graph.historyOffered": true }), null), "agents.grain");
  expect(r).toMatchObject({ kind: "choice", value: 10, name: "Grain" });
  expect(r.options.map((o) => o.label)).toEqual(["Off", "5%", "10%", "15%", "20%", "25%"]);
  expect(r.options[0].writes).toEqual([["agent-graph.filmGrain", 0]]);
  expect(row(sections(of({ "agent-graph.historyOffered": true, "agent-graph.filmGrain": 30 }), null), "agents.grain").value).toBe(10);
  const { grainOpacity } = await import("../agent-graph/lib.js");
  expect(grainOpacity(undefined)).toBe(0.1);
  expect(grainOpacity(0)).toBe(0);
  expect(grainOpacity(25)).toBe(0.25);
  expect(grainOpacity(30)).toBe(0.1);
});

test("dots: under Agents & Canvas; Off to 25% in steps of 5, 25% unless chosen", () => {
  expect(row(sections(of({}), null), "agents.dots").value).toBe(25);
  const r = row(sections(of({ "agent-graph.historyOffered": true }), null), "agents.dots");
  expect(r).toMatchObject({ kind: "choice", value: 25 });
  expect(r.options.map((o) => o.label)).toEqual(["Off", "5%", "10%", "15%", "20%", "25%"]);
  expect(r.options[5].writes).toEqual([["agent-graph.dots", 25]]);
  expect(row(sections(of({ "agent-graph.historyOffered": true, "agent-graph.dots": 0 }), null), "agents.dots").value).toBe(0);
  expect(row(sections(of({ "agent-graph.historyOffered": true, "agent-graph.dots": 40 }), null), "agents.dots").value).toBe(25); // past the cap
  expect(choose({ ...r, value: 25 }, 1)).toEqual([]);
});

test("choose: ←/→ step a choice, stopping at its ends; ↵ (0) goes round; a switch just flips", () => {
  const r = row(sections(of({ "agent-graph.historyOffered": true, "agent-graph.history": 7 }), null), "agents.history");
  expect(choose(r, -1)).toEqual([["agent-graph.history", 3]]);
  expect(choose(r, 1)).toEqual([]); // a week is the last
  expect(choose(r, 0)).toEqual([["agent-graph.history", 1]]); // ↵ goes round
  const sw = row(sections(of({}), null), "prs.split");
  expect(choose(sw, 0)).toEqual(sw.writes);
});

test("sidebar sizes: on while a section has a dragged size, flipping clears them; none dragged is a note", () => {
  expect(row(sections(of({ "sidebar.sized": { spaces: 300 } }), null), "sidebar.sized"))
    .toMatchObject({ on: true, writes: [["sidebar.sized", null]] });
  for (const sized of [undefined, null, {}]) {
    const r = row(sections(of({ "sidebar.sized": sized }), null), "sidebar.sized");
    expect(r).toMatchObject({ on: false, note: "none: drag a line to set one" });
    expect(r.writes).toBeUndefined();
  }
});

test("sidebar sections: Inbox, Ports, Side chats and Quota each switch, on unless switched off; a flip keeps the others", () => {
  const ids = ["inbox", "ports", "side-chats", "quota"], at = (v) => sections(of(v), null);
  expect(ids.map((id) => row(at({}), `show.${id}`).on)).toEqual([true, true, true, true]);
  expect(row(at({}), "show.ports").writes).toEqual([["sidebar.off", { ports: true }]]);
  const off = at({ "sidebar.off": { inbox: true, ports: true } });
  expect(ids.map((id) => row(off, `show.${id}`).on)).toEqual([false, false, true, true]);
  expect(row(off, "show.inbox").writes).toEqual([["sidebar.off", { inbox: false, ports: true }]]);
});

test("window: panel names are off and system stats on unless switched", () => {
  const at = (v) => sections(of(v), null);
  expect([row(at({}), "tabs.names").on, row(at({}), "status.system").on]).toEqual([false, true]);
  expect(row(at({}), "tabs.names").writes).toEqual([["tabs.names", true]]);
  expect(row(at({}), "status.system").writes).toEqual([["status.system", false]]);
  expect(row(at({ "status.system": false }), "status.system").writes).toEqual([["status.system", true]]);
});

test("window: the agent's context is on unless switched, on its own", () => {
  const at = (v) => sections(of(v), null);
  expect(row(at({ "status.system": false }), "status.context").on).toBe(true);
  expect(row(at({}), "status.context").writes).toEqual([["status.context", false]]);
  expect(row(at({ "status.context": false }), "status.context").writes).toEqual([["status.context", true]]);
});

test("Welcome: an action row that opens the welcome page and writes nothing", () => {
  const r = row(sections(of({}), null), "welcome");
  expect(r.open).toEqual(["mod.open", { name: "emergence-welcome" }]);
  expect(choose(r, 0)).toEqual([]);
});

test("top bar panels: all 8 panels default on, flipping writes tabs.off preserving other entries", () => {
  const ids = ["files", "prs", "kanban", "graph", "side", "excalidraw", "skills", "usage"];
  const at = (v) => sections(of(v), null);
  expect(ids.map((id) => row(at({}), `panel.${id}`).on)).toEqual(ids.map(() => true));
  expect(row(at({}), "panel.usage").writes).toEqual([["tabs.off", { usage: true }]]);
  const off = at({ "tabs.off": { usage: true, excalidraw: true } });
  expect(row(off, "panel.usage").on).toBe(false);
  expect(row(off, "panel.excalidraw").on).toBe(false);
  expect(row(off, "panel.files").on).toBe(true);
  expect(row(off, "panel.usage").writes).toEqual([["tabs.off", { usage: false, excalidraw: true }]]);
});
