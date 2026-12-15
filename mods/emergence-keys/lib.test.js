import { test, expect } from "bun:test";
import { rows } from "./lib.js";

test("rows: bound keys from keys.json, unbound shows —, in-mod keys as written, filter", () => {
  const b = [{ action: "tabs-plus.graph", keys: "cmd-shift-a" }, { action: "spaces-plus.back", keys: "ctrl-l" }];
  const all = Object.fromEntries(rows(b).flatMap(([, list]) => list).map(([k, w]) => [w, k]));
  expect(all["Agents: every agent, its worktree and PR"]).toBe("Win+Shift+A");
  expect(all["Git: review pull requests and compare branches"]).toBe("—");
  expect(all["Find across the PR"]).toBe("Ctrl+F");
  expect(rows(b).find(([, list]) => list.some(([, w]) => w === "Find across the PR"))[0]).toBe("Git");
  expect(rows(b, "git log")).toEqual([["Git", [["↑ ↓ · ← → · ↵ · / or Ctrl+F", "Git log: move · parent / child · into the commit's files (an uncommitted row: Changes) · search"]]]]); // as README lists them
  expect(all["Back to the terminal you came from"]).toBe("Ctrl+L · Esc");
  expect(all["Move between panes and (n)vim splits (nav-keys, optional)"]).toBe("—");
  expect(rows(b, "archive")).toEqual([["Sidebar", [["→", "On a worktree: archive it, or delete it permanently (asks first; also on right-click)"]]]]);
});

test("rows: an action bound in several sections shows the binding from the section the row names", () => {
  const b = [{ section: "mod:ports", action: "inbox.focus", keys: "ctrl-k" }, { section: "mod:spaces-plus", action: "inbox.focus", keys: "ctrl-j" }];
  const all = Object.fromEntries(rows(b).flatMap(([, list]) => list).map(([k, w]) => [w, k]));
  expect(all["Spaces → Inbox"]).toBe("Ctrl+J");
  expect(all["Ports → Inbox"]).toBe("Ctrl+K");
});

test("rows over the repo's keys.json: every sidebar move and the side chat key show their key", async () => {
  const keys = JSON.parse(await Bun.file(new URL("../../keys.json", import.meta.url)).text());
  const b = Object.entries(keys).flatMap(([section, map]) => Object.entries(map).map(([k, action]) => ({ section, action, keys: k })));
  const all = Object.fromEntries(rows(b).flatMap(([, list]) => list).map(([k, w]) => [w, k]));
  expect(all["Spaces → Inbox"]).toBe("Ctrl+J");
  expect(all["Inbox → Ports"]).toBe("Ctrl+J");
  expect(all["Ports → Side chats"]).toBe("Ctrl+J");
  expect(all["Side chats → Ports"]).toBe("Ctrl+K");
  expect(all["Ports → Inbox"]).toBe("Ctrl+K");
  expect(all["Inbox → Spaces"]).toBe("Ctrl+K");
  expect(all["New side chat: ask the focused agent something, in a copy beside it"]).toBe("Alt+/");
  expect(all["Changes: what's changed in the repo, in the Git panel"]).toBe("Alt+Shift+G");
  expect(Object.keys(all).join()).not.toContain("thinner"); // ⌘⌥B is gone, with the narrow sizes
  expect(b.filter((x) => x.keys === "cmd-alt-b" || x.action === "tabs-plus.thinner")).toEqual([]);
  expect(all["Inbox → Side chats"]).toBeUndefined(); // Side chats is last, after Ports
});

test("rows: Spaces' n, o and r, after the delete keys", () => {
  expect(rows([], "worktree").find(([s]) => s === "Sidebar")[1].slice(4)).toEqual([
    ["n", "New worktree, branched from the repo's main checkout (Herdr's dialog)"],
    ["o", "Open one of the repo's worktrees (Herdr's dialog)"],
    ["r", "Rename: on an open worktree, its branch and space (asks first); elsewhere, the space"]]);
});
