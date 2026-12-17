import { describe, test, expect } from "bun:test";
import { columnHeight, FOOT_H } from "./lib.js";
import { subAgents } from "./waiting.js";

test("subAgents: live agent sub-terminals agents() misses, blocked from error too; not tab agents, shells or the dead", () => {
  const terms = [
    { address: "t1", state: "live", parent: null, status: "working", program: { agent: true } },                 // a tab agent (known)
    { address: "t2", state: "live", parent: "t1", status: "blocked", title: "Wrap module", program: { agent: true, name: "Claude Code" }, cwd: "/w/orch-demo-wrap" },
    { address: "t3", state: "live", parent: "t1", status: "error", program: { agent: true }, cwd: "/w/x" },
    { address: "t4", state: "live", parent: "t1", status: "working", program: { agent: false } },                // a shell
    { address: "t5", state: "finished", parent: "t1", status: "blocked", program: { agent: true } },             // gone
    { address: "t6", state: "live", parent: "t1", status: "working", program: { agent: true }, cwd: "/w/y" },    // working: counted, no card
    { address: "t7", state: "live", parent: "t1", status: "blocked", program: { agent: false }, report: { state: "blocked" }, cwd: "/w/z" }, // reports a status: an agent, as the graph counts
  ];
  const subs = subAgents(terms, new Set(["t1"]));
  expect(subs.map((s) => [s.address, s.status])).toEqual([["t2", "blocked"], ["t3", "blocked"], ["t6", "working"], ["t7", "blocked"]]);
  expect(subs[0]).toMatchObject({ sub: true, title: "Wrap module", space_name: "orch-demo-wrap", program: { name: "Claude Code" } });
});

import { splitColumn } from "./lib.js";

test("splitColumn: Spaces as before; the inbox gets its cards (at least 90px); Ports gets the rest, at least what it needs", () => {
  // 800px column, Spaces wants 100, the inbox's cards need 150, Ports needs 94: Ports takes the slack under the cards.
  expect(splitColumn({ H: 800, spacesWant: 100, need: 150, portsMin: 94 })).toEqual({ spaces: 100, side: 0, ports: 550 });
  // A long inbox: Ports keeps only what it needs; the inbox scrolls in the rest.
  expect(splitColumn({ H: 800, spacesWant: 100, need: 900, portsMin: 94 })).toEqual({ spaces: 100, side: 0, ports: 94 });
  // A near-empty inbox still keeps its 90px.
  expect(splitColumn({ H: 800, spacesWant: 100, need: 41, portsMin: 94 })).toEqual({ spaces: 100, side: 0, ports: 610 });
  // Before the first measure: Spaces at most 285, Ports what it needs.
  expect(splitColumn({ H: 0, spacesWant: 400, need: 150, portsMin: 94 })).toEqual({ spaces: 285, side: 0, ports: 94 });
  // Spaces still gives way to the inbox (never under half of what the two share) once Ports has its share.
  expect(splitColumn({ H: 600, spacesWant: 500, need: 300, portsMin: 100 })).toEqual({ spaces: 250, side: 0, ports: 100 });
});

test("splitColumn: Side chats takes its height first; a long inbox never squeezes it; a short column floors it", () => {
  expect(splitColumn({ H: 800, spacesWant: 100, need: 150, portsMin: 94, sideWant: 101 }))
    .toEqual({ spaces: 100, side: 101, ports: 449 });
  expect(splitColumn({ H: 800, spacesWant: 100, need: 900, portsMin: 94, sideWant: 101 }))
    .toEqual({ spaces: 100, side: 101, ports: 94 }); // long inbox: Side chats keeps 101
  expect(splitColumn({ H: 350, spacesWant: 100, need: 150, portsMin: 94, sideWant: 161 }))
    .toEqual({ spaces: 60, side: 106, ports: 94 }); // short column: Side chats shrinks, the inbox keeps its 90
  expect(splitColumn({ H: 300, spacesWant: 100, need: 150, portsMin: 94, sideWant: 161 }))
    .toEqual({ spaces: 60, side: 56, ports: 94 }); // shorter: less than a row, the list scrolls; never over the inbox
  expect(splitColumn({ H: 0, spacesWant: 400, need: 150, portsMin: 94, sideWant: 101 }))
    .toEqual({ spaces: 285, side: 101, ports: 94 }); // before the first measure
});

