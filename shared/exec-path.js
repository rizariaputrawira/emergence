// Converts host paths and picks the right Python command for Herdr's Windows vs WSL dropdown (settings().wsl).
// Source of truth: shared/; copies are made by scripts/sync-shared.sh and checked in CI.
import { appHome, settings, window as herdrWindow } from "herdr";

export const isWsl = (s = settings()) => Boolean(s?.wsl);
export const isNativeWindows = (w = herdrWindow(), s = settings()) => w?.platform === "windows" && !isWsl(s);

export function toExecPath(p, { wsl = isWsl(), platform = herdrWindow()?.platform } = {}) {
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

export function execJoin(base, ...parts) {
  const native = isNativeWindows();
  const sep = native ? "\\" : "/";
  const cleanBase = String(base ?? "").replace(/[\\/]+$/, "");
  const tail = parts.filter(Boolean).map((x) => String(x).replace(/^[\\/]+|[\\/]+$/g, "")).filter(Boolean);
  const joined = [cleanBase, ...tail].filter(Boolean).join(sep);
  return toExecPath(joined);
}

export const execHome = () => toExecPath(appHome());
export const execPath = (...parts) => execJoin(execHome(), ...parts);
export const pythonCmd = (opts) => ((opts ? opts.platform === "windows" && !opts.wsl : isNativeWindows()) ? "python" : "python3");
