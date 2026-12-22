import { parseAllDocuments, isMap, isSeq, isAlias, isScalar, parseToml } from "./preview-parsers.js";

const TABLE_ROWS = 25;
const TABLE_COLUMNS = 8;

function bounds(page, total, size) {
  const start = Math.min(Math.max(0, page), Math.max(0, Math.ceil(total / size) - 1)) * size;
  return { start, end: Math.min(start + size, total), total };
}

function scanDelimited(text, delimiter, start, onRow, onCell, maxColumns = Infinity) {
  let pos = start, line = 1;
  while (pos < text.length) {
    const rowStart = pos;
    let column = 0;
    for (;;) {
      const field = pos;
      const quoted = text[pos] === '"';
      if (quoted) {
        const opening = line;
        pos++;
        for (;;) {
          if (pos === text.length) return opening;
          const c = text[pos++];
          if (c === '"') {
            if (text[pos] !== '"') break;
            pos++;
          } else if (c === "\n" || c === "\r") {
            if (c === "\r" && text[pos] === "\n") pos++;
            line++;
          }
        }
        const next = text[pos];
        if (next !== undefined && next !== delimiter && next !== "\r" && next !== "\n") return line;
      } else {
        for (; pos < text.length; pos++) {
          const c = text[pos];
          if (c === delimiter || c === "\n" || c === "\r") break;
          if (c === '"') return line;
        }
      }
      onCell?.(column, field, pos, quoted);
      column++;
      if (column >= maxColumns) return null;
      if (text[pos] === delimiter) { pos++; continue; }
      if (onRow?.(rowStart, column) === false) return null;
      if (text[pos] === "\r" && text[pos + 1] === "\n") pos++;
      pos++;
      line++;
      break;
    }
  }
  return null;
}

export function indexDelimited(text, delimiter) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text.length) return { kind: "empty" };
  const offsets = [];
  let columns = 0;
  const line = scanDelimited(text, delimiter, 0, (start, count) => {
    offsets.push(start);
    columns = Math.max(columns, count);
  });
  return line ? { kind: "invalid", format: delimiter === "," ? "csv" : "tsv", line }
    : { kind: "table", text, delimiter, offsets, columns };
}

export function tablePage(index, rowPage, columnPage, headers) {
  const { offsets, text, delimiter } = index;
  const columns = bounds(columnPage, index.columns, TABLE_COLUMNS);
  const rows = bounds(rowPage, offsets.length - Number(headers), TABLE_ROWS);
  function read(row) {
    const fields = Array(columns.end - columns.start).fill("");
    scanDelimited(text, delimiter, offsets[row], () => false, (col, start, end, quoted) => {
      if (col < columns.start) return;
      fields[col - columns.start] = quoted ? text.slice(start + 1, end - 1).replaceAll('""', '"') : text.slice(start, end);
    }, columns.end);
    return fields;
  }
  const labels = headers ? read(0) : Array(columns.end - columns.start).fill("");
  for (let i = 0; i < labels.length; i++) labels[i] ||= `Column ${columns.start + i + 1}`;
  const values = [];
  for (let i = rows.start; i < rows.end; i++) values.push(read(i + Number(headers)));
  return { rows, columns, labels, values };
}

export function delimitedPreview(text, delimiter, state) {
  const index = indexDelimited(text, delimiter);
  if (index.kind !== "table") return index;
  const model = { kind: "table", current: null };
  model.update = () => {
    model.current = tablePage(index, state.rowPage ?? 0, state.columnPage ?? 0, state.headers);
  };
  model.update();
  return model;
}

const MAX_DEPTH = 128;
const TREE_ROWS = 50;
const RECORDS = 25;
const complex = () => ({ kind: "complex" });
const empty = () => ({ kind: "empty" });
const invalid = (format, line, column) => ({ kind: "invalid", format, line, column });

