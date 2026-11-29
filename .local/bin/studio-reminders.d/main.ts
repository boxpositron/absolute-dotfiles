// studio-reminders' commands. See docs/specs/2026-11-29-studio-reminder-sessions-design.md in the dotfiles.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { noteWith, readPlan, splitNote, type Plan } from "./plan.ts";
import { dueOf, duration, fromLagos, fromStamp, lagos, toMinute, tomorrowMorning, DATE } from "./time.ts";

const USAGE = `studio-reminders: Studio reminders that bring work back, shown as cards in Herdr's priority queue.

  studio-reminders due
  studio-reminders add --title T (--in <30m | 2h | 1d> | --at "YYYY-MM-DD HH:MM" | --on YYYY-MM-DD)
                       [--repeats daily|weekly|monthly|yearly] [--about <type>:<id>] [--note N]
                       [--resume <session> [--name N] | --start --cwd <dir>] [--cwd <dir>] [--tmux <session>]
                       [--machine M] [--prompt P]
  studio-reminders snooze <id> (<30m | 2h | 1d> | tomorrow | --until "YYYY-MM-DD HH:MM")
  studio-reminders done <id>
  studio-reminders run <id> [--fresh]

Times are Lagos time, as Studio's are. A reminder's plan (--resume: reopen that omo session; --start: a new session
on the task --prompt, in --cwd) goes last in its note, in a \`\`\`herdr block, and run carries it out with
omo-sessions open on its machine (agent-state's name, default this one), then ticks the reminder off. A reminder
without a plan, run, starts a session here that helps you with it, in its client's folder when one is found in the
folders listed in ~/.config/studio-reminders/folders, one a line (without it ~/Company/Code and ~/Projects), else
in ~. due prints the open reminders due now, a plain one with the folder run would start in; add, snooze, done and
run print what they did. A repeating reminder's snooze is kept
here, since moving it in Studio would move its whole series.`;

export class Usage extends Error {}

export interface Deps {
  // A Studio MCP tool's JSON answer; throws with Studio's reason.
  studio(tool: string, args: Record<string, unknown>): Promise<any>;
  exec(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
  now(): number;
  state: string;
  machine: string;
  omoSessions: string;
  home: string;
  // Where client work is kept, each searched in turn for a client's folder.
  roots: string[];
  // The folders in a folder, by name; none when it isn't there.
  ls(dir: string): string[];
  out(text: string): void;
  err(text: string): void;
}

interface StudioReminder {
  reminder_id: string;
  title: string;
  note: string;
  due_on: string;
  due_at: string | null;
  repeats: string;
  about: { type: string; id: string; label?: string; client?: string | null } | null;
  late?: boolean;
  studio_url: string;
}

export interface Due {
  id: string;
  title: string;
  note: string;
  plan: Plan | null;
  plan_error: string | null;
  due_on: string;
  due_at: string | null;
  due: number;
  // When it came due for you: its due time, or the end of a snooze kept here. The queue keys its card on it.
  since: number;
  late: boolean;
  repeats: string;
  about: StudioReminder["about"];
  studio_url: string;
  // Where run starts a session for a reminder without a plan; null for one with a plan, or one it can't read.
  start_cwd: string | null;
}

const FRESH = 60_000;
const ABOUT = new Set(["client", "task", "prd", "invoice", "contract"]);
const REPEATS = new Set(["none", "daily", "weekly", "monthly", "yearly"]);

// Positional arguments and --options: those in valued take a value, the rest are flags.
export function parseArgs(argv: string[], valued: string[], flags: string[] = []) {
  const pos: string[] = [], opts: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { pos.push(a); continue; }
    if (a in opts) throw new Usage(`${a} is given twice`);
    if (flags.includes(a)) opts[a] = true;
    else if (valued.includes(a)) {
      if (i + 1 >= argv.length) throw new Usage(`${a} needs a value`);
      opts[a] = argv[++i];
    } else throw new Usage(`unknown option ${a}`);
  }
  return { pos, opts: opts as Record<string, string | true | undefined> };
}

