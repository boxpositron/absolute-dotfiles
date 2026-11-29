import { describe, expect, test } from "bun:test";
import { noteWith, readPlan, splitNote, type Plan } from "./plan.ts";

const resume: Plan = { v: 1, do: "resume", machine: "mac", session: "01a2fd3c-1111", name: "export check", cwd: "/w/lima", prompt: "Read out/report.csv." };

describe("a reminder's note", () => {
  test("without a herdr block is a plain reminder", () => {
    expect(splitNote("  Call Ada about the deposit.\n")).toEqual({ text: "Call Ada about the deposit.", plan: null, error: null });
  });

  test("keeps its text and gives back the plan written into it", () => {
    const note = noteWith("Decide on the rollout.\n\n```sh\nls\n```", resume);
    expect(note.endsWith("```")).toBe(true);
    expect(splitNote(note)).toEqual({ text: "Decide on the rollout.\n\n```sh\nls\n```", plan: resume, error: null });
    expect(splitNote(noteWith("", resume)).plan).toEqual(resume);
  });

  test("with a block that isn't JSON says so and keeps the text", () => {
    const r = splitNote('Check staging.\n\n```herdr\n{"do": "start",\n```');
    expect(r.text).toBe("Check staging.");
    expect(r.plan).toBeNull();
    expect(r.error).toStartWith("it isn't JSON");
  });

  test("takes the last of several blocks", () => {
    const r = splitNote('a\n\n```herdr\n{"do": "start", "cwd": "/a", "prompt": "one"}\n```\n\n```herdr\n{"do": "start", "cwd": "/b", "prompt": "two"}\n```');
    expect(r.text).toBe("a");
    expect(r.plan).toEqual({ v: 1, do: "start", machine: "mac", cwd: "/b", prompt: "two" });
  });
});

describe("a plan", () => {
  test("needs what its kind needs", () => {
    expect(readPlan({ do: "resume" })).toBe("a resume plan needs the session to resume");
    expect(readPlan({ do: "start", cwd: "/a" })).toBe("a start plan needs the folder (cwd) and the task (prompt)");
    expect(readPlan({ do: "open", session: "x" })).toBe('its "do" is "open", not resume or start');
    expect(readPlan({ v: 2, do: "resume", session: "x" })).toStartWith("it is version 2");
    expect(readPlan(["resume"])).toBe("it isn't a JSON object");
  });

  test("keeps its known fields, and is for this Mac without a machine", () => {
    expect(readPlan({ do: "resume", session: "s1", colour: "red", cwd: "  ", tmux: "work" }))
      .toEqual({ v: 1, do: "resume", machine: "mac", session: "s1", tmux: "work" });
  });
});
