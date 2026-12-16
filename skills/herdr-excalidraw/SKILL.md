---
name: herdr-excalidraw
description: Draw on Herdr's Excalidraw panel. Use when asked to draw or diagram something (an architecture, a flow, an idea to explain), or to change the drawing open there.
---

# Herdr Excalidraw

A drawing is one `.excalidraw` file (Excalidraw's JSON). Herdr's Excalidraw panel (Excalidraw in the top bar) shows one and reloads the moment its file changes. `~/.config/herdr-app/data/excalidraw/open.json` names the drawing open there: `{"file": "/absolute/path.excalidraw"}`; writing another path into it opens that one.

## Steps

1. **Find the file.** Read `open.json`: the drawing it names is yours, and new work goes into free space beside what's already there, every time you're asked to draw. Start a new file only when the user asks for a new drawing, or `open.json` names nothing that exists: then `<project>/.excalidraw/<repo>-<topic>.excalidraw` (or `~/.config/herdr-app/data/excalidraw/<repo>-<topic>.excalidraw`), lower case with hyphens, one that isn't taken (the user's drawings window, Drawings `Ctrl+O` / `⌘O`, lists the active folder). Done when you know which file you'll write: `<file>` in the commands below.
2. **Plan the picture** as [Teach with it](#teach-with-it) says. Budget: about 12 boxes per drawing and 6 per frame; past that, two drawings (an overview and a close-up). Done when you can name the question, the parts, and the order they combine in.
3. **Draw it.**
   - Boxes and arrows (most diagrams): write DOT and let the converter lay it out. It sizes every box for its words, has Graphviz place the boxes and route the arrows around them, puts each arrow's label beside it, binds arrows to boxes, turns clusters into frames, and puts the new group to the right of anything already drawn:
     ```sh
     python3 ~/.claude/skills/herdr-excalidraw/dot2excalidraw.py diagram.dot --into <file> --open   # into the open drawing (the usual)
     python3 ~/.claude/skills/herdr-excalidraw/dot2excalidraw.py diagram.dot -o <file> --open       # a new drawing, when asked for one
     ```
   - A small change (a note, one box, a colour, a move), or a look the converter can't make: edit the JSON yourself, by [references/by-hand.md](references/by-hand.md).

   Done when the file holds every part of your plan.
4. **Check it.** `python3 ~/.claude/skills/herdr-excalidraw/dot2excalidraw.py --check <file>` lists anything that breaks the layout rules below (an arrow whose head draws small, shapes overlapping, an arrow through a shape, words on an arrow or half over a shape); ids are unique; every bound text and arrow is listed back by its shape. Done when the check prints `ok: nothing overlaps` for everything you drew and the rest hold; fix and check again until then. A problem in something you didn't draw stays as it is: mention it to the user.
5. **Tell the user** it's in the Excalidraw panel, what it shows and how to read it, in a few short lines: where to start, which way to follow it, and what each colour, line style or size you used means.

## Teach with it

You're explaining an idea the way the best explainers do: simple parts first, then combine them, then the whole idea.

1. **Start from the question.** Name the one question the drawing answers; its title gives the answer in a sentence. The question picks the picture: who or what → the things side by side, how much → a chart, where → a map, when → a timeline, how → a flow, why → the parts and the forces between them (Dan Roam).
2. **Simple parts first.** Draw each building block on its own, small and named, before the picture that combines them; a concrete example before the general rule (3Blue1Brown: concrete before abstract; Mayer: name the parts before the whole).
3. **Then combine.** Build it up step by step, each step its own frame beside the last, in reading order, so the reader rebuilds the idea (Mayer: segmenting). To show a difference, repeat the same frame with only that one thing changed (Tufte: small multiples).
4. **Then the whole.** End on the full picture, every part where it belongs, so the reader can step from it down to any part and back up (Bret Victor: the ladder of abstraction).
5. **Every visual difference means one thing.** Use any tool the panel has ([references/by-hand.md](references/by-hand.md) lists every shape, line colour and style, fill, arrowhead and text size) when it carries meaning: colour for a kind of thing, a dashed or dotted line for later or optional, a thick line for the main path, size for importance, an arrowhead for the kind of link. Keep each meaning the same across the whole drawing, make a difference only as big as it needs to be (Tufte: the smallest effective difference), and let one accent pull the eye to the one thing to notice (Mayer: signaling). What means nothing stays out (Mayer: coherence).
6. **Labels sparingly**, each beside what it names (Mayer: spatial contiguity): one only when the picture can't be read without it. A kind tag (React, not React) only when that difference is the point; change marks (fixed, updated, deleted) only in a drawing of a code change.

## Layout rules

These hold for every drawing, converted or by hand, and the check enforces them:

- **Clear space.** Shapes keep at least 40px apart; words sit inside their shape or in clear space; new work goes into empty space beside what's drawn.
- **Arrows go around.** An arrow touches only the shapes it starts and ends at. By hand, give it extra points to bend around what's in the way.
- **Labels beside their arrow.** Free text next to the arrow's middle, in clear space, grouped with the arrow (the same `groupIds`) so they move together.
- **Heads at full size.** An arrow ends in a straight run of at least 50px: the panel draws a head at most half the last segment.

## DOT for the converter

```dot
digraph {
  label="Checkout: how an order is placed";
  rankdir=LR;
  node [shape=box];
  subgraph cluster_backend {
    label="Backend";
    api    [label="API gateway\nGo", style=filled, fillcolor="#a5d8ff"];
    orders [label="Orders\nGo", style=filled, fillcolor="#a5d8ff"];
  }
  web    [label="Web app\nNext.js", shape=ellipse];
  db     [label="Orders DB\nPostgres", style=filled, fillcolor="#b2f2bb"];
  stripe [label="Stripe", style=filled, fillcolor="#ffec99"];
  web -> api [label="HTTPS"];
  api -> orders;
  orders -> db [label="SQL"];
  orders -> stripe [label="charge", style=dashed];
}
```

- **Frames group by meaning** (a layer, a service, a stage): a `subgraph cluster_<name>` with a short `label`.
- **Words:** a box names a thing and how it's built, two lines of at most 22 characters each (break with `\n`: nothing wraps for you). An arrow's label says what flows, three words at most.
- **Shapes:** `box` (a rounded rectangle) for services and steps, `ellipse` for people and start/end, `diamond` for a decision (sparingly). Other shapes draw as rectangles.
- **Colours** come from Excalidraw's palette, written for a white canvas (in a dark theme the panel shows the drawing as Excalidraw's dark mode does, so never pre-invert). Fills: blue `#a5d8ff` services, green `#b2f2bb` data, yellow `#ffec99` external, red `#ffc9c9` risks. Lines and words default to `#1e1e1e`. Using three or more fills or line styles, add a small legend frame.
- **Layout:** `rankdir=LR` or `TB` for the main direction; `constraint=false` on an arrow running against it; peers side by side with `{rank=same; a; b;}`. The converter's spacing is roomy; raise `nodesep`/`ranksep` if arrows still bunch.

The DOT attributes: <https://graphviz.org/doc/info/attrs.html>.
