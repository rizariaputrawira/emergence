// A key binding as Herdr's keys() gives it, drawn the way Emergence shows keys: "cmd-shift-a" -> "⌘⇧A". One rule for
// the keys list (emergence-keys) and the panel buttons' tooltips (tabs-plus).
// Source of truth: shared/; copies are made by scripts/sync-shared.sh and checked in CI.
const GLYPH = { cmd: "Win", shift: "Shift", alt: "Alt", ctrl: "Ctrl" };

export const glyphs = (k) => k.split("-").map((p) => GLYPH[p] ?? (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1))).join("+");
