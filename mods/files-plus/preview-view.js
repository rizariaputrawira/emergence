import { div, image } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { BACKDROP, pictureSize } from "./lib.js";
import { updateRecord } from "./data-preview.js";

export function range(start, total, size) {
  return { start, end: Math.min(start + size, total), total };
}

export function pageControls(t, id, label, { start, end, total }, change) {
  const button = (name, delta, enabled) => div().id(`${id}-${name.toLowerCase()}`)
    .flex_none().px(6).py(2).rounded(4).role("button").accessibility_label(`${name} ${label.toLowerCase()}`)
    .text_color(enabled ? t.foreground : t.dim)
    .when(enabled, (b) => b.cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); change(delta, cx); }))
    .child(name);
  return h_flex().flex_none().gap(6).items_center()
    .child(button("Previous", -1, start > 0))
    .child(`${label} ${total ? start + 1 : 0}–${end} of ${total}`)
    .child(button("Next", 1, end < total));
}

function drawTable({ t, model, state, width, scale, controls, content }) {
  const { rows, columns, labels, values } = model.current;
  function update(cx) {
    state.scroll = (state.scroll ?? 0) + 1;
    model.update();
    cx.notify();
  }
  controls
    .child(pageControls(t, "table-rows", "Rows", rows, (delta, cx) => {
      state.rowPage = (state.rowPage ?? 0) + delta;
      update(cx);
    }))
    .child(pageControls(t, "table-columns", "Columns", columns, (delta, cx) => {
      state.columnPage = (state.columnPage ?? 0) + delta;
      update(cx);
    }))
    .child(div().id("table-headers").flex_none().px(6).py(2).rounded(4).role("button")
      .accessibility_label(`First row as headers: ${state.headers ? "on" : "off"}`)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        state.headers = !state.headers;
        state.rowPage = 0;
        update(cx);
      }).child(`${state.headers ? "☑" : "☐"} First row as headers`));
  const cellWidth = Math.max(112 * scale, Math.min(240 * scale, (width - 26) / labels.length));
  const row = (fields, heading, i) => h_flex().flex_none().items_stretch().w(cellWidth * labels.length)
    .border_b(1).border_color(t.border)
    .when(heading || i % 2 === 1, (r) => r.bg(t.raised))
    .children(fields.map((field) => div().w(cellWidth).flex_none().px(7).py(4)
      .border_r(1).border_color(t.border).whitespace_normal()
      .when(heading, (cell) => cell.font_medium())
      .child(field)));
  const table = v_flex().flex_none().gap(0).child(row(labels, true, 0))
    .children(values.map((fields, i) => row(fields, false, i)));
  content.child(table);
  if (!values.length) content.child(div().text_color(t.muted).child("No data rows"));
}

const COMPLEX = "Preview too complex — use Source";
const summary = (row) => row.count === undefined ? row.text : `${row.type} (${row.count})`;

function disclosure(t, id, label, expanded, toggle) {
  return div().id(id).flex_none().px(4).role("button").cursor_pointer()
    .accessibility_label(`${expanded ? "Collapse" : "Expand"} ${label}`)
    .hover((s) => s.bg(t.hover)).rounded(4)
    .on_click((_e, cx) => { cx.stop_propagation(); toggle(cx); })
    .child(expanded ? "▾" : "▸");
}

function treeRows(t, current, id, state, content, update) {
  for (const row of current.rows) {
    const label = row.label === "" ? '""' : row.label;
    const line = h_flex().flex_none().min_w(0).items_start().gap(5).py(2)
      .pl(Math.min(row.depth, 7) * 12);
    if (row.count > 0) {
      line.child(disclosure(t, `${id}${row.id}`, label ?? row.type, state.expanded.has(row.id), (cx) => {
        if (!state.expanded.delete(row.id)) state.expanded.add(row.id);
        update(cx, false);
      }));
    }
    if (label !== undefined) line.child(div().max_w(180).whitespace_normal().font_medium().child(`${label}:`));
    content.child(line.child(div().flex_1().min_w(0).whitespace_normal()
      .text_color(row.count === undefined ? t.foreground : t.muted).child(summary(row))));
  }
}

