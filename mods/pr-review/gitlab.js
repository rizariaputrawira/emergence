// GitLab through `glab` (REST v4 via `glab api`): the same functions and shapes as github.js, so the panel has one
// code path. All but repoInfo take what repoInfo gave (info), and put its host and its project's number in their
// command, so glab takes neither from the folder; extra trailing args some calls take here (the thread id for a
// reply, the MR number for edits, deletes and resolves) are ignored by github.js.
import { exec } from "herdr";
import { mapMR, glStates, mapThreads, commitDiffText, position, versionFor } from "./gitlab-map.js";
import { webHost, webUrl, commitPath } from "./web-url.js";

const MAX_TEXT = 2_000_000;
const capText = (s) => (s && s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n... [diff truncated at 2 MB]\n` : s);

async function run(id, args, timeout) {
  const r = await exec("glab", args, { cwd: id.repo, on: id.machine, timeout });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").map((l) => l.trim()).find(Boolean) || `glab exited ${r.code}`);
  return r.stdout;
}
// The host and project a lookup loaded, for a command. It throws unless the project has a number and its address is
// exactly http(s)://host/group/project (web-url.js webHost): a number alone is another project on another host, and
// `glab api --hostname` takes a host alone, no port or subfolder (glab 1.132's source; its help doesn't say). Only
// repoInfo runs glab without it.
function named(info) {
  const host = webHost(info?.url, info?.nwo);
  if (!host || !Number.isSafeInteger(info.id) || info.id < 1) {
    throw new Error(`Nothing was read or sent: PR review needs a numbered GitLab project at an address like https://host/group/project, with no port or subfolder. This one is number ${info?.id ?? "missing"} at ${info?.url ?? "missing"}.`);
  }
  return { host, project: `projects/${info.id}` };
}
// `glab api --hostname host … <endpoint>`: endpoint(project) gives it, under "projects/<number>" unless it's the user's.
const call = async (id, info, endpoint, more = [], timeout) => { const p = named(info); return run(id, ["api", "--hostname", p.host, ...more, endpoint(p.project)], timeout); };
// ndjson: one item per line, every page (`--paginate` alone glues pages together as `][`).
const api = async (id, info, endpoint) =>
  (await call(id, info, endpoint, ["--paginate", "--output", "ndjson"])).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const one = async (id, info, endpoint) => (await api(id, info, endpoint))[0];
// Writes (a comment body, maybe more fields): glab refuses --paginate on anything but GET.
const send = async (id, info, method, endpoint, body, more = []) => JSON.parse((await call(id, info, endpoint, ["-X", method, "-f", `body=${body}`, ...more])) || "null");
const mr = (n, rest = "") => (project) => `${project}/merge_requests/${n}${rest}`;

export async function repoInfo(id) {
  const r = JSON.parse(await run(id, ["repo", "view", "-F", "json"], 30000));
  return { nwo: r.path_with_namespace, url: r.web_url, id: r.id, defaultBranch: r.default_branch || null };
}

export async function listPRs(id, info, state, search, timeout) {
  const q = search ? `&search=${encodeURIComponent(search)}` : "";
  // One page a state, the 100 last updated, as gh's --limit 100: --paginate would walk every MR the project ever had.
  const lists = await Promise.all(glStates(state).map(async (s) => JSON.parse(await call(id, info, (p) => `${p}/merge_requests?state=${s}&per_page=100&order_by=updated_at${q}`, [], timeout))));
  return lists.flat().map(mapMR).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}
export const viewPR = async (id, info, number) => mapMR(await one(id, info, mr(number)));
// None: no GitLab project has been tried with it yet, so nothing is asked, and no head means nothing shows.
export const prHealth = async () => ({ oid: null, checks: null, conflicts: false });
// None: no GitLab project has been tried with it yet, so nothing is asked.
export const mergedPRs = async () => [];
export const commitUrl = (info, oid) => webUrl(info, commitPath("gitlab", oid));

// The endpoint `glab mr diff --raw` reads (glab 1.132's source; its help doesn't name it), by the project's number like every other call.
export const prDiff = async (id, info, number) => capText(await call(id, info, mr(number, "/raw_diffs"), [], 120000));
// Oldest first, as github.js.
export const prCommits = async (id, info, number) => (await api(id, info, mr(number, "/commits"))).reverse()
  .map((c) => ({ oid: c.id, headline: c.title, author: c.author_name || "", at: c.committed_date }));
export const commitDiff = async (id, info, oid) => capText(commitDiffText(await api(id, info, (p) => `${p}/repository/commits/${oid}/diff`)));
export const fileAt = (id, info, path, ref) =>
  call(id, info, (p) => `${p}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`, [], 120000);

const me = new Map(); // machine, folder and host → the signed-in user there, asked once (two hosts can have two accounts)
export async function threads(id, info, number) {
  const [discussions, m] = await Promise.all([api(id, info, mr(number, "/discussions")), one(id, info, mr(number))]);
  const key = `${id.machine}|${id.repo}|${named(info).host}`;
  if (!me.has(key)) me.set(key, (await one(id, info, () => "user")).username);
  return mapThreads(discussions, m, me.get(key));
}

export const postComment = (id, info, number, body) => send(id, info, "POST", mr(number, "/notes"), body);

// payload as github.js's plus anchor ({ start, end } rows' { old, new }) and old_path. Placed on the MR version its
// commit_id belongs to; a range carries line codes (sha1 of the path).
export async function createComment(id, info, number, payload) {
  const v = versionFor(await api(id, info, mr(number, "/versions")), payload.commit_id);
  let lineCode = null;
  if (payload.start_line != null) {
    // sha1sum (coreutils) or shasum (perl, macOS): a machine may have only one.
    const sha = (await exec("sh", ["-c", 'printf %s "$1" | { sha1sum 2>/dev/null || shasum -a 1; }', "sh", payload.path], { on: id.machine })).stdout.split(" ")[0];
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("A range needs sha1sum or shasum on that machine; comment on one line instead.");
    lineCode = (o, n) => `${sha}_${o}_${n}`;
  }
  return send(id, info, "POST", mr(number, "/discussions"), payload.body, ["-F", `position=${JSON.stringify(position(payload, v, lineCode))}`]);
}
export const reply = (id, info, number, _commentId, body, threadId) =>
  send(id, info, "POST", mr(number, `/discussions/${threadId}/notes`), body);
export const editComment = (id, info, commentId, body, _where, number) => send(id, info, "PUT", mr(number, `/notes/${commentId}`), body);
export const deleteComment = (id, info, commentId, _where, number) => call(id, info, mr(number, `/notes/${commentId}`), ["-X", "DELETE"]);
const resolve = (resolved) => (id, threadId, info, number) => call(id, info, mr(number, `/discussions/${threadId}`), ["-X", "PUT", "-F", `resolved=${resolved}`]);
export const resolveThread = resolve(true);
export const unresolveThread = resolve(false);
