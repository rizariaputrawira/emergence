import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { stand, colors, initCx, booking } from "../stand-ins.js";
import { all, byId, val, words, tick, live } from "../sidebar-setup.js";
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

function mountQuota(popup = false) {
  const view = Object.create(Quota.prototype), cx = initCx(), afters = [];
  cx.timer.after = booking(() => afters);
  viewProps = popup ? { popup: true } : {};
  view.init({}, cx);
  return {
    cx, afters,
    draw: () => view.render(cx),
    close: () => view.close(cx),
    fire(ms, context = cx) {
      const i = afters.findIndex((t) => t.ms === ms);
      expect(i).toBeGreaterThanOrEqual(0);
      afters.splice(i, 1)[0].fn(context);
    },
  };
}

const deadline = 20000;
const seedTime = new Date(2026, 0, 2, 3, 4, 5).getTime();
const seedLabel = "Checked 2026-01-02 03:04:05";
const response = (batch) => ({ code: 0, stdout: JSON.stringify(batch), stderr: "" });
const click = (mounted, id) => val(byId(mounted.draw(), id), "on_click")({}, mounted.cx);
const refresh = (mounted) => byId(mounted.draw(), "quota-refresh");
const icon = (button) => all(button).find((node) => node?.calls?.[0]?.[0] === "svg");
const spinning = (mounted) => val(icon(refresh(mounted)), "spin");
const reading = (usedPct) => ({
  status: "ok", groups: [{ id: "g1", name: "All", windows: [{ id: "5h", label: "5h", usedPct }] }],
});
const ompBatch = (usedPct) => ({ fetchedAt: SAMPLE.fetchedAt, harnesses: { omp: reading(usedPct) } });

