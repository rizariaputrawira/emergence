// The one way into subagents.py (the JS↔Python seam; its protocol is the docstring at the top of subagents.py): the
// path, the flag and the timeout, and every failure in subagents.py's own shape, {error: {code, message}} (code
// "failed" when it couldn't run or gave no JSON), so a caller reads one shape. Each caller keeps its own policy:
// the graph keeps its last answer on a failed scan; a sub-agent's details say what went wrong (lib historyHint).
import { exec, appHome, settings } from "herdr";

const execHome = () => {
  const h = appHome();
  return settings()?.wsl ? h.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/mnt/${d.toLowerCase()}/`).replace(/\\/g, "/") : h;
};

const TIMEOUT_MS = 20000, CTX_TIMEOUT_MS = 10000;

async function ask(flag, req, script = "agent-graph/subagents.py", timeout = TIMEOUT_MS) {
  const r = await exec("python3", ["-B", `${execHome()}/mods/${script}`, flag, JSON.stringify(req)], { timeout })
    .catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
  try { return JSON.parse(r.stdout); } catch { return { error: { code: "failed", message: (r.stderr || "subagents.py gave no answer").trim().split("\n").pop() } }; }
}

// agents: lib subRequests -> {agents: {address: …}} | {error}
export const scan = (agents) => ask("--json", agents);
// req: lib detailRequest -> {detail} | {error}
export const detail = (req) => ask("--detail", req);
// One step's input and the start of its output, read when opened -> {step} | {error}
export const step = (req, call) => ask("--step", { ...req, call });
// One open shell's command and the end of its output, read when its window opens and while it's open -> {shell} | {error}
export const shell = (req) => ask("--shell", req);

// And status-plus's context.py, for the list's figures: lib ctxRequests -> {address: its answer}, or null when it failed.
export async function contexts(req) {
  const c = await ask("--sessions", req, "status-plus/context.py", CTX_TIMEOUT_MS);
  return c.error ? null : c;
}
