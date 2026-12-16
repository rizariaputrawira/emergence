// What the settings page shows and writes, kept pure for bun test. Every setting is a shared value the mod that owns
// it already reads, so a switch here is the same as the one in that mod. Herdr's own Settings has fixed sections a
// mod can't add to (frame/ is the app's), hence a page of our own.
//   get: shared, known: knownAgents() by key ({claude: true}) or null while it loads.
// A row: {id, name, about?, on, writes: [[key, value], …] for the flip}; one that can't flip has a note, no writes.
// A choice: {id, name, about, kind: "choice", value, options: [{value, label, writes}]}.
// An action: {id, name, about, open: [command, args]}: ↵ or its button runs it (the welcome page).


const flip = (id, name, about, on, writes) => ({ id, name, about, on, writes });

// The side mod's resident copy publishes {names, supported} (shared side.supported): mods can't import each other,
// and the list grows as adapters land. A harness never switched is on; only supported ones are saved (side's
// withoutStale drops the rest).
function sideRows(get, known) {
  const offer = get("side.supported");
  if (!offer) return [];
  const choices = get("side.harnesses") ?? {}, { names, supported } = offer;
  return Object.entries(names).map(([h, name]) => {
    const id = `side.${h}`, on = !!known?.[h] && choices[h] !== false;
    const note = !known ? "checking…" : !supported.includes(h) ? "coming" : !known[h] ? "not installed" : null;
    if (note) return { id, name, on, note };
    const next = Object.fromEntries(Object.entries({ ...choices, [h]: !on }).filter(([k]) => supported.includes(k)));
    return flip(id, name, null, on, [["side.harnesses", next]]);
  });
}

function quotaRows(get, known) {
  const offer = get("quota.supported");
  if (!offer) return [];
  const choices = get("quota.harnesses") ?? {}, avail = get("quota.available") ?? {}, { names, supported } = offer;
  return Object.entries(names).map(([h, name]) => {
    const id = `quota.${h}`, has = Boolean(known?.[h] || avail?.[h]), on = has && choices[h] !== false;
    const note = !known && !avail?.[h] ? "checking…" : !has ? "not installed" : null;
    if (note) return { id, name, on, note };
    const next = Object.fromEntries(Object.entries({ ...choices, [h]: !on }).filter(([k]) => supported.includes(k)));
    return flip(id, name, null, on, [["quota.harnesses", next]]);
  });
}

// One choice row over [value, label] pairs, writing shared `key`; a saved value it doesn't offer reads as `fallback`.
function choice(get, key, id, name, about, pairs, fallback) {
  const v = get(key), value = pairs.some(([k]) => k === v) ? v : fallback;
  return { id, name, kind: "choice", value, about, options: pairs.map(([k, label]) => ({ value: k, label, writes: [[key, k]] })) };
}

// How far back the Agents graph lists finished sub-agents, every harness alike: a week at most (a month was too much;
// Claude Code keeps transcripts ~30 days, so a week always reads). Shown once agent-graph says it reads it
// (agent-graph.historyOffered).
const HISTORY = [[1, "1 day"], [3, "3 days"], [7, "1 week"]];
const historyRow = (get) => choice(get, "agent-graph.history", "agents.history", "Sub-agent history",
  "How far back Agents lists finished sub-agents (a week at most).", HISTORY, 7);

// What's drawn behind the Agents graph and the Excalidraw canvas: agent-graph lib PATTERNS, by name (a test keeps the
// two lists equal). agent-graph and excalidraw read agent-graph.pattern. More than a few options show as a ‹ name › stepper.
export const PATTERN = [["none", "None"], ["sparse", "Sparse dots"], ["gravity", "Gravity"], ["fade", "Fading dots"],
  ["iso", "Isometric dots"], ["graph", "Graph paper"], ["topo", "Topographic"]];
const patternRow = (get) => choice(get, "agent-graph.pattern", "agents.pattern", "Background",
  "What's drawn behind the Agents graph and the Excalidraw canvas.", PATTERN, "sparse");

// Grain and Background strength, off to 25%. Both the Agents graph and the Excalidraw canvas read agent-graph.filmGrain
// (the film grain under their background) and agent-graph.dots (how strongly the background shows).
const PERCENTS = [0, 5, 10, 15, 20, 25].map((p) => [p, p ? `${p}%` : "Off"]);
const grainRow = (get) => choice(get, "agent-graph.filmGrain", "agents.grain", "Grain",
  "Fine film grain over the Agents graph and the Excalidraw canvas.", PERCENTS, 10);
export const DOTS_DEFAULT = 25;
const dotsRow = (get) => choice(get, "agent-graph.dots", "agents.dots", "Background strength",
  "How strongly the background shows.", PERCENTS, DOTS_DEFAULT);

// The sizes the person dragged sidebar sections to (shared sidebar.sized, kept by mods/inbox): off puts every
// section back to fitting its content. Nothing dragged: a note, no switch.
function sizedRow(get) {
  const name = "Dragged sizes", about = "Drag the lines between Spaces, Inbox, Ports and Side chats to size them; switch off to fit them all to their content again.";
  return Object.keys(get("sidebar.sized") ?? {}).length ? flip("sidebar.sized", name, about, true, [["sidebar.sized", null]])
    : { id: "sidebar.sized", name, about, on: false, note: "none: drag a line to set one" };
}

