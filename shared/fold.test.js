import { test, expect } from "bun:test";
import { isFolded, withFold } from "./fold.js";

const BAD = [null, undefined, "dots", "spaces", 7, true, [], ["spaces"], Object.assign([], { spaces: true })];

test("isFolded: only true, in a plain object, is a fold", () => {
  expect(isFolded({ spaces: true }, "spaces")).toBe(true);
  expect(isFolded({ ports: true }, "ports")).toBe(true);
  expect(isFolded({ spaces: true }, "inbox")).toBe(false);
  for (const value of ["yes", "true", 1, {}, [], null, false]) expect(isFolded({ spaces: value }, "spaces")).toBe(false);
  for (const saved of BAD) expect([saved, isFolded(saved, "spaces")]).toEqual([saved, false]);
  for (const id of ["nope", "constructor", "__proto__", "toString"]) expect(isFolded({ spaces: true }, id)).toBe(false);
});

test("withFold: folds or unfolds one section, and keeps the others' folds", () => {
  expect(withFold({}, "spaces", true)).toEqual({ spaces: true });
  expect(withFold({ spaces: true, ports: true }, "inbox", true)).toEqual({ spaces: true, ports: true, inbox: true });
  expect(withFold({ spaces: true, ports: true }, "spaces", false)).toEqual({ ports: true });
  expect(withFold({ spaces: true }, "spaces", true)).toEqual({ spaces: true });
  expect(withFold({ spaces: true }, "inbox", false)).toEqual({ spaces: true });
  expect(withFold({ spaces: true }, "nope", false)).toEqual({ spaces: true });
});

test("withFold: what isn't a fold goes, and a malformed value counts as none", () => {
  expect(withFold({ spaces: "yes", inbox: 1, ports: true, unknown: null }, "inbox", true)).toEqual({ ports: true, inbox: true });
  expect(withFold({ spaces: "yes" }, "spaces", false)).toEqual({});
  for (const saved of BAD) {
    expect(withFold(saved, "ports", true)).toEqual({ ports: true });
    expect(withFold(saved, "ports", false)).toEqual({});
  }
});

test("neither changes what it's given: withFold's answer is always a new object", () => {
  for (const given of [{}, { spaces: true }, { spaces: "yes", ports: true }]) {
    const saved = Object.freeze({ ...given });
    for (const folded of [true, false]) {
      isFolded(saved, "spaces");
      expect(withFold(saved, "spaces", folded)).not.toBe(saved);
      expect(saved).toEqual(given);
    }
  }
  const list = Object.freeze(["spaces"]);
  expect(withFold(list, "ports", true)).toEqual({ ports: true });
  expect(list).toEqual(["spaces"]);
});
