import { describe, test, expect, beforeEach } from "bun:test";
import { stand, colors, initCx } from "../stand-ins.js";
import { byId, val, tick, live } from "../sidebar-setup.js";
import { HEADER_H, GROUP_HEADER_H, ROW_H, PAD_B, POLL_MS } from "./lib.js";

const { default: Quota } = await import("./main.js");

const SAMPLE = {
  fetchedAt: 1797387573186,
  harnesses: {
    omp: {
      status: "ok",
      groups: [{ id: "g1", name: "openai-codex (plus)", windows: [
        { id: "5h", label: "5h", usedPct: 10, remainingPct: 90, resetsAt: null },
        { id: "7d", label: "7d", usedPct: 59, remainingPct: 41, resetsAt: null },
      ] }],
    },
    antigravity: {
      status: "ok",
      groups: [{ id: "g2", name: "Gemini Models", windows: [
        { id: "5h", label: "5h", usedPct: 2, remainingPct: 98, resetsAt: null },
        { id: "7d", label: "7d", usedPct: 15, remainingPct: 85, resetsAt: null },
      ] }],
    },
  },
};

let shares, ran, overlays, execCalls, sidebar, quotaPx, viewProps;

beforeEach(() => {
  shares = {};
  ran = [];
  overlays = [];
  execCalls = 0;
  sidebar = { id: "sidebar", size: { px: 268 }, hidden: false };
  quotaPx = 0;
  viewProps = {};
  stand.herdr = {
    theme: () => colors,
    props: () => viewProps,
    settings: () => ({ zoom: 1, wsl: false }),
    appHome: () => "/app",
    shared: (k) => shares[k],
    setShared: (k, v) => { shares[k] = v; },
    layout: () => ({
      id: "root",
      children: [{ ...sidebar, children: [{ id: "quota", size: { px: quotaPx } }] }],
    }),
    run: (cmd, args) => {
      ran.push([cmd, args]);
      if (cmd === "layout.resize" && args.id === "quota") quotaPx = args.px;
    },
    knownAgents: async () => [{ key: "omp", installed: true }, { key: "antigravity", installed: true }],
    exec: async () => {
      execCalls++;
      return { code: 0, stdout: JSON.stringify(SAMPLE), stderr: "" };
    },
    openOverlay: (o) => overlays.push(o),
    closeOverlay: () => {},
  };
});

describe("Quota sidebar strip", () => {
  test("fetches on init, renders rows, resizes layout, and opens dialog on row click", async () => {
    const view = Object.create(Quota.prototype), cx = initCx();
    view.init({}, cx);
    await tick();
    expect(execCalls).toBe(1);
    expect(shares["quota.supported"].supported).toEqual(["omp", "antigravity", "claude", "codex"]);

    const root = view.render(cx);
    expect(quotaPx).toBe(HEADER_H + 2 * ROW_H + PAD_B);
    const ompRow = byId(root, "quota-row-omp");
    expect(ompRow).toBeTruthy();
    val(ompRow, "on_click")();
    expect(overlays.length).toBe(1);
    expect(overlays[0]).toMatchObject({ mod: "quota", props: { popup: true, harness: "omp" }, kind: "dialog" });
  });

  test("folding toggles sidebar.folds.quota and resizes to HEADER_H", async () => {
    const view = Object.create(Quota.prototype), cx = initCx();
    view.init({}, cx);
    await tick();
    const root = view.render(cx);
    val(byId(root, "quota-fold"), "on_click")();
    expect(shares["sidebar.folds"]).toEqual({ quota: true });
    view.render(cx);
    expect(quotaPx).toBe(HEADER_H);
  });

  test("timer does not poll when sidebar is hidden, off, or folded", async () => {
    const view = Object.create(Quota.prototype), cx = initCx();
    view.init({}, cx);
    await tick();
    expect(execCalls).toBe(1);

    sidebar.hidden = true;
    cx.every(POLL_MS);
    expect(execCalls).toBe(1);

    sidebar.hidden = false;
    shares["sidebar.off"] = { quota: true };
    cx.every(POLL_MS);
    expect(execCalls).toBe(1);

    shares["sidebar.off"] = {};
    shares["sidebar.folds"] = { quota: true };
    cx.every(POLL_MS);
    expect(execCalls).toBe(1);

    shares["sidebar.folds"] = {};
    cx.every(POLL_MS);
    expect(execCalls).toBe(2);
  });

  test("expands multi-group harnesses into separate rows and opens parent harness popup", async () => {
    shares["quota.data"] = {
      fetchedAt: 1797387573186,
      harnesses: {
        omp: SAMPLE.harnesses.omp,
        antigravity: {
          status: "ok",
          groups: [
            { id: "gemini-models", name: "Gemini Models", windows: [{ id: "5h", label: "5h", usedPct: 14, resetsAt: null }, { id: "7d", label: "7d", usedPct: 60, resetsAt: null }] },
            { id: "claude-and-gpt-models", name: "Claude and GPT models", windows: [{ id: "5h", label: "5h", usedPct: 100, resetsAt: null }, { id: "7d", label: "7d", usedPct: 50, resetsAt: null }] },
          ],
        },
      },
    };
    const view = Object.create(Quota.prototype), cx = initCx();
    view.init({}, cx);
    const root = view.render(cx);
    expect(quotaPx).toBe(HEADER_H + 3 * ROW_H + GROUP_HEADER_H + PAD_B);
    const grp = byId(root, "quota-group-antigravity");
    const head = byId(root, "quota-group-head-antigravity");
    const g1 = byId(root, "quota-row-antigravity:gemini-models");
    const g2 = byId(root, "quota-row-antigravity:claude-and-gpt-models");
    expect(grp).toBeTruthy();
    expect(head).toBeTruthy();
    expect(g1).toBeTruthy();
    expect(g2).toBeTruthy();
    val(head, "on_click")();
    val(g2, "on_click")();
    expect(overlays[0]).toMatchObject({ mod: "quota", props: { popup: true, harness: "antigravity" }, kind: "dialog" });
    expect(overlays[1]).toMatchObject({ mod: "quota", props: { popup: true, harness: "antigravity" }, kind: "dialog" });
  });
});

