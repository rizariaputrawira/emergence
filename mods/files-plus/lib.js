// Pure logic for files-plus: path validation, file classification, Zed tab lifecycle,
// Markdown link resolution, tree flattening, and OS external open/reveal command builders.

export const TEXT_LIMIT = 1048576; // 1 MiB (matches herdr readTextFile)
export const IMAGE_MAX = 20 * 1048576;
export const PIXELS_MAX = 50e6;
export const SVG_MAX = 2 * 1048576;
export const BACKDROP = "#f4f4f5";

const MD_EXTS = new Set(["md", "markdown", "mdx"]);
const IMAGE_KINDS = { png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp", svg: "svg" };
const BINARY_EXTS = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  "zip", "tar", "gz", "bz2", "xz", "7z", "rar",
  "exe", "dll", "so", "dylib", "bin", "wasm", "sqlite", "db",
  "mp3", "wav", "ogg", "flac", "mp4", "mov", "mkv", "avi", "webm",
  "ttf", "otf", "woff", "woff2", "ico", "icns",
  "psd", "ai", "sketch", "fig", "dmg", "iso",
  "class", "jar", "pyc", "o", "a",
]);

const LANG_MAP = {
  ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js",
  toml: "yaml", yml: "yaml", jsonc: "json", ipynb: "json", svelte: "html", vue: "html", htm: "html",
  md: "markdown", markdown: "markdown", mdx: "markdown",
};

export function extOf(path) {
  const name = baseName(path);
  const idx = name.lastIndexOf(".");
  return idx > 0 && idx < name.length - 1 ? name.slice(idx + 1).toLowerCase() : "";
}

export function baseName(path) {
  const s = String(path ?? "").replace(/[\\/]+$/, "");
  const i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return i >= 0 ? s.slice(i + 1) : s;
}

export function parentDir(rel) {
  const s = String(rel ?? "").replace(/\/+$/, "");
  const i = s.lastIndexOf("/");
  return i > 0 ? s.slice(0, i) : "";
}

