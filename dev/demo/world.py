#!/usr/bin/env python3
"""The made-up world the README's screenshots are taken in: world.py <demo folder>, with the demo's environment (demo.sh
up). Everything goes under <demo folder>; nothing here reads or writes your own home."""
import json
import os
import shutil
import stat
import subprocess
import sys

ROOT = os.path.realpath(sys.argv[1])
HOME, HERE = os.path.join(ROOT, "home"), os.path.dirname(os.path.abspath(__file__))
if os.path.realpath(os.environ["HOME"]) != HOME or "emdemo" not in ROOT:
    sys.exit("world.py runs only with HOME set to the demo's home")
CODE, APP = os.path.join(HOME, "code"), os.path.join(HOME, ".config", "herdr-app")
SID = "5d0c1f5e-4a53-4f0e-9c57-0a1b2c3d4e5f"


def write(path, text, run=False):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    if run:
        os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)


MAYA, SAM = ("Maya", "maya@acme.example"), ("Sam", "sam@acme.example")


def git(d, *a, by=MAYA, check=True):
    subprocess.run(["git", "-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", f"user.name={by[0]}", "-c", f"user.email={by[1]}",
                    "-c", "commit.gpgsign=false", *a], cwd=d, check=check, capture_output=True)


def commit(d, message, by=MAYA, **files):
    for name, text in files.items():
        write(os.path.join(d, name.replace("__", "/").replace("_DOT_", ".")), text)
    git(d, "add", "-A")
    git(d, "commit", "-q", "-m", message, by=by)


def repo(name, files):
    d, bare = os.path.join(CODE, name), os.path.join(ROOT, "origins", f"{name}.git")
    os.makedirs(d)
    git(d, "init", "-q", "-b", "main")
    commit(d, "Start", **files)
    git(ROOT, "init", "-q", "--bare", "-b", "main", bare)
    git(d, "remote", "add", "origin", bare)
    git(d, "push", "-q", "-u", "origin", "main")
    return d


def worktree(d, branch, *commits, push=False):
    w = f"{d}-{branch.split('/')[-1]}"
    git(d, "worktree", "add", "-q", "-b", branch, w)
    for message, files in commits:
        commit(w, message, **files)
    if push:
        git(w, "push", "-q", "-u", "origin", branch)
    return w


FLOW = 'import { validAddress } from "./address";\n\nexport const steps = ["basket", "address", "review", "payment"];\n\nexport function next(step: string, order: Order) {\n  if (step === "address" && !validAddress(order.address)) return "address";\n  return steps[steps.indexOf(step) + 1];\n}\n'
ADDRESS = '''// An order can only be paid for once we know where it's going.
export type Address = { line1: string; postcode: string };

// UK postcodes; the space is optional.
const POSTCODE = /^[A-Z]{1,2}\\d[A-Z\\d]? ?\\d[A-Z]{2}$/i;
export const validPostcode = (p: string) => POSTCODE.test(p.trim());

export function validAddress(a?: Address) {
  if (!a) return false;
  const { line1, postcode } = a;
  // Both are needed: a courier can't deliver with only one.
  if (!line1.trim()) return false;
  return validPostcode(postcode.trim());
}
'''
shop = repo("acme-shop", {"README_DOT_md": "# acme-shop\n\nThe shop, its basket and checkout.\n", "src__cart_DOT_ts": "export const cart: Item[] = [];\n",
                          "src__checkout__flow_DOT_ts": 'export const steps = ["basket", "address", "payment", "review"];\n'})
pay = repo("payments-api", {"README_DOT_md": "# payments-api\n", "src__server_DOT_ts": "export const server = {};\n"})
docs = repo("docs-site", {"README_DOT_md": "# docs-site\n", "guides__start_DOT_md": "# Quick start\n"})
checkout = worktree(shop, "feat/checkout", ("Validate the delivery address", {"src__checkout__address_DOT_ts": ADDRESS}),
                    ("Review before payment", {"src__checkout__flow_DOT_ts": FLOW}), push=True)
