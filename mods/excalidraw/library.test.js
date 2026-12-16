// The library's pure parts: repo keys, the index entries, grouping and search, file names, the trash.
import { test, expect } from "bun:test";
import { repoKey, repoName, declaredRepos, observe, search, freeName, expired, ago, TRASH_DAYS, knownRepos, toggleRepo, unseen, seenTarget, mergeScanned } from "./library.js";

const DAY = 86400000;

test("repoKey: one key per repo, whichever remote spelling or worktree; the common dir when there's no remote", () => {
  expect(repoKey("git@github.com:acme/shop.git", "/x/.git")).toBe("github.com/acme/shop");
  expect(repoKey("https://github.com/acme/shop", "/y/.git")).toBe("github.com/acme/shop");
  expect(repoKey("ssh://git@gitlab.com/acme/api.git/", null)).toBe("gitlab.com/acme/api");
  expect(repoKey("", "/Users/me/code/notes/.git")).toBe("/Users/me/code/notes/.git");
  expect(repoName("github.com/acme/shop")).toBe("shop");
  expect(repoName("/Users/me/code/notes/.git")).toBe("notes");
  expect(repoName("/Users/me/code/notes")).toBe("notes");
});

test("declaredRepos: the agent's herdr_repos graph attribute, comma separated, ~ expanded", () => {
  expect(declaredRepos({ herdr_repos: "~/code/shop, /srv/api" }, "/Users/me")).toEqual(["/Users/me/code/shop", "/srv/api"]);
  expect(declaredRepos({}, "/Users/me")).toEqual([]);
});

test("observe: a new file gets an entry; a changed sum moves updated and says who; repos from the file are kept and merged", () => {
  const now = 1000 * DAY;
  const a = observe(undefined, { name: "shop-checkout.excalidraw", sum: "s1", title: "Checkout", nodes: 9, repos: [{ key: "k1", path: "/a" }], now });
  expect(a).toMatchObject({ title: "Checkout", nodes: 9, created: now, updated: now, by: "agent", pinned: false, repos: [{ key: "k1", path: "/a" }] });
  const same = observe(a, { name: "shop-checkout.excalidraw", sum: "s1", title: "Checkout", nodes: 9, repos: [], now: now + 5 });
  expect(same.updated).toBe(now); // nothing changed: nothing moves, and repos the file no longer says stay
  expect(same.repos).toEqual([{ key: "k1", path: "/a" }]);
  const canvas = observe({ ...a, wrote: "s2" }, { name: "shop-checkout.excalidraw", sum: "s2", title: "Checkout", nodes: 10, repos: [{ key: "k2", path: "/b" }], now: now + 9 });
  expect(canvas).toMatchObject({ updated: now + 9, nodes: 10 });
  expect(canvas.repos.map((r) => r.key)).toEqual(["k1", "k2"]);
  expect(observe({ ...a, title: "Renamed", named: true }, { name: "x", sum: "s3", title: "Checkout", nodes: 1, repos: [], now }).title).toBe("Renamed"); // a rename in the library sticks
});

const E = (name, o) => ({ name, title: name, repos: [], pinned: false, updated: 0, nodes: 1, tags: [], ...o });
const entries = [
  E("a", { repos: [{ key: "k1" }], updated: 5 }),
  E("b", { repos: [{ key: "k1" }, { key: "k2" }], updated: 9 }),
  E("c", { repos: [{ key: "k2" }], updated: 7, pinned: true }),
  E("d", { updated: 3 }),
  E("e", { repos: [{ key: "k1" }], updated: 1, pinned: true }),
];

test("search: title beats tag beats repo; nothing typed lists nothing", () => {
  const list = [E("x", { title: "Checkout flow" }), E("y", { title: "Data", tags: ["checkout"] }), E("z", { title: "Auth", repos: [{ key: "github.com/acme/checkout" }] })];
  expect(search(list, "checkout").map((r) => r.name)).toEqual(["x", "y", "z"]);
  expect(search(list, "auth").map((r) => r.name)).toEqual(["z"]);
  expect(search(list, "  ")).toEqual([]);
});

