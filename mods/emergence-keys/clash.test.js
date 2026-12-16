// A key a mod handles itself (a Keys window row with `mod`) is lost if keys.json binds it in `global` or a `layout:`
// section: a binding runs before the mod's on_key_down (RECIPE). It's fine when the mod's own `mod:<name>` section binds
// it, which wins there (Jump's ctrl-j/k over Herdr's pane.go). Checked against the repo's keys.json and the global keys
// of a Herdr 0.1.21 keys.json (its defaults, with ctrl-h/j/k/l for pane.go).
import { test, expect } from "bun:test";
import { GROUPS } from "./lib.js";

const HERDR_GLOBAL = ["cmd-+", "cmd-,", "cmd--", "cmd-/", "cmd-0", "cmd-1", "cmd-2", "cmd-3", "cmd-4", "cmd-5", "cmd-6", "cmd-7", "cmd-8",
  "cmd-9", "cmd-=", "cmd-[", "cmd-]", "cmd-alt-[", "cmd-alt-]", "cmd-alt-down", "cmd-alt-h", "cmd-alt-left", "cmd-alt-right",
  "cmd-alt-shift-down", "cmd-alt-shift-left", "cmd-alt-shift-right", "cmd-alt-shift-up", "cmd-alt-up", "cmd-b", "cmd-d", "cmd-e", "cmd-h",
  "cmd-n", "cmd-p", "cmd-q", "cmd-shift-/", "cmd-shift-[", "cmd-shift-]", "cmd-shift-b", "cmd-shift-d", "cmd-shift-enter", "cmd-shift-l",
  "cmd-shift-p", "cmd-shift-t", "cmd-shift-w", "cmd-t", "cmd-w", "ctrl-1", "ctrl-2", "ctrl-3", "ctrl-4", "ctrl-5", "ctrl-6", "ctrl-7",
  "ctrl-8", "ctrl-9", "ctrl-h", "ctrl-j", "ctrl-k", "ctrl-l", "ctrl-n", "ctrl-p", "ctrl-shift-tab", "ctrl-tab", "f2", "shift-f2"];

const MOD = { "⌘": "cmd", "⌃": "ctrl", "⌥": "alt", "⇧": "shift" }, NAMED = { "↵": "enter", "↑": "up", "↓": "down", "←": "left", "→": "right", esc: "escape", enter: "enter" };
const WORD_MOD = { win: "cmd", ctrl: "ctrl", alt: "alt", shift: "shift" };
// "cmd-shift-a" and "shift-cmd-a" alike: modifiers sorted, then the key.
const norm = (k) => { const p = k.split("-"), key = p.pop() || "-"; return [...p.sort(), key].join("-"); };
// A row's text as keystrokes: "⌘↵ · ⌃Y · [ ] · / or ⌘F" or "Win+↵ · Ctrl+Y" -> ["cmd-enter", "ctrl-y", "[", "]", "/", "cmd-f"]
export const strokes = (text) => text.split(/\s+|·/).filter((t) => t && t !== "or").map((t) => {
  if (t.includes("+")) {
    const parts = t.split("+"), raw = parts.pop() || "+";
    const mods = parts.map((m) => WORD_MOD[m.toLowerCase()] ?? m.toLowerCase());
    return norm([...mods, NAMED[raw.toLowerCase()] ?? raw.toLowerCase()].join("-"));
  }
  let i = 0; const mods = [];
  while (MOD[t[i]]) mods.push(MOD[t[i++]]);
  const key = t.slice(i);
  return norm([...mods, NAMED[key.toLowerCase()] ?? key.toLowerCase()].join("-"));
});

// -> ["jump: ctrl-y (global)", …] for each mod-handled key a global or layout binding takes first.
export function clashes(groups, keys) {
  const taken = Object.entries(keys).filter(([s]) => s === "global" || s.startsWith("layout:")).flatMap(([s, map]) => Object.keys(map).map((k) => [norm(k), s]));
  return groups.flatMap(([, list]) => list).filter(([k]) => k.mod && k.keys).flatMap(([k]) => strokes(k.keys).flatMap((s) => {
    const own = Object.keys(keys[`mod:${k.mod}`] ?? {}).map(norm);
    return own.includes(s) ? [] : taken.filter(([t]) => t === s).map(([, sec]) => `${k.mod}: ${s} (${sec})`);
  }));
}

const repoKeys = async () => JSON.parse(await Bun.file(new URL("../../keys.json", import.meta.url)).text());

test("no key a mod handles itself is taken first by a global or layout binding, the repo's or Herdr's", async () => {
  const keys = await repoKeys();
  expect(clashes(GROUPS, { ...keys, global: { ...Object.fromEntries(HERDR_GLOBAL.map((k) => [k, "herdr"])), ...keys.global } })).toEqual([]);
});

test("clashes: a global binding of a key Jump handles is caught; Jump's own section taking it is fine", () => {
  const groups = [["Jump", [[{ keys: "⌃Y · ⌘↵", mod: "jump" }, "copy · window"]]]];
  expect(clashes(groups, { global: { "ctrl-y": "x" }, "layout:emergence": { "cmd-enter": "y" } })).toEqual(["jump: ctrl-y (global)", "jump: cmd-enter (layout:emergence)"]);
  expect(clashes(groups, { global: { "ctrl-y": "x" }, "mod:jump": { "ctrl-y": "jump.copy" } })).toEqual([]);
  expect(strokes("↑ ↓ · [ ] · / or ⌘F · ⌘\\ · Esc")).toEqual(["up", "down", "[", "]", "/", "cmd-f", "cmd-\\", "escape"]);
});

test("the Keys window lists Jump's own keys", async () => {
  const jump = GROUPS.flatMap(([, list]) => list).filter(([k]) => k.mod === "jump" || k.section === "mod:jump");
  expect(jump.map(([k]) => k.keys ?? k.action)).toEqual([["jump.down", "jump.up"], "↵ · Ctrl+Enter", "Ctrl+Y · Ctrl+R", "Ctrl+O"]);
});
