import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stand, initCx, colors, booking } from "../stand-ins.js";
import { all, byId, inside, val, words, tick } from "../sidebar-setup.js";

const { default: FilesPlus } = await import("./main.js");

let filesOnDisk, dirsOnDisk, trashOnDisk, execLog, overlays, ran, clipboard, notifications, view, cx, nextCmd, realWindow;

const flush = async () => {
  await tick();
  await new Promise((r) => setTimeout(r, 10));
};

function makeView() {
  const v = Object.create(FilesPlus.prototype);
  v.init({}, cx);
  return v;
}

const editorSize = (tree) => val(all(tree).find((node) => node?.calls?.[0]?.[0] === "Editor"), "text_size");
const previewSize = (tree) => val(byId(tree, "md-preview-README.md"), "text_size");
const fontLabel = (tree) => words(byId(tree, "file-font-reset"))[0];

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
  dirsOnDisk = new Set();
  trashOnDisk = {};
  execLog = [];
  overlays = [];
  ran = [];
  clipboard = [];
  notifications = [];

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
    notify: (n) => { notifications.push(n); return "n-1"; },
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
        const dirPath = (args[3] ?? "").replace(/^\/(?:repo|remote)\/?/, "").replace(/\/+$/, "");
        const prefix = dirPath ? `${dirPath}/` : "";
        const seen = new Map();
        for (const k of Object.keys(filesOnDisk)) {
          if (!k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          if (!rest) continue;
          const slash = rest.indexOf("/");
          if (slash >= 0) seen.set(rest.slice(0, slash), true);
          else if (!seen.has(rest)) seen.set(rest, false);
        }
        for (const d of dirsOnDisk) {
          if (!d.startsWith(prefix)) continue;
          const rest = d.slice(prefix.length);
          if (!rest) continue;
          const name = rest.split("/")[0];
          if (name) seen.set(name, true);
        }
        const list = [...seen.entries()].map(([n, isDir]) => `${isDir ? "d" : "f"}\0${n}\0`).join("");
        return { code: 0, stdout: list, stderr: "" };
      }
      if (cmd === "mkdir" && args?.at(-1)) {
        const raw = args.at(-1);
        if (raw.startsWith("/repo/")) {
          const rel = raw.slice("/repo/".length).replace(/\/+$/, "");
          if (rel) {
            const parts = rel.split("/");
            for (let i = 1; i <= parts.length; i++) dirsOnDisk.add(parts.slice(0, i).join("/"));
          }
        }
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "head" && args?.at(-1)) {
        const rel = args.at(-1).replace(/^\/(?:repo|remote)\//, "");
        return { code: 0, stdout: filesOnDisk[rel] ?? "", stderr: "" };
      }
      if (cmd === "mv" && args?.length >= 3) {
        const srcRaw = args[args.length - 2], dstRaw = args[args.length - 1];
        const toRel = (p) => p.replace(/^\/(?:repo|remote)\//, "");
        const dstRel = toRel(dstRaw);
        if (args[0] === "-nT" && (dstRel in filesOnDisk || dirsOnDisk.has(dstRel))) return { code: 0, stdout: "", stderr: "" };
        if (dstRaw.startsWith("/app/")) {
          const src = toRel(srcRaw);
          const snap = { files: {}, dirs: [] };
          if (src in filesOnDisk) { snap.files[""] = filesOnDisk[src]; delete filesOnDisk[src]; }
          for (const k of Object.keys(filesOnDisk)) {
            if (k.startsWith(`${src}/`)) { snap.files[k.slice(src.length + 1)] = filesOnDisk[k]; delete filesOnDisk[k]; }
          }
          for (const d of [...dirsOnDisk]) {
            if (d === src || d.startsWith(`${src}/`)) { snap.dirs.push(d === src ? "" : d.slice(src.length + 1)); dirsOnDisk.delete(d); }
          }
          trashOnDisk[dstRaw] = snap;
          return { code: 0, stdout: "", stderr: "" };
        }
        if (srcRaw.startsWith("/app/")) {
          const dst = toRel(dstRaw);
          const snap = trashOnDisk[srcRaw];
          if (snap) {
            delete trashOnDisk[srcRaw];
            for (const [sub, content] of Object.entries(snap.files)) {
              filesOnDisk[sub ? `${dst}/${sub}` : dst] = content;
            }
            for (const sub of snap.dirs) {
              dirsOnDisk.add(sub ? `${dst}/${sub}` : dst);
            }
          }
          return { code: 0, stdout: "", stderr: "" };
        }
        const src = toRel(srcRaw), dst = toRel(dstRaw);
        if (src in filesOnDisk) { filesOnDisk[dst] = filesOnDisk[src]; delete filesOnDisk[src]; }
        for (const k of Object.keys(filesOnDisk)) {
          if (k.startsWith(`${src}/`)) { filesOnDisk[`${dst}${k.slice(src.length)}`] = filesOnDisk[k]; delete filesOnDisk[k]; }
        }
        for (const d of [...dirsOnDisk]) {
          if (d === src || d.startsWith(`${src}/`)) { dirsOnDisk.delete(d); dirsOnDisk.add(`${dst}${d.slice(src.length)}`); }
        }
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "cp" && args?.length >= 3) {
        const src = args[args.length - 2].replace(/^\/(?:repo|remote)\//, "");
        const dst = args[args.length - 1].replace(/^\/(?:repo|remote)\//, "");
        if (src in filesOnDisk) filesOnDisk[dst] = filesOnDisk[src];
        for (const k of Object.keys(filesOnDisk)) {
          if (k.startsWith(`${src}/`)) filesOnDisk[`${dst}${k.slice(src.length)}`] = filesOnDisk[k];
        }
        for (const d of [...dirsOnDisk]) {
          if (d === src || d.startsWith(`${src}/`)) dirsOnDisk.add(`${dst}${d.slice(src.length)}`);
        }
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "rm" && args?.length) {
        for (const raw of args.slice(2)) {
          if (raw.startsWith("/app/")) { delete trashOnDisk[raw]; continue; }
          const rel = raw.replace(/^\/(?:repo|remote)\//, "");
          delete filesOnDisk[rel];
          for (const k of Object.keys(filesOnDisk)) {
            if (k.startsWith(`${rel}/`)) delete filesOnDisk[k];
          }
          for (const d of [...dirsOnDisk]) {
            if (d === rel || d.startsWith(`${rel}/`)) dirsOnDisk.delete(d);
          }
        }
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "python3" && args?.[1]?.includes("os.stat")) {
        const p = args[2], rel = p.replace(/^\/(?:repo|remote)\//, "");
        if (p in trashOnDisk) return { code: 0, stdout: "file|0|100\n", stderr: "" };
        if (rel in filesOnDisk) return { code: 0, stdout: `file|${filesOnDisk[rel].length}|100\n`, stderr: "" };
        if (dirsOnDisk.has(rel)) return { code: 0, stdout: "dir|0|100\n", stderr: "" };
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

describe("in-tree naming and reveal", () => {
  function drawHarness() {
    const timers = [], scrolled = [], ranges = [];
    cx.timer.after = booking(() => timers);
    view = makeView();
    view.treeScroll.scroll_to_item = (index) => scrolled.push(index);
    view.inlineBox.set_selected_range = (range) => ranges.push(range);
    const draw = () => {
      stand.clicks = {};
      const tree = view.render(cx);
      timers.splice(0).forEach(({ fn }) => fn(cx));
      return tree;
    };
    return { scrolled, ranges, draw };
  }

  const click = (id, clicks = 1) => stand.clicks[id]({ click_count: clicks }, cx);
  const key = (tree, keystroke) => byId(tree, "files").calls.find(([k]) => k === "on_key_down")[1]({ keystroke, key: keystroke }, cx);
  const rightClick = (tree, id) => byId(tree, id).calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
  const treeIds = (tree) => inside(byId(tree, "files-tree")).map((row) => val(row, "id")).filter(Boolean);

  test("root and collapsed-folder create drafts appear at their insertion points and Escape writes nothing", async () => {
    dirsOnDisk.add("src");
    const { draw, scrolled } = drawHarness();
    await flush();
    draw();
    click("files-new-file");
    let tree = draw();
    expect(treeIds(tree).slice(0, 2)).toEqual(["files-inline-edit", "file-src"]);
    expect(scrolled).toEqual([0]);
    view.inlineBox.set_value("not-saved.js");
    key(tree, "escape");
    expect(treeIds(draw())).not.toContain("files-inline-edit");
    expect(filesOnDisk["not-saved.js"]).toBeUndefined();

    rightClick(draw(), "file-src");
    nextCmd("menu-new-folder");
    await flush();
    tree = draw();
    expect(treeIds(tree).slice(0, 2)).toEqual(["file-src", "files-inline-edit"]);
    expect(val(byId(tree, "files-inline-edit"), "pl")).toBeGreaterThan(val(byId(tree, "file-src"), "pl"));
    expect(scrolled.at(-1)).toBe(1);
    click("file-a.js");
    expect(treeIds(draw())).not.toContain("files-inline-edit");
    expect([...dirsOnDisk]).toEqual(["src"]);
  });

  test("creation from a file uses its parent and retries invalid and duplicate drafts before revealing a nested file", async () => {
    filesOnDisk["src/current.js"] = "keep";
    const { draw, scrolled } = drawHarness();
    await flush();
    draw();
    click("file-src");
    await flush();
    draw();
    click("file-src/current.js", 2);
    await flush();
    draw();
    click("files-filter-btn");
    view.filterBox.type("current");
    draw();
    click("files-new-file");
    expect(view.filterBox.value()).toBe("");
    expect(treeIds(draw()).slice(0, 3)).toEqual(["file-src", "files-inline-edit", "file-src/current.js"]);

    for (const [draft, error] of [["/bad.js", "Cannot start with /"], ["current.js", "already exists"]]) {
      view.inlineBox.set_value(draft);
      view.inlineBox.submit();
      await flush();
      expect(words(byId(draw(), "files-inline-edit")).join(" ")).toContain(error);
      expect(view.inlineBox.value()).toBe(draft);
      expect(view.inlineBox.held).toBe(true);
    }
    expect(filesOnDisk["src/current.js"]).toBe("keep");
    view.inlineBox.set_value("deep/new.js");
    view.inlineBox.submit();
    view.inlineBox.submit();
    await flush();
    const tree = draw();
    expect(filesOnDisk["src/deep/new.js"]).toBe("");
    expect(treeIds(tree)).toContain("file-src/deep/new.js");
    expect(scrolled.at(-1)).toBe(treeIds(tree).indexOf("file-src/deep/new.js"));
    expect(inside(byId(tree, "tab-src/deep/new.js")).some((child) => child.calls?.some(([k]) => k === "italic"))).toBe(false);
    view.undo(cx);
    await flush();
    expect(filesOnDisk["src/deep/new.js"]).toBeUndefined();
    expect(view.getHistory().undo).toEqual([]);
  });

  test("F2 replaces the row, selects the stem or whole dotfile, and rejects the same nested name allowed by creation", async () => {
    filesOnDisk[".env"] = "value";
    const { draw, ranges } = drawHarness();
    await flush();
    draw();
    click("file-a.js", 2);
    await flush();
    cx.focus = true;
    key(draw(), "f2");
    let tree = draw();
    expect(treeIds(tree)).not.toContain("file-a.js");
    expect(treeIds(tree)).toContain("files-inline-edit");
    expect(ranges.at(-1)).toEqual({ start: 0, end: 1 });
    view.inlineBox.set_value("deep/new.js");
    view.inlineBox.submit();
    expect(words(byId(draw(), "files-inline-edit")).join(" ")).toContain("Slashes are not allowed");
    expect(filesOnDisk["deep/new.js"]).toBeUndefined();
    click("file-.env", 2);
    cx.focus = true;
    key(draw(), "f2");
    tree = draw();
    expect(ranges.at(-1)).toEqual({ start: 0, end: 4 });
    key(tree, "escape");
    expect(filesOnDisk[".env"]).toBe("value");
  });

  test("a nested folder stays expanded and a capped result is reported without editing another row", async () => {
    for (let i = 0; i < 500; i++) filesOnDisk[`item-${String(i).padStart(3, "0")}.js`] = "";
    const { draw, scrolled } = drawHarness();
    await flush();
    draw();
    click("files-new-folder");
    view.inlineBox.set_value("nested/leaf");
    view.inlineBox.submit();
    await flush();
    const created = draw();
    expect(dirsOnDisk.has("nested/leaf")).toBe(true);
    const folder = byId(created, "file-nested/leaf");
    expect(all(folder).some((el) => el?.calls?.[0]?.[1] === "mods/files-plus/chevron-down.svg")).toBe(true);
    const lastScroll = scrolled.at(-1);

    rightClick(created, "files-tree");
    nextCmd("menu-new-file");
    await tick();
    draw();
    view.inlineBox.set_value("zz-hidden.js");
    view.inlineBox.submit();
    await flush();
    const capped = draw();
    expect(filesOnDisk["zz-hidden.js"]).toBe("");
    expect(treeIds(capped)).not.toContain("file-zz-hidden.js");
    expect(treeIds(capped)).not.toContain("files-inline-edit");
    expect(notifications.at(-1)?.title).toBe("File tree limit");
    expect(scrolled.at(-1)).toBe(0); // The root naming row, not a substitute reveal.
    expect(lastScroll).toBe(1);
  });

  test("a delayed tab reveal cannot supersede a newer tab or scroll a hidden or filtered-out row", async () => {
    filesOnDisk["src/nested/leaf.js"] = "leaf";
    const { draw, scrolled } = drawHarness();
    await flush();
    draw();
    click("file-src");
    await flush();
    draw();
    click("file-src/nested");
    await flush();
    draw();
    click("file-src/nested/leaf.js", 2);
    await flush();
    draw();
    click("file-a.js", 2);
    click("files-collapse-all");
    await flush();
    draw();
    const exec = stand.herdr.exec;
    let finish;
    stand.herdr.exec = async (cmd, args) => {
      if (cmd === "sh" && args[3] === "/repo/src") await new Promise((resolve) => { finish = resolve; });
      return exec(cmd, args);
    };
    click("tab-src/nested/leaf.js");
    await tick();
    click("tab-a.js");
    finish();
    await flush();
    draw();
    expect(scrolled).toEqual([treeIds(draw()).indexOf("file-a.js")]);
    expect(treeIds(draw())).not.toContain("file-src/nested/leaf.js");

    stand.herdr.exec = exec;
    click("files-filter-btn");
    view.filterBox.type("a.js");
    draw();
    click("tab-src/nested/leaf.js");
    await flush();
    draw();
    expect(view.filterBox.value()).toBe("a.js");
    expect(scrolled).toHaveLength(1);
    click("files-filter-clear");
    draw();

    click("files-toggle-tree");
    draw();
    click("tab-src/nested/leaf.js");
    await flush();
    expect(byId(draw(), "files-tree")).toBeUndefined();
    expect(scrolled).toHaveLength(1);
    click("files-toggle-tree");
    const shown = draw();
    expect(scrolled.at(-1)).toBe(treeIds(shown).indexOf("file-src/nested/leaf.js"));
  });
});

describe("grouped file operations", () => {
  const draw = () => { stand.clicks = {}; return view.render(cx); };
  const click = (path, modifiers, click_count = 1) => stand.clicks[`file-${path}`]({ modifiers, click_count }, cx);
  const right = (tree, path) => byId(tree, path === "" ? "files-tree" : `file-${path}`).calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
  const key = (keystroke) => {
    cx.focus = true;
    byId(draw(), "files").calls.find(([k]) => k === "on_key_down")[1]({ keystroke }, cx);
  };
  const command = async (name) => { nextCmd(name.replace(/^files-plus\./, "")); await flush(); };

  test("modified selection does not open entries; a context group deduplicates descendants", async () => {
    dirsOnDisk.add("src");
    filesOnDisk["src/child.js"] = "child";
    view = makeView();
    await flush();
    draw();
    click("src");
    await flush();
    draw();
    click("src/child.js", { control: true }, 2);
    expect(byId(draw(), "tab-src/child.js")).toBeUndefined();
    key("shift-up");
    right(draw(), "src");
    const options = overlays.at(-1).props.items;
    expect(options.find((it) => it[1] === "files-plus.menu-rename")?.[7]?.disabled).toBe(true);
    expect(options.find((it) => it[1] === "files-plus.menu-delete")?.[7]?.disabled).toBe(true);
    key("shift-delete");
    expect(overlays.at(-1).mod).toBe("row-menu");
    await command("menu-duplicate");
    expect(filesOnDisk["src copy/child.js"]).toBe("child");
    expect(filesOnDisk["src/child copy.js"]).toBeUndefined();
    expect(filesOnDisk["src copy/child copy.js"]).toBeUndefined();
  });

  test("a failed middle cut does not block the next entry and remains first on retry", async () => {
    dirsOnDisk.add("dest");
    filesOnDisk["dest/b.js"] = "reserved";
    view = makeView();
    await flush();
    draw();
    click("a.js", undefined, 2);
    await flush();
    view.tabData.get("a.js").editor.type("unsaved cut draft", cx);
    draw();
    click("b.js", { platform: true });
    click("doc.pdf", { control: true });
    key("ctrl-x");
    right(draw(), "dest");
    await command("menu-paste");

    expect(filesOnDisk["dest/a.js"]).toBe("console.log('a');\n");
    expect(filesOnDisk["dest/b.js"]).toBe("reserved");
    expect(filesOnDisk["dest/doc.pdf"]).toBe("%PDF-1.4\0binary");
    expect(notifications.at(-1)?.body).toContain("b.js");
    expect(view.tabData.get("dest/a.js").editor.value()).toBe("unsaved cut draft");

    await command("menu-undo");
    expect(filesOnDisk["a.js"]).toBe("console.log('a');\n");
    expect(filesOnDisk["doc.pdf"]).toBe("%PDF-1.4\0binary");
    expect(view.tabData.get("a.js").editor.value()).toBe("unsaved cut draft");
    await command("menu-redo");
    delete filesOnDisk["dest/b.js"];
    await command("menu-paste");
    expect(filesOnDisk["dest/b.js"]).toBe("console.log('b');\n");
    expect(filesOnDisk["b.js"]).toBeUndefined();
  });

  test("a macOS destination directory appearing during Cut is not used as a container", async () => {
    dirsOnDisk.add("dest");
    stand.herdr.window = () => ({ platform: "macos", active: true });
    const exec = stand.herdr.exec;
    stand.herdr.exec = async (cmd, args, opts) => {
      if (cmd === "/usr/bin/osascript") {
        const [, destination] = args.slice(-2);
        dirsOnDisk.add(destination.slice("/repo/".length));
        return { code: 1, stdout: "", stderr: "A file with the same name already exists" };
      }
      return exec(cmd, args, opts);
    };
    view = makeView();
    await flush();
    draw();
    click("a.js");
    key("cmd-x");
    right(draw(), "dest");
    await command("menu-paste");
    expect(filesOnDisk["a.js"]).toBeDefined();
    expect(filesOnDisk["dest/a.js/a.js"]).toBeUndefined();
    expect(notifications.at(-1)?.body).toContain("same name already exists");
    expect(view.getHistory().undo).toEqual([]);
  });

  test("hidden and toggled-off marks do not leak into a root paste or an operation", async () => {
    filesOnDisk["src/child.js"] = "child";
    view = makeView();
    await flush();
    draw();
    click("src");
    await flush();
    draw();
    click("src/child.js", { control: true });
    draw();
    click("a.js", { control: true });
    right(draw(), "src");
    await command("menu-toggle-folder");
    draw();
    click("a.js", { control: true });
    click("src", { control: true });
    key("ctrl-d");
    await flush();
    expect(filesOnDisk["a copy.js"]).toBeUndefined();
    expect(filesOnDisk["src copy/child.js"]).toBeUndefined();

    draw();
    click("a.js");
    key("ctrl-c");
    draw();
    click("a.js", { control: true });
    key("ctrl-v");
    await flush();
    const tree = draw();
    expect(byId(tree, "files-inline-edit")).toBeDefined();
    key("escape");
    expect(filesOnDisk["a copy.js"]).toBe("console.log('a');\n");
  });

  test("a stale workspace stops a pending batch and late confirmation cannot authorize the new workspace", async () => {
    view = makeView();
    await flush();
    draw();
    click("a.js");
    click("b.js", { shift: true });
    key("delete");
    const confirmation = overlays.at(-1).props.command.name;
    const originalPanes = stand.herdr.panes;
    stand.herdr.panes = () => [{ pane: "p1", cwd: "/other" }];
    draw();
    await flush();
    await command(confirmation);
    expect(filesOnDisk["a.js"]).toBeDefined();

    stand.herdr.panes = originalPanes;
    draw();
    await flush();
    draw();
    click("a.js");
    click("b.js", { shift: true });
    const exec = stand.herdr.exec;
    let release;
    stand.herdr.exec = async (cmd, args) => {
      if (cmd === "cp" && args.at(-1) === "/repo/a copy.js") await new Promise((resolve) => { release = resolve; });
      return exec(cmd, args);
    };
    key("ctrl-d");
    await tick();
    stand.herdr.panes = () => [{ pane: "p1", cwd: "/other" }];
    draw();
    release();
    await flush();
    expect(filesOnDisk["a copy.js"]).toBeDefined();
    expect(filesOnDisk["b copy.js"]).toBeUndefined();
    expect(view.getHistory().undo).toEqual([]);

    stand.herdr.panes = originalPanes;
    draw();
    await flush();
    key("ctrl-z");
    await flush();
    expect(filesOnDisk["a copy.js"]).toBeUndefined();
    await view.close();
  });

  test("close drains an already-started stash and does not start the next deletion", async () => {
    view = makeView();
    await flush();
    draw();
    click("a.js");
    click("b.js", { shift: true });
    key("delete");
    const exec = stand.herdr.exec;
    let release;
    stand.herdr.exec = async (cmd, args) => {
      if (cmd === "mv" && args.at(-2) === "/repo/a.js") await new Promise((resolve) => { release = resolve; });
      return exec(cmd, args);
    };
    nextCmd(overlays.at(-1).props.command.name.replace(/^files-plus\./, ""));
    await tick();
    const closed = view.close();
    key("ctrl-d");
    release();
    await closed;
    expect(filesOnDisk["a.js"]).toBeUndefined();
    expect(filesOnDisk["b.js"]).toBeDefined();
    expect(filesOnDisk["b copy.js"]).toBeUndefined();
    expect(Object.keys(trashOnDisk)).toEqual([]);
  });

  test("group imports undo as one and redo preserved bytes independently, with retryable conflicts", async () => {
    view = makeView();
    await flush();
    draw();
    click("a.js");
    click("b.js", { shift: true });
    key("ctrl-c");
    key("escape");
    key("ctrl-v");
    await flush();
    expect(filesOnDisk["a copy.js"]).toBe("console.log('a');\n");
    expect(filesOnDisk["b copy.js"]).toBe("console.log('b');\n");
    expect(byId(draw(), "files-inline-edit")).toBeUndefined();

    key("ctrl-z");
    await flush();
    expect(filesOnDisk["a copy.js"]).toBeUndefined();
    expect(filesOnDisk["b copy.js"]).toBeUndefined();
    delete filesOnDisk["a.js"];
    const exec = stand.herdr.exec;
    stand.herdr.exec = async (cmd, args) => {
      if (cmd === "mv" && args.at(-1) === "/repo/b copy.js") filesOnDisk["b copy.js"] = "do not overwrite";
      return exec(cmd, args);
    };
    key("ctrl-y");
    await flush();
    expect(filesOnDisk["a copy.js"]).toBe("console.log('a');\n");
    expect(filesOnDisk["b copy.js"]).toBe("do not overwrite");
    expect(notifications.at(-1)?.body).toContain("b copy.js");
    stand.herdr.exec = exec;
    delete filesOnDisk["b copy.js"];
    key("ctrl-y");
    await flush();
    expect(filesOnDisk["b copy.js"]).toBe("console.log('b');\n");
    key("ctrl-z");
    await flush();
    expect(filesOnDisk["a copy.js"]).toBeUndefined();
    expect(filesOnDisk["b copy.js"]).toBeUndefined();
    expect(Object.keys(trashOnDisk).length).toBe(2);
    draw();
    stand.clicks["files-new-file"]({}, cx);
    view.inlineBox.set_value("invalidate-redo.js");
    view.inlineBox.submit();
    await flush();
    expect(Object.keys(trashOnDisk)).toEqual([]);
    await view.close();
  });

  test("a group delete uses a replacement-safe single-use confirmation and restores dirty tabs", async () => {
    view = makeView();
    await flush();
    draw();
    click("a.js", undefined, 2);
    await flush();
    view.tabData.get("a.js").editor.type("unsaved deleted draft", cx);
    draw();
    click("b.js", { shift: true });
    key("delete");
    const stale = overlays.at(-1);
    expect(stale).toMatchObject({ mod: "confirm-safe", width: 560, height: 360, props: { paths: ["/repo/a.js", "/repo/b.js"] } });
    expect(stale.props.warn).toMatch(/session/i);
    expect(stale.props.note).toMatch(/unsaved/i);
    expect(filesOnDisk["a.js"]).toBeDefined(); // Cancel doesn't issue a command.
    key("delete");
    const confirmed = overlays.at(-1).props.command.name;
    await command(stale.props.command.name);
    expect(filesOnDisk["a.js"]).toBeDefined();
    await command(confirmed);
    expect(filesOnDisk["a.js"]).toBeUndefined();
    expect(filesOnDisk["b.js"]).toBeUndefined();
    await command("menu-undo");
    expect(view.tabData.get("a.js").editor.value()).toBe("unsaved deleted draft");
    await command(confirmed);
    expect(filesOnDisk["a.js"]).toBeDefined();
    expect(filesOnDisk["b.js"]).toBeDefined();
  });
});

describe("Windows clipboard in the Files tree", () => {
  const draw = () => { stand.clicks = {}; return view.render(cx); };
  const key = (keystroke) => {
    cx.focus = true;
    byId(draw(), "files").calls.find(([name]) => name === "on_key_down")[1]({ keystroke }, cx);
  };
  const click = (path) => {
    draw();
    stand.clicks[`file-${path}`]({ click_count: 1 }, cx);
  };
  const menu = (path = "") => {
    const id = path ? `file-${path}` : "files-tree";
    byId(draw(), id).calls.find(([name]) => name === "on_mouse_down")[2]({}, cx);
    return overlays.at(-1).props.items;
  };
  const command = async (name) => { nextCmd(`menu-${name}`); await flush(); };
  const noticeText = () => notifications.map(({ title, body }) => `${title} ${body}`).join("\n");
  const pixelBytes = "\x89PNG\r\n\x1a\nfake screenshot";

  async function mountWindows({ wsl = true, machine = null } = {}) {
    const root = machine ? "/remote" : wsl ? "/repo" : "C:/repo";
    const winRoot = wsl ? "\\\\wsl.localhost\\TestDistro\\repo" : "C:\\repo";
    let active = true, space = "s1", sequence = 17, kind = "empty", descriptors = [], pixels;
    let sequenceReply, readError, cleanupFailure, moveCleanupWarning, exportedPaths = [];
    const pauses = new Map(), manifests = new Map(), staged = new Map(), external = new Map(), images = new Map();
    const timers = [], ranges = [], scrolled = [];
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    const json = (value) => ok(JSON.stringify(value));
    const fail = (error) => json({ error });
    const pauseAt = async (action) => {
      const gate = pauses.get(action);
      if (!gate) return;
      pauses.delete(action);
      gate.started = true;
      await gate.pending;
    };
    const relative = (path) => path.replace(/\\/g, "/").slice(winRoot.length + 1);
    const publish = (nextKind, nextDescriptors = []) => {
      sequence++;
      kind = nextKind;
      descriptors = nextDescriptors;
    };
    const descriptor = ({ path, isDir = false }, index) => ({ index, path, name: path.split("\\").at(-1), isDir });
    const listing = (dir) => {
      const prefix = dir ? `${dir}/` : "", entries = new Map();
      for (const path of [...Object.keys(filesOnDisk), ...dirsOnDisk]) {
        if (!path.startsWith(prefix) || path === dir) continue;
        const [name, child] = path.slice(prefix.length).split("/");
        entries.set(name, Boolean(child || dirsOnDisk.has(path) || entries.get(name)));
      }
      return [...entries].map(([name, dir]) => ({ name, dir }));
    };
    cx.timer.after = booking(() => timers);
    stand.herdr.window = () => ({ platform: "windows", active });
    stand.herdr.settings = () => ({ zoom: 1, font_family: "Geist Mono", font_size: 12, wsl });
    if (!wsl) stand.herdr.appHome = () => "D:/fixture-app";
    stand.herdr.spaces = () => [{ id: space, folder: root, machine, active: true, tabs: [] }];
    stand.herdr.panes = () => [{ pane: "p1", cwd: root }];
    stand.herdr.focused = () => ({ space, pane: "p1", cwd: root });
    stand.herdr.readTextFile = async (path) => filesOnDisk[path.slice(root.length + 1)] ?? null;

    const fs = stand.herdr.exec;
    stand.herdr.exec = async (cmd, args, opts) => {
      if (cmd === "wslpath") {
        expect(wsl).toBe(true);
        expect(args).toContain("-w");
        if (args.at(-1) === "/") return ok("\\\\wsl.localhost\\TestDistro\\\n");
        expect(args.at(-1)).toBe(root);
        return ok(`${winRoot}\n`);
      }
      const encoded = args.indexOf("-EncodedCommand");
      const linuxHelper = wsl && cmd === "python3" && args[0] === "-c" && /^ey[A-Za-z0-9+/]+=*$/.test(args[2] ?? "");
      if (encoded < 0 && !linuxHelper) {
        if (cmd !== "powershell" || wsl) return fs(cmd, args, opts);
        // Native Files listing and stat use ordinary PowerShell commands, not clipboard helpers.
        const script = args.at(-1);
        const path = /'((?:[^']|'')*)'$/.exec(script)?.[1]?.replace(/''/g, "'");
        const rel = path?.slice(root.length + 1);
        if (script.includes("Get-ChildItem -LiteralPath")) return json(listing(rel));
        if (script.includes("Test-Path -LiteralPath")) {
          if (dirsOnDisk.has(rel)) return ok("dir|0|100");
          return ok(rel in filesOnDisk ? `file|${filesOnDisk[rel].length}|100` : "missing");
        }
        if (script.includes("New-Item -ItemType Directory")) return ok();
        const asDisk = (target) => target.replaceAll("\\", "/").replace(/^D:\/fixture-app\//, "/app/").replace(/^C:\/repo\//, "/repo/");
        const quoted = () => [...script.slice(script.lastIndexOf("\n") + 1).matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));
        if (script.includes("param($s,$d,$id,$action,$proof)")) {
          const [source, destination, , action] = quoted().slice(-5);
          if (action === "prepare") return ok(Array(3).fill("00000001:0000000000000001").join("|"));
          if (action === "publish") {
            await fs("mv", ["-nT", "--", asDisk(source), asDisk(destination)], opts);
            return ok("published");
          }
          if (action === "cleanup-published") {
            return moveCleanupWarning ? { code: 1, stdout: "", stderr: moveCleanupWarning } : ok();
          }
        }
        if (script.includes("[IO.Directory]::Move($s,$d)")) {
          return fs("mv", ["-nT", "--", ...quoted().slice(-2).map(asDisk)], opts);
        }
        throw new Error("Unexpected native Files command");
      }
      if (!linuxHelper) {
        expect(cmd).toBe(wsl ? "powershell.exe" : "powershell");
        expect(args).toContain("-STA");
        expect(args).toContain("-NoProfile");
        expect(args).toContain("-NonInteractive");
      }
      execLog.push([cmd, ...args]);
      const script = linuxHelper ? "" : Buffer.from(args[encoded + 1], "base64").toString("utf16le");
      const embedded = (variable) => new RegExp(`\\$${variable}\\s*=\\s*'([A-Za-z0-9+/=]+)'`).exec(script)?.[1];
      const p = JSON.parse(Buffer.from(linuxHelper ? args[2] : embedded("payload"), "base64").toString("utf8"));
      expect(linuxHelper).toBe(wsl && ["stage", "commit", "discard", "inspect"].includes(p.action));
      switch (p.action) {
        case "sequence": {
          const sample = sequenceReply ?? sequence;
          sequenceReply = undefined;
          await pauseAt("sequence");
          return sample instanceof Error ? fail(sample.message) : json({ sequence: sample });
        }
        case "read": {
          if (readError) return fail(readError);
          const content = kind === "files" ? Buffer.from(JSON.stringify(descriptors)) : Buffer.alloc(0);
          const chunks = [];
          for (let i = 0; i < content.length; i += 8192) {
            chunks.push({ index: chunks.length, data: content.subarray(i, i + 8192).toString("base64") });
          }
          return ok([
            { sequence, kind, count: descriptors.length, bytes: content.length, chunks: chunks.length },
            ...chunks, { sequence },
          ].map((line) => JSON.stringify(line)).join("\n") + "\n");
        }
        case "copyBegin":
          manifests.set(p.id, []);
          return json({ ok: true });
        case "copyChunk": {
          const chunks = manifests.get(p.id);
          expect(p.index).toBe(chunks.length);
          chunks.push(Buffer.from(embedded("chunk"), "base64"));
          return json({ ok: true });
        }
        case "copy": {
          await pauseAt("copyFinish");
          const chunks = manifests.get(p.id), content = Buffer.concat(chunks);
          expect(content.length).toBe(p.bytes);
          expect(chunks.length).toBe(p.chunks);
          exportedPaths = JSON.parse(content.toString("utf8"));
          expect(exportedPaths.length).toBe(p.count);
          publish("files", exportedPaths.map((path, index) => descriptor({ path, isDir: dirsOnDisk.has(relative(path)) }, index)));
          return json({ ok: true });
        }
        case "copyDiscard":
          if (cleanupFailure) return fail(cleanupFailure);
          manifests.delete(p.id);
          return json({ ok: true });
        case "sourceGuard":
          return json({ identity: "fake:external-source" });
        case "image": {
          if (kind !== "image" || p.sequence !== sequence) return fail("Clipboard has changed");
          const path = `C:\\Temp\\fake-${p.id}.png`;
          images.set(path, pixels);
          return json({ path });
        }
        case "imageDiscard":
          images.delete(`C:\\Temp\\fake-${p.id}.png`);
          return json({ ok: true });
        case "stage": {
          expect(p.root).toBe(winRoot);
          await pauseAt("stage");
          if (p.sequence !== sequence) return fail("Clipboard has changed");
          let entries, isDir = false;
          if (kind === "image" && p.item.kind === "image") {
            const bytes = linuxHelper ? images.get(p.imagePath) : pixels;
            if (bytes === undefined) return fail("Staged screenshot no longer exists");
            entries = { "": bytes };
          } else {
            const source = descriptors[p.item.index];
            if (kind !== "files" || !source || source.path !== p.item.path || p.item.kind !== "file") return fail("Clipboard file has changed");
            isDir = source.isDir;
            entries = external.get(source.path)?.entries;
            if (!entries && source.path.startsWith(`${winRoot}\\`)) {
              const rel = relative(source.path);
              if (rel in filesOnDisk) entries = { "": filesOnDisk[rel] };
            }
            if (!entries) return fail("Source no longer exists");
          }
          const receipt = { id: p.id, root: p.root, path: p.path, identities: { stage: `fake:${p.id}`, object: `object:${p.id}` } };
          staged.set(p.id, { receipt, entries: { ...entries }, isDir, sequence });
          await pauseAt("stageReply");
          return json(receipt);
        }
        case "commit": {
          const stage = staged.get(p.id);
          if (!stage || stage.sequence !== sequence || p.sequence !== sequence) return fail("Clipboard has changed");
          expect([p.root, p.path]).toEqual([stage.receipt.root, stage.receipt.path]);
          const { path } = stage.receipt;
          if (path in filesOnDisk || dirsOnDisk.has(path)) return fail("Destination already exists");
          if (stage.isDir) dirsOnDisk.add(path);
          for (const [sub, bytes] of Object.entries(stage.entries)) filesOnDisk[sub ? `${path}/${sub}` : path] = bytes;
          staged.delete(stage.receipt.id);
          return json({ committed: true });
        }
        case "discard": {
          if (cleanupFailure) return fail(cleanupFailure);
          const stage = staged.get(p.id);
          if (stage) expect([p.root, p.path]).toEqual([stage.receipt.root, stage.receipt.path]);
          staged.delete(p.id);
          return json({ ok: true });
        }
        case "inspect": {
          const stage = staged.get(p.id);
          return json(stage ? { state: "staged", receipt: stage.receipt } : { state: "missing" });
        }
        default: throw new Error(`Unexpected clipboard action: ${p.action}`);
      }
    };

    view = makeView();
    view.inlineBox.set_selected_range = (range) => ranges.push(range);
    view.treeScroll.scroll_to_item = (index) => scrolled.push(index);
    const render = view.render.bind(view);
    view.render = (cx) => {
      const tree = render(cx);
      timers.splice(0).forEach(({ fn }) => fn(cx));
      return tree;
    };
    await flush();
    return {
      external, staged, images, ranges, scrolled,
      active: (value) => { active = value; },
      space: (value) => { space = value; },
      get paths() { return exportedPaths; },
      get sequence() { return sequence; },
      nextSequence: (value) => { sequenceReply = value; },
      failRead: (value) => { readError = value; },
      failCleanup: (value) => { cleanupFailure = value; },
      moveCleanupWarning: (value) => { moveCleanupWarning = value; },
      text: () => publish("empty"),
      image: (value) => { pixels = value; publish("image"); },
      files: (items, { explorerCut = false } = {}) => {
        for (const item of items) external.set(item.path, { ...item, explorerCut });
        publish("files", items.map(descriptor));
      },
      pause(action) {
        const gate = { started: false };
        gate.pending = new Promise((release) => { gate.release = release; });
        pauses.set(action, gate);
        return gate;
      },
    };
  }

  test("temporary clipboard cleanup failure does not suppress a queued Paste or its Undo", async () => {
    dirsOnDisk.add("dest");
    const os = await mountWindows();
    os.failCleanup("temporary file is busy");
    click("a.js");
    key("ctrl-c");
    click("dest");
    key("ctrl-v");
    await flush();
    expect(filesOnDisk["dest/a.js"]).toBe(filesOnDisk["a.js"]);
    expect(noticeText()).toContain("temporary file is busy");
    key("ctrl-z");
    await flush();
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
    expect(filesOnDisk["a.js"]).toBeDefined();
  });

  test("native Copy reaches Explorer before immediate Paste and never falls back after outside text", async () => {
    dirsOnDisk.add("dest");
    dirsOnDisk.add("other");
    const source = "雪's file.txt";
    filesOnDisk[source] = "source bytes";
    const os = await mountWindows({ wsl: false });
    click(source);
    const held = os.pause("copyFinish");
    key("ctrl-c");
    click("dest");
    key("ctrl-v");
    await flush();
    expect(held.started).toBe(true);
    expect(filesOnDisk[`dest/${source}`]).toBeUndefined();
    held.release();
    await flush();
    expect(os.paths).toEqual([`C:\\repo\\${source}`]);
    expect(filesOnDisk[`dest/${source}`]).toBe("source bytes");
    expect(filesOnDisk[source]).toBe("source bytes");

    os.text();
    menu("other");
    await command("paste");
    expect(filesOnDisk[`other/${source}`]).toBeUndefined();
  });

  test("WSL Paste is available with no private clipboard and copies Explorer cut files and folders as one undoable group", async () => {
    dirsOnDisk.add("dest");
    const os = await mountWindows();
    const p = "D:\\Explorer\\雪's file.bin", d = "D:\\Explorer\\photos";
    os.files([
      { path: p, entries: { "": "\0binary\xff" } },
      { path: d, isDir: true, entries: { "child.txt": "photo folder" } },
    ], { explorerCut: true });

    expect(menu("dest").find((it) => it[0] === "Paste")?.[7]?.disabled).toBe(false);
    await command("paste");
    expect(filesOnDisk["dest/雪's file.bin"]).toBe("\0binary\xff");
    expect(filesOnDisk["dest/photos/child.txt"]).toBe("photo folder");
    expect(os.external.get(p).entries[""]).toBe("\0binary\xff");
    expect(os.external.get(d).entries["child.txt"]).toBe("photo folder");
    expect(byId(draw(), "file-dest/雪's file.bin")).toBeDefined();

    os.text();
    key("ctrl-z");
    await flush();
    expect(filesOnDisk["dest/雪's file.bin"]).toBeUndefined();
    expect(filesOnDisk["dest/photos/child.txt"]).toBeUndefined();
    key("ctrl-y");
    await flush();
    expect(filesOnDisk["dest/雪's file.bin"]).toBe("\0binary\xff");
    expect(filesOnDisk["dest/photos/child.txt"]).toBe("photo folder");
  });

  test("Paste waits while Cut samples a sequence, then moves only after the sample succeeds", async () => {
    dirsOnDisk.add("dest");
    const os = await mountWindows();
    const held = os.pause("sequence");
    click("a.js");
    key("ctrl-x");
    menu("dest");
    await command("paste");
    expect(held.started).toBe(true);
    expect(byId(draw(), "files-preparing-cut")).toBeDefined();
    expect(noticeText()).toMatch(/preparing cut|wait/i);
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
    expect(filesOnDisk["a.js"]).toBeDefined();

    held.release();
    await flush();
    menu("dest");
    await command("paste");
    expect(filesOnDisk["a.js"]).toBeUndefined();
    expect(filesOnDisk["dest/a.js"]).toBe("console.log('a');\n");
    key("ctrl-z");
    await flush();
    expect(filesOnDisk["a.js"]).toBe("console.log('a');\n");
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
  });

  for (const [label, reply] of [["zero", 0], ["failed", new Error("Clipboard unavailable")]]) {
    test(`${label} sequence cancels Cut preparation without reusing an earlier Cut`, async () => {
      dirsOnDisk.add("dest");
      const os = await mountWindows();
      click("a.js");
      key("ctrl-x");
      await flush();

      os.nextSequence(reply);
      click("b.js");
      key("ctrl-x");
      await flush();
      expect(notifications.length).toBeGreaterThan(0);
      menu("dest");
      await command("paste");
      expect(filesOnDisk["a.js"]).toBeDefined();
      expect(filesOnDisk["b.js"]).toBeDefined();
      expect(filesOnDisk["dest/a.js"]).toBeUndefined();
      expect(filesOnDisk["dest/b.js"]).toBeUndefined();
    });
  }

  test("pending Cut follows a rename without moving a replacement at the old path", async () => {
    dirsOnDisk.add("dest");
    const os = await mountWindows();
    const held = os.pause("sequence");
    click("a.js");
    key("ctrl-x");
    key("f2");
    expect(byId(draw(), "files-inline-edit")).toBeDefined();
    view.inlineBox.set_value("renamed.js");
    view.inlineBox.submit();
    await flush();
    expect(filesOnDisk["renamed.js"]).toBe("console.log('a');\n");
    filesOnDisk["a.js"] = "replacement";
    held.release();
    await flush();
    menu("dest");
    await command("paste");
    expect(filesOnDisk["dest/renamed.js"]).toBe("console.log('a');\n");
    expect(filesOnDisk["a.js"]).toBe("replacement");
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
  });

  test("deleting a pending Cut item does not let Paste move its replacement", async () => {
    dirsOnDisk.add("dest");
    const os = await mountWindows();
    const held = os.pause("sequence");
    click("a.js");
    key("ctrl-x");
    key("delete");
    await flush();
    expect(filesOnDisk["a.js"]).toBeUndefined();
    filesOnDisk["a.js"] = "replacement";
    held.release();
    await flush();
    menu("dest");
    await command("paste");
    expect(filesOnDisk["a.js"]).toBe("replacement");
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
  });

  test("a Copy queued in another workspace cannot block an Explorer Paste here", async () => {
    dirsOnDisk.add("dest");
    const os = await mountWindows();
    const old = os.pause("copyFinish");
    click("a.js");
    key("ctrl-c");
    await flush();
    expect(old.started).toBe(true);
    os.space("new-workspace");
    draw();
    await flush();
    os.files([{ path: "D:\\Explorer\\outside.txt", entries: { "": "outside" } }]);
    menu("dest");
    await command("paste");
    expect(filesOnDisk["dest/outside.txt"]).toBe("outside");
    old.release();
    await flush();
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
  });

  test("a published native directory stash remains undoable despite retired-copy cleanup failure", async () => {
    dirsOnDisk.add("folder");
    filesOnDisk["folder/child"] = "keep";
    const os = await mountWindows({ wsl: false });
    os.moveCleanupWarning("C:\\temp\\retired: entry is busy");
    click("folder");
    key("delete");
    await flush();
    expect(filesOnDisk["folder/child"]).toBeUndefined();
    expect(noticeText()).toContain("entry is busy");
    os.moveCleanupWarning(null);
    key("ctrl-z");
    await flush();
    expect(filesOnDisk["folder/child"]).toBe("keep");
  });

  test("a failed Paste sequence sample stops before consuming a newer Explorer clipboard", async () => {
    dirsOnDisk.add("dest");
    const os = await mountWindows();
    click("a.js");
    key("ctrl-x");
    await flush();

    os.files([{ path: "D:\\Explorer\\later.txt", entries: { "": "new clipboard" } }]);
    os.nextSequence(new Error("Cannot sample clipboard"));
    menu("dest");
    await command("paste");
    expect(noticeText()).toContain("Cannot sample clipboard");
    expect(filesOnDisk["a.js"]).toBeDefined();
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
    expect(filesOnDisk["dest/later.txt"]).toBeUndefined();

    menu("dest");
    await command("paste");
    expect(filesOnDisk["dest/later.txt"]).toBe("new clipboard");
    expect(filesOnDisk["a.js"]).toBeDefined();
  });

  test("a newer Cut replaces a delayed Cut", async () => {
    dirsOnDisk.add("dest");
    const os = await mountWindows();
    const held = os.pause("sequence");
    click("a.js");
    key("ctrl-x");
    await flush();
    expect(held.started).toBe(true);
    click("b.js");
    key("ctrl-x");
    held.release();
    await flush();
    menu("dest");
    await command("paste");
    expect(filesOnDisk["a.js"]).toBeDefined();
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
    expect(filesOnDisk["b.js"]).toBeUndefined();
    expect(filesOnDisk["dest/b.js"]).toBe("console.log('b');\n");
  });

  test("deactivation invalidates a pending Cut even when it resolves after reactivation", async () => {
    dirsOnDisk.add("dest");
    const os = await mountWindows();
    const held = os.pause("sequence");
    click("a.js");
    key("ctrl-x");
    await flush();
    expect(held.started).toBe(true);
    os.active(false);
    draw();
    os.active(true);
    draw();
    held.release();
    await flush();
    menu("dest");
    await command("paste");
    expect(filesOnDisk["a.js"]).toBeDefined();
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
  });

  test("outside text clears an effective Cut rather than moving it now or on a later paste", async () => {
    dirsOnDisk.add("dest");
    const os = await mountWindows();
    click("a.js");
    key("ctrl-x");
    await flush();
    const cutSequence = os.sequence;
    os.text();
    menu("dest");
    await command("paste");
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
    expect(noticeText()).toMatch(/nothing to paste|clipboard/i);

    // A still-cached Cut would move on this matching sample.
    os.nextSequence(cutSequence);
    menu("dest");
    await command("paste");
    expect(filesOnDisk["a.js"]).toBeDefined();
    expect(filesOnDisk["dest/a.js"]).toBeUndefined();
  });

  test("pixels override Cut, get independent suffixed PNGs and select their rename stems; Escape keeps the import", async () => {
    const os = await mountWindows({ wsl: false });
    click("a.js");
    key("ctrl-x");
    await flush();
    os.image(pixelBytes);
    menu();
    await command("paste");
    expect(filesOnDisk["a.js"]).toBeDefined();
    expect(filesOnDisk["Screenshot.png"]).toBe(pixelBytes);
    expect(byId(draw(), "files-inline-edit")).toBeDefined();
    expect(view.inlineBox.value()).toBe("Screenshot.png");
    expect(os.ranges.at(-1)).toEqual({ start: 0, end: "Screenshot".length });
    key("escape");
    expect(byId(draw(), "files-inline-edit")).toBeUndefined();

    os.image(`${pixelBytes} second`);
    menu();
    await command("paste");
    const tree = draw();
    expect(byId(tree, "files-inline-edit")).toBeDefined();
    expect(view.inlineBox.value()).toBe("Screenshot copy.png");
    expect(os.ranges.at(-1)).toEqual({ start: 0, end: "Screenshot copy".length });
    const rows = inside(byId(tree, "files-tree"));
    expect(val(rows[os.scrolled.at(-1)], "id")).toBe("files-inline-edit");
    key("escape");
    expect(filesOnDisk["Screenshot copy.png"]).toBe(`${pixelBytes} second`);

    os.text();
    key("ctrl-z");
    await flush();
    expect(filesOnDisk["Screenshot copy.png"]).toBeUndefined();
    expect(filesOnDisk["Screenshot.png"]).toBe(pixelBytes);
    key("ctrl-z");
    await flush();
    expect(filesOnDisk["Screenshot.png"]).toBeUndefined();
    expect(filesOnDisk["a.js"]).toBeDefined();
  });

  test("WSL imports screenshot pixels via a temporary file and leaves no Windows temp image", async () => {
    const os = await mountWindows();
    os.image(pixelBytes);
    key("ctrl-v");
    await flush();
    expect(filesOnDisk["Screenshot.png"]).toBe(pixelBytes);
    expect(byId(draw(), "files-inline-edit")).toBeDefined();
    expect(os.images.size).toBe(0);
  });

  test("clipboard access failure leaves disk and undo untouched", async () => {
    const os = await mountWindows();
    os.files([{ path: "D:\\Explorer\\valid.txt", entries: { "": "valid bytes" } }]);
    os.failRead("Clipboard is locked");
    const before = { ...filesOnDisk };
    menu();
    await command("paste");
    expect(noticeText()).toContain("Clipboard is locked");
    expect(filesOnDisk).toEqual(before);
    expect(menu().find((it) => it[1] === "files-plus.menu-undo")?.[7]?.disabled).toBe(true);
  });

  test("an external source disappearing during stage does not block the next entry", async () => {
    const os = await mountWindows();
    const missing = "D:\\Explorer\\gone.txt", valid = "D:\\Explorer\\valid.txt";
    os.files([
      { path: missing, entries: { "": "gone" } },
      { path: valid, entries: { "": "valid bytes" } },
    ]);
    const held = os.pause("stage");
    menu();
    nextCmd("menu-paste");
    await flush();
    expect(held.started).toBe(true);
    os.external.delete(missing);
    held.release();
    await flush();
    expect(filesOnDisk["gone.txt"]).toBeUndefined();
    expect(filesOnDisk["valid.txt"]).toBe("valid bytes");
    expect(noticeText()).toMatch(/gone\.txt/i);
    expect(noticeText()).toMatch(/no longer exists/i);
    key("ctrl-z");
    await flush();
    expect(filesOnDisk["valid.txt"]).toBeUndefined();
    expect(os.external.get(valid).entries[""]).toBe("valid bytes");
  });

  test("switching workspace after staging starts prevents publication and discards the owned stage", async () => {
    const os = await mountWindows();
    os.files([{ path: "D:\\Explorer\\late.txt", entries: { "": "staged bytes" } }]);
    const held = os.pause("stageReply");
    menu();
    nextCmd("menu-paste");
    await flush();
    expect(held.started).toBe(true);
    expect(os.staged.size).toBe(1);
    os.space("s2");
    draw();
    held.release();
    await flush();
    expect(os.staged.size).toBe(0);
    expect(filesOnDisk["late.txt"]).toBeUndefined();
    expect(byId(draw(), "file-late.txt")).toBeUndefined();
    expect(menu().find((it) => it[1] === "files-plus.menu-undo")?.[7]?.disabled).toBe(true);
    os.space("s1");
    draw();
    await flush();
    expect(menu().find((it) => it[1] === "files-plus.menu-undo")?.[7]?.disabled).toBe(true);
  });

  test("replacing clipboard content while a file is staged leaves no import or undo", async () => {
    const os = await mountWindows();
    os.files([{ path: "D:\\Explorer\\old.txt", entries: { "": "old clipboard" } }]);
    const held = os.pause("stageReply");
    menu();
    nextCmd("menu-paste");
    await flush();
    expect(held.started).toBe(true);
    expect(os.staged.size).toBe(1);
    os.text();
    held.release();
    await flush();
    expect(os.staged.size).toBe(0);
    expect(filesOnDisk["old.txt"]).toBeUndefined();
    expect(menu().find((it) => it[1] === "files-plus.menu-undo")?.[7]?.disabled).toBe(true);
  });

  test("SSH remains read-only even with a populated Windows clipboard", async () => {
    const os = await mountWindows({ machine: "devbox" });
    os.files([{ path: "D:\\Explorer\\outside.txt", entries: { "": "outside" } }]);
    click("a.js");
    key("ctrl-c");
    key("ctrl-x");
    key("ctrl-v");
    await flush();
    expect(menu("a.js").some((it) => ["Paste", "Copy", "Cut"].includes(it[0]))).toBe(false);
    expect(filesOnDisk["outside.txt"]).toBeUndefined();
    expect(filesOnDisk["a.js"]).toBeDefined();
    expect(execLog.some(([cmd]) => ["powershell", "powershell.exe", "wslpath"].includes(cmd))).toBe(false);
  });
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

  test("HTML is Source-first, shows settled split drafts, and discards a late page on tab/workspace changes", async () => {
    const path = "docs/index.HTM";
    const source = '<h1>A &amp; B</h1><script>hidden()</script><a href="https://example.org">read</a>';
    filesOnDisk[path] = source + '<img src="../images/pic.png" alt="plot">'.repeat(13);
    const app = await mkdtemp(join(tmpdir(), "html-tabs-"));
    const originalExec = stand.herdr.exec;
    let releaseFirst, waitForFirst;
    const first = new Promise((r) => { releaseFirst = r; });
    const started = new Promise((r) => { waitForFirst = r; });
    const copies = [];
    let calls = 0;
    stand.herdr.appHome = () => app;
    stand.herdr.exec = async (cmd, args) => {
      if (cmd === "python3" && args[0] === "-I") {
        const call = ++calls;
        const prefix = args[5];
        const dest = join(args[4], `${prefix}-0.png`);
        copies.push(dest);
        if (call === 1) { waitForFirst(); await first; }
        await Bun.write(dest, "plot");
        return { code: 0, stdout: JSON.stringify([[2, 3, `data/files-plus/pictures/${prefix}-0.png`]]) };
      }
      if (cmd === "rm" && args[1] === "--") {
        await Promise.all(args.slice(2).map((p) => rm(p, { force: true })));
        return { code: 0 };
      }
      return originalExec(cmd, args);
    };
    const html = (tree) => all(tree).filter((node) => node?.calls?.[0]?.[0] === "html").map((node) => node.calls[0][2]);
    const pictures = (tree) => all(tree).filter((node) => node?.calls?.[0]?.[0] === "image");
    const timers = [];
    cx.timer.after = booking(() => timers);
    try {
      view = makeView();
      await flush();
      view.openFileTab(path, cx, { preview: false });
      await flush();
      let tree = view.render(cx);
      expect(editorSize(tree)).toBeCloseTo(12);
      expect(html(tree)).toEqual([]);
      expect(calls).toBe(0);
      view.handleKey({ keystroke: "ctrl-shift-v", modifiers: {} }, cx);
      expect(words(view.render(cx))).toContain("Updating preview…");
      await started;
      tree = view.render(cx);
      expect(editorSize(tree)).toBeCloseTo(12);
      expect(html(tree)).toEqual(["<h1>A &amp; B</h1>read"]);
      expect(pictures(tree)).toHaveLength(0);
      stand.clicks["html-page-next"]({}, cx);
      await flush();
      tree = view.render(cx);
      expect(words(tree)).toContain("Pages 2–2 of 2");
      expect(pictures(tree).map((node) => [val(node, "w"), val(node, "h")])).toEqual([[2, 3]]);
      releaseFirst();
      await flush();
      await expect(readFile(copies[0])).rejects.toMatchObject({ code: "ENOENT" });

      view.tabData.get(path).editor.type("<p>First draft</p>", cx);
      view.tabData.get(path).editor.type("<h2>Settled</h2>", cx);
      timers.at(-2).fn(cx);
      expect(html(view.render(cx))).toEqual([]);
      timers.at(-1).fn(cx);
      view.render(cx);
      await flush();
      expect(html(view.render(cx))).toEqual(["<h2>Settled</h2>"]);
      expect(filesOnDisk[path]).toContain(source);
      await expect(readFile(copies[1])).rejects.toMatchObject({ code: "ENOENT" });
      stand.clicks["file-font-up"]({}, cx);
      expect(editorSize(view.render(cx))).toBeCloseTo(13.2);

      // Schedule a parse, then switch before the spawned work can publish.
      stand.clicks["html-mode-source"]({}, cx);
      view.render(cx);
      stand.clicks["html-mode-preview"]({}, cx);
      view.render(cx);
      view.openFileTab("a.js", cx);
      await flush();
      expect(html(view.render(cx))).toEqual([]);
      view.openFileTab(path, cx);
      view.render(cx);
      stand.herdr.panes = () => [{ pane: "p1", cwd: "/other" }];
      view.render(cx);
      await flush();
      expect(html(view.render(cx))).toEqual([]);
    } finally {
      releaseFirst();
      await view?.close();
      await rm(app, { recursive: true, force: true });
    }
  });

  test("table controls page independently, keep headers and recover from a malformed unsaved edit", async () => {
    const path = "records.csv";
    const source = Array.from({ length: 27 }, (_, i) =>
      Array.from({ length: 9 }, (_, j) => i ? `r${i}c${j + 1}` : `h${j + 1}`).join(",")).join("\r\n");
    filesOnDisk[path] = source;
    const timers = [];
    cx.timer.after = booking(() => timers);
    view = makeView();
    await flush();
    view.openFileTab(path, cx, { preview: false });
    await flush();
    const body = () => words(byId(view.render(cx), "file-document-preview"));
    expect(editorSize(view.render(cx))).toBe(12);
    stand.clicks["csv-mode-split"]({}, cx);
    view.render(cx);
    await flush();
    expect(body()).toContain("Rows 1–25 of 26");
    expect(body()).toContain("Columns 1–8 of 9");
    expect(body()).toContain("r25c8");
    expect(body()).not.toContain("r26c9");
    stand.clicks["table-rows-next"]({}, cx);
    body();
    stand.clicks["table-columns-next"]({}, cx);
    expect(body()).toContain("h9");
    expect(body()).toContain("r26c9");
    expect(body()).toContain("Rows 26–26 of 26");
    stand.clicks["table-columns-previous"]({}, cx);
    body();
    stand.clicks["table-rows-previous"]({}, cx);
    expect(body()).toContain("r25c8");
    stand.clicks["table-headers"]({}, cx);
    expect(body()).toContain("Column 1");
    expect(body()).toContain("h1");
    expect(body()).toContain("Rows 1–25 of 27");

    const editor = view.tabData.get(path).editor;
    async function edit(draft) {
      editor.type(draft, cx);
      expect(body()).toContain("Updating preview…");
      timers.at(-1).fn(cx);
      body();
      await flush();
    }
    await edit('a,"unmatched');
    expect(body()).toContain("Invalid CSV · line 1");
    expect(editor.value()).toBe('a,"unmatched');
    await edit("0001,=2");
    expect(body()).toContain("Column 1");
    expect(body()).toContain("0001");
    expect(body()).toContain("=2");
    expect(filesOnDisk[path]).toBe(source);
    filesOnDisk[path] = "changed elsewhere";
    expect(await view.saveTab(path, cx)).toBe(false);
    expect(words(view.render(cx))).toContain("Save conflict: file changed on disk");
    expect(body()).toContain("0001");
  });

  test.each([
    ["report.html", "html", "<p>hello</p>"],
    ["report.HTM", "html", "<p>hello</p>"],
    ["report.csv", "csv", "name,note\nA,test"],
    ["report.tsv", "tsv", "name\tnote\nA\ttest"],
    ["report.json", "json", '{"ok":true}'],
    ["report.jsonl", "jsonl", '{"ok":true}\nbad'],
    ["report.yaml", "yaml", "ok: true"],
    ["report.YML", "yaml", "ok: true"],
    ["report.toml", "toml", "ok = true"],
    ["README.md", "md", "# Notes"],
  ])("%s cycles Source/Split/Preview, restores Split, and reopens in Source", async (path, format, source) => {
    filesOnDisk[path] = source;
    view = makeView();
    await flush();
    view.openFileTab(path, cx, { preview: false });
    await flush();
    const key = () => view.handleKey({ keystroke: "ctrl-shift-v", modifiers: {} }, cx);
    const pane = (tree) => byId(tree, format === "md" ? `md-preview-${path}` : "file-document-preview");
    let tree = view.render(cx);
    expect(editorSize(tree)).toBe(12);
    expect(pane(tree)).toBeUndefined();
    key();
    tree = view.render(cx);
    expect(editorSize(tree)).toBe(12);
    expect(pane(tree)).toBeDefined();
    key();
    tree = view.render(cx);
    expect(editorSize(tree)).toBeUndefined();
    expect(pane(tree)).toBeDefined();
    key();
    tree = view.render(cx);
    expect(editorSize(tree)).toBe(12);
    expect(pane(tree)).toBeUndefined();

    stand.clicks[`${format}-mode-split`]({}, cx);
    await view.close();
    view = makeView();
    await flush();
    tree = view.render(cx);
    expect(editorSize(tree)).toBe(12);
    expect(pane(tree)).toBeDefined();
    view.panelWidth = 360;
    view.narrowView = "editor";
    tree = view.render(cx);
    expect(byId(tree, `${format}-mode-split`)).toBeUndefined();
    expect(editorSize(tree)).toBeUndefined();
    expect(pane(tree)).toBeDefined();
    view.panelWidth = 860;
    expect(editorSize(view.render(cx))).toBe(12);
    view.requestCloseTab(path, cx);
    view.openFileTab(path, cx);
    await flush();
    tree = view.render(cx);
    expect(editorSize(tree)).toBe(12);
    expect(pane(tree)).toBeUndefined();
  });

  test("structured disclosures reveal literal values; JSONL errors do not replace the viewer", async () => {
    filesOnDisk["nested.json"] = '{"a":[true,null,{"n":2}]}';
    filesOnDisk["lines.jsonl"] = '{"ok":1}\nbad\n' + Array(22).fill('true').join("\n") + '\nbad\n{"ok":3}';
    view = makeView();
    await flush();
    const body = () => words(byId(view.render(cx), "file-document-preview"));
    const open = async (path, format) => {
      view.openFileTab(path, cx, { preview: false });
      await flush();
      view.render(cx);
      stand.clicks[`${format}-mode-preview`]({}, cx);
      view.render(cx);
      await flush();
    };
    await open("nested.json", "json");
    expect(body()).toContain("a:");
    expect(body()).not.toContain("0:");
    stand.clicks["tree/0"]({}, cx);
    expect(body()).toContain("true");
    expect(body()).toContain("null");
    stand.clicks["tree/0/2"]({}, cx);
    expect(body()).toContain("n:");
    expect(body()).toContain("2");

    await open("lines.jsonl", "jsonl");
    expect(body()).toContain("Invalid JSON on line 2");
    expect(body()).toContain("Invalid JSON on line 25");
    stand.clicks["record-1"]({}, cx);
    expect(body()).toContain("ok:");
    stand.clicks["records-page-next"]({}, cx);
    expect(body()).toContain("Line 26");
    stand.clicks["record-26"]({}, cx);
    expect(body()).toContain("3");
    stand.clicks["records-page-previous"]({}, cx);
    expect(body()).toContain("ok:");
    expect(body()).toContain("1");
  });

  test.each([["json", "{"], ["yaml", "oops: ["], ["toml", "[oops"]])("invalid %s remains editable in Split", async (format, source) => {
    const path = `invalid.${format}`;
    filesOnDisk[path] = source;
    view = makeView();
    await flush();
    view.openFileTab(path, cx);
    await flush();
    view.render(cx);
    stand.clicks[`${format}-mode-split`]({}, cx);
    view.render(cx);
    await flush();
    const tree = view.render(cx);
    expect(editorSize(tree)).toBe(12);
    expect(view.tabData.get(path).editor.value()).toBe(source);
    expect(words(tree).some((word) => word.startsWith(`Invalid ${format.toUpperCase()}`))).toBe(true);
  });

  test("SSH HTML has read-only source and displays literal image alt instead of copying", async () => {
    const path = "remote.html";
    stand.herdr.spaces = () => [{ id: "s1", active: true, folder: "/remote", machine: "server" }];
    stand.herdr.panes = () => [{ pane: "p1", cwd: "/remote" }];
    filesOnDisk[path] = '<img src="image.png" alt="&lt;plot&gt;"><img src="https://host/a.png">';
    view = makeView();
    await flush();
    view.openFileTab(path, cx);
    await flush();
    expect(view.tabData.get(path).editor.options.readonly).toBe(true);
    view.render(cx);
    stand.clicks["html-mode-preview"]({}, cx);
    view.render(cx);
    await flush();
    const labels = words(byId(view.render(cx), "file-document-preview"));
    expect(labels).toEqual(["<plot>", "Image unavailable"]);
    expect(execLog.some(([cmd, flag]) => cmd === "python3" && flag === "-I")).toBe(false);
  });

  test("ordinary HTML-highlighted source and rejected local text do not gain preview modes", async () => {
    filesOnDisk["app.vue"] = "<template>Hello</template>";
    filesOnDisk["nul.htm"] = "one\0two";
    filesOnDisk["large.csv"] = "x".repeat(1048577);
    view = makeView();
    await flush();
    for (const [path, source] of [["app.vue", true], ["a.js", true], ["nul.htm", false], ["large.csv", false], ["doc.pdf", false]]) {
      view.openFileTab(path, cx);
      await flush();
      view.handleKey({ keystroke: "ctrl-shift-v", modifiers: {} }, cx);
      const tree = view.render(cx);
      expect(editorSize(tree)).toBe(source ? 12 : undefined);
      expect(byId(tree, "file-document-preview")).toBeUndefined();
      expect(allIds(tree).some((id) => /^(html|csv)-mode-/.test(id))).toBe(false);
    }
  });

  test("a notebook opens read-only with ordered cells and saved output, and releases its plot on tab replacement", async () => {
    const app = await mkdtemp(join(tmpdir(), "files-notebook-"));
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR4nGP4z8DwnwFBMKBzAOW+C/X0cRGrAAAAAElFTkSuQmCC";
    const valid = JSON.stringify({
      nbformat: 4,
      cells: [
        { cell_type: "markdown", source: ["# Experiment\n", "![tracker](https://invalid.test/a.png)"] },
        { cell_type: "code", execution_count: 2, source: "print('done')", outputs: [
          { output_type: "stream", name: "stdout", text: ["done\n"] },
          { output_type: "execute_result", data: { "text/plain": "42", "text/html": "<script>hidden()</script>" } },
          { output_type: "error", traceback: ["\x1b[31mValueError\x1b[0m", "Bad input"] },
          { output_type: "display_data", data: { "image/png": png } },
          { output_type: "display_data", data: { "image/png": "PHN2Zz4=", "text/plain": "Invalid plot fallback" } },
          { output_type: "display_data", data: { "text/html": "<script>hidden()</script>" } },
        ] },
      ],
    });
    filesOnDisk["experiment.IPYNB"] = valid;
    stand.herdr.appHome = () => app;
    try {
      view = makeView();
      await flush();
      view.render(cx);
      stand.clicks["file-experiment.IPYNB"]({ click_count: 1 }, cx);
      await flush();

      expect(byId(view.render(cx), "notebook-experiment.IPYNB")).toBeUndefined();
      expect(view.tabData.get("experiment.IPYNB").editor.options).toMatchObject({ readonly: true, value: valid });
      stand.clicks["nb-mode-preview"]({}, cx);
      stand.texts = [];
      const pane = byId(view.render(cx), "notebook-experiment.IPYNB");
      expect(words(pane)).toEqual([
        "Jupyter notebook · Read-only", "1 · Markdown", "2 · In [2]", "stdout", "Output",
        "Error", "Output", "Unsupported saved output",
      ]);
      expect(stand.texts).toEqual([
        "# Experiment\n!\\[tracker](https://invalid.test/a.png)", "```\nprint('done')\n```",
        "```\ndone\n\n```", "```\n42\n```", "```\nValueError\nBad input\n```", "```\nInvalid plot fallback\n```",
      ]);
      const rendered = all(pane).filter((node) => node?.calls?.[0]?.[0] === "image");
      expect(rendered).toHaveLength(1);
      const plot = join(app, rendered[0].calls[0][1]);
      expect(await readFile(plot)).toEqual(Buffer.from(png, "base64"));
      stand.clicks["file-font-up"]({}, cx);
      const zoomedPlot = all(byId(view.render(cx), "notebook-experiment.IPYNB")).find((node) => node?.calls?.[0]?.[0] === "image");
      expect([val(zoomedPlot, "w"), val(zoomedPlot, "h")]).toEqual([2, 3]);

      await view.saveTab("experiment.IPYNB", cx);
      expect(filesOnDisk["experiment.IPYNB"]).toBe(valid);
      stand.clicks["file-a.js"]({ click_count: 1 }, cx);
      await flush();
      await expect(readFile(plot)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await view?.close();
      await rm(app, { recursive: true, force: true });
    }
  });

  test("notebook Source, Split and Preview share font controls and restore the selected mode", async () => {
    const path = "notes.ipynb", id = `notebook-${path}`;
    const raw = '{"nbformat":4,"cells":[{"cell_type":"markdown","source":"# Notes"}]}\n';
    const notebookSize = (tree) => val(all(byId(tree, id)).find((node) => node?.calls?.[0]?.[0] === "markdown"), "text_size");
    const key = (keystroke) => view.handleKey({ keystroke, modifiers: {} }, cx);
    filesOnDisk[path] = raw;
    view = makeView();
    view.panelWidth = 860;
    await flush();
    view.render(cx);
    stand.clicks[`file-${path}`]({ click_count: 2 }, cx);
    await flush();

    let tree = view.render(cx);
    expect(byId(tree, id)).toBeUndefined();
    expect(words(byId(tree, "file-font-down"))).toEqual(["-"]);
    expect(words(byId(tree, "file-font-up"))).toEqual(["+"]);
    expect(editorSize(tree)).toBeCloseTo(12);
    expect(view.tabData.get(path).editor.options).toMatchObject({ readonly: true, language: "json", value: raw });
    expect(await view.saveTab(path, cx)).toBe(false);
    expect(filesOnDisk[path]).toBe(raw);
    key("ctrl-shift-v");
    tree = view.render(cx);
    expect(editorSize(tree)).toBeCloseTo(12);
    expect(notebookSize(tree)).toBeCloseTo(13);
    key("ctrl-shift-v");
    expect(editorSize(view.render(cx))).toBeUndefined();

    stand.clicks["nb-mode-split"]({}, cx);
    view.render(cx);
    stand.clicks["file-font-up"]({}, cx);
    tree = view.render(cx);
    expect(editorSize(tree)).toBeCloseTo(13.2);
    expect(notebookSize(tree)).toBeCloseTo(14.3);

    await view.close();
    view = makeView();
    view.panelWidth = 860;
    await flush();
    tree = view.render(cx);
    expect(fontLabel(tree)).toBe("110%");
    expect(editorSize(tree)).toBeCloseTo(13.2);
    expect(notebookSize(tree)).toBeCloseTo(14.3);

    view.panelWidth = 360;
    tree = view.render(cx);
    expect(byId(tree, "nb-mode-split")).toBeUndefined();
    expect(editorSize(tree)).toBeUndefined();
    expect(notebookSize(tree)).toBeCloseTo(14.3);
    view.panelWidth = 860;
    expect(editorSize(view.render(cx))).toBeCloseTo(13.2);
    view.panelWidth = 360;
    key("cmd-shift-v");
    tree = view.render(cx);
    expect(editorSize(tree)).toBeCloseTo(13.2);
    expect(byId(tree, id)).toBeUndefined();
    key("ctrl-shift-v");
    expect(editorSize(view.render(cx))).toBeUndefined();
    key("ctrl--");
    expect(notebookSize(view.render(cx))).toBeCloseTo(13);

    await view.close();
    view = makeView();
    await flush();
    tree = view.render(cx);
    expect(editorSize(tree)).toBeUndefined();
    expect(notebookSize(tree)).toBeCloseTo(13);
    view.requestCloseTab(path, cx);
    view.render(cx);
    stand.clicks[`file-${path}`]({ click_count: 2 }, cx);
    await flush();
    tree = view.render(cx);
    expect(byId(tree, id)).toBeUndefined();
    expect(editorSize(tree)).toBeCloseTo(12);

    view.panelWidth = 860;
    view.render(cx);
    stand.clicks["file-README.md"]({ click_count: 2 }, cx);
    await flush();
    tree = view.render(cx);
    expect(fontLabel(tree)).toBe("100%");
    expect(editorSize(tree)).toBeCloseTo(12);
  });

  test.each([
    ["broken.ipynb", "{"],
    ["legacy.ipynb", '{"nbformat":3,"worksheets":[]}'],
  ])("%s shows a Preview error but keeps read-only JSON in Source and Split", async (path, raw) => {
    filesOnDisk[path] = raw;
    view = makeView();
    view.panelWidth = 860;
    await flush();
    view.render(cx);
    stand.clicks[`file-${path}`]({ click_count: 1 }, cx);
    await flush();
    const id = `notebook-${path}`;
    const reason = "Invalid or unsupported Jupyter notebook (expected nbformat 4)";
    let tree = view.render(cx);
    expect(editorSize(tree)).toBeCloseTo(12);
    expect(byId(tree, id)).toBeUndefined();
    expect(view.tabData.get(path).editor.options).toMatchObject({ readonly: true, value: raw });

    stand.clicks["nb-mode-preview"]({}, cx);
    tree = view.render(cx);
    expect(words(byId(tree, id))).toContain(reason);
    expect(editorSize(tree)).toBeUndefined();

    stand.clicks["nb-mode-split"]({}, cx);
    tree = view.render(cx);
    expect(editorSize(tree)).toBeCloseTo(12);
    expect(words(byId(tree, id))).toContain(reason);
  });

  test("a notebook over 4 MiB offers neither partial Source nor Preview, even for a saved Split tab", async () => {
    const path = "large.ipynb";
    filesOnDisk[path] = '{"nbformat":4,"cells":[]}';
    view = makeView();
    view.panelWidth = 860;
    await flush();
    view.render(cx);
    stand.clicks[`file-${path}`]({ click_count: 1 }, cx);
    await flush();
    view.render(cx);
    stand.clicks["nb-mode-split"]({}, cx);
    filesOnDisk[path] += " ".repeat(4 * 1048576);
    view.reloadTab(path, cx);
    await flush();
    const tree = view.render(cx);
    expect(words(byId(tree, `fallback-${path}`))).toContain("Notebook exceeds the 4 MiB limit");
    expect(editorSize(tree)).toBeUndefined();
    expect(byId(tree, "nb-mode-source")).toBeUndefined();
    expect(byId(tree, `notebook-${path}`)).toBeUndefined();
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

  test("Markdown font size follows Source, Split and Preview without losing the draft", async () => {
    view = makeView();
    await flush();
    expect(byId(view.render(cx), "file-font-up")).toBeUndefined();
    stand.clicks["file-README.md"]({ click_count: 2 }, cx);
    await flush();

    let tree = view.render(cx);
    const editor = view.tabData.get("README.md").editor;
    expect(view.tabState.tabs[0].mdMode).toBe("source");
    expect(editorSize(tree)).toBeCloseTo(12);
    expect(words(byId(tree, "file-font-down"))).toEqual(["-"]);
    expect(words(byId(tree, "file-font-up"))).toEqual(["+"]);
    stand.clicks["file-font-up"]({}, cx);
    tree = view.render(cx);
    expect(editorSize(tree)).toBeCloseTo(13.2);

    stand.clicks["md-mode-split"]({}, cx);
    tree = view.render(cx);
    expect(editorSize(tree)).toBeCloseTo(13.2);
    expect(previewSize(tree)).toBeCloseTo(14.3);
    expect(stand.texts.at(-1)).toBe("# Hello\n\nWorld");

    editor.type("# Updated\n\nLive", cx);
    view.panelWidth = 360;
    view.render(cx);
    stand.clicks["file-README.md"]({ click_count: 1 }, cx);
    tree = view.render(cx);
    expect(editorSize(tree)).toBeUndefined();
    expect(previewSize(tree)).toBeCloseTo(14.3);
    expect(stand.texts.at(-1)).toBe("# Updated\n\nLive");
    for (const id of ["file-save", "file-font-down", "md-mode-source", "md-mode-preview", "file-open-default"]) {
      expect(byId(tree, id)).toBeDefined();
    }

    view.panelWidth = 860;
    view.render(cx);
    stand.clicks["md-mode-preview"]({}, cx);
    view.render(cx);
    stand.clicks["file-font-down"]({}, cx);
    tree = view.render(cx);
    expect(view.tabState.tabs[0].mdMode).toBe("preview");
    expect(previewSize(tree)).toBeCloseTo(13);
    stand.clicks["file-font-down"]({}, cx);
    tree = view.render(cx);
    expect(previewSize(tree)).toBeCloseTo(11.7);

    stand.clicks["md-mode-source"]({}, cx);
    tree = view.render(cx);
    expect(editorSize(tree)).toBeCloseTo(10.8);
    expect(view.tabData.get("README.md")).toMatchObject({ draft: "# Updated\n\nLive" });
    expect(view.tabData.get("README.md").editor).toBe(editor);
    expect(view.tabState.tabs[0].dirty).toBe(true);
    expect(filesOnDisk["README.md"]).toBe("# Hello\n\nWorld");

    stand.clicks["file-a.js"]({ click_count: 2 }, cx);
    await flush();
    tree = view.render(cx);
    expect(fontLabel(tree)).toBe("90%");
    expect(editorSize(tree)).toBeCloseTo(10.8);

    view = makeView();
    await flush();
    tree = view.render(cx);
    expect(fontLabel(tree)).toBe("90%");
    expect(editorSize(tree)).toBeCloseTo(10.8);
    stand.clicks["tab-README.md"]({ click_count: 1 }, cx);
    view.render(cx);
    stand.clicks["md-mode-split"]({}, cx);
    view.render(cx);
    stand.clicks["file-font-reset"]({}, cx);
    tree = view.render(cx);
    expect(fontLabel(tree)).toBe("100%");
    expect(editorSize(tree)).toBeCloseTo(12);
    expect(previewSize(tree)).toBeCloseTo(13);

    stand.herdr.settings = () => ({ zoom: 1, font_family: "Geist Mono", font_size: 16 });
    stand.clicks["file-font-up"]({}, cx);
    expect(editorSize(view.render(cx))).toBeCloseTo(17.6);
  });

  test("font size buttons stop at 70% and 200% even when storage throws", async () => {
    globalThis.localStorage.setItem("files-plus.font-scale", "{");
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-a.js"]({ click_count: 2 }, cx);
    await flush();
    let tree = view.render(cx);
    expect(fontLabel(tree)).toBe("100%");

    const { getItem } = globalThis.localStorage;
    try {
      globalThis.localStorage.getItem = () => { throw new Error("storage unavailable"); };
      view = makeView();
    } finally {
      globalThis.localStorage.getItem = getItem;
    }
    await flush();
    view.render(cx);
    stand.clicks["file-a.js"]({ click_count: 2 }, cx);
    await flush();
    tree = view.render(cx);
    expect(fontLabel(tree)).toBe("100%");

    const { setItem } = globalThis.localStorage;
    try {
      globalThis.localStorage.setItem = () => { throw new Error("storage unavailable"); };
      for (let i = 0; i < 3; i++) {
        stand.clicks["file-font-down"]({}, cx);
        tree = view.render(cx);
      }
      expect(fontLabel(tree)).toBe("70%");
      expect(editorSize(tree)).toBeCloseTo(8.4);
      expect(val(byId(tree, "file-font-down"), "on_click")).toBeUndefined();

      for (let i = 0; i < 13; i++) {
        stand.clicks["file-font-up"]({}, cx);
        tree = view.render(cx);
      }
      expect(fontLabel(tree)).toBe("200%");
      expect(editorSize(tree)).toBeCloseTo(24);
      expect(val(byId(tree, "file-font-up"), "on_click")).toBeUndefined();
    } finally {
      globalThis.localStorage.setItem = setItem;
    }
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
    expect(byId(tree, "file-font-up")).toBeUndefined();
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

    view.tabData.get("a.js").editor.type("unsaved before rename", cx);
    view.startInlineEdit("rename", { path: "a.js", dir: false }, cx);
    view.inlineBox.set_value("renamed.js");
    view.submitInlineEdit(cx);
    await flush();

    expect(view.tabState.active).toBe("renamed.js");
    expect(view.tabData.has("renamed.js")).toBe(true);
    expect(view.tabData.has("a.js")).toBe(false);
    expect(view.tabData.get("renamed.js").editor.value()).toBe("unsaved before rename");
    expect(filesOnDisk["renamed.js"]).toBe("console.log('a');\n");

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
    expect(byId(tree, "file-font-up")).toBeUndefined();
    stand.clicks["svg-mode-source"]({}, cx);
    tree = view.render(cx);
    expect(byId(tree, "pic-logo.svg")).toBeUndefined();
    expect(byId(tree, "file-font-up")).toBeDefined();
    expect(view.tabState.tabs[0].svgMode).toBe("source");
  });

  test("right-click on file, folder, and root opens Zed context menu with disabled/danger states", async () => {
    dirsOnDisk.add("src");
    view = makeView();
    await flush();
    const tree = view.render(cx);

    // File menu
    byId(tree, "file-a.js").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    let items = overlays.at(-1).props.items;
    const labelMap = (arr) => Object.fromEntries(arr.map((it) => [it[0], it]));
    let m = labelMap(items);
    expect(m["Cut"]).toBeDefined();
    expect(m["Copy"]).toBeDefined();
    expect(m["Duplicate"]).toBeDefined();
    expect(m["Paste"][7]?.disabled).toBe(true);
    expect(m["Undo"][7]?.disabled).toBe(true);
    expect(m["Redo"][7]?.disabled).toBe(true);
    expect(m["Delete (Undoable)"]).toBeDefined();
    expect(m["Delete Permanently…"][7]?.danger).toBe(true);

    // Folder menu
    byId(tree, "file-src").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    items = overlays.at(-1).props.items;
    m = labelMap(items);
    expect(m["Expand Folder"]).toBeDefined();
    expect(m["Collapse All Entries"]).toBeDefined();

    // Empty tree root menu
    byId(tree, "files-tree").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    items = overlays.at(-1).props.items;
    m = labelMap(items);
    expect(m["New File…"]).toBeDefined();
    expect(m["Paste"][7]?.disabled).toBe(true);
    expect(m["Delete (Undoable)"]).toBeUndefined();
    expect(m["Copy Path"]).toBeDefined();
  });

  test("Cut + Paste dims row, moves file, remaps dirty tab, and refuses collision", async () => {
    dirsOnDisk.add("src");
    filesOnDisk["src/b.js"] = "existing";
    view = makeView();
    await flush();
    let tree = view.render(cx);

    stand.clicks["file-a.js"]({ click_count: 2 }, cx);
    await flush();
    view.tabData.get("a.js").editor.type("unsaved a", cx);

    // Cut a.js -> row becomes dimmed
    byId(tree, "file-a.js").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    nextCmd("menu-cut");
    await flush();
    tree = view.render(cx);
    expect(byId(tree, "file-a.js").calls.some(([k, v]) => k === "opacity" && v === 0.5)).toBe(true);

    // Paste into src -> moves a.js to src/a.js and remaps dirty tab
    byId(tree, "file-src").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    nextCmd("menu-paste");
    await flush();
    expect("a.js" in filesOnDisk).toBe(false);
    expect(filesOnDisk["src/a.js"]).toBe("console.log('a');\n");
    expect(view.tabState.active).toBe("src/a.js");
    expect(view.tabData.get("src/a.js").editor.value()).toBe("unsaved a");
    expect(view.clipboard).toBeNull();

    // Cut b.js and try pasting into src where src/b.js already exists -> refused with error toast
    tree = view.render(cx);
    byId(tree, "file-b.js").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    nextCmd("menu-cut");
    await flush();
    byId(tree, "file-src").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    nextCmd("menu-paste");
    await flush();
    expect(filesOnDisk["b.js"]).toBe("console.log('b');\n");
    expect(filesOnDisk["src/b.js"]).toBe("existing");
    expect(notifications.at(-1)?.level).toBe("error");
  });

  test("Copy + Paste and Duplicate create auto-named copies and keep clipboard for repeated paste", async () => {
    dirsOnDisk.add("src");
    view = makeView();
    await flush();
    const tree = view.render(cx);

    // Duplicate a.js -> a copy.js, then duplicate again -> a copy 2.js
    byId(tree, "file-a.js").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    nextCmd("menu-duplicate");
    await flush();
    expect(filesOnDisk["a copy.js"]).toBe("console.log('a');\n");

    byId(tree, "file-a.js").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    nextCmd("menu-duplicate");
    await flush();
    expect(filesOnDisk["a copy 2.js"]).toBe("console.log('a');\n");

    // Copy b.js -> paste into src (keeps name b.js), paste into root (auto-suffixes b copy.js)
    byId(tree, "file-b.js").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    nextCmd("menu-copy");
    await flush();
    byId(tree, "file-src").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    nextCmd("menu-paste");
    await flush();
    expect(filesOnDisk["src/b.js"]).toBe("console.log('b');\n");
    expect(view.clipboard?.mode).toBe("copy");

    byId(tree, "file-b.js").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    nextCmd("menu-paste");
    await flush();
    expect(filesOnDisk["b copy.js"]).toBe("console.log('b');\n");
  });

  test("Trash is instant and undoable (restoring dirty open tab), Redo re-trashes, and close() cleans stashes", async () => {
    view = makeView();
    await flush();
    const tree = view.render(cx);

    stand.clicks["file-a.js"]({ click_count: 2 }, cx);
    await flush();
    view.tabData.get("a.js").editor.type("unsaved draft", cx);

    // Trash a.js -> no confirm dialog, file moved to stash, tab closed
    byId(tree, "file-a.js").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    const overlaysBefore = overlays.length;
    nextCmd("menu-trash");
    await flush();
    expect(overlays.length).toBe(overlaysBefore);
    expect("a.js" in filesOnDisk).toBe(false);
    expect(view.tabState.tabs.some((t) => t.path === "a.js")).toBe(false);
    expect(Object.keys(trashOnDisk).length).toBe(1);

    // Context menu shows Undo Trash enabled
    byId(tree, "files-tree").calls.find(([k]) => k === "on_mouse_down")[2]({}, cx);
    const items = overlays.at(-1).props.items;
    expect(items.some((it) => it[0] === "Undo Trash" && !it[7]?.disabled)).toBe(true);

    // Undo restores file AND dirty tab draft
    nextCmd("menu-undo");
    await flush();
    expect(filesOnDisk["a.js"]).toBe("console.log('a');\n");
    expect(view.tabState.active).toBe("a.js");
    expect(view.tabState.tabs.find((t) => t.path === "a.js")?.dirty).toBe(true);
    expect(view.tabData.get("a.js").editor.value()).toBe("unsaved draft");
    expect(Object.keys(trashOnDisk).length).toBe(0);

    // Redo trashes again
    nextCmd("menu-redo");
    await flush();
    expect("a.js" in filesOnDisk).toBe(false);
    expect(Object.keys(trashOnDisk).length).toBe(1);

    // close() cleans up remaining trash stashes
    await view.close();
    expect(Object.keys(trashOnDisk).length).toBe(0);
  });

  test("Undo/Redo works for New File, Rename, and Move", async () => {
    dirsOnDisk.add("src");
    view = makeView();
    await flush();
    view.render(cx);

    // New File
    view.startInlineEdit("new-file", { path: "", dir: true }, cx);
    view.inlineBox.set_value("created.js");
    view.submitInlineEdit(cx);
    await flush();
    expect(filesOnDisk["created.js"]).toBe("");

    view.undo(cx);
    await flush();
    expect("created.js" in filesOnDisk).toBe(false);

    view.redo(cx);
    await flush();
    expect(filesOnDisk["created.js"]).toBe("");

    // Rename
    view.startInlineEdit("rename", { path: "created.js", dir: false }, cx);
    view.inlineBox.set_value("renamed2.js");
    view.submitInlineEdit(cx);
    await flush();
    expect(filesOnDisk["renamed2.js"]).toBe("");

    view.undo(cx);
    await flush();
    expect(filesOnDisk["created.js"]).toBe("");
    expect("renamed2.js" in filesOnDisk).toBe(false);

    view.redo(cx);
    await flush();
    expect(filesOnDisk["renamed2.js"]).toBe("");
  });

  test("tree-focused keyboard shortcuts work only when tree has focus", async () => {
    view = makeView();
    await flush();
    view.render(cx);
    view.selectedPath = "a.js";

    // Unfocused (e.g. editor focused): shortcuts do nothing
    cx.focus = false;
    view.handleKey({ keystroke: "cmd-d", key: "d", modifiers: { platform: true } }, cx);
    await flush();
    expect("a copy.js" in filesOnDisk).toBe(false);

    // Focused: Duplicate, Copy Path, Copy Relative Path, Cut + Esc, Trash, Undo
    cx.focus = true;
    view.handleKey({ keystroke: "cmd-d", key: "d", modifiers: { platform: true } }, cx);
    await flush();
    expect(filesOnDisk["a copy.js"]).toBe("console.log('a');\n");

    view.handleKey({ keystroke: "alt-cmd-c", key: "c", modifiers: { alt: true, platform: true } }, cx);
    view.handleKey({ keystroke: "alt-shift-cmd-c", key: "c", modifiers: { alt: true, shift: true, platform: true } }, cx);
    expect(clipboard).toEqual(["/repo/a copy.js", "a copy.js"]);

    view.handleKey({ keystroke: "cmd-x", key: "x", modifiers: { platform: true } }, cx);
    expect(view.clipboard?.mode).toBe("cut");
    view.handleKey({ keystroke: "escape", key: "escape", modifiers: {} }, cx);
    expect(view.clipboard).toBeNull();

    view.handleKey({ keystroke: "delete", key: "delete", modifiers: {} }, cx);
    await flush();
    expect("a copy.js" in filesOnDisk).toBe(false);

    view.handleKey({ keystroke: "cmd-z", key: "z", modifiers: { platform: true } }, cx);
    await flush();
    expect(filesOnDisk["a copy.js"]).toBe("console.log('a');\n");
  });

  test("menu-reveal opens exact folder or selects file on Windows WSL, native Windows, and Linux without errors", async () => {
    const notifications = [];
    stand.herdr.notify = (n) => notifications.push(n);

    // 1. Linux (non-WSL)
    stand.herdr.window = () => ({ platform: "linux", active: true });
    stand.herdr.settings = () => ({ zoom: 1 });
    view = makeView();
    await flush();
    view.openTreeMenu({ path: "src", dir: true });
    view.handleCommand("menu-reveal", cx);
    await flush();
    view.openTreeMenu({ path: "a.js", dir: false });
    view.handleCommand("menu-reveal", cx);
    await flush();
    expect(execLog.some(([cmd, arg]) => cmd === "xdg-open" && arg === "/repo/src")).toBe(true);
    expect(execLog.some(([cmd, arg]) => cmd === "xdg-open" && arg === "/repo")).toBe(true);

    // 2. Native Windows (non-WSL)
    execLog.length = 0;
    stand.herdr.window = () => ({ platform: "windows", active: true });
    stand.herdr.settings = () => ({ zoom: 1 });
    stand.herdr.spaces = () => [{ id: "s1", active: true, folder: "D:\\my repo", machine: null, tabs: [] }];
    stand.herdr.panes = () => [{ pane: "p1", cwd: "D:\\my repo" }];
    stand.herdr.focused = () => ({ space: "s1", pane: "p1", cwd: "D:\\my repo" });
    view = makeView();
    await flush();
    view.openTreeMenu({ path: "", dir: true, isRoot: true });
    view.handleCommand("menu-reveal", cx);
    await flush();
    view.openTreeMenu({ path: "src", dir: true });
    view.handleCommand("menu-reveal", cx);
    await flush();
    view.openTreeMenu({ path: "a.js", dir: false });
    view.handleCommand("menu-reveal", cx);
    await flush();
    const revealPs = execLog.filter(([cmd, ...args]) => cmd === "powershell" && args.join(" ").includes("explorer.exe"));
    expect(revealPs.length).toBe(3);
    expect(revealPs[0].at(-1)).toContain("'D:\\my repo'");
    expect(revealPs[0].at(-1)).not.toContain("/select,");
    expect(revealPs[1].at(-1)).toContain("'D:\\my repo\\src'");
    expect(revealPs[1].at(-1)).not.toContain("/select,");
    expect(revealPs[2].at(-1)).toContain("'D:\\my repo\\a.js'");
    expect(revealPs[2].at(-1)).toContain("/select,");
    expect(execLog.some(([cmd, a0]) => cmd === "sh" && a0 === "-c" && execLog.some((x) => x.includes("wslpath")))).toBe(false);

    // 3. Windows + WSL
    execLog.length = 0;
    stand.herdr.window = () => ({ platform: "windows", active: true });
    stand.herdr.settings = () => ({ zoom: 1, wsl: "Ubuntu" });
    stand.herdr.spaces = () => [{ id: "s1", active: true, folder: "/mnt/d/my repo", machine: null, tabs: [] }];
    stand.herdr.panes = () => [{ pane: "p1", cwd: "/mnt/d/my repo" }];
    stand.herdr.focused = () => ({ space: "s1", pane: "p1", cwd: "/mnt/d/my repo" });
    view = makeView();
    await flush();
    view.openTreeMenu({ path: "src", dir: true });
    view.handleCommand("menu-reveal", cx);
    await flush();
    view.openTreeMenu({ path: "a.js", dir: false });
    view.handleCommand("menu-reveal", cx);
    await flush();
    const wslReveal = execLog.filter(([cmd, a0, , a2]) => cmd === "sh" && a0 === "-c" && a2 === "reveal");
    expect(wslReveal.length).toBe(2);
    expect(wslReveal[0][4]).toBe("/mnt/d/my repo/src");
    expect(wslReveal[0][2]).not.toContain("/select,");
    expect(wslReveal[1][4]).toBe("/mnt/d/my repo/a.js");
    expect(wslReveal[1][2]).toContain("/select,");
    expect(notifications).toEqual([]);
  });

  test("right-click menu fits all items in compact mode, clamps height to short viewport, and clamps at above bottom edge", async () => {
    view = makeView();
    await flush();
    const tree = view.render(cx);

    // Normal 900px viewport, right-click near bottom edge (y=850)
    byId(tree, "file-a.js").calls.find(([k]) => k === "on_mouse_down")[2]({ position: { x: 100, y: 850 } }, cx);
    const ov = overlays.at(-1);
    expect(ov.props.compact).toBe(true);
    expect(ov.props.height).toBe(ov.height);
    const splits = ov.props.items.filter((it) => it[5]).length;
    const expectedH = 20 + ov.props.items.length * 26 + splits * 7;
    expect(ov.height).toBe(expectedH);
    expect(ov.at).toBeDefined();
    expect(ov.at.y + ov.height).toBeLessThanOrEqual(900 - 8);
    expect(ov.at.x).toBe(100);

    // Short 400px viewport -> height clamped to 400 - 24 = 376
    globalThis.window = { viewport_size: () => ({ width: 1600, height: 400 }) };
    byId(tree, "file-a.js").calls.find(([k]) => k === "on_mouse_down")[2]({ position: { x: 100, y: 350 } }, cx);
    const ovShort = overlays.at(-1);
    expect(ovShort.height).toBe(376);
    expect(ovShort.at.y + ovShort.height).toBeLessThanOrEqual(400 - 8);
  });

  test("font reset button is inactive at 100%, highlights and resets when scaled, and TextView scales", async () => {
    view = makeView();
    await flush();
    view.render(cx);
    stand.clicks["file-README.md"]({ click_count: 2 }, cx);
    await flush();
    view.render(cx);
    stand.clicks["md-mode-preview"]({}, cx);
    let tree = view.render(cx);

    const resetAtDefault = byId(tree, "file-font-reset");
    expect(val(resetAtDefault, "on_click")).toBeUndefined();
    expect(resetAtDefault.calls.some(([k]) => k === "font_medium")).toBe(false);
    const mdNodeAt100 = all(tree).find((n) => n?.calls?.[0]?.[0] === "markdown");
    expect(val(mdNodeAt100, "text_size")).toBeCloseTo(13);

    stand.clicks["file-font-up"]({}, cx);
    tree = view.render(cx);
    const resetScaled = byId(tree, "file-font-reset");
    expect(val(resetScaled, "on_click")).toBeDefined();
    expect(resetScaled.calls.some(([k]) => k === "font_medium")).toBe(true);
    const mdNodeAt110 = all(tree).find((n) => n?.calls?.[0]?.[0] === "markdown");
    expect(val(mdNodeAt110, "text_size")).toBeCloseTo(14.3);

    stand.clicks["file-font-reset"]({}, cx);
    tree = view.render(cx);
    expect(fontLabel(tree)).toBe("100%");
    expect(val(byId(tree, "file-font-reset"), "on_click")).toBeUndefined();
  });

  test("keyboard shortcuts adjust and reset font scale only on scalable tabs", async () => {
    view = makeView();
    await flush();
    view.render(cx);

    stand.clicks["file-a.js"]({ click_count: 2 }, cx);
    await flush();
    view.handleKey({ keystroke: "ctrl-=", key: "=", modifiers: {} }, cx);
    expect(view.fontScale).toBe(110);
    view.handleKey({ keystroke: "ctrl--", key: "-", modifiers: {} }, cx);
    expect(view.fontScale).toBe(100);
    view.handleKey({ keystroke: "cmd-+", key: "+", modifiers: {} }, cx);
    expect(view.fontScale).toBe(110);
    view.handleKey({ keystroke: "ctrl-0", key: "0", modifiers: {} }, cx);
    expect(view.fontScale).toBe(100);

    // Binary/PDF ignores font scale shortcuts
    stand.clicks["file-doc.pdf"]({ click_count: 1 }, cx);
    await flush();
    view.handleKey({ keystroke: "ctrl-=", key: "=", modifiers: {} }, cx);
    expect(view.fontScale).toBe(100);

    // SVG preview ignores, SVG source accepts
    stand.clicks["file-logo.svg"]({ click_count: 2 }, cx);
    await flush();
    view.render(cx);
    view.handleKey({ keystroke: "ctrl-=", key: "=", modifiers: {} }, cx);
    expect(view.fontScale).toBe(100);
    stand.clicks["svg-mode-source"]({}, cx);
    view.handleKey({ keystroke: "ctrl-=", key: "=", modifiers: {} }, cx);
    expect(view.fontScale).toBe(110);
  });

  test("narrow dirty Markdown toolbar compacts Open in App and exposes accessible roles and active tab accent", async () => {
    view = makeView();
    await flush();
    view.panelWidth = 360;
    view.render(cx);
    stand.clicks["file-README.md"]({ click_count: 2 }, cx);
    await flush();
    view.tabData.get("README.md").editor.type("dirty edit", cx);
    const tree = view.render(cx);

    for (const id of ["file-save", "file-font-down", "file-font-reset", "file-font-up", "md-mode-source", "md-mode-preview", "file-open-default", "files-back"]) {
      const el = byId(tree, id);
      expect(el).toBeDefined();
      expect(val(el, "role")).toBe("button");
      expect(val(el, "accessibility_label")).toBeDefined();
    }
    expect(words(byId(tree, "file-open-default"))).toEqual([]);
    const activeTab = byId(tree, "tab-README.md");
    expect(val(activeTab, "border_b")).toBe(2);
  });
});
