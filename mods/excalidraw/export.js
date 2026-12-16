// herdr-mods: export a drawing as SVG or PNG (the bundled Excalidraw packages have no exporter: theirs needs a DOM).
// The canvas turns each element into pieces that emit into Herdr's PathBuilder (main.js elementItem); pathData
// records the same calls as SVG path data, so an export is exactly what the canvas draws. The PNG is made with macOS's
// own tools: qlmanage (WebKit, keeps the embedded Excalifont) renders the drawing centred in a square, and sips crops
// the centre back out (it crops centred only, and drops embedded fonts if asked to render the SVG itself).

const n = (v) => String(+(+v).toFixed(2));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// A piece's emit(builder) -> SVG path data, through a recorder with the PathBuilder methods pieces use.
export function pathData(emit) {
  const d = [];
  const b = {
    move_to: (x, y) => (d.push(`M${n(x)} ${n(y)}`), b),
    line_to: (x, y) => (d.push(`L${n(x)} ${n(y)}`), b),
    cubic_bezier_to: (tx, ty, c1x, c1y, c2x, c2y) => (d.push(`C${n(c1x)} ${n(c1y)} ${n(c2x)} ${n(c2y)} ${n(tx)} ${n(ty)}`), b),
    curve_to: (tx, ty, kx, ky) => (d.push(`Q${n(kx)} ${n(ky)} ${n(tx)} ${n(ty)}`), b),
    close: () => (d.push("Z"), b),
  };
  emit(b);
  return d.join(" ");
}

// "#rrggbb[aa]" -> { color: "#rrggbb", opacity }: an alpha in the colour isn't read by every SVG viewer.
export function splitColor(hex) {
  const a = hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1;
  return { color: hex.slice(0, 7), opacity: +a.toFixed(3) };
}

function pieceSvg(p) {
  const d = p.d ?? pathData(p.emit), { color, opacity } = splitColor(p.color), o = opacity < 1 ? opacity : null;
  if (p.fill) return `<path d="${d}" fill="${color}"${o ? ` fill-opacity="${o}"` : ""}/>`;
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(p.width)}"${p.dash ? ` stroke-dasharray="${p.dash.map(n).join(" ")}"` : ""}`
    + `${o ? ` stroke-opacity="${o}"` : ""} stroke-linecap="round" stroke-linejoin="round"/>`;
}

// Each line centred in its line box, as the canvas draws text (a row of line-height per line).
function textSvg(t) {
  const lh = t.fontSize * t.lineHeight, { color, opacity } = splitColor(t.color);
  const x = t.align === "center" ? t.x + t.w / 2 : t.align === "right" ? t.x + t.w : t.x;
  const anchor = t.align === "center" ? "middle" : t.align === "right" ? "end" : "start";
  return t.lines.map((line, i) => `<text x="${n(x)}" y="${n(t.y + i * lh + lh / 2)}" font-family="${esc(t.font)}" font-size="${n(t.fontSize)}" fill="${color}"`
    + `${opacity < 1 ? ` fill-opacity="${opacity}"` : ""}${anchor === "start" ? "" : ` text-anchor="${anchor}"`} dominant-baseline="central" xml:space="preserve">${esc(line)}</text>`).join(""); // spaces as drawn
}

