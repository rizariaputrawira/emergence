import { describe, test, expect } from "bun:test";
import {
  validateEntryName,
  fileCategory,
  editorLanguage,
  resolveMarkdownLink,
  openTab,
  pinTab,
  closeTab,
  renameTabs,
  dropDeletedTabs,
  serializeSession,
  deserializeSession,
  flattenTree,
  defaultAppCommand,
  revealCommand,
} from "./lib.js";

describe("validateEntryName", () => {
  test("accepts valid names and rejects traversal/reserved names", () => {
    expect(validateEntryName("hello.js")).toEqual({ name: "hello.js" });
    expect(validateEntryName("src/utils/a.ts", { allowNested: true })).toEqual({ name: "src/utils/a.ts" });
    expect(validateEntryName("src/utils/a.ts", { allowNested: false }).error).toBeTruthy();
    expect(validateEntryName("../secret").error).toBeTruthy();
    expect(validateEntryName("/abs/path").error).toBeTruthy();
    expect(validateEntryName(".git").error).toBeTruthy();
    expect(validateEntryName("sub/.git/config", { allowNested: true }).error).toBeTruthy();
    expect(validateEntryName("   ").error).toBeTruthy();
    expect(validateEntryName("a\\b").error).toBeTruthy();
  });
});

describe("fileCategory and editorLanguage", () => {
  test("classifies markdown, images, svg, binary, and text", () => {
    expect(fileCategory("README.md")).toBe("md");
    expect(fileCategory("docs/guide.mdx")).toBe("md");
    expect(fileCategory("logo.svg")).toBe("svg");
    expect(fileCategory("pic.PNG")).toBe("image");
    expect(fileCategory("report.pdf")).toBe("binary");
    expect(fileCategory("archive.zip")).toBe("binary");
    expect(fileCategory("src/main.ts")).toBe("text");
    expect(editorLanguage("src/main.tsx")).toBe("js");
    expect(editorLanguage("README.md")).toBe("markdown");
  });
});

describe("resolveMarkdownLink", () => {
  const existing = ["README.md", "docs/intro.md", "docs/api/ref.md", "src/app.js"];
  test("resolves relative paths and ignores external URLs / anchors", () => {
    expect(resolveMarkdownLink("./intro.md#top", existing, "docs/api/ref.md")).toBe(null);
    expect(resolveMarkdownLink("../intro.md#sec", existing, "docs/api/ref.md")).toBe("docs/intro.md");
    expect(resolveMarkdownLink("docs/intro.md", existing, "README.md")).toBe("docs/intro.md");
    expect(resolveMarkdownLink("https://example.com", existing, "README.md")).toBe(null);
    expect(resolveMarkdownLink("#section", existing, "README.md")).toBe(null);
  });
});

describe("Zed tab state machine", () => {
  test("single-click preview replaces previous preview tab, double-click pins, close picks neighbor", () => {
    let s = { tabs: [], active: null };
    s = openTab(s, "a.js", { preview: true });
    expect(s).toEqual({ tabs: [{ path: "a.js", preview: true, mdMode: "source", svgMode: "preview", dirty: false }], active: "a.js" });

    // Next single-click replaces preview tab in place
    s = openTab(s, "b.js", { preview: true });
    expect(s.tabs.map((t) => t.path)).toEqual(["b.js"]);
    expect(s.active).toBe("b.js");

    // Double-click pins it
    s = pinTab(s, "b.js");
    expect(s.tabs[0].preview).toBe(false);

    // Next single-click opens a new preview tab beside permanent tab
    s = openTab(s, "c.md", { preview: true });
    expect(s.tabs.map((t) => [t.path, t.preview])).toEqual([["b.js", false], ["c.md", true]]);
    expect(s.active).toBe("c.md");

    // Closing c.md focuses neighbor b.js
    s = closeTab(s, "c.md");
    expect(s.tabs.map((t) => t.path)).toEqual(["b.js"]);
    expect(s.active).toBe("b.js");
  });

  test("dirty preview tab is not replaced by another single-click", () => {
    let s = openTab({ tabs: [], active: null }, "a.js", { preview: true });
    s.tabs[0].dirty = true;
    s = openTab(s, "b.js", { preview: true });
    expect(s.tabs.map((t) => t.path)).toEqual(["a.js", "b.js"]);
  });

  test("renameTabs and dropDeletedTabs handle files and folders", () => {
    let s = { tabs: [{ path: "src/a.js", preview: false }, { path: "src/sub/b.js", preview: false }, { path: "README.md", preview: true }], active: "src/sub/b.js" };
    s = renameTabs(s, "src", "lib", true);
    expect(s.tabs.map((t) => t.path)).toEqual(["lib/a.js", "lib/sub/b.js", "README.md"]);
    expect(s.active).toBe("lib/sub/b.js");

    const dropped = dropDeletedTabs(s, "lib", true);
    expect(dropped.removed.map((t) => t.path)).toEqual(["lib/a.js", "lib/sub/b.js"]);
    expect(dropped.state).toEqual({ tabs: [{ path: "README.md", preview: true }], active: "README.md" });
  });

  test("session serialization round-trips cleanly", () => {
    const raw = serializeSession(new Set(["src"]), { tabs: [{ path: "README.md", preview: true, mdMode: "split", svgMode: "preview" }], active: "README.md" });
    const back = deserializeSession(raw);
    expect(back).toEqual({
      folders: ["src"],
      tabs: [{ path: "README.md", preview: true, mdMode: "split", svgMode: "preview", dirty: false }],
      active: "README.md",
    });
  });
});

describe("flattenTree", () => {
  test("flattens expanded folders and filters by query", () => {
    const entries = new Map([
      ["", [{ name: "src", dir: true }, { name: "README.md", dir: false }]],
      ["src", [{ name: "index.js", dir: false }]],
    ]);
    const expanded = new Set(["src"]);
    const flat = flattenTree(entries, expanded, { "/repo/README.md": "M" }, "/repo", "");
    expect(flat.map((r) => [r.path, r.depth, r.mark])).toEqual([
      ["src", 0, null],
      ["src/index.js", 1, null],
      ["README.md", 0, "M"],
    ]);
    const filtered = flattenTree(entries, expanded, {}, "/repo", "index");
    expect(filtered.map((r) => r.path)).toEqual(["src/index.js"]);
  });
});

describe("OS command builders", () => {
  test("builds platform-specific default app and reveal commands", () => {
    expect(defaultAppCommand("/tmp/a.pdf", { platform: "macos" })).toEqual({ cmd: "open", args: ["--", "/tmp/a.pdf"] });
    expect(defaultAppCommand("/tmp/a.pdf", { platform: "linux" })).toEqual({ cmd: "xdg-open", args: ["/tmp/a.pdf"] });
    expect(defaultAppCommand("/mnt/c/a.pdf", { platform: "windows", wsl: true }).cmd).toBe("sh");
    expect(revealCommand("/tmp/a.pdf", { platform: "macos", isDir: false })).toEqual({ cmd: "open", args: ["-R", "/tmp/a.pdf"] });
    expect(revealCommand("C:\\a.pdf", { platform: "windows", wsl: false, isDir: false })).toEqual({
      cmd: "explorer.exe",
      args: ["/select,C:\\a.pdf"],
      allowExitOne: true,
    });
  });
});
