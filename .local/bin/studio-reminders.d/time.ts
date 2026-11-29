// Studio keeps reminders in Lagos time, which is UTC+1 all year (Nigeria has no daylight saving).

const OFFSET = 60 * 60_000;
const MINUTE = 60_000;
const pad = (n: number) => String(n).padStart(2, "0");

export const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

// The Lagos date and time of day of an instant.
export function lagos(ms: number): { date: string; time: string } {
  const d = new Date(ms + OFFSET);
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
  };
}

// The instant of a Lagos date and time, or NaN for one that doesn't exist (31 June, 24:00).
export function fromLagos(date: string, time = "00:00"): number {
  if (!DATE.test(date) || !TIME.test(time)) return NaN;
  const ms = Date.parse(`${date}T${time}:00Z`) - OFFSET;
  const back = lagos(ms);
  return back.date === date && back.time === time ? ms : NaN;
}

// When a reminder falls due: its time, or the start of its day when it is all day.
export const dueOf = (r: { due_on: string; due_at: string | null }) => fromLagos(r.due_on, r.due_at ?? "00:00");

// "30m", "2h", "1d", "1h30m": a length of time in ms, else null.
export function duration(text: string): number | null {
  const m = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?$/.exec(text);
  if (!m || !(m[1] || m[2] || m[3])) return null;
  const ms = ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * MINUTE;
  return ms > 0 ? ms : null;
}

// An instant, put forward to the next whole minute: Studio keeps times to the minute.
export const toMinute = (ms: number) => Math.ceil(ms / MINUTE) * MINUTE;

// "YYYY-MM-DD HH:MM" in Lagos time, else NaN.
export function fromStamp(text: string): number {
  const [date = "", time = "", ...rest] = text.trim().split(/\s+/);
  return rest.length ? NaN : fromLagos(date, time);
}

// 09:00 tomorrow, Lagos time.
export const tomorrowMorning = (now: number) => fromLagos(lagos(now + 24 * 60 * MINUTE).date, "09:00");
