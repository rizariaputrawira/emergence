// The real Inbox sizing the sidebar's column, with stand-ins for Herdr's modules (mods/stand-ins.js). Hidden with the
// sidebar it isn't drawn, and the same copy is drawn again when it's shown: only a size the person dragged is saved.
import { describe, test, expect, beforeEach, afterEach, setSystemTime } from "bun:test";
import { stand, colors, initCx } from "../stand-ins.js";
const { default: Inbox } = await import("./main.js");

let sizes, saved, sent, view, cx;
// run() doesn't change layout(): lands() moves the sections to what was asked, as Herdr does a little later. Each
// section shares the height it drew (".h") only when it's drawn.
const lands = (to = sent) => { sizes = { ...sizes, ...to }; sent = {}; };
const others = () => { for (const [id, px] of Object.entries(sizes)) saved[`${id}.h`] = px; };
const draw = () => view.render(cx);

beforeEach(() => {
  sizes = { spaces: 75, ports: 32, "side-chats": 0 };
  saved = { "spaces.want": 300, "ports.want": 103, "side-chats.want": 71 };
  sent = {};
  stand.herdr = {
    layout: () => ({ id: "sidebar", size: { px: 268 }, children: Object.entries(sizes).map(([id, px]) => ({ id, size: { px } })) }),
    shared: (k) => saved[k], setShared: (k, v) => { saved[k] = v; }, run: (cmd, a) => { if (cmd === "layout.resize") sent = { ...sent, [a.id]: a.px }; },
    theme: () => colors, settings: () => ({ zoom: 1 }), spaces: () => [], panes: () => [], machines: () => [], agents: () => [], terminals: () => [],
    keys: () => [], nextCommand: () => new Promise(() => {}), setAgentOrder() {},
  };
  view = Object.create(Inbox.prototype);
  cx = initCx();
  view.init({}, cx);
  view.ownH = 700;
  others();
});

test("its resizes land while it's hidden: drawn again, none is taken for a drag", () => {
  draw();
  expect(Object.keys(sent)).toEqual(["spaces", "ports", "side-chats"]);
  lands(); // hidden: not drawn
  draw(); others(); draw();
  expect(saved["sidebar.sized"]).toBeUndefined();
});

test("hidden once everything has landed, then drawn again at the same sizes: no drag, and nothing is resized", () => {
  draw(); lands(); others();
  view.ownH = 807 - sizes.spaces - sizes.ports - sizes["side-chats"]; // the column's 807, less the others
  draw(); lands(); others();
  for (let shown = 0; shown < 3; shown++) draw();
  expect(saved["sidebar.sized"]).toBeUndefined();
  expect(sent).toEqual({});
});

test("drawn again, it still knows its own sizes: the next one the person drags is saved", () => {
  draw(); lands(); // hidden, as it lands
  draw(); others();
  lands({ spaces: sizes.spaces - 40 });
  draw();
  expect(saved["sidebar.sized"]).toEqual({ spaces: sizes.spaces });
});

test("a resize that lands after the next one was asked for isn't taken for a drag", () => {
  draw();
  const first = sent.spaces;
  saved["spaces.want"] = 200;
  draw();
  expect(sent.spaces).not.toBe(first); // asked again before the first landed
  lands({ spaces: first });
  draw();
  expect(saved["sidebar.sized"]).toBeUndefined();
});

test("before Spaces has shared the height it needs, the inbox guesses: its header and room below, and 28 px a row", () => {
  delete saved["spaces.want"];
  stand.herdr.spaces = () => ["a", "b", "c"].map((id) => ({ id, name: id, tabs: [] }));
  draw();
  expect(sent.spaces).toBe(45 + 3 * 28);
});

