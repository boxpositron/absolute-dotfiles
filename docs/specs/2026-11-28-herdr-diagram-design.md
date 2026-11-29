# Diagrams for agents: Design

**Date:** 2026-11-28
**Status:** Approved
**Targets:** `.local/bin/herdr-diagram` (CLI, code in `herdr-diagram.d/`), `.local/bin/herdr-render` (new kinds), `.config/herdr-app/mods/diagram/` (Herdr popup), `.local/bin/omo-status` (follow carries a third tick), `.config/omo/skills/diagram/` (agent skill)

## Purpose

An agent explains something with a picture: a flowchart, a sequence, a chart of numbers, an ASCII sketch, or a short explainer with prose and diagrams together. It draws it with one command, Herdr shows it over the window, and the render is a file the agent (or you) can send on to Telegram, Slack or email.

## Decisions

- Viewer: a dedicated popup mod, `diagram`, rather than the file preview: it carries the title, who drew it, a note, the source, the session's earlier diagrams and export actions.
- Arrival: when the window is active and its focused pane shows the agent that drew it, the popup opens at once. Otherwise a toast, "<session> drew a diagram", whose Open shows it.
- Other machines: agents on another Herdr machine use the same command. The Mac renders the diagram, shows it, and writes the render back to that machine, so the agent there gets a file it can share.
- Kinds: `mermaid`, `ascii`, `markdown` (an explainer), `vega-lite` (charts from data), `dot` (Graphviz) and `svg`.
- One renderer: everything is drawn by WebKit on the Mac through `herdr-render`, so fonts and colours match across kinds.
- Two looks: `dark`, in the netrunner theme's colours, which the popup shows, and `light`, white, for sharing.
- Output: a PNG at twice the CSS size, and an SVG for the kinds that have one (`mermaid`, `vega-lite`, `dot`, `svg`).

## Non-goals (v1)