const readJson = <T>(file: string): T | null => {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return null; }
};

function writeJson(file: string, value: unknown) {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  renameSync(`${file}.tmp`, file);
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Cache { at: number; date: string; reminders: StudioReminder[] }
// id -> {due, until}: a repeating reminder snoozed here, hidden until `until` while it is still due at `due`. One is
// kept until Studio no longer has the reminder due then (ticked off or moved), so after the snooze its card is new.
type Snoozes = Record<string, { due: number; until: number }>;

const cacheFile = (d: Deps) => join(d.state, "due.json");
const snoozeFile = (d: Deps) => join(d.state, "snoozed.json");

// After a change the next due asks Studio again, and keeps the last answer for when it can't be reached.
function stale(d: Deps) {
  const cache = readJson<Cache>(cacheFile(d));
  if (cache) writeJson(cacheFile(d), { ...cache, at: 0 });
}

const snoozes = (d: Deps): Snoozes => readJson<Snoozes>(snoozeFile(d)) ?? {};

function setSnooze(d: Deps, id: string, value: { due: number; until: number } | null) {
  const all = snoozes(d);
  if (value) all[id] = value;
  else delete all[id];
  writeJson(snoozeFile(d), all);
}

export function shape(d: Pick<Deps, "home" | "roots" | "ls">, r: StudioReminder, snoozed: Snoozes): Due {
  const { text, plan, error } = splitNote(r.note ?? "");
  const due = dueOf(r), s = snoozed[r.reminder_id];
  return {
    id: r.reminder_id, title: r.title, note: text, plan, plan_error: error, due_on: r.due_on, due_at: r.due_at ?? null, due,
    since: s && s.due === due ? s.until : due, late: Boolean(r.late), repeats: r.repeats, about: r.about ?? null, studio_url: r.studio_url,
    start_cwd: plan || error ? null : startFolder(d, r.about ?? null),
  };
}

// The folder a session for a reminder without a plan starts in: its client's (the client it is about, or the client
// of the PRD, task, invoice or contract it is about), found by name at the top of a root or one level down, else home.
export function startFolder(d: Pick<Deps, "home" | "roots" | "ls">, about: StudioReminder["about"]): string {
  const client = about?.type === "client" ? about.label : about?.client;
  const want = (client ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!want) return d.home;
  const named = (dir: string) => d.ls(dir).find((name) => name.toLowerCase() === want);
  for (const root of d.roots) {
    const top = named(root);
    if (top) return join(root, top);
    for (const sub of d.ls(root)) {
      const deep = named(join(root, sub));
      if (deep) return join(root, sub, deep);
    }
  }
  return d.home;
}

async function due(d: Deps) {
  const now = d.now(), today = lagos(now).date;
  const cache = readJson<Cache>(cacheFile(d));
  let reminders = cache?.reminders ?? null, at = cache?.at || null, problem: string | null = null;
  let snoozed = snoozes(d);
  if (!cache || now - cache.at >= FRESH || cache.date !== today) {
    try {
      const answer = await d.studio("list_reminders", { state: "open", due_by: today, limit: 500 });
      const fresh: StudioReminder[] = answer.reminders ?? [];
      reminders = fresh;
      at = now;
      writeJson(cacheFile(d), { at: now, date: today, reminders });
      const kept = Object.entries(snoozed).filter(([id, s]) => fresh.some((r) => r.reminder_id === id && dueOf(r) === s.due));
      if (kept.length !== Object.keys(snoozed).length) writeJson(snoozeFile(d), (snoozed = Object.fromEntries(kept)));
    } catch (e) {
      problem = message(e);
    }
  }
  const list = (reminders ?? []).map((r) => shape(d, r, snoozed)).filter((r) => r.since <= now).sort((a, b) => a.since - b.since);
  d.out(JSON.stringify({ read_at: now, studio_read_at: at, problem, reminders: list }));
}

async function openReminder(d: Deps, id: string): Promise<StudioReminder> {
  if (!id) throw new Usage("which reminder? give its id");
  const answer = await d.studio("list_reminders", { state: "open", limit: 500 });
  const r = (answer.reminders as StudioReminder[] ?? []).find((x) => x.reminder_id === id);
  if (!r) throw new Error(`No open reminder ${id}: it is done already, or the id is wrong.`);
  return r;
}

// When add's --in, --at or --on says: {due_on, due_at}, due_at null for all day.
function whenOf(o: Record<string, string | true | undefined>, now: number) {
  const given = ["--in", "--at", "--on"].filter((k) => o[k] !== undefined);
  if (given.length !== 1) throw new Usage("say when with one of --in, --at or --on");
  const value = String(o[given[0]]);
  if (given[0] === "--on") {
    if (!DATE.test(value) || Number.isNaN(fromLagos(value))) throw new Usage(`--on takes a date, YYYY-MM-DD: ${value}`);
    return { due_on: value, due_at: null };
  }
  const ms = given[0] === "--in" ? (duration(value) ?? NaN) + now : fromStamp(value);
  if (Number.isNaN(ms)) throw new Usage(given[0] === "--in" ? `--in takes a length like 30m, 2h, 1d or 1h30m: ${value}` : `--at takes "YYYY-MM-DD HH:MM": ${value}`);
  const at = lagos(toMinute(ms));
  return { due_on: at.date, due_at: at.time };
}

async function add(d: Deps, argv: string[]) {
  const { pos, opts: o } = parseArgs(argv, ["--title", "--in", "--at", "--on", "--repeats", "--about", "--note", "--resume", "--name", "--cwd", "--tmux", "--machine", "--prompt"], ["--start"]);
  if (pos.length) throw new Usage(`add takes no ${pos[0]}: put words in --title, --note or --prompt`);
  const title = typeof o["--title"] === "string" ? o["--title"].trim() : "";
  if (!title) throw new Usage("add needs --title");
  const when = whenOf(o, d.now());
  const repeats = (o["--repeats"] as string | undefined) ?? "none";
  if (!REPEATS.has(repeats)) throw new Usage(`--repeats is daily, weekly, monthly or yearly: ${repeats}`);
  let about: { type: string; id: string } | undefined;
  if (o["--about"] !== undefined) {
    const [type, id] = String(o["--about"]).split(":");
    if (!ABOUT.has(type) || !/^[0-9a-f-]{36}$/i.test(id ?? "")) throw new Usage(`--about is <client|task|prd|invoice|contract>:<id>: ${o["--about"]}`);
    about = { type, id };
  }
  const pick = (k: string) => (typeof o[k] === "string" ? o[k] : undefined);
  let plan: Plan | null = null;
  if (o["--resume"] !== undefined && o["--start"]) throw new Usage("a reminder either resumes a session (--resume) or starts one (--start)");
  if (o["--resume"] !== undefined || o["--start"]) {
    const read = readPlan({
      v: 1, do: o["--start"] ? "start" : "resume", machine: pick("--machine") ?? d.machine, session: pick("--resume"),
      name: pick("--name"), cwd: pick("--cwd"), tmux: pick("--tmux"), prompt: pick("--prompt"),
    });
    if (typeof read === "string") throw new Usage(read);
    plan = read;
  } else {
    const stray = ["--name", "--cwd", "--tmux", "--machine", "--prompt"].find((k) => o[k] !== undefined);
    if (stray) throw new Usage(`${stray} goes with --resume or --start`);
  }
  const note = noteWith(typeof o["--note"] === "string" ? o["--note"] : "", plan);
  if (note.length > 4000) throw new Usage(`the note and its plan are ${note.length} characters; Studio keeps 4000`);
  const key = new Bun.CryptoHasher("sha256").update(JSON.stringify([title, when, repeats, about, note, lagos(d.now()).date])).digest("hex");
  const answer = await d.studio("create_reminder", {
    title, due_on: when.due_on, ...(when.due_at ? { due_at: when.due_at } : {}), repeats, note, ...(about ? { about } : {}), idempotency_key: `add-${key.slice(0, 40)}`,
  });
  stale(d);
  d.out(JSON.stringify({ id: answer.reminder_id, due_on: answer.due_on, due_at: answer.due_at ?? null, studio_url: answer.studio_url }));
}

async function snooze(d: Deps, argv: string[]) {
  const { pos, opts: o } = parseArgs(argv, ["--until"]);
  const [id, length, ...rest] = pos, now = d.now();
  if (rest.length || (length !== undefined) === (o["--until"] !== undefined)) throw new Usage('snooze <id> (<30m | 2h | 1d> | tomorrow | --until "YYYY-MM-DD HH:MM")');
  const until = o["--until"] !== undefined ? fromStamp(String(o["--until"]))
    : length === "tomorrow" ? tomorrowMorning(now) : (duration(length) ?? NaN) + now;
  if (Number.isNaN(until)) throw new Usage(`not a time to snooze to: ${length ?? o["--until"]}`);
  if (until <= now) throw new Usage("snooze to a time that is still to come");
  const r = await openReminder(d, id);
  const to = lagos(toMinute(until));
  if (r.repeats !== "none") {
    setSnooze(d, id, { due: dueOf(r), until: toMinute(until) });
    stale(d);
    d.out(JSON.stringify({ id, until: `${to.date} ${to.time}`, kept: "here" }));
    return;
  }
  await d.studio("update_reminder", { reminder_id: id, due_on: to.date, due_at: to.time });
  setSnooze(d, id, null);
  stale(d);
  d.out(JSON.stringify({ id, until: `${to.date} ${to.time}`, kept: "studio" }));
}

async function complete(d: Deps, id: string) {
  const answer = await d.studio("complete_reminder", { reminder_id: id });
  setSnooze(d, id, null);
  stale(d);
  return { next: answer.state === "open" ? { due_on: answer.due_on, due_at: answer.due_at ?? null } : null };
}

async function done(d: Deps, argv: string[]) {
  const { pos } = parseArgs(argv, []);
  if (pos.length !== 1) throw new Usage("done <id>");
  d.out(JSON.stringify({ id: pos[0], ...(await complete(d, pos[0])) }));
}

// The first thing the resumed session is told.
export function resumeMessage(r: { title: string; studio_url: string }, text: string, prompt?: string) {
  return [`Your Studio reminder "${r.title}" is due (${r.studio_url}).`, text, prompt].filter(Boolean).join("\n\n");
}

export function startTask(r: { title: string; studio_url: string }, text: string, prompt: string) {
  return `${prompt}\n\nThis session was started by the Studio reminder "${r.title}" (${r.studio_url})${text ? `:\n\n${text}` : "."}`;
}

// The task of a session started for a reminder without a plan: help with the reminder.
export function helpTask(r: { title: string; studio_url: string; about: StudioReminder["about"] }, text: string) {
  const a = r.about, client = a && a.type !== "client" && a.client ? ` (${a.client})` : "";
  const about = a?.label ? ` It is about the ${a.type} ${a.label}${client}.` : "";
  return [`My Studio reminder "${r.title}" is due (${r.studio_url}).${about} Help me handle it.`, text].filter(Boolean).join("\n\n");
}

async function runPlan(d: Deps, argv: string[]) {
  const { pos, opts: o } = parseArgs(argv, [], ["--fresh"]);
  if (pos.length !== 1) throw new Usage("run <id> [--fresh]");
  const r = await openReminder(d, pos[0]);
  const { text, plan, error } = splitNote(r.note ?? "");
  if (error) throw new Error(`Its plan couldn't be read: ${error}.`);
  let args: string[], did: string;
  if (!plan) {
    if (o["--fresh"]) throw new Usage("--fresh goes with a plan that resumes a session");
    args = ["open", d.machine, "--start", "--cwd", startFolder(d, r.about ?? null), "--", helpTask(r, text)];
    did = "started";
  } else if (plan.do === "resume") {
    args = ["open", plan.machine, plan.session, ...(o["--fresh"] ? ["--fresh"] : []), "--", resumeMessage(r, text, plan.prompt)];
    did = o["--fresh"] ? "fresh" : "resumed";
  } else {
    if (o["--fresh"]) throw new Usage("--fresh goes with a plan that resumes a session");
    args = ["open", plan.machine, "--start", ...(plan.tmux ? ["--tmux", plan.tmux] : []), "--cwd", plan.cwd, "--", startTask(r, text, plan.prompt)];
    did = "started";
  }
  const x = await d.exec(d.omoSessions, args);
  if (x.code !== 0) throw new Error(x.stderr.trim() || `omo-sessions open failed (${x.code})`);
  let next;
  try {
    ({ next } = await complete(d, r.reminder_id));
  } catch (e) {
    throw new Error(`The session is open, but Studio couldn't tick the reminder off: ${message(e)}`);
  }
  d.out(JSON.stringify({ id: r.reminder_id, did, next }));
}

export async function run(argv: string[], d: Deps): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "due") await due(d);
    else if (cmd === "add") await add(d, rest);
    else if (cmd === "snooze") await snooze(d, rest);
    else if (cmd === "done") await done(d, rest);
    else if (cmd === "run") await runPlan(d, rest);
    else if (!cmd || cmd === "help" || cmd === "-h" || cmd === "--help") { d.out(USAGE); return cmd ? 0 : 2; }
    else throw new Usage(`unknown command ${cmd}`);
    return 0;
  } catch (e) {
    d.err(`studio-reminders: ${message(e)}`);
    return e instanceof Usage ? 2 : 1;
  }
}

