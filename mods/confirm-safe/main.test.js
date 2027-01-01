// The confirm, drawn with stand-ins for Herdr's modules (mods/stand-ins.js): what a click on each button does. No Git,
// and nothing runs: run and closeOverlay are stand-ins.
import { test, expect, mock } from "bun:test";
import { stand, colors } from "../stand-ins.js";
import { byId, val, words } from "../sidebar-setup.js";

// The stand-ins keep only text, so this mod's own copy of dialog.js keeps each button's on_click, by its id. No other
// mod loads that copy, so nothing has to be put back.
const real = { ...await import("./dialog.js") }, clicks = {};
mock.module("./dialog.js", () => ({ ...real, dialogButton(t, id, label, on, danger, onClick) {
  clicks[id] = onClick;
  return real.dialogButton(t, id, label, on, danger, onClick);
} }));
const { default: ConfirmSafe } = await import("./main.js");

test("group confirmation lists literal paths and Enter cancels first", () => {
  const did = [];
  const paths = ["/repo/src", "/repo/雪 & spaces.js", "/repo/last.js"];
  stand.herdr = {
    props: () => ({ paths, action: "Delete", command: { name: "files-plus.confirm-trash-group-1" } }),
    theme: () => colors,
    home: () => "/home/me",
    setShared() {},
    closeOverlay: () => did.push("closed"),
    run: (name) => did.push(name),
  };
  const view = new ConfirmSafe();
  const cx = { focus_handle: () => ({ focus() {} }), timer: { after() {} }, stop_propagation() {} };
  view.init({}, cx);
  const tree = view.render();
  const list = byId(tree, "cs-paths");
  expect(words(list)).toEqual(paths);
  expect(list.calls.some(([name]) => name === "overflow_y_scrollbar")).toBe(true);
  expect(val(byId(tree, "cs-what"), "id")).toBeUndefined();
  view.key({ key: "enter" }, cx);
  expect(did).toEqual(["closed"]);
});

test("a double-click never confirms: each button ignores a click counted above 1; a first, late or uncounted click works", () => {
  const command = { name: "spaces-plus.delete" }, extra = { action: "Delete permanently", warn: "It loses changes.", command: { name: "spaces-plus.force-delete" } };
  // Its props, and what each button runs, left to right (null: Cancel).
  const dialogs = [[{ action: "Delete", danger: true, command }, [null, command]], [{ action: "Archive", command, extra }, [extra.command, null, command]],
    [{ action: null, danger: true, command, extra }, [extra.command, null]]]; // no action: only Cancel and the extra
  for (const [props, runs] of dialogs) for (const [i, ran] of runs.entries()) {
    // No count, or 0: a click that isn't the mouse's, such as a key's or a screen reader's.
    for (const late of [{ click_count: 1 }, { click_count: 0 }, {}, undefined]) {
      const did = [];
      stand.herdr = { props: () => props, theme: () => colors, home: () => "/home/me", setShared() {}, closeOverlay: () => did.push("closed"), run: (name) => did.push(name) };
      const view = new ConfirmSafe();
      view.init({}, { focus_handle: () => ({ focus() {} }), timer: { after() {} } });
      view.render();
      for (const n of [2, 3, 9]) clicks[`b${i}`]({ click_count: n }); // the rest of a double-click that began before the dialog opened
      expect([i, did]).toEqual([i, []]);
      clicks[`b${i}`](late);
      expect([i, late, did]).toEqual([i, late, ["closed", ...(ran ? [ran.name] : [])]]);
    }
  }
});