test("splitColumn: a side chat never over-fills a column that fitted without it", () => {
  for (const portsMin of [94, 223]) for (let H = 150 + portsMin; H <= 700; H += 7) {
    const { spaces, side, ports } = splitColumn({ H, spacesWant: 100, need: 150, portsMin, sideWant: 161 });
    expect(spaces + side + ports + 90).toBeLessThanOrEqual(H); // the inbox keeps at least its 90
  }
});

import { inboxHeight } from "./lib.js";

test("inboxHeight: header, the cards (or All caught up), room under them, then Settled and its open shelf", () => {
  expect(inboxHeight({ cards: 0, cardH: 50, settled: 0, shelf: false })).toBe(41 + 32 + 14);
  expect(inboxHeight({ cards: 2, cardH: 50, settled: 0, shelf: false })).toBe(41 + (50 + 2 + 50) + 14);
  expect(inboxHeight({ cards: 1, cardH: null, settled: 0, shelf: false })).toBe(41 + 50 + 14); // before a card is measured
  expect(inboxHeight({ cards: 1, cardH: 50, settled: 3, shelf: false })).toBe(41 + 50 + 14 + 32);
  expect(inboxHeight({ cards: 1, cardH: 50, settled: 3, shelf: true })).toBe(41 + 50 + 14 + 32 + 3 * 30 + 6);
  expect(inboxHeight({ cards: 1, cardH: 50, settled: 10, shelf: true })).toBe(41 + 50 + 14 + 32 + 160 + 6); // the shelf scrolls past 160
});

test("columnHeight: the column only once every section has drawn the size it was given", () => {
  expect(columnHeight(null, [{ px: 200, shown: 200 }])).toBe(0); // before the inbox's first measure
  expect(columnHeight(300, [{ px: 200, shown: 200 }, { px: 70, shown: 70 }])).toBe(570);
  expect(columnHeight(300, [{ px: 200, shown: 201 }])).toBe(501); // a pixel of rounding (zoom) is drawn
  expect(columnHeight(300, [{ px: 200 }])).toBe(500); // not shared yet: as given
  expect(columnHeight(90, [{ px: 200, shown: 200 }, { px: 437, shown: 70 }])).toBe(null); // Ports' growth not drawn yet
  expect(columnHeight(90, [{ px: 400, shown: 300 }, { px: 70, shown: 70 }], true)).toBe(460); // the same mismatch a while on: drawn is the truth
  expect(columnHeight(300, [{ px: 0, shown: 70 }])).toBe(300); // given nothing: nothing, whatever it last shared
});

// The sidebar flickered on another computer: Ports, handed an empty inbox's slack, grew 367px; the inbox shrank in the
// same layout pass but Ports shared its new height a pass later, so the column counted 367px short, every section
// shrank, then grew back, forever. Herdr's layout here: the inbox takes the rest, the others report a pass late.
test("the column settles instead of bouncing when the others report their heights a pass late", () => {
  const T = 800, need = inboxHeight({ cards: 0, settled: 0 }), portsMin = 70, sideWant = 73;
  let px = { spaces: 285, side: 0, ports: portsMin }, shown = { ...px };
  const sizes = [];
  for (let pass = 0; pass < 8; pass++) {
    const ownH = T - px.spaces - px.side - px.ports;
    const H = columnHeight(ownH, ["spaces", "side", "ports"].map((k) => ({ px: px[k], shown: shown[k] })));
    shown = { ...px };
    if (H !== null) px = splitColumn({ H, spacesWant: 200, need, portsMin, sideWant });
    sizes.push(px.spaces);
  }
  expect(sizes.slice(-4)).toEqual([200, 200, 200, 200]);
  expect(px.spaces + px.side + px.ports + Math.max(need, 90)).toBeLessThanOrEqual(T);
});

// A column too short for what was asked (a smaller window, leaving fullscreen with Ports' old 548px): the inbox stays at
// its layout minimum (90), Herdr draws Ports shorter than asked, and that mismatch never resolves. Waiting for it would
// never refit, leaving Ports over the inbox; the same mismatch on a later pass (main.js: 300ms on) is taken as drawn.
test("a column too short for what was asked refits instead of waiting forever", () => {
  const T = 500, need = inboxHeight({ cards: 0, settled: 0 }), portsMin = 70, sideWant = 32, MIN = 90;
  let px = { spaces: 200, side: 32, ports: 548 }, shown = { ...px }, last = null;
  const layout = (px) => { // fixed sections drawn as asked, the last ones cut to leave the inbox its 90
    let room = T - MIN; const out = {};
    for (const k of ["spaces", "side", "ports"]) { out[k] = Math.max(0, Math.min(px[k], room)); room -= out[k]; }
    return out;
  };
  for (let pass = 0; pass < 8; pass++) {
    const drawnNow = layout(px), ownH = T - drawnNow.spaces - drawnNow.side - drawnNow.ports;
    const blocks = ["spaces", "side", "ports"].map((k) => ({ px: px[k], shown: shown[k] }));
    const sig = JSON.stringify(blocks);
    const H = columnHeight(ownH, blocks, sig === last);
    last = sig;
    shown = drawnNow;
    if (H !== null) px = splitColumn({ H, spacesWant: 200, need, portsMin, sideWant });
  }
  expect(px.spaces + px.side + px.ports).toBeLessThanOrEqual(T - MIN);
  expect(layout(px)).toEqual(px); // everything drawn as asked: settled
});

