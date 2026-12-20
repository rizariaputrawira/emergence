import { expect, test } from "bun:test";
import { stand, colors, initCx } from "../stand-ins.js";
import { byId, tick, words } from "../sidebar-setup.js";
const { default: Welcome } = await import("./main.js");
const { default: Side } = await import("../side/main.js");
const { default: Quota } = await import("../quota/main.js");

test.each([[], ["claude"], ["claude-code"], ["claude-code", "!claude"], ["!claude-code"]]
  .map((keys) => [keys.join(",") || "absent", keys]))("Claude availability: %s", async (_label, keys) => {
  const installed = keys.some((key) => !key.startsWith("!"));
  const cachedQuota = keys.length ? { available: { claude: false }, harnesses: {
    claude: { status: "ok", groups: [{ id: "claude", name: "Claude", windows: [{ id: "5h", usedPct: 10, remainingPct: 90 }] }] },
  } } : undefined;
  stand.herdr = {
    theme: () => colors, shared: (key) => key === "quota.data" ? cachedQuota : undefined, setShared: () => {}, keys: () => [],
    settings: () => ({ zoom: 1, wsl: false }), appHome: () => "/app", run: () => {},
    layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: 268 } }] }),
    props: () => ({ auto: true, view: "harnesses" }),
    knownAgents: async () => keys.map((key) => ({ key: key.replace(/^!/, ""), installed: !key.startsWith("!") })),
    exec: async (cmd) => cmd === "python3" ? { code: 0, stdout: "{}" } : { code: 1 },
  };
  const mount = (View) => {
    const view = Object.create(View.prototype), cx = initCx();
    view.init({}, cx);
    return () => view.render(cx);
  };
  const welcome = mount(Welcome), side = mount(Side), quota = mount(Quota);
  await tick();
  expect(words(welcome()).filter((s) => s.startsWith("Found here:") || s.startsWith("No agents found")))
    .toEqual([installed ? "Found here: Claude Code" : "No agents found on this machine yet."]);
  expect(words(byId(side(), "h-claude")).includes("not installed")).toBe(!installed);
  expect(!!byId(quota(), "quota-row-claude")).toBe(installed);
});
