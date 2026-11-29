// herdr-diagram's commands. See docs/specs/2026-11-28-herdr-diagram-design.md in the dotfiles.

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isKind, kindOf, KINDS, titleOf, type Kind } from "./detect.ts";
import { addLook, create } from "./render.ts";
import { answer, fetch, queue } from "./remote.ts";
import { absolute, ID, list, newId, prune, readMeta, stateRoot, storeRoot, type LookName, type Meta } from "./store.ts";

const USAGE = `herdr-diagram: a diagram drawn on the Mac, shown in Herdr, and kept as PNG (and SVG) to share.

  herdr-diagram show   [<file> | -] [--kind K] [--title T] [--note N] [--light]
  herdr-diagram export [<file> | <id> | -] [--kind K] [--light] [--out <file.png>]
  herdr-diagram open   [<id> | last]
  herdr-diagram list   [--limit N]
  herdr-diagram fetch  <machine>

Kinds: ${KINDS.join(", ")}; without --kind, from the file's extension or its content.
show draws it and shows it (a popup when you're looking at the pane that drew it, else a toast); export only draws
it, in the dark look or with --light the light one, and --out copies the PNG (and the SVG beside it). Both print
{"id", "png", "svg"?, "w", "h"} (show with --light adds "light"). A source that can't be drawn exits 1 with the
renderer's error; on another machine, one the Mac hasn't drawn within 90 s exits 2, queued.`;

class Usage extends Error {}

export interface Args {
  cmd: string;
  target: string | null;
  kind: string | null;
  title: string | null;
  note: string | null;
  light: boolean;
  out: string | null;
  limit: number;
}

const VALUED = new Set(["--kind", "--title", "--note", "--out", "--limit"]);

export function parseArgs(argv: string[]): Args {
  const a: Args = { cmd: argv[0] ?? "", target: null, kind: null, title: null, note: null, light: false, out: null, limit: 20 };
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--light") a.light = true;
    else if (VALUED.has(arg)) {
      const value = argv[++i];
      if (value === undefined) throw new Usage(`${arg} needs a value`);
      if (arg === "--limit") a.limit = Math.max(1, Number(value) || 20);
      else a[arg.slice(2) as "kind" | "title" | "note" | "out"] = value;
    } else if (arg.startsWith("--")) throw new Usage(`unknown option ${arg}`);
    else if (a.target === null) a.target = arg;
    else throw new Usage(`one source at a time (${a.target}, ${arg})`);
  }
  return a;
}

function fail(message: string, code = 1): never {
  console.error(`herdr-diagram: ${message}`);
  process.exit(code);
}

// Herdr runs on the Mac, where herdr-app is; elsewhere the Mac draws.
const onMac = () => Boolean(Bun.which("herdr-app", { PATH: `${process.env.PATH ?? ""}:${join(homedir(), ".local/bin")}` }));

