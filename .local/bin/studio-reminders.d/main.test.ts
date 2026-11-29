import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, type Deps } from "./main.ts";
import { noteWith, splitNote } from "./plan.ts";

// 10:00 on 29 November 2026 in Lagos.
const NOW = Date.UTC(2026, 10, 29, 9, 0);
const PRD = "11111111-2222-4333-8444-555555555555";

interface Reminder {
  reminder_id: string; title: string; note: string; due_on: string; due_at: string | null; repeats: string;
  about: unknown; state: string; studio_url: string;
}

// Studio's reminder tools over a list kept here, recording each call.
function studio(seed: Partial<Reminder>[]) {
  const calls: [string, Record<string, any>][] = [];
  const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const make = (r: Partial<Reminder>, i: number): Reminder => ({
    reminder_id: id(i), title: `Reminder ${i}`, note: "", due_on: "2026-11-29", due_at: null, repeats: "none", about: null, state: "open",
    studio_url: `https://studio.test/calendar/reminders/${id(i)}`, ...r,
  });
  const list = seed.map(make);
  let down = false;
  const find = (rid: string) => list.find((r) => r.reminder_id === rid)!;
  return {
    calls, list, goDown: () => { down = true; },
    named: (n: number) => list[n].reminder_id,
    async call(tool: string, args: Record<string, any>) {
      calls.push([tool, args]);
      if (down) throw new Error("Studio didn't answer (no response)");
      if (tool === "list_reminders") return { reminders: list.filter((r) => r.state === args.state && (!args.due_by || r.due_on <= args.due_by)) };
      if (tool === "create_reminder") {
        const { idempotency_key: _key, ...fields } = args;
        const r = make(fields, list.length);
        list.push(r);
        return r;
      }
      if (tool === "update_reminder") return Object.assign(find(args.reminder_id), { due_on: args.due_on, due_at: args.due_at });
      if (tool === "complete_reminder") {
        const r = find(args.reminder_id);
        if (r.repeats === "weekly") r.due_on = "2026-12-06";
        else r.state = "done";
        return r;
      }
      throw new Error(`no tool ${tool}`);
    },
  };
}

// The folders a reminder's client is looked for in, the roots first.
const ROOTS = ["/home/me/code", "/home/me/Projects"];
const FOLDERS: Record<string, string[]> = {
  "/home/me/code": ["acme", "studio"],
  "/home/me/code/studio": ["internal", "orbit"],
  "/home/me/Projects": ["Orbit", "Blog"],
};

function harness(s: ReturnType<typeof studio>, opened = { code: 0, stdout: "", stderr: "" }) {
  const out: string[] = [], err: string[] = [], ran: string[][] = [];
  let now = NOW;
  const d: Deps = {
    studio: (tool, args) => s.call(tool, args), now: () => now, machine: "mac", omoSessions: "omo-sessions",
    home: "/home/me", roots: ROOTS, ls: (dir) => FOLDERS[dir] ?? [],
    state: mkdtempSync(join(tmpdir(), "studio-reminders-")),
    async exec(cmd, args) { ran.push([cmd, ...args]); return opened; },
    out: (text) => out.push(text), err: (text) => err.push(text),
  };
  return {
    out, err, ran, later: (ms: number) => { now += ms; },
    go: (...argv: string[]) => run(argv, d),
    last: () => JSON.parse(out.at(-1)!),
    told: (tool: string) => s.calls.filter(([t]) => t === tool).map(([, a]) => a),
  };
}

const resumePlan = { v: 1 as const, do: "resume" as const, machine: "mac", session: "s1", name: "export check", prompt: "Read out/report.csv." };

