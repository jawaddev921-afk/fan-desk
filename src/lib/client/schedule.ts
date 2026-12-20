// Times for scheduling a message: a date and time typed in a chosen time zone, what "now" is there, and how far away something is. Browser-safe.

const parts = (t: number, zone: string) => {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t));
  const g = (k: string) => Number(p.find((x) => x.type === k)?.value);
  return { y: g("year"), mo: g("month"), d: g("day"), h: g("hour"), mi: g("minute"), s: g("second") };
};
/** How far the zone's wall clock is ahead of UTC at that moment, in ms. */
const offsetAt = (t: number, zone: string) => { const p = parts(t, zone); return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000; };

/** The moment (ms) of a wall time typed as `2026-12-18T00:03` in a time zone. A zone the browser does not know falls back to the browser's own. */
export function wallToEpoch(local: string, zone: string): number {
  const m = local.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return NaN;
  const asUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  try {
    const first = asUtc - offsetAt(asUtc, zone);
    return asUtc - offsetAt(first, zone); // once more: the offset at the real moment (daylight saving)
  } catch { return new Date(local).getTime(); }
}

/** What the clock on the wall says in that zone right now (or at `at`), as a Date whose own fields are those wall values. */
export function wallNow(zone: string, at = Date.now()): Date {
  try { const p = parts(at, zone); return new Date(p.y, p.mo - 1, p.d, p.h, p.mi, p.s); } catch { return new Date(at); }
}

/** "in 13 days", "in 2 hours", "in 20 minutes", or "now" when it is not ahead. */
export function inHowLong(at: number, from = Date.now()): string {
  const min = Math.round((at - from) / 60_000);
  if (min <= 0) return "now";
  const [n, unit] = min >= 2880 ? [Math.round(min / 1440), "day"] : min >= 120 ? [Math.round(min / 60), "hour"] : [min, "minute"];
  return `in ${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** "Fri 13:55" in the zone. */
export function clockText(at: number, zone: string): string {
  try { return new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at)).replace(",", ""); } catch { return ""; }
}
