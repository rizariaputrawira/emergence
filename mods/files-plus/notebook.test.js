import { expect, test } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import "../stand-ins.js";
import { NOTEBOOK_LIMIT } from "./notebook.js";
const { loadTabContent } = await import("./fs.js");

async function exec(command, args) {
  const proc = Bun.spawn([command, ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

const book = (cells) => JSON.stringify({ nbformat: 4, cells });
const md = (source) => ({ cell_type: "markdown", source });

test("reads a notebook past both the text editor cap and the first 5,000 JSON lines, with bounded rendering", async () => {
  const root = await mkdtemp(join(tmpdir(), "notebook-read-"));
  const name = "café's notebook.ipynb";
  const path = join(root, name);
  try {
    const raw = book([md("## Résumé"), md("é".repeat(600000)), md("Final cell")]);
    await writeFile(path, "\ufeff" + "\n".repeat(5500) + raw);
    const result = await loadTabContent(root, name, { platform: "linux", exec, appHome: () => root });
    expect(result.kind).toBe("notebook");
    expect(result.notebook.cells.map((cell) => cell.source)).toEqual(["## Résumé", "é".repeat(4000) + "\n…", "Final cell"]);
    expect(result.notebook.more).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects a notebook that grew past the byte limit between stat and reading", async () => {
  const root = await mkdtemp(join(tmpdir(), "notebook-grow-"));
  const name = "grow.ipynb", path = join(root, name);
  try {
    await writeFile(path, book([]));
    const grown = async (command, args) => {
      if (command === "head") await writeFile(path, book([md("é".repeat(NOTEBOOK_LIMIT / 2))]));
      return exec(command, args);
    };
    const result = await loadTabContent(root, name, { platform: "linux", exec: grown, appHome: () => root });
    expect(result).toMatchObject({ kind: "incompatible", reason: "Notebook exceeds the 4 MiB limit" });
    expect(result.text).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an empty notebook at the 4 MiB limit keeps both its preview and complete source", async () => {
  const root = await mkdtemp(join(tmpdir(), "notebook-empty-"));
  try {
    const json = book([]);
    const raw = json + " ".repeat(NOTEBOOK_LIMIT - json.length);
    await writeFile(join(root, "empty.ipynb"), raw);
    const result = await loadTabContent(root, "empty.ipynb", { platform: "linux", exec, appHome: () => root });
    expect(result).toMatchObject({ kind: "notebook", bytes: NOTEBOOK_LIMIT, notebook: { cells: [], more: false } });
    expect(result.text).toBe(raw);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
