// The Side panel's header drawn with stand-ins for Herdr's modules (mods/stand-ins.js), to see what opening the panel
// on purpose (shared emergence.opened) or getting the keyboard back asks Herdr for.
import { test, expect, beforeEach } from "bun:test";
import { stand, colors } from "../stand-ins.js";
const { default: Side } = await import("./main.js");

let ran, values, slots, chats, panelHidden;
beforeEach(() => {
  ran = []; values = {}; chats = []; panelHidden = false;
  slots = { id: "side-slots", active: "side-1", hidden: true, children: ["side-1", "side-3"].map((id) => ({ id })) };
  stand.herdr = {
    props: () => ({ panel: true }), theme: () => colors, shared: (key) => values[key], run: (name, args) => ran.push([name, ...Object.values(args ?? {})].join(" ")),
    terminals: () => ["side-1", "side-3"].map((name) => ({ name, state: "live", labels: chats.includes(name) ? { "side.chat": "on" } : {} })),
    layout: () => ({ id: "root", children: [{ id: "panel", hidden: panelHidden, children: [{ id: "panel-body", active: "side", children: [{ id: "side", children: [slots] }] }] }] }),
  };
});

// One panel copy: drawn, then drawn again after each change; a timer it sets runs at once (as Herdr's would, in a moment).
function panel() {
  const view = new Side(), cx = { timer: { every() {}, after: (_ms, f) => f(cx) }, notify() {}, spawn() {} };
  view.init({}, cx);
  return (id, ago = 0) => { if (id) values["emergence.opened"] = { id, at: Date.now() - ago }; ran = []; view.render(cx); return ran; };
}
const SHOWN = (slot) => ["layout.show panel", "layout.select panel-body side", `layout.select side-slots ${slot}`, "layout.show side-slots", `pane.focus ${slot}`];

test("opened on purpose with a chat running: the chat is revealed and takes the keyboard, once", () => {
  chats = ["side-1"];
  const draw = panel();
  expect(draw()).toEqual([]); // drawn for another reason: nothing moves
  expect(draw("side")).toEqual(SHOWN("side-1"));
  expect(draw()).toEqual([]); // the same opening, drawn again
  expect(draw("usage")).toEqual([]); // another panel
});

test("opened on purpose: the first draw of the panel's copy counts; an old opening, or a panel since closed, doesn't", () => {
  chats = ["side-1"];
  values["emergence.opened"] = { id: "side", at: Date.now() }; // Herdr makes the copy when the panel is first shown
  expect(panel()()).toEqual(SHOWN("side-1"));
  expect(panel()("side", 60_000)).toEqual([]);
  panelHidden = true;
  expect(panel()("side")).toEqual([]);
});

test("opened on purpose: the chat shown last, else the first one running; with none, the keyboard stays in the terminal", () => {
  chats = ["side-1", "side-3"];
  slots.active = "side-3";
  expect(panel()("side").at(-1)).toBe("pane.focus side-3");
  chats = ["side-1"]; // the one shown last has ended
  expect(panel()("side").at(-1)).toBe("pane.focus side-1");
  chats = [];
  expect(panel()("side")).toEqual([]); // the header's hint: ⌘⌥/ there starts one for the agent you're on
});

// ---- ⌘⇧S and the Side button (tabs-plus sends both as side.open, once): the only openings that may start a chat ----

// The resident copy, on a pane; commands: what it's sent. -> what it did: the slot focused, and how many chats it started.
async function press({ pane = { terminal: "tA", program: { key: "claude" } }, machine = null, choices = { claude: true }, commands = ["open"] } = {}) {
  let sent = 0, starts = 0, loop = null;
  values["side.harnesses"] = choices;
  Object.assign(stand.herdr, {
    props: () => ({ resident: true }), focused: () => (pane ? { pane: "p1", space: "s1" } : { pane: null, terminal: "side-1", space: "s1" }),
    panes: () => (pane ? [{ pane: "p1", cwd: "/r/app", ...pane }] : []), agents: () => [], spaces: () => [{ id: "s1", machine }],
    nextCommand: () => (sent < commands.length ? Promise.resolve(commands[sent++]) : new Promise(() => {})),
    notify: (n) => ran.push(`notify ${n.title}`), setShared() {},
  });
  const view = new Side();
  view.warm = () => {};
  view.press = () => { starts++; };
  view.init({}, { spawn: (f) => { loop = f; }, timer: { every() {}, after() {} }, notify() {} });
  ran = [];
  loop();
  await new Promise((ok) => setTimeout(ok, 5));
  return { focus: ran.filter((r) => r.startsWith("pane.focus")), said: ran.filter((r) => r.startsWith("notify")), starts };
}
const did = (focus, starts) => ({ focus: focus ? [`pane.focus ${focus}`] : [], said: [], starts });

