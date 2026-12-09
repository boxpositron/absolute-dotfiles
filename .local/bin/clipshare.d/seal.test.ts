import { describe, expect, test } from "bun:test";
import { importKey, newKey, open, seal } from "./seal.ts";

describe("sealed clips", () => {
  test("a clip opens with the key it was sealed with, text intact", async () => {
    const key = await importKey(newKey());
    const text = "line one\nline two ✓\n";
    const clip = await seal(key, text, "mac");
    expect(clip.data).not.toContain("line");
    expect(await open(key, clip)).toBe(text);
  });

  test("another key does not open it", async () => {
    const clip = await seal(await importKey(newKey()), "secret", "mac");
    await expect(open(await importKey(newKey()), clip)).rejects.toThrow("does not open");
  });

  test("a clip passed off as another machine's, or under another id, does not open", async () => {
    const key = await importKey(newKey());
    const clip = await seal(key, "secret", "mac");
    await expect(open(key, { ...clip, from: "box" })).rejects.toThrow("does not open");
    await expect(open(key, { ...clip, id: crypto.randomUUID() })).rejects.toThrow("does not open");
  });

  test("a key of the wrong length is refused", async () => {
    await expect(importKey(Buffer.alloc(16).toString("base64"))).rejects.toThrow("32 bytes");
  });
});
