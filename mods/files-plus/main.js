// Zed-inspired Files panel for Emergence: collapsible tree, preview/permanent tabs,
// editable local files with atomic save & conflict detection, live Markdown preview,
// inline image preview, "Open in Default App" fallback, and tree file operations.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Editor, EditorState, TextView, ScrollHandle } from "gpui-base";
import {
  spaces,
  panes,
  focused,
  exec,
  readTextFile,
  writeTextFile,
  watchFolder,
  theme,
  settings,
  window,
  props,
  layout,
  shared,
  run,
  openOverlay,
  nextCommand,
  appHome,
  notify,
} from "herdr";
import { holder } from "./keyboard.js";
import { zoom, windowSize } from "./window-fit.js";
import { dropNotebookPlots, notebookMarkdown } from "./notebook.js";
import { htmlBlocks } from "./html-preview.js";
import { delimitedPreview, structuredPreview } from "./data-preview.js";
import { renderPreview } from "./preview-view.js";
import {
  BACKDROP,
  baseName,
  parentDir,
  joinPath,
  extOf,
  previewFormat,
  editorLanguage,
  syntaxColors,
  formatBytes,
  imageFacts,
  pictureSize,
  resolveMarkdownLink,
  openTab,
  pinTab,
  closeTab,
  renameTabs,
  dropDeletedTabs,
  serializeSession,
  deserializeSession,
  saveWorkspaceDrafts,
  takeWorkspaceDraft,
  flattenTree,
  nextCopyName,
  isDescendantOrSame,
  shortcutHint,
  normalizeTreeKey,
  createHistory,
  pushHistory,
  historyLabel,
} from "./lib.js";
import {
  location,
  repoStatus,
  listDirectory,
  dropImageCopies,
  prepareHtmlImages,
  loadTabContent,
  createFile,
  createFolder,
  renameEntry,
  deleteEntry,
  moveEntry,
  copyEntry,
  stashEntry,
  restoreStash,
  dropTrashStashes,
  openInDefaultApp,
  revealInFileManager,
} from "./fs.js";

const ICON = (name) => `mods/files-plus/${name}.svg`;
const SESSIONS_KEY = "files-plus.sessions";
const FONT_SCALE_KEY = "files-plus.font-scale";
const MIN_SCALE = 70;
const MAX_SCALE = 200;
const PER_FOLDER = 500;
const TOTAL = 5000;
const NARROW_PANEL_PX = 560;
const NARROW_SPLIT_PX = 540;
const TREE_W = 240;

const previewLoaders = new Map([
  ["html", htmlBlocks],
  ["csv", (text, _path, state) => delimitedPreview(text, ",", state)],
  ["tsv", (text, _path, state) => delimitedPreview(text, "\t", state)],
  ...["json", "jsonl", "yaml", "toml"].map((format) =>
    [format, (text, _path, state) => structuredPreview(format, text, state)]),
]);