test("⌘⇧S / side.open never auto-starts a chat: focuses existing chat if open, else stays idle until Alt+/", async () => {
  expect(await press()).toEqual(did(null, 0));
  chats = ["side-1", "side-3"];
  values["side.tabs"] = { "side-1": { agent: "tB" }, "side-3": { agent: "tA" } };
  expect(await press()).toEqual(did("side-3", 0));
  chats = ["side-1"]; // only another agent's: focuses it instead of starting a new one
  expect(await press()).toEqual(did("side-1", 0));
  expect(await press({ commands: ["chat"] })).toEqual(did(null, 1));
});

test("⌘⇧S where no chat can start (a shell, a chat itself, another machine, a harness off): never auto-starts, focuses existing chat if open", async () => {
  const places = [{ pane: { terminal: "t9", program: { key: "zsh" } } }, { pane: null }, { machine: "box" }, { choices: { claude: false } },
    { pane: { terminal: "tC", program: { key: "codex" } }, choices: { claude: true, codex: false } }];
  for (const where of places) expect({ where, ...(await press(where)) }).toEqual({ where, ...did(null, 0) });
  chats = ["side-1"];
  values["side.tabs"] = { "side-1": { agent: "tA" } };
  for (const where of places) expect({ where, ...(await press(where)) }).toEqual({ where, ...did("side-1", 0) }); // there is one to show
});

test("⌘⌥/ (side.chat) before harnesses were chosen asks; side.open does not", async () => {
  expect(await press({ choices: null })).toEqual(did(null, 0));
  expect(await press({ choices: null, commands: ["chat"] })).toEqual(did(null, 1));
});

test("nothing but side.open starts a chat: not an opened signal, a popup closing, a fresh copy, nor the panel coming back with its space", () => {
  const sent = () => ran.filter((r) => /side\.|terminal\.open/.test(r));
  const draw = panel();
  draw("side"); // emergence.opened
  expect(sent()).toEqual([]);
  values["emergence.back"] = Date.now(); // a large popup closed over Side
  draw();
  expect(sent()).toEqual([]);
  panel()(); // a reload's new copy, within the opening's 3 s
  expect(sent()).toEqual([]);
  values = {}; // a space's panel restored (tabs-plus syncPanel sets nothing)
  panel()();
  expect(sent()).toEqual([]);
});

test("a throw in ⌘⇧S is said, and ⌘⌥/ still works after it", async () => {
  stand.herdr.terminals = () => { throw new Error("no terminals"); };
  expect(await press({ commands: ["open", "chat"] })).toEqual({ focus: [], said: ["notify Side chat couldn't open"], starts: 1 });
});

test("a chat keeps the terminal of the agent it's for, on a warm slot and on one whose host had to start", async () => {
  const saved = [];
  await press({ commands: [] }); // on tA's pane
  const idle = stand.herdr.terminals;
  Object.assign(stand.herdr, { terminals: () => [...idle(), { address: "tA", pid: 100 }],
    setShared: (k, v) => { values[k] = v; if (k === "side.tabs") saved.push(v); },
    exec: async () => ({ code: 1, stdout: "", stderr: "no session" }), hc: async () => ({ code: 0, stdout: "", stderr: "" }) });
  const view = new Side();
  view.warm = () => {};
  await view.chat(false); // side-1 is warm; finding the session fails
  expect(saved[0]["side-1"]).toMatchObject({ harness: "claude", agent: "tA" });
  expect(saved.at(-1)).toEqual({}); // so it's dropped: the next ⌘⇧S starts one
  stand.herdr.exec = async () => ({ code: 0, stdout: "", stderr: "" });
  expect(await view.start({ slot: "side-3", create: true }, { argv: [], cwd: "/" }, { harness: "claude", agent: "tB" })).toBe(true);
  expect(saved.at(-1)["side-3"]).toMatchObject({ harness: "claude", agent: "tB" });
});

test("side.chat while a chat is opening says so and starts nothing", async () => {
  await press({ commands: [] });
  const asked = [];
  stand.herdr.exec = async (...a) => { asked.push(a); return { code: 1, stdout: "", stderr: "" }; };
  const view = new Side();
  view.busy = true;
  view.press(false);
  await new Promise((ok) => setTimeout(ok, 5));
  expect({ said: ran.filter((r) => r.startsWith("notify")), asked }).toEqual({ said: ["notify A side chat is already opening"], asked: [] });
});