async function quotaCommands() {
  const view = Object.create(Quota.prototype), cx = initCx(), took = [];
  let next;
  stand.herdr.nextCommand = () => new Promise((resolve) => { next = resolve; });
  cx.focus_handle = () => ({
    is_focused: () => cx.focus,
    focus: () => { took.push(shares["sidebar.folds"]); cx.focus = true; },
  });
  view.init({}, cx);
  await tick();
  ran.length = 0;
  return { cx, took, draw: () => view.render(cx), give: async (command) => { next(command); await tick(); } };
}

describe("Quota sidebar navigation", () => {
  test("down unfolds available Quota before taking the keyboard; Ctrl+K goes to Ports", async () => {
    shares["quota.data"] = SAMPLE;
    shares["sidebar.folds"] = { quota: true, ports: true };
    const quota = await quotaCommands();
    await quota.give("down");
    expect(quota.took).toEqual([{ ports: true }]);
    expect(ran).toEqual([]);
    val(quota.draw(), "on_key_down")({ keystroke: "ctrl-k" }, quota.cx);
    expect(ran.filter(([command]) => command !== "layout.resize")).toEqual([["ports.up", undefined]]);
  });

  test.each(["off", "hidden", "empty"])("down from %s Quota goes back to Ports", async (reason) => {
    if (reason === "off") shares["sidebar.off"] = { quota: true };
    if (reason === "hidden") sidebar.hidden = true;
    if (reason !== "empty") shares["quota.data"] = SAMPLE;
    else stand.herdr.exec = async () => ({ code: 1, stdout: "", stderr: "" });
    const quota = await quotaCommands();
    await quota.give("down");
    expect([ran, quota.took]).toEqual([[["ports.up", undefined]], []]);
  });

  test.each([false, true])("empty Ports and unavailable Quota hand back to Inbox or Spaces (Inbox off: %p)", async (inboxOff) => {
    shares["sidebar.off"] = { inbox: inboxOff, quota: true };
    shares["sidebar.keys"] = "spaces";
    shares["quota.data"] = SAMPLE;
    const host = stand.herdr;
    const ports = await live("ports", { has: { rows: [] }, herdr: host });
    const inbox = await live("inbox", { herdr: host });
    const spaces = await live("spaces-plus", { herdr: host });
    const quota = await quotaCommands();

    await ports.give("down");
    const [toQuota] = ran.shift();
    expect(toQuota).toBe("quota.down");
    await quota.give(toQuota.split(".")[1]);
    const [toPorts] = ran.shift();
    expect(toPorts).toBe("ports.up");
    await ports.give(toPorts.split(".")[1]);
    const [toOwner] = ran.shift();
    expect(toOwner).toBe(inboxOff ? "spaces-plus.focus" : "inbox.focus");
    await (inboxOff ? spaces : inbox).give(toOwner.split(".")[1]);

    expect([ports.cx.focus, quota.cx.focus, inbox.cx.focus, spaces.cx.focus, ran]).toEqual([false, false, !inboxOff, inboxOff, []]);
  });
});

describe("Quota popup", () => {
  test("renders cards, Escape dismisses, Refresh sets quota.refreshAt, Settings opens emergence-settings", async () => {
    shares["quota.data"] = SAMPLE;
    viewProps = { popup: true, harness: "antigravity" };
    const view = Object.create(Quota.prototype), cx = initCx();
    view.init({}, cx);
    const root = view.render(cx);
    expect(byId(root, "qp-card-antigravity")).toBeTruthy();
    expect(byId(root, "qp-card-omp")).toBeTruthy();

    val(byId(root, "qp-refresh"), "on_click")({}, cx);
    expect(shares["quota.refreshAt"]).toBeGreaterThan(0);

    val(byId(root, "qp-settings"), "on_click")({}, cx);
    expect(ran).toContainEqual(["mod.open", { name: "emergence-settings" }]);
  });
});