export const PAD = 24; // around the drawing, in scene units
// Opened on its own, an SVG fits the window and zooms without limit (pinch or ⌃ scroll, double-click in, ⇧ double-click
// out, scroll or drag to move, 0 back): a browser's own zoom (50% to 300% in Safari) can't take a tall drawing from
// all of it to readable. Placed in a page or another app, scripts don't run and it keeps its natural size.
const VIEWER = `<script><![CDATA[(() => {
  const svg = document.documentElement;
  if (!(svg instanceof SVGSVGElement)) return;
  const home = svg.getAttribute("viewBox").split(" ").map(Number);
  let [x, y, w, h] = home;
  const draw = () => svg.setAttribute("viewBox", [x, y, w, h].join(" "));
  const at = (e) => new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
  const zoom = (k, e) => { const p = at(e); x = p.x - (p.x - x) * k; y = p.y - (p.y - y) * k; w *= k; h *= k; draw(); };
  const pan = (dx, dy) => { const s = svg.getScreenCTM().a; x -= dx / s; y -= dy / s; draw(); };
  svg.setAttribute("width", "100%"); svg.setAttribute("height", "100%");
  svg.style.background = svg.querySelector("rect").getAttribute("fill");
  addEventListener("wheel", (e) => { e.preventDefault(); e.ctrlKey ? zoom(Math.exp(e.deltaY / 100), e) : pan(-e.deltaX, -e.deltaY); }, { passive: false });
  let g = 1;
  addEventListener("gesturestart", (e) => { e.preventDefault(); g = 1; });
  addEventListener("gesturechange", (e) => { e.preventDefault(); zoom(g / e.scale, e); g = e.scale; });
  let drag = null;
  addEventListener("pointerdown", (e) => { drag = [e.clientX, e.clientY]; });
  addEventListener("pointermove", (e) => { if (drag) { pan(e.clientX - drag[0], e.clientY - drag[1]); drag = [e.clientX, e.clientY]; } });
  addEventListener("pointerup", () => { drag = null; });
  addEventListener("dblclick", (e) => zoom(e.shiftKey ? 2 : 0.5, e));
  addEventListener("keydown", (e) => { if (e.key === "0") { [x, y, w, h] = home; draw(); } });
})()]]></script>`;

// The area an export covers: the drawing's bounds plus pad (its background, grain and backdrop fill it).
export function boxOf(items, pad = PAD) {
  if (!items.length) return { x0: 0, y0: 0, width: 1, height: 1 };
  const b = items.reduce((a, it) => [Math.min(a[0], it.bounds[0]), Math.min(a[1], it.bounds[1]), Math.max(a[2], it.bounds[2]), Math.max(a[3], it.bounds[3])],
    [Infinity, Infinity, -Infinity, -Infinity]);
  return { x0: b[0] - pad, y0: b[1] - pad, width: b[2] - b[0] + 2 * pad, height: b[3] - b[1] + 2 * pad };
}

