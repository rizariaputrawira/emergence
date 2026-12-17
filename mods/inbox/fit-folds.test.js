// The real inbox and its folds, sizing a column that rounds as Herdr's does at a zoom: the model in fit.test.js (whose
// cases have nothing folded), with cards, folds, mins and a clock. Each section's want changes when a test publishes it.
import { describe, test, expect, beforeEach, afterEach, setSystemTime } from "bun:test";
import { stand, colors, initCx } from "../stand-ins.js";
import { splitColumn, inboxHeight, HEADER_H } from "./lib.js";
const { default: Inbox } = await import("./main.js");

const WANT = { spaces: [31, 250], ports: [73, 103], "side-chats": [41, 71] }; // folded, open
const IDS = Object.keys(WANT), ZOOMS = [0.9, 1, 1.2];
const OTHERS = [[], ["inbox"], ["spaces"], ["side-chats"], ["inbox", "spaces"], ["inbox", "side-chats"], ["spaces", "side-chats"], ["inbox", "spaces", "side-chats"]];
const snap = (windowPx) => Math.round(windowPx * 2) / 2;

// A sidebar whose four sections share `height` window px. At the default height, with its 5 cards, Ports has no slack:
// it's what its rows want (or, folded, its heading and Working), and every open section gets what it wants.
function sidebar({ zoom = 1, height = snap(700 * zoom), cards = 5, folded = [], sizes = {}, saved = {}, mins = {} } = {}) {
  const s = { cards, sizes: { spaces: 250, ports: 103, "side-chats": 71, ...sizes }, saved, log: [], view: Object.create(Inbox.prototype) };
  const cx = initCx(), tabs = () => Array.from({ length: s.cards }, (_, i) => ({ id: `t${i}` }));
  let coming = {};
  s.fold = (...ids) => { s.saved = { ...s.saved, "sidebar.folds": Object.fromEntries(ids.map((id) => [id, true])) }; };
  s.publish = () => { s.saved = { ...s.saved, ...Object.fromEntries(IDS.map((id) => [`${id}.want`, WANT[id][s.saved["sidebar.folds"]?.[id] ? 0 : 1]])) }; };
  s.layOut = () => {
    const drawn = IDS.map((id) => [id, snap(s.sizes[id] * zoom)]);
    s.saved = { ...s.saved, ...Object.fromEntries(drawn.map(([id, h]) => [`${id}.h`, Math.round(h / zoom)])) };
    s.view.ownH = Math.round((height - drawn.reduce((sum, [, h]) => sum + h, 0)) / zoom);
  };
  s.draw = () => s.view.render(cx);
  s.land = () => { s.sizes = { ...s.sizes, ...coming }; coming = {}; };
  s.frame = () => { const asked = s.log.length; s.draw(); s.land(); s.layOut(); return s.log.length - asked; }; // -> how many sizes it asked for
  s.frames = (n) => { for (let i = 0; i < n; i++) s.frame(); };
  s.rests = () => { for (let i = 0; i < 12 && s.frame(); i++); return s.frame() + s.frame() + s.frame() === 0; };
  s.move = (id, px) => { s.sizes = { ...s.sizes, [id]: px }; s.layOut(); };
  s.wait = (ms) => { setSystemTime(Date.now() + ms); s.frame(); };
  s.asks = (id) => s.log.filter(([to]) => to === id).map(([, px]) => px);
  // What the sums give each section, in the column as measured now (at these zooms a section measures its own px).
  s.fit = () => {
    const folds = s.saved["sidebar.folds"], min = (id) => Math.max(s.saved[`${id}.want`], (folds[id] && mins[id]) || 0);
    const H = IDS.reduce((sum, id) => sum + s.sizes[id], s.view.ownH), need = folds.inbox ? HEADER_H : inboxHeight({ cards: s.cards });
    const { side, ...fit } = splitColumn({ H, spacesWant: s.saved["spaces.want"], need, portsMin: min("ports"), sideWant: min("side-chats"),
      sized: s.saved["sidebar.sized"], folds });
    return { ...fit, "side-chats": side, portsMin: min("ports") };
  };
  // The sections at a wrong size: a folded one not exactly at its fit, or any more than a pixel off.
  s.wrong = () => {
    const fit = s.fit(), exact = (id) => s.saved["sidebar.folds"][id];
    return IDS.filter((id) => Math.abs(s.sizes[id] - fit[id]) > (exact(id) ? 0 : 1)).map((id) => [id, s.sizes[id], fit[id]]);
  };
  stand.herdr = {
    layout: () => ({ id: "sidebar", size: { px: 268 }, children: IDS.map((id) => ({ id, size: { px: s.sizes[id] }, ...(id in mins && { min: mins[id] }) })) }),
    shared: (k) => s.saved[k], setShared: (k, v) => { s.saved = { ...s.saved, [k]: v }; },
    run: (cmd, a) => { if (cmd === "layout.resize") { coming = { ...coming, [a.id]: a.px }; s.log = [...s.log, [a.id, a.px]]; } },
    theme: () => colors, settings: () => ({ zoom }), spaces: () => [{ id: "s", tabs: tabs() }], panes: () => [], machines: () => [],
    agents: () => tabs().map(({ id }) => ({ address: id, tab: id, status: "blocked" })),
    terminals: () => [], keys: () => [], nextCommand: () => new Promise(() => {}), setAgentOrder() {},
  };
  s.fold(...folded);
  s.publish();
  s.saved = { ...s.saved, ...saved };
  s.view.init({}, cx);
  s.layOut();
  return s;
}

