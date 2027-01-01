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
import { windowsClipboard } from "./windows-clipboard.js";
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
  operationTargets,
  splitName,
  validateEntryName,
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
const GROUP_CONFIRM = "confirm-trash-group-";
let operationSerial = 0;
const operationId = () => `${Date.now()}-${++operationSerial}`;
const errorMessage = (error) => error?.message ?? String(error);
const usesWindowsClipboard = ({ platform, wsl }) => platform === "windows" || wsl;
const validSequence = (sequence) => Number.isInteger(sequence) && sequence > 0 && sequence <= 0xffffffff;

class WindowsNames extends Set {
  add(name) { return super.add(name.toLowerCase()); }
  has(name) { return super.has(name.toLowerCase()); }
}

function reportFailures(action, failures) {
  if (failures.length) notify({ title: `${action} failed`, body: failures.join("\n"), level: "error" });
}

function reportClipboardCleanup(body) {
  notify({ title: "Clipboard files could not be cleaned up", body, level: "warning" });
}

function reportMoveCleanup(body) {
  notify({ title: "Temporary move files could not be cleaned up", body, level: "warning" });
}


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
    this.markedPaths = new Set();
    this.selectionAnchor = null;
    this.treeReveal = null;
    this.treeScroll = ScrollHandle.new();
    this.tabScroll = ScrollHandle.new();

    this.filterOpen = false;
    this.filterQuery = "";
    this.filterBox = InputState.new({ placeholder: "Filter files…" });
    this.filterBox.on("change", (_e, cx2) => {
      this.filterQuery = this.filterBox.value();
      this.pruneSelection();
      cx2.notify();
    });

    this.inlineEdit = null;
    this.inlineBox = InputState.new({ placeholder: "Name…" });
    this.inlineBox.on("submit", (_e, cx2) => {
      this.submitInlineEdit(cx2);
    });

    this.menuTarget = null;
    this.pendingDelete = null;
    this.pendingGroupTrash = null;
    this.pendingClose = null;
    this.clipboard = null;
    this.pendingCut = null;
    this.clipboardCopy = null;
    this.clipboardAction = null;
    this.histories = new Map();
    this.trashStashes = new Set();
    this.stashCleanup = new Set();
    this.mutating = null;
    this.closing = false;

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
    this.closing = true;
    this.treeReveal = null;
    this.cancelClipboardAction();
    this.context?.watch?.pending?.cancel();
    await Promise.all([this.mutating, this.clipboardCopy?.task]);
    const previewCleanup = this.invalidatePreview();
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
    await Promise.all([dropTrashStashes(exec, stashes, this.platformOpts()), ...this.stashCleanup]);
  }

  runMutation(cx, work) {
    if (this.closing || this.on || !this.root || this.mutating) return false;
    const context = this.context, root = this.root, history = this.getHistory();
    const opts = { ...this.platformOpts(), exec };
    const current = () => this.current(context);
    const active = () => !this.closing && current();
    let finish;
    this.mutating = new Promise((resolve) => { finish = resolve; });
    cx.spawn(async (cx2) => {
      let after;
      try {
        if (active()) after = await work({ context, root, history, opts, current, active, cx: cx2 });
      } finally {
        this.mutating = null;
        finish();
        if (active()) {
          after?.();
          cx2.notify();
        }
      }
    });
    return true;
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

  recordHistory(entry, history, opts) {
    const { evicted } = pushHistory(history, entry);
    const stashes = [];
    for (const old of evicted) {
      for (const item of old.kind === "batch" ? old.items : [old]) {
        if (item.stashPath && this.trashStashes.delete(item.stashPath)) stashes.push(item.stashPath);
      }
    }
    if (stashes.length) {
      const cleanup = dropTrashStashes(exec, stashes, opts);
      this.stashCleanup.add(cleanup);
      cleanup.finally(() => this.stashCleanup.delete(cleanup));
    }
  }

  recordEffects(items, label, grouped, { history, opts }) {
    if (!items.length) return;
    const entry = grouped
      ? { kind: "batch", id: operationId(), label, items: items.map((item, order) => ({ ...item, order })) }
      : items[0];
    this.recordHistory(entry, history, opts);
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
    if (this.selectionAnchor) this.selectionAnchor = mapPath(this.selectionAnchor);
    if (this.markedPaths.size) this.markedPaths = new Set([...this.markedPaths].map(mapPath));
    if (this.clipboard?.root === this.root) {
      for (const item of this.clipboard.items) item.path = mapPath(item.path);
    }
    const pending = this.pendingCut;
    if (pending?.context === this.context) {
      for (const item of pending.items) item.path = mapPath(item.path);
    }
    this.persistSession();
  }

  async refreshDirs(dirs, context) {
    const seen = new Set();
    for (const dir of dirs) {
      const d = dir ?? "";
      if (seen.has(d)) continue;
      seen.add(d);
      if (!this.current(context) || this.closing) return;
      if (d === "" || this.folders.has(d)) {
        try {
          await this.loadFolder(d, context);
        } catch (error) {
          if (this.current(context)) this.error = errorMessage(error);
        }
      }
    }
    if (this.current(context)) this.pruneSelection();
  }

  async listSiblingNames(dirRel, { root, opts }) {
    const list = await listDirectory(joinPath(root, dirRel), null, opts, exec);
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
    const active = window()?.active !== false, context = this.context;
    if (!active && this.pendingCut) this.cancelClipboardAction(cx);
    if (!this.panelShowing()) return;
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
      this.cancelClipboardAction();
      if (this.clipboard?.sequence) this.clipboard = null;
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
      this.selectPath(null);
      this.menuTarget = null;
      this.pendingDelete = null;
      this.pendingGroupTrash = null;
      if (this.inlineEdit) this.inlineBox.blur();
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
        this.pruneSelection();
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

  selectPath(path, reveal = null) {
    this.treeReveal = reveal;
    this.markedPaths.clear();
    this.selectedPath = this.selectionAnchor = path;
  }

  pruneSelection(rows) {
    if (!this.selectedPath && !this.selectionAnchor && !this.markedPaths.size) return;
    rows ??= this.treeRows();
    const visible = new Set(rows.map((row) => row.path));
    this.markedPaths.forEach((path) => { if (!visible.has(path)) this.markedPaths.delete(path); });
    if (visible.has(this.selectedPath) && visible.has(this.selectionAnchor)) return;
    const first = rows.find((row) => this.markedPaths.has(row.path))?.path ?? null;
    if (!visible.has(this.selectedPath)) this.selectedPath = first;
    if (!visible.has(this.selectionAnchor)) this.selectionAnchor = first;
  }

  selectRange(rows, path) {
    const anchor = this.selectionAnchor ?? this.selectedPath ?? path;
    const from = rows.findIndex((row) => row.path === anchor);
    const to = rows.findIndex((row) => row.path === path);
    if (to < 0) return;
    this.treeReveal = null;
    this.markedPaths.clear();
    for (let i = from < 0 ? to : Math.min(from, to); i <= Math.max(from, to); i++) this.markedPaths.add(rows[i].path);
    this.selectionAnchor = from < 0 ? path : anchor;
    this.selectedPath = path;
  }

  toggleMark(rows, path) {
    this.treeReveal = null;
    if (!this.markedPaths.size && rows.some((row) => row.path === this.selectedPath)) this.markedPaths.add(this.selectedPath);
    if (this.markedPaths.delete(path)) {
      const first = rows.find((row) => this.markedPaths.has(row.path))?.path ?? null;
      if (this.selectedPath === path) this.selectedPath = first;
      if (this.selectionAnchor === path) this.selectionAnchor = first;
    } else {
      this.markedPaths.add(path);
      this.selectedPath = this.selectionAnchor = path;
    }
  }

  targetsFor(target, rows = this.treeRows()) {
    if (target?.isRoot) return [];
    const lead = target?.path ?? this.selectedPath;
    const marks = target && !this.markedPaths.has(lead) ? new Set() : this.markedPaths;
    return operationTargets(rows, marks, lead);
  }

  treeRows(query = this.filterQuery) {
    return flattenTree(this.entries, this.folders, this.marks, this.root, query, TOTAL);
  }

  treeVisible() {
    return this.panelShowing() && (this.panelWidth < NARROW_PANEL_PX ? this.narrowView === "tree" : this.treeOpen);
  }

  revealPath(path, cx, { refreshFrom, expand = false } = {}) {
    const context = this.context;
    if (!context?.cwd) return;
    const request = { path, context, ready: false, scheduled: false };
    this.treeReveal = request;
    const current = () => this.treeReveal === request && this.current(context);
    cx.spawn(async (cx2) => {
      try {
        if (refreshFrom !== undefined) await this.loadFolder(refreshFrom, context);
        const parts = path.split("/");
        let parent = "";
        for (let i = 0; i < parts.length; i++) {
          if (!current()) return;
          if (!this.entries.has(parent)) await this.loadFolder(parent, context);
          if (!current()) return;
          const entry = this.entries.get(parent)?.find((item) => item.name === parts[i]);
          if (!entry) {
            if (this.limited) notify({ title: "File tree limit", body: `Cannot reveal ${path}: the listing limit hides it.`, level: "warning" });
            return;
          }
          if (!entry.dir || (i === parts.length - 1 && !expand)) break;
          parent = parent ? `${parent}/${entry.name}` : entry.name;
          this.folders.add(parent);
          if (expand && i === parts.length - 1) await this.loadFolder(parent, context);
        }
        if (!current()) return;
        const visible = this.treeRows().some((row) => row.path === path);
        this.selectPath(visible ? path : null, request);
        this.persistSession();
        request.ready = true;
      } catch (error) {
        if (current()) notify({ title: "Cannot reveal entry", body: String(error), level: "error" });
      } finally {
        if (this.treeReveal === request && !request.ready) this.treeReveal = null;
        if (this.current(context)) cx2.notify();
      }
    });
  }

  toggleFolder(path, cx, select = true) {
    if (select) this.selectPath(path);
    else this.treeReveal = null;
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
    this.pruneSelection();
    this.persistSession();
    cx.notify();
  }

  collapseAll(cx) {
    this.treeReveal = null;
    this.cancelInlineEdit(cx);
    this.folders.clear();
    for (const key of [...this.entries.keys()]) {
      if (key !== "") this.entries.delete(key);
    }
    this.pruneSelection();
    this.persistSession();
    cx.notify();
  }

  openFileTab(path, cx, { preview = true } = {}) {
    if (path !== this.tabState.active) this.invalidatePreview();
    this.selectPath(path);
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
    if (this.closing) return;
    this.menuTarget = target;
    const grouped = this.markedPaths.size > 1;
    const local = !this.on;
    const platform = this.platformOpts().platform;
    const hint = (a) => shortcutHint(a, platform);
    const canPaste = local && (usesWindowsClipboard(this.platformOpts()) || this.clipboard?.root === this.root);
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
              ["Rename…", "files-plus.menu-rename", {}, ICON("pencil"), hint("rename"), true, undefined, { disabled: grouped }],
              ["Delete (Undoable)", "files-plus.menu-trash", {}, ICON("trash"), hint("trash"), false, true],
              ["Delete Permanently…", "files-plus.menu-delete", {}, ICON("trash-2"), hint("deletePermanent"), false, true, { danger: true, disabled: grouped }],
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
              ["Rename…", "files-plus.menu-rename", {}, ICON("pencil"), hint("rename"), true, undefined, { disabled: grouped }],
              ["Delete (Undoable)", "files-plus.menu-trash", {}, ICON("trash"), hint("trash"), false, true],
              ["Delete Permanently…", "files-plus.menu-delete", {}, ICON("trash-2"), hint("deletePermanent"), false, true, { danger: true, disabled: grouped }],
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

  clearFilter() {
    this.filterQuery = "";
    this.filterBox.set_value("");
    this.filterBox.blur();
  }

  inlineIndex(rows, edit) {
    if (edit.mode === "rename") return rows.findIndex((row) => row.path === edit.targetPath);
    if (!edit.dir) return 0;
    const parent = rows.findIndex((row) => row.path === edit.dir && row.dir && row.open);
    return parent < 0 ? -1 : parent + 1;
  }

  startInlineEdit(mode, target, cx) {
    if (this.closing || this.on || !this.root || this.mutating || (mode === "rename" && this.markedPaths.size > 1)) return;
    this.cancelInlineEdit(cx);
    this.treeReveal = null;
    const rename = mode === "rename", targetPath = target?.path ?? "";
    const dir = !rename && target?.dir ? targetPath : parentDir(targetPath);
    if (!rename) {
      this.clearFilter();
      if (dir && this.isFolderPath(dir) && !this.folders.has(dir)) this.toggleFolder(dir, cx);
    }
    const edit = { mode, dir, targetPath, isDir: Boolean(target?.dir), error: null, focusPending: true };
    if (this.inlineIndex(this.treeRows(), edit) < 0) {
      notify({ title: "Cannot edit entry", body: this.limited ? "The listing limit hides this entry." : "The entry is not visible in the file tree.", level: "warning" });
      return;
    }
    if (this.panelWidth < NARROW_PANEL_PX) this.narrowView = "tree";
    else this.treeOpen = true;
    this.inlineEdit = edit;
    this.inlineBox.set_value(rename ? baseName(targetPath) : "");
    cx.notify();
  }

  cancelInlineEdit(cx) {
    if (!this.inlineEdit || this.inlineEdit.submitting) return;
    this.inlineEdit = null;
    this.inlineBox.blur();
    this.focusHandle.focus();
    cx.notify();
  }

  submitInlineEdit(cx) {
    const ed = this.inlineEdit;
    if (!ed || this.mutating || !this.root) return;
    const rename = ed.mode === "rename", folder = ed.mode === "new-folder";
    const { name, error } = validateEntryName(this.inlineBox.value(), { allowNested: !rename });
    if (error) {
      ed.error = error;
      this.inlineBox.focus();
      cx.notify();
      return;
    }
    const rel = ed.dir ? `${ed.dir}/${name}` : name;
    ed.submitting = this.runMutation(cx, async ({ root, history, opts, active, cx: cx2 }) => {
      const current = () => active() && this.inlineEdit === ed;
      try {
        const res = await (rename ? renameEntry(root, ed.targetPath, name, opts)
          : folder ? createFolder(root, rel, opts) : createFile(root, rel, { ...opts, writeTextFile }));
        if (res.error) throw new Error(res.error);
        const { path } = res;
        if (rename) {
          if (ed.targetPath !== path) this.recordHistory({ kind: "rename", oldPath: ed.targetPath, newPath: path, isDir: ed.isDir }, history, opts);
        } else {
          this.recordHistory({ kind: ed.mode === "new-folder" ? "create-folder" : "create-file", path }, history, opts);
        }
        if (!current()) return;
        ed.submitting = false;
        this.cancelInlineEdit(cx2);
        if (rename) this.remapPaths(ed.targetPath, path, ed.isDir);
        else if (!folder) this.openFileTab(path, cx2, { preview: false });
        this.revealPath(path, cx2, { refreshFrom: ed.dir, expand: folder || (rename && this.folders.has(path)) });
      } catch (err) {
        if (current()) {
          ed.error = err?.message ?? String(err);
          this.inlineBox.focus();
        }
      } finally {
        ed.submitting = false;
      }
    });
  }

  askDelete(target) {
    if (this.on || !this.root || !target?.path || this.closing || this.markedPaths.size > 1) return;
    this.pendingDelete = { target, context: this.context };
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

  removeFromView(path, isDir, cx) {
    const { state, removed } = dropDeletedTabs(this.tabState, path, isDir);
    for (const tab of removed) this.releaseTabData(tab.path, cx);
    this.tabState = state;
    if (isDir) {
      for (const folder of this.folders) {
        if (isDescendantOrSame(path, folder)) {
          this.folders.delete(folder);
          this.entries.delete(folder);
        }
      }
    }
    const keep = (item) => !isDescendantOrSame(path, item.path);
    if (this.clipboard?.root === this.root) {
      this.clipboard.items = this.clipboard.items.filter(keep);
      if (!this.clipboard.items.length) this.clipboard = null;
    }
    const pending = this.pendingCut;
    if (pending?.context === this.context) {
      pending.items = pending.items.filter(keep);
      if (!pending.items.length) this.cancelClipboardAction(cx);
    }
    this.persistSession();
  }

  performDelete(cx) {
    const pending = this.pendingDelete;
    this.pendingDelete = null;
    if (!pending || !this.current(pending.context)) return;
    const { path, dir } = pending.target;
    this.runMutation(cx, async ({ root, opts, active, context, cx: cx2 }) => {
      try {
        const res = await deleteEntry(root, path, opts);
        if (res?.error) throw new Error(res.error);
        if (!active()) return;
        this.removeFromView(path, dir, cx2);
        await this.refreshDirs([parentDir(path)], context);
      } catch (error) {
        if (active()) reportFailures("Delete", [`${path}: ${errorMessage(error)}`]);
      }
    });
  }

  cancelClipboardAction(cx) {
    this.clipboardAction = null;
    if (!this.pendingCut) return;
    this.pendingCut = null;
    cx?.notify();
  }

  async clipboardSequence(opts) {
    const sequence = await windowsClipboard("sequence", {}, opts);
    if (!validSequence(sequence)) throw new Error("Windows did not return a clipboard sequence.");
    return sequence;
  }

  cutEntry(target, cx, rows) {
    if (this.closing || this.on || !this.root) return;
    this.cancelClipboardAction();
    const items = this.targetsFor(target, rows).map(({ path, dir }) => ({ path, isDir: dir }));
    if (!items.length) return;
    const context = this.context, root = this.root, opts = { ...this.platformOpts(), exec };
    if (!usesWindowsClipboard(opts)) {
      this.clipboard = { mode: "cut", root, items };
      cx.notify();
      return;
    }
    this.clipboard = null;
    const copy = this.clipboardCopy?.context === context ? this.clipboardCopy.task : null;
    const pending = { context, items };
    this.pendingCut = pending;
    const current = () => this.pendingCut === pending && !this.closing && this.current(context) && window()?.active !== false;
    cx.notify();
    cx.spawn(async (cx2) => {
      try {
        if (copy) await copy;
        if (!current()) return;
        const sequence = await this.clipboardSequence(opts);
        if (current()) this.clipboard = { mode: "cut", root, items: pending.items, sequence };
      } catch (error) {
        if (current()) reportFailures("Cut", [errorMessage(error)]);
      } finally {
        if (this.pendingCut === pending) {
          this.pendingCut = null;
          if (this.current(context)) cx2.notify();
        }
      }
    });
  }

  copyEntryToClipboard(target, cx, rows) {
    if (this.closing || this.on || !this.root) return;
    this.cancelClipboardAction();
    const items = this.targetsFor(target, rows).map(({ path, dir }) => ({ path, isDir: dir }));
    if (!items.length) return;
    const context = this.context, root = this.root, opts = { ...this.platformOpts(), exec };
    if (!usesWindowsClipboard(opts)) {
      this.clipboard = { mode: "copy", root, items };
      cx.notify();
      return;
    }
    this.clipboard = null;
    const action = {};
    this.clipboardAction = action;
    const current = () => this.clipboardAction === action && !this.closing && this.current(context);
    const previous = this.clipboardCopy?.task;
    const paths = items.map(({ path }) => joinPath(root, path));
    let finish;
    const task = new Promise((resolve) => { finish = resolve; });
    const publishing = { context, task };
    this.clipboardCopy = publishing;
    cx.spawn(async (cx2) => {
      let published = false;
      try {
        if (previous) await previous;
        if (!current()) return;
        const { cleanupWarning } = await windowsClipboard("copy", { root, paths, current }, opts);
        published = current();
        if (published && cleanupWarning) reportClipboardCleanup(cleanupWarning);
      } catch (error) {
        if (current()) reportFailures("Copy", [errorMessage(error)]);
      } finally {
        if (this.clipboardCopy === publishing) this.clipboardCopy = null;
        finish(published);
        if (this.current(context)) cx2.notify();
      }
    });
  }

  copyPathToClipboard(path, cx) {
    this.cancelClipboardAction(cx);
    if (!usesWindowsClipboard(this.platformOpts())) {
      cx.write_to_clipboard(path);
      return;
    }
    this.clipboard = null;
    const previous = this.clipboardCopy?.task;
    if (!previous) {
      cx.write_to_clipboard(path);
      return;
    }
    const context = this.context, action = {};
    this.clipboardAction = action;
    cx.spawn(async (cx2) => {
      await previous;
      if (this.clipboardAction === action && !this.closing && this.current(context)) cx2.write_to_clipboard(path);
    });
  }

  pasteInto(target, cx) {
    if (this.on || this.closing || !this.root) return;
    const dir = !target || target.isRoot ? "" : target.dir ? target.path : parentDir(target.path);
    const clip = this.clipboard?.root === this.root ? this.clipboard : null;
    if (!usesWindowsClipboard(this.platformOpts())) {
      if (clip) {
        const items = clip.items.map((item) => ({ ...item }));
        this.runMutation(cx, (op) => this.transferEntries(items, dir, clip.mode, op, clip));
      }
      return;
    }
    if (this.pendingCut) {
      notify({ title: "Preparing Cut", body: "Wait for Cut to finish before pasting.", level: "info" });
      return;
    }
    const copy = this.clipboardCopy?.context === this.context ? this.clipboardCopy.task : null;
    this.runMutation(cx, async (op) => {
      try {
        if (copy && !await copy) return;
        if (!op.active()) return;
        if (clip?.mode === "cut") {
          const unchanged = async () => {
            try {
              const sequence = await this.clipboardSequence(op.opts);
              if (!op.active()) return false;
              if (this.clipboard === clip && sequence === clip.sequence) return true;
            } catch (error) {
              if (this.clipboard === clip) this.clipboard = null;
              throw error;
            }
            if (this.clipboard === clip) this.clipboard = null;
            return false;
          };
          if (await unchanged()) {
            const items = clip.items.map((item) => ({ ...item }));
            return await this.transferEntries(items, dir, "cut", op, clip, unchanged);
          }
        }
        if (!op.active()) return;
        const content = await windowsClipboard("read", { current: op.active }, op.opts);
        if (!op.active()) return;
        if (!validSequence(content.sequence)) throw new Error("Windows did not return a clipboard sequence.");
        if (content.kind === "empty") {
          notify({ title: "Nothing to paste", body: "Copy files, folders, or a screenshot in Windows first.", level: "info" });
          return;
        }
        return await this.importWindowsClipboard(content, dir, op);
      } catch (error) {
        if (op.active()) reportFailures("Paste", [errorMessage(error)]);
      }
    });
  }

  async importWindowsClipboard(content, destDir, op) {
    const { root, opts, active } = op;
    const image = content.kind === "image";
    const items = image ? [{ kind: "image", name: "Screenshot.png", isDir: false }] : content.items;
    const names = new WindowsNames(await this.listSiblingNames(destDir, op));
    const effects = [], failures = [], cleanup = [];
    let renamePath = null;
    for (const entry of items) {
      if (!active()) break;
      const item = image ? entry : { ...entry, kind: "file" };
      let receipt, stale = false;
      try {
        const { name } = item;
        const next = nextCopyName(name, names, item.isDir, { allowOriginal: true });
        const path = destDir ? `${destDir}/${next}` : next;
        receipt = await windowsClipboard("stage", {
          id: operationId(), root, path, sequence: content.sequence, item, current: active,
        }, opts);
        if (!active()) break;
        stale = true;
        if (await this.clipboardSequence(opts) !== content.sequence) {
          throw new Error("The Windows clipboard changed before paste was committed.");
        }
        stale = false;
        if (!active()) break;
        const { cleanupWarning } = await windowsClipboard("commit", { receipt, current: active }, opts);
        receipt = null;
        if (cleanupWarning) cleanup.push(cleanupWarning);
        names.add(next);
        effects.push({ kind: "import", path, isDir: item.isDir, stashPath: null, closedTabs: [] });
        if (image || (!item.isDir && name !== next)) renamePath = path;
      } catch (error) {
        if (error?.uncertain) receipt = null;
        failures.push(`${item.path ?? item.name}: ${errorMessage(error)}`);
      } finally {
        if (receipt) {
          try {
            await windowsClipboard("discard", { receipt }, opts);
          } catch (error) {
            failures.push(`${item.path ?? item.name}: ${errorMessage(error)}`);
          }
        }
      }
      if (stale) break;
    }
    if (active() && cleanup.length) reportClipboardCleanup(cleanup.join("\n"));
    return this.finishTransfer(effects, failures, "Copy", items.length > 1, [destDir], destDir, renamePath, op);
  }

  duplicateEntry(target, cx, rows) {
    const items = this.targetsFor(target, rows).map(({ path, dir }) => ({ path, isDir: dir }));
    if (items.length) this.runMutation(cx, (op) => this.transferEntries(items, null, "duplicate", op));
  }

  finishCut(clip, path) {
    if (this.clipboard !== clip) return;
    clip.items = clip.items.filter((item) => item.path !== path);
    if (!clip.items.length) this.clipboard = null;
  }

  async transferEntries(items, destDir, mode, op, clip, beforeWrite) {
    const { root, opts, active } = op;
    const cut = mode === "cut", duplicate = mode === "duplicate";
    const label = cut ? "Move" : duplicate ? "Duplicate" : "Copy";
    const names = new Map(), dirs = new Set(), effects = [], failures = [];
    let renamePath = null;
    for (const { path, isDir } of items) {
      if (!active()) break;
      const dir = duplicate ? parentDir(path) : destDir;
      try {
        if (isDir && isDescendantOrSame(path, dir)) throw new Error(`Cannot ${cut ? "move" : "copy"} a folder into itself`);
        const name = baseName(path);
        if (cut && dir === parentDir(path)) {
          this.finishCut(clip, path);
          continue;
        }
        let siblings = names.get(dir);
        if (!siblings) {
          siblings = await this.listSiblingNames(dir, op);
          names.set(dir, siblings);
        }
        if (!active()) break;
        if (beforeWrite) {
          try {
            if (!await beforeWrite()) {
              if (active()) failures.push("The Windows clipboard changed before the remaining entries could move.");
              break;
            }
          } catch (error) {
            failures.push(`${path}: ${errorMessage(error)}`);
            break;
          }
        }
        if (!active()) break;
        if (cut && siblings.has(name)) throw new Error(`"${name}" already exists in destination`);
        const next = cut ? name : nextCopyName(name, siblings, isDir, { allowOriginal: !duplicate });
        const newPath = dir ? `${dir}/${next}` : next;
        const res = await (cut ? moveEntry : copyEntry)(root, path, newPath, opts);
        if (res.error) throw new Error(res.error);
        if (res.cleanupWarning && active()) reportMoveCleanup(res.cleanupWarning);
        siblings.add(next);
        dirs.add(dir);
        if (cut) {
          effects.push({ kind: "move", oldPath: path, newPath, isDir });
          dirs.add(parentDir(path));
          this.finishCut(clip, path);
          if (active()) this.remapPaths(path, newPath, isDir);
        } else {
          effects.push({ kind: "import", label, path: newPath, isDir, stashPath: null, closedTabs: [] });
          if (!duplicate && !isDir && name !== next) renamePath = newPath;
        }
      } catch (error) {
        failures.push(`${path}: ${errorMessage(error)}`);
      }
    }
    return this.finishTransfer(effects, failures, label, items.length > 1, dirs, destDir, renamePath, op);
  }

  async finishTransfer(effects, failures, label, grouped, dirs, destDir, renamePath, op) {
    this.recordEffects(effects, label, grouped, op);
    if (!op.active()) return;
    const duplicate = label === "Duplicate";
    reportFailures(duplicate ? "Duplicate" : "Paste", failures);
    if (!effects.length) return;
    if (!duplicate) {
      this.clearFilter();
      if (destDir) this.folders.add(destDir);
    }
    await this.refreshDirs(dirs, op.context);
    const last = effects.at(-1);
    return () => this.finishPaste(last.newPath ?? last.path, op.cx, effects.length === 1 && renamePath === last.path);
  }

  finishPaste(path, cx, rename) {
    if (rename && this.treeRows().some((row) => row.path === path)) {
      this.selectPath(path);
      this.startInlineEdit("rename", { path, dir: false }, cx);
    } else {
      this.revealPath(path, cx);
    }
  }

  trashEntry(target, cx, rows) {
    if (this.closing || this.on || !this.root || this.mutating) return;
    const targets = this.targetsFor(target, rows).map(({ path, dir }) => ({ path, isDir: dir }));
    if (!targets.length) return;
    const context = this.context;
    if (this.markedPaths.size <= 1) {
      this.pendingGroupTrash = null;
      this.trashEntries(targets, false, cx);
      return;
    }
    const id = `${GROUP_CONFIRM}${operationId()}`;
    this.pendingGroupTrash = { id, context, targets };
    const dirty = targets.some(({ path, isDir }) => this.snapshotAffectedTabs(path, isDir).some((tab) => tab.dirty));
    openOverlay({
      mod: "confirm-safe", kind: "dialog", width: 560, height: 360,
      props: {
        title: "Delete selected entries?",
        detail: "These entries will be removed from the workspace.",
        paths: targets.map(({ path }) => joinPath(context.cwd, path)),
        warn: "Undo is available only in this Files session.",
        note: dirty ? "Some entries have unsaved changes." : undefined,
        action: "Delete", danger: true, command: { name: `files-plus.${id}`, args: {} },
      },
    });
  }

  confirmGroupTrash(id, cx) {
    const pending = this.pendingGroupTrash;
    if (pending?.id !== id) return;
    this.pendingGroupTrash = null;
    if (this.current(pending.context)) this.trashEntries(pending.targets, true, cx);
  }

  async stashEffect(path, isDir, op, closedTabs) {
    const res = await stashEntry(op.root, path, operationId(), { ...op.opts, appHome });
    if (res.error) throw new Error(res.error);
    this.trashStashes.add(res.stashPath);
    if (op.active()) {
      this.removeFromView(path, isDir, op.cx);
      if (res.cleanupWarning) reportMoveCleanup(res.cleanupWarning);
    }
    return { stashPath: res.stashPath, closedTabs };
  }

  trashEntries(targets, grouped, cx) {
    const snapshots = targets.map(({ path, isDir }) => this.snapshotAffectedTabs(path, isDir));
    this.runMutation(cx, async (op) => {
      const effects = [], failures = [], dirs = new Set();
      for (const [i, { path, isDir }] of targets.entries()) {
        if (!op.active()) break;
        try {
          const stashed = await this.stashEffect(path, isDir, op, snapshots[i]);
          effects.push({ kind: "trash", origPath: path, isDir, ...stashed });
          dirs.add(parentDir(path));
        } catch (error) {
          failures.push(`${path}: ${errorMessage(error)}`);
        }
      }
      this.recordEffects(effects, "Trash", grouped, op);
      if (!op.active()) return;
      if (failures.length) reportFailures("Trash", failures);
      else if (effects.length) notify({ title: grouped ? `Deleted ${effects.length} entries` : `Deleted ${baseName(effects[0].origPath)}`, body: "Moved to session undo · Ctrl+Z to restore", level: "info" });
      if (effects.length) await this.refreshDirs(dirs, op.context);
    });
  }

  async replayEffect(item, undo, op, dirs, closedTabs) {
    const { root, opts, active, cx } = op;
    const { kind, isDir } = item;
    const path = item.origPath ?? item.path;
    const expect = (res) => {
      if (res?.error) throw new Error(res.error);
      if (res?.cleanupWarning && active()) reportMoveCleanup(res.cleanupWarning);
    };
    if (kind === "rename" || kind === "move") {
      const [from, to] = undo ? [item.newPath, item.oldPath] : [item.oldPath, item.newPath];
      expect(await moveEntry(root, from, to, opts));
      if (active()) this.remapPaths(from, to, isDir);
      dirs.add(parentDir(from));
      dirs.add(parentDir(to));
    } else if (kind === "import" || kind === "trash") {
      if (undo === (kind === "import")) {
        Object.assign(item, await this.stashEffect(path, isDir, op, closedTabs));
      } else {
        expect(await restoreStash(item.stashPath, root, path, opts));
        this.trashStashes.delete(item.stashPath);
        item.stashPath = null;
        if (active()) {
          this.selectPath(path);
          this.restoreClosedTabs(item.closedTabs, cx);
        }
      }
      dirs.add(parentDir(path));
    } else {
      const folder = kind === "create-folder";
      if (undo) {
        expect(await deleteEntry(root, path, opts));
        if (active()) this.removeFromView(path, folder, cx);
      } else {
        expect(await (folder ? createFolder(root, path, opts) : createFile(root, path, { ...opts, writeTextFile })));
        if (active()) {
          this.selectPath(path);
          if (folder) {
            this.folders.add(path);
            this.persistSession();
            dirs.add(path);
          }
        }
      }
      dirs.add(parentDir(path));
    }
  }

  replayHistory(undo, cx) {
    this.runMutation(cx, async (op) => {
      const from = undo ? op.history.undo : op.history.redo, to = undo ? op.history.redo : op.history.undo;
      const entry = from.at(-1);
      if (!entry) return;
      const batch = entry.kind === "batch";
      const items = batch ? entry.items : [entry];
      const snapshots = items.map((item) => {
        const stashing = undo ? item.kind === "import" : item.kind === "trash";
        return stashing ? this.snapshotAffectedTabs(item.origPath ?? item.path, item.isDir) : [];
      });
      const succeeded = new Set(), failures = [], dirs = new Set();
      for (let i = undo ? items.length - 1 : 0; i >= 0 && i < items.length && op.active(); i += undo ? -1 : 1) {
        const item = items[i];
        try {
          await this.replayEffect(item, undo, op, dirs, snapshots[i]);
          succeeded.add(item);
        } catch (error) {
          failures.push(`${item.origPath ?? item.path ?? (undo ? item.newPath : item.oldPath)}: ${errorMessage(error)}`);
        }
      }
      if (succeeded.size) {
        if (succeeded.size === items.length) from.pop();
        else entry.items = items.filter((item) => !succeeded.has(item));
        if (batch) {
          const moved = items.filter((item) => succeeded.has(item));
          const opposite = to.at(-1);
          if (opposite?.id === entry.id) opposite.items = opposite.items.concat(moved).sort((a, b) => a.order - b.order);
          else to.push({ ...entry, items: moved });
        } else {
          to.push(entry);
        }
      }
      if (!op.active()) return;
      reportFailures(undo ? "Undo" : "Redo", failures);
      if (succeeded.size) await this.refreshDirs(dirs, op.context);
    });
  }

  undo(cx) { this.replayHistory(true, cx); }
  redo(cx) { this.replayHistory(false, cx); }

  handleCommand(cmd, cx) {
    if (this.closing) return;
    if (cmd?.startsWith(GROUP_CONFIRM)) {
      this.confirmGroupTrash(cmd, cx);
      return;
    }
    if (cmd === "focus") {
      this.kb.command(cmd);
      return;
    }
    const target = this.menuTarget;
    if (cmd === "menu-open" && target && !target.dir) this.openFileTab(target.path, cx, { preview: false });
    else if (cmd === "menu-open-default" && target) this.openExternal(target.path, cx);
    else if (cmd === "menu-reveal" && target) this.revealTarget(target.isRoot ? "" : target.path, Boolean(target.dir), cx);
    else if (cmd === "menu-copy-rel" && target && !target.isRoot) this.copyPathToClipboard(target.path, cx);
    else if (cmd === "menu-copy-abs" && target && this.root) this.copyPathToClipboard(joinPath(this.root, target.path), cx);
    else if (cmd === "menu-new-file") this.startInlineEdit("new-file", target, cx);
    else if (cmd === "menu-new-folder") this.startInlineEdit("new-folder", target, cx);
    else if (cmd === "menu-cut" && target) this.cutEntry(target, cx);
    else if (cmd === "menu-copy" && target) this.copyEntryToClipboard(target, cx);
    else if (cmd === "menu-duplicate" && target) this.duplicateEntry(target, cx);
    else if (cmd === "menu-paste" && target) this.pasteInto(target.isRoot ? target : this.treeRows().find((row) => row.path === this.selectedPath), cx);
    else if (cmd === "menu-undo") this.undo(cx);
    else if (cmd === "menu-redo") this.redo(cx);
    else if (cmd === "menu-toggle-folder" && target?.dir && !target.isRoot) this.toggleFolder(target.path, cx, false);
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
    if (this.closing) return;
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
      if (this.markedPaths.size) {
        this.selectPath(null);
      } else if (this.pendingCut) {
        this.cancelClipboardAction(cx);
      } else if (this.filterOpen) {
        this.filterOpen = false;
        this.clearFilter();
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
    const rows = this.treeRows();
    this.pruneSelection(rows);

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
        if (this.root) this.copyPathToClipboard(joinPath(this.root, selectedRow.path), cx);
        cx.stop_propagation();
        return;
      }
      if (tk.primary && tk.alt && tk.shift && tk.key === "c") {
        this.copyPathToClipboard(selectedRow.path, cx);
        cx.stop_propagation();
        return;
      }
      if (tk.primary && !tk.alt && !tk.shift && tk.key === "c") {
        if (!this.on) this.copyEntryToClipboard(selectedRow, cx, rows);
        cx.stop_propagation();
        return;
      }
      if (tk.primary && !tk.alt && !tk.shift && tk.key === "x") {
        if (!this.on) this.cutEntry(selectedRow, cx, rows);
        cx.stop_propagation();
        return;
      }
      if (tk.primary && !tk.alt && !tk.shift && tk.key === "d") {
        if (!this.on) this.duplicateEntry(selectedRow, cx, rows);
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
        if (!this.on) this.trashEntry(selectedRow, cx, rows);
        cx.stop_propagation();
        return;
      }
    }
    if (!tk.alt && !tk.primary && (tk.key === "up" || tk.key === "down")) {
      const index = Math.max(0, Math.min(rows.length - 1, idx + (tk.key === "up" ? -1 : 1)));
      const path = rows[index].path;
      if (tk.shift) this.selectRange(rows, path);
      else this.selectPath(path);
      this.treeScroll.scroll_to_item(index);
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
      else this.selectPath(row.path);
      cx.notify();
      cx.stop_propagation();
    } else if (k === "left" && idx >= 0) {
      const row = rows[idx];
      if (row.dir && row.open) this.toggleFolder(row.path, cx);
      else {
        const parent = parentDir(row.path);
        this.selectPath(parent || row.path);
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
      .when(Boolean(this.pendingCut), (el) =>
        el.child(div().id("files-preparing-cut").flex_none().text_size(11).text_color(t.dim).child("Preparing Cut…"))
      )
      .child(
        this.iconBtn(t, "files-filter-btn", "search", "Filter files", this.filterOpen, (_e, cx) => {
          this.filterOpen = !this.filterOpen;
          if (this.filterOpen) {
            if (this.panelWidth < NARROW_PANEL_PX) this.narrowView = "tree";
            else this.treeOpen = true;
            cx.timer.after(16, () => this.filterBox.focus());
          } else {
            this.clearFilter();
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

  renderInlineRow(t, ed, depth) {
    const folder = ed.mode === "new-folder" || (ed.mode === "rename" && ed.isDir);
    return v_flex()
      .id("files-inline-edit")
      .pl(8 + depth * 14)
      .pr(8)
      .gap(4)
      .flex_none()
      .child(
        h_flex().h(28).gap(6).items_center()
          .child(div().w(12).flex_none())
          .child(svg(ICON(folder ? "folder" : "file")).size(14).flex_none().text_color(t.muted))
          .child(h_flex().flex_1().min_w(0).h_full().px(6).rounded(5).border_1()
            .border_color(ed.error ? t.blocked : t.input).bg(t.surface).items_center()
            .child(Input.new(this.inlineBox).flex_1().h_full().text_size(12).text_color(t.foreground)))
      )
      .when(Boolean(ed.error), (el) => el.child(div().text_size(11).text_color(t.blocked).child(ed.error)));
  }

  renderTree(t, narrow, cx) {
    const visible = this.treeRows();
    let rows = visible;
    const ed = this.inlineEdit;
    const editIndex = ed ? this.inlineIndex(rows, ed) : -1;
    const reveal = this.treeReveal;
    if (ed?.focusPending && editIndex >= 0) {
      ed.focusPending = false;
      cx.timer.after(16, () => {
        if (this.inlineEdit !== ed || ed.submitting) return;
        if (!this.treeVisible()) {
          ed.focusPending = true;
          return;
        }
        const index = this.inlineIndex(this.treeRows(), ed);
        if (index < 0) return;
        this.treeScroll.scroll_to_item(index);
        this.inlineBox.focus();
        if (ed.mode === "rename") {
          const { stem } = splitName(baseName(ed.targetPath), ed.isDir);
          this.inlineBox.set_selected_range({ start: 0, end: stem.length });
        }
      });
    }
    if (reveal?.ready && !reveal.scheduled && !ed) {
      reveal.scheduled = true;
      cx.timer.after(16, () => {
        if (this.treeReveal !== reveal || !this.current(reveal.context)) return;
        reveal.scheduled = false;
        if (!this.treeVisible() || this.inlineEdit) return;
        this.treeReveal = null;
        const index = this.treeRows().findIndex((row) => row.path === reveal.path);
        if (index >= 0) this.treeScroll.scroll_to_item(index);
      });
    }
    if (editIndex >= 0) {
      const rename = ed.mode === "rename";
      const depth = rename ? rows[editIndex].depth : ed.dir ? rows[editIndex - 1].depth + 1 : 0;
      rows = rows.slice();
      rows.splice(editIndex, rename ? 1 : 0, { edit: ed, depth });
    }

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
                .on_click((_e, cx2) => { this.clearFilter(); cx2.notify(); }).child("✕")))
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
            this.cancelInlineEdit(cx);
            this.selectPath(null);
            this.openTreeMenu({ path: "", dir: true, isRoot: true }, e);
            cx.notify();
          })
          .children(
            rows.map((row) => {
              if (row.edit) return this.renderInlineRow(t, row.edit, row.depth);
              const keySel = row.path === this.selectedPath, activeTab = row.path === this.tabState.active;
              const sel = keySel || this.markedPaths.has(row.path) || activeTab;
              const parentDir = this.filterQuery?.trim() && row.path.includes("/") ? row.path.slice(0, row.path.lastIndexOf("/")) : "";
              const isCut = this.clipboard?.mode === "cut" && this.clipboard.root === this.root
                && this.clipboard.items.some((item) => isDescendantOrSame(item.path, row.path));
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
                  this.cancelInlineEdit(cx);
                  if (!this.markedPaths.has(row.path)) this.selectPath(row.path);
                  this.openTreeMenu(row, e);
                  cx.notify();
                })
                .on_click((e, cx) => {
                  if (this.closing) return;
                  this.cancelInlineEdit(cx);
                  this.focusHandle.focus();
                  const mod = e.modifiers;
                  if (mod?.shift) {
                    this.selectRange(visible, row.path);
                    cx.notify();
                  } else if (mod?.control || mod?.platform) {
                    this.toggleMark(visible, row.path);
                    cx.notify();
                  } else if (row.dir) {
                    this.toggleFolder(row.path, cx);
                  } else {
                    this.openFileTab(row.path, cx, { preview: e.click_count < 2 });
                  }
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
                this.persistSession();
                if (!this.tabData.has(tab.path)) this.loadTab(tab.path, cx);
                cx.notify();
              }
              this.revealPath(tab.path, cx);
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
          .when(showTree, (el) => el.child(this.renderTree(t, narrow, cx)))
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