// The canvas's backdrop layers (backdrop.js: dots as polys, lines as segs, in px from the export's top-left, plus off)
// as paths in its dot ink at the Background strength, as main.js ground() paints them; a layer that rounds to no
// colour is left out.
export function groundPaths(layers, ink, strength) {
  if (!/^#[0-9a-f]{6}/i.test(ink ?? "")) return [];
  return layers.flatMap((l) => {
    const a = Math.round(Math.min(1, Math.max(0, strength * l.alpha)) * 255);
    if (a < 1) return [];
    const [ox, oy] = l.off ?? [0, 0], at = (x, y) => `${n(x + ox)} ${n(y + oy)}`;
    const d = [...(l.polys ?? []).map((q) => `M${q.map(([x, y]) => at(x, y)).join(" L")} Z`), ...(l.segs ?? []).map(([x1, y1, x2, y2]) => `M${at(x1, y1)} L${at(x2, y2)}`)].join(" ");
    return d ? [{ d, fill: !l.stroke, width: l.stroke ?? 0, color: `${ink.slice(0, 7)}${a.toString(16).padStart(2, "0")}` }] : [];
  });
}

// items: main.js elementItem's ({ bounds, pieces, texts, images }), in drawing order. background: the canvas's colour;
// grain: { data: base64 PNG, opacity } tiled as the canvas tiles it (256 units); ground: groundPaths, drawn from the
// box's top-left. font: Excalifont as base64, embedded when a text uses it. square: the drawing centred in a square
// viewBox (the PNG's render, cropped back). -> { svg, width, height, side }, width and height the box's, side the square's.
// ponytail: images inside a drawing are left out; embed them (base64 files) if drawings start carrying them.
export function toSvg(items, { background = "#ffffff", pad = PAD, font = null, square = false, grain = null, ground = [] } = {}) {
  const { x0, y0, width, height } = boxOf(items, pad), side = Math.max(width, height);
  const box = square ? [x0 - (side - width) / 2, y0 - (side - height) / 2, side, side] : [x0, y0, width, height];
  const area = `x="${n(x0)}" y="${n(y0)}" width="${n(width)}" height="${n(height)}"`;
  const texts = items.flatMap((it) => it.texts);
  const style = font && texts.some((t) => t.font === "Excalifont")
    ? `<style>@font-face{font-family:"Excalifont";src:url(data:font/ttf;base64,${font}) format("truetype")}</style>` : "";
  const body = items.map((it) => it.pieces.map(pieceSvg).join("") + it.texts.map(textSvg).join("")).join("");
  const under = (grain?.opacity > 0 && grain.data
    ? `<defs><pattern id="grain" width="256" height="256" patternUnits="userSpaceOnUse"><image href="data:image/png;base64,${grain.data}" width="256" height="256"/></pattern></defs>`
      + `<rect ${area} fill="url(#grain)" opacity="${grain.opacity}"/>` : "")
    + (ground.length ? `<g transform="translate(${n(x0)} ${n(y0)})">${ground.map((p) => pieceSvg({ ...p, dash: null, emit: null, d: p.d })).join("")}</g>` : "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.map(n).join(" ")}" width="${n(box[2])}" height="${n(box[3])}">${style}`
    + `<rect ${area} fill="${esc(background)}"/>${under}${body}${square ? "" : VIEWER}</svg>`;
  return { svg, width, height, side };
}

// A PNG of a drawing width × height units: 2× its size, the longest side at most max px (4096; the drawings window's
// preview asks for less) -> px and the px per unit (below 1 its small text blurs: the menu says so).
export function pngSize(width, height, max = 4096) {
  const side = Math.max(width, height), px = Math.min(max, Math.round(side * 2)), scale = px / side;
  return { width: Math.round(width * scale), height: Math.round(height * scale), scale };
}

// What an export covers: the elements with these ids (the canvas adds bound labels: withBoundText), in drawing order;
// no ids, or none, is the whole drawing.
export const pickScope = (elements, ids) => (ids?.size ? elements.filter((e) => ids.has(e.id)) : elements);

// Writes <name>.svg or .png to ~/Downloads, never over a file already there (<name>-2, -3, …) -> the path written.
// A mod writes only under its app home: the files are made in a folder of this export's own under
// data/excalidraw/.exports (two exports at once, from the panel and the big window, never share one) and copied out.
// herdr: { exec, appHome, home, writeTextFile, platform?, wsl? }, passed in by main.js so this file loads under bun test.
// copy: the PNG goes to the clipboard instead (osascript, as a PNG picture) and nothing reaches Downloads -> "clipboard".
// to, maxPx: the PNG goes to this path (under the app home), its longest side at most maxPx (the window's real preview).
const psQuote = (s) => String(s ?? "").replace(/['‘’‚‛]/g, "$&$&");

function toExecArg(p, { wsl = false, platform = "" } = {}) {
  if (typeof p !== "string" || !p) return p;
  if (wsl) {
    const unc = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i.exec(p);
    if (unc) return (unc[1] || "/").replace(/\\/g, "/");
    return p.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/mnt/${d.toLowerCase()}/`).replace(/\\/g, "/");
  }
  if (platform === "windows") {
    const mnt = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(p);
    if (mnt) return `${mnt[1].toUpperCase()}:\\${(mnt[2] ?? "").replace(/\//g, "\\")}`;
    if (/^[A-Za-z]:[\\/]/.test(p)) return p.replace(/\//g, "\\");
  }
  return p;
}

const parentDir = (p) => {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : p;
};

export async function saveExport(kind, items, { name, background, ground = [], grainOpacity = 0 }, { exec, appHome, home, writeTextFile, platform, wsl }, { copy = false, to = null, maxPx = 4096 } = {}) {
  if (!items.length) throw new Error("There's nothing drawn yet");
  if (copy && kind !== "png") throw new Error("Only a PNG can be copied");
  if (kind === "png" && (platform === "windows" || platform === "linux")) {
    throw new Error("PNG export is only supported on macOS; use SVG export instead");
  }
  const isNativeWin = platform === "windows" && !wsl;
  const isWslMode = Boolean(wsl);
  const ex = (p) => toExecArg(p, { wsl: isWslMode, platform });
  const run = async (cmd, args) => {
    const r = await exec(cmd, args, { timeout: 60000 });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${cmd} failed`).trim().split("\n").pop());
    return r.stdout;
  };
  const ps = (script) => run("powershell", ["-NoProfile", "-Command", script]);
  const mkdir = (d) => isNativeWin ? ps(`& { param($d) New-Item -ItemType Directory -Force -Path $d | Out-Null } '${psQuote(ex(d))}'`) : run("mkdir", ["-p", ex(d)]);
  const exists = async (path) => isNativeWin
    ? (await exec("powershell", ["-NoProfile", "-Command", `& { param($p) if (Test-Path -LiteralPath $p) { exit 0 } else { exit 1 } } '${psQuote(ex(path))}'`])).code === 0
    : (await exec("test", ["-e", ex(path)])).code === 0;
  const b64 = async (path) => {
    if (isNativeWin) return (await ps(`& { param($p) [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($p)) } '${psQuote(ex(path))}'`)).replace(/\s+/g, "");
    if (isWslMode || platform === "linux") return (await run("base64", [ex(path)])).replace(/\s+/g, "");
    return (await run("base64", ["-i", path])).replace(/\s+/g, "");
  };
  const copyFile = (src, dst) => isNativeWin
    ? ps(`& { param($s,$d) Copy-Item -LiteralPath $s -Destination $d -Force } '${psQuote(ex(src))}' '${psQuote(ex(dst))}'`)
    : run("cp", [ex(src), ex(dst)]);
  const rmDir = (d) => isNativeWin
    ? exec("powershell", ["-NoProfile", "-Command", `& { param($d) Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue } '${psQuote(ex(d))}'`]).catch(() => {})
    : exec("rm", ["-rf", ex(d)]).catch(() => {});

  const dir = `${appHome()}/data/excalidraw/.exports/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await mkdir(dir);
  try {
    const cleanHome = String(home() ?? "").replace(/[\\/]+$/, "");
    let out = to ?? (copy ? `${dir}/${name}.png` : `${cleanHome}/Downloads/${name}.${kind}`);
    for (let i = 2; !copy && !to && await exists(out); i++) out = `${cleanHome}/Downloads/${name}-${i}.${kind}`;
    if (!copy) await mkdir(parentDir(out)); // sips, with no folder there, writes the picture as a file named Downloads and says it worked
    const font = items.some((it) => it.texts.some((t) => t.font === "Excalifont")) ? await b64(`${appHome()}/mods/excalidraw/fonts/Excalifont-Regular.ttf`) : null;
    const grain = grainOpacity > 0 ? { opacity: grainOpacity, data: await b64(`${appHome()}/mods/agent-graph/grain.png`) } : null;
    const look = { background, font, grain, ground };
    if (kind === "svg") {
      await writeTextFile(`${dir}/${name}.svg`, toSvg(items, look).svg, null);
      await copyFile(`${dir}/${name}.svg`, out);
      return out;
    }
    const { svg, width, height, side } = toSvg(items, { ...look, square: true });
    const k = pngSize(width, height, maxPx).scale, size = Math.round(side * k), sq = `${dir}/square.svg`;
    await writeTextFile(sq, svg, null);
    await run("qlmanage", ["-t", "-s", String(size), "-o", dir, sq]);
    if (!(await exists(`${sq}.png`))) throw new Error("Quick Look couldn't render it"); // qlmanage exits 0 when it fails
    await run("sips", ["-c", String(Math.round(height * k)), String(Math.round(width * k)), `${sq}.png`, "--out", out]);
    if (!copy) return out;
    await run("osascript", ["-e", "on run argv", "-e", "set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)", "-e", "end run", out]);
    return "clipboard";
  } finally {
    await rmDir(dir);
  }
}