beforeEach(() => { setSystemTime(Date.now()); }); // only wait() moves the clock
afterEach(() => { setSystemTime(); });

describe("the column comes to rest at zoom 0.9 and 1.2, with 0 to 5 cards, at 24 heights, folded:", () => {
  for (const folded of [...OTHERS, ...OTHERS.map((ids) => [...ids, "ports"])]) {
    test(folded.join(" and ") || "nothing", () => {
      const loops = [];
      for (const zoom of [0.9, 1.2]) for (let cards = 0; cards <= 5; cards++) for (let height = 780; height < 840; height += 2.5) {
        if (!sidebar({ zoom, height, cards, folded }).rests()) loops.push({ zoom, cards, height });
      }
      expect(loops).toEqual([]);
    });
  }
});

describe("a folded section a pixel off goes back to exactly its height, asked for once however often it's drawn:", () => {
  for (const zoom of ZOOMS) for (const id of IDS) for (const min of [undefined, 90]) {
    test(`${id} at zoom ${zoom}${min ? ", its node's min 90" : ""}`, () => {
      const s = sidebar({ zoom, folded: [id], mins: min ? { [id]: min } : {} }), exact = min ?? WANT[id][0];
      expect([s.rests(), s.sizes[id]]).toEqual([true, exact]);
      s.wait(1500);
      for (const off of [1, -1]) {
        s.log = [];
        s.move(id, exact + off);
        for (let i = 0; i < 5; i++) s.draw(); // on its way
        expect(s.asks(id)).toEqual([exact]);
        s.land(); s.layOut();
        expect([s.rests(), s.sizes[id], s.asks(id), s.saved["sidebar.sized"]]).toEqual([true, exact, [exact], undefined]);
      }
    });
  }
});

// More or less spare room as Inbox cards come and go must not change the folded height.
describe("a folded Ports stays exactly at its minimum as cards come and go:", () => {
  for (const zoom of ZOOMS) for (const min of [73, 90]) test(`zoom ${zoom}, minimum ${min}`, () => {
    for (let over = -2; over <= 3; over += 0.5) {
      const height = snap((min + over + WANT.spaces[1] + WANT["side-chats"][1] + inboxHeight({ cards: 2 })) * zoom);
      const s = sidebar({ zoom, height, cards: 2, folded: ["ports"], mins: { ports: min } });
      for (const cards of [2, 0, 2, 5, 2]) {
        s.cards = cards;
        for (const off of [0, 1, -1, 2, -2]) { // put there from elsewhere
          s.move("ports", s.sizes.ports + off);
          expect({ over, cards, off, rests: s.rests(), wrong: s.wrong() }).toEqual({ over, cards, off, rests: true, wrong: [] });
          expect(s.sizes.ports).toBe(min);
        }
      }
      expect([Math.min(...s.asks("ports")) >= min, s.saved["sidebar.sized"]]).toEqual([true, undefined]);
    }
  });
});