describe("Quota refresh lifecycle", () => {
  let clock;
  beforeEach(() => { clock = spyOn(Date, "now").mockReturnValue(seedTime); });
  afterEach(() => { clock.mockRestore(); });

  test.each([false, true])("times out and ignores the old result (old result during retry: %p)", async (duringRetry) => {
    const side = mountQuota();
    await tick();
    const popup = mountQuota(true);
    const waiting = [];
    stand.herdr.exec = (_cmd, _args, { timeout }) => {
      expect(timeout).toBe(deadline);
      execCalls++;
      return new Promise((resolve) => waiting.push(resolve));
    };

    clock.mockReturnValue(seedTime + 1000);
    click(side, "quota-refresh");
    click(side, "quota-refresh");
    val(side.draw(), "on_key_down")({ keystroke: "r" }, side.cx);
    click(popup, "qp-refresh");
    side.draw();
    side.cx.every(POLL_MS);
    expect(execCalls).toBe(2);
    expect(side.afters.map((t) => t.ms)).toEqual([deadline]);
    expect(spinning(side)).toBe(900);
    expect(words(refresh(side))).toContain("Checking…");
    expect(words(popup.draw())).toContain("Refreshing…");

    clock.mockReturnValue(seedTime + 21000);
    const timerCx = initCx(), oldNotified = side.cx.notified;
    side.fire(deadline, timerCx);
    expect(timerCx.notified).toBe(1);
    expect(side.cx.notified).toBe(oldNotified);
    expect(shares["quota.fetching"]).toBe(false);
    expect(shares["quota.available"].omp).toBe(true);
    expect(shares["quota.data"].fetchedAt).toBe(SAMPLE.fetchedAt);
    expect(spinning(side)).toBeUndefined();
    expect(words(refresh(side))).toContain("Stale · Retry");
    const staleRow = byId(side.draw(), "quota-row-omp");
    expect(words(staleRow)).toEqual(["! OMP", "5h", "10%", "7d", "59%"]);
    expect(val(staleRow, "tooltip")).toContain(`${seedLabel}\nStale (Refresh timed out)`);
    const stalePopup = popup.draw();
    expect(words(stalePopup)).not.toContain("Refreshing…");
    expect(words(stalePopup)).toContain("Stale data");
    expect(words(byId(stalePopup, "qp-refresh"))).toContain("Retry");
    expect(words(byId(stalePopup, "qp-card-omp"))).toEqual(expect.arrayContaining(["10% used", seedLabel, "Stale · Refresh timed out"]));

    click(popup, "qp-refresh");
    side.draw();
    side.fire(0);
    expect(execCalls).toBe(3);
    const canceledDeadline = side.afters.find((t) => t.ms === deadline).fn;
    if (duringRetry) {
      waiting[0](response(ompBatch(91)));
      await tick();
      expect(shares["quota.fetching"]).toBe(true);
      expect(spinning(side)).toBe(900);
      expect(words(byId(side.draw(), "quota-row-omp"))).toContain("10%");
    }

    clock.mockReturnValue(seedTime + 22000);
    waiting[1](response(ompBatch(35)));
    await tick();
    expect(side.afters).toEqual([]);
    canceledDeadline(initCx());
    if (!duringRetry) {
      waiting[0](response(ompBatch(91)));
      await tick();
    }
    expect(shares["quota.fetching"]).toBe(false);
    expect(words(byId(side.draw(), "quota-row-omp"))).toContain("35%");
    expect(words(byId(popup.draw(), "qp-card-omp"))).toContain("Checked 2026-01-02 03:04:27");
    expect(val(byId(side.draw(), "quota-row-omp"), "tooltip")).not.toContain("Stale");
  });

  test("popup click and Enter while busy do not enqueue a check for after completion", async () => {
    let complete;
    stand.herdr.exec = () => {
      execCalls++;
      return new Promise((resolve) => { complete = resolve; });
    };
    const side = mountQuota(), popup = mountQuota(true);
    click(popup, "qp-refresh");
    val(popup.draw(), "on_key_down")({ key: "enter" }, { ...popup.cx, stop_propagation() {} });
    complete(response(ompBatch(23)));
    await tick();
    side.draw();
    expect(side.afters).toEqual([]);
    expect(execCalls).toBe(1);
  });

  test("closing the popup leaves the sidebar check active; closing the sidebar invalidates it", async () => {
    const side = mountQuota();
    await tick();
    const popup = mountQuota(true);
    let complete;
    stand.herdr.exec = () => new Promise((resolve) => { complete = resolve; });
    click(side, "quota-refresh");
    await popup.close();
    expect(shares["quota.fetching"]).toBe(true);
    expect(side.afters.map((t) => t.ms)).toEqual([deadline]);

    const before = shares["quota.data"];
    await side.close();
    expect(shares["quota.fetching"]).toBe(false);
    expect(side.afters).toEqual([]);
    complete(response(ompBatch(97)));
    await tick();
    expect(shares["quota.data"]).toBe(before);
  });

  test("a replacement sidebar owns refresh even if the outgoing view never closed", async () => {
    const requests = [];
    stand.herdr.exec = () => new Promise((resolve) => requests.push(resolve));
    const outgoing = mountQuota();
    const current = mountQuota();
    outgoing.fire(deadline);
    requests[0](response(ompBatch(97)));
    await tick();
    expect(shares["quota.data"]).toBeUndefined();
    expect(shares["quota.fetching"]).toBe(true);
    await outgoing.close();
    expect(shares["quota.fetching"]).toBe(true);

    requests[1](response(ompBatch(23)));
    await tick();
    expect(words(byId(current.draw(), "quota-row-omp"))).toContain("23%");
    expect(shares["quota.fetching"]).toBe(false);
  });

  const failures = [
    ["rejected exec", async () => { throw new Error("private command detail"); }],
    ["invalid JSON", async () => ({ code: 0, stdout: "private command detail" })],
    ["nonzero exit", async () => ({ ...response(ompBatch(97)), code: 1, stderr: "private command detail" })],
    ["empty stdout", async () => ({ code: 0, stdout: "", stderr: "private command detail" })],
    ["absent map", async () => response({ fetchedAt: SAMPLE.fetchedAt })],
    ["empty map", async () => response({ harnesses: {} })],
  ];
  for (const [name, exec] of failures) {
    test.each([false, true])(`${name} is retryable (cached reading: %p)`, async (cached) => {
      if (!cached) stand.herdr.exec = exec;
      const side = mountQuota();
      await tick();
      if (cached) {
        stand.herdr.exec = exec;
        click(side, "quota-refresh");
        await tick();
      }
      expect(side.afters).toEqual([]);
      expect(shares["quota.fetching"]).toBe(false);
      expect(shares["quota.available"].omp).toBe(cached);
      const root = side.draw();
      const target = byId(root, cached ? "quota-row-omp" : "quota-error");
      expect(val(target, "tooltip")).toContain("Refresh failed");
      expect(val(target, "tooltip")).not.toContain("private command detail");
      if (cached) {
        expect(words(root)).toContain("Stale · Retry");
        expect(words(target)).toContain("10%");
        expect(val(target, "tooltip")).toContain(seedLabel);
      } else {
        expect(words(target)).toContain("Retry");
        expect(byId(root, "quota-row-omp")).toBeUndefined();
        expect(shares["quota.data"].fetchedAt).toBeUndefined();
      }

      clock.mockReturnValue(seedTime + 1000);
      stand.herdr.exec = async () => response({ ...SAMPLE, harnesses: { ...SAMPLE.harnesses, omp: reading(30) } });
      click(side, cached ? "quota-refresh" : "quota-error");
      await tick();
      expect(words(byId(side.draw(), "quota-row-omp"))).toContain("30%");
      expect(words(refresh(side))).toContain("Checked 03:04:06");
      expect(byId(side.draw(), "quota-error")).toBeUndefined();
    });
  }

  test("a first explicit source failure offers Retry, while unconfigured sources alone do not", async () => {
    stand.herdr.exec = async () => response({ harnesses: { omp: { status: "error", error: "Not readable" } } });
    const side = mountQuota();
    await tick();
    expect(words(byId(side.draw(), "quota-error"))).toContain("Retry");
    stand.herdr.exec = async () => response({ harnesses: { omp: { status: "unavailable" } } });
    click(side, "quota-error");
    await tick();
    expect(byId(side.draw(), "quota-error")).toBeUndefined();
    expect(byId(side.draw(), "quota-row-omp")).toBeUndefined();
  });

  test("an opted-out reading does not hide the Retry strip for an enabled source error", async () => {
    shares["quota.harnesses"] = { antigravity: false };
    stand.herdr.exec = async () => response({ harnesses: {
      omp: { status: "error" }, antigravity: reading(15),
    } });
    const side = mountQuota();
    await tick();
    expect(byId(side.draw(), "quota-row-antigravity")).toBeUndefined();
    expect(words(byId(side.draw(), "quota-error"))).toContain("Retry");

    shares["quota.harnesses"] = { antigravity: false, omp: false };
    expect(byId(side.draw(), "quota-error")).toBeUndefined();
    shares["quota.harnesses"] = { antigravity: false };
    expect(words(byId(side.draw(), "quota-error"))).toContain("Retry");
  });

  test("an initial timeout with no readings ends the spinner and offers Retry", async () => {
    stand.herdr.exec = () => new Promise(() => {});
    const side = mountQuota();
    expect(words(refresh(side))).toContain("Checking…");
    side.fire(deadline);
    const failure = byId(side.draw(), "quota-error");
    expect(words(failure)).toContain("Retry");
    expect(val(failure, "tooltip")).toBe("Refresh timed out");
    expect(spinning(side)).toBeUndefined();
  });

  test.each([268, 220])("shows per-source outcomes and keeps refresh and bars rendered at %ipx", async (width) => {
    sidebar.size.px = width;
    const first = {
      harnesses: {
        omp: reading(10),
        antigravity: { status: "ok", groups: [
          { ...reading(14).groups[0], id: "gemini", name: "Gemini Models" },
          { ...reading(65).groups[0], id: "other", name: "Other Models" },
        ] },
        codex: reading(31),
      },
    };
    stand.herdr.exec = async () => response(first);
    const side = mountQuota(), popup = mountQuota(true);
    await tick();

    expect(words(refresh(side))).toContain("Checked 03:04:05");
    expect(val(icon(refresh(side)), "size")).toBe(12);
    expect(val(refresh(side), "role")).toBe("button");
    expect(words(byId(popup.draw(), "qp-card-codex"))).toEqual(expect.arrayContaining(["Saved session limits", seedLabel, "31% used"]));

    clock.mockReturnValue(seedTime + 5000);
    stand.herdr.exec = async () => response({ harnesses: {
      omp: first.harnesses.omp,
      antigravity: { status: "unavailable" },
      codex: first.harnesses.codex,
    } });
    click(side, "quota-refresh");
    await tick();
    const root = side.draw();
    expect(words(byId(root, "quota-row-omp"))).toEqual(expect.arrayContaining(["OMP", "10%"]));
    expect(val(byId(root, "quota-row-omp"), "tooltip")).toContain("Checked 2026-01-02 03:04:10");
    expect(words(byId(root, "quota-group-head-antigravity"))).toContain("! Antigravity");
    for (const [id, pct] of [["gemini", 14], ["other", 65]]) {
      const row = byId(root, `quota-row-antigravity:${id}`);
      expect(words(row)).toContain(`${pct}%`);
      expect(val(row, "tooltip")).toContain(`${seedLabel}\nStale (Source unavailable)`);
    }
    expect(words(byId(popup.draw(), "qp-card-antigravity"))).toEqual(expect.arrayContaining(["Stale · Source unavailable", seedLabel, "14% used", "65% used"]));
    expect(words(byId(popup.draw(), "qp-card-omp"))).toContain("Checked 2026-01-02 03:04:10");
    expect(shares["quota.available"].antigravity).toBe(true);

    shares["quota.harnesses"] = { antigravity: false, codex: false };
    expect(words(refresh(side))).toContain("Checked 03:04:10");
    expect(byId(side.draw(), "quota-group-antigravity")).toBeUndefined();
    expect(byId(popup.draw(), "qp-card-antigravity")).toBeUndefined();
    expect(byId(popup.draw(), "qp-card-codex")).toBeUndefined();
  });

  test("folded startup skips auto work, permits header refresh, and rechecks exactly when overdue", async () => {
    shares["sidebar.folds"] = { quota: true };
    const side = mountQuota();
    side.cx.every(POLL_MS);
    expect(execCalls).toBe(0);
    click(side, "quota-refresh");
    await tick();
    expect(execCalls).toBe(1);

    clock.mockReturnValue(seedTime + POLL_MS - 1);
    click(side, "quota-fold");
    side.draw();
    expect(side.afters).toEqual([]);
    expect(execCalls).toBe(1);

    click(side, "quota-fold");
    side.draw();
    clock.mockReturnValue(seedTime + POLL_MS);
    click(side, "quota-fold");
    side.draw();
    side.draw();
    expect(side.afters.map((t) => t.ms)).toEqual([0]);
    side.fire(0);
    expect(execCalls).toBe(2);
    await tick();
  });

  test("reopening an overdue sidebar refreshes even if Herdr did not draw it while hidden", async () => {
    const side = mountQuota();
    await tick();
    side.draw();

    sidebar.hidden = true;
    clock.mockReturnValue(seedTime + POLL_MS);
    side.cx.every(POLL_MS);
    expect(execCalls).toBe(1);
    shares["sidebar.shown"] = Date.now();
    sidebar.hidden = false;
    side.draw();
    side.fire(0);
    expect(execCalls).toBe(2);
    await tick();
  });

  test("deferred visibility work is rechecked and a concurrent popup request coalesces", async () => {
    sidebar.hidden = true;
    const side = mountQuota(), popup = mountQuota(true);
    side.draw();
    expect(execCalls).toBe(0);

    sidebar.hidden = false;
    side.draw();
    sidebar.hidden = true;
    side.fire(0);
    expect(execCalls).toBe(0);

    sidebar.hidden = false;
    side.draw();
    click(popup, "qp-refresh");
    side.draw();
    expect(side.afters.map((t) => t.ms)).toEqual([0]);
    // The manual request is still allowed if the sidebar gets folded before the timer runs.
    shares["sidebar.folds"] = { quota: true };
    side.fire(0);
    await tick();
    expect(execCalls).toBe(1);

    val(popup.draw(), "on_key_down")({ key: "enter" }, { ...popup.cx, stop_propagation() {} });
    side.draw();
    side.fire(0);
    await tick();
    expect(execCalls).toBe(2);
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
