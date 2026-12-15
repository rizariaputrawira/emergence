// The sidebar's top row with stand-ins for Herdr's modules (mods/stand-ins.js): each button runs what it names, and
// the left padding clears the Mac's traffic lights only outside full screen.
import { test, expect, beforeEach } from "bun:test";
import { stand, colors } from "../stand-ins.js";
import { byId, val } from "../sidebar-setup.js";
const { default: Brand, leftPad } = await import("./main.js");

let ran;
beforeEach(() => {
  ran = [];
  stand.clicks = {};
  stand.herdr = { theme: () => colors, window: () => ({ platform: "macos", fullscreen: false }), keys: () => [],
    run: (name, args) => ran.push([name, args]) };
});

test("search opens the picker, the sidebar button runs tabs-plus.rail", () => {
  Object.create(Brand.prototype).render();
  stand.clicks.search();
  stand.clicks["sidebar-toggle"]();
  expect(ran).toEqual([["mod.open", { name: "picker" }], ["tabs-plus.rail", undefined]]);
});

test("76 px on the left on a Mac that isn't full screen, else 14", () => {
  expect(leftPad({ platform: "macos", fullscreen: false })).toBe(76);
  expect(leftPad({ platform: "macos", fullscreen: true })).toBe(14);
  expect(leftPad({ platform: "linux", fullscreen: false })).toBe(14);
});

const FIND = "Go to a tab, space or agent", HIDE = "Hide the sidebar";
test("each button is named for a screen reader, and its tooltip adds its key when it has one", () => {
  for (const [keys, find, hide] of [[[], FIND, HIDE],
    [[{ action: "mod.open:picker", keys: "cmd-p" }, { action: "tabs-plus.rail", keys: "cmd-b" }], `${FIND} (Win+P)`, `${HIDE} (Win+B)`]]) {
    stand.herdr.keys = () => keys;
    const root = Object.create(Brand.prototype).render();
    for (const [id, name, tip] of [["search", FIND, find], ["sidebar-toggle", HIDE, hide]])
      expect([id, ...["role", "accessibility_label", "tooltip"].map((k) => val(byId(root, id), k))]).toEqual([id, "button", name, tip]);
  }
});

test("the layout's brand block is ours, and the footer is still Herdr's", async () => {
  const find = (n, id) => (n.id === id ? n : (n.children ?? []).map((c) => find(c, id)).find(Boolean));
  const layout = await Bun.file(new URL("../../layouts/emergence.json", import.meta.url)).json();
  expect(find(layout, "brand").content.mod).toBe("emergence-brand");
  expect(find(layout, "brand").size.px).toBe(46);
  expect(find(layout, "sidebar-footer").content.mod).toBe("workspace-chrome");
});