commit(checkout, "Test the payment step", **{"tests__payment_DOT_test_DOT_ts": "test('declined', () => {});\n"})
tax = worktree(shop, "fix/tax-rounding", ("Round tax once", {"src__tax_DOT_ts": "export const tax = (n: number) => Math.round(n * 20) / 100;\n"}))
worktree(shop, "feat/search", ("Index products", {"src__search_DOT_ts": "export const index = [];\n"}))
worktree(shop, "refactor/cart")
limits = worktree(pay, "feat/rate-limit", ("Limit each key", {"src__limit_DOT_ts": "export const limit = 100;\n"}))

# The Git log's history on acme-shop's main, after the branches above (so they're behind it): two tags, an agent's
# commit, and a merge whose conflict was fixed by hand. Sam's flow.ts would conflict with feat/checkout's.
git(shop, "tag", "v1.0")
git(shop, "switch", "-q", "-c", "feat/basket")
commit(shop, "Remember the basket for 30 days\n\nCo-authored-by: Claude <noreply@anthropic.com>", **{"src__cart_DOT_ts": "export const cart: Item[] = load() ?? [];\n"})
git(shop, "switch", "-q", "main")
commit(shop, "Name the last checkout step", by=SAM, **{"src__cart_DOT_ts": "export const cart: Array<Item> = [];\n",
                                                        "src__checkout__flow_DOT_ts": 'export const steps = ["basket", "address", "payment", "done"];\n'})
git(shop, "merge", "-q", "--no-ff", "feat/basket", check=False)  # cart.ts conflicts
commit(shop, "Merge branch 'feat/basket'", **{"src__cart_DOT_ts": "export const cart: Array<Item> = load() ?? [];\n"})
git(shop, "tag", "-a", "v1.1", "-m", "The basket is remembered")
git(shop, "push", "-q", "origin", "main", "feat/basket", "--tags")
notes = os.path.join(CODE, "notes")  # no remote
os.makedirs(notes)
git(notes, "init", "-q", "-b", "main")
commit(notes, "Start", **{"README_DOT_md": "# notes\n"})

# Uncommitted work in two worktrees.
with open(os.path.join(checkout, "src/checkout/flow.ts"), "a") as f:
    f.write("\nexport const last = steps[steps.length - 1];\n")
with open(os.path.join(tax, "src/tax.ts"), "a") as f:
    f.write("export const rate = 0.2;\n")

# What each agent's terminal shows. {b}old, {d}im, {g}reen, {r}ed, {a}mber, {0} plain.
SCREENS = {
    "checkout": ("{d}>{0} {b}Add address validation to checkout, move review before payment, and test the payment step.{0}\n\n"
                 "I'll split this up: one sub-agent maps the code, one adds validation, one writes the tests.\n\n"
                 "{g}●{0} {b}Map the checkout code{0}        {d}done · 5 tool calls{0}\n{g}●{0} {b}Add address validation{0}       {d}done · 6 tool calls{0}\n"
                 "{g}●{0} {b}Write payment step tests{0}     {d}done · 3 tool calls{0}\n{g}●{0} {b}Reorder the checkout steps{0}   {d}done · 4 tool calls{0}\n"
                 "{a}●{0} {b}Review the checkout diff{0}     {d}running the test suite{0}\n\n"
                 "The first address test failed: a missing postcode was accepted.\nIt's fixed, and all 7 tests pass. The last review is still running.\n\n{a}✻{0} {d}Reviewing…{0}\n"),
    "tax": ("{d}>{0} {b}Totals are a penny out on baskets with several items. Find out why and fix it.{0}\n\n"
            "Tax was rounded on every line, then added up. Each line could be half a penny out.\n\n"
            "{g}●{0} Edited {b}src/tax.ts{0}          {g}+8{0} {r}-3{0}\n{g}●{0} Ran {b}bun test{0}             {g}12 pass{0}\n\n"
            "Tax is now rounded once, on the whole basket. The two baskets from the bug report are tests.\n"),
    "limits": ("{d}>{0} {b}Add rate limits to the payments API.{0}\n\nThe limiter works per API key and returns 429 with Retry-After.\n\n"
               "{g}●{0} Edited {b}src/limit.ts{0}        {g}+42{0}\n{g}●{0} Ran {b}bun test{0}             {g}9 pass{0}\n\n"
               "{a}One decision is yours:{0}\nWhat should happen to the webhooks from card networks?\n\n"
               "  {b}1.{0} Never limit them\n  {b}2.{0} Give them their own, higher limit\n  {b}3.{0} Limit them like everything else\n"),
    "docs": ("{d}>{0} {b}Make the quick start work for someone who has never used the API.{0}\n\n"
             "It now goes from an empty folder to a first test payment in five steps.\n\n{g}●{0} Edited {b}guides/start.md{0}     {g}+38{0} {r}-61{0}\n\nReady when you are.\n"),
    "plan": ("{d}>{0} {b}What would it take to add search to the shop?{0}\n\nThree pieces, smallest first:\n\n"
             "  {b}1.{0} An index of products, rebuilt when one changes\n  {b}2.{0} A search box that suggests as you type\n  {b}3.{0} A results page with filters\n\n"
             "The first is started on {b}feat/search{0}. I'd ship it behind a flag.\n"),
}
for name, text in SCREENS.items():
    write(os.path.join(ROOT, "screens", name), text)