function jsonTooDeep(text) {
  let quoted = false, depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted) {
      if (c === "[" || c === "{") {
        if (++depth > MAX_DEPTH) return true;
      } else if (c === "]" || c === "}") depth = Math.max(0, depth - 1);
    }
  }
  return false;
}

function jsonError(error, text) {
  const message = String(error?.message ?? "");
  const location = /line (\d+)(?: column (\d+))?/i.exec(message);
  if (location) return invalid("json", +location[1], Number(location[2]) || undefined);
  const position = /position (\d+)/i.exec(message);
  if (!position) return invalid("json");
  const before = text.slice(0, +position[1]).split(/\r\n|\n|\r/);
  return invalid("json", before.length, before.at(-1).length + 1);
}

function yamlTooDeep(docs) {
  for (const { contents } of docs) {
    if (!isMap(contents) && !isSeq(contents)) continue;
    const stack = [{ node: contents, i: 0 }];
    while (stack.length) {
      if (stack.length > MAX_DEPTH) return true;
      const top = stack.at(-1);
      if (top.i === top.node.items.length) {
        stack.pop();
        continue;
      }
      const entry = top.node.items[top.i++];
      const child = isMap(top.node) ? entry.value : entry;
      if (isMap(child) || isSeq(child)) stack.push({ node: child, i: 0 });
    }
  }
  return false;
}

function describe(value, yaml, cache) {
  if (value !== null && typeof value === "object") {
    const known = cache.get(value);
    if (known) return known;
    let node;
    if (yaml) {
      if (isAlias(value)) node = { type: "alias", text: `*${value.source}` };
      else if (isMap(value)) node = {
        type: "Object", count: value.items.length,
        child: (i) => {
          const { key, value: entry } = value.items[i];
          return [String(key?.value ?? ""), entry];
        },
      };
      else if (isSeq(value)) node = { type: "Array", count: value.items.length, child: (i) => [`${i}`, value.items[i]] };
      else return describe(isScalar(value) ? value.value : null, false, cache);
    } else if (Array.isArray(value)) {
      node = { type: "Array", count: value.length, child: (i) => [`${i}`, value[i]] };
    } else if (value instanceof Date) {
      node = { type: "date/time", text: value.toISOString() };
    } else {
      const keys = Object.keys(value);
      node = { type: "Object", count: keys.length, child: (i) => [keys[i], value[keys[i]]] };
    }
    cache.set(value, node);
    return node;
  }
  const type = value == null ? "null" : typeof value;
  return { type, text: type === "string" ? JSON.stringify(value) : value == null ? "null" : String(value) };
}

function tree(value, yaml = false, docs = null) {
  const cache = new WeakMap();
  const node = (entry) => describe(entry, yaml, cache);
  const root = docs ? { type: "Documents", count: docs.length, child: (i) => [`Document ${i + 1}`, docs[i].contents] }
    : node(value);
  return { kind: "tree", root, node };
}

export function parseStructured(format, text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text.trim()) return empty();
  try {
    if (format === "json") return jsonTooDeep(text) ? complex() : tree(JSON.parse(text));
    if (format === "jsonl") {
      const lines = [];
      let start = 0, line = 1;
      for (let i = 0; i <= text.length; i++) {
        if (i < text.length && text[i] !== "\r" && text[i] !== "\n") continue;
        if (text.slice(start, i).trim()) lines.push([start, i, line]);
        if (text[i] === "\r" && text[i + 1] === "\n") i++;
        start = i + 1;
        line++;
      }
      return lines.length ? { kind: "records", lines, text } : empty();
    }
    if (format === "yaml") {
      const docs = parseAllDocuments(text, { version: "1.2", schema: "core", stringKeys: true,
        resolveKnownTags: false, merge: false, intAsBigInt: true });
      for (const doc of docs) {
        if (doc.errors.length) {
          const pos = doc.errors[0].linePos?.[0];
          return invalid(format, pos?.line, pos?.col);
        }
      }
      if (!docs.length) return empty();
      if (yamlTooDeep(docs)) return complex();
      return docs.length === 1 ? tree(docs[0].contents, true) : tree(null, true, docs);
    }
    return tree(parseToml(text, { integersAsBigInt: "asNeeded", useLegacyDate: true, unsafeKeyBehaviour: "throw", maxDepth: MAX_DEPTH }));
  } catch (error) {
    if (error instanceof RangeError || /stack overflow|excessively nested/i.test(error?.message ?? "")) return complex();
    if (format === "json") return jsonError(error, text);
    return invalid(format, error?.line, error?.column);
  }
}