test("splitColumn: dragged sizes (sidebar.sized) replace a section's want; the inbox keeps its 90", () => {
  const base = { H: 800, spacesWant: 100, need: 150, portsMin: 94 };
  expect(splitColumn({ ...base, sized: { spaces: 400 } })).toEqual({ spaces: 400, side: 0, ports: 250 });
  expect(splitColumn({ ...base, sized: { ports: 300 } })).toEqual({ spaces: 100, side: 0, ports: 300 });
  expect(splitColumn({ ...base, sized: { ports: 40 } }).ports).toBe(103);
  expect(splitColumn({ ...base, sideWant: 32, sized: { "side-chats": 200 } }).side).toBe(200);
  const short = splitColumn({ ...base, H: 400, sized: { spaces: 500 } });
  expect(short.spaces).toBe(216);
  expect(short.spaces + short.side + short.ports + 90).toBeLessThanOrEqual(400);
  expect(splitColumn({ ...base, H: 0, sized: { spaces: 150 } }).spaces).toBe(150);
});

import { dragsOf } from "./lib.js";

test("dragsOf: first look adopts; an unapplied send waits; landing where asked is ours; anywhere else is a drag", () => {
  expect(dragsOf({}, { spaces: 120 })).toEqual({ drags: {}, sent: { spaces: { px: 120, from: 120, applied: true } } });
  const waiting = { spaces: { px: 300, from: 100, applied: false } };
  expect(dragsOf(waiting, { spaces: 100 })).toEqual({ drags: {}, sent: waiting });
  expect(dragsOf(waiting, { spaces: 300 })).toEqual({ drags: {}, sent: { spaces: { px: 300, from: 300, applied: true } } });
  // a drag during the wait (splitColumn never asks for more than fits, so Herdr doesn't trim our sends)
  expect(dragsOf(waiting, { spaces: 250 })).toEqual({ drags: { spaces: 250 }, sent: { spaces: { px: 250, from: 250, applied: true } } });
  const settled = { spaces: { px: 250, from: 250, applied: true } };
  expect(dragsOf(settled, { spaces: 251 }).drags).toEqual({}); // zoom's rounding
  expect(dragsOf(settled, { spaces: 320 })).toEqual({ drags: { spaces: 320 }, sent: { spaces: { px: 320, from: 320, applied: true } } });
});

test("dragsOf: the line between Ports and Side chats moves both: both are drags", () => {
  const sent = { ports: { px: 94, from: 94, applied: true }, "side-chats": { px: 71, from: 71, applied: true } };
  expect(dragsOf(sent, { ports: 60, "side-chats": 105 }).drags).toEqual({ ports: 60, "side-chats": 105 });
});

test("splitColumn: dragging to zero keeps a full Ports row and a Side chats line", () => {
  const base = { H: 800, spacesWant: 100, need: 150, portsMin: 223 };
  expect(splitColumn({ ...base, sized: { ports: 0 } }).ports).toBe(103);
  expect(splitColumn({ ...base, sideWant: 71, sized: { "side-chats": 0 } }).side).toBe(32);
});

test("dragsOf: the earlier of two resizes in flight landing is the inbox's own, not a drag", () => {
  const sent = { spaces: { px: 210, prev: 200, from: 100, applied: false } };
  expect(dragsOf(sent, { spaces: 200 }).drags).toEqual({});
});

import { resizeTo } from "./lib.js";