// Where client work is kept: the folders listed in ~/.config/studio-reminders/folders, one a line (from ~ or absolute,
// # for a comment), else ~/Company/Code and ~/Projects.
function folderRoots(home: string): string[] {
  const file = join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "studio-reminders/folders");
  const listed = existsSync(file) ? readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
  return (listed.length ? listed : ["~/Company/Code", "~/Projects"]).map((p) => (p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p));
}

// agent-state's name for this machine, as omo-sessions finds it.
function selfMachine(): string {
  if (process.env.OMO_MACHINE) return process.env.OMO_MACHINE;
  const file = join(process.env.OMO_SESSIONS_DIR ?? join(homedir(), ".local/state/omo-sessions"), "machine");
  const named = existsSync(file) ? readFileSync(file, "utf8").split("\n")[0].trim() : "";
  if (named) return named;
  return process.platform === "darwin" ? "mac" : hostname().split(".")[0];
}

async function spawn(cmd: string, args: string[]) {
  const p = Bun.spawn([cmd, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr };
}

export async function main(argv: string[]): Promise<number> {
  const bin = join(homedir(), ".local/bin");
  return run(argv, {
    async studio(tool, args) {
      const x = await spawn(join(bin, "studio-mcp"), [tool, JSON.stringify(args)]);
      if (x.code !== 0) throw new Error(x.stderr.trim() || `studio-mcp ${tool} failed (${x.code})`);
      return JSON.parse(x.stdout);
    },
    exec: spawn,
    now: () => Date.now(),
    state: join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "studio-reminders"),
    machine: selfMachine(),
    omoSessions: join(bin, "omo-sessions"),
    home: homedir(),
    roots: folderRoots(homedir()),
    ls(dir) {
      try {
        return readdirSync(dir, { withFileTypes: true })
          .filter((e) => !e.name.startsWith(".") && (e.isDirectory() || (e.isSymbolicLink() && statSync(join(dir, e.name), { throwIfNoEntry: false })?.isDirectory())))
          .map((e) => e.name);
      } catch {
        return [];
      }
    },
    out: (text) => console.log(text),
    err: (text) => console.error(text),
  });
}