// Index only open branches. Closed sibling runs can be counted without visiting
// their values; only the requested window is materialized into display rows.
export function treePage(model, expanded, page) {
  const { root, node } = model;
  if (!root.count) {
    return { rows: [{ ...root, id: "root", depth: 0 }], range: bounds(0, 1, TREE_ROWS) };
  }
  const open = new Map();
  for (const path of expanded) {
    const split = path.lastIndexOf("/");
    const parent = path.slice(0, split);
    const index = Number(path.slice(split + 1));
    const siblings = open.get(parent);
    if (siblings) siblings.push(index);
    else open.set(parent, [index]);
  }
  for (const siblings of open.values()) siblings.sort((a, b) => a - b);
  function windowAt(start) {
    const rows = [];
    const frame = (container, id, depth) => ({ container, id, depth, i: 0, j: 0, branches: open.get(id) ?? [] });
    const stack = [frame(root, "", 0)];
    let total = 0;
    const append = (parent, first, end) => {
      const count = end - first;
      const from = first + Math.max(0, start - total);
      const to = first + Math.min(count, start + TREE_ROWS - total);
      for (let i = from; i < to; i++) {
        const [label, value] = parent.container.child(i);
        const desc = node(value);
        rows.push({ ...desc, id: `${parent.id}/${i}`, label, depth: parent.depth });
      }
      total += count;
    };
    while (stack.length) {
      const top = stack.at(-1);
      const next = top.branches[top.j];
      if (next === undefined || next >= top.container.count) {
        append(top, top.i, top.container.count);
        stack.pop();
        continue;
      }
      append(top, top.i, next + 1);
      top.i = next + 1;
      top.j++;
      const desc = node(top.container.child(next)[1]);
      if (desc.count) stack.push(frame(desc, `${top.id}/${next}`, top.depth + 1));
    }
    return { rows, total };
  }
  const start = Math.max(0, page) * TREE_ROWS;
  let { rows, total } = windowAt(start);
  const range = bounds(page, total, TREE_ROWS);
  if (range.start !== start) ({ rows } = windowAt(range.start));
  return { rows, range };
}

export function recordsPage(model, page) {
  const range = bounds(page, model.lines.length, RECORDS);
  const records = [];
  for (let i = range.start; i < range.end; i++) {
    const [start, end, line] = model.lines[i];
    // A BOM is special only at the start of the document, not at each record.
    const source = model.text.slice(start, end);
    let value;
    try { value = jsonTooDeep(source) ? complex() : tree(JSON.parse(source)); }
    catch { value = invalid("json", line); }
    records.push({ line, value });
  }
  return { records, range };
}

export function structuredPreview(format, text, state) {
  const model = parseStructured(format, text);
  if (model.kind === "tree") {
    state.expanded ??= new Set();
    model.update = () => {
      model.current = treePage(model, state.expanded, state.page ?? 0);
      state.page = model.current.range.start / TREE_ROWS;
    };
    model.update();
  } else if (model.kind === "records") {
    state.recordTrees ??= new Map();
    model.update = () => {
      model.current = recordsPage(model, state.page ?? 0);
      for (const record of model.current.records) {
        const saved = state.recordTrees.get(record.line);
        if (saved?.open && record.value.kind === "tree") updateRecord(record, saved);
      }
    };
    model.update();
  }
  return model;
}

export function updateRecord(record, state) {
  record.current = treePage(record.value, state.expanded, state.page);
  state.page = record.current.range.start / TREE_ROWS;
}
