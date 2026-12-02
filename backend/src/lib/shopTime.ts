/**
 * Calendar days in the shop's own time zone (Settings → Region & time).
 * Works for zones with daylight saving too, which is why it asks Intl rather than adding a fixed offset.
 */

/** The shop's calendar day for a moment, as YYYY-MM-DD. */
export const dayIn = (d: Date, tz: string) => d.toLocaleDateString("en-CA", { timeZone: tz });

/** How far the zone is ahead of UTC at that moment, in ms. */
function offsetMs(at: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The moment a YYYY-MM-DD day starts in the zone. */
export function startOfDayIn(ymd: string, tz: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  // once to find the offset near midnight, again in case midnight sits on the other side of a clock change
  const first = guess - offsetMs(new Date(guess), tz);
  return new Date(guess - offsetMs(new Date(first), tz));
}

/** The next calendar day, as YYYY-MM-DD (by date arithmetic, so 23- and 25-hour days are fine). */
export function nextDay(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
