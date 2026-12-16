import { describe, test, expect, beforeEach } from "bun:test";
import { stand, initCx, colors } from "../stand-ins.js";
import { byId } from "../sidebar-setup.js";

const { default: RowMenu } = await import("./main.js");

let items, ran, closed, cx;

function makeMenu() {
  const v = Object.create(RowMenu.prototype);
  v.init({}, cx);
  return v;
}

beforeEach(() => {
  items = [];
  ran = [];
  closed = [];
  cx = Object.assign(initCx(), { stop_propagation() {} });
  stand.clicks = {};
  stand.herdr = {
    props: () => ({ overlay: "ov-1", items }),
    theme: () => ({ ...colors, blocked: "#ff4444", dim: "#555555", foreground: "#ffffff", muted: "#aaaaaa" }),
    run: (...a) => ran.push(a),
    closeOverlay: (id) => closed.push(id),
    setShared: () => null,
    shared: () => undefined,
  };
});

describe("RowMenu", () => {
  test("backwards compatible with 7-element tuples and runs chosen command", () => {
    items = [
      ["Open", "files-plus.menu-open", {}, "file.svg", "↵", false, false],
      ["Delete…", "files-plus.menu-delete", {}, "trash.svg", "", true, true],
    ];
    const v = makeMenu();
    const tree = v.render();
    expect(v.at).toBe(0);
    expect(byId(tree, "rm-0")).toBeDefined();
    expect(byId(tree, "rm-1")).toBeDefined();

    stand.clicks["rm-1"]();
    expect(ran).toEqual([["files-plus.menu-delete", {}]]);
    expect(closed).toEqual(["ov-1"]);
  });

  test("skips disabled items on init, up/down navigation, and ignores click/enter on disabled", () => {
    items = [
      ["Paste", "files-plus.menu-paste", {}, "clipboard.svg", "⌘V", false, false, { disabled: true }],
      ["Copy", "files-plus.menu-copy", {}, "copy.svg", "⌘C"],
      ["Undo", "files-plus.menu-undo", {}, "undo.svg", "⌘Z", true, false, { disabled: true }],
      ["Delete Permanently…", "files-plus.menu-delete", {}, "trash-2.svg", "⇧⌘⌫", false, true, { danger: true }],
    ];
    const v = makeMenu();
    expect(v.at).toBe(1);

    const tree = v.render();
    expect(stand.clicks["rm-0"]).toBeUndefined();
    expect(stand.clicks["rm-2"]).toBeUndefined();
    expect(stand.clicks["rm-1"]).toBeDefined();
    expect(stand.clicks["rm-3"]).toBeDefined();

    // Danger item uses t.blocked
    const dangerRow = byId(tree, "rm-3");
    expect(dangerRow.calls.some(([k, val]) => k === "text_color" && val === "#ff4444")).toBe(true);

    // Down skips index 2 (disabled Undo) -> lands on 3
    const keyDown = tree.calls.find(([k]) => k === "on_key_down")[1];
    keyDown({ key: "down" }, cx);
    expect(v.at).toBe(3);

    // Down wraps past index 0 (disabled Paste) -> lands on 1
    keyDown({ key: "down" }, cx);
    expect(v.at).toBe(1);

    // Up wraps past index 0 (disabled Paste) -> lands on 3
    keyDown({ key: "up" }, cx);
    expect(v.at).toBe(3);

    // Direct choose on disabled index does nothing
    v.choose(0);
    expect(ran).toEqual([]);

    // Enter runs selected enabled item
    keyDown({ key: "enter" }, cx);
    expect(ran).toEqual([["files-plus.menu-delete", {}]]);
  });

  test("renders scrollable list with id row-menu-list, flex_none rows, and supports compact mode with explicit height", () => {
    items = [["Open", "files-plus.menu-open", {}, "file.svg", "↵", false, false]];
    const v = makeMenu();
    let tree = v.render();
    let list = byId(tree, "row-menu-list");
    expect(list).toBeDefined();
    expect(tree.calls.some(([k]) => k === "h")).toBe(false);
    expect(list.calls.some(([k]) => k === "overflow_y_scrollbar")).toBe(false);
    expect(byId(tree, "rm-0").calls.some(([k]) => k === "flex_none")).toBe(true);
    expect(byId(tree, "rm-0").calls.some(([k, val]) => k === "h" && val === 31)).toBe(true);

    stand.herdr.props = () => ({ overlay: "ov-1", items, compact: true, height: 300 });
    tree = v.render();
    list = byId(tree, "row-menu-list");
    expect(tree.calls.some(([k, val]) => k === "h" && val === 300)).toBe(true);
    expect(list.calls.some(([k]) => k === "overflow_y_scrollbar")).toBe(true);
    expect(byId(tree, "rm-0").calls.some(([k, val]) => k === "h" && val === 26)).toBe(true);
  });
});