shutil.copy(os.path.join(HERE, "agent.py"), os.path.join(ROOT, "bin", "demo-agent"))
shutil.copy(os.path.join(HERE, "gh.py"), os.path.join(ROOT, "bin", "gh"))
shutil.copy(os.path.join(HERE, "glab.py"), os.path.join(ROOT, "bin", "glab"))
write(os.path.join(HOME, ".zshrc"), "PS1='%~ %# '\n")  # zsh's own prompt shows user@computer
MAC = ("lsof", "ps", "df", "du", "sysctl")
for b in MAC:
    shutil.copy(os.path.join(HERE, "mac.py"), os.path.join(ROOT, "bin", b))
for b in ("demo-agent", "gh", "glab", *MAC):
    os.chmod(os.path.join(ROOT, "bin", b), 0o755)

# The checkout agent's conversation (its cost and calls) and its sub-agents.
project = checkout.replace("/", "-").replace(".", "-")
turn = {"input_tokens": 5200, "output_tokens": 2600, "cache_read_input_tokens": 240000, "cache_creation_input_tokens": 9000}
lines = [{"type": "user", "cwd": checkout, "sessionId": SID, "timestamp": "2026-11-29T00:40:00.000Z",
          "message": {"role": "user", "content": "Add address validation to checkout, move review before payment, and test the payment step."}}]
for n in range(6):
    lines.append({"type": "assistant", "cwd": checkout, "sessionId": SID, "timestamp": f"2026-11-29T00:{41 + n}:00.000Z", "effort": "high", "message": {
        "id": f"main{n}", "model": "claude-opus-5-5", "usage": turn, "content": [{"type": "tool_use", "id": f"toolu_main{n}", "name": "Read",
                                                                                 "input": {"file_path": os.path.join(checkout, "src/cart.ts")}}]}})
write(os.path.join(HOME, ".claude/projects", project, f"{SID}.jsonl"), "\n".join(map(json.dumps, lines)) + "\n")
# The model's name and window, for the status bar's context (Claude Code's model catalog cache).
write(os.path.join(HOME, ".claude/cache/model-catalog/demo-cc.json"), json.dumps({"fetchedAt": 1796284437292, "catalog": {"surface": "cc", "config": {
    "models": [{"id": "claude-opus-5-5", "name": "Opus 5.5", "runtime": {"max_input_tokens": 1_000_000}}]}}}))
