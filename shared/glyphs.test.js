import { test, expect } from "bun:test";
import { glyphs } from "./glyphs.js";

test("glyphs: modifiers as labels, keys upper-cased", () => {
  expect(glyphs("cmd-shift-a")).toBe("Win+Shift+A");
  expect(glyphs("cmd-alt-b")).toBe("Win+Alt+B");
  expect(glyphs("ctrl-j")).toBe("Ctrl+J");
  expect(glyphs("cmd-shift-/")).toBe("Win+Shift+/");
  expect(glyphs("cmd-shift-a", "macos")).toBe("⌘⇧A");
  expect(glyphs("alt-cmd-e", "macos")).toBe("⌥⌘E");
  expect(glyphs("cmd-backspace", "macos")).toBe("⌘⌫");
});
