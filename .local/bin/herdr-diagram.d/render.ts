// Making a diagram's folder on the Mac: its source and renders by herdr-render (beside this folder), then meta.json.
// It is written as .<id> and renamed into place, so the diagram mod never reads half of one.

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { EXT, type Kind } from "./detect.ts";
import { newId, storeRoot, writeMeta, type Look, type LookName, type Meta } from "./store.ts";

const RENDERER = join(import.meta.dir, "..", "herdr-render");

// One look of a source, by herdr-render: the look with file names relative to `dir`, or the source's error.
export async function render(kind: Kind, source: string, dir: string, look: LookName): Promise<{ look: Look } | { error: string }> {
  const p = Bun.spawn([process.execPath, RENDERER, "diagram", kind, source, dir, look], { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  let r: { png?: string; svg?: string; w?: number; h?: number; error?: string } | null = null;
  try { r = JSON.parse(out); } catch {}
  if (code === 0 && r?.png) return { look: { png: basename(r.png), ...(r.svg ? { svg: basename(r.svg) } : {}), w: r.w ?? 0, h: r.h ?? 0 } };
  return { error: r?.error ?? (err.trim().split("\n").pop() || `herdr-render exited ${code}`) };
}

export interface Draw {
  source: string;
  kind: Kind;
  title: string;
  note: string | null;
  looks: LookName[];
  show: boolean;
  machine?: string;
  session: string | null;
  window: string | null;
  pane: string | null;
  id?: string;
}

// A new diagram in the store, or the error that kept it out.
export async function create(d: Draw, root = storeRoot()): Promise<{ meta: Meta; dir: string } | { error: string }> {
  const id = d.id ?? newId(), tmp = join(root, `.${id}`), dir = join(root, id);
  mkdirSync(tmp, { recursive: true });
  const src = join(tmp, `source.${EXT[d.kind]}`);
  writeFileSync(src, d.source);
  const meta: Meta = {
    id, kind: d.kind, title: d.title, note: d.note, createdAt: Date.now(), show: d.show, machine: d.machine ?? "",
    session: d.session, window: d.window, pane: d.pane, looks: {},
  };
  for (const look of d.looks) {
    const r = await render(d.kind, src, tmp, look);
    if ("error" in r) {
      rmSync(tmp, { recursive: true, force: true });
      return { error: r.error };
    }
    meta.looks[look] = r.look;
  }
  writeMeta(tmp, meta);
  renameSync(tmp, dir);
  return { meta, dir };
}

// Another look of a stored diagram, made in its folder (the popup's Light, or export <id> --light).
export async function addLook(dir: string, meta: Meta, look: LookName): Promise<{ meta: Meta } | { error: string }> {
  if (meta.looks[look]) return { meta };
  const r = await render(meta.kind, join(dir, `source.${EXT[meta.kind]}`), dir, look);
  if ("error" in r) return r;
  const next = { ...meta, looks: { ...meta.looks, [look]: r.look } };
  writeMeta(dir, next);
  return { meta: next };
}
