// Stand-ins for Herdr's modules, so a test can draw a view: import this, then the view with `await import(…)`. One set
// for every test file: bun runs them in one process, where a module mocked again doesn't gain names it lacked. Add a
// name here when a view needs one. A Scrollbar drawn is kept, by its list's id, in stand.bars. A click handler is kept by its element's id in stand.clicks (the id
// given last before on_click; a test presses it with stand.clicks[id]()). Each file sets what Herdr's functions answer, in a beforeEach: stand.herdr = { … }.
import { mock } from "bun:test";

// An element takes any call and is itself; its calls are kept in el.calls, after what made it (["svg", path]). The text
// given to a child() is kept in stand.said too, and when() draws what it adds if its condition holds, as Herdr's does.
// A size or style call given no value throws, as Herdr's does ("expected a number, got nil").
let lastId, inRows = false;
const SIZED = /^(flex_(grow|shrink)|opacity|[wh]|size|gap(_[xy])?|[pm][xytblr]?|rounded(_[tblr]{1,2})?|text_size|(min|max)_[wh]|border(_[tblrxy])?|left|top|right|bottom|line_height)$/;
const make = (...made) => {
  const calls = [made];
  const el = new Proxy(() => el, { get: (_t, k) => k === "calls" ? calls : (...a) => {
    if (inRows && /^on_/.test(k)) throw new Error(`${k}() in a virtual list's row: use on_item_click on the list`);
    if (SIZED.test(k) && a[0] == null) throw new Error(`${k}() expected a number, got nil`);
    calls.push([k, ...a]);
    if (k === "child" && typeof a[0] === "string") stand.said.push(a[0]);
    if (k === "tooltip") stand.tips.push(a[0]);
    if (k === "id") lastId = a[0];
    if (k === "on_click") stand.clicks[lastId] = a[0];
    if (k === "when" && a[0]) return a[1](el); // a branch that forgets to return its element breaks the chain
    return el;
  } });
  return el;
};
// A virtual list draws every row, or only those in stand.visible ({ start, end }) when a test sets it, with the rows'
// drawing under Herdr's rule: no handlers there. Nor do our rows call Herdr's functions.
const virtualList = (id, count, size, key, rows) => {
  const { start = 0, end = count } = stand.visible ?? {};
  inRows = true;
  try { return make("v_virtual_list", count, size, Array.from({ length: count }, (_, i) => key(i))).id(id).children(rows({ start, end: Math.min(end, count) })); }
  finally { inRows = false; }
};
// PathBuilder's paths, as what was asked for: { stroke (its width) or fill, dash, ops: [[name, ...args]] }. paint_path
// is GPUI's window.paint_path, for each test's globalThis.window.
const pathBuilder = (path) => new Proxy({}, { get: (_t, k) => (k === "build" ? () => path
  : k === "dash_array" ? (dash) => pathBuilder({ ...path, dash }) : (...a) => pathBuilder({ ...path, ops: [...path.ops, [k, ...a]] })) });
export const paintPath = (path, color) => make("paint_path", path, color);
export const colors = new Proxy({}, { get: () => "#808080" });
export const stand = { herdr: {}, input: null, inputOptions: null, said: [], texts: [], tips: [], bars: [], clicks: {}, visible: null };

// exec's answers when asked for a count: count(n) is one; none of NO_COUNT is (git failed, odd output, too big).
export const count = (n) => ({ code: 0, stdout: `${n}\n` });
export const NO_COUNT = [{ code: 1 }, { code: 128, stdout: "0\n" }, { code: null, stdout: "0\n" }, { code: 0 },
  ...["", "\n", " 3\n", "3 4", "3\n4\n", "-1\n", "+1\n", "1.5\n", "1e3\n", "0x10\n", "9007199254740992\n"].map((stdout) => ({ code: 0, stdout }))];

const HERDR = ["agents", "appHome", "closeOverlay", "exec", "focused", "hc", "home", "keys", "knownAgents", "layout", "machines",
  "nextCommand", "notify", "openOverlay", "panes", "props", "readTextFile", "run", "setShared", "setAgentOrder", "settings", "shared", "spaces", "terminals", "theme",
  "watchFolder", "window", "writeTextFile"];
mock.module("herdr", () => Object.fromEntries(HERDR.map((name) => [name, (...a) => {
  if (inRows) throw new Error(`${name}() in a virtual list's row: read it once, before the list`);
  return stand.herdr[name]?.(...a);
}])));
mock.module("gpui-kit", () => ({ View: class {}, div: () => make("div"), svg: (path) => make("svg", path), image: (path) => make("image", path), Background: {},
  PathBuilder: { stroke: (stroke) => pathBuilder({ stroke, ops: [] }), fill: () => pathBuilder({ fill: true, ops: [] }) } }));
