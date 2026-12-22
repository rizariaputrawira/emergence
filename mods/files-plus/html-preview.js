import { HtmlParser } from "./preview-parsers.js";
import { imageKind, isInsideRoot, parentDir } from "./lib.js";

const ALLOWED = new Set("h1 h2 h3 h4 h5 h6 p br hr strong b em i ul ol li blockquote pre code".split(" "));
const STRUCTURAL = new Set("address article aside body caption dd details dialog div dl dt fieldset figcaption figure footer form header main nav section summary table tbody td th thead tr".split(" "));
const DROP = new Set("head script style template iframe embed object svg math audio video picture source track canvas noscript".split(" "));
const VOID = new Set(["br", "hr"]);
const TEXT_PAGE = 32768;
const HTML_PAGE = 65536;
const IMAGE_PAGE = 12;

export function htmlImagePath(src, path) {
  if (!src || /[\x00-\x1f\x7f-\x9f]/.test(src)) return null;
  let decoded;
  try { decoded = decodeURIComponent(src.split(/[?#]/, 1)[0]); } catch { return null; }
  if (!decoded || decoded.startsWith("/") || /[\\:\x00-\x1f\x7f-\x9f]/.test(decoded)) return null;
  const parent = parentDir(path);
  const parts = parent ? parent.split("/") : [];
  for (const part of decoded.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  const rel = parts.join("/");
  const kind = imageKind(rel);
  return ["png", "jpeg", "gif", "webp"].includes(kind) && isInsideRoot("/", rel) ? rel : null;
}

const escapeText = (s) => s.replace(/[&<>]/g, (c) => c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;");

export function htmlBlocks(text, path) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const pages = [], stack = [], active = [], emitted = [];
  let page = [], fragment = "", decoded = 0, markup = 0, images = 0, suppressed = 0, lineBreak = false;
  function flush() {
    if (!fragment) return;
    while (emitted.length) fragment += `</${emitted.pop()}>`;
    page.push({ html: fragment });
    fragment = "";
  }
  function nextPage() {
    flush();
    if (page.length) pages.push(page);
    page = [];
    decoded = markup = images = 0;
    lineBreak = false;
  }
  function add(html) {
    let common = 0;
    while (common < emitted.length && emitted[common] === active[common]) common++;
    while (emitted.length > common) fragment += `</${emitted.pop()}>`;
    if (lineBreak && fragment) fragment += "<br>";
    lineBreak = false;
    for (let i = common; i < active.length; i++) {
      emitted.push(active[i]);
      fragment += `<${active[i]}>`;
    }
    fragment += html;
    markup = fragment.length;
  }
  const complex = {};
  const parser = new HtmlParser({
    onopentag(tag, attrs) {
      if (stack.length >= 128) throw complex;
      const drop = DROP.has(tag);
      stack.push(drop);
      if (drop) suppressed++;
      if (suppressed) return;
      if (tag === "img") {
        if (images >= IMAGE_PAGE || decoded >= TEXT_PAGE) nextPage();
        flush();
        page.push({ src: htmlImagePath(attrs.src, path), alt: attrs.alt ?? "" });
        images++;
        lineBreak = false;
      } else if (VOID.has(tag)) {
        if (images >= IMAGE_PAGE || decoded >= TEXT_PAGE || markup >= HTML_PAGE) nextPage();
        add(`<${tag}>`);
      } else if (ALLOWED.has(tag)) active.push(tag);
      else if (STRUCTURAL.has(tag)) lineBreak = true;
    },
    onclosetag(tag) {
      const drop = stack.pop();
      if (drop) { suppressed--; return; }
      if (suppressed) return;
      if (ALLOWED.has(tag) && !VOID.has(tag)) active.pop();
      else if (STRUCTURAL.has(tag)) lineBreak = true;
    },
    ontext(value) {
      if (suppressed || !value) return;
      if (!fragment && !active.some((tag) => tag === "pre" || tag === "code") && !value.trim()) return;
      let start = 0;
      while (start < value.length) {
        if (images >= IMAGE_PAGE || decoded >= TEXT_PAGE || markup >= HTML_PAGE) nextPage();
        const budget = Math.min(TEXT_PAGE - decoded, HTML_PAGE - markup);
        let end = start, bytes = 0;
        while (end < value.length) {
          const cp = value.codePointAt(end);
          const size = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
          if (bytes + size > budget) break;
          bytes += size;
          end += size === 4 ? 2 : 1;
        }
        if (end === start) { nextPage(); continue; }
        add(escapeText(value.slice(start, end)));
        decoded += bytes;
        start = end;
      }
    },
  });
  try { parser.end(text); } catch (err) { if (err === complex) return { kind: "complex" }; throw err; }
  nextPage();
  return pages.length ? { kind: "html", pages } : { kind: "empty" };
}
