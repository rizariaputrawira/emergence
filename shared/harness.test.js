import { test, expect } from "bun:test";
import { harnessOf, installedByKey } from "./harness.js";

test("harnessOf: the agent's app wins over the program's key; unknown gives null", () => {
  expect(harnessOf("claude-code", "omp")).toBe("claude");
  expect(harnessOf(undefined, "opencode")).toBe("opencode");
  expect(harnessOf("nvim", "pi")).toBe("pi");
  expect(harnessOf("antigravity", "agy")).toBe("antigravity");
  expect(harnessOf(undefined, "agy")).toBe("antigravity");
  expect(harnessOf("nvim", "zsh")).toBe(null);
  expect(harnessOf(undefined, undefined)).toBe(null);
});

test("Claude metadata aliases merge without renaming other programs", () => {
  expect(installedByKey([])).toEqual({});
  expect(installedByKey([{ key: "claude-code", installed: false }])).toEqual({ claude: false });
  for (const key of ["claude", "claude-code"]) {
    expect(installedByKey([{ key, installed: true }, { key: "agy", installed: true }])).toEqual({ claude: true, agy: true });
  }
  const conflict = [{ key: "claude-code", installed: true }, { key: "claude", installed: false }];
  expect(installedByKey(conflict)).toEqual({ claude: true });
  expect(installedByKey(conflict.reverse())).toEqual({ claude: true });
});