test("freeName: <repo>-<topic>.excalidraw, never one that's taken", () => {
  expect(freeName("shop", "Checkout Flow!", [])).toBe("shop-checkout-flow.excalidraw");
  expect(freeName("shop", "checkout flow", ["shop-checkout-flow.excalidraw"])).toBe("shop-checkout-flow-2.excalidraw");
  expect(freeName(null, "", [])).toBe("drawing.excalidraw");
});

test("trash: only what you deleted, gone after 30 days; nothing else ever expires", () => {
  const now = 100 * DAY;
  expect(TRASH_DAYS).toBe(30);
  expect(expired({ deleted: now - 31 * DAY }, now)).toBe(true);
  expect(expired({ deleted: now - 29 * DAY }, now)).toBe(false);
  expect(expired({ updated: 0 }, now)).toBe(false);
});

test("ago: short relative times", () => {
  const now = 10 * DAY;
  expect(ago(now - 30000, now)).toBe("now");
  expect(ago(now - 2 * 3600000, now)).toBe("2h");
  expect(ago(now - DAY - 1000, now)).toBe("1d"); // fits the list's 28 px age column, and reads as "1d ago"
  expect(ago(now - 3 * DAY, now)).toBe("3d");
  expect(ago(now - 9 * DAY, now)).toBe("1w");
});

test("knownRepos: every repo any diagram names, once each, this repo first, then by name", () => {
  const here = { key: "github.com/acme/zeta", path: "/z" };
  const list = knownRepos([E("a", { repos: [{ key: "github.com/acme/shop" }, { key: "github.com/acme/api" }] }), E("b", { repos: [{ key: "github.com/acme/shop" }] })], here);
  expect(list.map((r) => r.key)).toEqual(["github.com/acme/zeta", "github.com/acme/api", "github.com/acme/shop"]);
  expect(knownRepos([], null)).toEqual([]);
});

test("toggleRepo: adds a repo the diagram lacks, removes one it has, never edits the list it's given", () => {
  const repos = [{ key: "k1" }];
  expect(toggleRepo(repos, { key: "k2" }).map((r) => r.key)).toEqual(["k1", "k2"]);
  expect(toggleRepo(repos, { key: "k1" })).toEqual([]);
  expect(repos).toEqual([{ key: "k1" }]);
});

test("trashRows: trashed drawings only, the latest deleted first, each with the days it has left (never below 0)", async () => {
  const { trashRows } = await import("./library.js");
  const now = 100 * DAY;
  const rows = trashRows([E("live"), E("old", { deleted: now - 29.5 * DAY }), E("new", { deleted: now - DAY / 2 }), E("past", { deleted: now - 40 * DAY })], now);
  expect(rows.map((r) => [r.name, r.daysLeft])).toEqual([["new", 30], ["old", 1], ["past", 0]]);
});

import { suggestRepo } from "./library.js";

test("suggestRepo: an unfiled drawing named <repo>-<topic> suggests that repo (the longest name that fits); else none", () => {
  const repos = [{ key: "github.com/acme/margo" }, { key: "github.com/acme/margo-core" }, { key: "github.com/acme/shop" }];
  expect(suggestRepo({ name: "margo-architecture.excalidraw", repos: [] }, repos)?.key).toBe("github.com/acme/margo");
  expect(suggestRepo({ name: "margo-core-engine.excalidraw", repos: [] }, repos)?.key).toBe("github.com/acme/margo-core");
  expect(suggestRepo({ name: "Shop-Checkout.excalidraw", repos: [] }, repos)?.key).toBe("github.com/acme/shop");
  expect(suggestRepo({ name: "harness-loop.excalidraw", repos: [] }, repos)).toBe(null);
  expect(suggestRepo({ name: "margo-x.excalidraw", repos: [{ key: "github.com/acme/shop" }] }, repos)).toBe(null); // filed already
});