- No editing in the popup: the source is shown read-only, and the agent redraws.
- No interactive charts (hover, tooltips): pictures only.
- No D2 or PlantUML, which need binaries the Mac doesn't have.
- No sending from the popup to Telegram or Slack: the agent shares the file with its own tools (omo's board `post` takes image files), and you can Copy image.
- No animation.

## Architecture

### `herdr-diagram` CLI (Bun)

```
herdr-diagram show   [<file> | -] [--kind K] [--title T] [--note N] [--light]
herdr-diagram export [<file> | -] [--kind K] [--light] [--out <file.png>]
herdr-diagram open   [<id> | last]
herdr-diagram list   [--limit N]
herdr-diagram fetch  <machine>        (run by omo-status follow on the Mac, see Other machines)
```

- `show` renders, stores and shows the diagram, then prints one JSON line: `{"id", "png", "svg"?, "w", "h"}` with absolute paths. The popup always shows the dark look; `--light` also makes the light render and prints its paths.
- `export` renders and stores without showing (for sharing), dark unless `--light`. `--out` copies the PNG to that path, and the SVG beside it with `.svg`.
- `open` shows a stored diagram (`last` by default). `list` prints the newest diagrams first, one JSON line each (`id, kind, title, session, machine, createdAt, png`).
- The source is the file, or stdin with `-` or no argument.
- The kind, when `--kind` is missing: by extension (`.mmd` `.mermaid`, `.md`, `.dot` `.gv`, `.vl.json` `.vega.json`, `.svg`, `.txt`), else by content: a Mermaid diagram keyword on the first line that isn't front matter or a comment (`flowchart`, `graph`, `sequenceDiagram`, `classDiagram`, `stateDiagram`, `erDiagram`, `gantt`, `pie`, `mindmap`, `timeline`, `quadrantChart`, `xychart-beta`, `sankey-beta`, `gitGraph`, `block-beta`, `architecture-beta`, `journey`, `requirementDiagram`, `C4Context`), `digraph` / `graph {` / `strict`, JSON whose `$schema` names vega-lite, a leading `<svg`, Markdown (a `#` heading or a fenced block), else `ascii`.
- The title, when `--title` is missing: Mermaid's `title`, the Markdown's first heading, the Vega-Lite `title`, else "Diagram". The note is Markdown shown under the picture.
- Who drew it: `$TMUX_PANE`, with its tmux session and window (`tmux display-message -p -t $TMUX_PANE`). Outside tmux, none.

### Store

Each diagram is a folder, `~/.config/herdr-app/diagrams/<id>/`, inside Herdr's own folder so the popup's `image()` loads it without staging a copy. The id is `<yyyymmdd-hhmmss>-<4 hex>` in UTC, so diagrams from machines in other time zones sort by when they were drawn.

- `meta.json`: `{id, kind, title, note, createdAt, show, machine, session, window, pane, looks: {dark: {png, svg?, w, h}, light?: {...}}}`; `show` is true for `show` and false for `export`, and `machine` is empty for the Mac.
- `source.<ext>`, `dark.png`, `dark.svg`, and `light.png`, `light.svg` once a light render is asked for (`--light`, or the popup's Light).
- `show` and `export` prune folders older than 30 days.
- On another machine, the written-back copy is `~/.local/state/herdr-diagram/<id>/` with the same files for the looks asked for.

### Rendering (`herdr-render diagram`)

```
herdr-render diagram <kind> <source file> <out dir> <dark | light>
```

Writes `<look>.png` (and `<look>.svg` where the kind has one) and prints `{"png", "svg"?, "w", "h"}` in CSS pixels, or `{"error"}` with the renderer's own message (Mermaid's parse error and line, Vega's, Graphviz's). PNGs are drawn at zoom 2. A picture taller than 8000 CSS pixels (16384 device pixels, WebKit's limit) is an error that asks for it to be split.

- `mermaid`: the existing path, with theme variables from the look's palette. Front matter in the source (`config: look: handDrawn`, a theme override) is kept, so an agent can ask for a hand-drawn look.
- `ascii`: the text in a `<pre>` in the terminal font (`font_family` from Herdr's settings, else JetBrains Mono) on the look's background, padded, with box-drawing characters kept. PNG only.
- `vega-lite`: compiled and drawn to SVG in Bun with `vega` and `vega-lite` (installed into `~/.cache/herdr-render` the first time, as Mermaid is), with a config from the look: background, axis, grid and label colours, the font, and the category range from the palette's chart colours.
- `dot`: drawn to SVG in Bun with `@viz-js/viz` (Graphviz compiled to WebAssembly, installed the same way), with graph, node and edge defaults from the look.
- `svg`: as given, after stripping scripts, event handlers and external references.
- `markdown`: Bun's Markdown to HTML, in a page 900 CSS pixels wide in the look's colours. Fenced `mermaid`, `dot`, `vega-lite` blocks become their SVGs, drawn as above before the page is assembled, and `ascii` or `text` blocks become `<pre>` cards. The page carries a content security policy that blocks scripts and every network request, so text an agent copied from elsewhere can't run or fetch anything.
- The PNG is a WebKit screenshot of a page holding the SVG (or the `<pre>`, or the Markdown) at its natural size.

The looks: `dark` takes the background, foreground, muted, border, accent and chart colours from Herdr's netrunner theme file (alpha removed); `light` is a fixed light palette with the same roles.

### Popup: the `diagram` Herdr mod

- A hidden copy beside the status bar (props `{headless: true}`, like `jobs-tmux` and the priority queue) watches `~/.config/herdr-app/diagrams/` for new folders with `show` set in their meta. For each: if the window is active and shared `tmux.where` names the drawing pane (same machine and pane), it opens the popup; otherwise it posts a toast, `notify({title: "<session> drew a diagram", body: <title>, level: "info", action: {name: "diagram.open", args: {id}}})`.
- `diagram.open {id?}` (the last one by default) opens the popup: `openOverlay({mod: "diagram", kind: "dialog", props: {id}})` at 0.94 by 0.92 of the window, as the preview's focus mode is, with `frame: "none"` and the HUD frame in netrunner. `keys.json` binds `cmd-alt-d` to it.
- Header: the kind as a chip, the title, who drew it (session and window, another machine's name in yellow), and when. Actions: Copy image (`osascript`, the PNG as `«class PNGf»` on the clipboard), Copy path, Light / Dark (makes the light render the first time, through `herdr-diagram export <id> --light`), Source, Reveal in Finder, Open (the default app). Esc or a click beside it closes it.
- Body: the picture fitted to the popup, never past 100%, with zoom out, in, fit and actual size, and scrolling to pan when zoomed. Under it, the note. Source swaps the picture for a read-only editor with the source.
- Footer: the same session's earlier diagrams, newest first, up to 12 thumbnails; a click, or the left and right arrows, steps through them.
- In the netrunner layout it uses the HUD look from `hud.js` (a copy, since mods can't import across folders); elsewhere the plain look.

### Other machines

- On a machine without `herdr-app`, `show` and `export` write `~/.local/state/herdr-diagram/inbox/<id>.json` (`{id, kind, title, note, source, looks, show, session, window, pane, createdAt}`), touch `~/.local/state/herdr-diagram/tick`, and wait up to 90 seconds for `~/.local/state/herdr-diagram/<id>/meta.json`. Then they print the same JSON as on the Mac with that machine's paths, or the render error (exit 1). If nothing comes back (the Mac is asleep, or Herdr is closed), they exit 2 saying it is queued; the Mac renders and shows it when it next fetches.
- `omo-status follow`: `follow_wait`'s stamp becomes `<list tick>|<tabs tick>|<diagram tick>`, and `follow_machine` runs `herdr-diagram fetch <machine>` in the background when the third part moves, as it runs `tabs-pending` for the second.
- `herdr-diagram fetch <machine>` (on the Mac): takes the machine's inbox entries over `hc exec` (printing them and removing those it printed), renders each into the store with `machine` set, shows or toasts it by the rule above when `show` is set, and writes back `meta.json` and the PNG and SVG files to that machine with `hc file`. A render error is written back as `meta.json` with `error`.

### Agent skill: `diagram`

`.config/omo/skills/diagram/SKILL.md`, linked into `~/.omo/agent/skills/` with the other vendored skills. It says:

- When a picture beats prose: a structure (architecture, data model), a flow or a sequence over time, a comparison of numbers, a state machine, a plan on a timeline. Not for a list or a single fact.
- Which kind for which concept: Mermaid for flows, sequences, states, data models, timelines and quick pie or bar charts; Vega-Lite for real data (several series, scales, more than a dozen points); Graphviz for large or dense graphs Mermaid lays out badly; ASCII when the shape is simple or the agent wants exact placement; Markdown when the idea needs a few sentences around one or two diagrams.
- House rules: one idea per diagram, about 15 nodes at most, labels in plain words, the title says the point, no colours of its own (the looks handle colour).
- Reading errors: the render error says what and where; fix the source and run it again.
- Sharing: `herdr-diagram export <file> --light` for a white picture, then attach the PNG (omo's board `post` with `files`, Slack, email).

## Errors

- A render error: exit 1, nothing stored or shown, and the renderer's message on stderr.
- Herdr isn't running on the Mac: `show` renders and stores, prints the paths, and says it will show with `herdr-diagram open <id>`; exit 0.
- An unknown `--kind`: exit 2, listing the kinds.
- The first diagram of a kind that needs a package (Mermaid, Vega, Graphviz) installs it into the cache, which needs the network once; without it, exit 1 saying so.

## Testing

- `bun test` beside `herdr-diagram.d/`: kind detection and titles, the store's meta and pruning, the inbox and fetch protocol with a stand-in `hc`, and argument handling.
- `herdr-render`: a script renders one example of each kind in both looks and checks each PNG's size and each SVG; run by hand, since it needs WebKit.
- The popup: `herdr-app check`, then screenshots in the netrunner and ash layouts of a diagram drawn on this Mac and one drawn on another machine, the toast path (drawn from a pane you aren't looking at), Light, Source, history and Copy image.