function drawStructured({ t, model, state, controls, content }) {
  const refresh = (cx, scroll = true) => {
    if (scroll) state.scroll = (state.scroll ?? 0) + 1;
    model.update();
    cx.notify();
  };
  if (model.kind === "tree") {
    const { current } = model;
    if (current.range.total > 50) {
      controls.child(pageControls(t, "tree-page", "Entries", current.range, (delta, cx) => {
        state.page += delta;
        refresh(cx);
      }));
    }
    treeRows(t, current, "tree", state, content, refresh);
    return current.range.total > 50;
  }

  const { records, range: recordRange } = model.current;
  if (recordRange.total > 25) {
    controls.child(pageControls(t, "records-page", "Records", recordRange, (delta, cx) => {
      state.page = (state.page ?? 0) + delta;
      refresh(cx);
    }));
  }
  for (const record of records) {
    const id = `record-${record.line}`;
    const saved = state.recordTrees.get(record.line);
    const expanded = saved?.open === true;
    const row = h_flex().flex_none().gap(5).items_start().min_w(0);
    const card = v_flex().flex_none().min_w(0).gap(4).p(6).border_1().border_color(t.border).rounded(4);
    const root = record.value.root;
    if (!root) {
      row.child(div().text_color(t.muted).child(record.value.kind === "complex" ? `Line ${record.line}: ${COMPLEX}`
        : `Invalid JSON on line ${record.line}`));
    } else {
      if (root.count > 0) {
        row.child(disclosure(t, id, `line ${record.line}`, expanded, (cx) => {
          let entry = state.recordTrees.get(record.line);
          if (!entry) {
            entry = { expanded: new Set(), page: 0, open: false };
            state.recordTrees.set(record.line, entry);
          }
          entry.open = !entry.open;
          if (entry.open) updateRecord(record, entry);
          else record.current = null;
          cx.notify();
        }));
      }
      row.child(div().flex_none().font_medium().child(`Line ${record.line}`));
      row.child(div().flex_1().min_w(0).whitespace_normal().text_color(t.muted).child(summary(root)));
    }
    card.child(row);
    if (expanded && record.current) {
      const update = (cx) => { updateRecord(record, saved); cx.notify(); };
      const { current } = record;
      if (current.range.total > 50) {
        card.child(pageControls(t, `${id}-page`, "Entries", current.range, (delta, cx) => {
          saved.page += delta;
          update(cx);
          // Scroll only the record contents; keep this record and its pager visible.
          saved.scroll = (saved.scroll ?? 0) + 1;
        }));
      }
      const nested = v_flex().id(`${id}-scroll-${saved.scroll ?? 0}`).flex_none().min_w(0).max_h(380)
        .overflow_scrollbar().pl(12);
      treeRows(t, current, id, saved, nested, update);
      card.child(nested);
    }
    content.child(card);
  }
  return recordRange.total > 25;
}

export function renderPreview(t, model, state, width, scale) {
  const size = 13 * scale;
  const pane = v_flex().id("file-document-preview").flex_1().min_w(0).min_h(0)
    .text_size(size).text_color(t.foreground);
  const controls = h_flex().flex_none().flex_wrap().items_center().gap(8).px(12).py(6)
    .border_b(1).border_color(t.border).text_size(size);
  const content = v_flex().id(`file-preview-scroll-${state?.path ?? ""}-${state?.rev ?? 0}-${state?.scroll ?? 0}`).flex_1().min_h(0).min_w(0)
    .overflow_scrollbar().px(12).py(8).gap(6);
  if (model?.kind === "html") {
    const page = state.page ?? 0;
    if (model.pages.length > 1) {
      controls.child(pageControls(t, "html-page", "Pages", range(page, model.pages.length, 1),
        (delta, cx) => model.changePage(page + delta, cx)));
      pane.child(controls);
    }
    for (const [i, block] of model.pages[page].entries()) {
      if (block.html !== undefined) {
        content.child(TextView.html(`html-${state.path}-${state.rev}-${page}-${i}-${scale}`, block.html)
          .w_full().selectable(true).scrollable(false).on_link_click(() => {})
          .text_size(size).text_color(t.foreground));
      } else {
        const picture = state.images?.get(block.src);
        if (picture) {
          const fit = pictureSize(picture, Math.max(1, width - 30), 480);
          content.child(div().flex_none().w(fit.width).h(fit.height).rounded(4).overflow_hidden().bg(BACKDROP)
            .child(image(picture.src).w(fit.width).h(fit.height)));
        } else content.child(div().text_color(t.muted)
          .child(block.src && !state.images ? "Updating preview…" : block.alt || "Image unavailable"));
      }
    }
  } else if (model?.kind === "table") {
    drawTable({ t, model, state, width, scale, controls, content });
    pane.child(controls);
  } else if (model?.kind === "tree" || model?.kind === "records") {
    if (drawStructured({ t, model, state, controls, content })) pane.child(controls);
  } else {
    const message = !model ? "Updating preview…"
      : model.kind === "complex" ? COMPLEX
      : model.kind === "invalid" ? `Invalid ${model.format.toUpperCase()}${model.line ? ` · line ${model.line}${model.column ? `, column ${model.column}` : ""}` : ""}`
      : "Nothing to preview";
    content.child(div().text_color(t.muted).child(message));
  }
  return pane.child(content);
}
