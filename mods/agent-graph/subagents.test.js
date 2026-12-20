import { expect, test } from "bun:test";
import { stand } from "../stand-ins.js";
const { scan, contexts } = await import("./subagents.js");

const drive = "C:\\Users\\A B\\repo";
const mount = "/mnt/c/Users/A B/repo";
const unc = "\\\\wsl.localhost\\Ubuntu\\home\\me\\repo";
test.each([
  [false, drive, mount, drive, drive, "python", "C:\\Herdr App\\mods\\"],
  ["Ubuntu", drive, mount, mount, mount, "python3", "/mnt/c/Herdr App/mods/"],
  ["Ubuntu", unc, unc, "/home/me/repo", "/home/me/repo", "python3", "/mnt/c/Herdr App/mods/"],
])("Claude graph scan and context requests use runtime paths (%s %s)", async (wsl, cwd, top, execCwd, execTop, python, dir) => {
  const calls = [];
  stand.herdr = {
    window: () => ({ platform: "windows" }), settings: () => ({ wsl }), appHome: () => "C:\\Herdr App",
    exec: async (cmd, args) => { calls.push([cmd, args]); return { code: 0, stdout: "{}" }; },
  };
  const claude = Object.freeze({ harness: "claude", cwd, top, pid: 50, session: "a-b" });
  const other = { ...claude, harness: "omp" };
  const requests = Object.freeze([claude, other]);
  const payload = JSON.stringify([{ ...claude, cwd: execCwd, top: execTop }, other]);
  await scan(requests);
  await contexts(requests);
  const sep = wsl ? "/" : "\\";
  expect(calls).toEqual([
    [python, ["-B", `${dir}agent-graph${sep}subagents.py`, "--json", payload]],
    [python, ["-B", `${dir}status-plus${sep}context.py`, "--sessions", payload]],
  ]);
});
