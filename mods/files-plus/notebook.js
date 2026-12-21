// Read-only nbformat 4 preview. Only saved plain text and PNG/JPEG output are rendered;
// MIME bundles are data, not instructions to a kernel, browser, or widget renderer.
import { mkdir, unlink, writeFile } from "fs/promises";

export const NOTEBOOK_LIMIT = 4 * 1048576;
const MAX_CELLS = 40;
const MAX_OUTPUTS = 40;
const MAX_TEXT = 32000;
const MAX_BLOCK = 4000;
const MAX_PIXELS = 16e6;
const PLOT_DIR = "data/files-plus/pictures";
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const lines = (value) => typeof value === "string" ? value
  : Array.isArray(value) && value.every((s) => typeof s === "string") ? value.join("") : null;
const ansi = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const note = (text) => ({ kind: "note", text });

export function notebookTooLarge(raw) {
  if (raw.length > NOTEBOOK_LIMIT) return true;
  if (raw.length * 3 <= NOTEBOOK_LIMIT) return false;
  let bytes = 0;
  for (const ch of raw) {
    const cp = ch.codePointAt(0);
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (bytes > NOTEBOOK_LIMIT) return true;
  }
  return false;
}

export function parseNotebook(raw) {
  let book;
  try { book = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw); } catch { return null; }
  if (book?.nbformat !== 4 || !Array.isArray(book.cells)) return null;

  let textLeft = MAX_TEXT, outputsLeft = MAX_OUTPUTS, more = book.cells.length > MAX_CELLS;
  const clip = (text) => {
    const take = Math.min(MAX_BLOCK, textLeft, text.length);
    textLeft -= take;
    if (take === text.length) return text;
    more = true;
    return take ? `${text.slice(0, take)}\n…` : "…";
  };
  const cells = [];
  for (const cell of book.cells.slice(0, MAX_CELLS)) {
    const kind = cell?.cell_type, source = lines(cell?.source);
    if (!["markdown", "code", "raw"].includes(kind) || source === null) return null;
    const previewSource = clip(source);
    const outputs = [];
    const saved = kind === "code" && Array.isArray(cell.outputs) ? cell.outputs : [];
    for (const output of saved) {
      if (!outputsLeft) { more = true; break; }
      outputsLeft--;
      let text = null, label = "Output";
      if (output?.output_type === "stream") {
        text = lines(output.text);
        label = output.name === "stderr" ? "stderr" : "stdout";
      } else if (output?.output_type === "error") {
        text = Array.isArray(output.traceback) && output.traceback.every((s) => typeof s === "string")
          ? output.traceback.join("\n") : `${lines(output.ename) ?? "Error"}: ${lines(output.evalue) ?? ""}`;
        label = "Error";
      } else if (output?.output_type === "display_data" || output?.output_type === "execute_result") {
        const data = output.data;
        const png = lines(data?.["image/png"]), jpeg = png ? null : lines(data?.["image/jpeg"]);
        text = lines(data?.["text/plain"]);
        if (png || jpeg) {
          outputs.push({ kind: "plot", format: png ? "png" : "jpeg", encoded: png || jpeg, fallback: text === null ? null : clip(text) });
          continue;
        }
      }
      outputs.push(text === null ? note("Unsupported saved output") : { kind: "text", label, text: clip(text.replace(ansi, "")) });
    }
    const count = cell.execution_count;
    cells.push({ kind, source: previewSource, count: Number.isSafeInteger(count) && count >= 0 ? count : null, outputs });
  }
  return { cells, more };
}

function decodePlot(encoded) {
  const text = encoded.replace(/[\t\n\r ]/g, "");
  if (!text || text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const bytes = new Uint8Array(text.length / 4 * 3 - (text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0));
  for (let i = 0, j = 0; i < text.length; i += 4) {
    const a = BASE64.indexOf(text[i]), b = BASE64.indexOf(text[i + 1]);
    const c = BASE64.indexOf(text[i + 2]), d = BASE64.indexOf(text[i + 3]);
    bytes[j++] = a << 2 | b >> 4;
    if (j < bytes.length) bytes[j++] = b << 4 | c >> 2;
    if (j < bytes.length) bytes[j++] = c << 6 | d;
  }
  return bytes;
}

function plotSize(bytes, kind) {
  if (!bytes) return null;
  const view = new DataView(bytes.buffer);
  if (kind === "png") {
    if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
        view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return null;
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let i = 2; i + 3 < bytes.length;) {
    if (bytes[i++] !== 0xff) break;
    const marker = bytes[i++];
    if (marker === 0xff) { i--; continue; }
    if (marker === 0xda || marker === 0xd9) break;
    const length = view.getUint16(i);
    if (length < 2 || i + length > bytes.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8)
      return { width: view.getUint16(i + 5), height: view.getUint16(i + 3) };
    i += length;
  }
  return null;
}

// Herdr's image widget reads from appHome, including when the notebook is on SSH.
// Fresh names isolate previews from concurrent opens and Herdr's image cache.
export async function prepareNotebookPlots(book, home) {
  const copies = [];
  const dir = `${home}/${PLOT_DIR}`;
  let prefix, pixelsLeft = MAX_PIXELS;
  for (const cell of book.cells) {
    for (const [i, plot] of cell.outputs.entries()) {
      if (plot.kind !== "plot") continue;
      const fallback = plot.fallback === null ? note("Saved plot unavailable") : { kind: "text", label: "Output", text: plot.fallback };
      cell.outputs[i] = fallback;
      const bytes = decodePlot(plot.encoded), dims = plotSize(bytes, plot.format);
      const pixels = dims ? dims.width * dims.height : 0;
      if (!pixels || pixels > pixelsLeft) continue;
      let copy;
      try {
        if (!prefix) {
          await mkdir(dir, { recursive: true });
          prefix = `notebook-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        }
        const name = `${prefix}-${copies.length}.${plot.format}`;
        copy = `${dir}/${name}`;
        await writeFile(copy, bytes);
        copies.push(copy);
        pixelsLeft -= pixels;
        cell.outputs[i] = { kind: "image", image: { ...dims, kind: plot.format, src: `${PLOT_DIR}/${name}` } };
      } catch {
        if (copy) await unlink(copy).catch(() => {});
      }
    }
  }
  return { ...book, copies };
}

export async function dropNotebookPlots(book) {
  if (book?.copies.length) await Promise.all(book.copies.map((p) => unlink(p).catch(() => {})));
}

export function notebookMarkdown(text, kind) {
  if (kind === "markdown") return text.replaceAll("![", "!\\["); // don't load notebook-authored image URLs
  // A fence longer than any run inside it keeps source and saved text literal.
  let length = 3;
  for (const [run] of text.matchAll(/`{3,}/g)) length = Math.max(length, run.length + 1);
  const fence = "`".repeat(length);
  return `${fence}\n${text}\n${fence}`;
}