test("resizeTo: a size goes only when it is more than a pixel off what the layout has; a size of 0 always goes", () => {
  expect(resizeTo(414, 415)).toBe(null);
  expect(resizeTo(415, 414)).toBe(null);
  expect(resizeTo(414, 414)).toBe(null);
  expect(resizeTo(412, 414)).toBe(412);
  expect(resizeTo(466, 414)).toBe(466); // a card came or went
  expect(resizeTo(40, undefined)).toBe(40); // not laid out yet
  expect(resizeTo(0, 1)).toBe(0); // a size of 0
  // At 0.9 the inbox and Ports measured a pixel apart turn by turn, asking 415, 414, 415…: nothing is sent, Ports stays.
  let ports = 414, sends = 0;
  for (const ask of [415, 414, 415, 414, 415]) { const to = resizeTo(ask, ports); if (to !== null) { ports = to; sends++; } }
  expect({ ports, sends }).toEqual({ ports: 414, sends: 0 });
});

test("splitColumn: an empty Ports or Side chats takes no dragged room, and gets its size back once it has rows", () => {
  const at = (portsMin, sideWant) => splitColumn({ H: 800, spacesWant: 200, need: 150, portsMin, sideWant, sized: { ports: 151, "side-chats": 120 } });
  expect(at(FOOT_H, 0)).toEqual({ spaces: 200, side: 0, ports: 450 }); // Working alone, with the slack: not 151
  expect(at(101, 71)).toEqual({ spaces: 200, side: 120, ports: 151 }); // both have rows: the sizes dragged
});

import { pastInbox } from "./lib.js";
test("pastInbox: switched off, the inbox passes the keyboard on the way it was going", () => {
  expect(pastInbox("spaces")).toBe("ports.down"); // ctrl-j in Spaces
  expect(pastInbox("ports")).toBe("spaces-plus.focus"); // ctrl-k in Ports
  expect(pastInbox("side-chats")).toBe("spaces-plus.focus"); // ctrl-k there, with no ports to stop at
  expect(pastInbox(undefined)).toBe("spaces-plus.focus"); // from nowhere known: the section always there
});

test("splitColumn: the inbox switched off takes nothing: Spaces gets its rows, Ports the slack", () => {
  const base = { H: 800, portsMin: 101, sideWant: 71, inboxOff: true };
  for (const spacesWant of [200, 900]) {
    const { spaces, side, ports } = splitColumn({ ...base, spacesWant, need: 500 });
    expect({ spaces, side, total: spaces + side + ports }).toEqual({ spaces: Math.min(spacesWant, 800 - 71 - 101), side: 71, total: 800 });
  }
  const tight = splitColumn({ ...base, H: 150, spacesWant: 300, need: 500 });
  expect(tight.spaces).toBeGreaterThanOrEqual(60);
  expect(tight.spaces + tight.side + tight.ports).toBeLessThanOrEqual(161); // Spaces' 60 and Ports' 101 are the floor
});