test("suggestRepo: a drawing named just after its repo (freeName with no topic) suggests it too", () => {
  expect(suggestRepo({ name: "shop.excalidraw", repos: [] }, [{ key: "github.com/acme/shop" }])?.key).toBe("github.com/acme/shop");
  expect(suggestRepo({ name: "shopping.excalidraw", repos: [] }, [{ key: "github.com/acme/shop" }])).toBe(null);
});

test("observe: modified follows the file, not the scan; metadata leaves it", () => {
  const a = observe(undefined, { sum: "1:100", title: "t", nodes: 1, now: 5_000_000, modified: 100_000 });
  expect(a.modified).toBe(100_000);
  expect(observe(a, { sum: "1:100", title: "t", nodes: 1, now: 9_000_000, modified: 100_000 }).modified).toBe(100_000);
  expect(observe({ ...a, pinned: true }, { sum: "2:200", title: "t", nodes: 1, now: 9_000_000, modified: 200_000 }).modified).toBe(200_000);
});

test("observe: a new drawing is unseen; seen stays put when the file changes", () => {
  const a = observe(undefined, { sum: "1:100", title: "t", nodes: 1, now: 1, modified: 1 });
  expect(a.seenSum).toBe(null);
  expect(unseen(a)).toBe(true);
  const seen = { ...a, seenSum: "1:100" };
  expect(unseen(observe(seen, { sum: "1:100", title: "t", nodes: 1, now: 2, modified: 1 }))).toBe(false);
  expect(unseen(observe(seen, { sum: "2:200", title: "t", nodes: 1, now: 3, modified: 2 }))).toBe(true);
});

test("observe: migration, an old entry with no seenSum comes out seen", () => {
  const old = { title: "t", sum: "1:100", updated: 1, created: 1, repos: [], tags: [], pinned: false, by: "agent" };
  const e = observe(old, { sum: "2:200", title: "t", nodes: 1, now: 5, modified: 4 });
  expect(e.seenSum).toBe("2:200");
  expect(unseen(e)).toBe(false);
});

test("unseen: no sum or no seenSum key is never unseen", () => {
  expect(unseen({ sum: null, seenSum: null })).toBe(false);
  expect(unseen({ sum: "1:1" })).toBe(false);
});

test("titleOf: herdr_title when it's usable text, else the file name", () => {
  expect(titleOf({ herdr_title: "  What are AI agents? · Lecture 1 " }, "cs329z-l1")).toBe("What are AI agents? · Lecture 1");
  expect(titleOf({ herdr_title: "" }, "f")).toBe("f");
  expect(titleOf({ herdr_title: "   " }, "f")).toBe("f");
  expect(titleOf({ herdr_title: 42 }, "f")).toBe("f");
  expect(titleOf(undefined, "f")).toBe("f");
  expect(titleOf({ herdr_title: "x".repeat(5000) }, "f").length).toBe(120);
});

test("search orders by the file's date, falling back to updated", () => {
  const e = (name, modified, updated) => ({ name, title: name, repos: [], tags: [], pinned: false, modified, updated });
  expect(search([e("a-x", 1, 999), e("b-x", 50, 2)], "x").map((r) => r.name)).toEqual(["b-x", "a-x"]);
});

test("seenTarget: only drawings directly in the drawings folder", () => {
  expect(seenTarget("/h/data/excalidraw/a.excalidraw", "/h/data/excalidraw")).toBe("a.excalidraw");
  expect(seenTarget("/private/h/data/excalidraw/a.excalidraw", "/h/data/excalidraw")).toBe("a.excalidraw");
  expect(seenTarget("C:\\Users\\Me\\.config\\herdr-app\\data\\excalidraw\\a.excalidraw", "C:\\Users\\Me\\.config\\herdr-app\\data\\excalidraw")).toBe("a.excalidraw");
  expect(seenTarget("/mnt/c/Users/Me/.config/herdr-app/data/excalidraw/a.excalidraw", "C:\\Users\\Me\\.config\\herdr-app\\data\\excalidraw")).toBe("a.excalidraw");
  expect(seenTarget("/h/data/excalidraw/.trash/a.excalidraw", "/h/data/excalidraw")).toBe(null);
  expect(seenTarget("/Users/me/code/shop/a.excalidraw", "/h/data/excalidraw")).toBe(null);
  expect(seenTarget("/h/data/excalidraw/notes.json", "/h/data/excalidraw")).toBe(null);
});

