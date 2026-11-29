import { describe, expect, test } from "bun:test";
import { kindOf, titleOf } from "./detect.ts";

describe("kindOf", () => {
  test("goes by the file's extension first", () => {
    expect(kindOf("/x/flow.mmd", "anything")).toBe("mermaid");
    expect(kindOf("/x/notes.md", "plain")).toBe("markdown");
    expect(kindOf("/x/g.gv", "")).toBe("dot");
    expect(kindOf("/x/chart.vl.json", "{}")).toBe("vega-lite");
    expect(kindOf("/x/art.txt", "# not a heading here")).toBe("ascii");
  });

  test("reads Mermaid past front matter, comments and directives", () => {
    expect(kindOf(null, "---\ntitle: Flow\n---\n%% a comment\n%%{init: {}}%%\nflowchart LR\n  a --> b")).toBe("mermaid");
    expect(kindOf(null, "\n\nsequenceDiagram\n  a->>b: hi")).toBe("mermaid");
    expect(kindOf(null, "xychart-beta\n  bar [1, 2]")).toBe("mermaid");
  });

  test("tells Graphviz's graph { from Mermaid's graph TD", () => {
    expect(kindOf(null, "graph { a -- b }")).toBe("dot");
    expect(kindOf(null, "strict digraph \"x y\" {\n a -> b }")).toBe("dot");
    expect(kindOf(null, "graph TD\n  a --> b")).toBe("mermaid");
  });

  test("knows a Vega-Lite spec by its schema or its mark and encoding", () => {
    expect(kindOf(null, '{"$schema": "https://vega.github.io/schema/vega-lite/v6.json"}')).toBe("vega-lite");
    expect(kindOf(null, '{"mark": "bar", "encoding": {}}')).toBe("vega-lite");
    expect(kindOf(null, '{"other": true}')).toBe("ascii");
  });

  test("finds SVG, Markdown, and falls back to ASCII", () => {
    expect(kindOf(null, '<?xml version="1.0"?>\n<svg viewBox="0 0 1 1"></svg>')).toBe("svg");
    expect(kindOf(null, "Some prose\n\n## A heading\n")).toBe("markdown");
    expect(kindOf(null, "Prose\n\n```mermaid\ngraph TD\n```\n")).toBe("markdown");
    expect(kindOf(null, "+---+\n| a |\n+---+")).toBe("ascii");
  });
});

describe("titleOf", () => {
  test("takes Mermaid's title from front matter or a title line", () => {
    expect(titleOf("mermaid", "---\ntitle: The flow\n---\nflowchart LR")).toBe("The flow");
    expect(titleOf("mermaid", 'xychart-beta\n  title "Cards per hour"\n  bar [1]')).toBe("Cards per hour");
    expect(titleOf("mermaid", "flowchart LR\n a --> b")).toBeNull();
  });

  test("takes the first Markdown heading and a Vega-Lite title", () => {
    expect(titleOf("markdown", "intro\n\n# How it works #\n\n## Later")).toBe("How it works");
    expect(titleOf("vega-lite", '{"title": "Renders per day"}')).toBe("Renders per day");
    expect(titleOf("vega-lite", '{"title": {"text": "Nested"}}')).toBe("Nested");
    expect(titleOf("ascii", "# no titles for art")).toBeNull();
  });
});
