// Diagrams drawn on another Herdr machine. There the command queues its source in the inbox, touches the tick that
// omo-status follow on the Mac waits on, and waits for the Mac to write the renders back. On the Mac, fetch takes a
// machine's inbox, draws each entry into the store, and writes the renders and meta.json back over hc; meta.json goes
// last and takes the entry out of the inbox.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { create, type Draw } from "./render.ts";
import { readMeta, stateRoot, type Meta } from "./store.ts";

export type Entry = Omit<Draw, "machine"> & { id: string; createdAt: number };

export function queue(entry: Entry, root = stateRoot()) {
  const inbox = join(root, "inbox"), file = join(inbox, `${entry.id}.json`);
  mkdirSync(inbox, { recursive: true });
  writeFileSync(`${file}.part`, JSON.stringify(entry));
  renameSync(`${file}.part`, file);
  writeFileSync(join(root, "tick"), `${Date.now()}\n`);
}

// The Mac's answer to an entry, its meta.json written back (with error when it couldn't be drawn), or null after `ms`.
export async function answer(id: string, ms: number, root = stateRoot()): Promise<Meta | null> {
  const dir = join(root, id), until = Date.now() + ms;
  for (;;) {
    if (existsSync(join(dir, "meta.json"))) return readMeta(dir);
    if (Date.now() >= until) return null;
    await Bun.sleep(250);
  }
}

export type Hc = (args: string[], stdin?: string) => Promise<{ code: number; stdout: string; stderr: string }>;

export const hc: Hc = async (args, stdin) => {
  const p = Bun.spawn(["hc", ...args], { env: process.env, stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr };
};

const STATE = `"\${XDG_STATE_HOME:-$HOME/.local/state}/herdr-diagram"`;
// Each inbox entry on a line of its own (entries are one-line JSON; .part files are still being written).
const LIST = `d=${STATE}/inbox; for f in "$d"/*.json; do [ -f "$f" ] && { tr -d '\\n' < "$f"; echo; }; done; true`;
// stdin, base64, written as file $2 of diagram $1; meta.json also takes the entry out of the inbox.
const PUT = `d=${STATE}; mkdir -p "$d/$1" && base64 -d > "$d/$1/$2.part" && mv "$d/$1/$2.part" "$d/$1/$2" && { [ "$2" != meta.json ] || rm -f "$d/inbox/$1.json"; }`;

export async function fetch(machine: string, run: Hc = hc, root?: string): Promise<{ drawn: string[]; failed: string[] }> {
  const listed = await run(["exec", "--on", machine, "--timeout", "20", "sh", "-c", LIST]);
  if (listed.code !== 0) throw new Error(`couldn't read ${machine}'s inbox: ${listed.stderr.trim() || `hc exited ${listed.code}`}`);
  const drawn: string[] = [], failed: string[] = [];
  for (const line of listed.stdout.split("\n")) {
    let entry: Entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const r = await create({ ...entry, machine }, root);
    const files: [string, Uint8Array | string][] = [];
    if ("error" in r) {
      files.push(["meta.json", JSON.stringify({ id: entry.id, error: r.error })]);
    } else {
      for (const look of Object.values(r.meta.looks)) {
        files.push([look.png, readFileSync(join(r.dir, look.png))]);
        if (look.svg) files.push([look.svg, readFileSync(join(r.dir, look.svg))]);
      }
      files.push(["meta.json", JSON.stringify(r.meta)]);
    }
    let sent = true;
    for (const [name, data] of files) {
      const put = await run(["exec", "--on", machine, "--timeout", "60", "-i", "sh", "-c", PUT, "put", entry.id, name], Buffer.from(data).toString("base64"));
      if (put.code !== 0) {
        failed.push(`${entry.id}: couldn't write ${name} back: ${put.stderr.trim() || `hc exited ${put.code}`}`);
        sent = false;
        break;
      }
    }
    if ("error" in r) failed.push(`${entry.id}: ${r.error}`);
    else if (sent) drawn.push(entry.id);
  }
  return { drawn, failed };
}