// Folded sections (shared sidebar.folds): the wants are what each section publishes then (Spaces 31, Ports 73, Side
// chats 41), and the Inbox's need is its heading, 41.
describe("splitColumn with folded sections", () => {
  const open = { H: 800, spacesWant: 200, need: 150, portsMin: 103, sideWant: 71 };
  const FOLDED = { spaces: { spacesWant: 31 }, inbox: { need: 41 }, ports: { portsMin: 73 }, "side-chats": { sideWant: 41 } };
  const fold = (...ids) => ({ ...Object.assign({}, ...ids.map((id) => FOLDED[id])), folds: Object.fromEntries(ids.map((id) => [id, true])) });
  const ALL = fold(...Object.keys(FOLDED)), sized = { spaces: 300, ports: 250, "side-chats": 120 };

  test("each alone: it gets its heading, and only expanded Ports takes spare height", () => {
    expect(splitColumn(open)).toEqual({ spaces: 200, side: 71, ports: 379 });
    expect(splitColumn({ ...open, ...fold("spaces") })).toEqual({ spaces: 31, side: 71, ports: 548 });
    expect(splitColumn({ ...open, ...fold("inbox") })).toEqual({ spaces: 200, side: 71, ports: 488 });
    expect(splitColumn({ ...open, ...fold("ports") })).toEqual({ spaces: 200, side: 71, ports: 73 });
    expect(splitColumn({ ...open, ...fold("side-chats") })).toEqual({ spaces: 200, side: 41, ports: 409 });
  });
  test("a folded Spaces is exactly its folded height, even before Spaces shares it", () => {
    for (const spacesWant of [0, 31, 60, 900]) for (const H of [0, 200, 800]) expect(splitColumn({ ...open, H, spacesWant, folds: { spaces: true } }).spaces).toBe(31);
    for (const H of [0, 200, 800]) expect(splitColumn({ ...open, H, ...fold("spaces"), spacesFolded: 60 }).spaces).toBe(60);
  });
  test("all four: the Inbox keeps the spare height, and Ports stays compact", () => {
    expect(splitColumn({ ...open, H: 600, ...ALL })).toEqual({ spaces: 31, side: 41, ports: 73 });
    expect(splitColumn({ ...open, H: 600, ...ALL, spacesFolded: 60 })).toEqual({ spaces: 60, side: 41, ports: 73 });
  });
  test("before the first measure", () => {
    expect(splitColumn({ ...open, H: 0, ...ALL })).toEqual({ spaces: 31, side: 41, ports: 73 });
    expect(splitColumn({ ...open, H: 0, ...ALL, sized })).toEqual({ spaces: 31, side: 41, ports: 73 });
    expect(splitColumn({ ...open, H: 0, ...ALL, spacesFolded: 60 }).spaces).toBe(60);
  });
  test("a folded section's dragged height isn't used, the others' are, and nothing given is changed", () => {
    const given = Object.freeze({ ...sized });
    expect(splitColumn({ ...open, sized: given })).toEqual({ spaces: 300, side: 120, ports: 250 });
    expect(splitColumn({ ...open, sized: given, ...fold("spaces") })).toEqual({ spaces: 31, side: 120, ports: 250 });
    expect(splitColumn({ ...open, sized: given, ...fold("ports") })).toEqual({ spaces: 300, side: 120, ports: 73 });
    expect(splitColumn({ ...open, sized: given, ...fold("side-chats") })).toEqual({ spaces: 300, side: 41, ports: 250 });
    expect(splitColumn({ ...open, H: 600, sized: given, ...ALL })).toEqual({ spaces: 31, side: 41, ports: 73 });
    expect(given).toEqual(sized);
  });
  test("with the Inbox folded, Ports' dragged height isn't used either: the Inbox is its heading, or its layout's min", () => {
    const shut = { ...open, sized, ...fold("inbox") };
    expect(splitColumn(shut)).toEqual({ spaces: 300, side: 120, ports: 339 }); // and the Inbox 41
    expect(splitColumn({ ...shut, inboxFolded: 95 })).toEqual({ spaces: 300, side: 120, ports: 285 });
    expect(splitColumn({ ...shut, portsMin: 64 })).toEqual({ spaces: 300, side: 120, ports: 339 }); // only an error
    expect(splitColumn({ ...shut, portsMin: FOOT_H })).toEqual({ spaces: 300, side: 120, ports: 339 }); // no rows
    expect(splitColumn({ ...shut, ...fold("inbox", "ports") })).toEqual({ spaces: 300, side: 120, ports: 73 });
    expect(splitColumn({ ...shut, H: 0 })).toEqual({ spaces: 300, side: 120, ports: 103 }); // before the first measure: what its rows need
    expect(splitColumn({ ...shut, H: 450 })).toEqual({ spaces: 186, side: 120, ports: 103 }); // Spaces gives way first
    expect(splitColumn({ ...shut, H: 300 })).toEqual({ spaces: 60, side: 96, ports: 103 }); // then Side chats; the Inbox still has its 41
    expect(splitColumn({ ...shut, H: 190 })).toEqual({ spaces: 60, side: 0, ports: 103 }); // too short for the floors, as before
    for (const H of [0, 190, 300, 450, 800]) expect(splitColumn({ ...shut, H, inboxOff: true })).toEqual(splitColumn({ ...open, sized, H, inboxOff: true })); // switched off: as today
  });
  test("a column too short for everything: Side chats gives way first, then nothing goes under its floor", () => {
    expect(splitColumn({ ...open, H: 186, ...ALL })).toEqual({ spaces: 31, side: 41, ports: 73 }); // just fits, with the Inbox's 41
    expect(splitColumn({ ...open, H: 150, ...ALL })).toEqual({ spaces: 31, side: 5, ports: 73 });
    expect(splitColumn({ ...open, H: 140, ...ALL })).toEqual({ spaces: 31, side: 0, ports: 73 });
    expect(splitColumn({ ...open, H: 400, spacesWant: 900, ...fold("inbox") })).toEqual({ spaces: 185, side: 71, ports: 103 }); // the Inbox keeps 41, not 90
  });
  test("the Inbox both folded and switched off takes nothing, as switched off alone", () => {
    for (const H of [0, 300, 800]) expect(splitColumn({ ...open, H, inboxOff: true, ...fold("inbox") })).toEqual(splitColumn({ ...open, H, inboxOff: true }));
    expect(splitColumn({ ...open, inboxOff: true, ...fold("inbox") })).toEqual({ spaces: 200, side: 71, ports: 529 });
  });
  test("an Inbox whose block can't be as short as its heading keeps what it needs", () => {
    expect(splitColumn({ ...open, H: 600, ...fold("spaces", "inbox", "side-chats"), inboxFolded: 90 })).toEqual({ spaces: 31, side: 41, ports: 438 });
  });
  test("a malformed or false fold is none", () => {
    for (const folds of [undefined, null, "dots", "spaces", ["spaces"], { spaces: "yes", inbox: 1, ports: false }]) {
      for (const H of [0, 200, 800]) expect(splitColumn({ ...open, H, sized, folds })).toEqual(splitColumn({ ...open, H, sized }));
    }
  });
});