describe("due", () => {
  test("lists the open reminders due now, soonest first, each note without its plan", async () => {
    const s = studio([
      { due_at: "09:30", note: noteWith("The export ran overnight.", resumePlan) },
      { due_at: null },
      { due_at: "11:00" },
      { due_on: "2026-11-27", due_at: "08:00" },
    ]);
    const h = harness(s);
    expect(await h.go("due")).toBe(0);
    const { problem, reminders } = h.last();
    expect(problem).toBeNull();
    expect(reminders.map((r: { id: string }) => r.id)).toEqual([s.named(3), s.named(1), s.named(0)]);
    expect(reminders[2]).toMatchObject({ note: "The export ran overnight.", plan: resumePlan, plan_error: null, start_cwd: null, due: Date.UTC(2026, 10, 29, 8, 30) });
    expect(reminders[0]).toMatchObject({ plan: null, start_cwd: "/home/me" });
    expect(h.told("list_reminders")).toEqual([{ state: "open", due_by: "2026-11-29", limit: 500 }]);
  });

  test("asks Studio at most once a minute, and keeps its last answer while it can't be reached", async () => {
    const s = studio([{ due_at: "09:00" }]);
    const h = harness(s);
    await h.go("due");
    await h.go("due");
    expect(h.told("list_reminders")).toHaveLength(1);
    s.goDown();
    h.later(61_000);
    expect(await h.go("due")).toBe(0);
    expect(h.last()).toMatchObject({ problem: "Studio didn't answer (no response)", studio_read_at: NOW, reminders: [{ id: s.named(0) }] });
  });
});

describe("add", () => {
  test("makes the reminder in Lagos time with its plan last in the note", async () => {
    const s = studio([]);
    const h = harness(s);
    expect(await h.go("add", "--title", "Check the export", "--in", "1h30m", "--resume", "s1", "--name", "export check",
      "--prompt", "Read out/report.csv.", "--about", `prd:${PRD}`, "--note", "Numbers are in out/.")).toBe(0);
    const [made] = h.told("create_reminder");
    expect(made).toMatchObject({ title: "Check the export", due_on: "2026-11-29", due_at: "11:30", repeats: "none", about: { type: "prd", id: PRD } });
    expect(made.idempotency_key).toStartWith("add-");
    expect(splitNote(made.note)).toEqual({ text: "Numbers are in out/.", plan: resumePlan, error: null });
    expect(h.last()).toEqual({ id: s.named(0), due_on: "2026-11-29", due_at: "11:30", studio_url: s.list[0].studio_url });
  });

  test("refuses what it can't make, before asking Studio", async () => {
    const h = harness(studio([]));
    for (const argv of [
      ["--in", "2h"],
      ["--title", "x", "--in", "2h", "--on", "2026-12-01"],
      ["--title", "x", "--at", "2026-12-01 9am"],
      ["--title", "x", "--in", "2h", "--prompt", "do it"],
      ["--title", "x", "--in", "2h", "--resume", "s1", "--start", "--cwd", "/a"],
      ["--title", "x", "--in", "2h", "--note", "n".repeat(4001)],
    ]) expect(await h.go("add", ...argv)).toBe(2);
    expect(h.told("create_reminder")).toHaveLength(0);
  });
});

describe("snooze", () => {
  test("moves a reminder in Studio, so it is no longer due", async () => {
    const s = studio([{ due_at: "09:30" }]);
    const h = harness(s);
    expect(await h.go("snooze", s.named(0), "2h")).toBe(0);
    expect(h.told("update_reminder")).toEqual([{ reminder_id: s.named(0), due_on: "2026-11-29", due_at: "12:00" }]);
    expect(h.last()).toEqual({ id: s.named(0), until: "2026-11-29 12:00", kept: "studio" });
    await h.go("due");
    expect(h.last().reminders).toEqual([]);
  });

  test("to tomorrow is 09:00 on the next day", async () => {
    const s = studio([{ due_at: "09:30" }]);
    const h = harness(s);
    await h.go("snooze", s.named(0), "tomorrow");
    expect(h.told("update_reminder")[0]).toMatchObject({ due_on: "2026-11-30", due_at: "09:00" });
  });

  test("keeps a repeating reminder's snooze here, and it comes back as new when that ends", async () => {
    const s = studio([{ due_at: "09:30", repeats: "weekly" }]);
    const h = harness(s);
    expect(await h.go("snooze", s.named(0), "1h")).toBe(0);
    expect(h.last()).toMatchObject({ kept: "here" });
    expect(h.told("update_reminder")).toHaveLength(0);
    await h.go("due");
    expect(h.last().reminders).toEqual([]);
    h.later(60 * 60_000);
    await h.go("due");
    expect(h.last().reminders).toMatchObject([{ id: s.named(0), due: Date.UTC(2026, 10, 29, 8, 30), since: NOW + 60 * 60_000 }]);
  });
});

