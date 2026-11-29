// Which kind a diagram source is, and the title it gives itself.

export const KINDS = ["mermaid", "ascii", "markdown", "vega-lite", "dot", "svg"] as const;
export type Kind = (typeof KINDS)[number];

export const isKind = (k: string): k is Kind => (KINDS as readonly string[]).includes(k);

export const EXT: Record<Kind, string> = { mermaid: "mmd", ascii: "txt", markdown: "md", "vega-lite": "vl.json", dot: "dot", svg: "svg" };

const BY_EXT: Record<string, Kind> = { mmd: "mermaid", mermaid: "mermaid", md: "markdown", markdown: "markdown", dot: "dot", gv: "dot", svg: "svg", txt: "ascii" };

// Mermaid's diagram keywords, as a diagram's first line starts.
const MERMAID = /^(flowchart|graph|sequenceDiagram|classDiagram(-v2)?|stateDiagram(-v2)?|erDiagram|gantt|pie|mindmap|timeline|quadrantChart|xychart(-beta)?|sankey(-beta)?|gitGraph|block(-beta)?|architecture(-beta)?|journey|requirementDiagram|C4(Context|Container|Component|Dynamic|Deployment)|packet(-beta)?|kanban|radar(-beta)?|treemap(-beta)?)\b/;

// A Graphviz graph's opening: `digraph name {`, `graph {`, `strict digraph {`.
const DOT = /^(strict\s+)?(di)?graph(\s+("[^"]*"|[\w.]+))?\s*\{/i;

// The first line that says something: past blank lines, front matter, %% comments and %%{init}%% directives.
function firstLine(source: string): string {
  const lines = source.split("\n");
  let i = 0;
  while (i < lines.length && !lines[i]!.trim()) i++;
  if (lines[i]?.trim() === "---") {
    i++;
    while (i < lines.length && lines[i]!.trim() !== "---") i++;
    i++;
  }
  for (; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line && !line.startsWith("%%")) return line;
  }
  return "";
}

function json(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// By the file's extension, else by what the source starts with; ASCII when nothing else fits.
export function kindOf(name: string | null, source: string): Kind {
  const base = (name ?? "").toLowerCase();
  if (/\.(vl|vega)\.json$/.test(base)) return "vega-lite";
  const ext = base.match(/\.([a-z]+)$/)?.[1];
  if (ext && BY_EXT[ext]) return BY_EXT[ext];
  const text = source.trimStart(), first = firstLine(source);
  if (DOT.test(text)) return "dot";
  if (MERMAID.test(first)) return "mermaid";
  if (text.startsWith("{")) {
    const spec = json(text);
    if (spec && (/vega/i.test(String(spec.$schema ?? "")) || ("mark" in spec && "encoding" in spec))) return "vega-lite";
  }
  if (/^(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text)) return "svg";
  if (/^#{1,6}\s/m.test(source) || /^ {0,3}(```|~~~)/m.test(source)) return "markdown";
  return "ascii";
}

// The title a source gives itself: Mermaid's title (front matter or a `title` line), the first Markdown heading, a
// Vega-Lite title. Null when it has none.
export function titleOf(kind: Kind, source: string): string | null {
  const clean = (s: string | undefined) => s?.trim().replace(/^"(.*)"$/, "$1").trim() || null;
  if (kind === "mermaid") return clean(source.match(/^\s*title:?\s+(.+)$/m)?.[1]);
  if (kind === "markdown") return clean(source.match(/^#{1,6}\s+(.+?)\s*#*\s*$/m)?.[1]);
  if (kind === "vega-lite") {
    const title = json(source)?.title;
    if (typeof title === "string") return clean(title);
    if (title && typeof title === "object" && "text" in title) return clean(String((title as { text: unknown }).text));
  }
  return null;
}
