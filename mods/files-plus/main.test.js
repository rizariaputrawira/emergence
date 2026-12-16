import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { stand, initCx, colors } from "../stand-ins.js";
import { byId, inside, words, tick } from "../sidebar-setup.js";

const { default: FilesPlus } = await import("./main.js");

let filesOnDisk, execLog, overlays, ran, clipboard, view, cx, nextCmd, realWindow;

const flush = async () => {
  await tick();
  await new Promise((r) => setTimeout(r, 10));
};

function makeView() {
  const v = Object.create(FilesPlus.prototype);
  v.init({}, cx);
  return v;
}

function allIds(node) {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.calls) {
      const id = n.calls.find(([k]) => k === "id")?.[1];
      if (id) out.push(id);
      for (const [k, a] of n.calls) {
        if (k === "child") walk(a);
        if (k === "children" && Array.isArray(a)) a.forEach(walk);
      }
    }
  };
  walk(node);
  return out;
}

beforeEach(() => {
  realWindow = globalThis.window;
  globalThis.localStorage ??= { getItem: () => null, setItem() {} };
  const store = {};
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  globalThis.window = { viewport_size: () => ({ width: 1600, height: 900 }) };

  filesOnDisk = {
    "a.js": "console.log('a');\n",
    "b.js": "console.log('b');\n",
    "README.md": "# Hello\n\nWorld",
    "doc.pdf": "%PDF-1.4\0binary",
    "logo.svg": '<svg width="24" height="24"></svg>',
  };
  execLog = [];
  overlays = [];
  ran = [];
  clipboard = [];

  cx = Object.assign(initCx(), {
    sleep: () => Promise.resolve(),
    stop_propagation() {},
    write_to_clipboard: (t) => clipboard.push(t),
    open_url: (u) => ran.push(["open_url", u]),
  });

  stand.clicks = {};
  stand.texts = [];
  stand.herdr = {
    props: () => ({ panel: true }),
    layout: () => ({ id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "panel-body", active: "files" }] }] }),
    spaces: () => [{ id: "s1", active: true, folder: "/repo", machine: null, tabs: [] }],
    panes: () => [{ pane: "p1", cwd: "/repo" }],
    focused: () => ({ space: "s1", pane: "p1", cwd: "/repo" }),
    theme: () => colors,
    settings: () => ({ zoom: 1, font_family: "Geist Mono", font_size: 12 }),
    window: () => ({ platform: "linux", active: true }),
    appHome: () => "/app",
    shared: () => undefined,
    run: (...a) => ran.push(a),
    openOverlay: (spec) => { overlays.push(spec); return "ov-1"; },
    nextCommand: () => new Promise((r) => { nextCmd = r; }),
    watchFolder: () => Object.assign(new Promise(() => {}), { cancel() {} }),
    readTextFile: async (p) => {
      const rel = p.replace(/^\/(?:repo|remote)\//, "");
      return rel in filesOnDisk ? filesOnDisk[rel] : null;
    },
    writeTextFile: async (p, text, expected) => {
      const rel = p.replace(/^\/(?:repo|remote)\//, "");
      if (expected !== null && filesOnDisk[rel] !== expected) throw new Error("conflict");
      filesOnDisk[rel] = text;
      return null;
    },
    exec: async (cmd, args) => {
      execLog.push([cmd, ...args]);
      if (cmd === "sh" && args?.[0] === "-c" && args?.[1]?.includes("printf")) {
        const list = Object.keys(filesOnDisk).map((n) => `f\0${n}\0`).join("");
        return { code: 0, stdout: list, stderr: "" };
      }
      if (cmd === "head" && args?.at(-1)) {
        const rel = args.at(-1).replace(/^\/(?:repo|remote)\//, "");
        return { code: 0, stdout: filesOnDisk[rel] ?? "", stderr: "" };
      }
      if (cmd === "mv" && args?.length >= 3) {
        const src = args[1].replace(/^\/(?:repo|remote)\//, ""), dst = args[2].replace(/^\/(?:repo|remote)\//, "");
        if (src in filesOnDisk) { filesOnDisk[dst] = filesOnDisk[src]; delete filesOnDisk[src]; }
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "rm" && args?.at(-1)) {
        const rel = args.at(-1).replace(/^\/(?:repo|remote)\//, "");
        delete filesOnDisk[rel];
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "python3" && args?.[1]?.includes("os.stat")) {
        const p = args[2], rel = p.replace(/^\/(?:repo|remote)\//, "");
        if (rel in filesOnDisk) return { code: 0, stdout: `file|${filesOnDisk[rel].length}|100\n`, stderr: "" };
        return { code: 0, stdout: "missing\n", stderr: "" };
      }
      if (cmd === "git") return { code: 1, stdout: "", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };
});

afterEach(() => {
  globalThis.window = realWindow;
});

describe("FilesPlus Zed behavior", () => {
  test("single-click opens preview tab (italic), next single-click replaces it, double-click pins", async () => {
    view = makeView();
    await flush();
    let tree = view.render(cx);
    expect(byId(tree, "file-a.js")).toBeDefined();

    // Single-click a.js -> preview tab
    stand.clicks["file-a.js"]({ click_count: 1 }, cx);
    await flush();
    tree = view.render(cx);
    expect(view.tabState.tabs.map((t) => [t.path, t.preview])).toEqual([["a.js", true]]);
    const tabA = byId(tree, "tab-a.js");
    expect(inside(tabA).some((el) => el.calls.some(([k]) => k === "italic"))).toBe(true);

    // Single-click b.js -> replaces preview tab
    stand.clicks["file-b.js"]({ click_count: 1 }, cx);
    await flush();
    expect(view.tabState.tabs.map((t) => [t.path, t.preview])).toEqual([["b.js", true]]);

    // Double-click b.js -> pins it
    stand.clicks["file-b.js"]({ click_count: 2 }, cx);
    await flush();
    expect(view.tabState.tabs.map((t) => [t.path, t.preview])).toEqual([["b.js", false]]);

    // Single-click a.js now opens beside pinned b.js
    stand.clicks["file-a.js"]({ click_count: 1 }, cx);
    await flush();
    expect(view.tabState.tabs.map((t) => [t.path, t.preview])).toEqual([["b.js", false], ["a.js", true]]);
  });

  test("editing auto-pins preview tab, sets dirty, and Cmd+S saves atomically", async () => {
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-a.js"]({ click_count: 1 }, cx);
    await flush();

    const data = view.tabData.get("a.js");
    data.editor.type("console.log('edited');\n", cx);
    expect(view.tabState.tabs[0].dirty).toBe(true);
    expect(view.tabState.tabs[0].preview).toBe(false);

    view.handleKey({ keystroke: "cmd-s", key: "s", modifiers: {} }, cx);
    await flush();
    expect(filesOnDisk["a.js"]).toBe("console.log('edited');\n");
    expect(view.tabState.tabs[0].dirty).toBe(false);
  });

  test("closing dirty tab opens confirm-safe dialog", async () => {
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-a.js"]({ click_count: 2 }, cx);
    await flush();
    view.tabData.get("a.js").editor.type("dirty", cx);
    view.render(cx);
    stand.clicks["tab-close-a.js"]({}, cx);
    expect(overlays.length).toBe(1);
    expect(overlays[0].mod).toBe("confirm-safe");
  });

  test("Markdown file opens in Source, cycles Source/Split/Preview, and updates preview live", async () => {
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-README.md"]({ click_count: 2 }, cx);
    await flush();

    let tree = view.render(cx);
    expect(view.tabState.tabs[0].mdMode).toBe("source");
    expect(byId(tree, "md-mode-split")).toBeDefined();

    // Switch to Split
    stand.clicks["md-mode-split"]({}, cx);
    tree = view.render(cx);
    expect(stand.texts.at(-1)).toBe("# Hello\n\nWorld");

    // Edit markdown -> live preview updates
    view.tabData.get("README.md").editor.type("# Updated\n\nLive", cx);
    view.render(cx);
    expect(stand.texts.at(-1)).toBe("# Updated\n\nLive");

    // Switch to Preview
    stand.clicks["md-mode-preview"]({}, cx);
    expect(view.tabState.tabs[0].mdMode).toBe("preview");
  });

  test("binary/incompatible file shows Open in Default App fallback card and invokes OS open", async () => {
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-doc.pdf"]({ click_count: 1 }, cx);
    await flush();

    const tree = view.render(cx);
    const card = byId(tree, "fallback-doc.pdf");
    expect(card).toBeDefined();
    expect(words(card)).toContain("Open in Default App");

    stand.clicks["fallback-open-default"]({}, cx);
    await flush();
    expect(execLog.some(([cmd, arg]) => cmd === "xdg-open" && arg === "/repo/doc.pdf")).toBe(true);
  });

  test("narrow mode collapses to single pane with back button", async () => {
    view = makeView();
    await flush();
    view.panelWidth = 400;
    view.render(cx);
    stand.clicks["file-a.js"]({ click_count: 1 }, cx);
    await flush();

    const tree = view.render(cx);
    expect(byId(tree, "files-tree-pane")).toBeUndefined();
    expect(byId(tree, "files-back")).toBeDefined();

    stand.clicks["files-back"]({}, cx);
    expect(byId(view.render(cx), "files-tree-pane")).toBeDefined();
  });

  test("remote SSH space stays read-only and omits local-only open/mutation buttons", async () => {
    stand.herdr.spaces = () => [{ id: "s1", active: true, folder: "/remote", machine: "devbox", tabs: [] }];
    stand.herdr.panes = () => [{ pane: "p1", cwd: "/remote" }];
    stand.herdr.focused = () => ({ space: "s1", pane: "p1", cwd: "/remote" });
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-a.js"]({ click_count: 1 }, cx);
    await flush();

    expect(view.tabData.get("a.js").editor.options.readonly).toBe(true);
    const tree = view.render(cx);
    expect(byId(tree, "file-open-default")).toBeUndefined();
    expect(byId(tree, "files-new-file")).toBeUndefined();
  });

  test("double-clicking a preview tab pins it, and middle-click closes a tab", async () => {
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-a.js"]({ click_count: 1 }, cx);
    await flush();
    let tree = view.render(cx);
    const tabA = byId(tree, "tab-a.js");
    tabA.calls.find(([k]) => k === "on_click")[1]({ click_count: 2 }, cx);
    expect(view.tabState.tabs[0].preview).toBe(false);

    tree = view.render(cx);
    byId(tree, "tab-a.js").calls.find(([k]) => k === "on_mouse_down" && k)[2]({}, cx);
    expect(view.tabState.tabs).toEqual([]);
  });

  test("save conflict shows conflict banner and Overwrite resolves it", async () => {
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-a.js"]({ click_count: 2 }, cx);
    await flush();

    filesOnDisk["a.js"] = "external change\n";
    view.tabData.get("a.js").editor.type("local edit\n", cx);
    view.handleKey({ keystroke: "cmd-s", key: "s", modifiers: {} }, cx);
    await flush();

    const tree = view.render(cx);
    expect(byId(tree, "files-conflict-banner")).toBeDefined();

    stand.clicks["conflict-overwrite"]({}, cx);
    await flush();
    expect(filesOnDisk["a.js"]).toBe("local edit\n");
    expect(view.tabState.tabs[0].dirty).toBe(false);
    expect(byId(view.render(cx), "files-conflict-banner")).toBeUndefined();
  });

  test("right-click opens row-menu, copy paths work, and delete confirms and closes tab", async () => {
    view = makeView();
    await flush();
    const tree = view.render(cx);
    stand.clicks["file-a.js"]({ click_count: 2 }, cx);
    await flush();

    byId(tree, "file-a.js").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    expect(overlays.at(-1).mod).toBe("row-menu");

    nextCmd("menu-copy-rel");
    await flush();
    nextCmd("menu-copy-abs");
    await flush();
    expect(clipboard).toEqual(["a.js", "/repo/a.js"]);

    nextCmd("menu-delete");
    await flush();
    expect(overlays.at(-1).mod).toBe("confirm-safe");

    nextCmd("confirm-delete");
    await flush();
    expect("a.js" in filesOnDisk).toBe(false);
    expect(view.tabState.tabs.some((t) => t.path === "a.js")).toBe(false);
  });

  test("renaming an open file updates tab, tabData, and preserves dirty tracking", async () => {
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-a.js"]({ click_count: 2 }, cx);
    await flush();

    view.startInlineEdit("rename", { path: "a.js", dir: false }, cx);
    view.inlineBox.set_value("renamed.js");
    view.submitInlineEdit(cx);
    await flush();

    expect(view.tabState.active).toBe("renamed.js");
    expect(view.tabData.has("renamed.js")).toBe(true);
    expect(view.tabData.has("a.js")).toBe(false);

    view.tabData.get("renamed.js").editor.type("after rename", cx);
    expect(view.tabState.tabs.find((t) => t.path === "renamed.js")?.dirty).toBe(true);
  });

  test("SVG toggles between Preview and Source", async () => {
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-logo.svg"]({ click_count: 2 }, cx);
    await flush();

    let tree = view.render(cx);
    expect(byId(tree, "pic-logo.svg")).toBeDefined();
    stand.clicks["svg-mode-source"]({}, cx);
    tree = view.render(cx);
    expect(byId(tree, "pic-logo.svg")).toBeUndefined();
    expect(view.tabState.tabs[0].svgMode).toBe("source");
  });
});
