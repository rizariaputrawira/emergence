// Which harness an agent runs: one rule for Side sessions (mods/side), the Agents list's sub-agents (mods/agent-graph)
// and the status bar's context (mods/status-plus). Source of truth: shared/; copies are made by scripts/sync-shared.sh
// and checked in CI.

// What Herdr reports (an agent's OSC app name, or a program's key) -> the harness key.
const KEYS = { "claude-code": "claude", claude: "claude", opencode: "opencode", codex: "codex", pi: "pi", omp: "omp", antigravity: "antigravity", agy: "antigravity" };

export const harnessOf = (app, programKey) => KEYS[app] ?? KEYS[programKey] ?? null;

export function installedByKey(known) {
  const installed = new Map();
  for (const { key, installed: available } of known) {
    if (harnessOf(key) === "claude") installed.set("claude", !!(available || installed.get("claude")));
    else installed.set(key, !!available);
  }
  return Object.fromEntries(installed);
}