test("repoName and declaredRepos handle Windows backslashes", () => {
  expect(repoName("D:\\user\\project\\emergence\\.git")).toBe("emergence");
  expect(repoName("D:\\user\\project\\emergence\\")).toBe("emergence");
  expect(declaredRepos({ herdr_repos: "~/code/a, ~\\code\\b" }, "C:\\Users\\Me\\")).toEqual(["C:\\Users\\Me/code/a", "C:\\Users\\Me\\code\\b"]);
});

test("mergeScanned: a seen mark written while the scan ran survives it", () => {
  const scanned = { sum: "2:200", seenSum: "1:100", title: "t", deleted: null };
  expect(mergeScanned({ sum: "1:100", seenSum: "2:200", pinned: true }, scanned)).toMatchObject({ sum: "2:200", seenSum: "2:200", pinned: true, deleted: null });
  expect(mergeScanned(undefined, { ...scanned, seenSum: null }).seenSum).toBe(null); // new to the index: unseen
  expect(mergeScanned({ sum: "1:100" }, scanned).seenSum).toBe("1:100"); // no mark yet: the scan's (migration)
  const unchanged = { sum: "1:100", title: "t", modified: 1 }; // the scan's fast path: the old entry, no seenSum
  expect(mergeScanned(unchanged, unchanged).seenSum).toBe("1:100"); // migrated on the first scan, not at the next change
});

// ---- words inside drawings (finder step 5) ----
import { foundIn, needsRead, fitWords } from "./library.js";
import { wordsIn, titleOf, WORDS_CAP, WORDS_V, INDEX_LIMIT, utf8Bytes, eachAtMost } from "./drawing-files.js";

test("wordsIn: the drawing's text, labels too, deleted ones skipped, spaces collapsed, capped", () => {
  const els = [{ type: "text", text: "Auth\nflow" }, { type: "rectangle" }, { type: "text", text: "  token   refresh ", containerId: "r1" }, { type: "text", text: "gone", isDeleted: true }];
  expect(wordsIn(els)).toBe("Auth flow · token refresh");
  expect(wordsIn([{ type: "text", text: "x".repeat(WORDS_CAP + 50) }]).length).toBe(WORDS_CAP);
  expect(wordsIn([])).toBe("");
});

test("search: words inside a drawing match after its title, tags and repo", () => {
  const list = [E("a", { title: "Payments", words: "retry the webhook" }), E("b", { title: "Webhook design", words: "" }), E("c", { title: "Other", tags: ["webhook"] })];
  expect(search(list, "webhook").map((e) => e.name)).toEqual(["b", "c", "a"]);
  expect(search([E("d", { title: "Old" })], "webhook")).toEqual([]); // an entry from before words
});

test("foundIn: a short phrase around the match in the words, only when the title doesn't match", () => {
  const e = E("a", { title: "Payments", words: `${"intro ".repeat(20)}retry the webhook with backoff ${"tail ".repeat(20)}` });
  const f = foundIn(e, "Webhook");
  expect(f).toContain("retry the webhook with backoff");
  expect(f.startsWith("…") && f.endsWith("…")).toBe(true);
  expect(f.length).toBeLessThan(80);
  expect(foundIn(E("b", { title: "Webhook design", words: "webhook" }), "webhook")).toBeNull();
  expect(foundIn(E("c", { title: "x", words: "short webhook" }), "webhook")).toBe("short webhook");
});

