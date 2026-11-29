---
name: diagram
description: Use when a picture would explain something to David better than prose, such as an architecture, a flow or sequence, a state machine, a data model, a timeline, numbers to compare, or a short illustrated explainer. Draws it with `herdr-diagram`, which shows it in a Herdr popup and keeps PNG and SVG files to share on Telegram, Slack or email.
---

# diagram

`herdr-diagram` (`~/.local/bin/herdr-diagram`) draws a diagram on David's Mac and shows it in Herdr: a popup when he is looking at your pane, otherwise a toast he can open. Each diagram is kept as a PNG (drawn at twice its size, so it stays sharp) and, for most kinds, an SVG. On another Herdr machine the same command works: the Mac draws it and writes the files back to that machine.

## When to draw

- A structure: an architecture, the parts of a system and how they connect, a data model.
- Something that happens over time: a flow, a request's path, messages between parties, a state machine, a plan on a timeline.
- Numbers to compare: a trend, shares of a whole, before and after.
- Not a list, a single fact or a short answer: write those.

## Which kind

| Kind | For | Source |
| --- | --- | --- |
| `mermaid` | flows, sequences, states, data models (ER), classes, timelines, mindmaps, a quick pie or bar and line chart (`xychart-beta`) | `.mmd` |
| `vega-lite` | real data: several series, scales, more than a dozen points | `.vl.json`, data inline in `data.values` |
| `dot` | large or dense graphs Mermaid lays out badly (Graphviz) | `.dot` |
| `ascii` | a simple shape, or when exact placement matters | `.txt` |
| `markdown` | an idea that needs a few sentences around one or two diagrams: fenced `mermaid`, `dot`, `vega-lite` and `ascii` blocks are drawn in place | `.md` |
| `svg` | a picture you draw yourself | `.svg` |

The kind comes from the file's extension or its content; `--kind` sets it.

## Draw it

```sh
cat > /tmp/question-timeout.mmd <<'EOF'
flowchart LR
  ask[Agent asks] --> wait{Answered in 30 min?}
  wait -- yes --> go[Carries on with the answer]
  wait -- no --> own[Carries on with its own call]
EOF
herdr-diagram show /tmp/question-timeout.mmd --title "Questions time out after 30 minutes" --note "A required question stops the agent instead."
```

- It prints one JSON line: `{"id", "png", "svg", "w", "h"}` with absolute paths.
- Exit 1: the source couldn't be drawn. stderr has the renderer's own message (Mermaid's parse error and its line, Graphviz's, Vega's): fix the source and run it again.
- Exit 2 on another machine: queued, because the Mac didn't answer within 90 seconds. It draws it when it is back; don't retry in a loop.

## House rules

- One idea per diagram, about 15 nodes at most: split a bigger one.
- Labels in plain words. The title says the point ("Questions time out after 30 minutes"), not the topic ("Question flow").
- No colours, fonts or themes of your own: the dark look (Herdr's netrunner colours) and the light one handle colour. Mermaid front matter may still ask for `look: handDrawn`.
- Data goes in the spec (`data.values`): the renderer fetches nothing.
- Say in your reply what the diagram shows. It illustrates the answer; it isn't the only place the answer lives.

## Share it

- `herdr-diagram export <file> --light --out /tmp/share/<name>.png` draws a white version for Telegram, Slack or email (the SVG goes beside it). `herdr-diagram export <id> --light` does the same for one already shown.
- Telegram: omo's board `post` with `files: ["<png>"]`.
- On the Mac, `herdr-diagram list` shows recent diagrams and `herdr-diagram open <id>` shows one again.
