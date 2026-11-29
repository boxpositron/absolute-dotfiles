// The inbox and write-back protocol, with hc's place taken by the same shell scripts run here against a scratch
// state folder: the remote machine's side is real sh, base64 and files, only without the network. Drawing uses
// herdr-render, so it needs the Mac's WebKit.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer, fetch, queue, type Entry, type Hc } from "./remote.ts";
import { newId, readMeta, writeMeta } from "./store.ts";

let tmp: string, remote: string, store: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "herdr-diagram-remote-"));
  remote = join(tmp, "remote-state");
  store = join(tmp, "store");
  mkdirSync(store);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

// hc exec --on <machine> [--timeout N] [-i] sh -c <script> <args>: the sh part, run here with the remote's state folder.
const local = (calls: string[][]): Hc => async (args, stdin) => {
  calls.push(args);
  const p = Bun.spawn(args.slice(args.indexOf("sh")), {
    env: { ...process.env, XDG_STATE_HOME: remote }, stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr };
};

const entry = (source: string, kind: Entry["kind"]): Entry => ({
  id: newId(), createdAt: Date.now(), source, kind, title: "T", note: null, looks: ["dark"], show: true, session: "work", window: "1", pane: "%3",
});

describe("queue and answer", () => {
  test("queue writes the entry and moves the tick", () => {
    const e = entry("a", "ascii"), root = join(remote, "herdr-diagram");
    queue(e, root);
    expect(JSON.parse(readFileSync(join(root, "inbox", `${e.id}.json`), "utf8")).id).toBe(e.id);
    expect(existsSync(join(root, "tick"))).toBe(true);
  });

  test("answer returns the meta the Mac wrote back, or null once the time is up", async () => {
    const root = join(remote, "herdr-diagram"), id = newId();
    expect(await answer(id, 0, root)).toBeNull();
    mkdirSync(join(root, id), { recursive: true });
    writeMeta(join(root, id), { id, error: "nope" } as never);
    expect((await answer(id, 0, root))?.error).toBe("nope");
  });
});

describe("fetch", () => {
  test("draws each entry, writes the renders and meta back, and empties the inbox", async () => {
    const root = join(remote, "herdr-diagram"), good = entry("+---+\n| a |\n+---+", "ascii"), bad = entry("graph TD\n  a -->", "mermaid");
    queue(good, root);
    queue(bad, root);
    const calls: string[][] = [];
    const { drawn, failed } = await fetch("server", local(calls), store);

    expect(drawn).toEqual([good.id]);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toStartWith(`${bad.id}: `);

    const back = readMeta(join(root, good.id))!;
    expect(back.machine).toBe("server");
    expect(back.pane).toBe("%3");
    expect(readFileSync(join(root, good.id, back.looks.dark!.png)).subarray(1, 4).toString()).toBe("PNG");
    expect(readMeta(join(store, good.id))?.machine).toBe("server");

    expect(readMeta(join(root, bad.id))?.error).toBeTruthy();
    expect(existsSync(join(store, bad.id))).toBe(false);
    expect(existsSync(join(root, "inbox", `${good.id}.json`))).toBe(false);
    expect(existsSync(join(root, "inbox", `${bad.id}.json`))).toBe(false);

    const puts = calls.filter((c) => c.includes("put") && c.includes(good.id)).map((c) => c.at(-1));
    expect(puts.at(-1)).toBe("meta.json");
    expect(calls.every((c) => c[0] === "exec" && c[1] === "--on" && c[2] === "server")).toBe(true);
  });
});
