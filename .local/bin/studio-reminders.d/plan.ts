// The plan a reminder carries: a fenced `herdr` block holding JSON, last in its note, so Studio needs no field of its
// own for it and the plan can be read and changed in Studio. A note without one is a plain reminder.

export type Plan =
  | { v: 1; do: "resume"; machine: string; session: string; name?: string; cwd?: string; tmux?: string; prompt?: string }
  | { v: 1; do: "start"; machine: string; cwd: string; tmux?: string; prompt: string };

// The block, with the blank lines before it.
const BLOCK = /\n*^```herdr[ \t]*\n([\s\S]*?)\n```[ \t]*$/gm;

export interface Split {
  text: string;
  plan: Plan | null;
  // Why a block that is there couldn't be read.
  error: string | null;
}

// The note without its plan block, and the plan from it (the last block, when there are several).
export function splitNote(note: string): Split {
  const blocks = [...(note ?? "").matchAll(BLOCK)];
  const last = blocks.at(-1);
  if (!last) return { text: (note ?? "").trim(), plan: null, error: null };
  const text = note.replace(BLOCK, "").trim();
  let raw: unknown;
  try {
    raw = JSON.parse(last[1]);
  } catch (e) {
    return { text, plan: null, error: `it isn't JSON (${(e as Error).message})` };
  }
  const read = readPlan(raw);
  return typeof read === "string" ? { text, plan: null, error: read } : { text, plan: read, error: null };
}

const str = (o: Record<string, unknown>, key: string) => (typeof o[key] === "string" && (o[key] as string).trim() ? (o[key] as string) : undefined);

// A plan from the block's JSON, keeping only its known fields, else why it can't be one. A plan without a machine is
// for this Mac's agent-state name, mac.
export function readPlan(raw: unknown): Plan | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "it isn't a JSON object";
  const o = raw as Record<string, unknown>;
  if (o.v !== undefined && o.v !== 1) return `it is version ${JSON.stringify(o.v)}, which this studio-reminders doesn't know`;
  const machine = str(o, "machine") ?? "mac", tmux = str(o, "tmux"), prompt = str(o, "prompt"), cwd = str(o, "cwd");
  const extra = (fields: Record<string, string | undefined>) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  if (o.do === "resume") {
    const session = str(o, "session");
    if (!session) return "a resume plan needs the session to resume";
    return { v: 1, do: "resume", machine, session, ...extra({ name: str(o, "name"), cwd, tmux, prompt }) } as Plan;
  }
  if (o.do === "start") {
    if (!cwd || !prompt) return "a start plan needs the folder (cwd) and the task (prompt)";
    return { v: 1, do: "start", machine, cwd, prompt, ...extra({ tmux }) } as Plan;
  }
  return `its "do" is ${JSON.stringify(o.do ?? null)}, not resume or start`;
}

// A note: the text you read in Studio, then the plan.
export function noteWith(text: string, plan: Plan | null): string {
  const body = (text ?? "").trim();
  if (!plan) return body;
  const block = "```herdr\n" + JSON.stringify(plan) + "\n```";
  return body ? `${body}\n\n${block}` : block;
}