import { foldsShown } from "./lib.js";
test("foldsShown: a fold counts only where there's a heading to fold, and not with the Inbox switched off", () => {
  const saved = Object.freeze({ spaces: true, inbox: true, ports: true, "side-chats": true });
  expect(foldsShown(saved, { portsWant: 73, sideWant: 41, inboxOff: false })).toEqual(saved);
  expect(foldsShown(saved, { portsWant: 103, sideWant: 71, inboxOff: true })).toEqual({ spaces: true, ports: true, "side-chats": true }); // not published its folded height yet
  for (const portsWant of [0, FOOT_H, 32 + FOOT_H]) // hidden; no ports; only an error
    expect(foldsShown(saved, { portsWant, sideWant: 0, inboxOff: false })).toEqual({ spaces: true, inbox: true });
  for (const bad of [undefined, null, "dots", ["spaces"], { spaces: "yes" }]) expect(foldsShown(bad, { portsWant: 73, sideWant: 41, inboxOff: false })).toEqual({});
});

import { heightWaits } from "./lib.js";
test("heightWaits: a folded section's dragged height does, and Ports' with the Inbox folded, unless that's switched off", () => {
  const waits = (folds, inboxOff = false) => ["spaces", "ports", "side-chats"].filter((id) => heightWaits(id, folds, inboxOff));
  expect([waits({}), waits({ spaces: true, "side-chats": true }), waits({ ports: true })]).toEqual([[], ["spaces", "side-chats"], ["ports"]]);
  expect([waits({ inbox: true }), waits({ inbox: true, spaces: true }), waits({ inbox: true }, true), waits({ inbox: true, ports: true }, true)])
    .toEqual([["ports"], ["spaces", "ports"], [], ["ports"]]);
  for (const bad of [undefined, null, "inbox", ["inbox"], { inbox: "yes", ports: 1 }]) expect(waits(bad)).toEqual([]);
});

import { nextTurn, askedIn, endTurn, LANDS_MS } from "./lib.js";
test("a turn: it starts when the folds change, and ends a while after the last new size was asked for", () => {
  const first = nextTurn(undefined, { spaces: true }, 5);
  expect(first).toEqual({ folds: { spaces: true }, at: null, asked: [] }); // already folded at the start: no turn
  expect(nextTurn(first, { spaces: true }, 6)).toBe(first);
  expect([askedIn(first, "ports", 300, 6), endTurn(first, 99999)]).toEqual([first, first]);
  const turn = nextTurn(first, {}, 10);
  expect(turn).toMatchObject({ folds: {}, at: 10 });
  expect(nextTurn(turn, {}, 99999)).toBe(turn); // only endTurn ends it
  const asked = askedIn(askedIn(turn, "ports", 300, 20), "spaces", 300, 30);
  expect(asked.at).toBe(30); // the same size for another section is new
  for (const [id, px] of [["ports", 300], ["spaces", 300]]) expect(askedIn(asked, id, px, 40)).toBe(asked); // asked again on every draw while it lands
  expect(askedIn(asked, "ports", 301, 40).at).toBe(40);
  expect(turn).toEqual(nextTurn(first, {}, 10)); // nothing given is changed
  expect(nextTurn(asked, { inbox: true }, 50)).toEqual({ folds: { inbox: true }, at: 50, asked: [] });
  expect(endTurn(asked, 30 + LANDS_MS)).toBe(asked);
  expect(endTurn(asked, 31 + LANDS_MS)).toMatchObject({ folds: {}, at: null });
  expect(endTurn(asked, 29 - LANDS_MS).at).toBe(null); // the clock was set back
});