mock.module("gpui-base", () => ({ v_flex: () => make("v_flex"), h_flex: () => make("h_flex"), Input: { new: () => make("Input") }, InputState: { new: (options) => { stand.inputOptions = options; return stand.input ?? textBox(initCx()); } },
  Scrollbar: { vertical: (id) => { stand.bars.push(id); return make("Scrollbar"); } }, ScrollHandle: { new: () => ({ scroll_to_item() {}, offset: () => ({ x: 0, y: 0 }) }) },
  v_virtual_list: virtualList, VirtualListScrollHandle: { new: () => ({ scroll_to_item() {} }) }, Popup: { new: (id, trigger) => make("Popup", id, trigger) }, TextView: { markdown: (_id, text) => { stand.texts.push(text); return make("markdown"); }, html: (id, text) => make("html", id, text) }, Editor: { new: () => make("Editor") },
  EditorState: { new: (opts = {}) => {
    let val = opts.value ?? "";
    const handlers = {};
    return {
      options: opts,
      value: () => val,
      set_value: (next) => { val = next; },
      on: (ev, fn) => { handlers[ev] = fn; return true; },
      emit: (ev, cx = initCx()) => handlers[ev]?.({}, cx),
      type: (next, cx = initCx()) => { val = next; handlers.change?.({}, cx); },
      focus() {},
      blur() {},
      release() {},
    };
  } }, Textarea: { new: () => make("Textarea") }, TextareaState: { new: () => stand.input } }));

// A cx for a view's init(): its timers are kept ({ ms, fn }) in cx.timers and cx.every(ms) calls those of that period;
// spawned tasks run at once (nextCommand never answers unless a test says so); cx.notified counts the redraws asked
// for; its focus handle says cx.focus (default false).
export function initCx() {
  const cx = { timers: [], notified: 0, focus: false, notify: () => { cx.notified++; }, sleep: () => new Promise(() => {}),
    spawn: (f) => f(cx), focus_handle: () => ({ is_focused: () => cx.focus, focus() {} }),
    timer: { every: (ms, fn) => cx.timers.push({ ms, fn }), after: () => ({ cancel() {}, is_done: () => false }) },
    every: (ms) => cx.timers.filter((t) => t.ms === ms).forEach((t) => t.fn(cx)) };
  return cx;
}

// For a test's cx.timer.after: books a timer ({ ms, fn }) in what list() answers, and returns its task, as Herdr does.
export const booking = (list) => (ms, fn) => {
  const timer = { ms, fn };
  list().push(timer);
  return { is_done: () => !list().includes(timer), cancel: () => {
    timer.fn = () => {}; // it may have been taken from the list, to be called next
    if (list().includes(timer)) list().splice(list().indexOf(timer), 1);
  } };
};

// A text box's state, to give as stand.input. box.held: it has the keyboard, which a mod can't ask. As in Herdr, taking
// it means cx's focus handle no longer has it (a test's own handle must let go of box.held), set_value() fires no
// "change", and blur() does nothing unless the box has it. Its "focus" and "blur" events never fire (in Herdr they may
// not either), unless a test sends one with box.emit("focus"). box.log has each focus(), blur() and set_value(), in order.
export function textBox(cx) {
  const handlers = {};
  let text = "";
  const box = { held: false, log: [], value: () => text, on: (event, fn) => { handlers[event] = fn; return true; },
    set_value: (next) => { text = next; box.log.push(["set_value", next]); },
    focus: () => { cx.focus = false; box.held = true; box.log.push(["focus"]); },
    blur: () => { box.held = false; box.log.push(["blur"]); },
    type: (next) => { text = next; handlers.change?.({}, cx); }, submit: () => handlers.submit?.({}, cx), emit: (event) => handlers[event]?.({}, cx) };
  return box;
}

// For every test that opens Spaces' filter box: while it's open, a key that asks to delete or archive (one worktree, or
// several) fails the test. Only what key() itself calls counts: menus, clicks and commands may still ask.
export function noKeyAsks(view) {
  const { key, ask, askSweep } = view;
  let open = false; // a key is being handled, and the box was open when it came
  const unless = (name, f) => (...a) => {
    if (open) throw new Error(`a key called ${name}() with the filter box open`);
    return f.apply(view, a);
  };
  return Object.assign(view, { ask: unless("ask", ask), askSweep: unless("askSweep", askSweep),
    key: (...a) => { open = view.filtering; try { return key.apply(view, a); } finally { open = false; } } });
}

// A key pressed in the text box drawn in root, as Herdr sends it: to every on_key_down from the box out to root (the way
// there is settled before any runs) until one stops it. A character is typed only if none did. Returns whether one did.
// skip: the ids of elements whose handler is left out.
export function pressInBox(root, keystroke, cx, box, { skip = [] } = {}) {
  const inside = (el) => (el.calls ?? []).flatMap(([k, a]) => (k === "child" ? [a] : k === "children" ? a : []));
  const path = (el) => (el.calls?.[0][0] === "Input" ? [el] : inside(el).map(path).filter(Boolean).map((p) => [...p, el])[0]);
  const last = (el, name) => el.calls.filter(([k]) => k === name).at(-1)?.[1];
  const handlers = path(root).filter((el) => !skip.includes(last(el, "id"))).map((el) => last(el, "on_key_down")).filter(Boolean);
  let stopped = false;
  const pressed = Object.assign(Object.create(cx), { stop_propagation: () => { stopped = true; } });
  const key = keystroke.split("-").at(-1);
  for (const handle of handlers) if (!stopped) handle({ key, keystroke, is_held: false }, pressed);
  if (!stopped && keystroke.length === 1) box.type(box.value() + keystroke);
  return stopped;
}
