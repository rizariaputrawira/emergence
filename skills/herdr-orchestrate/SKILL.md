---
name: herdr-orchestrate
description: Use when inside the Herdr desktop app (HC_TERMINAL_ID is set) and asked to start other coding agents (Claude Code, Codex, pi, agy, omp, OpenCode), hand them tasks, wait for them, or collect what they found. The `herdr` terminal multiplexer (HERDR_ENV) has its own skill.
---

# Orchestrating agents in Herdr

**The person's own way comes first.** If their instructions (CLAUDE.md, AGENTS.md) or another skill they use say how
to run agents, follow that, and use this skill only for what it leaves out.

You are the **lead**; the agents you start are **workers**. Herdr's own guides are the authority for exact syntax:
`hc --skill` (start, message, wait, read) and `herdr-app --skill` (what the person sees). Read them when a command here
isn't enough. This skill adds the choices they don't make. (The `herdr` CLI is a different program: here it's `hc` and
`herdr-app`.)

## 1. Check, then pick the agents

`echo "$HC_TERMINAL_ID"` must print an address (`t12`). Empty: you aren't in the Herdr desktop app; say so and stop.

```sh
for a in claude codex pi agy omp opencode; do command -v "$a" >/dev/null && echo "$a"; done
```

- The request names the agents ("have Codex review it"): use those.
- Only one agent is installed: use it. Several Claude Code workers are a fine orchestration.
- Several installed and none named: list what you found and **ask which to use** before starting anything. Their
  answer holds for the rest of the conversation.

Done when you know which agents to start.

How to start each one with a task, and how to make it read-only: [references/launching.md](references/launching.md).

## 2. Where workers go

Start workers with `hc run --bg`: that makes them your children, so you can wait on them, and they end when you end.
(Terminals from `herdr-app do pane.split` or `tab.new` aren't your children.) They never take the person's focus.

**One new tab for each job, every worker a pane in it**, however many there are, unless the person says otherwise:
"beside you" means your own tab; "quietly" or "in the background" means no labels at all. Choose the
layout yourself. Each command runs in a fresh shell, so note what this prints, your space and your tab, and write
those values into the commands that follow:

```sh
hc get "$HC_TERMINAL_ID" | python3 -c 'import json,sys; l=json.load(sys.stdin)["labels"]; print(l["herdr.space"], l["herdr.tab"])'
```

The job's tab: make up one id for it once, `tb-<job>-<four random digits>` (`tb-review-4821`), and write that same id
wherever `<tab>` appears below; a new id makes a new tab. "Beside you": your own tab instead. Done when you have the space and the tab.

## 3. Brief each worker

Put the whole task in the launch: a message sent to a booting agent can be lost. Every brief has:

```text
<the task, with exact files or questions>. Scope: <read-only | edit only <paths>>. Don't start other agents.
```

and then, by scope:
- **Read-only:** "End with your full answer on screen, and write no files." Its read-only flag (launching.md) blocks
  writing and often `hc send`, so you read the answer from its screen once it goes idle.
- **Editing:** "Put anything long in <file> and send its path. When done or stuck, run: hc send t12 '<result>'",
  with your own address (`$HC_TERMINAL_ID`) written in place of `t12`: a worker reading "your address" sends to itself.

Enforce read-only with the agent's own flag (launching.md), not only the words. Done when every brief has the task,
its scope and how to report.

## 4. Launch

```sh
hc run --bg --name review-codex --label herdr.space=<space> --label herdr.tab=<tab> \
  codex --no-daemon -s read-only "<brief>"
```

- A few seconds after launch, `hc read <tNN> --lines 30` each worker: a first launch in a folder often stops at a
  trust dialog, and Codex's shows no `blocked` status. That dialog is the person's (section 7).
- After the last launch, name each pane: `herdr-app do pane.rename --pane "adopt:p:<tNN>" --name review-codex`. In a
  new tab, also name the tab: `herdr-app do tab.rename --id <tab> --name <job>` (if it fails, once more after your next
  wait).
- Address workers by the `tNN` the reply gives, not by name.
- Several workers, editing ones, and collecting results: [references/fan-out.md](references/fan-out.md).

Done when every worker is working on its task, or you've told the person about the dialog it shows.

## 5. Tell the person

One line: the tab's name, what each worker is doing, that `Alt+Shift+I` (`⌘⇧I` on macOS) lists any agent that needs them, and that closing the tab
(or ending you) ends the workers.

## 6. Wait, then read

```sh
hc wait --children any    # the next worker's news; --children all when you need every one
hc read <tNN> --lines 120
```

One `hc wait` per tool call: it blocks until there's news. `reason: timeout` is a check-in: wait again. A worker's
`<hc from="tNN">` report is its claim, not proof: read its screen or file before you repeat it. Done when every worker
has reported or gone idle and you've read its result.

## 7. Prompts belong to the person

A worker showing `blocked`, or a dialog on its screen whatever its status, is asking a person: a folder-trust dialog, a permission, a question. **Never answer it
yourself** (no `hc keys`, `hc send`, or `--force` into it) and never launch with flags that skip prompts
(`--dangerously-skip-permissions`, `bypassPermissions`, `-a never`, `--yolo`). Read the screen, tell the person which
tab and what it asks, and wait for their answer. Press the key only after they say so.

| Thought | Reality |
|---|---|
| "It's only the folder-trust dialog" | Trusting a folder lets the agent read and run there. That's theirs to decide. |
| "It's a safe edit inside the scope I gave" | The worker asked because its rules weren't sure. The person decides. |
| "Skipping prompts keeps the run from stalling" | It removes the person's check. A stall costs minutes; a wrong approval can't be undone. |
| "They're busy, I'll unblock it" | Tell them. `Alt+Shift+I` (`⌘⇧I` on macOS) shows it the moment they look. |

## 8. Verify, report, clean up

- Before reporting: read each worker's result yourself; for read-only work check `git status` matches what it showed before the launch; rerun a
  test a worker says passes.
- Report per worker: what it found, in a few lines, with the file path for anything long.
- Clean up only what you started, and ask before closing a visible tab: `herdr-app do tab.close --id <tab>`, or
  `hc kill <tNN>; hc rm <tNN>` for a background one.
