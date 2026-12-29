// The real inbox sizing the sidebar's column at zoom 0.9, with stand-ins for Herdr's modules (mods/stand-ins.js).
// Herdr here: a fixed section is its px times the zoom, to the nearest half window px (a Retina display's pixel); the
// inbox takes the rest; each section measures itself as the mods do, round(window px / zoom).
import { test, expect, beforeEach } from "bun:test";
import { stand, colors } from "../stand-ins.js";
const { default: Inbox } = await import("./main.js");

const ZOOM = 0.9, COLUMN = 793.5; // window px the three sections share (a 900-point window)
let sizes, saved, asks, view, cx;
const drawn = (px) => Math.round(px * ZOOM * 2) / 2;
const layOut = () => {
  const heights = Object.entries(sizes).map(([id, px]) => [id, drawn(px)]);
  saved = { ...saved, ...Object.fromEntries(heights.map(([id, h]) => [`${id}.h`, Math.round(h / ZOOM)])) };
  view.ownH = Math.round((COLUMN - heights.reduce((sum, [, h]) => sum + h, 0)) / ZOOM);
};
// One frame: the inbox draws, what it asked for lands, and Herdr lays the column out. -> what it asked for
const frame = () => { asks = {}; view.render(cx); sizes = { ...sizes, ...asks }; layOut(); return asks; };
const frames = (n) => Array.from({ length: n }, frame);

beforeEach(() => {
  sizes = { spaces: 300, ports: 400 };
  saved = { "spaces.want": 300, "ports.want": 73 };
  stand.herdr = {
    layout: () => ({ id: "sidebar", size: { px: 268 }, children: Object.entries(sizes).map(([id, px]) => ({ id, size: { px } })) }),
    shared: (k) => saved[k], setShared: (k, v) => { saved = { ...saved, [k]: v }; },
    run: (cmd, a) => { if (cmd === "layout.resize") asks = { ...asks, [a.id]: a.px }; },
    theme: () => colors, settings: () => ({ zoom: ZOOM }), spaces: () => [], panes: () => [], machines: () => [], agents: () => [], terminals: () => [],
    keys: () => [], nextCommand: () => new Promise(() => {}), setAgentOrder() {},
  };
  view = Object.create(Inbox.prototype);
  cx = { notify() {}, spawn() {}, focus_handle: () => ({ is_focused: () => false, focus() {} }), timer: { every() {}, after() {} } };
  view.init({}, cx);
  layOut();
});

// No whole size for Ports gives the empty inbox its 90 here: with Ports at 491 it measures 91, and at 492 it measures 89.
// Each asked for the other, so Ports flicked between the two.
test("the column comes to rest when no whole size gives the inbox exactly what it needs", () => {
  frames(4);
  expect(frames(6)).toEqual([{}, {}, {}, {}, {}, {}]);
  expect([491, 492]).toContain(sizes.ports);
});

test("a changed Spaces want more than a pixel off is still sent", () => {
  frames(4);
  saved = { ...saved, "spaces.want": 327 };
  expect(frame()).toMatchObject({ spaces: 327 });
  frames(3);
  saved = { ...saved, "spaces.want": 300 };
  expect(frame()).toMatchObject({ spaces: 300 });
});

// A skipped pixel mustn't become where the next one is measured from: the section would be pulled back 2 px mid-drag.
for (const [id, way] of [["spaces", 1], ["spaces", -1], ["ports", 1], ["ports", -1]]) {
  test(`a drag of ${id} one pixel at a time (${way > 0 ? "taller" : "shorter"}) is never pulled back 2 px, and is saved within a pixel`, () => {
    frames(4);
    const start = sizes[id];
    for (let i = 1; i <= 9; i++) {
      const at = start + way * i; // where the pointer is
      sizes = { ...sizes, [id]: at };
      layOut();
      frames(3);
      expect(Math.abs(sizes[id] - at)).toBeLessThanOrEqual(1);
      if (i > 1) expect(Math.abs(saved["sidebar.sized"][id] - at)).toBeLessThanOrEqual(1);
    }
  });
}
