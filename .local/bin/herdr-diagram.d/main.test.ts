import { describe, expect, test } from "bun:test";
import { parseArgs } from "./main.ts";

describe("parseArgs", () => {
  test("reads the command, one source and the options", () => {
    expect(parseArgs(["show", "flow.mmd", "--title", "The flow", "--note", "why", "--light"])).toMatchObject({
      cmd: "show", target: "flow.mmd", title: "The flow", note: "why", light: true, kind: null, out: null,
    });
    expect(parseArgs(["export", "-", "--kind", "dot", "--out", "x.png"])).toMatchObject({ cmd: "export", target: "-", kind: "dot", out: "x.png" });
    expect(parseArgs(["list", "--limit", "5"]).limit).toBe(5);
  });

  test("refuses an unknown option, a missing value and a second source", () => {
    expect(() => parseArgs(["show", "--wat"])).toThrow("unknown option --wat");
    expect(() => parseArgs(["show", "--title"])).toThrow("--title needs a value");
    expect(() => parseArgs(["show", "a.mmd", "b.mmd"])).toThrow("one source at a time");
  });
});
