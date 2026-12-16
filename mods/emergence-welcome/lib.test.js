import { test, expect } from "bun:test";
import { cards, command, setup, CARDS } from "./lib.js";

const bindings = [
  { action: "tabs-plus.attention", keys: "cmd-shift-i", section: "layout:emergence" },
  { action: "mod.open:jump", keys: "cmd-e", section: "global" },
  { action: "tabs-plus.graph", keys: "cmd-alt-a", section: "layout:emergence" }, // rebound: the card shows theirs
];

test("six cards, in D's order, each with the person's own key or none", () => {
  const c = cards(bindings, {});
  expect(c.map((x) => x.id)).toEqual(["inbox", "jump", "agents", "side", "git", "usage"]);
  expect(c.map((x) => x.key)).toEqual(["Win+Shift+I", "Win+E", "Win+Alt+A", null, null, null]);
});

test("a card is done once its id is in tried; two of six done", () => {
  const tried = { inbox: true, usage: true, stray: true };
  expect(cards(bindings, tried).filter((x) => x.done).map((x) => x.id)).toEqual(["inbox", "usage"]);
  expect(cards([], tried).filter((c) => c.done).length).toBe(2);
  expect(cards([], null).some((c) => c.done)).toBe(false);
});

test("a card's action becomes the run() call its key makes", () => {
  expect(command("mod.open:jump")).toEqual(["mod.open", { name: "jump" }]);
  expect(command("tabs-plus.usage")).toEqual(["tabs-plus.usage"]);
  expect(CARDS.every((c) => command(c.action).length >= 1)).toBe(true);
});

test("setup rows: checking, then a dot and a fix where there is one", () => {
  expect(setup(null).map((r) => r.state)).toEqual(["checking", "checking", "checking"]);
  const rows = setup({ gh: true, dot: false, theme: "default" });
  expect(rows.map((r) => [r.id, r.state])).toEqual([["gh", "ok"], ["dot", "missing"], ["theme", "off"]]);
  expect(rows.find((r) => r.id === "dot").note).toContain("Install Graphviz for agents’ drawings.");
  expect(rows.find((r) => r.id === "theme").fix).toEqual(["app.theme", { name: "emergence" }]);
  expect(setup({ gh: true, dot: true, theme: "emergence" }).every((r) => r.state === "ok" && !r.fix)).toBe(true);
});