test("Side panel header has explicit Start side chat / + buttons that run side.chat", () => {
  stand.herdr.keys = () => [{ action: "side.chat", keys: "alt-/" }];
  stand.clicks = {};
  chats = [];
  panel()();
  expect(stand.clicks["side-start"]).toBeDefined();
  expect(stand.clicks["side-new"]).toBeUndefined();
  ran = [];
  stand.clicks["side-start"]();
  expect(ran).toEqual(["side.chat"]);

  stand.clicks = {};
  chats = ["side-1"];
  panel()();
  expect(stand.clicks["side-new"]).toBeDefined();
  expect(stand.clicks["side-start"]).toBeUndefined();
  ran = [];
  stand.clicks["side-new"]();
  expect(ran).toEqual(["side.chat"]);
});

// ---- a slot's host that outlived a Herdr restart: Herdr doesn't list it as live yet, and hc run says its name is taken ----

const TAKEN = (slot) => JSON.stringify({ error: { kind: "name_taken", message: `a live terminal is already named "${slot}"` } });
// hc answers r to every run; -> the slots it was asked to start, the toasts, and the host.py commands sent.
function hosting(r) {
  const asked = [], said = [], py = [];
  Object.assign(stand.herdr, { hc: async (a) => { asked.push(a[3]); return r; }, notify: (n) => said.push(n.title),
    exec: async (_cmd, a) => { py.push(a.slice(2, 4).join(" ")); return { code: 0, stdout: "", stderr: "" }; },
    home: () => "/h", appHome: () => "/a", setShared: (k, v) => { values[k] = v; } });
  return { asked, said, py };
}

test("a slot whose host's name is taken already has its host: it's used, and nothing is said", async () => {
  for (const r of [{ code: 1, stdout: TAKEN("side-2"), stderr: "" }, { code: 1, stdout: "", stderr: `${TAKEN("side-2")}\n` }]) {
    const { said } = hosting(r);
    expect(await new Side().host("side-2")).toBe(true);
    expect(said).toEqual([]);
  }
});

test("any other failure of hc run still says why", async () => {
  const other = JSON.stringify({ error: { kind: "spawn_failed", message: "no python3" } });
  for (const r of [{ code: 1, stdout: other, stderr: "" }, { code: 1, stdout: "", stderr: "name_taken" }, { code: 1, stdout: "", stderr: "{ not json" }]) {
    const { said } = hosting(r);
    expect(await new Side().host("side-2")).toBe(false);
    expect(said).toEqual(["Side chat couldn't start"]);
  }
});

test("warm() asks for a taken host once, not again each time its start window ends; a press still hands its chat to it", async () => {
  slots.children = [{ id: "side-4" }]; // side-4: no live terminal that Herdr lists
  const { asked, said, py } = hosting({ code: 1, stdout: TAKEN("side-4"), stderr: "" });
  const view = new Side(), clock = Date.now;
  let now = clock();
  Date.now = () => now;
  try {
    for (let i = 0; i < 3; i++) {
      view.warm();
      await view.warming;
      now += 11_000; // past the 10 s a starting host is left out of `missing` (lib withoutStarting)
    }
    expect({ asked, said }).toEqual({ asked: ["side-4"], said: [] });
    expect(await view.start({ slot: "side-4", create: true }, { argv: [], cwd: "/" }, { harness: "claude", agent: "tA" })).toBe(true);
    expect(py).toContain("send side-4");
  } finally {
    Date.now = clock;
  }
});