export function joinPath(root, rel) {
  if (!root) return rel || "";
  if (!rel) return root;
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  const cleanRoot = root.endsWith("/") || root.endsWith("\\") ? root.slice(0, -1) : root;
  const cleanRel = sep === "\\" ? rel.replace(/\//g, "\\") : rel;
  return `${cleanRoot}${sep}${cleanRel}`;
}

export function isInsideRoot(root, rel) {
  if (!root || !rel) return false;
  if (rel.startsWith("/") || rel.startsWith("\\") || /^[A-Za-z]:/.test(rel)) return false;
  const parts = rel.split("/");
  return parts.every((p) => p && p !== "." && p !== "..");
}

export function validateEntryName(raw, { allowNested = false } = {}) {
  let s = String(raw ?? "").trim();
  if (!s) return { error: "Name cannot be empty" };
  if (s.includes("\0") || s.includes("\\")) return { error: "Invalid character in name" };
  if (s.startsWith("/")) return { error: "Cannot start with /" };
  s = s.replace(/\/+$/, "");
  if (!s) return { error: "Name cannot be empty" };
  const parts = s.split("/");
  if (!allowNested && parts.length > 1) return { error: "Slashes are not allowed here" };
  for (const part of parts) {
    if (!part) return { error: "Empty path segment" };
    if (part === "." || part === "..") return { error: "Relative segments (. or ..) are not allowed" };
    if (part === ".git") return { error: "Cannot touch .git" };
  }
  return { name: parts.join("/") };
}

export function fileCategory(path) {
  const ext = extOf(path);
  if (ext === "ipynb") return "notebook";
  if (MD_EXTS.has(ext)) return "md";
  if (ext === "svg") return "svg";
  if (IMAGE_KINDS[ext]) return "image";
  if (BINARY_EXTS.has(ext)) return "binary";
  return "text";
}

export function previewFormat(path) {
  switch (extOf(path)) {
    case "htm":
    case "html": return "html";
    case "yml":
    case "yaml": return "yaml";
    case "csv": return "csv";
    case "tsv": return "tsv";
    case "json": return "json";
    case "jsonl": return "jsonl";
    case "toml": return "toml";
    default: return null;
  }
}

export function imageKind(path) {
  return IMAGE_KINDS[extOf(path)] ?? null;
}

export function editorLanguage(path) {
  const ext = extOf(path);
  return LANG_MAP[ext] ?? (ext || "txt");
}

export function syntaxColors(t) {
  return {
    keyword: t.ansi5,
    string: t.ansi2,
    comment: t.dim,
    function: t.ansi4,
    type: t.ansi3,
    number: t.ansi1,
    constant: t.ansi6,
    boolean: t.ansi6,
    heading: t.ansi4,
    strong: t.foreground,
    emphasis: t.foreground,
    code: t.ansi2,
    quote: t.dim,
    list: t.ansi5,
    link: t.ansi4,
  };
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${Math.floor(n / 1024)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export const tooBigImage = (kind, bytes, dims) =>
  bytes > (kind === "svg" ? SVG_MAX : IMAGE_MAX) || (dims ? dims.width * dims.height > PIXELS_MAX : false);

export const imageFacts = (i) =>
  [i?.kind?.toUpperCase(), i?.width && i?.height && `${i.width} × ${i.height}`, i?.bytes != null ? formatBytes(i.bytes) : ""]
    .filter(Boolean)
    .join(" · ");

export function fitImage(w, h, maxW, maxH) {
  if (!w || !h || maxW <= 0 || maxH <= 0) return { width: 1, height: 1 };
  const k = Math.min(1, maxW / w, maxH / h);
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

export function pictureSize(pic, maxW, maxH) {
  const k = pic.kind === "svg" ? 8 : 1;
  return fitImage(pic.width * k, pic.height * k, maxW, maxH);
}

export function svgSize(text) {
  const tag = /<svg\b[^>]*>/i.exec(String(text ?? "").replace(/<!--[\s\S]*?-->/g, ""))?.[0];
  if (!tag) return null;
  const attr = (name) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
  const px = (v) => (/^\s*\d+(\.\d+)?(px)?\s*$/.test(v ?? "") ? parseFloat(v) : null);
  const w = px(attr("width")), h = px(attr("height"));
  if (w > 0 && h > 0) return { width: w, height: h };
  const box = (attr("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (box.length === 4 && box[2] > 0 && box[3] > 0) return { width: box[2], height: box[3] };
  return { width: 300, height: 150 };
}

export function copyName(path, mtime, bytes, kind) {
  let h = 0x811c9dc5;
  for (const ch of `${path}\0${mtime}\0${bytes}`) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return `${h.toString(36)}${Number(bytes || 0).toString(36)}.${kind === "jpeg" ? "jpg" : kind}`;
}

export function resolveMarkdownLink(href, existingPaths, fromPath) {
  const raw = String(href ?? "").trim();
  if (!raw || raw.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//")) return null;
  const clean = raw.split("#")[0].split("?")[0];
  if (!clean) return null;
  let decoded;
  try { decoded = decodeURIComponent(clean); } catch { decoded = clean; }
  const set = new Set(existingPaths ?? []);
  if (decoded.startsWith("/")) {
    const trimmed = decoded.slice(1);
    return set.has(trimmed) ? trimmed : null;
  }
  const base = parentDir(fromPath);
  const parts = (base ? base.split("/") : []).concat(decoded.split("/"));
  const out = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") {
      if (!out.length) return null;
      out.pop();
    } else {
      out.push(p);
    }
  }
  const candidate = out.join("/");
  return set.has(candidate) ? candidate : null;
}

// ── Zed Tab State Machine ────────────────────────────────────────────────────

export function openTab(state, path, { preview = true } = {}) {
  const tabs = [...(state?.tabs ?? [])];
  const idx = tabs.findIndex((t) => t.path === path);
  if (idx >= 0) {
    if (!preview && tabs[idx].preview) tabs[idx] = { ...tabs[idx], preview: false };
    return { tabs, active: path };
  }
  const entry = { path, preview: Boolean(preview), mdMode: "source", notebookMode: "source", svgMode: "preview", dirty: false };
  if (preview) {
    const prevIdx = tabs.findIndex((t) => t.preview && !t.dirty);
    if (prevIdx >= 0) {
      tabs[prevIdx] = entry;
      return { tabs, active: path };
    }
  }
  tabs.push(entry);
  return { tabs, active: path };
}

export function pinTab(state, path) {
  const tabs = (state?.tabs ?? []).map((t) => (t.path === path ? { ...t, preview: false } : t));
  return { tabs, active: state?.active ?? null };
}

export function closeTab(state, path) {
  const oldTabs = state?.tabs ?? [];
  const idx = oldTabs.findIndex((t) => t.path === path);
  if (idx < 0) return { tabs: oldTabs, active: state?.active ?? null };
  const tabs = oldTabs.filter((t) => t.path !== path);
  let active = state?.active ?? null;
  if (active === path) active = tabs[idx]?.path ?? tabs[idx - 1]?.path ?? null;
  return { tabs, active };
}

export function renameTabs(state, oldPath, newPath, isDir = false) {
  const mapPath = (p) => {
    if (p === oldPath) return newPath;
    if (isDir && p.startsWith(`${oldPath}/`)) return `${newPath}${p.slice(oldPath.length)}`;
    return p;
  };
  const tabs = (state?.tabs ?? []).map((t) => ({ ...t, path: mapPath(t.path) }));
  const active = state?.active ? mapPath(state.active) : null;
  return { tabs, active };
}

export function dropDeletedTabs(state, targetPath, isDir = false) {
  const matches = (p) => p === targetPath || (isDir && p.startsWith(`${targetPath}/`));
  const oldTabs = state?.tabs ?? [];
  const removed = oldTabs.filter((t) => matches(t.path));
  let next = { tabs: [...oldTabs], active: state?.active ?? null };
  for (const r of removed) next = closeTab(next, r.path);
  return { state: next, removed };
}

export function serializeSession(folders, tabState) {
  return {
    folders: [...(folders ?? [])],
    active: tabState?.active ?? null,
    tabs: (tabState?.tabs ?? []).map((t) => ({
      path: t.path,
      preview: Boolean(t.preview),
      mdMode: t.mdMode ?? "source",
      notebookMode: t.notebookMode ?? "source",
      svgMode: t.svgMode ?? "preview",
    })),
  };
}

export function deserializeSession(raw) {
  if (!raw || typeof raw !== "object") return { folders: [], tabs: [], active: null };
  const folders = Array.isArray(raw.folders) ? raw.folders.filter((f) => typeof f === "string") : [];
  const tabs = Array.isArray(raw.tabs)
    ? raw.tabs
        .filter((t) => t && typeof t.path === "string" && t.path.length > 0)
        .map((t) => ({
          path: t.path,
          preview: Boolean(t.preview),
          mdMode: ["source", "split", "preview"].includes(t.mdMode) ? t.mdMode : "source",
          notebookMode: ["source", "split", "preview"].includes(t.notebookMode) ? t.notebookMode : "source",
          svgMode: ["preview", "source"].includes(t.svgMode) ? t.svgMode : "preview",
          dirty: false,
        }))
    : [];
  const active = typeof raw.active === "string" && tabs.some((t) => t.path === raw.active) ? raw.active : tabs[0]?.path ?? null;
  return { folders, tabs, active };
}

// ── Tree Flattening & Filtering ──────────────────────────────────────────────

export function flattenTree(entriesMap, expandedSet, marks, root, query = "", totalLimit = 5000) {
  const out = [];
  const q = String(query ?? "").trim().toLowerCase();

  if (q) {
    const walkFilter = (prefix, depth) => {
      if (out.length >= totalLimit || depth > 40) return;
      for (const entry of entriesMap.get(prefix) ?? []) {
        if (out.length >= totalLimit) break;
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        const mark = marks?.[joinPath(root, path)] ?? null;
        if (!entry.dir && (entry.name.toLowerCase().includes(q) || path.toLowerCase().includes(q))) {
          out.push({ path, name: entry.name, dir: false, depth: 0, open: false, mark });
        }
        if (entry.dir) walkFilter(path, depth + 1);
      }
    };
    walkFilter("", 0);
    return out;
  }

  const walk = (prefix, depth) => {
    if (out.length >= totalLimit || depth > 40) return;
    for (const entry of entriesMap.get(prefix) ?? []) {
      if (out.length >= totalLimit) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const open = Boolean(entry.dir && expandedSet.has(path));
      const mark = marks?.[joinPath(root, path)] ?? null;
      out.push({ path, name: entry.name, dir: Boolean(entry.dir), depth, open, mark });
      if (entry.dir && open) walk(path, depth + 1);
    }
  };
  walk("", 0);
  return out;
}

export function operationTargets(rows, markedPaths, lead) {
  if (!markedPaths.size) {
    const row = lead && rows.find((item) => !item.isRoot && item.path === lead);
    return row ? [row] : [];
  }
  const selected = rows.filter((row) => row.path && !row.isRoot && markedPaths.has(row.path));
  const folders = new Set(selected.filter((row) => row.dir).map((row) => row.path));
  if (!folders.size) return selected;
  return selected.filter((row) => {
    for (let parent = parentDir(row.path); parent; parent = parentDir(parent)) {
      if (folders.has(parent)) return false;
    }
    return true;
  });
}

// ── OS External Open / Reveal Commands ───────────────────────────────────────

const psEscape = (s) => String(s ?? "").replace(/['‘’‚‛]/g, "$&$&");

export function toWindowsPath(p) {
  let s = String(p ?? "");
  const mnt = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(s);
  if (mnt) {
    const rest = (mnt[2] ?? "").replace(/\//g, "\\");
    s = `${mnt[1].toUpperCase()}:\\${rest}`;
  } else if (/^[A-Za-z]:[\\/]/.test(s) || /^\\\\/.test(s)) {
    s = s.replace(/\//g, "\\");
  }
  if (/^[A-Za-z]:\\+$/.test(s)) return `${s[0]}:\\`;
  return s.replace(/\\+$/, "");
}

export function defaultAppCommand(fullPath, { platform = "linux", wsl = false } = {}) {
  if (platform === "macos") return { cmd: "open", args: ["--", fullPath] };
  if (platform === "windows" && wsl) {
    return {
      cmd: "sh",
      args: ["-c", 'w=$(wslpath -w -- "$1") && cmd.exe /c start "" "$w"', "open-default", fullPath],
    };
  }
  if (platform === "windows") {
    return {
      cmd: "powershell",
      args: ["-NoProfile", "-Command", `& { param($p) Start-Process -FilePath $p } '${psEscape(fullPath)}'`],
    };
  }
  return { cmd: "xdg-open", args: [fullPath] };
}

export function revealCommand(fullPath, { platform = "linux", wsl = false, isDir = false } = {}) {
  if (platform === "macos") return { cmd: "open", args: isDir ? ["--", fullPath] : ["-R", fullPath] };
  if (platform === "windows" && wsl) {
    const argExpr = isDir ? '([char]34 + $p + [char]34)' : '("/select," + [char]34 + $p + [char]34)';
    const psCmd = `$p = $env:REVEAL_TARGET; Start-Process -FilePath explorer.exe -ArgumentList ${argExpr} -ErrorAction Stop`;
    const exCmd = isDir ? '"$ex" "$w" </dev/null' : '"$ex" /select, "$w" </dev/null';
    const script = [
      'p=$1',
      'case "$p" in',
      '  [A-Za-z]:[/\\\\]*|\\\\\\\\*) w=$(printf "%s" "$p" | tr "/" "\\\\") ;;',
      '  *) w=$(wslpath -w -- "$p") || exit 1 ;;',
      'esac',
      'case "$w" in',
      '  [A-Za-z]:\\\\) ;;',
      '  *) while [ "${w%\\\\}" != "$w" ]; do w=${w%\\\\}; done ;;',
      'esac',
      'ps=$(command -v powershell.exe 2>/dev/null || true)',
      '[ -n "$ps" ] || [ ! -x /mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe ] || ps=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      'if [ -n "$ps" ]; then',
      `  REVEAL_TARGET="$w" WSLENV="\${WSLENV:+\$WSLENV:}REVEAL_TARGET" "$ps" -NoProfile -NonInteractive -InputFormat None -Command '${psCmd}' </dev/null`,
      'else',
      '  ex=$(command -v explorer.exe 2>/dev/null || printf "%s" /mnt/c/Windows/explorer.exe)',
      `  ${exCmd}; rc=$?; [ "$rc" -le 1 ]`,
      'fi',
    ].join("\n");
    return { cmd: "sh", args: ["-c", script, "reveal", fullPath] };
  }
  if (platform === "windows") {
    const winPath = toWindowsPath(fullPath);
    const argExpr = isDir ? '([char]34 + $p + [char]34)' : '("/select," + [char]34 + $p + [char]34)';
    return {
      cmd: "powershell",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-InputFormat",
        "None",
        "-Command",
        `& { param($p) Start-Process -FilePath explorer.exe -ArgumentList ${argExpr} -ErrorAction Stop } '${psEscape(winPath)}'`,
      ],
    };
  }
  const target = isDir ? fullPath : parentDir(fullPath) || "/";
  return { cmd: "xdg-open", args: [target] };
}

// ── File Tree Clipboard, Naming, Shortcuts & History ─────────────────────────

export const HISTORY_LIMIT = 50;

export function splitName(name, isDir = false) {
  const s = String(name ?? "");
  if (isDir) return { stem: s, ext: "" };
  const idx = s.lastIndexOf(".");
  if (idx <= 0) return { stem: s, ext: "" };
  return { stem: s.slice(0, idx), ext: s.slice(idx) };
}

export function nextCopyName(name, existingNames, isDir = false, { allowOriginal = false } = {}) {
  const existing = existingNames instanceof Set ? existingNames : new Set(existingNames ?? []);
  if (allowOriginal && !existing.has(name)) return name;
  const { stem, ext } = splitName(name, isDir);
  const base = stem.replace(/ copy(?: \d+)?$/, "");
  const first = `${base} copy${ext}`;
  if (!existing.has(first)) return first;
  for (let n = 2; ; n++) {
    const candidate = `${base} copy ${n}${ext}`;
    if (!existing.has(candidate)) return candidate;
  }
}

export function isDescendantOrSame(ancestorRel, candidateRel) {
  if (candidateRel == null) return false;
  const a = String(ancestorRel ?? "").replace(/^\/+|\/+$/g, "");
  const c = String(candidateRel).replace(/^\/+|\/+$/g, "");
  if (!a) return true;
  return c === a || c.startsWith(`${a}/`);
}

export function shortcutHint(action, platform = "linux") {
  const mac = platform === "macos";
  switch (action) {
    case "open": return "↵";
    case "cut": return mac ? "⌘X" : "Ctrl+X";
    case "copy": return mac ? "⌘C" : "Ctrl+C";
    case "duplicate": return mac ? "⌘D" : "Ctrl+D";
    case "paste": return mac ? "⌘V" : "Ctrl+V";
    case "undo": return mac ? "⌘Z" : "Ctrl+Z";
    case "redo": return mac ? "⇧⌘Z" : "Ctrl+Shift+Z";
    case "copyPath": return mac ? "⌥⌘C" : "Ctrl+Alt+C";
    case "copyRelPath": return mac ? "⇧⌥⌘C" : "Ctrl+Alt+Shift+C";
    case "rename": return "F2";
    case "trash": return mac ? "⌘⌫" : "Del";
    case "deletePermanent": return mac ? "⇧⌘⌫" : "Shift+Del";
    default: return "";
  }
}

export function normalizeTreeKey(e) {
  const ks = String(e?.keystroke ?? "").toLowerCase();
  const mods = e?.modifiers ?? {};
  let primary = Boolean(mods.platform || mods.control);
  let alt = Boolean(mods.alt);
  let shift = Boolean(mods.shift);
  let key = String(e?.key ?? "").toLowerCase();

  if (ks) {
    const parts = ks.split("-");
    const last = parts.pop();
    for (const m of parts) {
      if (m === "cmd" || m === "ctrl" || m === "platform" || m === "control") primary = true;
      else if (m === "alt" || m === "option") alt = true;
      else if (m === "shift") shift = true;
    }
    if (last && !key) key = last;
    else if (last) key = last;
  }
  return { primary, alt, shift, key };
}

export function createHistory() {
  return { undo: [], redo: [] };
}

export function pushHistory(hist, entry, limit = HISTORY_LIMIT) {
  const evicted = hist.redo.splice(0, hist.redo.length);
  hist.undo.push(entry);
  while (hist.undo.length > limit) {
    evicted.push(hist.undo.shift());
  }
  return { evicted };
}

export function historyLabel(entry) {
  switch (entry?.kind) {
    case "create-file": return "New File";
    case "create-folder": return "New Folder";
    case "rename": return "Rename";
    case "move": return "Move";
    case "import": return entry.label || "Copy";
    case "batch": return entry.label;
    case "trash": return "Trash";
    default: return "";
  }
}

export function saveWorkspaceDrafts(drafts, key, tabState, tabData) {
  if (!key || !tabData) return;
  const dirtyTabs = new Set((tabState?.tabs ?? []).filter((t) => t.dirty).map((t) => t.path));
  let map = drafts.get(key);
  for (const [path, data] of tabData.entries()) {
    if (!data?.editor) continue;
    const text = data.editor.value?.() ?? data.draft;
    const isDirty = dirtyTabs.has(path) || (text !== undefined && text !== data.savedText);
    if (isDirty) {
      if (!map) {
        map = new Map();
        drafts.set(key, map);
      }
      map.set(path, { draft: text, savedText: data.savedText ?? "" });
    } else if (map) {
      map.delete(path);
    }
  }
  if (map && map.size === 0) drafts.delete(key);
}

export function takeWorkspaceDraft(drafts, key, path) {
  const map = drafts?.get(key);
  if (!map) return null;
  const draft = map.get(path) ?? null;
  if (draft) {
    map.delete(path);
    if (map.size === 0) drafts.delete(key);
  }
  return draft;
}
