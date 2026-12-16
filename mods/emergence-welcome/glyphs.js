const GLYPH = { cmd: "Win", shift: "Shift", alt: "Alt", ctrl: "Ctrl" };
const MAC = { cmd: "⌘", shift: "⇧", alt: "⌥", ctrl: "⌃" };
const NAMED = { enter: "↵", backspace: "⌫" };

export const glyphs = (k, platform) => {
  const mac = platform === "macos";
  const parts = k.split("-").map((p) => {
    const low = p.toLowerCase();
    if (mac && MAC[low]) return MAC[low];
    if (!mac && GLYPH[low]) return GLYPH[low];
    if (NAMED[low]) return NAMED[low];
    return p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1);
  });
  return mac ? parts.join("") : parts.join("+");
};
