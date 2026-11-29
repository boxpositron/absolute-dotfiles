// The store: one folder per diagram, ~/.config/herdr-app/diagrams/<id>/, inside Herdr's folder so the diagram mod's
// image() loads the renders as they are. On a machine without Herdr, the renders the Mac writes back go to
// ~/.local/state/herdr-diagram/<id>/ with the same files, beside the inbox the Mac fetches from.

import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Kind } from "./detect.ts";

export const appHome = () => process.env.HERDR_APP_HOME ?? join(homedir(), ".config/herdr-app");
export const storeRoot = () => join(appHome(), "diagrams");
export const stateRoot = () => join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "herdr-diagram");

export type LookName = "dark" | "light";

// A render, its files named relative to the diagram's folder.
export interface Look {
  png: string;
  svg?: string;
  w: number;
  h: number;
}

export interface Meta {
  id: string;
  kind: Kind;
  title: string;
  note: string | null;
  createdAt: number;
  show: boolean;
  machine: string;
  session: string | null;
  window: string | null;
  pane: string | null;
  looks: Partial<Record<LookName, Look>>;
  error?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

// <yyyymmdd-hhmmss>-<4 hex> in UTC: sorts by time across machines in other time zones, and two drawn in the same second
// still differ.
export function newId(now = new Date()): string {
  const hex = [...crypto.getRandomValues(new Uint8Array(2))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}-${hex}`;
}

export const ID = /^\d{8}-\d{6}-[0-9a-f]{4}$/;

export function readMeta(dir: string): Meta | null {
  try {
    return JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as Meta;
  } catch {
    return null;
  }
}

// Written beside and renamed, so a reader never sees half of it.
export function writeMeta(dir: string, meta: Meta) {
  const file = join(dir, "meta.json");
  writeFileSync(`${file}.part`, `${JSON.stringify(meta)}\n`);
  renameSync(`${file}.part`, file);
}

export function absolute(dir: string, look: Look): Look {
  return { ...look, png: join(dir, look.png), ...(look.svg ? { svg: join(dir, look.svg) } : {}) };
}

// The stored diagrams, newest first. Folders being written (".<id>") are left out.
export function list(root = storeRoot()): Meta[] {
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((name) => ID.test(name)).sort().reverse()
    .map((name) => readMeta(join(root, name))).filter((m): m is Meta => Boolean(m));
}

const DAY = 24 * 60 * 60 * 1000;

// Diagrams older than `days`, and folders left half-written an hour ago or more, go.
export function prune(root = storeRoot(), days = 30, now = Date.now()) {
  if (!existsSync(root)) return;
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    if (ID.test(name)) {
      const at = readMeta(dir)?.createdAt ?? statSync(dir).mtimeMs;
      if (now - at > days * DAY) rmSync(dir, { recursive: true, force: true });
    } else if (name.startsWith(".") && ID.test(name.slice(1)) && now - statSync(dir).mtimeMs > 60 * 60 * 1000) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