// Ports starts at 71, 2 px under its minimum of 73.
test("a folded Ports 2 px under its minimum, with spare room under a pixel, comes to rest", () => {
  const s = sidebar({ zoom: 0.9, height: 436, cards: 0, folded: ["ports"], mins: { ports: 73 }, sizes: { ports: 71 } });
  expect([s.rests(), s.wrong(), s.sizes.ports >= 73, s.saved["sidebar.sized"]]).toEqual([true, [], true, undefined]);
});

test("a folded Ports with spare room stays compact and asks for its height only once", () => {
  const s = sidebar({ cards: 0, folded: ["ports"] });
  s.rests();
  const { ports } = s.sizes;
  s.log = [];
  s.move("ports", ports + 5);
  for (let i = 0; i < 5; i++) s.draw(); // on its way
  expect([ports, s.asks("ports")]).toEqual([73, [73]]);
});

for (const zoom of ZOOMS) test(`Ports folded and unfolded next to each other fold, at zoom ${zoom}: the right sizes, then no more asks, and nothing saved`, () => {
  for (const others of OTHERS) for (const cards of [0, 2]) for (const height of [780, 785]) {
    const s = sidebar({ zoom, height, cards, folded: others });
    s.rests();
    for (const folded of [[...others, "ports"], others, [...others, "ports"]]) {
      s.fold(...folded);
      s.frames(2); // the wants come a little later
      s.publish();
      expect([s.rests(), s.wrong()]).toEqual([true, []]);
      s.log = [];
      s.wait(500); s.wait(1500); s.frames(3);
      expect([s.log, s.wrong(), s.saved["sidebar.sized"]]).toEqual([[], [], undefined]);
    }
  }
});

for (const zoom of ZOOMS) test(`folded and unfolded at zoom ${zoom}: the right sizes, then no more asks, and nothing saved`, () => {
  const s = sidebar({ zoom });
  s.rests();
  for (const folded of [["spaces"], ["spaces", "inbox"], ["inbox"], ["side-chats"], ["spaces", "side-chats"], ["ports"], []]) {
    s.fold(...folded);
    s.frames(2); // the wants come a little later
    s.publish();
    expect(s.rests()).toBe(true);
    for (const id of ["spaces", "side-chats", ...(folded.includes("ports") || !folded.length ? ["ports"] : [])]) { // else Ports has slack
      if (folded.includes(id)) expect([id, s.sizes[id]]).toEqual([id, WANT[id][0]]);
      else expect(Math.abs(s.sizes[id] - WANT[id][1])).toBeLessThanOrEqual(1);
    }
    s.wait(500); s.wait(1500);
    expect([s.rests(), s.saved["sidebar.sized"]]).toEqual([true, undefined]);
  }
});

describe("a slow drag with another section folded is never pulled back 2 px, and is saved within a pixel:", () => {
  const drag = (s, id, way, rest = s.sizes[id]) => {
    const start = s.sizes[id];
    for (let i = 1; i <= 9; i++) {
      const at = start + way * i; // where the pointer is
      s.move(id, at);
      s.frames(3);
      expect(Math.abs(s.sizes[id] - at)).toBeLessThanOrEqual(1);
      if (i > 1) expect(Math.abs((s.saved["sidebar.sized"]?.[id] ?? rest) - at)).toBeLessThanOrEqual(1); // what it would come back at
    }
  };
  for (const zoom of ZOOMS) for (const id of ["spaces", "side-chats"]) for (const way of [1, -1]) {
    test(`${id} at zoom ${zoom}, ${way > 0 ? "taller" : "shorter"}, with compact folded Ports`, () => {
      for (const cards of [0, 2]) for (const extra of [0, 0.5, 1, 1.5, 2, 2.5]) {
        const s = sidebar({ zoom, height: snap(800 * zoom) + extra, cards, folded: ["ports"], saved: { "sidebar.sized": { ports: 120 } } });
        s.rests();
        expect(s.sizes.ports).toBe(73);
        drag(s, id, way);
        expect([s.rests(), s.wrong().filter(([other]) => other === "ports").length, s.saved["sidebar.sized"].ports]).toEqual([true, 0, 120]);
      }
    });
  }
  const OTHER = { spaces: "side-chats", ports: "spaces", "side-chats": "spaces" };
  for (const zoom of ZOOMS) for (const id of IDS) for (const way of [1, -1]) {
    const folded = OTHER[id], name = `${id} at zoom ${zoom}, ${way > 0 ? "taller" : "shorter"}`;
    test(`${name}: ${folded}'s own dragged size stays as it was`, () => {
      const s = sidebar({ zoom, folded: [folded], saved: { "sidebar.sized": { [folded]: 120 } } });
      s.rests();
      drag(s, id, way);
      expect([s.saved["sidebar.sized"][folded], s.sizes[folded]]).toEqual([120, WANT[folded][0]]);
    });
    test(`${name}, just after a turn`, () => {
      const s = sidebar({ zoom });
      s.rests();
      s.fold(folded); s.frames(2); s.publish(); s.rests();
      s.wait(1100);
      drag(s, id, way);
    });
    for (const off of [1, -1]) test(`${name}, from ${off > 0 ? "a pixel over" : "a pixel under"} (from where it first came to rest, or a pixel moved after that)`, () => {
      const s = sidebar({ zoom, folded: [folded] });
      s.rests();
      const rest = s.sizes[id];
      s.move(id, rest + off); // too little to be a drag, or to be put back
      s.frames(3);
      expect(s.sizes[id]).toBe(rest + off);
      drag(s, id, way, rest);
    });
  }
});