test("needsRead: a new or changed drawing, or one whose words are missing or from before 10,000 characters, is read again", () => {
  const W = { words: "", wordsV: WORDS_V };
  expect(needsRead(undefined, "1:2")).toBe(true);
  expect(needsRead({ sum: "1:2", preview: "p.svg", ...W, words: "a" }, "1:3")).toBe(true);
  expect(needsRead({ sum: "1:2", preview: "p.svg" }, "1:2")).toBe(true);
  expect(needsRead({ sum: "1:2", preview: "p.svg", ...W }, "1:2")).toBe(false);
  expect(needsRead({ sum: "1:2", ...W }, "1:2")).toBe(true);
  expect(needsRead({ sum: "1:2", preview: "p.svg", words: "x".repeat(400) }, "1:2")).toBe(true); // cut at the old 400
});

test("wordsIn keeps a drawing's words up to 10,000 characters: a lecture's \"Write a patch\" at character 6,000 is found", () => {
  const els = [{ type: "text", text: "intro ".repeat(1000) }, { type: "text", text: "Write a patch" }];
  expect(wordsIn(els)).toContain("Write a patch");
  expect(WORDS_CAP).toBe(10_000);
});

test("fitWords: an index under the limit is kept as it is; over it, words are cut to one length until the written index.json fits", () => {
  const entry = (words) => ({ title: "t", words, sum: "1:2", preview: ".previews/x-1-2.svg", repos: [{ key: "github.com/a/b", name: "b" }], tags: [], seenSum: "1:2" });
  const written = (ix) => utf8Bytes(JSON.stringify(ix, null, 1) + "\n");
  const small = { v: 1, files: { a: entry("a".repeat(10)) } };
  expect(fitWords(small)).toBe(small);
  const kinds = { latin: () => "w".repeat(WORDS_CAP), quotes: () => 'say "hi" \\ '.repeat(WORDS_CAP / 12), mixed: () => "汉".repeat(3000) + "x".repeat(7000) };
  for (const [kind, words] of Object.entries(kinds)) {
    const big = { v: 1, files: Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`d${i}.excalidraw`, entry(words())])) };
    const fit = fitWords(big);
    expect([kind, written(fit) <= INDEX_LIMIT]).toEqual([kind, true]);
    expect(fitWords(fit)).toBe(fit); // fitted stays fitted: no rewrite on the next scan
    expect(fit.files["d0.excalidraw"].title).toBe("t");
  }
  expect(INDEX_LIMIT).toBeLessThan(1024 * 1024);
});

test("wordsIn reads the text as typed (originalText), not Excalidraw's wrapped copy", () => {
  expect(wordsIn([{ type: "text", text: "authenticat\nionService", originalText: "authenticationService" }])).toBe("authenticationService");
});

test("eachAtMost: runs every item, never more than n at once", async () => {
  let now = 0, most = 0;
  const done = [];
  await eachAtMost([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3, async (x) => { now++; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 1)); done.push(x); now--; });
  expect([most, done.sort((a, b) => a - b)]).toEqual([3, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]]);
});

import { needPicture } from "./library.js";
test("needPicture: after a scan, the newest drawings with no real picture for their version, at most n; trashed and broken ones skipped", () => {
  const e = (name, o) => ({ name, sum: "1:2", modified: 1, ...o });
  const entries = [e("old.excalidraw", { modified: 1 }), e("new.excalidraw", { modified: 9 }), e("done.excalidraw", { modified: 5 }), e("edited.excalidraw", { sum: "3:4", modified: 7 }),
    e("bin.excalidraw", { deleted: 3 }), e("bad.excalidraw", { broken: "x" }), e("nosum.excalidraw", { sum: undefined })];
  const names = ["done-1-2-121212.png", "edited-1-2-121212.png", "edited-1-2.svg"];
  expect(needPicture(entries, names, 10).map((x) => x.name)).toEqual(["new.excalidraw", "edited.excalidraw", "old.excalidraw"]);
  expect(needPicture(entries, names, 2).map((x) => x.name)).toEqual(["new.excalidraw", "edited.excalidraw"]);
});
