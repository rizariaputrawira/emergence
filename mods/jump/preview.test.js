// What ⌘E's preview says for the row you're on (preview.js).
import { test, expect } from "bun:test";
import { previewOf } from "./preview.js";

const h = { ago: () => "4m", tilde: (p) => p.replace("/home", "~") };
const s = { id: "s1", name: "acme-shop" };
const tab = (tb, extra = {}) => ({ kind: "tab", s, tb, cwd: "/home/code/acme", branch: "feat/x", who: "Claude Code", on: "Fix tax rounding", ...extra });

test("previewOf: a session says who, its state, what it's on, its branch and folder", () => {
  expect(previewOf(tab({ id: "t1", name: "checkout", status: "blocked", changed_at: 1 }), h)).toEqual({
    title: "checkout", lines: ["Claude Code · acme-shop", "needs you 4m", "Fix tax rounding", "feat/x", "~/code/acme"], action: "↵ go to the session" });
});

test("previewOf: a session with no agent has no empty or null lines", () => {
  const p = previewOf(tab({ id: "t2", name: "shell" }, { who: "", on: undefined, branch: null }), h);
  expect(p.lines).toEqual(["acme-shop", "~/code/acme"]);
  expect(p.lines.join(" ")).not.toMatch(/undefined|null/);
});

test("previewOf: a space with one session previews that session; with several, lists them", () => {
  const one = tab({ id: "t1", name: "checkout", status: "working", working_since: 1 });
  expect(previewOf({ kind: "space", s, tab: one }, h).title).toBe("checkout");
  const many = { kind: "space", s: { ...s, tabs: [{ id: "a", name: "api", status: "done" }, { id: "b", name: "web" }] } };
  expect(previewOf(many, h)).toEqual({ title: "acme-shop", lines: ["2 sessions", "api · finished", "web"], action: "↵ go to the space" });
});

test("previewOf: a worktree, new worktree, and headings", () => {
  expect(previewOf({ kind: "wt", branch: "wt", repo: "app", path: "/home/app-wt", at: 5 }, h)).toEqual({ title: "wt", lines: ["app", "~/app-wt", "committed 4m"], action: "↵ open as a space" });
  expect(previewOf({ kind: "new", branch: "fix-typo", repo: "app" }, h)).toEqual({ title: "fix-typo", lines: ["A new worktree and branch, from app"], action: "↵ make it" });
  expect(previewOf({ kind: "new", branch: null, repo: "app" }, h)).toEqual({ title: "A new worktree", lines: ["Herdr asks for its name"], action: "↵ make it" });
  expect(previewOf({ kind: "label", text: "Recent" }, h)).toBe(null);
  expect(previewOf(undefined, h)).toBe(null);
});

test("previewOf: a commit says its short ID and author, when, and its branches and tags", () => {
  const commit = { kind: "commit", oid: "a1b2c3d4e5".padEnd(40, "0"), subject: "Fix the tax", author: "ann", at: "2026-12-01T10:00:00Z",
    refs: [{ kind: "head", name: "HEAD" }, { kind: "branch", name: "main" }, { kind: "tag", name: "v0.4.7" }, { kind: "remote", name: "origin/main" }] };
  expect(previewOf(commit, h)).toEqual({ title: "Fix the tax", lines: ["a1b2c3d · ann", "4m", "main, v0.4.7, origin/main"], action: "↵ open in the Git log · Ctrl+O on the web" });
  expect(previewOf({ ...commit, refs: [] }, h).lines).toEqual(["a1b2c3d · ann", "4m"]);
});
