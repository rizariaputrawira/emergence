// Sizing and placing a popup or window by Herdr's window. GPUI's viewport is in window pixels, a mod's sizes are
// zoomed by Herdr (settings().zoom), so the window in a mod's own pixels is the viewport over the zoom. Every mod that
// sizes by the window comes here: Jump, agent-graph, usage, skills, pr-review, status-plus, tabs-plus, spaces-plus.
import { settings } from "herdr";

// Herdr's zoom: window pixels (GPUI's viewport, pointer positions, measured sizes) over it are a mod's own pixels.
// Not a positive number (unset, 0, junk): 1.
export const zoom = () => { const z = Number(settings()?.zoom); return z > 0 ? z : 1; };
const viewport = () => globalThis.window?.viewport_size?.(); // GPUI's; it throws where Herdr can't say (outside a draw or command)

// Herdr's window in a mod's own pixels; unbounded where there is no window (herdr-app check, tests).
export const windowSize = () => {
  const v = viewport(), z = zoom();
  return v ? { width: v.width / z, height: v.height / z } : { width: Infinity, height: Infinity };
};

// At most `most` px and at most `share` (0–1) of the window, on each side: { width, height } in px.
export const fitWindow = (most, share, size = windowSize()) => ({
  width: Math.round(Math.min(most.width, size.width * share.width)),
  height: Math.round(Math.min(most.height, size.height * share.height)),
});

// openOverlay's `at` (window pixels) that centres a window of `size` (a mod's px), never off the left or top;
// undefined where there is no window, so Herdr centres it.
export const centerAt = (size) => {
  const v = viewport(), z = zoom();
  return v ? { x: Math.max(0, Math.round((v.width - size.width * z) / 2)), y: Math.max(0, Math.round((v.height - size.height * z) / 2)) } : undefined;
};