describe("a size that's skipped leaves no trace:", () => {
  test("a drag of 2 px from a saved size a pixel short is saved", () => {
    const s = sidebar({ folded: ["side-chats"], sizes: { spaces: 249 } });
    expect([s.rests(), s.sizes.spaces, s.asks("spaces")]).toEqual([true, 249, []]);
    s.move("spaces", 251); s.frame();
    expect(s.saved["sidebar.sized"]).toEqual({ spaces: 251 });
  });
  test("it doesn't make a turn longer", () => {
    const s = sidebar();
    s.rests();
    s.fold("side-chats"); s.publish(); s.rests();
    s.saved = { ...s.saved, "spaces.want": 251 };
    s.wait(800); // a pixel more than Spaces has: skipped
    expect([s.sizes.spaces, s.asks("spaces")]).toEqual([250, []]);
    s.wait(300);
    s.move("spaces", 240); s.frame();
    expect(s.saved["sidebar.sized"]).toEqual({ spaces: 240 });
  });
  test("folding asks for the compact height before the new want comes, even with another resize on its way", () => {
    const s = sidebar({ sizes: { ports: 104 } });
    for (const want of [110, 103]) { s.saved = { ...s.saved, "ports.want": want }; s.draw(); }
    expect(s.asks("ports")).toEqual([110]); // 103 was skipped
    s.fold("ports"); s.draw();
    expect(s.asks("ports")).toEqual([110, 73]);
  });
});

for (const zoom of ZOOMS) test(`hidden and shown, or started with saved sizes, at zoom ${zoom}: nothing is saved as a drag`, () => {
  const sized = { spaces: 220, ports: 120, "side-chats": 90 };
  for (const saved of [{}, { "sidebar.sized": sized }]) for (const folded of [[], ["spaces"], ["side-chats", "inbox"]]) {
    const s = sidebar({ zoom, folded, saved, sizes: { spaces: 221, ports: 119, "side-chats": 91 } });
    expect(s.rests()).toBe(true);
    s.fold("spaces", "side-chats"); s.publish();
    s.draw(); s.land(); // hidden as they land: nothing is drawn or measured
    setSystemTime(Date.now() + 60000);
    s.fold(...folded); s.publish(); // changed while hidden
    s.layOut(); // shown
    expect([s.rests(), s.saved["sidebar.sized"]]).toEqual([true, saved["sidebar.sized"]]);
    s.wait(1500);
    expect([s.rests(), s.saved["sidebar.sized"]]).toEqual([true, saved["sidebar.sized"]]);
  }
});

test("Ports and Side chats at 1 px that should be 0 are sent 0, once", () => {
  const s = sidebar({ sizes: { spaces: 387, ports: 1, "side-chats": 1 }, saved: { "spaces.want": 450, "ports.want": 0, "side-chats.want": 0 } });
  expect([s.rests(), s.sizes, s.log]).toEqual([true, { spaces: 387, ports: 0, "side-chats": 0 }, [["ports", 0], ["side-chats", 0]]]);
});
