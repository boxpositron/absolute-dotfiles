import { describe, expect, test } from "bun:test";
import { dueOf, duration, fromLagos, fromStamp, lagos, toMinute, tomorrowMorning } from "./time.ts";

describe("Lagos time", () => {
  test("is an hour ahead of UTC, across midnight and a month end", () => {
    expect(lagos(Date.UTC(2026, 10, 30, 23, 30))).toEqual({ date: "2026-12-01", time: "00:30" });
    expect(fromLagos("2026-12-01", "00:30")).toBe(Date.UTC(2026, 10, 30, 23, 30));
  });

  test("has no 31 June and no 24:00", () => {
    expect(fromLagos("2026-06-31")).toBeNaN();
    expect(fromLagos("2026-06-30", "24:00")).toBeNaN();
    expect(fromStamp("2026-06-30 9:00")).toBeNaN();
    expect(fromStamp("2026-06-30 09:00")).toBe(Date.UTC(2026, 5, 30, 8, 0));
  });

  test("puts an all-day reminder due at the start of its day", () => {
    expect(dueOf({ due_on: "2026-11-25", due_at: null })).toBe(Date.UTC(2026, 10, 24, 23, 0));
    expect(dueOf({ due_on: "2026-11-23", due_at: "10:00" })).toBe(Date.UTC(2026, 10, 23, 9, 0));
  });

  test("tomorrow morning is 09:00 on the next Lagos day", () => {
    expect(lagos(tomorrowMorning(Date.UTC(2026, 10, 30, 21, 0)))).toEqual({ date: "2026-12-01", time: "09:00" });
    // 23:30 UTC on 30 November is already 1 December in Lagos.
    expect(lagos(tomorrowMorning(Date.UTC(2026, 10, 30, 23, 30)))).toEqual({ date: "2026-12-02", time: "09:00" });
  });
});

describe("a length of time", () => {
  test("is days, hours and minutes", () => {
    expect(duration("30m")).toBe(30 * 60_000);
    expect(duration("2h")).toBe(2 * 3_600_000);
    expect(duration("1d")).toBe(86_400_000);
    expect(duration("1h30m")).toBe(90 * 60_000);
    for (const bad of ["", "2x", "0m", "h", "1.5h", "30"]) expect(duration(bad)).toBeNull();
  });

  test("rounds an instant up to the minute", () => {
    expect(toMinute(Date.UTC(2026, 0, 1, 9, 0, 1))).toBe(Date.UTC(2026, 0, 1, 9, 1));
    expect(toMinute(Date.UTC(2026, 0, 1, 9, 0))).toBe(Date.UTC(2026, 0, 1, 9, 0));
  });
});