function documentFormat(tab, data) {
  if (!tab || !data || data.loading) return null;
  if (data.kind === "md" || data.kind === "notebook") return data.kind;
  if (data.kind !== "text" || !data.editor) return null;
  const format = previewFormat(tab.path);
  return previewLoaders.has(format) ? format : null;
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

const stop = (_e, cx) => cx.stop_propagation();

export default class FilesPlus extends View {
  init(_props, cx) {
    this.isPanel = props()?.panel === true;
    this.focusHandle = cx.focus_handle();
    this.kb = holder(
      {
        id: "files",
        panel: this.isPanel,
        handle: this.focusHandle,
        shown: () => this.panelShowing(),
      },
      cx
    );

    this.panelWidth = 860;
    this.treeOpen = true;
    this.narrowView = "tree";
    this.selectedPath = null;
    this.treeScroll = ScrollHandle.new();
    this.tabScroll = ScrollHandle.new();

    this.filterOpen = false;
    this.filterQuery = "";
    this.filterBox = InputState.new({ placeholder: "Filter files…" });
    this.filterBox.on("change", (_e, cx2) => {
      this.filterQuery = this.filterBox.value();
      cx2.notify();
    });

    this.inlineEdit = null;
    this.inlineBox = InputState.new({ placeholder: "Name…" });
    this.inlineBox.on("submit", (_e, cx2) => {
      this.submitInlineEdit(cx2);
    });

    this.menuTarget = null;
    this.pendingDelete = null;
    this.pendingClose = null;
    this.clipboard = null;
    this.histories = new Map();
    this.trashStashes = new Set();
    this.stashSeq = 0;
    this.mutating = false;

    this.sessions = this.loadSessions();
    this.fontScale = 100;
    try {
      const percent = JSON.parse(localStorage.getItem(FONT_SCALE_KEY) ?? "100");
      if (Number.isInteger(percent) && percent % 10 === 0 && percent >= MIN_SCALE && percent <= MAX_SCALE) {
        this.fontScale = percent;
      }
    } catch {}
    this.tabState = { tabs: [], active: null };
    this.tabData = new Map();
    this.drafts = new Map();
    this.copies = new Set();

    this.entries = new Map();
    this.folders = new Set();
    this.pending = new Set();
    this.marks = {};
    this.context = null;
    this.root = null;
    this.on = null;
    this.error = null;
    this.limited = false;
    this.loading = false;
    this.windowActive = undefined;

    this.refresh(cx);
    cx.timer.every(500, (cx2) => this.refreshIfDue(cx2));
    cx.spawn(async (cx2) => {
      for (;;) {
        const cmd = await nextCommand();
        this.handleCommand(cmd, cx2);
        cx2.notify();
      }
    });
  }

  async close() {
    const previewCleanup = this.invalidatePreview();
    this.context?.watch?.pending?.cancel();
    const notebookCleanup = [];
    for (const data of this.tabData.values()) {
      data?.editor?.release?.();
      if (data.notebook) notebookCleanup.push(dropNotebookPlots(data.notebook));
    }
    this.tabData.clear();
    await Promise.all([previewCleanup, ...notebookCleanup]);
    const list = [...this.copies];
    this.copies.clear();
    await dropImageCopies(exec, list, this.platformOpts());
    const stashes = [...this.trashStashes];
    this.trashStashes.clear();
    await dropTrashStashes(exec, stashes, this.platformOpts());
  }

  getHistory() {
    const key = this.context?.key ?? "__default__";
    let hist = this.histories.get(key);
    if (!hist) {
      hist = createHistory();
      this.histories.set(key, hist);
    }
    return hist;
  }

  recordHistory(entry, cx) {
    const { evicted } = pushHistory(this.getHistory(), entry);
    const stashes = evicted.map((e) => e?.stashPath).filter(Boolean);
    if (stashes.length) {
      for (const s of stashes) this.trashStashes.delete(s);
      cx?.spawn?.(() => dropTrashStashes(exec, stashes, this.platformOpts()));
    }
  }

  remapPaths(oldPath, newPath, isDir) {
    if (oldPath === newPath) return;
    this.invalidatePreview();
    const mapPath = (p) => {
      if (p === oldPath) return newPath;
      if (isDir && p.startsWith(`${oldPath}/`)) return `${newPath}${p.slice(oldPath.length)}`;
      return p;
    };
    for (const [k, d] of [...this.tabData.entries()]) {
      if (k === oldPath || (isDir && k.startsWith(`${oldPath}/`))) {
        const nextKey = mapPath(k);
        this.tabData.delete(k);
        d.path = nextKey;
        this.tabData.set(nextKey, d);
      }
    }
    this.tabState = renameTabs(this.tabState, oldPath, newPath, isDir);
    if (isDir) {
      for (const f of [...this.folders]) {
        if (f === oldPath || f.startsWith(`${oldPath}/`)) {
          this.folders.delete(f);
          this.folders.add(mapPath(f));
        }
      }
    }
    if (this.selectedPath) this.selectedPath = mapPath(this.selectedPath);
    if (this.clipboard && this.clipboard.root === this.root) {
      if (this.clipboard.path === oldPath || (isDir && this.clipboard.path.startsWith(`${oldPath}/`))) {
        this.clipboard = { ...this.clipboard, path: mapPath(this.clipboard.path) };
      }
    }
    this.persistSession();
  }

  async refreshDirs(dirs, context) {
    const seen = new Set();
    for (const dir of dirs) {
      const d = dir ?? "";
      if (seen.has(d)) continue;
      seen.add(d);
      if (d === "" || this.folders.has(d)) {
        await this.loadFolder(d, context);
      }
    }
  }

  async listSiblingNames(dirRel) {
    const full = dirRel ? joinPath(this.root, dirRel) : this.root;
    const list = await listDirectory(full, this.on, this.platformOpts(), exec);
    return new Set(list.map((e) => e.name));
  }

  snapshotAffectedTabs(targetPath, isDir) {
    const matches = (p) => p === targetPath || (isDir && p.startsWith(`${targetPath}/`));
    const out = [];
    for (const t of this.tabState.tabs) {
      if (!matches(t.path)) continue;
      const d = this.tabData.get(t.path);
      out.push({
        tab: { ...t },
        wasActive: this.tabState.active === t.path,
        dirty: Boolean(t.dirty),
        savedText: d?.savedText ?? null,
        draft: d?.editor ? d.editor.value() : (d?.draft ?? null),
      });
    }
    return out;
  }

  restoreClosedTabs(closedTabs, cx) {
    if (!closedTabs?.length) return;
    const tabs = [...this.tabState.tabs];
    let active = this.tabState.active;
    for (const item of closedTabs) {
      if (!tabs.some((t) => t.path === item.tab.path)) {
        tabs.push({ ...item.tab });
      }
      if (item.wasActive) active = item.tab.path;
    }
    if (!active) active = tabs[0]?.path ?? null;
    this.tabState = { tabs, active };
    this.persistSession();
    for (const item of closedTabs) {
      const restoreDraft = item.dirty && item.draft != null
        ? { draft: item.draft, savedText: item.savedText }
        : null;
      this.loadTab(item.tab.path, cx, { quiet: true, restoreDraft });
    }
  }

  panelShowing() {
    if (!this.isPanel) return true;
    const p = findNode(layout(), "panel");
    return Boolean(p && !p.hidden && findNode(p, "panel-body")?.active === "files");
  }

  platformOpts() {
    const win = window(), s = settings();
    return { platform: win?.platform ?? "linux", wsl: Boolean(s?.wsl) };
  }

  loadSessions() {
    try {
      const raw = JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? "{}");
      return raw && typeof raw === "object" ? new Map(Object.entries(raw)) : new Map();
    } catch {
      return new Map();
    }
  }

  persistSession() {
    if (!this.context?.key) return;
    this.sessions.set(this.context.key, serializeSession(this.folders, this.tabState));
    try {
      const obj = Object.fromEntries([...this.sessions.entries()].slice(-24));
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(obj));
    } catch {}
  }

  canScaleFont(tab, data) {
    if (!tab || !data || data.loading) return false;
    if (data.kind === "notebook") return true;
    return data.editor != null &&
      (data.kind === "text" || data.kind === "md" || (data.kind === "svg" && tab.svgMode === "source"));
  }

  setFontScale(percent, cx) {
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, percent));
    if (next === this.fontScale) return;
    this.fontScale = next;
    try {
      localStorage.setItem(FONT_SCALE_KEY, JSON.stringify(this.fontScale));
    } catch {}
    cx.notify();
  }

  locKey() {
    return JSON.stringify(location(spaces(), panes(), focused()));
  }

  current(context) {
    return this.context === context && this.locKey() === context.key;
  }

  refreshIfDue(cx) {
    if (!this.panelShowing()) return;
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) {
      this.refresh(cx);
    }
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async (cx2) => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx2);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await listDirectory(path ? joinPath(root, path) : root, on, this.platformOpts(), exec);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(
      path,
      entries
        .slice()
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
        .slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used)))
    );
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(spaces(), panes(), focused()), next = this.locKey();
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.invalidatePreview();
      if (this.context) {
        saveWorkspaceDrafts(this.drafts, this.context.key, this.tabState, this.tabData);
        this.persistSession();
        this.context.watch?.pending?.cancel();
      }
      for (const data of this.tabData.values()) {
        data?.editor?.release?.();
        if (data.notebook) cx.spawn(() => dropNotebookPlots(data.notebook));
      }
      this.tabData.clear();

      const saved = deserializeSession(this.sessions.get(next));
      const wsDrafts = this.drafts.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 };
      this.root = cwd;
      this.on = on;
      this.entries = new Map();
      this.folders = new Set(saved.folders);
      this.pending = new Set();
      this.marks = {};
      this.error = null;
      this.limited = false;
      this.loading = false;
      this.inlineEdit = null;
      const tabsWithDrafts = saved.tabs.map((t) => (wsDrafts?.has(t.path) ? { ...t, dirty: true, preview: false } : t));
      this.tabState = { tabs: tabsWithDrafts, active: saved.active };
      this.narrowView = saved.active ? "editor" : "tree";
      for (const tab of this.tabState.tabs) {
        const restoreDraft = takeWorkspaceDraft(this.drafts, next, tab.path);
        this.loadTab(tab.path, cx, { quiet: true, restoreDraft });
      }
    }

    const context = this.context, now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;

    cx.spawn(async (cx2) => {
      try {
        this.watch(cwd, context, cx2);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const gitRoot = top.stdout.trim();
          const scan = await repoStatus(gitRoot, on, request, cx2, () => this.context === context, exec, window);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) {
            for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
              const xy = entry.slice(0, 2);
              marks[joinPath(gitRoot, entry.slice(3))] =
                xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
            }
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks;
        this.error = null;
        if (!visiting) this.syncOpenTabsFromDisk(cx2);
      } catch (e) {
        if (this.current(context)) this.error = String(e);
      } finally {
        if (this.context === context) this.loading = false;
        cx2.notify();
      }
    });
  }

  syncOpenTabsFromDisk(cx) {
    for (const tab of this.tabState.tabs) {
      const data = this.tabData.get(tab.path);
      if (!data || data.loading) continue;
      if (tab.dirty) {
        // Never clobber dirty edits; check if disk changed asynchronously
        this.checkDiskChange(tab.path, data, cx);
      } else if (tab.path === this.tabState.active) {
        this.loadTab(tab.path, cx, { quiet: true, preserveDraft: false });
      }
    }
  }

  async checkDiskChange(path, data, cx) {
    if (!this.root || (data.kind !== "text" && data.kind !== "md" && data.kind !== "svg")) return;
    const context = this.context;
    const disk = await readTextFile(joinPath(this.root, path), { on: this.on }).catch(() => null);
    if (!this.current(context) || this.tabData.get(path) !== data) return;
    if (disk !== null && disk !== data.savedText && !data.diskChanged) {
      data.diskChanged = true;
      cx.notify();
    }
  }

  toggleFolder(path, cx) {
    this.selectedPath = path;
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) {
        if (folder === path || folder.startsWith(`${path}/`)) {
          this.folders.delete(folder);
          this.entries.delete(folder);
        }
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async (cx2) => {
          try {
            await this.loadFolder(path, context);
          } catch (e) {
            if (this.current(context)) this.error = String(e);
          } finally {
            if (this.context === context) this.pending.delete(path);
            cx2.notify();
          }
        });
      }
    }
    this.persistSession();
    cx.notify();
  }

  collapseAll(cx) {
    this.folders.clear();
    for (const key of [...this.entries.keys()]) {
      if (key !== "") this.entries.delete(key);
    }
    this.persistSession();
    cx.notify();
  }

  openFileTab(path, cx, { preview = true } = {}) {
    if (path !== this.tabState.active) this.invalidatePreview();
    this.selectedPath = path;
    const wasPreview = this.tabState.tabs.find((t) => t.preview && !t.dirty)?.path;
    const next = openTab(this.tabState, path, { preview });
    if (wasPreview && !next.tabs.some((t) => t.path === wasPreview)) {
      this.releaseTabData(wasPreview, cx);
    }
    this.tabState = next;
    if (this.panelWidth < NARROW_PANEL_PX) this.narrowView = "editor";
    this.persistSession();
    if (!this.tabData.has(path)) {
      this.loadTab(path, cx);
    } else if (!preview) {
      const tab = this.tabState.tabs.find((t) => t.path === path);
      if (tab) tab.preview = false;
    }
    cx.notify();
  }

  pinActiveOrTab(path, cx) {
    this.tabState = pinTab(this.tabState, path);
    this.persistSession();
    cx.notify();
  }

  releaseTabData(path, cx) {
    const old = this.tabData.get(path);
    if (!old) return;
    if (this.previewRequest?.data === old) this.invalidatePreview();
    old.editor?.release?.();
    if (old.notebook) cx.spawn(() => dropNotebookPlots(old.notebook));
    if (old.image?.copy) {
      const copy = old.image.copy;
      this.copies.delete(copy);
      cx?.spawn?.(() => dropImageCopies(exec, [copy], this.platformOpts()));
    }
    this.tabData.delete(path);
  }

  newFileEditor(path, value, readonly) {
    const s = settings();
    return EditorState.new({
      language: editorLanguage(path),
      value,
      readonly,
      font_family: s?.font_family,
      font_size: s?.font_size,
      syntax: syntaxColors(theme()),
    });
  }

  loadTab(path, cx, { quiet = false, restoreDraft = null } = {}) {
    if (!this.root) return;
    const context = this.context, root = this.root, on = this.on;
    const prev = this.tabData.get(path);
    const data = prev ?? { path, loading: true, rev: 0, conflict: false, diskChanged: false };
    data.path = path;
    data.loading = !quiet || !prev;
    const load = data.load = Symbol();
    this.tabData.set(path, data);

    cx.spawn(async (cx2) => {
      const res = await loadTabContent(root, path, {
        on,
        exec,
        readTextFile,
        appHome,
        ...this.platformOpts(),
      });
      if (!this.current(context) || this.tabData.get(path) !== data || data.load !== load) {
        await dropNotebookPlots(res.notebook);
        return;
      }

      const tab = this.tabState.tabs.find((t) => t.path === path);
      if (tab?.dirty && res.text === data.savedText) {
        data.loading = false;
        cx2.notify();
        return;
      }

      if (data.image?.copy && data.image.copy !== res.image?.copy) {
        const gone = data.image.copy;
        this.copies.delete(gone);
        dropImageCopies(exec, [gone], this.platformOpts());
      }
      if (res.image?.copy) this.copies.add(res.image.copy);

      data.loading = false;
      const wasNotebook = data.kind === "notebook";
      data.kind = res.kind;
      data.bytes = res.bytes ?? 0;
      data.image = res.image ?? null;
      if (data.notebook) void dropNotebookPlots(data.notebook);
      data.notebook = res.notebook ?? null;
      data.reason = res.reason ?? null;
      data.conflict = false;
      data.diskChanged = false;

      if (res.kind === "notebook") {
        data.rev++;
        if (!wasNotebook || data.savedText !== res.text) {
          data.editor?.release?.();
          data.editor = null;
          data.savedText = res.text;
        }
        if (tab.notebookMode !== "preview" && !data.editor) {
          data.editor = this.newFileEditor(path, res.text, true);
        }
      } else if (res.kind === "text" || res.kind === "md" || (res.kind === "svg" && res.text != null)) {
        const text = res.text ?? "";
        const savedText = restoreDraft?.savedText ?? text;
        const initialValue = restoreDraft?.draft ?? text;
        if (!wasNotebook && !restoreDraft && data.savedText === text && data.editor && (quiet || data.draft === text)) {
          cx2.notify();
          return;
        }
        data.editor?.release?.();
        data.editPending = false;
        data.revSeq = (data.revSeq ?? 0) + 1;
        data.savedText = savedText;
        data.draft = initialValue;
        data.rev = (data.rev ?? 0) + 1;
        if (tab && restoreDraft) {
          tab.dirty = initialValue !== savedText;
          if (tab.dirty && tab.preview) tab.preview = false;
        }
        const ed = this.newFileEditor(path, initialValue, Boolean(on));
        ed.on("change", (_e, cx3) => {
          const val = ed.value();
          data.draft = val;
          data.editPending = true;
          if (this.previewRequest?.data === data) this.invalidatePreview();
          data.revSeq++;
          const seq = data.revSeq;
          cx3.timer.after(250, (cx4) => {
            if (data.revSeq === seq) {
              data.editPending = false;
              data.rev++;
              cx4.notify();
            }
          });
          const isDirty = val !== data.savedText;
          const activeTab = this.tabState.tabs.find((x) => x.path === data.path);
          if (activeTab) {
            activeTab.dirty = isDirty;
            if (isDirty && activeTab.preview) activeTab.preview = false;
          }
          cx3.notify();
        });
        data.editor = ed;
      } else {
        data.editor?.release?.();
        data.editor = null;
        data.editPending = false;
        data.revSeq = (data.revSeq ?? 0) + 1;
        if (wasNotebook) data.savedText = null;
      }
      cx2.notify();
    });
  }

  requestCloseTab(path, cx) {
    const tab = this.tabState.tabs.find((t) => t.path === path);
    if (!tab) return;
    if (tab.dirty && !this.on) {
      this.pendingClose = path;
      openOverlay({
        mod: "confirm-safe",
        kind: "dialog",
        width: 440,
        height: 220,
        props: {
          title: "Unsaved changes",
          detail: "Save changes before closing this file?",
          name: baseName(path),
          path: joinPath(this.root, path),
          action: "Save & Close",
          danger: false,
          command: { name: "files-plus.confirm-save-close", args: {} },
          extra: {
            action: "Discard",
            warn: null,
            command: { name: "files-plus.confirm-discard-close", args: {} },
          },
        },
      });
      return;
    }
    this.forceCloseTab(path, cx);
  }

  forceCloseTab(path, cx) {
    if (this.context?.key) takeWorkspaceDraft(this.drafts, this.context.key, path);
    this.releaseTabData(path, cx);
    this.tabState = closeTab(this.tabState, path);
    if (!this.tabState.tabs.length && this.panelWidth < NARROW_PANEL_PX) this.narrowView = "tree";
    this.persistSession();
    cx.notify();
  }

  async saveTab(path, cx, { overwrite = false, closeAfter = false } = {}) {
    if (this.on || !this.root) return false;
    const tab = this.tabState.tabs.find((t) => t.path === path);
    const data = this.tabData.get(path);
    if (!tab || data?.editor == null || data.kind === "notebook") return false;
    const content = data.editor.value();
    const expected = overwrite ? await readTextFile(joinPath(this.root, path)).catch(() => null) : data.savedText;
    try {
      await writeTextFile(joinPath(this.root, path), content, expected);
      data.savedText = content;
      data.draft = content;
      data.conflict = false;
      data.saveError = null;
      data.diskChanged = false;
      tab.dirty = false;
      if (this.context?.key) takeWorkspaceDraft(this.drafts, this.context.key, path);
      if (closeAfter) this.forceCloseTab(path, cx);
      else cx.notify();
      return true;
    } catch (err) {
      const msg = String(err?.message ?? err ?? "");
      const isConflict = !overwrite && /conflict|changed|mismatch|expected/i.test(msg);
      if (isConflict) {
        data.conflict = true;
        data.saveError = null;
      } else {
        data.conflict = false;
        data.saveError = msg || "Could not write file";
      }
      if (closeAfter) {
        this.tabState = { ...this.tabState, active: path };
        notify({ title: "Could not save file", body: isConflict ? `${baseName(path)} changed on disk.` : data.saveError, level: "error" });
      } else if (!isConflict) {
        notify({ title: "Could not save file", body: data.saveError, level: "error" });
      }
      cx.notify();
      return false;
    }
  }

  reloadTab(path, cx) {
    const tab = this.tabState.tabs.find((t) => t.path === path);
    const data = this.tabData.get(path);
    if (tab) tab.dirty = false;
    if (data) {
      data.conflict = false;
      data.diskChanged = false;
    }
    this.loadTab(path, cx, { quiet: false });
  }

  invalidatePreview() {
    const request = this.previewRequest;
    this.previewRequest = null;
    return this.releasePreviewImages(request);
  }

  releasePreviewImages(request) {
    const job = request?.images;
    if (!job) return;
    request.images = null;
    request.data.previewState.images = null;
    return job.result.finally(() => dropImageCopies(exec, job.copies, job.opts)).catch(() => {});
  }

  setHtmlPage(request, page, cx) {
    if (!request.isCurrent()) return;
    const state = request.data.previewState;
    this.releasePreviewImages(request);
    state.page = page;
    state.scroll = (state.scroll ?? 0) + 1;
    state.images = null;
    const opts = this.platformOpts();
    const blocks = request.model.pages[page];
    const job = request.images = {
      ...prepareHtmlImages(blocks, { root: this.root, on: this.on, exec, appHome, ...opts }),
      opts,
    };
    cx.spawn(async (cx2) => {
      const images = await job.result.catch(() => new Map());
      if (request.images !== job) return;
      if (!request.isCurrent()) {
        this.releasePreviewImages(request);
        return;
      }
      state.images = images;
      cx2.notify();
    });
    cx.notify();
  }

  ensurePreview(tab, data, format, cx) {
    const load = previewLoaders.get(format);
    if (!load || tab.mdMode === "source" || data.editPending) {
      this.invalidatePreview();
      return;
    }
    const { path } = tab;
    const { rev, revSeq } = data;
    const previous = this.previewRequest;
    if (previous?.data === data && previous.path === path && previous.format === format && previous.rev === rev) return;

    this.invalidatePreview();
    const context = this.context;
    const request = { data, path, format, rev, model: null };
    this.previewRequest = request;
    if (data.previewState?.rev !== rev || data.previewState.path !== path) {
      data.previewState = { rev, path, headers: data.previewState?.headers ?? true };
    }
    const isCurrent = request.isCurrent = () => this.previewRequest === request && this.current(context)
      && this.tabState.active === path && this.tabData.get(path) === data && data.path === path
      && data.rev === rev && data.revSeq === revSeq && !data.editPending;
    cx.spawn(async (cx2) => {
      await Promise.resolve();
      if (!isCurrent()) return;
      const text = data.draft ?? data.savedText ?? "";
      const model = text.length ? load(text, path, data.previewState) : { kind: "empty" };
      if (!isCurrent()) return;
      request.model = model;
      if (model.kind === "html") {
        model.changePage = (page, cx3) => this.setHtmlPage(request, page, cx3);
        this.setHtmlPage(request, data.previewState.page ?? 0, cx2);
      } else cx2.notify();
    });
  }

  setDocumentMode(tab, data, mode, cx) {
    if (mode === "source") this.invalidatePreview();
    if (data.kind === "notebook") {
      tab.notebookMode = mode;
      if (mode !== "preview" && !data.editor) data.editor = this.newFileEditor(tab.path, data.savedText, true);
    } else {
      tab.mdMode = mode;
    }
    this.persistSession();
    cx.notify();
  }

  cycleDocumentMode(tab, data, cx) {
    const narrow = this.panelWidth - (this.treeOpen && this.panelWidth >= NARROW_PANEL_PX ? TREE_W : 0) < NARROW_SPLIT_PX;
    const order = narrow ? ["source", "preview"] : ["source", "split", "preview"];
    const mode = data.kind === "notebook" ? tab.notebookMode : tab.mdMode;
    const shown = narrow && mode === "split" ? "preview" : mode;
    this.setDocumentMode(tab, data, order[(order.indexOf(shown) + 1) % order.length], cx);
  }

  setSvgMode(path, mode, cx) {
    const tab = this.tabState.tabs.find((t) => t.path === path);
    if (!tab) return;
    tab.svgMode = mode;
    this.persistSession();
    cx.notify();
  }

  openExternal(relPath, cx) {
    if (this.on || !this.root) return;
    const fullPath = joinPath(this.root, relPath);
    cx.spawn(async () => {
      const res = await openInDefaultApp(fullPath, { ...this.platformOpts(), exec }).catch((e) => ({ error: String(e) }));
      if (res?.error) notify({ title: "Could not open file", body: res.error, level: "error" });
    });
  }

  revealTarget(relPath, isDir, cx) {
    if (this.on || !this.root) return;
    const fullPath = relPath ? joinPath(this.root, relPath) : this.root;
    cx.spawn(async () => {
      const res = await revealInFileManager(fullPath, { ...this.platformOpts(), isDir, exec }).catch((e) => ({ error: String(e) }));
      if (res?.error) notify({ title: "Could not reveal in file manager", body: res.error, level: "error" });
    });
  }

  openTreeMenu(target, event = null) {
    this.menuTarget = target;
    const local = !this.on;
    const platform = this.platformOpts().platform;
    const hint = (a) => shortcutHint(a, platform);
    const canPaste = local && Boolean(this.clipboard && this.clipboard.root === this.root);
    const hist = this.getHistory();
    const undoTop = hist.undo.at(-1);
    const redoTop = hist.redo.at(-1);
    const undoLabel = undoTop ? `Undo ${historyLabel(undoTop)}` : "Undo";
    const redoLabel = redoTop ? `Redo ${historyLabel(redoTop)}` : "Redo";

    const historyItems = local
      ? [
          [undoLabel, "files-plus.menu-undo", {}, ICON("undo-2"), hint("undo"), true, true, { disabled: !undoTop }],
          [redoLabel, "files-plus.menu-redo", {}, ICON("redo-2"), hint("redo"), false, true, { disabled: !redoTop }],
        ]
      : [];

    let items;
    if (target.isRoot) {
      items = [
        ...(local ? [["New File…", "files-plus.menu-new-file", {}, ICON("file-plus")]] : []),
        ...(local ? [["New Folder…", "files-plus.menu-new-folder", {}, ICON("folder-plus")]] : []),
        ...(local ? [["Reveal in File Manager", "files-plus.menu-reveal", {}, ICON("external-link"), "", true]] : []),
        ...(local ? [["Paste", "files-plus.menu-paste", {}, ICON("clipboard-paste"), hint("paste"), true, true, { disabled: !canPaste }]] : []),
        ...historyItems,
        ["Copy Path", "files-plus.menu-copy-abs", {}, ICON("copy"), hint("copyPath"), true, true],
        ["Collapse All Entries", "files-plus.menu-collapse-all", {}, ICON("collapse-all"), "", true, true],
      ];
    } else if (target.dir) {
      const expanded = this.folders.has(target.path);
      items = [
        ...(local ? [["New File…", "files-plus.menu-new-file", {}, ICON("file-plus")]] : []),
        ...(local ? [["New Folder…", "files-plus.menu-new-folder", {}, ICON("folder-plus")]] : []),
        ...(local ? [["Reveal in File Manager", "files-plus.menu-reveal", {}, ICON("external-link"), "", true]] : []),
        ...(local
          ? [
              ["Cut", "files-plus.menu-cut", {}, ICON("scissors"), hint("cut"), true, true],
              ["Copy", "files-plus.menu-copy", {}, ICON("copy"), hint("copy"), false, true],
              ["Duplicate", "files-plus.menu-duplicate", {}, ICON("copy-plus"), hint("duplicate"), false, true],
              ["Paste", "files-plus.menu-paste", {}, ICON("clipboard-paste"), hint("paste"), false, true, { disabled: !canPaste }],
            ]
          : []),
        ...historyItems,
        ["Copy Path", "files-plus.menu-copy-abs", {}, ICON("copy"), hint("copyPath"), true, true],
        ["Copy Relative Path", "files-plus.menu-copy-rel", {}, ICON("copy"), hint("copyRelPath"), false, true],
        [expanded ? "Collapse Folder" : "Expand Folder", "files-plus.menu-toggle-folder", {}, ICON(expanded ? "chevron-down" : "chevron-right"), "", true, true],
        ["Collapse All Entries", "files-plus.menu-collapse-all", {}, ICON("collapse-all"), "", false, true],
        ...(local
          ? [
              ["Rename…", "files-plus.menu-rename", {}, ICON("pencil"), hint("rename"), true],
              ["Delete (Undoable)", "files-plus.menu-trash", {}, ICON("trash"), hint("trash"), false, true],
              ["Delete Permanently…", "files-plus.menu-delete", {}, ICON("trash-2"), hint("deletePermanent"), false, true, { danger: true }],
            ]
          : []),
      ];
    } else {
      items = [
        ["Open", "files-plus.menu-open", {}, ICON("file"), hint("open"), false, true],
        ...(local ? [["Open in Default App", "files-plus.menu-open-default", {}, ICON("external-link")]] : []),
        ...(local ? [["Reveal in File Manager", "files-plus.menu-reveal", {}, ICON("folder-open")]] : []),
        ...(local ? [["New File…", "files-plus.menu-new-file", {}, ICON("file-plus"), "", true]] : []),
        ...(local ? [["New Folder…", "files-plus.menu-new-folder", {}, ICON("folder-plus")]] : []),
        ...(local
          ? [
              ["Cut", "files-plus.menu-cut", {}, ICON("scissors"), hint("cut"), true, true],
              ["Copy", "files-plus.menu-copy", {}, ICON("copy"), hint("copy"), false, true],
              ["Duplicate", "files-plus.menu-duplicate", {}, ICON("copy-plus"), hint("duplicate"), false, true],
              ["Paste", "files-plus.menu-paste", {}, ICON("clipboard-paste"), hint("paste"), false, true, { disabled: !canPaste }],
            ]
          : []),
        ...historyItems,
        ["Copy Path", "files-plus.menu-copy-abs", {}, ICON("copy"), hint("copyPath"), true, true],
        ["Copy Relative Path", "files-plus.menu-copy-rel", {}, ICON("copy"), hint("copyRelPath"), false, true],
        ["Collapse All Entries", "files-plus.menu-collapse-all", {}, ICON("collapse-all"), "", true, true],
        ...(local
          ? [
              ["Rename…", "files-plus.menu-rename", {}, ICON("pencil"), hint("rename"), true],
              ["Delete (Undoable)", "files-plus.menu-trash", {}, ICON("trash"), hint("trash"), false, true],
              ["Delete Permanently…", "files-plus.menu-delete", {}, ICON("trash-2"), hint("deletePermanent"), false, true, { danger: true }],
            ]
          : []),
      ];
    }
    const splits = items.filter((it) => it[5]).length;
    const contentHeight = 20 + items.length * 26 + splits * 7;
    const winH = windowSize().height;
    const maxH = Number.isFinite(winH) ? Math.max(200, Math.floor(winH - 24)) : contentHeight;
    const height = Math.min(contentHeight, maxH);
    const width = 260;
    let at;
    const vp = globalThis.window?.viewport_size?.();
    if (vp && event?.position) {
      const z = zoom();
      const pad = 8;
      const x = Math.max(pad, Math.min(event.position.x, vp.width - width * z - pad));
      const y = Math.max(pad, Math.min(event.position.y, vp.height - height * z - pad));
      at = { x: Math.round(x), y: Math.round(y) };
    }
    openOverlay({ mod: "row-menu", kind: "popup", width, height, ...(at ? { at } : {}), props: { items, compact: true, height } });
  }

  startInlineEdit(mode, target, cx) {
    if (this.on) return;
    if (this.panelWidth < NARROW_PANEL_PX) this.narrowView = "tree";
    else this.treeOpen = true;
    const dir = mode === "rename" ? parentDir(target?.path ?? "") : (target?.dir ? target.path : parentDir(target?.path ?? ""));
    if (dir && !this.folders.has(dir)) this.toggleFolder(dir, cx);
    this.inlineEdit = {
      mode,
      dir,
      targetPath: target?.path ?? "",
      isDir: Boolean(target?.dir),
      error: null,
    };
    this.inlineBox.set_value(mode === "rename" ? baseName(target?.path ?? "") : "");
    cx.timer.after(16, () => this.inlineBox.focus());
    cx.notify();
  }

  cancelInlineEdit(cx) {
    this.inlineEdit = null;
    this.inlineBox.blur();
    cx.notify();
  }

  submitInlineEdit(cx) {
    const ed = this.inlineEdit;
    if (!ed || !this.root) return;
    const raw = this.inlineBox.value();
    cx.spawn(async (cx2) => {
      let res;
      if (ed.mode === "new-file") {
        const rel = ed.dir ? `${ed.dir}/${raw.trim()}` : raw.trim();
        res = await createFile(this.root, rel, { ...this.platformOpts(), exec, writeTextFile });
        if (!res.error) {
          this.inlineEdit = null;
          this.inlineBox.blur();
          this.recordHistory({ kind: "create-file", path: res.path }, cx2);
          await this.loadFolder(parentDir(res.path), this.context);
          this.openFileTab(res.path, cx2, { preview: false });
        }
      } else if (ed.mode === "new-folder") {
        const rel = ed.dir ? `${ed.dir}/${raw.trim()}` : raw.trim();
        res = await createFolder(this.root, rel, { ...this.platformOpts(), exec });
        if (!res.error) {
          this.inlineEdit = null;
          this.inlineBox.blur();
          this.folders.add(res.path);
          this.recordHistory({ kind: "create-folder", path: res.path }, cx2);
          await this.loadFolder(parentDir(res.path), this.context);
          await this.loadFolder(res.path, this.context);
          this.persistSession();
        }
      } else if (ed.mode === "rename") {
        res = await renameEntry(this.root, ed.targetPath, raw, { ...this.platformOpts(), exec });
        if (!res.error) {
          this.inlineEdit = null;
          this.inlineBox.blur();
          const oldPath = ed.targetPath, newPath = res.path;
          if (oldPath !== newPath) {
            this.remapPaths(oldPath, newPath, ed.isDir);
            this.recordHistory({ kind: "rename", oldPath, newPath, isDir: ed.isDir }, cx2);
          }
          await this.loadFolder(parentDir(newPath), this.context);
        }
      }
      if (res?.error && this.inlineEdit === ed) {
        ed.error = res.error;
      }
      cx2.notify();
    });
  }

  askDelete(target) {
    if (this.on || !this.root || !target?.path) return;
    this.pendingDelete = target;
    openOverlay({
      mod: "confirm-safe",
      kind: "dialog",
      width: 440,
      height: 220,
      props: {
        title: target.dir ? "Delete folder?" : "Delete file?",
        detail: target.dir ? "This will permanently delete the folder and all files inside it." : "This will permanently delete the file from disk.",
        name: baseName(target.path),
        path: joinPath(this.root, target.path),
        action: "Delete",
        danger: true,
        command: { name: "files-plus.confirm-delete", args: {} },
      },
    });
  }

  performDelete(cx) {
    const target = this.pendingDelete;
    this.pendingDelete = null;
    if (!target || !this.root) return;
    cx.spawn(async (cx2) => {
      const res = await deleteEntry(this.root, target.path, { ...this.platformOpts(), exec });
      if (res?.error) {
        notify({ title: "Delete failed", body: res.error, level: "error" });
        return;
      }
      const { state, removed } = dropDeletedTabs(this.tabState, target.path, target.dir);
      for (const r of removed) this.releaseTabData(r.path, cx2);
      this.tabState = state;
      if (target.dir) {
        for (const f of [...this.folders]) {
          if (isDescendantOrSame(target.path, f)) {
            this.folders.delete(f);
            this.entries.delete(f);
          }
        }
      }
      if (this.clipboard?.root === this.root && isDescendantOrSame(target.path, this.clipboard.path)) {
        this.clipboard = null;
      }
      this.persistSession();
      await this.loadFolder(parentDir(target.path), this.context);
      cx2.notify();
    });
  }

  cutEntry(target, cx) {
    if (this.on || !this.root || !target?.path || target.isRoot) return;
    this.clipboard = { mode: "cut", root: this.root, path: target.path, isDir: Boolean(target.dir) };
    cx.notify();
  }

  copyEntryToClipboard(target, cx) {
    if (this.on || !this.root || !target?.path || target.isRoot) return;
    this.clipboard = { mode: "copy", root: this.root, path: target.path, isDir: Boolean(target.dir) };
    cx.notify();
  }

  pasteInto(target, cx) {
    const clip = this.clipboard;
    if (this.on || !this.root || !clip || clip.root !== this.root || this.mutating) return;
    const destDir = !target || target.isRoot ? "" : (target.dir ? target.path : parentDir(target.path));
    const context = this.context;
    this.mutating = true;
    cx.spawn(async (cx2) => {
      try {
        if (clip.isDir && isDescendantOrSame(clip.path, destDir)) {
          notify({
            title: "Paste failed",
            body: clip.mode === "cut" ? "Cannot move a folder into itself" : "Cannot copy a folder into itself",
            level: "error",
          });
          return;
        }
        const siblings = await this.listSiblingNames(destDir).catch(() => new Set());
        const srcName = baseName(clip.path);
        if (clip.mode === "cut") {
          const newPath = destDir ? `${destDir}/${srcName}` : srcName;
          if (newPath === clip.path) {
            this.clipboard = null;
            return;
          }
          if (siblings.has(srcName)) {
            notify({ title: "Paste failed", body: `"${srcName}" already exists in destination`, level: "error" });
            return;
          }
          const srcParent = parentDir(clip.path);
          const res = await moveEntry(this.root, clip.path, newPath, { ...this.platformOpts(), exec });
          if (res?.error) {
            notify({ title: "Paste failed", body: res.error, level: "error" });
            return;
          }
          this.clipboard = null;
          this.remapPaths(clip.path, newPath, clip.isDir);
          if (destDir) this.folders.add(destDir);
          this.selectedPath = newPath;
          this.recordHistory({ kind: "move", oldPath: clip.path, newPath, isDir: clip.isDir }, cx2);
          await this.refreshDirs([srcParent, destDir], context);
        } else {
          const nextName = nextCopyName(srcName, siblings, clip.isDir, { allowOriginal: true });
          const newPath = destDir ? `${destDir}/${nextName}` : nextName;
          const res = await copyEntry(this.root, clip.path, newPath, { ...this.platformOpts(), exec });
          if (res?.error) {
            notify({ title: "Paste failed", body: res.error, level: "error" });
            return;
          }
          if (destDir) this.folders.add(destDir);
          this.selectedPath = newPath;
          this.recordHistory({ kind: "copy", srcPath: clip.path, dstPath: newPath, isDir: clip.isDir, label: "Copy" }, cx2);
          await this.refreshDirs([destDir], context);
        }
      } finally {
        this.mutating = false;
        cx2.notify();
      }
    });
  }

  duplicateEntry(target, cx) {
    if (this.on || !this.root || !target?.path || target.isRoot || this.mutating) return;
    const destDir = parentDir(target.path);
    const context = this.context;
    this.mutating = true;
    cx.spawn(async (cx2) => {
      try {
        const siblings = await this.listSiblingNames(destDir).catch(() => new Set());
        const nextName = nextCopyName(baseName(target.path), siblings, Boolean(target.dir), { allowOriginal: false });
        const newPath = destDir ? `${destDir}/${nextName}` : nextName;
        const res = await copyEntry(this.root, target.path, newPath, { ...this.platformOpts(), exec });
        if (res?.error) {
          notify({ title: "Duplicate failed", body: res.error, level: "error" });
          return;
        }
        this.selectedPath = newPath;
        this.recordHistory({ kind: "copy", srcPath: target.path, dstPath: newPath, isDir: Boolean(target.dir), label: "Duplicate" }, cx2);
        await this.refreshDirs([destDir], context);
      } finally {
        this.mutating = false;
        cx2.notify();
      }
    });
  }

  trashEntry(target, cx) {
    if (this.on || !this.root || !target?.path || target.isRoot || this.mutating) return;
    const context = this.context;
    const stashId = `${Date.now()}-${++this.stashSeq}`;
    const closedTabs = this.snapshotAffectedTabs(target.path, Boolean(target.dir));
    this.mutating = true;
    cx.spawn(async (cx2) => {
      try {
        const res = await stashEntry(this.root, target.path, stashId, { ...this.platformOpts(), exec, appHome });
        if (res?.error) {
          notify({ title: "Trash failed", body: res.error, level: "error" });
          return;
        }
        this.trashStashes.add(res.stashPath);
        const { state, removed } = dropDeletedTabs(this.tabState, target.path, Boolean(target.dir));
        for (const r of removed) this.releaseTabData(r.path, cx2);
        this.tabState = state;
        if (target.dir) {
          for (const f of [...this.folders]) {
            if (isDescendantOrSame(target.path, f)) {
              this.folders.delete(f);
              this.entries.delete(f);
            }
          }
        }
        if (this.clipboard?.root === this.root && isDescendantOrSame(target.path, this.clipboard.path)) {
          this.clipboard = null;
        }
        this.persistSession();
        this.recordHistory(
          { kind: "trash", origPath: target.path, isDir: Boolean(target.dir), stashPath: res.stashPath, closedTabs },
          cx2
        );
        notify({ title: `Deleted ${baseName(target.path)}`, body: "Moved to session undo · Ctrl+Z to restore", level: "info" });
        await this.refreshDirs([parentDir(target.path)], context);
      } finally {
        this.mutating = false;
        cx2.notify();
      }
    });
  }

  undo(cx) {
    if (this.on || !this.root || this.mutating) return;
    const hist = this.getHistory();
    const entry = hist.undo.at(-1);
    if (!entry) return;
    const context = this.context;
    const opts = { ...this.platformOpts(), exec };
    this.mutating = true;
    cx.spawn(async (cx2) => {
      try {
        let res;
        if (entry.kind === "create-file" || entry.kind === "create-folder") {
          const isDir = entry.kind === "create-folder";
          res = await deleteEntry(this.root, entry.path, opts);
          if (res?.error) { notify({ title: "Undo failed", body: res.error, level: "error" }); return; }
          const { state, removed } = dropDeletedTabs(this.tabState, entry.path, isDir);
          for (const r of removed) this.releaseTabData(r.path, cx2);
          this.tabState = state;
          if (isDir) {
            for (const f of [...this.folders]) {
              if (isDescendantOrSame(entry.path, f)) { this.folders.delete(f); this.entries.delete(f); }
            }
          }
          this.persistSession();
          hist.undo.pop();
          hist.redo.push(entry);
          await this.refreshDirs([parentDir(entry.path)], context);
        } else if (entry.kind === "rename" || entry.kind === "move") {
          res = await moveEntry(this.root, entry.newPath, entry.oldPath, opts);
          if (res?.error) { notify({ title: "Undo failed", body: res.error, level: "error" }); return; }
          this.remapPaths(entry.newPath, entry.oldPath, entry.isDir);
          hist.undo.pop();
          hist.redo.push(entry);
          await this.refreshDirs([parentDir(entry.newPath), parentDir(entry.oldPath)], context);
        } else if (entry.kind === "copy") {
          res = await deleteEntry(this.root, entry.dstPath, opts);
          if (res?.error) { notify({ title: "Undo failed", body: res.error, level: "error" }); return; }
          const { state, removed } = dropDeletedTabs(this.tabState, entry.dstPath, entry.isDir);
          for (const r of removed) this.releaseTabData(r.path, cx2);
          this.tabState = state;
          if (entry.isDir) {
            for (const f of [...this.folders]) {
              if (isDescendantOrSame(entry.dstPath, f)) { this.folders.delete(f); this.entries.delete(f); }
            }
          }
          this.persistSession();
          hist.undo.pop();
          hist.redo.push(entry);
          await this.refreshDirs([parentDir(entry.dstPath)], context);
        } else if (entry.kind === "trash") {
          res = await restoreStash(entry.stashPath, this.root, entry.origPath, opts);
          if (res?.error) { notify({ title: "Undo failed", body: res.error, level: "error" }); return; }
          this.trashStashes.delete(entry.stashPath);
          entry.stashPath = null;
          hist.undo.pop();
          hist.redo.push(entry);
          this.selectedPath = entry.origPath;
          this.restoreClosedTabs(entry.closedTabs, cx2);
          await this.refreshDirs([parentDir(entry.origPath)], context);
        }
      } finally {
        this.mutating = false;
        cx2.notify();
      }
    });
  }

  redo(cx) {
    if (this.on || !this.root || this.mutating) return;
    const hist = this.getHistory();
    const entry = hist.redo.at(-1);
    if (!entry) return;
    const context = this.context;
    const opts = { ...this.platformOpts(), exec };
    this.mutating = true;
    cx.spawn(async (cx2) => {
      try {
        let res;
        if (entry.kind === "create-file") {
          res = await createFile(this.root, entry.path, { ...opts, writeTextFile });
          if (res?.error) { notify({ title: "Redo failed", body: res.error, level: "error" }); return; }
          hist.redo.pop();
          hist.undo.push(entry);
          this.selectedPath = entry.path;
          await this.refreshDirs([parentDir(entry.path)], context);
        } else if (entry.kind === "create-folder") {
          res = await createFolder(this.root, entry.path, opts);
          if (res?.error) { notify({ title: "Redo failed", body: res.error, level: "error" }); return; }
          this.folders.add(entry.path);
          this.persistSession();
          hist.redo.pop();
          hist.undo.push(entry);
          this.selectedPath = entry.path;
          await this.refreshDirs([parentDir(entry.path), entry.path], context);
        } else if (entry.kind === "rename" || entry.kind === "move") {
          res = await moveEntry(this.root, entry.oldPath, entry.newPath, opts);
          if (res?.error) { notify({ title: "Redo failed", body: res.error, level: "error" }); return; }
          this.remapPaths(entry.oldPath, entry.newPath, entry.isDir);
          hist.redo.pop();
          hist.undo.push(entry);
          await this.refreshDirs([parentDir(entry.oldPath), parentDir(entry.newPath)], context);
        } else if (entry.kind === "copy") {
          res = await copyEntry(this.root, entry.srcPath, entry.dstPath, opts);
          if (res?.error) { notify({ title: "Redo failed", body: res.error, level: "error" }); return; }
          hist.redo.pop();
          hist.undo.push(entry);
          this.selectedPath = entry.dstPath;
          await this.refreshDirs([parentDir(entry.dstPath)], context);
        } else if (entry.kind === "trash") {
          const stashId = `${Date.now()}-${++this.stashSeq}`;
          const closedTabs = this.snapshotAffectedTabs(entry.origPath, entry.isDir);
          res = await stashEntry(this.root, entry.origPath, stashId, { ...opts, appHome });
          if (res?.error) { notify({ title: "Redo failed", body: res.error, level: "error" }); return; }
          entry.stashPath = res.stashPath;
          entry.closedTabs = closedTabs;
          this.trashStashes.add(res.stashPath);
          const { state, removed } = dropDeletedTabs(this.tabState, entry.origPath, entry.isDir);
          for (const r of removed) this.releaseTabData(r.path, cx2);
          this.tabState = state;
          if (entry.isDir) {
            for (const f of [...this.folders]) {
              if (isDescendantOrSame(entry.origPath, f)) { this.folders.delete(f); this.entries.delete(f); }
            }
          }
          this.persistSession();
          hist.redo.pop();
          hist.undo.push(entry);
          await this.refreshDirs([parentDir(entry.origPath)], context);
        }
      } finally {
        this.mutating = false;
        cx2.notify();
      }
    });
  }

  handleCommand(cmd, cx) {
    if (cmd === "focus") {
      this.kb.command(cmd);
      return;
    }
    const target = this.menuTarget;
    if (cmd === "menu-open" && target && !target.dir) this.openFileTab(target.path, cx, { preview: false });
    else if (cmd === "menu-open-default" && target) this.openExternal(target.path, cx);
    else if (cmd === "menu-reveal" && target) this.revealTarget(target.isRoot ? "" : target.path, Boolean(target.dir), cx);
    else if (cmd === "menu-copy-rel" && target && !target.isRoot) cx.write_to_clipboard(target.path);
    else if (cmd === "menu-copy-abs" && target && this.root) cx.write_to_clipboard(target.isRoot ? this.root : joinPath(this.root, target.path));
    else if (cmd === "menu-new-file") this.startInlineEdit("new-file", target, cx);
    else if (cmd === "menu-new-folder") this.startInlineEdit("new-folder", target, cx);
    else if (cmd === "menu-cut" && target) this.cutEntry(target, cx);
    else if (cmd === "menu-copy" && target) this.copyEntryToClipboard(target, cx);
    else if (cmd === "menu-duplicate" && target) this.duplicateEntry(target, cx);
    else if (cmd === "menu-paste") this.pasteInto(target, cx);
    else if (cmd === "menu-undo") this.undo(cx);
    else if (cmd === "menu-redo") this.redo(cx);
    else if (cmd === "menu-toggle-folder" && target?.dir && !target.isRoot) this.toggleFolder(target.path, cx);
    else if (cmd === "menu-collapse-all") this.collapseAll(cx);
    else if (cmd === "menu-rename" && target && !target.isRoot) this.startInlineEdit("rename", target, cx);
    else if (cmd === "menu-trash" && target && !target.isRoot) this.trashEntry(target, cx);
    else if (cmd === "menu-delete" && target && !target.isRoot) this.askDelete(target);
    else if (cmd === "confirm-delete") this.performDelete(cx);
    else if (cmd === "confirm-save-close" && this.pendingClose) {
      const p = this.pendingClose;
      this.pendingClose = null;
      cx.spawn((cx2) => this.saveTab(p, cx2, { closeAfter: true }));
    } else if (cmd === "confirm-discard-close" && this.pendingClose) {
      const p = this.pendingClose;
      this.pendingClose = null;
      this.forceCloseTab(p, cx);
    }
  }

  handleKey(e, cx) {
    const k = e.keystroke;
    if (this.inlineEdit) {
      if (k === "escape") { this.cancelInlineEdit(cx); cx.stop_propagation(); }
      return;
    }
    if (k === "cmd-s" || k === "ctrl-s") {
      if (this.tabState.active) {
        cx.spawn((cx2) => this.saveTab(this.tabState.active, cx2));
        cx.stop_propagation();
      }
      return;
    }
    if (k === "cmd-w" || k === "ctrl-w") {
      if (this.tabState.active) {
        this.requestCloseTab(this.tabState.active, cx);
        cx.stop_propagation();
      }
      return;
    }
    if (k === "cmd-shift-v" || k === "ctrl-shift-v") {
      const active = this.tabState.tabs.find((t) => t.path === this.tabState.active);
      const data = active && this.tabData.get(active.path);
      if (documentFormat(active, data)) {
        this.cycleDocumentMode(active, data, cx);
        cx.stop_propagation();
      }
      return;
    }
    if (k === "cmd-=" || k === "ctrl-=" || k === "cmd-+" || k === "ctrl-+" || k === "cmd-shift-=" || k === "ctrl-shift-=") {
      const active = this.tabState.tabs.find((t) => t.path === this.tabState.active);
      if (this.canScaleFont(active, active ? this.tabData.get(active.path) : null)) {
        this.setFontScale(this.fontScale + 10, cx);
        cx.stop_propagation();
      }
      return;
    }
    if (k === "cmd--" || k === "ctrl--") {
      const active = this.tabState.tabs.find((t) => t.path === this.tabState.active);
      if (this.canScaleFont(active, active ? this.tabData.get(active.path) : null)) {
        this.setFontScale(this.fontScale - 10, cx);
        cx.stop_propagation();
      }
      return;
    }
    if (k === "cmd-0" || k === "ctrl-0") {
      const active = this.tabState.tabs.find((t) => t.path === this.tabState.active);
      if (this.canScaleFont(active, active ? this.tabData.get(active.path) : null)) {
        this.setFontScale(100, cx);
        cx.stop_propagation();
      }
      return;
    }
    if (k === "escape") {
      if (this.filterOpen) {
        this.filterOpen = false;
        this.filterQuery = "";
        this.filterBox.set_value("");
        this.filterBox.blur();
      } else if (this.clipboard?.mode === "cut") {
        this.clipboard = null;
      } else if (this.panelWidth < NARROW_PANEL_PX && this.narrowView === "editor") {
        this.narrowView = "tree";
      } else {
        run("tabs-plus.back");
      }
      cx.notify();
      cx.stop_propagation();
      return;
    }

    if (!this.focusHandle.is_focused()) return;
    const tk = normalizeTreeKey(e);
    const rows = flattenTree(this.entries, this.folders, this.marks, this.root, this.filterQuery, TOTAL);

    if (tk.primary && !tk.alt && !tk.shift && tk.key === "z") {
      if (!this.on) this.undo(cx);
      cx.stop_propagation();
      return;
    }
    if ((tk.primary && tk.shift && !tk.alt && tk.key === "z") || (tk.primary && !tk.shift && !tk.alt && tk.key === "y")) {
      if (!this.on) this.redo(cx);
      cx.stop_propagation();
      return;
    }
    if (tk.primary && !tk.alt && !tk.shift && tk.key === "v") {
      if (!this.on) {
        const target = rows.find((r) => r.path === this.selectedPath) ?? { path: "", dir: true, isRoot: true };
        this.pasteInto(target, cx);
      }
      cx.stop_propagation();
      return;
    }

    if (!rows.length) return;
    const idx = rows.findIndex((r) => r.path === this.selectedPath);
    const selectedRow = idx >= 0 ? rows[idx] : null;
    if (selectedRow) {
      if (tk.primary && tk.alt && !tk.shift && tk.key === "c") {
        if (this.root) cx.write_to_clipboard(joinPath(this.root, selectedRow.path));
        cx.stop_propagation();
        return;
      }
      if (tk.primary && tk.alt && tk.shift && tk.key === "c") {
        cx.write_to_clipboard(selectedRow.path);
        cx.stop_propagation();
        return;
      }
      if (tk.primary && !tk.alt && !tk.shift && tk.key === "c") {
        if (!this.on) this.copyEntryToClipboard(selectedRow, cx);
        cx.stop_propagation();
        return;
      }
      if (tk.primary && !tk.alt && !tk.shift && tk.key === "x") {
        if (!this.on) this.cutEntry(selectedRow, cx);
        cx.stop_propagation();
        return;
      }
      if (tk.primary && !tk.alt && !tk.shift && tk.key === "d") {
        if (!this.on) this.duplicateEntry(selectedRow, cx);
        cx.stop_propagation();
        return;
      }
      if (!tk.primary && !tk.alt && !tk.shift && tk.key === "f2") {
        if (!this.on) this.startInlineEdit("rename", selectedRow, cx);
        cx.stop_propagation();
        return;
      }
      if ((!tk.primary && !tk.alt && tk.shift && tk.key === "delete") || (tk.primary && tk.shift && !tk.alt && tk.key === "backspace")) {
        if (!this.on) this.askDelete(selectedRow);
        cx.stop_propagation();
        return;
      }
      if ((!tk.primary && !tk.alt && !tk.shift && tk.key === "delete") || (tk.primary && !tk.shift && !tk.alt && tk.key === "backspace")) {
        if (!this.on) this.trashEntry(selectedRow, cx);
        cx.stop_propagation();
        return;
      }
    }
    if (k === "down") {
      const nextIdx = Math.min(rows.length - 1, idx + 1);
      const next = rows[nextIdx];
      if (next) { this.selectedPath = next.path; this.treeScroll.scroll_to_item(nextIdx); }
      cx.notify();
      cx.stop_propagation();
    } else if (k === "up") {
      const prevIdx = Math.max(0, idx <= 0 ? 0 : idx - 1);
      const prev = rows[prevIdx];
      if (prev) { this.selectedPath = prev.path; this.treeScroll.scroll_to_item(prevIdx); }
      cx.notify();
      cx.stop_propagation();
    } else if (k === "enter" && idx >= 0) {
      const row = rows[idx];
      if (row.dir) this.toggleFolder(row.path, cx);
      else {
        const alreadyPreview = this.tabState.tabs.some((t) => t.path === row.path && t.preview);
        this.openFileTab(row.path, cx, { preview: !alreadyPreview });
      }
      cx.stop_propagation();
    } else if (k === "right" && idx >= 0) {
      const row = rows[idx];
      if (row.dir && !row.open) this.toggleFolder(row.path, cx);
      cx.stop_propagation();
    } else if (k === "left" && idx >= 0) {
      const row = rows[idx];
      if (row.dir && row.open) this.toggleFolder(row.path, cx);
      else {
        const parent = parentDir(row.path);
        if (parent) this.selectedPath = parent;
        cx.notify();
      }
      cx.stop_propagation();
    }
  }

  isFolderPath(p) {
    if (!p) return false;
    const list = this.entries.get(parentDir(p)) ?? [];
    const name = baseName(p);
    return list.some((e) => e.name === name && e.dir);
  }

  iconBtn(t, id, name, tip, active, onClick) {
    return h_flex()
      .id(id)
      .flex_none()
      .size(24)
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .text_color(active ? t.foreground : t.dim)
      .when(active, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .role("button")
      .accessibility_label(tip)
      .tooltip(tip)
      .on_mouse_down("left", stop)
      .on_click(onClick)
      .child(svg(ICON(name)).size(14));
  }

  renderHeader(t, narrow) {
    const rootName = this.root?.split(/[\\/]/).filter(Boolean).pop() ?? "";
    const showBack = narrow && this.narrowView === "editor";
    return h_flex()
      .id("files-header")
      .h(42)
      .flex_none()
      .px(12)
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .when(showBack, (el) =>
        el.child(
          h_flex()
            .id("files-back")
            .h(24)
            .px(6)
            .items_center()
            .justify_center()
            .rounded(6)
            .cursor_pointer()
            .text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .role("button")
            .accessibility_label("Back to file tree")
            .tooltip("Back to file tree")
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => {
              this.narrowView = "tree";
              cx.notify();
            })
            .child("←")
        )
      )
      .when(!narrow, (el) =>
        el.child(
          this.iconBtn(t, "files-toggle-tree", "panel-left", this.treeOpen ? "Hide file tree" : "Show file tree", this.treeOpen, (_e, cx) => {
            this.treeOpen = !this.treeOpen;
            cx.notify();
          })
        )
      )
      .child(div().font_semibold().child("Files"))
      .when(Boolean(rootName), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(rootName)))
      .when(!rootName, (el) => el.child(div().flex_1()))
      .when(Boolean(this.on), (el) =>
        el.child(div().px(6).py(2).rounded(4).bg(t.raised).text_size(10).text_color(t.dim).child("Read-only"))
      )
      .child(
        this.iconBtn(t, "files-filter-btn", "search", "Filter files", this.filterOpen, (_e, cx) => {
          this.filterOpen = !this.filterOpen;
          if (this.filterOpen) {
            if (this.panelWidth < NARROW_PANEL_PX) this.narrowView = "tree";
            else this.treeOpen = true;
            cx.timer.after(16, () => this.filterBox.focus());
          } else {
            this.filterQuery = "";
            this.filterBox.set_value("");
            this.filterBox.blur();
          }
          cx.notify();
        })
      )
      .when(!this.on, (el) =>
        el
          .child(this.iconBtn(t, "files-new-file", "file-plus", "New File", false, (_e, cx) => this.startInlineEdit("new-file", { path: this.selectedPath ?? "", dir: this.isFolderPath(this.selectedPath) }, cx)))
          .child(this.iconBtn(t, "files-new-folder", "folder-plus", "New Folder", false, (_e, cx) => this.startInlineEdit("new-folder", { path: this.selectedPath ?? "", dir: this.isFolderPath(this.selectedPath) }, cx)))
      )
      .child(this.iconBtn(t, "files-collapse-all", "collapse-all", "Collapse all folders", false, (_e, cx) => this.collapseAll(cx)))
      .child(this.iconBtn(t, "files-refresh", "refresh", "Refresh files", this.loading, (_e, cx) => this.refresh(cx)));
  }

  renderTree(t, narrow) {
    const rows = flattenTree(this.entries, this.folders, this.marks, this.root, this.filterQuery, TOTAL);
    const ed = this.inlineEdit;
    const inlineLabel = ed?.mode === "new-file" ? "New file" : ed?.mode === "new-folder" ? "New folder" : "Rename";

    return v_flex()
      .id("files-tree-pane")
      .when(!narrow, (el) => el.w(TREE_W).flex_none().border_r(1).border_color(t.border))
      .when(narrow, (el) => el.flex_1().min_w(0))
      .min_h(0)
      .bg(t.surface)
      .when(this.filterOpen, (el) =>
        el.child(
          h_flex()
            .h(34)
            .flex_none()
            .px(10)
            .gap(6)
            .items_center()
            .border_b(1)
            .border_color(t.border)
            .child(svg(ICON("search")).size(13).flex_none().text_color(t.dim))
            .child(Input.new(this.filterBox).flex_1().h_full().text_size(12).text_color(t.foreground))
            .when(Boolean(this.filterQuery), (x) => x.child(div().flex_none().text_size(11).text_color(t.dim).child(String(rows.length)))
              .child(div().id("files-filter-clear").role("button").accessibility_label("Clear filter").flex_none().px(4).py(2).rounded(4).text_size(11).text_color(t.dim)
                .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Clear filter")
                .on_mouse_down("left", stop)
                .on_click((_e, cx2) => { this.filterBox.set_value(""); this.filterQuery = ""; cx2.notify(); }).child("✕")))
        )
      )
      .when(Boolean(ed), (el) =>
        el.child(
          v_flex()
            .id("files-inline-edit")
            .p(8)
            .gap(4)
            .border_b(1)
            .border_color(t.border)
            .bg(t.background)
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .text_size(11)
                .text_color(t.dim)
                .child(div().font_medium().child(inlineLabel))
                .when(Boolean(ed?.dir), (x) => x.child(div().flex_1().min_w(0).truncate().child(`in ${ed.dir}`)))
            )
            .child(
              h_flex()
                .h(26)
                .px(8)
                .rounded(5)
                .border_1()
                .border_color(ed?.error ? t.blocked : t.input)
                .bg(t.surface)
                .items_center()
                .child(Input.new(this.inlineBox).flex_1().h_full().text_size(12).text_color(t.foreground))
            )
            .when(Boolean(ed?.error), (x) => x.child(div().text_size(11).text_color(t.blocked).child(ed.error)))
        )
      )
      .child(
        v_flex()
          .id("files-tree")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .track_scroll(this.treeScroll)
          .p(6)
          .on_mouse_down("right", (e, cx) => {
            cx.stop_propagation();
            this.openTreeMenu({ path: "", dir: true, isRoot: true }, e);
            cx.notify();
          })
          .children(
            rows.map((row) => {
              const keySel = row.path === this.selectedPath, activeTab = row.path === this.tabState.active;
              const sel = keySel || activeTab;
              const parentDir = this.filterQuery?.trim() && row.path.includes("/") ? row.path.slice(0, row.path.lastIndexOf("/")) : "";
              const isCut = this.clipboard?.mode === "cut" && this.clipboard.root === this.root && isDescendantOrSame(this.clipboard.path, row.path);
              return h_flex()
                .id(`file-${row.path}`)
                .h(28)
                .flex_none()
                .pl(8 + row.depth * 14)
                .pr(8)
                .gap(6)
                .items_center()
                .rounded(6)
                .cursor_pointer()
                .when(isCut, (el) => el.opacity(0.5))
                .when(sel, (el) => el.bg(t.selected))
                .when(keySel, (el) => el.border_l_2().border_color(t.accent))
                .when(!sel, (el) => el.hover((s) => s.bg(t.hover)))
                .on_mouse_down("right", (e, cx) => {
                  cx.stop_propagation();
                  this.selectedPath = row.path;
                  this.openTreeMenu(row, e);
                  cx.notify();
                })
                .on_click((e, cx) => {
                  this.focusHandle.focus();
                  if (row.dir) this.toggleFolder(row.path, cx);
                  else this.openFileTab(row.path, cx, { preview: e.click_count < 2 });
                })
                .child(
                  row.dir
                    ? svg(ICON(row.open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim)
                    : div().w(12).flex_none()
                )
                .child(svg(ICON(row.dir ? (row.open ? "folder-open" : "folder") : "file")).size(14).flex_none().text_color(t.muted))
                .child(h_flex().flex_1().min_w(0).gap(6).items_baseline()
                  .child(div().min_w(0).truncate().text_size(12.5).child(row.name))
                  .when(Boolean(parentDir), (el) => el.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(parentDir))))
                .when(Boolean(row.mark), (el) =>
                  el.child(
                    div()
                      .text_size(11)
                      .text_color(row.mark === "A" ? t.ansi2 : row.mark === "D" || row.mark === "U" ? t.ansi1 : t.working)
                      .child(row.mark)
                  )
                );
            })
          )
          .when(Boolean(this.error) || !rows.length, (el) =>
            el.child(
              div()
                .p(10)
                .text_size(12)
                .text_color(t.dim)
                .child(this.error || (this.loading ? "Loading files…" : this.filterQuery ? "No matching files" : this.root ? "No files" : "No folder"))
            )
          )
          .when(this.limited, (el) =>
            el.child(div().p(8).text_size(11).text_color(t.dim).child("Limited to 500 entries per folder and 5,000 total"))
          )
      );
  }

  renderTabs(t) {
    return h_flex()
      .id("files-tab-bar")
      .h(34)
      .flex_none()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .overflow_x_scrollbar()
      .track_scroll(this.tabScroll)
      .children(
        this.tabState.tabs.map((tab) => {
          const on = tab.path === this.tabState.active;
          const label = baseName(tab.path);
          return h_flex()
            .id(`tab-${tab.path}`)
            .h_full()
            .flex_none()
            .px(10)
            .gap(6)
            .items_center()
            .border_r(1)
            .border_color(t.border)
            .cursor_pointer()
            .tooltip(tab.path)
            .when(on, (el) => el.bg(t.raised).text_color(t.foreground).border_b(2).border_color(t.accent))
            .when(!on, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
            .on_mouse_down("middle", (e, cx) => {
              cx.stop_propagation();
              this.requestCloseTab(tab.path, cx);
            })
            .on_click((e, cx) => {
              if (e.click_count >= 2 && tab.preview) {
                this.pinActiveOrTab(tab.path, cx);
              } else {
                if (this.tabState.active !== tab.path) this.invalidatePreview();
                this.tabState.active = tab.path;
                this.selectedPath = tab.path;
                this.persistSession();
                if (!this.tabData.has(tab.path)) this.loadTab(tab.path, cx);
                cx.notify();
              }
            })
            .child(
              div()
                .max_w(160)
                .truncate()
                .text_size(12)
                .when(tab.preview, (el) => el.italic())
                .child(label)
            )
            .when(Boolean(tab.dirty), (el) => el.child(div().size(6).rounded(3).bg(t.working)))
            .child(
              h_flex()
                .id(`tab-close-${tab.path}`)
                .size(16)
                .items_center()
                .justify_center()
                .rounded(4)
                .text_color(t.dim)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .role("button")
                .accessibility_label("Close tab")
                .tooltip("Close tab")
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.requestCloseTab(tab.path, cx);
                })
                .child(svg(ICON("x")).size(11))
            );
        })
      );
  }

  renderToolbar(t, tab, data, viewerWidth) {
    const modKey = this.platformOpts().platform === "macos" ? "Cmd" : "Ctrl";
    const segBtn = (id, label, iconName, active, tip, onClick) =>
      h_flex()
        .id(id)
        .h(22)
        .px(7)
        .gap(4)
        .items_center()
        .rounded(4)
        .text_size(11)
        .cursor_pointer()
        .role("button")
        .accessibility_label(tip)
        .tooltip(tip)
        .on_mouse_down("left", stop)
        .when(active, (el) => el.bg(t.background).text_color(t.foreground).font_medium())
        .when(!active, (el) => el.text_color(t.muted).hover((s) => s.bg(t.selected).text_color(t.foreground)))
        .on_click(onClick)
        .child(svg(ICON(iconName)).size(12))
        .child(label);

    const sizeBtn = (id, label, tip, percent, { enabled = true, active = false, minW = 24 } = {}) => {
      return h_flex()
        .id(id)
        .h(22)
        .min_w(minW)
        .px(6)
        .items_center()
        .justify_center()
        .rounded(4)
        .text_size(11)
        .role("button")
        .accessibility_label(tip)
        .tooltip(tip)
        .on_mouse_down("left", stop)
        .when(active, (el) => el.bg(t.background).text_color(t.foreground).font_medium())
        .when(!active && enabled, (el) => el.text_color(t.muted))
        .when(!active && !enabled, (el) => el.text_color(t.dim).when(id !== "file-font-reset", (x) => x.opacity(0.45)))
        .when(enabled, (el) =>
          el.cursor_pointer()
            .hover((s) => s.bg(t.selected).text_color(t.foreground))
            .on_click((e, cx) => {
              stop(e, cx);
              this.setFontScale(percent, cx);
            })
        )
        .child(label);
    };

    const canSplit = viewerWidth >= NARROW_SPLIT_PX;
    const format = documentFormat(tab, data);
    const isNotebook = format === "notebook";
    const formatName = isNotebook ? "Notebook" : format === "md" ? "Markdown" : format?.toUpperCase();
    const mode = isNotebook ? tab.notebookMode : tab.mdMode;
    const shownMode = !canSplit && mode === "split" ? "preview" : mode;
    const modeButton = (option, label, icon, tip) =>
      segBtn(`${isNotebook ? "nb" : format}-mode-${option}`, label, icon, shownMode === option, tip,
        (_e, cx) => this.setDocumentMode(tab, data, option, cx));
    const showFontControls = this.canScaleFont(tab, data);
    const compactOpenApp = viewerWidth < 480;
    const isScaled = this.fontScale !== 100;
    return h_flex()
      .id("files-subbar")
      .min_h(30)
      .flex_none()
      .px(12)
      .py(4)
      .gap(6)
      .flex_wrap()
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .bg(t.background)
      .child(div().flex_1().min_w(60).truncate().text_size(11.5).text_color(t.dim).tooltip(tab.path).child(tab.path))
      .when(Boolean(data?.bytes), (el) =>
        el.child(div().flex_none().text_size(11).text_color(t.dim).child(formatBytes(data.bytes)))
      )
      .when(Boolean(tab.dirty) && !this.on, (el) =>
        el.child(
          h_flex()
            .id("file-save")
            .flex_none()
            .h(22)
            .px(8)
            .gap(4)
            .items_center()
            .rounded(5)
            .bg(t.solid)
            .text_color(t.solid_foreground)
            .text_size(11)
            .cursor_pointer()
            .role("button")
            .accessibility_label("Save file")
            .tooltip(`Save file (${modKey}+S)`)
            .hover((s) => s.opacity(0.9))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => cx.spawn((cx2) => this.saveTab(tab.path, cx2)))
            .child(svg(ICON("save")).size(12))
            .child("Save")
        )
      )
      .when(showFontControls, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .h(24)
            .p(1)
            .gap(2)
            .rounded(6)
            .bg(t.raised)
            .border_1()
            .border_color(t.border)
            .child(sizeBtn("file-font-down", "-", this.fontScale > MIN_SCALE ? `Decrease font size (${modKey}+-)` : `Minimum font size (${MIN_SCALE}%)`, this.fontScale - 10, { enabled: this.fontScale > MIN_SCALE }))
            .child(sizeBtn("file-font-reset", `${this.fontScale}%`, isScaled ? `Reset font size to 100% (${modKey}+0)` : "Font size: 100% (default)", 100, { enabled: isScaled, active: isScaled, minW: 42 }))
            .child(sizeBtn("file-font-up", "+", this.fontScale < MAX_SCALE ? `Increase font size (${modKey}+=)` : `Maximum font size (${MAX_SCALE}%)`, this.fontScale + 10, { enabled: this.fontScale < MAX_SCALE }))
        )
      )
      .when(Boolean(format), (el) =>
        el.child(
          h_flex()
            .flex_none()
            .h(24)
            .p(1)
            .gap(2)
            .rounded(6)
            .bg(t.raised)
            .border_1()
            .border_color(t.border)
            .child(modeButton("source", "Source", "code", isNotebook ? "Notebook JSON source (read-only)" : `${formatName} source`))
            .when(canSplit, (el) => el.child(modeButton("split", "Split", "columns", `Split ${formatName} source and preview`)))
            .child(modeButton("preview", "Preview", "eye", `${formatName} preview`))
        )
      )
      .when(data?.kind === "svg" && data?.editor != null, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .h(24)
            .p(1)
            .gap(2)
            .rounded(6)
            .bg(t.raised)
            .border_1()
            .border_color(t.border)
            .child(segBtn("svg-mode-preview", "Preview", "eye", tab.svgMode !== "source", "SVG preview", (_e, cx) => this.setSvgMode(tab.path, "preview", cx)))
            .child(segBtn("svg-mode-source", "Source", "code", tab.svgMode === "source", "SVG source", (_e, cx) => this.setSvgMode(tab.path, "source", cx)))
        )
      )
      .when(!this.on, (el) =>
        el.child(
          h_flex()
            .id("file-open-default")
            .flex_none()
            .h(22)
            .when(compactOpenApp, (x) => x.w(24).justify_center())
            .when(!compactOpenApp, (x) => x.px(7).gap(4))
            .items_center()
            .rounded(5)
            .border_1()
            .border_color(t.border)
            .text_size(11)
            .text_color(t.muted)
            .cursor_pointer()
            .role("button")
            .accessibility_label("Open in Default App")
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("Open in Default App")
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => this.openExternal(tab.path, cx))
            .child(svg(ICON("external-link")).size(12))
            .when(!compactOpenApp, (x) => x.child("Open in App"))
        )
      );
  }

  renderDocument(t, mode, width, source, preview) {
    if (mode === "source") return source();
    if (mode !== "split" || width < NARROW_SPLIT_PX) return preview(width);
    return h_flex().flex_1().min_w(0).min_h(0).items_stretch()
      .child(v_flex().flex_1().min_w(0).min_h(0).border_r(1).border_color(t.border).child(source()))
      .child(preview(width / 2));
  }

  renderNotebook(t, path, { notebook, rev, reason }, viewerWidth) {
    const scale = this.fontScale / 100;
    const muted = (text) => div().text_size(11.5 * scale).text_color(t.muted).child(text);
    const rich = (id, kind, text) => TextView.markdown(`nb-${path}-${rev}-${this.fontScale}-${id}`, notebookMarkdown(text, kind))
      .raw_html(false).on_link_click(() => {}).selectable(true).scrollable(false)
      .w_full().text_size(13 * scale).text_color(t.foreground);
    const pane = v_flex().id(`notebook-${path}`).flex_1().min_w(0).min_h(0)
      .overflow_y_scrollbar().px(16).py(12).gap(12)
      .child(muted("Jupyter notebook · Read-only"));
    if (!notebook) return pane.child(muted(reason));
    if (!notebook.cells.length) pane.child(muted("No cells"));
    for (const [i, cell] of notebook.cells.entries()) {
      const label = cell.kind === "code" ? `In [${cell.count ?? " "}]` : cell.kind === "markdown" ? "Markdown" : "Raw";
      const card = v_flex().flex_none().min_w(0).p(10).gap(6).rounded(6).border_1().border_color(t.border)
        .child(muted(`${i + 1} · ${label}`));
      if (cell.source) card.child(rich(i, cell.kind, cell.source));
      for (const [j, output] of cell.outputs.entries()) {
        if (output.kind === "image") {
          const fit = pictureSize(output.image, Math.max(1, viewerWidth - 56), 360);
          card.child(div().w(fit.width).h(fit.height).flex_none().rounded(4).overflow_hidden().bg(BACKDROP)
            .child(image(output.image.src).w(fit.width).h(fit.height)));
        } else if (output.kind === "text") {
          card.child(muted(output.label)).child(rich(`${i}-out-${j}`, "code", output.text));
        } else {
          card.child(muted(output.text));
        }
      }
      pane.child(card);
    }
    if (notebook.more) pane.child(muted("Preview abbreviated. Open in Jupyter to see all cells and outputs."));
    return pane;
  }

  renderBody(t, tab, data, viewerWidth) {
    if (!tab) {
      return v_flex()
        .flex_1()
        .items_center()
        .justify_center()
        .gap(6)
        .text_color(t.dim)
        .child(svg(ICON("file")).size(24))
        .child(div().text_size(13).child("Select a file to open"))
        .child(div().text_size(11).child("Click to preview · Double-click to keep open"));
    }

    if (!data || data.loading) {
      return v_flex().flex_1().items_center().justify_center().text_size(12).text_color(t.dim).child("Loading file…");
    }

    if (data.kind === "error") {
      return v_flex().flex_1().items_center().justify_center().p(16).text_size(12.5).text_color(t.muted).child(data.reason || "Cannot open file");
    }

    if (data.kind === "incompatible") {
      const ext = extOf(tab.path).toUpperCase();
      const meta = [ext, data.bytes ? formatBytes(data.bytes) : ""].filter(Boolean).join(" · ");
      return v_flex()
        .id(`fallback-${tab.path}`)
        .flex_1()
        .items_center()
        .justify_center()
        .p(24)
        .gap(12)
        .child(svg(ICON("file-warning")).size(28).text_color(t.muted))
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(baseName(tab.path)))
        .when(Boolean(meta), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(meta)))
        .child(div().text_size(12.5).text_color(t.muted).text_center().child(data.reason || "This file format is not supported in the editor"))
        .when(!this.on, (el) =>
          el.child(
            h_flex()
              .pt(6)
              .gap(8)
              .flex_wrap()
              .justify_center()
              .child(
                h_flex()
                  .id("fallback-open-default")
                  .h(30)
                  .px(12)
                  .gap(6)
                  .items_center()
                  .rounded(6)
                  .bg(t.solid)
                  .text_color(t.solid_foreground)
                  .text_size(12)
                  .cursor_pointer()
                  .role("button")
                  .accessibility_label("Open in Default App")
                  .hover((s) => s.opacity(0.9))
                  .on_mouse_down("left", stop)
                  .on_click((_e, cx) => this.openExternal(tab.path, cx))
                  .child(svg(ICON("external-link")).size(13))
                  .child("Open in Default App")
              )
              .child(
                h_flex()
                  .id("fallback-reveal")
                  .h(30)
                  .px(12)
                  .gap(6)
                  .items_center()
                  .rounded(6)
                  .border_1()
                  .border_color(t.border)
                  .text_color(t.muted)
                  .text_size(12)
                  .cursor_pointer()
                  .role("button")
                  .accessibility_label("Reveal in File Manager")
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_mouse_down("left", stop)
                  .on_click((_e, cx) => this.revealTarget(tab.path, false, cx))
                  .child("Reveal in File Manager")
              )
          )
        );
    }

    if (data.kind === "image" || (data.kind === "svg" && tab.svgMode !== "source")) {
      if (!data.image?.src) {
        return v_flex().flex_1().items_center().justify_center().p(20).text_size(12).text_color(t.muted).child(data.reason || "Cannot preview image");
      }
      const fit = pictureSize(data.image, Math.max(120, viewerWidth - 48), 480);
      return v_flex()
        .id(`pic-${tab.path}`)
        .flex_1()
        .min_h(0)
        .items_center()
        .justify_center()
        .p(20)
        .gap(10)
        .child(
          div()
            .w(fit.width)
            .h(fit.height)
            .flex_none()
            .rounded(6)
            .overflow_hidden()
            .bg(BACKDROP)
            .child(image(data.image.src).w(fit.width).h(fit.height))
        )
        .child(div().text_size(11.5).text_color(t.dim).child(imageFacts(data.image)));
    }

    const scale = this.fontScale / 100;
    const editorEl = () => {
      const s = settings();
      return Editor.new(data.editor)
        .font_family(s?.font_family ?? "Geist Mono")
        .text_size((s?.font_size ?? 12) * scale)
        .flex_1()
        .min_w(0)
        .min_h(0);
    };

    const format = documentFormat(tab, data);
    if (format === "notebook") {
      return this.renderDocument(t, tab.notebookMode, viewerWidth, editorEl,
        (width) => this.renderNotebook(t, tab.path, data, width));
    }

    const mdPreviewEl = () => {
      const mdText = data.draft ?? data.savedText ?? "";
      return v_flex()
        .id(`md-preview-${tab.path}`)
        .flex_1()
        .min_w(0)
        .min_h(0)
        .overflow_y_scrollbar()
        .px(20)
        .py(16)
        .text_size(13 * scale)
        .text_color(t.foreground)
        .child(
          TextView.markdown(`md-${tab.path}-${data.rev ?? 0}-${this.fontScale}`, mdText)
            .w_full()
            .text_size(13 * scale)
            .text_color(t.foreground)
            .raw_html(false)
            .selectable(true)
            .on_link_click((url, cx) => {
              const allPaths = [...this.entries.entries()].flatMap(([dir, list]) =>
                list.filter((e) => !e.dir).map((e) => (dir ? `${dir}/${e.name}` : e.name))
              );
              const resolved = resolveMarkdownLink(url, allPaths, tab.path);
              if (resolved) this.openFileTab(resolved, cx, { preview: true });
              else cx.open_url(url);
            })
        );
    };

    if (format === "md") return this.renderDocument(t, tab.mdMode, viewerWidth, editorEl, mdPreviewEl);
    if (format) {
      return this.renderDocument(t, tab.mdMode, viewerWidth, editorEl,
        (width) => renderPreview(t, this.previewRequest?.model, data.previewState, width, scale));
    }

    if (!data.editor) {
      return v_flex().flex_1().items_center().justify_center().p(16).text_size(12.5).text_color(t.muted).child(data.reason || "Cannot display this file in the editor");
    }

    return editorEl();
  }

  render(cx) {
    this.kb.tick(cx);
    if (this.locKey() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);

    const t = theme();
    const narrow = this.panelWidth < NARROW_PANEL_PX;
    const showTree = narrow ? this.narrowView === "tree" : this.treeOpen;
    const showViewer = !narrow || this.narrowView === "editor";
    const viewerWidth = narrow ? this.panelWidth : Math.max(240, this.panelWidth - (showTree ? TREE_W : 0));

    const activeTab = this.tabState.tabs.find((x) => x.path === this.tabState.active) ?? null;
    const activeData = activeTab ? this.tabData.get(activeTab.path) ?? null : null;
    const format = showViewer && this.panelShowing() ? documentFormat(activeTab, activeData) : null;
    this.ensurePreview(activeTab, activeData, format, cx);

    return v_flex()
      .id("files")
      .track_focus(this.focusHandle)
      .size_full()
      .min_h(0)
      .rounded(10)
      .overflow_hidden()
      .bg(t.background)
      .border_1()
      .border_color(this.focusHandle.is_focused() ? t.input : t.border)
      .text_color(t.foreground)
      .text_size(13)
      .on_size_change((size, cx2) => {
        const w = Math.round(size.width / zoom());
        if (w > 0 && w !== this.panelWidth) {
          this.panelWidth = w;
          cx2.notify();
        }
      })
      .on_key_down((e, cx2) => this.handleKey(e, cx2))
      .child(this.renderHeader(t, narrow))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .min_h(0)
          .items_stretch()
          .when(showTree, (el) => el.child(this.renderTree(t, narrow)))
          .when(showViewer, (el) =>
            el.child(
              v_flex()
                .id("files-viewer")
                .flex_1()
                .min_w(0)
                .min_h(0)
                .when(this.tabState.tabs.length > 0, (v) => v.child(this.renderTabs(t)))
                .when(Boolean(activeTab), (v) => v.child(this.renderToolbar(t, activeTab, activeData, viewerWidth)))
                .when(Boolean(activeData?.conflict || activeData?.diskChanged), (v) =>
                  v.child(
                    h_flex()
                      .id("files-conflict-banner")
                      .min_h(30)
                      .flex_none()
                      .px(12)
                      .py(4)
                      .gap(8)
                      .flex_wrap()
                      .items_center()
                      .bg(t.raised)
                      .border_b(1)
                      .border_color(t.border)
                      .text_size(11.5)
                      .child(
                        div()
                          .flex_1()
                          .text_color(t.working)
                          .child(activeData.conflict ? "Save conflict: file changed on disk" : "File changed on disk")
                      )
                      .child(
                        div()
                          .id("conflict-reload")
                          .px(8)
                          .py(2)
                          .rounded(4)
                          .border_1()
                          .border_color(t.border)
                          .cursor_pointer()
                          .role("button")
                          .accessibility_label("Reload file from disk")
                          .hover((s) => s.bg(t.hover).text_color(t.foreground))
                          .on_mouse_down("left", stop)
                          .on_click((_e, cx2) => this.reloadTab(activeTab.path, cx2))
                          .child("Reload")
                      )
                      .when(Boolean(activeData.conflict), (b) =>
                        b.child(
                          div()
                            .id("conflict-overwrite")
                            .px(8)
                            .py(2)
                            .rounded(4)
                            .bg(t.blocked)
                            .text_color(t.solid_foreground)
                            .cursor_pointer()
                            .role("button")
                            .accessibility_label("Overwrite file on disk")
                            .hover((s) => s.opacity(0.9))
                            .on_mouse_down("left", stop)
                            .on_click((_e, cx2) => cx2.spawn((cx3) => this.saveTab(activeTab.path, cx3, { overwrite: true })))
                            .child("Overwrite")
                        )
                      )
                  )
                )
                .child(this.renderBody(t, activeTab, activeData, viewerWidth))
            )
          )
      );
  }
}