// Which of the sidebar's sections show (shared sidebar.off, {inbox?, ports?, "side-chats"?, quota?: true}; each reads its own).
const SHOW = [["inbox", "Inbox", "The agents waiting on you. Off: Alt+Shift+I goes straight to the first one."],
  ["ports", "Ports", "The servers on this machine, checked every 5 seconds. Off: not checked at all."],
  ["side-chats", "Side chats", "The open side chats. Off: only the list goes; chats keep running."],
  ["quota", "Quota", "Live 5h and 7d plan usage bars above Settings. Off: not checked at all."]];
function showRows(get) {
  const off = get("sidebar.off") ?? {};
  return SHOW.map(([id, name, about]) => flip(`show.${id}`, name, about, !off[id], [["sidebar.off", { ...off, [id]: !off[id] }]]));
}

// Which panels are pinned to the top-right bar (shared tabs.off, {files?, prs?, ...: true}); off moves them to ⋯.
const TOP_PANELS = [
  ["files", "Files", "Code files and Markdown preview. Off: moved to the ⋯ menu (Alt+Shift+F still works)."],
  ["prs", "Git", "Changes, Git log and pull requests. Off: moved to the ⋯ menu (Alt+Shift+R / G still work)."],
  ["kanban", "Kanban", "Agents in columns by status. Off: moved to the ⋯ menu (Alt+Shift+B still works)."],
  ["graph", "Agents", "Agent graph, sub-agents and shells. Off: moved to the ⋯ menu (Alt+Shift+A still works)."],
  ["side", "Side chats", "Forked agent side chats. Off: moved to the ⋯ menu (Alt+Shift+S still works)."],
  ["excalidraw", "Excalidraw", "Shared whiteboard for you and agents. Off: moved to the ⋯ menu (Alt+Shift+E still works)."],
  ["skills", "Library", "Installed skills and plugins. Off: moved to the ⋯ menu (Alt+Shift+Y still works)."],
  ["usage", "Usage", "Agent cost, output and rhythm. Off: moved to the ⋯ menu (Alt+Shift+U still works)."],
];
function panelRows(get) {
  const off = get("tabs.off") ?? {};
  return TOP_PANELS.map(([id, name, about]) => flip(`panel.${id}`, name, about, !off[id], [["tabs.off", { ...off, [id]: !off[id] }]]));
}

export function sections(get, known) {
  const names = get("tabs.names") === true, system = get("status.system") !== false, context = get("status.context") !== false;
  const split = get("pr-review.split") === true, big = get("skills.big") === true;
  return [
    { title: "Agents & Canvas", rows: [...(get("agent-graph.historyOffered") ? [historyRow(get)] : []), patternRow(get), dotsRow(get), grainRow(get)] },
    { title: "Sidebar", rows: [...showRows(get), sizedRow(get)] },
    { title: "Window", rows: [
      flip("tabs.names", "Panel names", "Every panel button says its name, not only the open one.", names, [["tabs.names", !names]]),
      flip("status.system", "System stats", "CPU, memory, disk and battery in the status bar. Off: not checked at all.", system, [["status.system", !system]]),
      flip("status.context", "Agent context", "The focused agent's context used, and where it compacts (Claude Code, omp, Codex, pi). Off: not read at all.",
        context, [["status.context", !context]])] },
    { title: "Top bar panels", about: "Panels pinned to the top-right bar. Off moves a panel to the ⋯ menu; its shortcut still works.", rows: panelRows(get) },
    { title: "Git", rows: [flip("prs.split", "Side by side diffs",
      "Old on the left, new on the right; in a panel, it needs about 800 px of diff.",
      split, [["pr-review.split", !split]])] },
    { title: "Library", rows: [flip("skills.big", "Large skill window",
      "Skills open almost screen-sized; dragging an edge keeps your size.",
      big, [["skills.big", !big], ["skills.wsize", null]])] }, // the window's own size toggle clears it too
    { title: "Side chats", about: "The harnesses Alt+/ opens a side chat for.", rows: sideRows(get, known),
      empty: "Shows once Side chats has loaded in the emergence layout." },
    { title: "Quota", about: "Harnesses shown in the sidebar quota bars.", rows: quotaRows(get, known),
      empty: "Shows once Quota has loaded in the emergence layout." },
    { title: "Welcome", about: "App-level preferences (theme, font, keymap) live in Herdr Settings.", rows: [{ id: "welcome", name: "Welcome page", about: "What Emergence adds, what to try first, and what's left to set up.",
      open: ["mod.open", { name: "emergence-welcome" }] }] },
  ];
}

// The rows that flip, in drawn order: what ↑/↓ walk.
export const toggles = (secs) => secs.flatMap((s) => s.rows).filter((r) => r.writes || r.options || r.open);

// What a key does to a row: a switch flips; a choice steps by dir (←/→, stopping at its ends) or, with 0 (↵/space),
// goes round. -> writes ([] when nothing changes).
export function choose(r, dir) {
  if (!r.options) return r.writes ?? [];
  const i = r.options.findIndex((o) => o.value === r.value), n = r.options.length;
  const j = dir === 0 ? (i + 1) % n : Math.max(0, Math.min(n - 1, i + dir));
  return j === i ? [] : r.options[j].writes;
}