test("empty side-slots falls back to terminal.open instead of claiming all six chats are open", async () => {
  slots.children = [];
  const notices = [];
  Object.assign(stand.herdr, {
    focused: () => ({ pane: "p1", space: "s1" }),
    panes: () => [{ pane: "p1", terminal: "t1", cwd: "/w/app", program: { key: "agy", agent: true } }],
    agents: () => [{ pane: "p1", app: "antigravity" }],
    spaces: () => [{ id: "s1" }],
    terminals: () => [{ address: "t1", foreground: { pid: 100 } }],
    notify: (n) => notices.push(n.title),
    settings: () => ({ wsl: "Ubuntu" }),
    appHome: () => "C:\\Users\\Personal\\.config\\herdr-app",
    home: () => "C:\\Users\\Personal",
    exec: async (_cmd, args) => {
      if (args?.[2] === "locate") return { code: 0, stdout: JSON.stringify({ session: { harness: "antigravity", id: "c1", cwd: "/w/app" }, confidence: "exact" }), stderr: "" };
      if (args?.[2] === "copy") return { code: 0, stdout: JSON.stringify({ launch: { argv: ["agy", "--mode", "plan"], cwd: "/w/app" } }), stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  values["side.harnesses"] = {};
  await new Side().chat(false);
  expect(notices).not.toContain("Close a side chat first");
  expect(ran.some((r) => r.startsWith("terminal.open "))).toBe(true);
});

test.each([
  [false, "C:\\Users\\A B\\repo", "C:\\Users\\A B\\repo", "python", "C:\\Users\\A B"],
  ["Ubuntu", "/mnt/c/Users/A B/repo", "/mnt/c/Users/A B/repo", "python3", "/mnt/c/Users/A B"],
  ["Ubuntu", "\\\\wsl.localhost\\Ubuntu\\home\\me\\repo", "/home/me/repo", "python3", "/mnt/c/Users/A B"],
])("Claude Side request selects Python and sends literal paths (%s %s)", async (wsl, input, cwd, python, base) => {
  const calls = [], launched = [], host = [], notices = [];
  const slot = !wsl ? "side-1" : input.startsWith("/") ? "side-5" : "side-6";
  const path = (...parts) => [base, ...parts].join(wsl ? "/" : "\\");
  const argv = [path("Claude Install", wsl ? "claude" : "claude.exe"), "--permission-mode", "plan"];
  const session = { harness: "claude", id: "a-b", cwd };
  let terminal = { address: "t1", pid: 100 }, lost = false;
  slots.children = [{ id: slot }];
  values["side.harnesses"] = {};
  Object.assign(stand.herdr, {
    focused: () => ({ pane: "p1", space: "s1" }),
    panes: () => [{ pane: "p1", terminal: "t1", cwd: `${input}${wsl ? "/" : "\\"}`, program: { key: "claude-code" } }],
    agents: () => [], spaces: () => [{ id: "s1" }], terminals: () => terminal ? [terminal] : [],
    settings: () => ({ wsl }), window: () => ({ platform: "windows" }),
    home: () => "C:\\Users\\A B", appHome: () => "C:\\Users\\A B\\Herdr App",
    setShared: (k, v) => { values[k] = v; },
    notify: (n) => notices.push(n.title),
    run: (cmd, payload) => { if (cmd === "terminal.open") launched.push(payload); },
    hc: async (args) => { host.push(args); return { code: 0, stdout: "", stderr: "" }; },
    exec: async (cmd, args) => {
      calls.push([cmd, args]);
      const result = args[2] === "locate" ? (lost ? { error: { code: "not-found" } } : { session, confidence: "exact" })
        : args[2] === "copy" ? { launch: { argv, cwd } } : {};
      return { code: 0, stdout: JSON.stringify(result), stderr: "" };
    },
  });
  const view = new Side(), sep = wsl ? "/" : "\\";
  view.cx = { timer: { after: (_ms, f) => f() } };
  view.warm = () => {};
  const script = (file) => path("Herdr App", "mods", "side", file);
  const data = path("Herdr App", "data", "side");
  await view.chat(false);
  expect(calls[0]).toEqual([python, ["-B", script("side.py"), "locate", "--json", JSON.stringify({ harness: "claude", pid: 100, cwd: cwd + sep })]]);
  expect(calls[1]).toEqual([python, ["-B", script("side.py"), "copy", "--json", JSON.stringify({ session, pid: 100, dataDir: data })]]);
  expect(host).toEqual([["run", "--bg", "--name", slot, "--cwd", base, "--no-parent", "--no-notify", "--",
    python, "-B", script("host.py"), "serve", slot, data + sep + "slots"]]);
  const [cmd, args] = calls[2];
  expect([cmd, ...args.slice(0, -1)]).toEqual([python, "-B", script("host.py"), "send", slot, data + sep + "slots"]);
  expect(JSON.parse(args.at(-1))).toMatchObject({ argv, cwd });
  expect(values["side.tabs"][slot].label).toBe("Claude Code · repo");

  slots.children = [];
  terminal.foreground = { pid: 200 };
  await view.chat(false);
  expect(JSON.parse(calls[3][1].at(-1)).pid).toBe(200);
  expect(launched).toMatchObject([{ argv, folder: cwd }]);

  lost = true;
  await view.chat(false);
  expect(calls[5][1][2]).toBe("locate");
  terminal = null;
  await view.chat(false);
  expect(calls).toHaveLength(6);
  expect(host).toHaveLength(1);
  expect(launched).toHaveLength(1);
  expect(notices).toEqual(["Couldn't find this Claude Code session", "Couldn't find this Claude Code session"]);
});