// Folded sections (shared sidebar.folds, written by each section's heading). Here the layout can have mins; each
// section's want changes only when a test says so, as each publishes its own, a draw or more after the click.
describe("folded sections", () => {
  const COLUMN = 800, WANT = { spaces: [31, 300], ports: [73, 103], "side-chats": [41, 71] }; // folded, open
  let mins, log;
  const folds = (...ids) => { saved["sidebar.folds"] = Object.fromEntries(ids.map((id) => [id, true])); };
  const publish = () => { for (const [id, [folded, open]] of Object.entries(WANT)) saved[`${id}.want`] = saved["sidebar.folds"]?.[id] ? folded : open; };
  const asks = (id) => log.filter(([to]) => to === id).map(([, px]) => px);
  const drawn = () => { others(); view.ownH = COLUMN - sizes.spaces - sizes.ports - sizes["side-chats"]; }; // Herdr draws the sizes it has
  const draws = (n) => { for (let i = 0; i < n; i++) draw(); };
  // Each resize lands and is drawn, until nothing more is asked: what the column comes to rest at.
  const settle = () => {
    for (let i = 0; i < 12; i++) {
      sent = {};
      draw();
      if (!Object.keys(sent).length) return { ...sizes };
      lands();
      drawn();
    }
    throw new Error("it never settles");
  };
  const dragged = () => saved["sidebar.sized"];
  // Time passes. Each cx.timer.after fires when it's due, and what it asks to redraw is drawn (looks counts those).
  // Away (the sidebar hidden, or the window covered), they still fire, but nothing is drawn until a test draws it.
  let timers, redraw, looks;
  const wait = (ms, away = false) => {
    for (let end = Date.now() + ms, left = 1000; ;) {
      if (!left--) throw new Error("its looks never stop");
      const at = Math.max(Date.now(), Math.min(end, ...timers.map((t) => t.at))), due = timers.filter((t) => t.at <= at);
      setSystemTime(at);
      timers = timers.filter((t) => t.at > at);
      for (const t of due) t.fn(cx);
      if (redraw && !away) { redraw = false; looks++; draw(); }
      if (at === end && !due.length) return;
    }
  };
  const away = (ms) => wait(ms, true);
  const turnOver = () => { wait(1500); expect(timers).toEqual([]); };
  beforeEach(() => {
    mins = {};
    log = [];
    timers = [];
    redraw = false;
    looks = 0;
    setSystemTime(Date.now()); // only wait() moves the clock
    cx.timer.after = (ms, fn) => { timers = [...timers, { at: Date.now() + ms, fn }]; };
    cx.notify = () => { redraw = true; };
    publish();
    Object.assign(stand.herdr, {
      layout: () => ({ id: "sidebar", size: { px: 268 }, children: [{ id: "inbox", size: { weight: 1 }, ...("inbox" in mins && { min: mins.inbox }) },
        ...Object.entries(sizes).map(([id, px]) => ({ id, size: { px }, ...(id in mins && { min: mins[id] }) }))] }),
      run: (cmd, a) => { if (cmd === "layout.resize") { sent = { ...sent, [a.id]: a.px }; log = [...log, [a.id, a.px]]; } },
    });
    drawn();
    settle();
    log = [];
  });
  afterEach(() => { setSystemTime(); });

  describe("the column", () => {
    test("each folded section comes down to its heading; unfolded, it's all as it was", () => {
      const before = { ...sizes };
      expect(before).toEqual({ spaces: 300, "side-chats": 71, ports: 339 }); // and the empty Inbox's 90
      for (const [ids, want] of [[["spaces"], { spaces: 31, "side-chats": 71, ports: 608 }], [["side-chats"], { spaces: 300, "side-chats": 41, ports: 369 }],
        [["inbox"], { spaces: 300, "side-chats": 71, ports: 388 }], [["ports"], { ...before, ports: 73 }],
        [["spaces", "inbox", "ports", "side-chats"], { spaces: 31, "side-chats": 41, ports: 73 }]]) {
        folds(...ids); publish();
        expect(settle()).toEqual(want);
        folds(); publish();
        expect(settle()).toEqual(before);
      }
      expect(dragged()).toBeUndefined();
    });
    test("switched off, it still sizes folded sections, and its own fold takes nothing", () => {
      saved["sidebar.off"] = { inbox: true };
      folds("spaces", "inbox"); publish();
      expect(settle()).toEqual({ spaces: 31, "side-chats": 71, ports: 698 });
      expect(saved["sidebar.folds"]).toEqual({ spaces: true, inbox: true });
    });
    test("a dragged height isn't used while folded, is kept, and comes back", () => {
      const sized = { spaces: 250, ports: 200, "side-chats": 120 };
      saved["sidebar.sized"] = { ...sized };
      expect(settle()).toEqual(sized);
      folds("spaces", "ports", "side-chats"); publish();
      expect(settle()).toEqual({ spaces: 31, "side-chats": 41, ports: 73 });
      folds(); publish();
      expect(settle()).toEqual(sized);
      expect(dragged()).toEqual(sized);
    });
    test("Ports reopens to at least one full row even if its saved height is below its header and footer", () => {
      saved["sidebar.sized"] = { ports: 69 };
      saved["ports.want"] = 223;
      expect(settle().ports).toBe(103);
      folds("ports"); // even before Ports publishes its shorter height
      expect(settle().ports).toBe(73);
      folds(); publish();
      saved["ports.want"] = 223;
      expect(settle().ports).toBe(103);
      expect(dragged()).toEqual({ ports: 69 });
    });
    test("Ports with only an error has no heading: a saved fold changes nothing, its dragged height and its drags included", () => {
      saved["sidebar.sized"] = { ports: 150 };
      saved["ports.want"] = 32 + 32;
      settle();
      folds("ports");
      expect(settle().ports).toBe(150);
      lands({ ports: 180 });
      draw();
      expect(dragged()).toEqual({ ports: 180 });
    });
    test("malformed folds and the old sidebar.folded change nothing", () => {
      for (const bad of ["spaces", ["spaces"], { spaces: "yes" }, null, 1]) { saved["sidebar.folds"] = bad; draws(2); }
      delete saved["sidebar.folds"];
      for (const old of ["dots", { spaces: true, ports: true, inbox: true }]) { saved["sidebar.folded"] = old; draws(2); }
      expect([log, dragged()]).toEqual([[], undefined]);
    });
  });

  describe("a layout that won't go as low as a heading", () => {
    test("Spaces with min 60 is asked for 60, once, however many draws it takes to land, and nothing is saved", () => {
      mins.spaces = 60;
      folds("spaces"); publish();
      draws(10);
      lands({ spaces: 60 });
      draws(10); drawn(); draws(10);
      expect(asks("spaces")).toEqual([60]);
      settle();
      draws(10);
      expect([sizes.spaces, asks("spaces"), dragged()]).toEqual([60, [60], undefined]);
    });
    test("so is every other's, and the Inbox keeps its own min's room: only while folded", () => {
      const open = { ...sizes };
      Object.assign(mins, { spaces: 60, ports: 400, "side-chats": 90, inbox: 95 });
      expect(settle()).toEqual(open);
      folds("ports"); publish();
      expect(settle()).toEqual({ spaces: 239, "side-chats": 71, ports: 400 });
      folds("side-chats", "inbox"); publish();
      expect(settle()).toEqual({ spaces: 300, "side-chats": 90, ports: 315 });
      folds(); publish();
      expect([settle(), dragged()]).toEqual([open, undefined]);
    });
    test("only a number above the heading's height counts", () => {
      folds("spaces", "ports", "side-chats", "inbox"); publish();
      const folded = settle();
      for (const bad of [20, 0, -5, "600", null, NaN, Infinity, {}]) {
        mins = { spaces: bad, "side-chats": bad, ports: bad, inbox: bad };
        expect(settle()).toEqual(folded);
      }
    });
    test("a min layout() doesn't show, the resize refused: asked once, until something it depends on changes", () => {
      const refused = () => { lands({ ...sent, spaces: sizes.spaces }); drawn(); };
      folds("spaces"); publish();
      for (let i = 0; i < 10; i++) { draws(2); refused(); }
      expect([asks("spaces"), sizes.spaces, dragged()]).toEqual([[31], 300, undefined]);
      view.ownH += 50; // a taller window
      draws(5);
      expect(asks("spaces")).toEqual([31, 31]);
      mins.spaces = 60; // it shows its min after all
      draws(5);
      expect(asks("spaces")).toEqual([31, 31, 60]);
      folds(); publish(); draws(3); // unfolded and folded again: a new try
      folds("spaces"); publish(); draws(5);
      expect([asks("spaces"), dragged()]).toEqual([[31, 31, 60, 60], undefined]);
    });
    test("the same, the resize stopping at the min: the asking ends, and nothing is saved, then or once it's unfolded", () => {
      saved["sidebar.sized"] = { spaces: 250 };
      settle();
      log = [];
      const stopped = () => { lands({ ...sent, ...("spaces" in sent && { spaces: Math.max(60, sent.spaces) }) }); drawn(); };
      folds("spaces"); publish();
      for (let i = 0; i < 12; i++) { draws(3); stopped(); }
      expect([sizes.spaces, asks("spaces")]).toEqual([60, [31, 31]]); // once from where it was, once from where it stopped
      folds(); publish();
      for (let i = 0; i < 6; i++) { draws(3); stopped(); }
      expect([sizes.spaces, dragged()]).toEqual([250, { spaces: 250 }]);
    });
    test("the same, unfolded before it stops there: 60 isn't saved", () => {
      folds("spaces"); publish(); draws(2);
      folds(); publish(); draws(2);
      lands({ spaces: 60 });
      draw(); drawn(); draw();
      expect(dragged()).toBeUndefined();
      expect(settle().spaces).toBe(300);
    });
    test("an open section's resize is sent on every draw until it lands, as before", () => {
      saved["spaces.want"] = 200;
      draws(4);
      expect(asks("spaces")).toEqual([200, 200, 200, 200]);
    });
  });

  describe("drags", () => {
    test("a fold's resize that hasn't landed, over many draws, then lands: not a drag", () => {
      folds("spaces"); publish();
      draws(5);
      lands(); draws(2); drawn(); draws(2);
      expect([settle().spaces, dragged()]).toEqual([31, undefined]);
    });
    test("folded, then unfolded before either resize lands: not a drag, and the dragged height comes back", () => {
      saved["sidebar.sized"] = { spaces: 250 };
      settle();
      folds("spaces"); publish(); draws(3);
      const folding = { ...sent };
      folds(); publish(); draws(3);
      lands(folding); draws(2); // the fold's own, late
      expect(dragged()).toEqual({ spaces: 250 });
      drawn();
      expect([settle().spaces, dragged()]).toEqual([250, { spaces: 250 }]);
    });
    test("folded with a resize from before on its way, then unfolded: all three land late, and none is a drag", () => {
      saved["spaces.want"] = 200; draws(2); // asked for 200, from 300
      folds("spaces"); draws(2); // then 31
      folds(); draws(2); // then 200 again
      expect([...new Set(asks("spaces"))]).toEqual([200, 31]);
      for (const px of [200, 31, 200]) { lands({ spaces: px }); draws(2); drawn(); draw(); }
      expect(dragged()).toBeUndefined();
    });
    test("unfolding Spaces in two steps (its want comes late): neither its own steps nor Ports' are drags", () => {
      folds("spaces"); publish(); settle();
      folds(); draws(3); // spaces.want is still 31
      const first = { ...sent };
      publish(); draws(3);
      const second = { ...sent };
      expect([first.spaces, second.spaces, first.ports - second.ports]).toEqual([60, 300, 240]);
      for (const step of [first, second]) { lands(step); draws(3); }
      expect(dragged()).toBeUndefined();
      drawn();
      expect([settle().spaces, dragged()]).toEqual([300, undefined]);
    });
    test("folding Side chats in two steps: Ports, which takes its room, isn't dragged", () => {
      saved["sidebar.sized"] = { "side-chats": 120 };
      settle();
      folds("side-chats"); draws(3); // side-chats.want is still 71
      const first = { ...sent };
      publish(); draws(3);
      const second = { ...sent };
      expect([first["side-chats"], second["side-chats"], second.ports - first.ports]).toEqual([71, 41, 30]);
      for (const step of [first, second]) { lands(step); draws(3); }
      expect(dragged()).toEqual({ "side-chats": 120 });
      drawn();
      expect([settle()["side-chats"], dragged()]).toEqual([41, { "side-chats": 120 }]);
    });
    test("three folded one after the other before any resize lands: no section is dragged", () => {
      const steps = [["side-chats"], ["side-chats", "spaces"], ["side-chats", "spaces", "inbox"]].map((ids) => { folds(...ids); publish(); draws(3); return { ...sent }; });
      expect(new Set(steps.map((s) => s.ports)).size).toBe(3);
      for (const step of steps) { lands(step); draws(2); }
      drawn();
      expect([settle(), dragged()]).toEqual([{ spaces: 31, "side-chats": 41, ports: 687 }, undefined]);
    });
    test("folded and unfolded in turn while resizes are slow: Ports' sizes come back in the order they were asked for, and none is a drag", () => {
      const steps = [["spaces"], ["spaces", "side-chats"], ["spaces"]].map((ids) => { folds(...ids); publish(); draws(2); return { ...sent }; });
      expect(steps[0].ports).toBe(steps[2].ports);
      for (const step of steps) { lands(step); draws(2); drawn(); draws(2); } // at rest for a moment between each
      expect(dragged()).toBeUndefined();
    });
    test("a person drags a folded section's edge: put back each time, even from the same place, and never saved", () => {
      saved["sidebar.sized"] = { spaces: 250 };
      folds("spaces", "ports"); publish(); settle();
      wait(5000); draw(); // long after the click
      log = [];
      for (const px of [120, 180, 120, 120]) {
        lands({ spaces: px }); drawn();
        expect(settle().spaces).toBe(31);
      }
      const { ports } = sizes;
      log = [];
      lands({ ports: ports - 90 }); drawn();
      expect([settle().ports, asks("ports"), dragged()]).toEqual([ports, [ports], { spaces: 250 }]);
    });
    test("dragged, put back, and dragged to the same place again before it's drawn: asked for again, until it's at its heading", () => {
      saved["sidebar.sized"] = { spaces: 250 };
      folds("spaces"); publish(); settle(); turnOver();
      log = [];
      lands({ spaces: 120 }); drawn(); draws(2); // dragged
      lands({ spaces: 31 }); draws(2); // put back, and seen, but spaces.h still says 120
      lands({ spaces: 120 }); drawn(); draws(2); // the mouse, still down, puts it at 120 again
      expect([asks("spaces"), sent.spaces]).toEqual([[31, 31], 31]); // each asked for once, however many draws
      for (let i = 0; i < 50; i++) { wait(1000); draws(2); }
      expect(asks("spaces")).toEqual([31, 31]); // the second is on its way
      lands({ spaces: 31 }); draws(2); drawn(); draws(2);
      expect([settle().spaces, asks("spaces"), dragged()]).toEqual([31, [31, 31], { spaces: 250 }]);
    });
    test("dragged while folded, and first seen once it's unfolded: not saved", () => {
      folds("spaces"); publish(); settle();
      lands({ spaces: 120 });
      folds(); publish(); draws(2);
      expect(dragged()).toBeUndefined();
      drawn();
      expect([settle().spaces, dragged()]).toEqual([300, undefined]);
    });
    test("dragged while folded, and in layout() only after the unfold's resize was asked for: not saved", () => {
      folds("spaces"); publish(); settle();
      folds(); publish(); draws(2);
      lands({ spaces: 120 }); draws(2);
      expect(dragged()).toBeUndefined();
      drawn();
      expect([settle().spaces, dragged()]).toEqual([300, undefined]);
    });
    test("a person drags an open section's edge while another is folded: saved", () => {
      folds("spaces", "ports"); publish(); settle();
      turnOver();
      lands({ "side-chats": 110 }); draw();
      expect(dragged()).toEqual({ "side-chats": 110 });
      drawn();
      expect(settle()).toEqual({ spaces: 31, "side-chats": 110, ports: 73 });
    });
    test("in a turn (just after a fold or unfold), no section's drag is saved, and it's put back; after it, they all are", () => {
      for (const [before, after] of [[[], ["spaces"]], [["spaces"], []], [["inbox"], []], [[], ["ports"]]]) for (const id of ["spaces", "ports", "side-chats"]) {
        saved["sidebar.sized"] = undefined;
        folds(...before); publish(); settle(); turnOver();
        folds(...after); publish(); draws(2);
        lands({ [id]: sizes[id] + 37 }); draw(); // before the fold's resizes land
        expect(dragged()).toBeUndefined();
        lands(); drawn();
        const rest = settle();
        wait(500);
        lands({ [id]: rest[id] + 37 }); draws(2); // and once it's at rest, still in the turn
        expect(dragged()).toBeUndefined();
        drawn();
        expect([settle(), dragged()]).toEqual([rest, undefined]);
        turnOver();
        lands({ [id]: rest[id] + 37 }); draw();
        expect(dragged()).toEqual(after.includes(id) ? undefined : { [id]: rest[id] + 37 });
        saved["sidebar.sized"] = undefined;
        drawn(); settle();
      }
    });
    test("after a turn, a neighbour dragged to a size asked for in it is saved", () => {
      folds("spaces"); publish(); settle(); turnOver();
      log = [];
      folds(); draws(2); // spaces.want is still 31: a first step
      publish();
      const { ports } = settle();
      turnOver();
      expect([asks("ports").includes(579), ports]).toEqual([true, 339]);
      lands({ ports: 579 }); draw();
      expect(dragged()).toEqual({ ports: 579 });
    });
    test("a long window resize keeps a turn going, and drags are saved once it's over", () => {
      folds("spaces"); publish(); settle();
      folds(); publish(); settle();
      const fits = (column) => { others(); view.ownH = column - sizes.spaces - sizes.ports - sizes["side-chats"]; };
      for (let column = COLUMN; column < COLUMN + 300; column += 3) { wait(100); fits(column); draw(); lands(); fits(column); }
      expect([new Set(asks("ports")).size > 50, dragged()]).toEqual([true, undefined]);
      turnOver();
      lands({ ports: sizes.ports - 40 }); draw();
      expect(dragged()).toEqual({ ports: sizes.ports });
    });
    test("the line between an open Ports and a folded Side chats: Ports' new size is saved, Side chats is put back", () => {
      folds("side-chats"); publish();
      const { ports } = settle();
      turnOver();
      lands({ ports: ports - 60, "side-chats": 101 }); draw();
      expect(dragged()).toEqual({ ports: ports - 60 });
      drawn();
      expect([settle()["side-chats"], dragged()]).toEqual([41, { ports: ports - 60 }]);
    });
    test("just after it unfolds, its size is never saved; a second later, a drag is, seen only once or at a size asked for before", () => {
      for (const px of [260, 31]) {
        saved["sidebar.sized"] = undefined;
        folds("spaces"); publish(); settle();
        folds(); publish(); settle();
        lands({ spaces: px }); draw();
        expect(dragged()).toBeUndefined();
        drawn(); settle();
        wait(1500); // nothing is drawn meanwhile but the look booked to end the turn
        lands({ spaces: px }); draw();
        expect(dragged()).toEqual({ spaces: px });
        saved["sidebar.sized"] = undefined;
        drawn(); settle();
      }
    });
    test("folded and unfolded twice, a min layout() doesn't show: the 60 it stops at, landing after a size it's meant to be, isn't saved", () => {
      saved["spaces.want"] = 200; draws(2);
      folds("spaces"); draws(2);
      folds(); draws(2);
      lands({ spaces: 200 }); draws(2); drawn(); draws(2); // at rest, or so it looks
      lands({ spaces: 60 }); draws(2);
      expect(dragged()).toBeUndefined();
      drawn();
      expect([settle().spaces, dragged()]).toEqual([200, undefined]);
    });
    test("a resize an open section keeps asking for doesn't keep it from being dragged for good", () => {
      folds("spaces"); publish(); settle();
      folds(); publish();
      for (let i = 0; i < 20; i++) { draw(); wait(200); } // nothing lands
      draw();
      lands({ spaces: 250 }); draw();
      expect(dragged()).toEqual({ spaces: 250 });
    });
    test("folded while the sidebar is hidden, with resizes still on their way: shown much later, nothing is saved", () => {
      saved["sidebar.sized"] = { spaces: 250 };
      settle();
      saved["spaces.want"] = 290; saved["ports.want"] = 133; saved["side-chats.want"] = 101; draws(2);
      lands(); // hidden from here: nothing is drawn
      folds("spaces", "side-chats"); publish(); away(60000);
      draws(3);
      expect(dragged()).toEqual({ spaces: 250 });
      drawn();
      expect(settle()).toEqual({ spaces: 31, "side-chats": 41, ports: 638 });
      folds("side-chats"); publish(); away(60000); // hidden again, and one unfolded there (as ⌘⇧I does the Inbox)
      draws(2); drawn();
      expect([settle(), dragged()]).toEqual([{ spaces: 250, "side-chats": 41, ports: 419 }, { spaces: 250 }]);
    });
    test("a fold's two steps land while it's hidden, drawn again a minute later between them: none is a drag", () => {
      folds("spaces"); publish(); draws(3);
      const first = { ...sent };
      folds("spaces", "side-chats"); publish(); draws(3);
      const second = { ...sent };
      lands(first); away(60000); draw(); // the later ones were slower still
      lands(second); draw();
      expect(dragged()).toBeUndefined();
      drawn();
      expect([settle().ports, dragged()]).toEqual([638, undefined]);
    });
    test("hidden as one of its resizes lands, not yet drawn, with more on their way: shown much later, none is a drag", () => {
      folds("side-chats"); draws(2); // side-chats.want is still 71
      const steps = [["spaces"], ["spaces", "side-chats"]].map((ids) => { folds(...ids); publish(); draws(3); return { ...sent }; });
      expect(steps[0].ports).not.toBe(steps[1].ports);
      lands(steps[0]); draw();
      lands(steps[1]); away(60000); // hidden in between
      draws(2);
      expect(dragged()).toBeUndefined();
      drawn();
      expect([settle(), dragged()]).toEqual([{ spaces: 31, "side-chats": 41, ports: 638 }, undefined]);
    });
    test("hidden just after a late one lands, following a look that seemed at rest: shown much later, the last isn't a drag", () => {
      saved["spaces.want"] = 200; // asked for 200, then 31, then 200 again
      const steps = [[], ["spaces"], []].map((ids) => { folds(...ids); draws(2); return { ...sent }; });
      expect(steps.map((s) => s.spaces)).toEqual([200, 31, 200]);
      lands(steps[0]); draws(2); drawn(); draws(2); // at rest, or so it looks
      lands(steps[1]); draw(); // not drawn yet
      lands(steps[2]); away(60000); // hidden in between
      draws(2);
      expect(dragged()).toBeUndefined();
    });
    test("hidden after a look that seemed at rest, with the fold's own resize still on its way: shown much later, it isn't a drag", () => {
      saved["spaces.want"] = 200; draws(2); // asked for 200
      const before = { ...sent };
      folds("spaces"); draws(2); // then 31
      const folding = { ...sent };
      folds();
      lands(before); draws(2); drawn(); draws(2); // unfolded, and 200 is what it's meant to be: nothing more to ask for
      lands(folding); away(60000); // hidden in between, or the window covered: nothing says which
      draws(2);
      expect(dragged()).toBeUndefined();
      drawn();
      expect([settle().spaces, dragged()]).toEqual([200, undefined]);
    });
    test("a restart with sections already folded: the first look takes the sizes as they are, then each is put right", () => {
      saved["sidebar.sized"] = { spaces: 250, ports: 200 };
      folds("spaces", "ports"); publish();
      sizes = { spaces: 44, ports: 333, "side-chats": 90 };
      drawn();
      const { ownH } = view;
      view = Object.create(Inbox.prototype);
      view.init({}, cx);
      view.ownH = ownH;
      draws(3);
      expect(dragged()).toEqual({ spaces: 250, ports: 200 });
      lands(); drawn();
      expect(settle()).toEqual({ spaces: 31, "side-chats": 71, ports: 73 });
      expect(dragged()).toEqual({ spaces: 250, ports: 200 });
      lands({ "side-chats": 120 }); draw();
      expect(dragged()).toEqual({ spaces: 250, ports: 200, "side-chats": 120 });
    });
  });

  describe("a folded Inbox, with Ports dragged", () => {
    const inboxPx = () => COLUMN - sizes.spaces - sizes.ports - sizes["side-chats"];
    test("it's down to its heading, or its layout's higher min, and Ports has the rest; opened, Ports' dragged height comes back", () => {
      saved["sidebar.sized"] = { ports: 200 };
      const open = settle();
      expect([open, inboxPx()]).toEqual([{ spaces: 300, ports: 200, "side-chats": 71 }, 229]);
      folds("inbox"); publish();
      expect([settle(), inboxPx()]).toEqual([{ spaces: 300, ports: 388, "side-chats": 71 }, 41]);
      mins.inbox = 95;
      expect([settle(), inboxPx()]).toEqual([{ spaces: 300, ports: 334, "side-chats": 71 }, 95]);
      folds(); publish();
      expect([settle(), dragged()]).toEqual([open, { ports: 200 }]);
    });
    test("Spaces' and Side chats' dragged heights are still used; only an unfolded Ports takes the Inbox's spare room", () => {
      const sized = { spaces: 250, ports: 200, "side-chats": 120 };
      saved["sidebar.sized"] = { ...sized };
      settle();
      folds("inbox"); publish();
      expect([settle(), inboxPx()]).toEqual([{ spaces: 250, ports: 389, "side-chats": 120 }, 41]);
      folds("inbox", "ports"); publish();
      expect([settle(), inboxPx()]).toEqual([{ spaces: 250, ports: 73, "side-chats": 120 }, 357]);
      for (const want of [32, 32 + 32]) for (const ids of [["inbox"], ["inbox", "ports"]]) {
        folds(...ids); publish();
        saved["ports.want"] = want;
        expect([settle(), inboxPx()]).toEqual([{ spaces: 250, ports: 389, "side-chats": 120 }, 41]);
      }
      folds(); publish();
      expect([settle(), dragged()]).toEqual([sized, sized]);
    });
    test("switched off as well, its fold changes nothing: Ports keeps its dragged height, and its drags are saved", () => {
      saved["sidebar.sized"] = { ports: 200 };
      saved["sidebar.off"] = { inbox: true };
      const off = settle();
      folds("inbox"); publish();
      expect([settle(), off.ports]).toEqual([off, 200]);
      lands({ ports: 240 }); draw();
      expect(dragged()).toEqual({ ports: 240 });
    });
    test("Ports' top edge dragged under a folded Inbox is put back, and never saved", () => {
      for (const sized of [undefined, { ports: 200 }]) {
        saved["sidebar.sized"] = sized;
        folds("inbox"); publish();
        const { ports } = settle();
        turnOver();
        for (const px of [ports - 100, ports - 101, ports + 20]) {
          lands({ ports: px }); drawn(); draws(2);
          expect([settle().ports, inboxPx(), dragged()]).toEqual([ports, 41, sized]);
        }
        folds(); publish(); settle(); turnOver();
      }
    });
    test("dragged while the Inbox is folded, and first seen once it's open, in the turn: not saved", () => {
      saved["sidebar.sized"] = { ports: 200 };
      folds("inbox"); publish(); settle(); turnOver();
      lands({ ports: 288 });
      folds(); publish(); draws(2);
      expect(dragged()).toEqual({ ports: 200 });
      drawn();
      expect([settle().ports, dragged()]).toEqual([200, { ports: 200 }]);
    });
    test("the line between Ports and an open Side chats: only Side chats' new size is saved; Spaces' drags are saved too", () => {
      saved["sidebar.sized"] = { ports: 200 };
      folds("inbox"); publish();
      const { ports } = settle();
      turnOver();
      lands({ ports: ports - 40, "side-chats": 111 }); draw();
      expect(dragged()).toEqual({ ports: 200, "side-chats": 111 });
      drawn();
      expect([settle(), inboxPx()]).toEqual([{ spaces: 300, ports: ports - 40, "side-chats": 111 }, 41]);
      lands({ spaces: 260 }); draw();
      expect(dragged()).toEqual({ ports: 200, "side-chats": 111, spaces: 260 });
      drawn();
      expect([settle(), inboxPx()]).toEqual([{ spaces: 260, ports, "side-chats": 111 }, 41]);
    });
  });

  describe("the look booked to end a turn", () => {
    test("one drag, seen once, 1.5 s after an unfold is saved; after that one look, nothing more is booked", () => {
      folds("spaces"); publish(); settle(); turnOver();
      folds(); publish(); settle();
      looks = 0;
      wait(1500);
      expect([looks, timers]).toEqual([1, []]);
      wait(60000);
      expect(looks).toBe(1);
      lands({ spaces: 260 }); draw();
      expect(dragged()).toEqual({ spaces: 260 });
    });
    test("an idle Inbox books none, however often it's drawn, with sections folded or not, and nor does a drag", () => {
      draws(20); wait(60000);
      lands({ ports: 250 }); drawn(); draws(2); settle(); // drawn at once: no mismatch, whose own look would be booked
      expect([looks, timers, dragged()]).toEqual([0, [], { ports: 250 }]);
      folds("spaces"); publish(); settle(); turnOver();
      looks = 0;
      draws(20); wait(60000); draws(20);
      expect([looks, timers]).toEqual([0, []]);
    });
    test("never more than one at a time; a new size moves the end to 1 s after it, and the same one asked for again doesn't", () => {
      folds("spaces"); publish(); settle();
      for (let i = 0; i < 5; i++) { draws(10); expect(timers).toHaveLength(1); wait(100); }
      saved["side-chats.want"] = 101; // 500 ms in: new sizes, never landing
      draws(10);
      expect(timers).toHaveLength(1);
      for (let ms = 0; ms < 900; ms += 100) { wait(100); draws(3); expect(timers).toHaveLength(1); }
      lands({ ports: 333 }); draw(); drawn();
      expect(dragged()).toBeUndefined(); // 1.4 s after the fold, 0.9 s after the last new size
      settle();
      wait(2100);
      expect(timers).toEqual([]);
      lands({ "side-chats": 130 }); draw();
      expect(dragged()).toEqual({ "side-chats": 130 });
    });
    test("the same sizes asked for over and over don't keep a turn going", () => {
      folds("spaces"); publish(); settle(); turnOver();
      folds(); publish();
      for (let ms = 0; ms < 1200; ms += 100) { draws(3); wait(100); } // none lands
      expect(timers).toEqual([]);
      lands({ ports: 250 }); draw();
      expect(dragged()).toEqual({ ports: 250 });
    });
    test("hidden or covered for ten minutes: it fires once, unseen, and books nothing more; drawn again, the first complete fit ends the turn", () => {
      folds("spaces"); publish(); settle();
      away(600000);
      expect([timers, redraw]).toEqual([[], true]);
      redraw = false;
      lands({ ports: 480 }); draw(); // as one of the fold's own might land
      expect(dragged()).toBeUndefined();
      wait(100);
      drawn(); settle();
      expect(dragged()).toBeUndefined();
      wait(1000); // the look for that mismatch: its own, not the turn's
      expect(timers).toEqual([]);
      lands({ ports: 480 }); draw();
      expect(dragged()).toEqual({ ports: 480 });
    });
    test("a column that's never drawn as it was asked to be: the looks stop, and the turn ends", () => {
      folds("spaces"); publish();
      for (let i = 0; i < 6; i++) { draw(); lands(); wait(100); } // it lands, and no section ever shares the height it drew
      wait(5000);
      looks = 0;
      wait(600000);
      expect([looks, timers]).toEqual([0, []]);
      lands({ ports: 222 }); draw();
      expect(dragged()).toEqual({ ports: 222 });
    });
    test("the clock set back an hour in a turn: it still ends", () => {
      folds("spaces"); publish(); settle();
      setSystemTime(Date.now() - 3600000);
      timers = timers.map((t) => ({ ...t, at: t.at - 3600000 })); // Herdr's timers don't go by the clock
      wait(2500);
      expect(timers).toEqual([]);
      lands({ ports: 222 }); draw();
      expect(dragged()).toEqual({ ports: 222 });
    });
    test("covered after a look that seemed at rest, as a fold's resizes land: a minute later, none is a drag", () => {
      saved["spaces.want"] = 200; draws(2);
      const before = { ...sent };
      folds("spaces"); draws(2);
      const folding = { ...sent };
      folds();
      lands(before); draws(2); drawn(); draws(2);
      lands(folding); away(60000); draws(2); // no sidebar.shown: it was never hidden
      expect(dragged()).toBeUndefined();
    });
  });
});