write(os.path.join(HOME, ".claude/settings.json"), json.dumps({"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 400000}}}))  # the popup's "Set by"
subprocess.run([sys.executable, os.path.join(HERE, "subagents.py"), SID, project, checkout], check=True, stdout=subprocess.DEVNULL)
# The tax agent's Codex rollout, numbers only: what the status bar's context reads.
codex = os.path.join(HOME, ".codex/sessions/2026/11/29/rollout-2026-11-29T00-50-00-0a1b2c3d-4e5f-4a53-9c57-5d0c1f5e4a53.jsonl")
write(codex, "".join(json.dumps(r, separators=(",", ":")) + "\n" for r in [
    {"type": "session_meta", "payload": {"source": "cli", "cwd": tax}}, {"type": "turn_context", "payload": {"model": "gpt-6.2-sol", "cwd": tax}},
    {"type": "event_msg", "payload": {"type": "token_count", "info": {"last_token_usage": {"total_tokens": 186000}, "model_context_window": 475000}}}]))

SKILLS = {"api-design": "Design an HTTP API people can guess: names, errors, paging and versions.", "code-review": "Review a branch for bugs, security and missing tests.",
          "debugging": "Find the cause of a bug before changing any code.", "database-migrations": "Change a schema without downtime, in steps that can be undone.",
          "release-notes": "Write release notes from the commits since the last tag.", "test-first": "Write a failing test, then the code that passes it.",
          "writing-docs": "Write docs that start with what the reader wants to do.", "accessibility": "Check a screen for keyboard, contrast and screen readers."}
for n, (name, about) in enumerate(SKILLS.items()):
    base = (".claude/skills", ".agents/skills")[n % 2]
    title = name.replace("-", " ").capitalize()
    write(os.path.join(HOME, base, name, "SKILL.md"), f"---\nname: {name}\ndescription: {about}\n---\n\n# {title}\n\n{about}\n\n## Steps\n\n"
          "1. Read the code it touches, and how it's used today.\n2. Say what you'll change and why, in a sentence.\n3. Make the smallest change that does it.\n"
          "4. Run the tests, and say what you didn't check.\n\n## Rules\n\n- Ask before anything that can't be undone.\n- Keep each change easy to review.\n")

usage = os.path.join(APP, "data", "usage")
os.makedirs(usage, exist_ok=True)
subprocess.run([sys.executable, os.path.join(HERE, "usage.py"), os.path.join(usage, "demo-sessions.json"), os.path.join(usage, "demo-output.json")], check=True, stdout=subprocess.DEVNULL)

write(os.path.join(ROOT, "checkout.dot"), '''digraph {
  rankdir=TB
  node [shape=box, style=filled]
  subgraph cluster_shop {
    label="acme-shop"
    basket [label="Basket", fillcolor="#a5d8ff"]
    address [label="Check the address", fillcolor="#ffec99"]
    again [label="Ask again", fillcolor="#ffc9c9"]
    review [label="Review the order", fillcolor="#a5d8ff"]
    pay [label="Pay", fillcolor="#b2f2bb"]
  }
  subgraph cluster_api {
    label="payments-api"
    limit [label="Rate limit", fillcolor="#ffec99"]
    charge [label="Charge the card", fillcolor="#b2f2bb"]
    hook [label="Webhook", fillcolor="#a5d8ff"]
  }
  basket -> address
  address -> again [label="not valid"]
  address -> review [label="valid"]
  review -> pay
  limit -> charge -> hook [constraint=false]
  hook -> charge -> limit [style=invis]
  basket -> hook [style=invis]
  pay -> limit [constraint=false]
}
''')
# More drawings, so Jump's d: and the drawings window have a few to show; the words inside are what d: finds.
write(os.path.join(ROOT, "rate-limits.dot"), '''digraph {
  rankdir=LR
  node [shape=box, style=filled]
  req [label="Request", fillcolor="#a5d8ff"]
  bucket [label="Token bucket\\n100 a minute per key", fillcolor="#ffec99"]
  ok [label="Charge the card", fillcolor="#b2f2bb"]
  wait [label="429, retry after", fillcolor="#ffc9c9"]
  req -> bucket
  bucket -> ok [label="token left"]
  bucket -> wait [label="empty"]
}
''')
write(os.path.join(ROOT, "tax-rounding.dot"), '''digraph {
  rankdir=LR
  node [shape=box, style=filled]
  lines [label="Order lines", fillcolor="#a5d8ff"]
  each [label="Tax each line\\nexact cents", fillcolor="#ffec99"]
  sum [label="Sum, then round once", fillcolor="#b2f2bb"]
  lines -> each -> sum
}
''')
write(os.path.join(ROOT, "product-search.dot"), '''digraph {
  rankdir=TB
  node [shape=box, style=filled]
  query [label="Search box", fillcolor="#a5d8ff"]
  index [label="Product index", fillcolor="#ffec99"]
  rank [label="Rank by stock and sales", fillcolor="#b2f2bb"]
  results [label="Results page", fillcolor="#a5d8ff"]
  query -> index -> rank -> results
}
''')
print(json.dumps({"checkout": checkout, "tax": tax, "limits": limits, "docs": docs, "shop": shop, "pay": pay, "notes": notes, "session": SID, "codex": codex}))