async function run(cmd: string[]) {
  const p = Bun.spawn(cmd, { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { stdout, stderr, code };
}

// The tmux pane that drew it, with its session (a Herdr tab's grouped session named for the one it shows) and window.
async function who(): Promise<{ session: string | null; window: string | null; pane: string | null }> {
  const pane = process.env.TMUX_PANE;
  if (!pane) return { session: null, window: null, pane: null };
  const r = await run(["tmux", "display-message", "-p", "-t", pane, "#{session_name}\t#{window_name}"]).catch(() => null);
  const [session = "", window = ""] = (r?.stdout ?? "").trim().split("\t");
  return { session: session.replace(/~\d+$/, "") || null, window: window || null, pane };
}

async function readSource(target: string | null): Promise<{ source: string; name: string | null }> {
  if (target === null || target === "-") {
    if (process.stdin.isTTY) throw new Usage("give a file, or pipe the source in");
    return { source: await Bun.stdin.text(), name: null };
  }
  const path = resolve(target);
  if (!existsSync(path)) fail(`there's no ${target}`);
  return { source: readFileSync(path, "utf8"), name: path };
}

function kindFor(a: Args, name: string | null, source: string): Kind {
  if (a.kind === null) return kindOf(name, source);
  if (!isKind(a.kind)) fail(`unknown kind "${a.kind}": ${KINDS.join(", ")}`, 2);
  return a.kind;
}

// A source drawn into the store on the Mac, or through the Mac from another machine.
async function draw(a: Args, show: boolean): Promise<{ meta: Meta; dir: string }> {
  const { source, name } = await readSource(a.target);
  if (!source.trim()) fail("the source is empty");
  const kind = kindFor(a, name, source);
  const looks: LookName[] = show ? (a.light ? ["dark", "light"] : ["dark"]) : [a.light ? "light" : "dark"];
  const d = { source, kind, title: a.title ?? titleOf(kind, source) ?? "Diagram", note: a.note, looks, show, ...(await who()) };
  if (onMac()) {
    prune();
    const r = await create(d);
    if ("error" in r) fail(r.error);
    return r;
  }
  const id = newId();
  queue({ ...d, id, createdAt: Date.now() });
  const meta = await answer(id, 90_000);
  if (!meta) fail(`queued as ${id}: the Mac draws it when Herdr is open and the Mac awake`, 2);
  if (meta.error) fail(meta.error);
  return { meta, dir: join(stateRoot(), id) };
}

function print(meta: Meta, dir: string, look: LookName, out: string | null, extra: Record<string, unknown> = {}) {
  let paths = absolute(dir, meta.looks[look]!);
  if (out) {
    const png = resolve(out.endsWith(".png") ? out : `${out}.png`);
    mkdirSync(resolve(png, ".."), { recursive: true });
    copyFileSync(paths.png, png);
    let svg: string | undefined;
    if (paths.svg) copyFileSync(paths.svg, (svg = png.replace(/\.png$/, ".svg")));
    paths = { ...paths, png, ...(svg ? { svg } : {}) };
  }
  console.log(JSON.stringify({ id: meta.id, ...paths, ...extra }));
}

const stored = (id: string) => (ID.test(id) && existsSync(join(storeRoot(), id, "meta.json")) ? join(storeRoot(), id) : null);

async function show(a: Args) {
  const { meta, dir } = await draw(a, true);
  print(meta, dir, "dark", null, meta.looks.light ? { light: absolute(dir, meta.looks.light) } : {});
  if (onMac() && (await run(["herdr-app", "status"]).catch(() => ({ code: 1 }))).code !== 0) {
    console.error(`herdr-diagram: Herdr isn't open; \`herdr-diagram open ${meta.id}\` shows it once it is`);
  }
}

async function exportOne(a: Args) {
  const look: LookName = a.light ? "light" : "dark";
  const dir = a.target && onMac() ? stored(a.target) : null;
  if (dir) {
    const r = await addLook(dir, readMeta(dir)!, look);
    if ("error" in r) fail(r.error);
    return print(r.meta, dir, look, a.out);
  }
  const { meta, dir: made } = await draw(a, false);
  print(meta, made, look, a.out);
}

async function open(a: Args) {
  const id = !a.target || a.target === "last" ? list()[0]?.id : a.target;
  if (!id || !stored(id)) fail(id ? `there's no diagram ${id}` : "there are no diagrams yet");
  const r = await run(["herdr-app", "do", `diagram.open-${id}`]);
  if (r.code !== 0) fail(`Herdr didn't open it: ${(r.stderr || r.stdout).trim()}`);
}

function listAll(a: Args) {
  for (const m of list().slice(0, a.limit)) {
    const look = m.looks.dark ?? m.looks.light;
    console.log(JSON.stringify({ id: m.id, kind: m.kind, title: m.title, session: m.session, machine: m.machine, createdAt: m.createdAt,
      png: look ? join(storeRoot(), m.id, look.png) : null }));
  }
}

// One fetch per machine at a time; a tick during one is picked up by its next round, which runs until the inbox is empty.
async function fetchAll(machine: string) {
  const lock = join(stateRoot(), `fetch-${machine.replace(/[^\w.-]/g, "_")}.lock`);
  mkdirSync(stateRoot(), { recursive: true });
  try {
    mkdirSync(lock);
  } catch {
    if (Date.now() - statSync(lock).mtimeMs < 5 * 60 * 1000) return;
  }
  try {
    for (;;) {
      const { drawn, failed } = await fetch(machine);
      for (const f of failed) console.error(`herdr-diagram: ${machine}: ${f}`);
      if (drawn.length) console.log(`drew ${drawn.join(", ")} for ${machine}`);
      if (!drawn.length && !failed.length) break;
    }
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

export async function main(argv: string[]) {
  let a: Args;
  try {
    a = parseArgs(argv);
    if (["open", "list", "fetch"].includes(a.cmd) && !onMac()) fail(`${a.cmd} works on the Mac, where Herdr is`, 2);
    if (a.cmd === "show") await show(a);
    else if (a.cmd === "export") await exportOne(a);
    else if (a.cmd === "open") await open(a);
    else if (a.cmd === "list") listAll(a);
    else if (a.cmd === "fetch") {
      if (!a.target) throw new Usage("fetch needs a machine");
      await fetchAll(a.target);
    } else if (!a.cmd || a.cmd === "help" || a.cmd === "--help" || a.cmd === "-h") console.log(USAGE);
    else throw new Usage(`unknown command ${a.cmd}`);
  } catch (e) {
    if (e instanceof Usage) fail(`${e.message}\n\n${USAGE}`, 2);
    throw e;
  }
}
