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
