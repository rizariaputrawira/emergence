// The one way into subagents.py (the JS↔Python seam; its protocol is the docstring at the top of subagents.py): the
// path, the flag and the timeout, and every failure in subagents.py's own shape, {error: {code, message}} (code
// "failed" when it couldn't run or gave no JSON), so a caller reads one shape. Each caller keeps its own policy:
// the graph keeps its last answer on a failed scan; a sub-agent's details say what went wrong (lib historyHint).
import { exec } from "herdr";
import { execPath, pythonCmd, toExecPath } from "./exec-path.js";

const TIMEOUT_MS = 20000, CTX_TIMEOUT_MS = 10000;

function runtimePaths(req) {
  if (req?.harness !== "claude") return req;
  return { ...req, cwd: toExecPath(req.cwd), top: toExecPath(req.top) };
}

async function ask(flag, req, script = "agent-graph/subagents.py", timeout = TIMEOUT_MS) {
  const payload = Array.isArray(req) ? req.map(runtimePaths) : runtimePaths(req);
  const r = await exec(pythonCmd(), ["-B", execPath("mods", script), flag, JSON.stringify(payload)], { timeout })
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
