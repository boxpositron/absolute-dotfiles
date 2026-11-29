import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ID, list, newId, prune, writeMeta, type Meta } from "./store.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "herdr-diagram-store-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const meta = (id: string, createdAt: number): Meta => ({
  id, kind: "ascii", title: id, note: null, createdAt, show: true, machine: "", session: null, window: null, pane: null,
  looks: { dark: { png: "dark.png", w: 1, h: 1 } },
});

function stored(id: string, createdAt = Date.now()) {
  mkdirSync(join(root, id), { recursive: true });
  writeMeta(join(root, id), meta(id, createdAt));
}

describe("newId", () => {
  test("is the UTC time and four hex digits, sorting by time", () => {
    const a = newId(new Date(Date.UTC(2026, 10, 28, 9, 5, 7))), b = newId(new Date(Date.UTC(2026, 10, 28, 10, 0, 0)));
    expect(a).toMatch(ID);
    expect(a.startsWith("20261128-090507-")).toBe(true);
    expect([b, a].sort()).toEqual([a, b]);
  });
});

describe("list", () => {
  test("gives the newest first and leaves out folders still being written", () => {
    stored("20261127-100000-aaaa");
    stored("20261128-100000-bbbb");
    mkdirSync(join(root, ".20261128-110000-cccc"));
    expect(list(root).map((m) => m.id)).toEqual(["20261128-100000-bbbb", "20261127-100000-aaaa"]);
  });
});

describe("prune", () => {
  test("drops diagrams older than the limit and half-written folders an hour old", () => {
    const now = Date.now(), day = 24 * 60 * 60 * 1000;
    stored("20261001-100000-aaaa", now - 31 * day);
    stored("20261128-100000-bbbb", now - day);
    const stale = join(root, ".20261128-090000-cccc"), fresh = join(root, ".20261128-095900-dddd");
    mkdirSync(stale);
    mkdirSync(fresh);
    utimesSync(stale, (now - 2 * 60 * 60 * 1000) / 1000, (now - 2 * 60 * 60 * 1000) / 1000);
    prune(root, 30, now);
    expect(existsSync(join(root, "20261001-100000-aaaa"))).toBe(false);
    expect(existsSync(join(root, "20261128-100000-bbbb"))).toBe(true);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });
});
