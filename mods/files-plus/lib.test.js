import { describe, test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, chmodSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  operationTargets,
  toWindowsPath,
  defaultAppCommand,
  revealCommand,
  splitName,
  nextCopyName,
  isDescendantOrSame,
  shortcutHint,
  normalizeTreeKey,
  createHistory,
  pushHistory,
  historyLabel,
  saveWorkspaceDrafts,
  takeWorkspaceDraft,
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

  test("raw creation names accept nested segments but still reject absolute paths before joining", () => {
    expect(validateEntryName(" deep/new.js ", { allowNested: true })).toEqual({ name: "deep/new.js" });
    expect(validateEntryName(" deep/new.js ")).toEqual({ error: "Slashes are not allowed here" });
    expect(validateEntryName(" /deep/new.js ", { allowNested: true })).toEqual({ error: "Cannot start with /" });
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
    expect(s).toEqual({ tabs: [{ path: "a.js", preview: true, mdMode: "source", notebookMode: "source", svgMode: "preview", dirty: false }], active: "a.js" });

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
      tabs: [{ path: "README.md", preview: true, mdMode: "split", notebookMode: "source", svgMode: "preview", dirty: false }],
      active: "README.md",
    });
  });
});

test("group targets follow display order and never include a hidden mark, root, or selected folder's child", () => {
  const rows = [{ path: "", isRoot: true }, { path: "folder", dir: true }, { path: "folder/child" }, { path: "z" }];
  expect(operationTargets(rows, new Set(["z", "hidden", "", "folder/child", "folder"]), "hidden").map((row) => row.path))
    .toEqual(["folder", "z"]);
  expect(operationTargets(rows, new Set(["hidden"]), "z")).toEqual([]);
  expect(operationTargets(rows, new Set(), "")).toEqual([]);
  expect(operationTargets(rows, new Set(), "z")).toEqual([{ path: "z" }]);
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
  test("toWindowsPath normalizes drive paths, /mnt/ paths, slashes, and UNC paths", () => {
    expect(toWindowsPath("C:\\a.pdf")).toBe("C:\\a.pdf");
    expect(toWindowsPath("D:/user/repo/")).toBe("D:\\user\\repo");
    expect(toWindowsPath("/mnt/d/my folder/a.txt")).toBe("D:\\my folder\\a.txt");
    expect(toWindowsPath("/mnt/c/")).toBe("C:\\");
    expect(toWindowsPath("/mnt/c")).toBe("C:\\");
    expect(toWindowsPath("C:\\\\")).toBe("C:\\");
    expect(toWindowsPath("\\\\wsl.localhost\\Ubuntu\\home\\me\\")).toBe("\\\\wsl.localhost\\Ubuntu\\home\\me");
  });

  test("builds platform-specific default app and reveal commands", () => {
    expect(defaultAppCommand("/tmp/a.pdf", { platform: "macos" })).toEqual({ cmd: "open", args: ["--", "/tmp/a.pdf"] });
    expect(defaultAppCommand("/tmp/a.pdf", { platform: "linux" })).toEqual({ cmd: "xdg-open", args: ["/tmp/a.pdf"] });
    expect(defaultAppCommand("/mnt/c/a.pdf", { platform: "windows", wsl: true }).cmd).toBe("sh");

    expect(revealCommand("/tmp/a.pdf", { platform: "macos", isDir: false })).toEqual({ cmd: "open", args: ["-R", "/tmp/a.pdf"] });
    expect(revealCommand("/tmp/dir", { platform: "macos", isDir: true })).toEqual({ cmd: "open", args: ["--", "/tmp/dir"] });

    expect(revealCommand("/tmp/a.pdf", { platform: "linux", isDir: false })).toEqual({ cmd: "xdg-open", args: ["/tmp"] });
    expect(revealCommand("/tmp/dir", { platform: "linux", isDir: true })).toEqual({ cmd: "xdg-open", args: ["/tmp/dir"] });
    expect(revealCommand("/a.pdf", { platform: "linux", isDir: false })).toEqual({ cmd: "xdg-open", args: ["/"] });
  });

  test("native Windows revealCommand uses PowerShell without WSL/sh and handles folders, files, quotes, and slashes", () => {
    const fileCmd = revealCommand("C:/my folder/a,b & c's.pdf", { platform: "windows", wsl: false, isDir: false });
    expect(fileCmd.cmd).toBe("powershell");
    expect(fileCmd.args.join(" ")).not.toContain("wslpath");
    expect(fileCmd.args.at(-1)).toContain('("/select," + [char]34 + $p + [char]34)');
    expect(fileCmd.args.at(-1)).toContain("'C:\\my folder\\a,b & c''s.pdf'");

    const dirCmd = revealCommand("/mnt/d/my folder/", { platform: "windows", wsl: false, isDir: true });
    expect(dirCmd.cmd).toBe("powershell");
    expect(dirCmd.args.at(-1)).toContain("([char]34 + $p + [char]34)");
    expect(dirCmd.args.at(-1)).not.toContain("/select,");
    expect(dirCmd.args.at(-1)).toContain("'D:\\my folder'");

    const rootCmd = revealCommand("C:\\", { platform: "windows", wsl: false, isDir: true });
    expect(rootCmd.args.at(-1)).toContain("'C:\\'");
  });

  test("WSL revealCommand sh script converts POSIX paths, skips wslpath for Windows/UNC paths, and passes REVEAL_TARGET", () => {
    const dir = mkdtempSync(join(tmpdir(), "files-plus-reveal-"));
    try {
      const logFile = join(dir, "calls.log");
      const wslpathStub = join(dir, "wslpath");
      const psStub = join(dir, "powershell.exe");
      writeFileSync(
        wslpathStub,
        `#!/bin/sh
printf 'WSLPATH:%s\\n' "$*" >> "${logFile}"
p="$3"
case "$p" in
  /fail/*) exit 1 ;;
  /mnt/[A-Za-z]/*|/mnt/[A-Za-z])
    d=$(printf '%s' "$p" | cut -c6 | tr 'a-z' 'A-Z')
    rest=$(printf '%s' "$p" | cut -c7- | tr '/' '\\\\')
    printf '%s:%s\\n' "$d" "\${rest:-\\\\}"
    ;;
  *) printf '\\\\\\\\wsl.localhost\\\\Ubuntu%s\\n' "$(printf '%s' "$p" | tr '/' '\\\\')" ;;
esac
`
      );
      writeFileSync(
        psStub,
        `#!/bin/sh
printf 'PS:WSLENV=%s|TARGET=%s|ARGS=%s\\n' "$WSLENV" "$REVEAL_TARGET" "$*" >> "${logFile}"
`
      );
      chmodSync(wslpathStub, 0o755);
      chmodSync(psStub, 0o755);

      const env = { ...process.env, PATH: `${dir}:/usr/bin:/bin`, WSLENV: "" };
      const runReveal = (p, isDir) => {
        writeFileSync(logFile, "");
        const spec = revealCommand(p, { platform: "windows", wsl: true, isDir });
        expect(spec.cmd).toBe("sh");
        const res = Bun.spawnSync(["sh", ...spec.args], { env, stdin: "ignore" });
        return { code: res.exitCode, log: readFileSync(logFile, "utf8") };
      };

      // 1. POSIX file with spaces, commas, quotes, and $
      const r1 = runReveal("/mnt/d/my folder/a,b & c's $1.txt", false);
      expect(r1.code).toBe(0);
      expect(r1.log).toContain("WSLPATH:-w -- /mnt/d/my folder/a,b & c's $1.txt");
      expect(r1.log).toContain("TARGET=D:\\my folder\\a,b & c's $1.txt");
      expect(r1.log).toContain('("/select," + [char]34 + $p + [char]34)');

      // 2. POSIX folder with trailing slash -> strips trailing backslash, opens folder directly
      const r2 = runReveal("/mnt/d/user/repo/mods/", true);
      expect(r2.code).toBe(0);
      expect(r2.log).toContain("TARGET=D:\\user\\repo\\mods");
      expect(r2.log).toContain("([char]34 + $p + [char]34)");
      expect(r2.log).not.toContain("/select,");

      // 3. Drive root preserves C:\
      const r3 = runReveal("/mnt/c/", true);
      expect(r3.code).toBe(0);
      expect(r3.log).toContain("TARGET=C:\\");

      // 4. Already-Windows / UNC paths skip wslpath and normalize slashes
      const r4 = runReveal("D:/my folder/sub/", true);
      expect(r4.code).toBe(0);
      expect(r4.log).not.toContain("WSLPATH:");
      expect(r4.log).toContain("TARGET=D:\\my folder\\sub");

      const r5 = runReveal("\\\\wsl.localhost\\Ubuntu\\home\\personal\\", true);
      expect(r5.code).toBe(0);
      expect(r5.log).not.toContain("WSLPATH:");
      expect(r5.log).toContain("TARGET=\\\\wsl.localhost\\Ubuntu\\home\\personal");

      // 5. wslpath failure propagates non-zero exit code
      const r6 = runReveal("/fail/missing.txt", false);
      expect(r6.code).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("tree clipboard, naming, shortcuts, and history helpers", () => {
  test("splitName separates stem and extension for files, preserves dotfiles and folders", () => {
    expect(splitName("index.test.js")).toEqual({ stem: "index.test", ext: ".js" });
    expect(splitName(".env")).toEqual({ stem: ".env", ext: "" });
    expect(splitName(".env.local")).toEqual({ stem: ".env", ext: ".local" });
    expect(splitName("src.v1", true)).toEqual({ stem: "src.v1", ext: "" });
    expect(splitName("Makefile")).toEqual({ stem: "Makefile", ext: "" });
  });

  test("nextCopyName handles duplicate and copy-paste collisions cleanly", () => {
    expect(nextCopyName("a.js", ["a.js"])).toBe("a copy.js");
    expect(nextCopyName("a.js", ["a.js", "a copy.js"])).toBe("a copy 2.js");
    expect(nextCopyName("a copy.js", ["a.js", "a copy.js", "a copy 2.js"])).toBe("a copy 3.js");
    expect(nextCopyName("src", ["src", "src copy"], true)).toBe("src copy 2");
    expect(nextCopyName("a.js", ["b.js"], false, { allowOriginal: true })).toBe("a.js");
    expect(nextCopyName("a.js", ["a.js"], false, { allowOriginal: true })).toBe("a copy.js");
  });

  test("isDescendantOrSame checks folder containment accurately", () => {
    expect(isDescendantOrSame("src", "src")).toBe(true);
    expect(isDescendantOrSame("src", "src/utils")).toBe(true);
    expect(isDescendantOrSame("src", "src2/utils")).toBe(false);
    expect(isDescendantOrSame("", "a.js")).toBe(true);
    expect(isDescendantOrSame("src", null)).toBe(false);
  });

  test("shortcutHint returns macOS or Linux/Windows hints", () => {
    expect(shortcutHint("cut", "macos")).toBe("⌘X");
    expect(shortcutHint("cut", "linux")).toBe("Ctrl+X");
    expect(shortcutHint("redo", "macos")).toBe("⇧⌘Z");
    expect(shortcutHint("deletePermanent", "windows")).toBe("Shift+Del");
    expect(shortcutHint("rename", "macos")).toBe("F2");
  });

  test("normalizeTreeKey normalizes modifier ordering, fn- prefix, and cmd/ctrl", () => {
    expect(normalizeTreeKey({ keystroke: "alt-cmd-c" })).toEqual({ primary: true, alt: true, shift: false, key: "c" });
    expect(normalizeTreeKey({ keystroke: "shift-ctrl-alt-c" })).toEqual({ primary: true, alt: true, shift: true, key: "c" });
    expect(normalizeTreeKey({ keystroke: "fn-delete" })).toEqual({ primary: false, alt: false, shift: false, key: "delete" });
    expect(normalizeTreeKey({ keystroke: "cmd-shift-z" })).toEqual({ primary: true, alt: false, shift: true, key: "z" });
  });

  test("pushHistory clears redo, enforces limit, and returns evicted entries", () => {
    const h = createHistory();
    h.redo.push({ kind: "trash", stashPath: "/tmp/redo-stash" });
    const r1 = pushHistory(h, { kind: "create-file", path: "a.js" }, 2);
    expect(r1.evicted).toEqual([{ kind: "trash", stashPath: "/tmp/redo-stash" }]);
    expect(h.redo).toEqual([]);

    pushHistory(h, { kind: "rename", oldPath: "a.js", newPath: "b.js" }, 2);
    const r3 = pushHistory(h, { kind: "trash", origPath: "b.js", stashPath: "/tmp/s3" }, 2);
    expect(r3.evicted).toEqual([{ kind: "create-file", path: "a.js" }]);
    expect(h.undo.length).toBe(2);
    expect(historyLabel(h.undo.at(-1))).toBe("Trash");
    expect(historyLabel({ kind: "import", label: "Duplicate" })).toBe("Duplicate");
    expect(historyLabel({ kind: "batch", label: "Move" })).toBe("Move");
  });

  test("saveWorkspaceDrafts and takeWorkspaceDraft preserve dirty buffers across workspace switches", () => {
    const drafts = new Map();
    const tabState = { tabs: [{ path: "a.js", dirty: true }, { path: "b.js", dirty: false }] };
    const tabData = new Map([
      ["a.js", { savedText: "old", draft: "new", editor: { value: () => "new" } }],
      ["b.js", { savedText: "same", draft: "same", editor: { value: () => "same" } }],
    ]);
    saveWorkspaceDrafts(drafts, "ws1", tabState, tabData);
    expect(takeWorkspaceDraft(drafts, "ws1", "b.js")).toBe(null);
    expect(takeWorkspaceDraft(drafts, "ws1", "a.js")).toEqual({ draft: "new", savedText: "old" });
    expect(takeWorkspaceDraft(drafts, "ws1", "a.js")).toBe(null);
  });
});
