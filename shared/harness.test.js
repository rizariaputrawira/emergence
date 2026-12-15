import { test, expect } from "bun:test";
import { harnessOf } from "./harness.js";

test("harnessOf: the agent's app wins over the program's key; unknown gives null", () => {
  expect(harnessOf("claude-code", "omp")).toBe("claude");
  expect(harnessOf(undefined, "opencode")).toBe("opencode");
  expect(harnessOf("nvim", "pi")).toBe("pi");
  expect(harnessOf("antigravity", "agy")).toBe("antigravity");
  expect(harnessOf(undefined, "agy")).toBe("antigravity");
  expect(harnessOf("nvim", "zsh")).toBe(null);
  expect(harnessOf(undefined, undefined)).toBe(null);
});