describe("run", () => {
  test("resumes the session with the reminder as its first message, then ticks it off", async () => {
    const s = studio([{ title: "Check the export", due_at: "09:30", note: noteWith("The export ran overnight.", resumePlan) }]);
    const h = harness(s);
    expect(await h.go("run", s.named(0))).toBe(0);
    expect(h.ran).toEqual([["omo-sessions", "open", "mac", "s1", "--",
      `Your Studio reminder "Check the export" is due (${s.list[0].studio_url}).\n\nThe export ran overnight.\n\nRead out/report.csv.`]]);
    expect(h.told("complete_reminder")).toEqual([{ reminder_id: s.named(0) }]);
    expect(h.last()).toEqual({ id: s.named(0), did: "resumed", next: null });
    await h.go("run", s.named(0), "--fresh");
    expect(h.err.at(-1)).toContain("No open reminder");
  });

  test("starts a session on another machine, and says when a repeating one is next due", async () => {
    const plan = { v: 1 as const, do: "start" as const, machine: "server", cwd: "/srv/site", tmux: "site", prompt: "Check staging's status page." };
    const s = studio([{ title: "Staging check", due_at: "09:00", repeats: "weekly", note: noteWith("", plan) }]);
    const h = harness(s);
    expect(await h.go("run", s.named(0))).toBe(0);
    expect(h.ran[0]).toEqual(["omo-sessions", "open", "server", "--start", "--tmux", "site", "--cwd", "/srv/site", "--",
      `Check staging's status page.\n\nThis session was started by the Studio reminder "Staging check" (${s.list[0].studio_url}).`]);
    expect(h.last()).toEqual({ id: s.named(0), did: "started", next: { due_on: "2026-12-06", due_at: "09:00" } });
  });

  test("leaves the reminder open when the session can't be opened", async () => {
    const s = studio([{ note: noteWith("", resumePlan) }]);
    const h = harness(s, { code: 1, stdout: "", stderr: "omo-sessions: server isn't connected\n" });
    expect(await h.go("run", s.named(0), "--fresh")).toBe(1);
    expect(h.ran[0]).toContain("--fresh");
    expect(h.err).toEqual(["studio-reminders: omo-sessions: server isn't connected"]);
    expect(h.told("complete_reminder")).toHaveLength(0);
  });

  test("starts a session that helps with a plain reminder, in its client's folder, then ticks it off", async () => {
    const client = (label: string) => ({ type: "client", id: PRD, label, client: null });
    const s = studio([
      { title: "Work on the listings", note: "Email the directory.", about: client("Orbit") },
      { title: "Read the brief", about: { type: "prd", id: PRD, label: "Checkout", client: "Acme" } },
      { title: "Call Ada", about: client("Nobody Ltd") },
    ]);
    const h = harness(s);
    await h.go("due");
    expect(h.last().reminders.map((r: { start_cwd: string }) => r.start_cwd))
      .toEqual(["/home/me/code/studio/orbit", "/home/me/code/acme", "/home/me"]);
    expect(await h.go("run", s.named(0))).toBe(0);
    expect(h.ran[0]).toEqual(["omo-sessions", "open", "mac", "--start", "--cwd", "/home/me/code/studio/orbit", "--",
      `My Studio reminder "Work on the listings" is due (${s.list[0].studio_url}). It is about the client Orbit. Help me handle it.\n\nEmail the directory.`]);
    expect(h.told("complete_reminder")).toEqual([{ reminder_id: s.named(0) }]);
    expect(h.last()).toEqual({ id: s.named(0), did: "started", next: null });
    await h.go("run", s.named(1));
    expect(h.ran[1].at(-1)).toBe(`My Studio reminder "Read the brief" is due (${s.list[1].studio_url}). It is about the prd Checkout (Acme). Help me handle it.`);
    expect(await h.go("run", s.named(2), "--fresh")).toBe(2);
  });

  test("has nothing to run for a plan it can't read", async () => {
    const s = studio([{ note: "```herdr\n{\"do\": \"resume\"}\n```" }]);
    const h = harness(s);
    expect(await h.go("due")).toBe(0);
    expect(h.last().reminders[0]).toMatchObject({ plan: null, start_cwd: null });
    expect(await h.go("run", s.named(0))).toBe(1);
    expect(h.err).toEqual(["studio-reminders: Its plan couldn't be read: a resume plan needs the session to resume."]);
    expect(h.ran).toEqual([]);
  });
});
