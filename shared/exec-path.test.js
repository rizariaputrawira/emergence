import { test, expect, beforeEach } from "bun:test";
import { stand } from "../mods/stand-ins.js";
const { isWsl, isNativeWindows, toExecPath, execJoin, execHome, execPath, pythonCmd } = await import("./exec-path.js");

let plat, sett, appDir;
beforeEach(() => {
  plat = "linux";
  sett = {};
  appDir = "/home/me/.config/herdr-app";
  stand.herdr = {
    window: () => (plat ? { platform: plat } : null),
    settings: () => sett,
    appHome: () => appDir,
  };
});

test("Windows + WSL dropdown: converts drive and WSL UNC paths to /mnt/<drive> and POSIX, uses python3", () => {
  plat = "windows";
  sett = { wsl: "Ubuntu" };
  appDir = "C:\\Users\\Personal\\.config\\herdr-app";
  expect(isWsl()).toBe(true);
  expect(isNativeWindows()).toBe(false);
  expect(execHome()).toBe("/mnt/c/Users/Personal/.config/herdr-app");
  expect(execPath("mods", "quota", "quota.py")).toBe("/mnt/c/Users/Personal/.config/herdr-app/mods/quota/quota.py");
  expect(toExecPath("\\\\wsl.localhost\\Ubuntu\\home\\me\\repo")).toBe("/home/me/repo");
  expect(toExecPath("\\\\wsl$\\Ubuntu\\home\\me\\repo")).toBe("/home/me/repo");
  expect(pythonCmd()).toBe("python3");
});

test("Native Windows dropdown: converts /mnt/<drive> and forward slashes to Windows backslashes, uses python", () => {
  plat = "windows";
  for (const wslVal of [undefined, null, "", false]) {
    sett = wslVal === undefined ? {} : { wsl: wslVal };
    appDir = "C:/Users/Me/.config/herdr-app";
    expect(isWsl()).toBe(false);
    expect(isNativeWindows()).toBe(true);
    expect(toExecPath("/mnt/d/user/repo")).toBe("D:\\user\\repo");
    expect(execHome()).toBe("C:\\Users\\Me\\.config\\herdr-app");
    expect(execPath("mods", "quota", "quota.py")).toBe("C:\\Users\\Me\\.config\\herdr-app\\mods\\quota\\quota.py");
    expect(execJoin("C:\\base\\", "/sub/", "file.js")).toBe("C:\\base\\sub\\file.js");
    expect(pythonCmd()).toBe("python");
  }
});

test("Linux / macOS: keeps POSIX paths unchanged and uses python3", () => {
  for (const p of ["linux", "macos", null]) {
    plat = p;
    sett = {};
    appDir = "/Users/me/.config/herdr-app";
    expect(isWsl()).toBe(false);
    expect(isNativeWindows()).toBe(false);
    expect(toExecPath("/mnt/d/user/repo")).toBe("/mnt/d/user/repo");
    expect(execHome()).toBe("/Users/me/.config/herdr-app");
    expect(execPath("mods/usage/scan.py")).toBe("/Users/me/.config/herdr-app/mods/usage/scan.py");
    expect(pythonCmd()).toBe("python3");
  }
});
