// ⌘E's preview: what Herdr already knows about the row you're on, as a title, a few lines and what ↵ does.
import { STATE } from "./lib.js";

const session = (r, { ago, tilde }) => {
  const st = r.tb.status, since = st === "working" ? r.tb.working_since : r.tb.changed_at;
  const lines = [[r.who, r.s.name].filter(Boolean).join(" · "), st ? `${STATE[st]}${since ? ` ${ago(since)}` : ""}` : null, r.on, r.branch, r.cwd ? tilde(r.cwd) : null];
  return { title: r.tb.name, lines: lines.filter(Boolean), action: "↵ go to the session" };
};

// row: a Jump row (lib.js jumpRows); helpers: { ago(ms), tilde(path) } -> { title, image?, lines, action } | null
export function previewOf(r, helpers) {
  if (!r) return null;
  if (r.kind === "tab") return session(r, helpers);
  if (r.kind === "space" && r.tab) return session(r.tab, helpers);
  if (r.kind === "space") {
    const tabs = r.s.tabs ?? [];
    return { title: r.s.name, lines: [`${tabs.length} session${tabs.length === 1 ? "" : "s"}`, ...tabs.map((tb) => (tb.status ? `${tb.name} · ${STATE[tb.status]}` : tb.name))], action: "↵ go to the space" };
  }
  if (r.kind === "wt") return { title: r.branch ?? "(detached)", lines: [r.repo, helpers.tilde(r.path), r.at > 0 ? `committed ${helpers.ago(r.at)}` : "not open"], action: "↵ open as a space" };
  if (r.kind === "new") return { title: r.branch ?? "A new worktree", lines: [r.branch ? `A new worktree and branch, from ${r.repo}` : "Herdr asks for its name"], action: "↵ make it" }; // not the row's own words
  if (r.kind === "commit") {
    const labels = r.refs.filter((ref) => ref.kind !== "head").map((ref) => ref.name).join(", ");
    return { title: r.subject, lines: [`${r.oid.slice(0, 7)} · ${r.author}`, helpers.ago(Date.parse(r.at)), labels].filter(Boolean), action: "↵ open in the Git log · Ctrl+O on the web" };
  }
  if (r.kind === "drawing") return { title: r.title, image: r.sketch, lines: [`${r.nodes} shapes${r.modified ? ` · changed ${helpers.ago(r.modified)}` : ""}`, r.found ? `“${r.found}”` : null].filter(Boolean),
    action: "↵ open · Ctrl+Enter in a window" }; // image: the outline sketch Excalidraw keeps (app-home relative)
  if (r.kind === "more") return { title: `${r.count} worktrees not open`, lines: [], action: "↵ show them" };
  return null;
}
